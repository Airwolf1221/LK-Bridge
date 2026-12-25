/**
 * W5b.1 (ADR 0140; design topic 7; the owner's decisions of 17 December 2026): a timeline's data. A timeline is lanes
 * (src/wiki/timeline-lanes.ts), each a stack of rows, each row a run of marks. The reader draws them (ui/src/reader/
 * timeline.tsx) and the agents read them (`wiki_timeline`); both ask this module.
 *
 * - **Rows (ADR 0153).** Generated lanes show events with role and side. Lives remain as bands.
 *   Saved lanes alone can also hold dated fields, relationship phases and incoming facts.
 * - **Marks.** A mark is never drawn more precisely than stored: its `shape` follows the date as written (a day is a
 *   point, a month or a year the extent it falls within, an approximate date a faded bar about its centre, a bounded one
 *   brackets, a relative one bounded by its events, a span a bar from its start to its end, each end at its own
 *   precision). A fact's start and end make it a span; an open end runs to its subject's end or the present; a start
 *   “unknown (by X)” is a faded lead-in before X. Undated facts are listed beside the row, never placed.
 * - **Truth.** Each mark carries its standing: true; possibly (faded, with the reason); unresolved (the open point);
 *   contested (each claim drawn and marked).
 * - **Many marks.** A row with more marks in the range than {@link MAX_ROW_MARKS} comes as bins (counts over the
 *   overview's scale, with a few names each) rather than marks: the whole wiki at overview is never 7,000 elements.
 *
 * The sequence index uses event positions and links. Individual marks use the as-of indexes.
 */
import { spanBounds, POS_MAX, POS_MIN, rangeOf, type DateSpec, type Range } from './dates.js';
import { describer, type Describer, type UndatedContext } from './asof.js';
import { eventSequence, type EventLinks } from './sequence.js';
import { LifeSpans } from './checks/live.js';
import { readerHref } from './render.js';
import { occurrences, type RecurringSpec } from './recurring.js';
import {
  Ambiguous,
  browse,
  participantsBySide,
  resolve,
  type BrowseFilter,
  type ReaderDate,
} from './reader.js';
import { SINGLE_VALUED } from './revisions.js';
import { combinedRole } from './event-facts.js';
import type { WikiService } from './service.js';
import { maximumDatedPosition, hasWikiTable, WikiError, type EntityRow, type FactRow } from './store.js';
import { agesOf } from './timeaxis.js';
import { laneParam, type LaneSpec, type RowSwitches } from './timeline-lanes.js';
import { AgeScale, type AgeBand } from './timescale.js';
import { fieldOf } from './types.js';
import { collectionRow, stateOf } from './collection-store.js';

export {
  laneParam,
  laneFromParam,
  type LaneSpec,
  type LaneQuery,
  type RowSwitches,
} from './timeline-lanes.js';

/** A row with more marks than this in the range comes as bins. */
export const MAX_ROW_MARKS = 300;
/**
 * R1.2 (ADR 0151): the list (`list`) takes every mark of a row up to this many (the reader draws only those in view),
 * and bins past it as the chart does.
 */
export const LIST_MAX_MARKS = 20_000;

/** The most members a collection's or a saved query's lane shows (one row each). */
export const MAX_MEMBERS = 100;
/** The most lanes one timeline has. */
export const MAX_LANES = 20;
/** The undated items listed beside a row, at most. */
const MAX_UNDATED = 50;

// ------------------------------------------------------------------------------------------------------ shapes

/** Where one end of something lies: somewhere in [lo, hi) (a day, a month, a year). */
export interface Edge {
  readonly lo: number;
  readonly hi: number;
}

export interface Anchor {
  readonly uid: string;
  readonly name: string;
  readonly href: string;
  /** after it, before it, or at it. */
  readonly rel: 'after' | 'before' | 'at';
}

/** How a mark is drawn: the date as stored, never more precise. Positions are the calendar's (src/wiki/dates.ts). */
export type Shape =
  /** An exact date (a day, a minute, a second): a point, or at close zoom the moment's own extent. */
  | { readonly kind: 'point'; readonly lo: number; readonly hi: number }
  /** A month or a year: the extent it falls within, drawn unlike a span. */
  | { readonly kind: 'within'; readonly lo: number; readonly hi: number; readonly unit: 'month' | 'year' }
  /** About a date, give or take: a faded bar, its centre marked. */
  | { readonly kind: 'approximate'; readonly lo: number; readonly hi: number; readonly centre: Edge }
  /** Somewhere between two dates: brackets. */
  | { readonly kind: 'bounded'; readonly lo: number; readonly hi: number }
  /** After or before events (or at one): bounded by them where they are dated (null: unbounded), linked to them. */
  | {
      readonly kind: 'relative';
      readonly lo: number | null;
      readonly hi: number | null;
      readonly anchors: readonly Anchor[];
    }
  /**
   * Lasting from a start to an end, each at its own precision (the bar is solid between them, graded across each edge).
   * `open`: no end stored, so it runs to its subject's end or the present (with an arrow), or on past the view.
   * `lead`: the start is “unknown (by X)”: a faded lead-in, possibly, before `from` (back to `lead.lo` where the subject's
   * beginning is known). `gaps`: a life's deaths with an end. `lifelong`: an undated fact of a lifelong field, across
   * the life.
   */
  | {
      readonly kind: 'span';
      readonly from: Edge | null;
      readonly to: Edge | null;
      readonly open?: 'subject' | 'present' | 'unknown';
      readonly lead?: { readonly lo: number | null };
      readonly gaps?: readonly Edge[];
      readonly lifelong?: true;
    }
  /** A number field's value at its date (not a bar). */
  | { readonly kind: 'value'; readonly lo: number; readonly hi: number; readonly value: string }
  /**
   * A recurring date: its occurrences in the range as ticks where they can be told apart (null: too many, so the words
   * say it), over the time it applies (null ends: unbounded).
   */
  | {
      readonly kind: 'recurring';
      readonly lo: number | null;
      readonly hi: number | null;
      readonly words: string;
      readonly ticks: readonly number[] | null;
    };

export type Standing = 'true' | 'possibly' | 'unresolved' | 'contested';

export interface Mark extends EventLinks {
  readonly sequencePos?: number;
  readonly sequence?: number;
  readonly moves?: { earlier?: string; later?: string };
  readonly knownAfter?: string[];
  readonly byHand?: boolean;
  /** Unique in its row: the fact's uid (an event's: its date fact's, else the event's own). */
  readonly id: string;
  readonly kind: 'event' | 'fact' | 'life';
  readonly label: string;
  /** The date as written (“Isar 3rd, 5A 910”, “c. 4A 611 (± 5 years)”, “4A 520 – 4A 600”). */
  readonly date: string;
  /** Its precision in words (day, month, year, approximate, between two dates, …). */
  readonly precision: string;
  readonly shape: Shape;
  readonly truth: Standing;
  readonly reason?: string;
  /** A deduction (established is never marked). */
  readonly canon?: 'deduction';
  /** An event's: the role taken in it and the side it was on. */
  readonly role?: string;
  readonly side?: string;
  /** The event (an event's mark), or the fact's subject. */
  readonly entity?: string;
  readonly fact?: string;
  readonly href?: string;
  /** Which life, for a person's lane. */
  readonly life?: string;
  /** R1.2 (ADR 0151): an event's category (absent: uncategorised). */
  readonly category?: string;
  /** Where it sorts (its earliest place; the keyboard visits marks in this order). */
  readonly sort: number;
}

export interface Bin {
  readonly lo: number;
  readonly hi: number;
  readonly count: number;
  /** A few of the names in it, earliest first. */
  readonly names: readonly string[];
}

export interface Undated extends EventLinks {
  readonly dates?: { fact: string; date: string }[];
  readonly via?: number;
  readonly label: string;
  /** An event's uid (the owner's “Add its date”), or the fact's subject. */
  readonly entity?: string;
  readonly fact?: string;
  readonly href?: string;
  readonly reason: string;
  /** R1.2 (ADR 0151): an undated event's category. */
  readonly category?: string;
}

export interface Row {
  /** Unique in its lane. */
  readonly id: string;
  /** Its row key (a field's key, `events`, `life`, `relationships`, `in:<field>`). */
  readonly key: string;
  readonly label: string;
  readonly marks: readonly Mark[];
  /** Instead of marks, when there are more than {@link MAX_ROW_MARKS} in the range. */
  readonly bins?: readonly Bin[];
  /** Its marks in the range. */
  readonly total: number;
  readonly undated: readonly Undated[];
  readonly undatedTotal: number;
  readonly undatedNext?: string;
  /** A collection's or a query's row: the member. */
  readonly member?: { readonly uid: string; readonly name: string; readonly href: string };
}

export interface Lane {
  /** The lane as an address parameter (src/wiki/timeline-lanes.ts). */
  readonly param: string;
  /** A saved search can acquire members outside the current answer. */
  readonly dynamic?: true;
  readonly spec: LaneSpec;
  readonly kind: LaneSpec['kind'];
  readonly name: string;
  readonly uid?: string;
  readonly href?: string;
  readonly type?: string;
  /** Not in the wiki any more (deleted, or never was): the lane says so and draws nothing. */
  readonly gone?: string;
  /** A person's lives, as bands. */
  readonly bands: readonly { uid: string; name: string; from: Edge | null; to: Edge | null }[];
  readonly rows: readonly Row[];
  /** Its dated extent, every row's (null: nothing dated). */
  readonly extent: Range | null;
  /** Members past {@link MAX_MEMBERS}, or a list's entries no longer in the wiki. */
  readonly more?: number;
  readonly goneMembers?: number;
  /** DASH-9: the name it was typed as means several pages; the lane draws nothing and offers them to choose from. */
  readonly ambiguous?: { readonly ref: string; readonly choices: readonly LaneChoice[] };
}

/** DASH-9: one of the pages an ambiguous lane's name means. */
export interface LaneChoice {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
  readonly address: string;
}

const choicesOf = (a: Ambiguous): LaneChoice[] =>
  a.choices.map(({ uid, name, type, address }) => ({ uid, name, type, address }));

export interface TimelineScaleInfo {
  readonly calendar: { readonly version: number; readonly definition: unknown };
  readonly ages: readonly AgeBand[];
  /** The end of the overview: the later of the present and the last dated thing. */
  readonly end: number;
  readonly present: { readonly lo: number; readonly hi: number; readonly text: string } | null;
}

// ------------------------------------------------------------------------------------------------------ words

const PRECISION: Record<DateSpec['kind'], string> = {
  exact: 'day',
  month: 'month',
  year: 'year',
  approximate: 'approximate',
  bounded: 'between two dates',
  ongoing: 'ongoing duration',
  span: 'lasting from one date to another',
  event: 'at an event',
  relative: 'relative to an event',
  unknown: 'unknown',
};

const precisionOf = (d: DateSpec): string =>
  d.kind === 'exact' && d.hour !== undefined
    ? d.second !== undefined
      ? 'second'
      : 'minute'
    : PRECISION[d.kind];

/** The rows the facts that name an entity make, in words (the places it controls, the holders of an office). */
const INCOMING: Readonly<Record<string, string>> = {
  controlled_by: 'Controls',
  sovereign: 'Sovereign over',
  claimed_by: 'Claims',
  contained_in: 'Contains',
  capital: 'Capital of',
  seat: 'Seat of',
  office: 'Held by',
  member_of: 'Members',
  residence: 'Residents',
  allegiance: 'Owe it allegiance',
  nationality: 'Nationals',
  held_by: 'Holds',
};

/** Properties drawn elsewhere, or never as a row of their own. */
const NOT_ROWS = new Set(['born', 'died', 'date', 'participant', 'main_portrait']);

/** Reconstruct implicit rows only for timelines saved before migration 0036. */
function defaultOn(type: string, key: string, fieldDated: boolean): boolean {
  if (key === 'life' || key === 'events') return true;
  switch (type) {
    case 'character':
    case 'incarnation':
      return ['office', 'title', 'residence', 'relationships'].includes(key);
    case 'polity':
      return ['controlled_by', 'sovereign', 'capital'].includes(key);
    case 'office':
      return key === 'in:office' || (fieldDated && !key.startsWith('in:'));
    case 'relationship':
      return key === 'phase' || key === 'participant';
    default:
      return fieldDated && !key.startsWith('in:') && key !== 'name' && key !== 'relationships';
  }
}

// ------------------------------------------------------------------------------------------------------ context

interface Ctx {
  readonly lane: string;
  readonly after?: { lane: string; row: string; key: string };
  readonly sequence: ReturnType<typeof eventSequence>;
  readonly saved?: TimelineRequest['saved'];
  readonly svc: WikiService;
  readonly slug: string;
  readonly wikiId: number;
  readonly say: Describer;
  readonly spans: LifeSpans;
  readonly undated: UndatedContext;
  readonly cal: ReturnType<WikiService['calendar']>;
  readonly at: Range | null;
  readonly present: Range | null;
  readonly range: Range;
  readonly scale: AgeScale;
  readonly width: number;
  /** R1.2: an event's category by its id (absent: none), read once per event. */
  readonly category: (eventId: number) => string | undefined;
  /** R1.2: no bins for the list, up to {@link LIST_MAX_MARKS} marks a row. */
  readonly list: boolean;
}

/** R1.2 (ADR 0151): an event's category, the latest of its category facts not retracted. */
function categoryReader(svc: WikiService): (eventId: number) => string | undefined {
  const q = svc.db.prepare<[number], { v: string | null }>(
    "SELECT value_text AS v FROM facts WHERE subject_id = ? AND property = 'category' AND deleted = 0 ORDER BY id DESC LIMIT 1",
  );
  const seen = new Map<number, string | undefined>();
  return (id) => {
    if (!seen.has(id)) seen.set(id, q.get(id)?.v ?? undefined);
    return seen.get(id);
  };
}

const finite = (n: number) => n !== POS_MIN && n !== POS_MAX && Number.isFinite(n);
const edge = (lo: number, hi: number): Edge | null =>
  finite(lo) && finite(hi) && hi > lo ? { lo, hi } : null;

function nameOfEntity(c: Ctx, id: number): EntityRow {
  return c.svc.store.follow(c.svc.store.entity(id));
}

/** A fact's own standing: unresolved (an open point), contested (an open contest), possibly (a date the calendar lacks). */
function standingOf(c: Ctx, f: FactRow): { truth: Standing; reason?: string } {
  const store = c.svc.store;
  if (f.status === 'unresolved' && f.point_id !== null) {
    const p = store.point(f.point_id);
    if (p.state === 'open') return { truth: 'unresolved', reason: `unresolved point ${p.uid}: ${p.text}` };
  }
  if (f.contest_id !== null) {
    const k = store.db
      .prepare<[number], { uid: string; state: string; description: string }>(
        'SELECT uid, state, description FROM contests WHERE id = ?',
      )
      .get(f.contest_id);
    if (k?.state === 'open')
      return {
        truth: 'contested',
        reason: `competing claims (${k.uid})${k.description ? `: ${k.description}` : ''}`,
      };
  }
  if (f.date_problem !== null)
    return {
      truth: 'possibly',
      reason: `one of its dates does not exist in the current calendar (question ${store.question(f.date_problem).uid})`,
    };
  if (f.end_date && c.at && f.end_lo < c.at.lo) {
    const end = JSON.parse(f.end_date) as DateSpec;
    if (end.kind === 'unknown' && end.after)
      return { truth: 'possibly', reason: 'its end is ' + c.say.date(end) };
  }
  return { truth: 'true' };
}

function anchorsFor(c: Ctx, d: DateSpec): Anchor[] {
  const out: Anchor[] = [];
  const add = (uid: string, rel: Anchor['rel']) => {
    try {
      const e = c.svc.store.follow(c.svc.store.entity(uid));
      out.push({ uid: e.uid, name: e.display_name, href: readerHref(e.slug), rel });
    } catch {
      /* an event no longer in the wiki: the words still name it */
    }
  };
  if (d.kind === 'event') add(d.event, 'at');
  if (d.kind === 'relative') {
    for (const u of d.after ?? []) add(u, 'after');
    for (const u of d.before ?? []) add(u, 'before');
  }
  return out;
}

/**
 * A moment's shape (an event's date, a date-valued field's value) from the date as written and its stored positions.
 * Null when it cannot be placed (unknown, or anchored to undated events).
 */
function momentShape(c: Ctx, d: DateSpec, lo: number | null, hi: number | null): Shape | null {
  if (lo === null || hi === null) return null;
  switch (d.kind) {
    case 'exact':
      return edge(lo, hi) ? { kind: 'point', lo, hi } : null;
    case 'month':
    case 'year':
      return edge(lo, hi) ? { kind: 'within', lo, hi, unit: d.kind } : null;
    case 'approximate': {
      if (!edge(lo, hi)) return null;
      let centre: Edge = { lo, hi };
      try {
        const r = rangeOf(c.cal, { ...d, tolerance: { amount: 0, unit: d.tolerance.unit } }, () => null);
        centre = { lo: r.lo, hi: r.hi };
      } catch {
        /* keep the whole range */
      }
      return { kind: 'approximate', lo, hi, centre };
    }
    case 'bounded':
      return edge(lo, hi) ? { kind: 'bounded', lo, hi } : null;
    case 'ongoing':
    case 'span': {
      try {
        const { start: a, through: b } = spanBounds(c.cal, d);
        return {
          kind: 'span',
          from: a,
          to: b,
          ...(d.kind === 'ongoing' ? { open: 'unknown' as const } : {}),
        };
      } catch {
        return edge(lo, hi) ? { kind: 'bounded', lo, hi } : null;
      }
    }
    case 'event':
    case 'relative': {
      const a = finite(lo) ? lo : null;
      const b = finite(hi) ? hi : null;
      if (a === null && b === null) return null;
      return { kind: 'relative', lo: a, hi: b, anchors: anchorsFor(c, d) };
    }
    case 'unknown':
      // “unknown (by X)”: no later than X, nothing more.
      return finite(hi) ? { kind: 'relative', lo: null, hi, anchors: [] } : null;
  }
}

/** The extent a shape covers, for the range, the bins and the lane's extent (unbounded sides as POS_MIN, POS_MAX). */
function extentOf(s: Shape): Range {
  switch (s.kind) {
    case 'span': {
      const lo = s.lead ? (s.lead.lo ?? s.from?.lo ?? POS_MIN) : (s.from?.lo ?? POS_MIN);
      const hi = s.to?.hi ?? POS_MAX;
      return { lo, hi };
    }
    case 'relative':
    case 'recurring':
      return { lo: s.lo ?? POS_MIN, hi: s.hi ?? POS_MAX };
    default:
      return { lo: s.lo, hi: s.hi };
  }
}

const sortOf = (s: Shape): number => {
  const e = extentOf(s);
  if (s.kind === 'span' && s.from) return s.from.lo;
  return finite(e.lo) ? e.lo : finite(e.hi) ? e.hi : 0;
};

/** The subject's end (a life's last death, a dissolution), as an edge: where an open fact runs to. */
function subjectEnd(c: Ctx, subjectId: number): Edge | null {
  const life = c.undated.life(subjectId);
  return life?.end ? edge(life.end.lo, life.end.hi) : null;
}

function subjectBegin(c: Ctx, subjectId: number): Edge | null {
  const life = c.undated.life(subjectId);
  return life?.begin ? edge(life.begin.lo, life.begin.hi) : null;
}

/** A fact's value in words. */
function valueWords(c: Ctx, f: FactRow): string {
  switch (f.value_kind) {
    case 'entity':
      return f.value_entity !== null ? nameOfEntity(c, f.value_entity).display_name : '';
    case 'number':
      return f.value_number !== null ? String(f.value_number) : '';
    case 'date':
      return f.value_date ? c.say.date(JSON.parse(f.value_date) as DateSpec) : '';
    case 'recurring':
      return f.value_text ? c.say.recurring(JSON.parse(f.value_text) as RecurringSpec) : '';
    default:
      return f.value_text ?? '';
  }
}

/** Where a recurring fact's spec is kept. */
function recurringOf(c: Ctx, f: FactRow): RecurringSpec | null {
  const s = c.svc.store.factState(f).value;
  return s.kind === 'recurring' ? s.recurring : null;
}

type Placed = { mark: Mark } | { undated: Undated };

/**
 * A fact as a mark: a span from its start to its end (its value said), a date-valued field's moment, a number's value
 * at its date, a recurring date's occurrences. Undated (no start, or only “unknown”) it is listed, not placed, unless its
 * field is lifelong: then it is drawn across the life.
 */
function factMark(c: Ctx, f: FactRow, label: string, extra: Partial<Mark> = {}): Placed {
  const st = standingOf(c, f);
  const base = {
    id: f.uid,
    kind: 'fact' as const,
    label,
    fact: f.uid,
    ...(f.status === 'deduction' ? { canon: 'deduction' as const } : {}),
    ...extra,
  };
  const subject = c.svc.store.entity(f.subject_id);
  const href = readerHref(c.svc.store.follow(subject).slug);
  const startSpec = f.start_date ? (JSON.parse(f.start_date) as DateSpec) : null;
  const endSpec = f.end_date ? (JSON.parse(f.end_date) as DateSpec) : null;
  const startWords = startSpec ? c.say.date(startSpec) : null;
  const endWords = endSpec ? c.say.date(endSpec) : null;
  const noteWords = f.note ? `; ${f.note}` : '';

  // A date-valued field: its value is the moment.
  if (f.value_kind === 'date' && f.value_date) {
    const d = JSON.parse(f.value_date) as DateSpec;
    const shape = momentShape(c, d, f.value_lo, f.value_hi);
    const date = c.say.date(d);
    if (!shape) return { undated: { label, fact: f.uid, href, reason: `${date}: it cannot be placed` } };
    return { mark: { ...base, date, precision: precisionOf(d), shape, ...st, href, sort: sortOf(shape) } };
  }

  // A recurring date: its occurrences, while it applies.
  if (f.value_kind === 'recurring') {
    const r = recurringOf(c, f);
    if (!r) return { undated: { label, fact: f.uid, href, reason: 'its recurring date cannot be read' } };
    const words = c.say.recurring(r);
    const lo = finite(f.start_lo) ? f.start_lo : null;
    const hi = finite(f.end_hi) ? f.end_hi : null;
    const a = Math.max(lo ?? c.range.lo, c.range.lo);
    const b = Math.min(hi ?? c.range.hi, c.range.hi);
    let ticks: number[] | null;
    try {
      ticks = finite(a) && finite(b) ? occurrences(c.cal, r, a, b, 200) : null;
    } catch {
      ticks = null;
    }
    const shape: Shape = { kind: 'recurring', lo, hi, words, ticks };
    const date = [words, startWords ? `from ${startWords}` : '', endWords ? `until ${endWords}` : '']
      .filter(Boolean)
      .join(', ');
    return {
      mark: {
        ...base,
        label: `${label}: ${words}`,
        date,
        precision: 'recurring',
        shape,
        ...st,
        href,
        sort: lo ?? 0,
      },
    };
  }

  const value = valueWords(c, f);
  const lifelong = c.undated.lifelong(f);
  const noStart = !startSpec || (startSpec.kind === 'unknown' && !startSpec.by);
  const startUnknownBy = startSpec?.kind === 'unknown' && startSpec.by ? startSpec.by : null;

  // A number: its value at its date (the start), not a bar.
  if (f.value_kind === 'number') {
    if (noStart || !finite(f.start_lo) || !finite(f.start_hi))
      return { undated: { label: `${label}: ${value}`, fact: f.uid, href, reason: 'not dated' } };
    const shape: Shape = { kind: 'value', lo: f.start_lo, hi: f.start_hi, value };
    return {
      mark: {
        ...base,
        label: `${label}: ${value}`,
        date: startWords ?? '',
        precision: startSpec ? precisionOf(startSpec) : 'unknown',
        shape,
        ...st,
        href,
        sort: f.start_lo,
      },
    };
  }

  let from: Edge | null;
  let lead: { lo: number | null } | undefined;
  let lifelongSpan = false;
  let truth = st;
  if (noStart) {
    if (!lifelong)
      return {
        undated: {
          label: value ? `${label}: ${value}` : label,
          fact: f.uid,
          href,
          reason: `not dated${f.note ? ` (${f.note})` : ''}`,
        },
      };
    // Lifelong: across the life.
    from = subjectBegin(c, f.subject_id);
    lifelongSpan = true;
    if (!from) lead = { lo: null };
  } else if (startUnknownBy) {
    // “unknown (by X)”: certain from X, possibly before it.
    try {
      const x = rangeOf(c.cal, startUnknownBy, () => null);
      from = { lo: x.lo, hi: x.hi };
    } catch {
      from = edge(f.start_hi - 1, f.start_hi);
    }
    lead = { lo: subjectBegin(c, f.subject_id)?.lo ?? null };
    if (truth.truth === 'true')
      truth = { truth: 'possibly', reason: `its start is ${startWords ?? 'unknown'}${noteWords}` };
  } else {
    from = edge(f.start_lo, f.start_hi);
    if (!from && finite(f.start_hi)) {
      // After nothing dated, before something: no later than its latest start.
      from = { lo: f.start_hi - 1, hi: f.start_hi };
      lead = { lo: subjectBegin(c, f.subject_id)?.lo ?? null };
    }
    if (!from)
      return {
        undated: {
          label: value ? `${label}: ${value}` : label,
          fact: f.uid,
          href,
          reason: `its start (${startWords ?? 'unknown'}) cannot be placed`,
        },
      };
  }

  let to: Edge | null = null;
  let open: 'subject' | 'present' | 'unknown' | undefined;
  const endKnown = endSpec && endSpec.kind !== 'unknown' && finite(f.end_hi);
  if (endKnown) {
    to = edge(finite(f.end_lo) ? f.end_lo : Math.max(from?.lo ?? f.end_hi - 1, f.end_hi - 1), f.end_hi);
  }
  if (!to) {
    const end = subjectEnd(c, f.subject_id);
    if (end) {
      to = end;
      open = 'subject';
    } else if (c.present && (from === null || c.present.hi > from.lo)) {
      to = { lo: c.present.lo, hi: c.present.hi };
      open = 'present';
    } else open = 'unknown';
  }
  // Reuse the graded end of a span. Solid through X, faded from then to
  // the visible horizon, even with no known present or end of life.
  if (endSpec?.kind === 'unknown' && endSpec.after && finite(f.end_lo)) {
    const boundary = f.end_lo + 1;
    to = { lo: Math.min(boundary, to?.lo ?? boundary), hi: Math.max(boundary, to?.hi ?? c.range.hi) };
  }
  if (lifelongSpan && !open) open = undefined;

  const shape: Shape = {
    kind: 'span',
    from,
    to,
    ...(open ? { open } : {}),
    ...(lead ? { lead } : {}),
    ...(lifelongSpan ? { lifelong: true as const } : {}),
  };
  const date = lifelongSpan
    ? 'lifelong (not dated)'
    : `${startWords ?? 'unknown'} – ${endWords ?? (open === 'subject' ? 'its end' : open === 'present' ? 'the present' : 'unknown')}`;
  if (lifelongSpan && truth.truth === 'true' && !from)
    truth = { truth: 'possibly', reason: 'lifelong, but when its life began is not known' };
  return {
    mark: {
      ...base,
      label: value ? `${label === value ? value : value}` : label,
      date,
      precision: lifelongSpan
        ? 'lifelong'
        : `from ${startSpec ? precisionOf(startSpec) : 'unknown'}${endSpec ? ` to ${precisionOf(endSpec)}` : ''}`,
      shape,
      ...truth,
      href,
      sort: from?.lo ?? (to ? to.lo : 0),
    },
  };
}

// ------------------------------------------------------------------------------------------------------ an entity

/** The ids of an entity and its lives (a person's), in order. */
function selfAndLives(c: Ctx, entityId: number): number[] {
  return [
    entityId,
    ...c.svc.db
      .prepare<[number], { id: number }>(
        'SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
      )
      .all(entityId)
      .map((r) => r.id),
  ];
}

interface Draft {
  id: string;
  key: string;
  label: string;
  marks: Mark[];
  undated: Undated[];
  member?: Row['member'];
}

/** A life's (or a lifecycle's) span: begin to end, a death with an end leaving a gap; not ended, to the present. */
function lifeMark(c: Ctx, e: EntityRow, label: string): Placed | null {
  const ex = c.spans.existence(e.id);
  if (!ex) return null;
  const from = ex.begin ? edge(ex.begin.range.lo, ex.begin.range.hi) : null;
  let to = ex.end ? edge(ex.end.range.lo, ex.end.range.hi) : null;
  if (!from && !to) return null;
  const gaps = (ex.episodes ?? [])
    .map((ep) => edge(ep.death.range.lo, ep.back.hi))
    .filter((g): g is Edge => g !== null);
  let open: 'present' | 'unknown' | undefined;
  if (!to) {
    if (c.present && (!from || c.present.hi > from.lo)) {
      to = { lo: c.present.lo, hi: c.present.hi };
      open = 'present';
    } else open = 'unknown';
  }
  const shape: Shape = {
    kind: 'span',
    from,
    to,
    ...(from ? {} : { lead: { lo: null } }),
    ...(open ? { open } : {}),
    ...(gaps.length ? { gaps } : {}),
  };
  const unresolved = ex.begin?.unresolved ?? ex.end?.unresolved ?? null;
  const episodes = (ex.episodes ?? []).map((ep) => `dead from ${ep.death.date}, back ${ep.backDate}`);
  return {
    mark: {
      id: `life:${e.uid}`,
      kind: 'life',
      label,
      date: `${ex.begin?.date ?? 'unknown'} – ${ex.end?.date ?? 'not ended'}`,
      precision: `${ex.words.begin} to ${ex.words.end}`,
      shape,
      truth: unresolved ? 'unresolved' : 'true',
      ...(unresolved || episodes.length
        ? {
            reason: [unresolved ? `unresolved point ${unresolved}` : '', ...episodes]
              .filter(Boolean)
              .join('; '),
          }
        : {}),
      entity: e.uid,
      href: readerHref(c.svc.store.follow(e).slug),
      sort: from?.lo ?? to?.lo ?? 0,
    },
  };
}

interface EventRow {
  pid: number;
  role: string | null;
  via: number;
  side_text: string | null;
  side_entity: number | null;
  pstatus: string;
  ppoint: number | null;
  pcontest: number | null;
  eid: number;
  euid: string;
  name: string;
  slug: string;
  did: number | null;
}

/** The events the entities took part in, each date claim a mark (an undated event listed, for “Add its date”). */
function eventMarks(
  c: Ctx,
  ids: readonly number[],
  self: number,
  also?: EntityRow,
): { marks: Mark[]; undated: Undated[] } {
  const m = ids.map(() => '?').join(', ');
  const rows = c.svc.db
    .prepare<number[], EventRow>(
      `SELECT p.id AS pid, p.role, p.value_entity AS via, p.side_text, p.side_entity, p.status AS pstatus,
              p.point_id AS ppoint, p.contest_id AS pcontest, ev.id AS eid, ev.uid AS euid, ev.display_name AS name,
              ev.slug, d.id AS did
         FROM facts p JOIN entities ev ON ev.id = p.subject_id
         LEFT JOIN facts d ON d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0
        WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${m})
          AND ev.type_key = 'event' AND ev.deleted = 0
        ORDER BY ev.id, d.id`,
    )
    .all(...ids);
  const marks: Mark[] = [];
  const undated: Undated[] = [];
  const seen = new Set<string>();
  /**
   * FB-152 (issue #310): one mark for each event and date, whatever the records say: a person named in an event both
   * as the person and as a life (or twice as one record, or as two lives) is in it once. Its role joins the roles, its
   * side the sides, and it names every life that took part.
   */
  interface Part {
    eid: number;
    euid: string;
    name: string;
    slug: string;
    did: number | null;
    roles: (string | null)[];
    vias: number[];
    sides: string[];
    pids: number[];
  }
  const one = (r: Part) => {
    const href = readerHref(r.slug);
    const role = r.roles.reduce<string | null>((a, b) => combinedRole(a, b), null);
    const side = r.sides.length ? r.sides.join(' / ') : undefined;
    const lives = [...new Set(r.vias.filter((v) => v !== self))].map(
      (v) => c.svc.store.entity(v).display_name,
    );
    const category = c.category(r.eid);
    const extra = {
      ...c.sequence.info(r.euid),
      ...(role ? { role } : {}),
      ...(side ? { side } : {}),
      ...(lives.length ? { life: lives.join(' and ') } : {}),
      ...(category ? { category } : {}),
    };
    if (r.did === null) {
      if (seen.has(r.euid)) return;
      seen.add(r.euid);
      undated.push({ label: r.name, entity: r.euid, href, reason: 'it has no date', ...extra });
      return;
    }
    const d = c.svc.store.fact(r.did);
    if (seen.has(d.uid)) return;
    seen.add(d.uid);
    const spec = d.value_date ? (JSON.parse(d.value_date) as DateSpec) : null;
    const shape = spec ? momentShape(c, spec, d.value_lo, d.value_hi) : null;
    if (!spec || !shape) {
      undated.push({
        label: r.name,
        entity: r.euid,
        fact: d.uid,
        via: r.vias[0]!,
        dates: [{ fact: d.uid, date: spec ? c.say.date(spec) : 'unknown' }],
        href,
        ...extra,
        reason: spec ? `${c.say.date(spec)}: it cannot be placed` : 'it has no date',
        ...(category ? { category } : {}),
      });
      return;
    }
    let st = standingOf(c, d);
    if (st.truth === 'true' && r.pids.length) {
      // Its part in it: true if any entry for it is; otherwise the first entry's standing.
      const parts = r.pids.map((p) => standingOf(c, c.svc.store.fact(p)));
      if (!parts.some((ps) => ps.truth === 'true'))
        st = { truth: parts[0]!.truth, reason: `its part in it: ${parts[0]!.reason ?? ''}` };
    }
    marks.push({
      id: d.uid,
      kind: 'event',
      label: r.name,
      date: c.say.date(spec),
      precision: precisionOf(spec),
      shape,
      ...st,
      ...(d.status === 'deduction' ? { canon: 'deduction' as const } : {}),
      ...extra,
      entity: r.euid,
      fact: d.uid,
      href,
      sort: sortOf(shape),
    });
  };
  const parts = new Map<string, Part>();
  for (const r of rows) {
    const key = `${r.eid}|${r.did ?? ''}`;
    let p = parts.get(key);
    if (!p) {
      p = {
        eid: r.eid,
        euid: r.euid,
        name: r.name,
        slug: r.slug,
        did: r.did,
        roles: [],
        vias: [],
        sides: [],
        pids: [],
      };
      parts.set(key, p);
    }
    p.roles.push(r.role);
    p.vias.push(r.via);
    p.pids.push(r.pid);
    const side =
      r.side_entity !== null ? nameOfEntity(c, r.side_entity).display_name : (r.side_text ?? undefined);
    if (side && !p.sides.includes(side)) p.sides.push(side);
  }
  for (const p of parts.values()) one(p);
  // An event's own lane: the event itself.
  if (also && also.type_key === 'event') {
    const ds = c.svc.db
      .prepare<[number], { id: number }>(
        "SELECT id FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0",
      )
      .all(also.id);
    const own = (did: number | null): Part => ({
      eid: also.id,
      euid: also.uid,
      name: also.display_name,
      slug: also.slug,
      did,
      roles: [],
      vias: [self],
      sides: [],
      pids: [],
    });
    if (!ds.length) one(own(null));
    for (const d of ds) one(own(d.id));
  }

  return { marks, undated };
}

/** Every row an entity's lane can have (on or off), unfiltered by range. */
function entityRows(c: Ctx, e: EntityRow, saved: boolean): { drafts: Draft[]; bands: Lane['bands'] } {
  const store = c.svc.store;
  const ids = selfAndLives(c, e.id);
  const lives = ids.slice(1).map((id) => store.entity(id));
  const drafts: Draft[] = [];
  const def = store.typeDef(c.wikiId, e.type_key);
  const person = e.person_id === null && (lives.length > 0 || def?.incarnations === true);

  // Life.
  const life: Draft = {
    id: 'life',
    key: 'life',
    label: person || e.type_key === 'incarnation' ? 'Life' : 'Existence',
    marks: [],
    undated: [],
  };
  const bands: { uid: string; name: string; from: Edge | null; to: Edge | null }[] = [];
  for (const x of lives.length ? lives : [e]) {
    const l = lifeMark(c, x, lives.length ? x.display_name : e.display_name);
    if (l && 'mark' in l) {
      life.marks.push(l.mark);
      if (lives.length && l.mark.shape.kind === 'span')
        bands.push({ uid: x.uid, name: x.display_name, from: l.mark.shape.from, to: l.mark.shape.to });
    }
  }
  if (saved || bands.length) drafts.push(life);

  // Events.
  const ev = eventMarks(c, ids, e.id, e);
  drafts.push({ id: 'events', key: 'events', label: 'Events', ...ev });

  if (!saved) return { drafts, bands };
  // Only a saved timeline may still hold field, relationship and incoming rows.
  const m = ids.map(() => '?').join(', ');
  const facts = c.svc.db
    .prepare<number[], FactRow>(
      `SELECT * FROM facts WHERE subject_id IN (${m}) AND deleted = 0 ORDER BY start_lo, id`,
    )
    .all(...ids);
  const order = new Map<string, number>((def?.fields ?? []).map((f, i) => [f.key, i]));
  const byProp = new Map<string, FactRow[]>();
  for (const f of facts) {
    if (NOT_ROWS.has(f.property)) continue;
    if (e.type_key === 'relationship' && f.property === 'participant') continue;
    const list = byProp.get(f.property) ?? [];
    list.push(f);
    byProp.set(f.property, list);
  }
  const props = [...byProp.keys()].sort(
    (a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b),
  );
  for (const p of props) {
    const field = def ? fieldOf(def, p) : null;
    const label = field?.label ?? p.replace(/_/g, ' ');
    const single = p === 'phase' || p === 'name' || (field?.single ?? SINGLE_VALUED.has(p));
    const list = byProp.get(p)!;
    if (single || list.some((f) => f.value_kind === 'number' || f.value_kind === 'recurring')) {
      const d: Draft = { id: p, key: p, label, marks: [], undated: [] };
      for (const f of list) {
        const x = factMark(
          c,
          f,
          label,
          f.subject_id !== e.id ? { life: store.entity(f.subject_id).display_name } : {},
        );
        if ('mark' in x) d.marks.push(x.mark);
        else d.undated.push(x.undated);
      }
      drafts.push(d);
    } else {
      // One row per value.
      const byValue = new Map<string, Draft>();
      for (const f of list) {
        const v = valueWords(c, f);
        const k =
          f.value_kind === 'entity' && f.value_entity !== null
            ? `e${nameOfEntity(c, f.value_entity).uid}`
            : v.toLowerCase();
        let d = byValue.get(k);
        if (!d) {
          d = { id: `${p}=${k}`, key: p, label: `${label}: ${v}`, marks: [], undated: [] };
          byValue.set(k, d);
        }
        const x = factMark(
          c,
          f,
          label,
          f.subject_id !== e.id ? { life: store.entity(f.subject_id).display_name } : {},
        );
        if ('mark' in x) d.marks.push(x.mark);
        else d.undated.push(x.undated);
      }
      drafts.push(...byValue.values());
    }
  }

  // Relationships: each one's phases (or its participation), on each participant's lane.
  if (e.type_key !== 'relationship') {
    const rels = c.svc.db
      .prepare<number[], { rid: number; pid: number }>(
        `SELECT DISTINCT r.id AS rid, p.id AS pid FROM facts p JOIN entities r ON r.id = p.subject_id
          WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${m})
            AND r.type_key = 'relationship' AND r.deleted = 0 ORDER BY r.id`,
      )
      .all(...ids);
    const done = new Set<number>();
    for (const { rid, pid } of rels) {
      if (done.has(rid)) continue;
      done.add(rid);
      const r = store.entity(rid);
      const d: Draft = {
        id: `rel:${r.uid}`,
        key: 'relationships',
        label: r.display_name,
        marks: [],
        undated: [],
      };
      const phases = c.svc.db
        .prepare<[number], FactRow>(
          "SELECT * FROM facts WHERE subject_id = ? AND property = 'phase' AND deleted = 0 ORDER BY start_lo, id",
        )
        .all(rid);
      for (const f of phases.length ? phases : [store.fact(pid)]) {
        const x = factMark(c, f, phases.length ? 'Phase' : r.display_name, { entity: r.uid });
        if ('mark' in x) d.marks.push(phases.length ? x.mark : { ...x.mark, label: r.display_name });
        else d.undated.push(x.undated);
      }
      drafts.push(d);
    }
  }

  // The facts that name it: the places it controls, an office's holders.
  const incoming = c.svc.db
    .prepare<number[], FactRow>(
      `SELECT f.* FROM facts f JOIN entities s ON s.id = f.subject_id
        WHERE f.value_entity IN (${m}) AND f.deleted = 0 AND s.deleted = 0
          AND f.property IN (${Object.keys(INCOMING)
            .map((k) => `'${k}'`)
            .join(', ')})
        ORDER BY f.property, f.start_lo, f.id LIMIT 2000`,
    )
    .all(...ids);
  const inRows = new Map<string, Draft>();
  for (const f of incoming) {
    const key = `in:${f.property}`;
    let d = inRows.get(key);
    if (!d) {
      d = { id: key, key, label: INCOMING[f.property]!, marks: [], undated: [] };
      inRows.set(key, d);
    }
    const s = store.follow(store.entity(f.subject_id));
    const x = factMark(c, f, s.display_name, { entity: s.uid });
    if ('mark' in x) d.marks.push({ ...x.mark, label: s.display_name });
    else d.undated.push({ ...x.undated, label: s.display_name });
  }
  drafts.push(...inRows.values());
  return { drafts, bands };
}

// ------------------------------------------------------------------------------------------------------ rows in range

function bin(c: Ctx, items: readonly { lo: number; hi: number; name: string }[]): Bin[] {
  const u0 = c.scale.u(Math.max(c.range.lo, c.scale.lo));
  const u1 = c.scale.u(Math.min(c.range.hi, c.scale.hi));
  const n = Math.max(1, Math.min(400, Math.round(c.width / 6)));
  const w = (u1 - u0) / n || 1;
  const counts = new Array<number>(n).fill(0);
  const names: string[][] = Array.from({ length: n }, () => []);
  for (const it of items) {
    const p = Math.max(it.lo, c.range.lo);
    const i = Math.min(n - 1, Math.max(0, Math.floor((c.scale.u(p) - u0) / w)));
    counts[i]!++;
    if (names[i]!.length < 3) names[i]!.push(it.name);
  }
  const out: Bin[] = [];
  for (let i = 0; i < n; i++)
    if (counts[i])
      out.push({
        lo: c.scale.p(u0 + i * w),
        hi: c.scale.p(u0 + (i + 1) * w),
        count: counts[i]!,
        names: names[i]!,
      });
  return out;
}

const inRange = (c: Ctx, m: Mark) => {
  const e = extentOf(m.shape);
  return e.lo < c.range.hi && e.hi > c.range.lo;
};

function continuation(c: Ctx, row: string, key: string) {
  return Buffer.from(JSON.stringify([c.wikiId, c.lane, row, key])).toString('base64url');
}
function rowAfter(c: Ctx, row: string) {
  return c.after?.lane === c.lane && c.after.row === row ? c.after.key : undefined;
}
function finish(c: Ctx, d: Draft): Row {
  const key = (u: Undated) => JSON.stringify([u.fact, u.entity, u.via]);
  const anchor = rowAfter(c, d.id);
  const start = anchor && d.undated.length ? d.undated.findIndex((u) => key(u) === anchor) + 1 : 0;
  if (anchor && d.undated.length && !start)
    throw new WikiError('INVALID', 'The row changed. Restart its undated list.');
  const undated = d.undated.slice(start, start + MAX_UNDATED);
  const marks = d.marks
    .filter((m) => inRange(c, m))
    .sort(
      (a, b) =>
        (a.sequencePos ?? a.sort) - (b.sequencePos ?? b.sort) || (a.sequence ?? 0) - (b.sequence ?? 0),
    );
  const base = {
    id: d.id,
    key: d.key,
    label: d.label,
    total: marks.length,
    undated,
    ...(start + undated.length < d.undated.length
      ? { undatedNext: continuation(c, d.id, key(undated.at(-1)!)) }
      : {}),
    undatedTotal: d.undated.length,
    ...(d.member ? { member: d.member } : {}),
  };
  if (marks.length > (c.list ? LIST_MAX_MARKS : MAX_ROW_MARKS)) {
    const items = marks.map((m) => {
      const e = extentOf(m.shape);
      return { lo: e.lo, hi: e.hi, name: m.label };
    });
    return { ...base, marks: [], bins: bin(c, items) };
  }
  return { ...base, marks };
}

function extentOfDrafts(ds: readonly Draft[]): Range | null {
  let lo = POS_MAX;
  let hi = POS_MIN;
  for (const d of ds)
    for (const m of d.marks) {
      const e = extentOf(m.shape);
      for (const x of [e.lo, e.hi, sortOf(m.shape)])
        if (finite(x)) {
          if (x < lo) lo = x;
          if (x > hi) hi = x;
        }
    }
  return lo <= hi ? { lo, hi: hi > lo ? hi : lo + 1 } : null;
}

function switched(type: string, d: Draft, rows: RowSwitches | undefined): boolean {
  const asked = rows?.[d.key];
  if (asked !== undefined) return asked;
  return defaultOn(type, d.key, d.marks.length > 0);
}

// ------------------------------------------------------------------------------------------------------ lanes

function entityLane(c: Ctx, spec: Extract<LaneSpec, { kind: 'entity' }>): Lane {
  const param = laneParam(spec);
  let e: EntityRow;
  try {
    const { uid } = resolve(c.svc, c.slug, spec.entity);
    e = c.svc.store.follow(c.svc.store.entity(uid));
  } catch (err) {
    // DASH-9: a name two pages share is this lane's question, not the whole timeline's failure.
    if (err instanceof Ambiguous)
      return {
        param,
        spec,
        kind: 'entity',
        name: spec.entity,
        ambiguous: { ref: err.ref, choices: choicesOf(err) },
        bands: [],
        rows: [],
        extent: null,
      };
    if (err instanceof WikiError && err.code === 'NOT_FOUND')
      return {
        param,
        spec,
        kind: 'entity',
        name: spec.entity,
        gone: 'no longer in the wiki',
        bands: [],
        rows: [],
        extent: null,
      };
    throw err;
  }
  if (e.deleted)
    return {
      param,
      spec,
      kind: 'entity',
      name: e.display_name,
      uid: e.uid,
      gone: 'no longer in the wiki',
      bands: [],
      rows: [],
      extent: null,
    };
  // The lane parameter includes its row choices. A saved id on an unrelated
  // request must never enable extra rows, even for the same entity.
  const saved =
    c.saved?.lanes.some((l) => laneParam(l) === param) === true &&
    (c.saved.legacy || Object.keys(spec.rows ?? {}).some((k) => k !== 'events'));
  const { drafts, bands } = entityRows(c, e, saved);
  const type = e.type_key;
  const enabled = (d: Draft) =>
    !saved
      ? d.key === 'events'
      : c.saved?.legacy
        ? switched(type, d, spec.rows)
        : (spec.rows?.[d.key] ?? d.key === 'events');
  return {
    param,
    spec,
    kind: 'entity',
    name: e.display_name,
    uid: e.uid,
    href: readerHref(e.slug),
    type,
    bands,
    // The chart and list show the same rows.
    rows: drafts.filter((d) => enabled(d) && (d.marks.length || d.undated.length)).map((d) => finish(c, d)),
    extent: extentOfDrafts(drafts.filter((d) => enabled(d) || d.key === 'life')),
  };
}

/** A member's row: its life and its events. */
function memberRow(c: Ctx, e: EntityRow, legacy: boolean): Draft {
  const ids = selfAndLives(c, e.id);
  const d: Draft = {
    id: `m:${e.uid}`,
    key: 'member',
    label: e.display_name,
    marks: [],
    undated: [],
    member: { uid: e.uid, name: e.display_name, href: readerHref(e.slug) },
  };
  if (legacy)
    for (const x of ids.length > 1 ? ids.slice(1).map((id) => c.svc.store.entity(id)) : [e]) {
      const l = lifeMark(c, x, x.display_name);
      if (l && 'mark' in l) d.marks.push(l.mark);
    }
  const ev = eventMarks(c, ids, e.id, e);
  d.marks.push(...ev.marks);
  d.undated.push(...ev.undated);
  return d;
}

function membersLane(
  c: Ctx,
  spec: LaneSpec,
  name: string,
  uid: string | undefined,
  members: readonly EntityRow[],
  more: number,
  goneMembers: number,
): Lane {
  const legacy = c.saved?.legacy === true && c.saved.lanes.some((l) => laneParam(l) === laneParam(spec));
  const drafts = members.map((m) => memberRow(c, m, legacy));
  return {
    param: laneParam(spec),
    spec,
    kind: spec.kind,
    name,
    ...(uid ? { uid } : {}),
    bands: [],
    rows: drafts.map((d) => finish(c, d)),
    extent: extentOfDrafts(drafts),
    ...(more > 0 ? { more } : {}),
    ...(goneMembers > 0 ? { goneMembers } : {}),
  };
}

function collectionLane(c: Ctx, spec: Extract<LaneSpec, { kind: 'collection' }>, asOf: ReaderDate): Lane {
  let r;
  try {
    r = collectionRow(c.svc.store, spec.collection);
  } catch {
    r = null;
  }
  if (!r || r.wiki_id !== c.wikiId || r.deleted)
    return {
      param: laneParam(spec),
      spec,
      kind: 'collection',
      name: r ? stateOf(r).title : spec.collection,
      gone: 'no longer in the wiki',
      bands: [],
      rows: [],
      extent: null,
    };
  const s = stateOf(r);
  const members: EntityRow[] = [];
  let gone = 0;
  let total = 0;
  if (s.kind === 'list') {
    for (const i of s.items) {
      try {
        const e = c.svc.store.follow(c.svc.store.entity(i.entity));
        if (e.deleted) gone++;
        else {
          total++;
          if (members.length < MAX_MEMBERS) members.push(e);
        }
      } catch {
        gone++;
      }
    }
  } else {
    const q = Object.fromEntries(
      Object.entries(s.query ?? {}).filter(([, v]) => v !== undefined),
    ) as BrowseFilter;
    const b = browse(c.svc, c.slug, asOf, { ...q, limit: MAX_MEMBERS });
    total = b.total;
    for (const x of b.entities) members.push(c.svc.store.entity(x.uid));
  }
  const lane = membersLane(c, spec, s.title, r.uid, members, total - members.length, gone);
  return s.kind === 'query' ? { ...lane, dynamic: true } : lane;
}

function queryLane(c: Ctx, spec: Extract<LaneSpec, { kind: 'query' }>, asOf: ReaderDate): Lane {
  const q = Object.fromEntries(
    Object.entries(spec.query).filter(([, v]) => v !== undefined && v !== ''),
  ) as BrowseFilter;
  const b = browse(c.svc, c.slug, asOf, { ...q, limit: MAX_MEMBERS });
  const words: string[] = [];
  if (q.type) words.push(c.svc.store.typeDef(c.wikiId, q.type)?.label ?? q.type);
  if (q.species) words.push(`race ${q.species}`);
  if (q.culture) words.push(`culture ${q.culture}`);
  if (q.memberOf) {
    try {
      words.push(`member of ${c.svc.store.follow(c.svc.store.entity(q.memberOf)).display_name}`);
    } catch {
      words.push(`member of ${q.memberOf}`);
    }
  }
  if (q.text) words.push(`names with “${q.text}”`);
  const name = `${words.join(' · ') || 'Every entity'}, as of ${asOf.text}`;
  return membersLane(
    c,
    spec,
    name,
    undefined,
    b.entities.map((x) => c.svc.store.entity(x.uid)),
    b.total - b.entities.length,
    0,
  );
}

/** The whole wiki's dated events, narrowed by a participant's type, a participant, or words in the name. */
function allLane(c: Ctx, spec: Extract<LaneSpec, { kind: 'all' }>): Lane {
  const where = [
    "d.wiki_id = @wiki AND d.property = 'date' AND d.deleted = 0 AND ev.deleted = 0 AND ev.type_key = 'event'",
  ];
  const params: Record<string, string | number> = { wiki: c.wikiId };
  const words: string[] = [];
  if (spec.type) {
    where.push(`EXISTS (SELECT 1 FROM facts p JOIN entities x ON x.id = p.value_entity
       LEFT JOIN entities px ON px.id = x.person_id
      WHERE p.subject_id = ev.id AND p.property = 'participant' AND p.deleted = 0
        AND COALESCE(px.type_key, x.type_key) = @type)`);
    params.type = spec.type;
    words.push(`with a ${(c.svc.store.typeDef(c.wikiId, spec.type)?.label ?? spec.type).toLowerCase()}`);
  }
  if (spec.participant) {
    let uid: string;
    try {
      uid = resolve(c.svc, c.slug, spec.participant).uid;
    } catch (err) {
      // DASH-9: a participant typed as a name two pages share: this lane asks which, and the others are drawn.
      if (!(err instanceof Ambiguous)) throw err;
      return {
        param: laneParam(spec),
        spec,
        kind: 'all',
        name: 'Every event',
        ambiguous: { ref: err.ref, choices: choicesOf(err) },
        bands: [],
        rows: [],
        extent: null,
      };
    }
    const e = c.svc.store.follow(c.svc.store.entity(uid));
    where.push(`EXISTS (SELECT 1 FROM facts p WHERE p.subject_id = ev.id AND p.property = 'participant'
        AND p.deleted = 0 AND p.value_entity IN (SELECT value FROM json_each(@ids)))`);
    params.ids = JSON.stringify(selfAndLives(c, e.id));
    words.push(`with ${e.display_name}`);
  }
  (spec.text ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .forEach((w, i) => {
      where.push(`ev.display_name LIKE @w${i} ESCAPE '\\'`);
      params[`w${i}`] = `%${w.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
    });
  if (spec.text) words.push(`named “${spec.text}”`);
  const base = `FROM facts d JOIN entities ev ON ev.id = d.subject_id WHERE ${where.join(' AND ')}`;
  const placed = `d.value_lo IS NOT NULL AND d.value_lo > ${POS_MIN} AND d.value_hi < ${POS_MAX} AND d.date_problem IS NULL`;
  params.lo = c.range.lo;
  params.hi = c.range.hi;
  const inRangeSql = `${placed} AND d.value_lo < @hi AND d.value_hi > @lo`;
  const total = (
    c.svc.db.prepare(`SELECT COUNT(*) AS n ${base} AND ${inRangeSql}`).get(params) as { n: number }
  ).n;
  const ext = c.svc.db
    .prepare(`SELECT MIN(d.value_lo) AS lo, MAX(d.value_hi) AS hi ${base} AND ${placed}`)
    .get(params) as {
    lo: number | null;
    hi: number | null;
  };
  const row: Draft = { id: 'events', key: 'events', label: 'Events', marks: [], undated: [] };
  let out: Row;
  if (total > (c.list ? LIST_MAX_MARKS : MAX_ROW_MARKS)) {
    const items = c.svc.db
      .prepare(
        `SELECT d.value_lo AS lo, d.value_hi AS hi, ev.display_name AS name ${base} AND ${inRangeSql} ORDER BY d.value_lo, ev.id`,
      )
      .all(params) as { lo: number; hi: number; name: string }[];
    out = {
      id: 'events',
      key: 'events',
      label: 'Events',
      marks: [],
      bins: bin(c, items),
      total,
      undated: [],
      undatedTotal: 0,
    };
  } else {
    const rows = c.svc.db
      .prepare(`SELECT d.id ${base} AND ${inRangeSql} ORDER BY d.value_lo, ev.id`)
      .all(params) as { id: number }[];
    for (const { id } of rows) {
      const d = c.svc.store.fact(id);
      const ev = c.svc.store.entity(d.subject_id);
      const spec2 = JSON.parse(d.value_date!) as DateSpec;
      const shape = momentShape(c, spec2, d.value_lo, d.value_hi);
      if (!shape) continue;
      const category = c.category(ev.id);
      row.marks.push({
        ...c.sequence.info(ev.uid),
        ...(category ? { category } : {}),
        id: d.uid,
        kind: 'event',
        label: ev.display_name,
        date: c.say.date(spec2),
        precision: precisionOf(spec2),
        shape,
        ...standingOf(c, d),
        ...(d.status === 'deduction' ? { canon: 'deduction' as const } : {}),
        entity: ev.uid,
        fact: d.uid,
        href: readerHref(ev.slug),
        sort: sortOf(shape),
      });
    }
    out = finish(c, row);
  }
  // Undated events: none of their date facts placed (or none at all).
  const undatedWhere = `FROM entities ev WHERE ev.wiki_id = @wiki AND ev.deleted = 0 AND ev.type_key = 'event'
      AND NOT EXISTS (SELECT 1 FROM facts d WHERE d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0 AND ${placed})
      ${where
        .slice(1)
        .map((w) => `AND ${w}`)
        .join(' ')}`;
  const uParams = { ...params };
  delete uParams.lo;
  delete uParams.hi;
  const undatedTotal = (
    c.svc.db.prepare(`SELECT COUNT(*) AS n ${undatedWhere}`).get(uParams) as { n: number }
  ).n;
  const candidates = c.svc.db
    .prepare<[Record<string, string | number>], { id: number; uid: string; name: string; slug: string }>(
      `SELECT ev.id,ev.uid,ev.display_name AS name,ev.slug ${undatedWhere} AND ev.id>@after ORDER BY ev.id LIMIT ${MAX_UNDATED + 1}`,
    )
    .all({ ...uParams, after: Number(rowAfter(c, 'events') ?? 0) });
  const more = candidates.length > MAX_UNDATED;
  if (more) candidates.pop();
  const claims = c.svc.db.prepare<[number], { uid: string; value_date: string | null }>(
    "SELECT uid,value_date FROM facts WHERE subject_id=? AND property='date' AND deleted=0 ORDER BY id",
  );
  const undated = candidates.map((r) => {
    const dates = claims.all(r.id).map((f) => ({
      fact: f.uid,
      date: f.value_date ? c.say.date(JSON.parse(f.value_date) as DateSpec) : 'unknown',
    }));
    const category = c.category(r.id);
    return {
      ...c.sequence.info(r.uid),
      label: r.name,
      entity: r.uid,
      href: readerHref(r.slug),
      ...(dates.length ? { fact: dates[0]!.fact, dates } : {}),
      reason: dates.length ? dates.map((d) => d.date).join(' / ') + ' (cannot be placed)' : 'it has no date',
      ...(category ? { category } : {}),
    };
  });
  return {
    param: laneParam(spec),
    spec,
    kind: 'all',
    name: `Every event${words.length ? ` ${words.join(', ')}` : ''}`,
    bands: [],
    rows: [
      {
        ...out,
        undated,
        undatedTotal,
        ...(more ? { undatedNext: continuation(c, 'events', String(candidates.at(-1)!.id)) } : {}),
      },
    ],
    extent: ext.lo !== null && ext.hi !== null ? { lo: ext.lo, hi: ext.hi } : null,
  };
}

// ------------------------------------------------------------------------------------------------------ the scale

const scaleCache = new WeakMap<WikiService, Map<string, { info: TimelineScaleInfo; scale: AgeScale }>>();

/** The overview's scale: the Ages from the calendar, the last to the later of the present and the last dated thing. */
export function timelineScale(svc: WikiService, slug: string): { info: TimelineScaleInfo; scale: AgeScale } {
  const w = svc.wiki(slug);
  // Performance review, finding 5: the cache is keyed on the calendar version, the present and the
  // maximum dated position, which migration 0048 maintains on write in timeline_maxima. It used to
  // be keyed on the latest revision sequence, so any revision at all busted the cache and the
  // rebuild re-scanned every fact for its three maxima. The stored maximum can only overstate the
  // true one (a fact's removal or narrowing never lowers it), which the scale tolerates: it sizes
  // an axis, and the exact scale returns whenever the calendar version changes.
  const maxPos = hasWikiTable(svc.db, 'timeline_maxima')
    ? (svc.db
        .prepare<[number], { max_pos: number }>('SELECT max_pos FROM timeline_maxima WHERE wiki_id = ?')
        .get(w.id)?.max_pos ?? null)
    : // A database built by hand at an older migration: derive the maximum as before.
      maximumDatedPosition(svc.db, w.id);
  const key = `${w.id}:${w.calendar_version}:${maxPos ?? ''}:${w.present ?? ''}`;
  let byWiki = scaleCache.get(svc);
  if (!byWiki) {
    byWiki = new Map();
    scaleCache.set(svc, byWiki);
  }
  const had = byWiki.get(key);
  if (had) return had;
  const cal = svc.calendar(slug);
  const presentAt = svc.present(slug);
  let present: TimelineScaleInfo['present'] = null;
  if (presentAt) {
    try {
      const r = rangeOf(cal, presentAt.date, () => null);
      present = { lo: r.lo, hi: r.hi, text: presentAt.text };
    } catch {
      present = null;
    }
  }
  const last = maxPos;
  let end = Math.max(present?.hi ?? POS_MIN, last ?? POS_MIN);
  const e = cal.calendar.engine;
  if (!finite(end)) end = cal.fromEngine(e.maxMinute + 1);
  // To the end of that year.
  try {
    end = cal.yearRange(e.kcyOf(cal.toEngine(end - 1))).hi;
  } catch {
    /* the last year of the calendar */
  }
  const def = svc.db
    .prepare<[number, number], { definition: string }>(
      'SELECT definition FROM calendars WHERE wiki_id = ? AND version = ?',
    )
    .get(w.id, w.calendar_version!);
  const ages = agesOf(cal, end);
  const out = {
    info: {
      calendar: {
        version: cal.version,
        definition: def ? (JSON.parse(def.definition) as unknown) : cal.definition,
      },
      ages,
      end,
      present,
    },
    scale: new AgeScale(ages),
  };
  if (byWiki.size > 8) byWiki.clear();
  byWiki.set(key, out);
  return out;
}

// ------------------------------------------------------------------------------------------------------ the view

export interface TimelineRequest {
  /** Only lanes read from an owner's saved timeline may draw its previous rows. */
  readonly saved?: { lanes: readonly LaneSpec[]; legacy: boolean };
  readonly lanes: readonly LaneSpec[];
  /** The range shown, as positions (default: the whole overview). */
  readonly lo?: number;
  readonly hi?: number;
  /** The view's width in pixels (bins are about 6 pixels wide). */
  readonly width?: number;
  /** The reader's date: a saved query's members are those as of it. */
  readonly asOf: ReaderDate;
  /**
   * R1.2 (ADR 0151): for the list: every mark of a
   * row up to {@link LIST_MAX_MARKS} rather than bins. The marks themselves are the same.
   */
  readonly list?: boolean;
  readonly undatedAfter?: string;
}

export interface TimelineView {
  readonly lanes: readonly Lane[];
  readonly range: Range;
  /** The reader's date, where the as-of cursor stands (null: it cannot be placed). */
  readonly cursor: { readonly lo: number; readonly hi: number; readonly text: string } | null;
}

/** The lanes of a timeline, their rows and marks in the range. */
export function timelineView(svc: WikiService, slug: string, r: TimelineRequest): TimelineView {
  if (r.lanes.length > MAX_LANES)
    throw new WikiError(
      'INVALID',
      `A timeline has at most ${MAX_LANES} lanes; this asks for ${r.lanes.length}.`,
    );
  const w = svc.wiki(slug);
  const { scale } = timelineScale(svc, slug);
  const ctxU = svc.undatedContext(w.id);
  const lo = r.lo !== undefined && Number.isFinite(r.lo) ? Math.max(r.lo, scale.lo) : scale.lo;
  const hi = r.hi !== undefined && Number.isFinite(r.hi) ? Math.min(r.hi, scale.hi) : scale.hi;
  const range = hi > lo ? { lo, hi } : { lo: scale.lo, hi: scale.hi };
  let cursor: TimelineView['cursor'] = null;
  try {
    const at = svc.asOfRange(slug, r.asOf.spec);
    if (finite(at.lo) && finite(at.hi)) cursor = { lo: at.lo, hi: at.hi, text: r.asOf.text };
  } catch {
    cursor = null;
  }
  let after: Ctx['after'];
  if (r.undatedAfter) {
    let a: unknown;
    try {
      a = JSON.parse(Buffer.from(r.undatedAfter, 'base64url').toString());
    } catch {
      a = null;
    }
    if (
      !Array.isArray(a) ||
      a[0] !== w.id ||
      typeof a[1] !== 'string' ||
      typeof a[2] !== 'string' ||
      typeof a[3] !== 'string'
    )
      throw new WikiError('INVALID', 'Restart the undated list.');
    after = { lane: a[1], row: a[2], key: a[3] };
  }
  const context: Ctx = {
    lane: '',
    ...(after ? { after } : {}),
    sequence: eventSequence(svc.store, w.id),
    saved: r.saved,
    svc,
    slug,
    wikiId: w.id,
    say: describer(svc.store, w.id),
    spans: new LifeSpans(svc.store, w.id),
    undated: ctxU,
    cal: svc.calendar(slug),
    at: cursor,
    present: ctxU.present,
    range,
    scale,
    width: Math.max(100, Math.min(4000, r.width ?? 1200)),
    category: categoryReader(svc),
    list: r.list === true,
  };
  const lanes = r.lanes.map((l) => {
    const c = { ...context, lane: laneParam(l) };
    switch (l.kind) {
      case 'entity':
        return entityLane(c, l);
      case 'collection':
        return collectionLane(c, l, r.asOf);
      case 'query':
        return queryLane(c, l, r.asOf);
      case 'all':
        return allLane(c, l);
    }
  });
  if (after && !lanes.some((l) => l.param === after.lane && l.rows.some((row) => row.id === after.row)))
    throw new WikiError('INVALID', 'Restart the undated list with the same lanes.');
  return { lanes, range, cursor };
}

// ------------------------------------------------------------------------------------------------------ together

export interface Together {
  readonly a: string;
  readonly b: string;
  readonly from: string;
  readonly to: string;
  readonly certain: boolean;
  readonly words: string;
}

/** What a mark says as one side of an overlap: “Mehrana alive”, “Soraya: Office held Empress”. */
function overlapWords(lane: Lane, row: Row, m: Mark): string {
  if (m.kind === 'life') return `${m.label} alive`;
  if (m.kind === 'event') return m.label;
  const who = row.member?.name ?? lane.name;
  if (row.key.startsWith('in:')) return `${who}: ${row.label.toLowerCase()} ${m.label}`;
  if (row.key === 'relationships') return `${who}: ${m.label.toLowerCase()} (${row.label})`;
  if (row.label.includes(':')) return `${who}: ${row.label}`;
  return `${who}: ${row.label.toLowerCase()} ${m.label}`;
}

/** The certain and possible stretch of a span-like mark (null: a moment, not a stretch). */
function stretch(m: Mark): { outer: Range; inner: Range | null } | null {
  const s = m.shape;
  if (s.kind !== 'span' || !s.from || !s.to) return null;
  const outer = { lo: s.lead ? (s.lead.lo ?? s.from.lo) : s.from.lo, hi: s.to.hi };
  const inner = s.from.hi < s.to.lo ? { lo: s.from.hi, hi: s.to.lo } : null;
  return outer.hi > outer.lo ? { outer, inner } : null;
}

/**
 * Overlaps between the lanes' stretches (lives, offices, reigns, phases, spans): “Mehrana alive while Soraya reigned:
 * 4A 520 – 4A 600”. Certain where both are certain then; otherwise possible. At most `limit`.
 */
export function together(svc: WikiService, slug: string, lanes: readonly Lane[], limit = 40): Together[] {
  const cal = svc.calendar(slug);
  const items = lanes.map((l) =>
    l.rows.flatMap((r) =>
      r.marks.flatMap((m) => {
        const s = stretch(m);
        return s ? [{ words: overlapWords(l, r, m), ...s }] : [];
      }),
    ),
  );
  const say = (lo: number, hi: number) => {
    // Said at the precision the stretch warrants: years for long ones, days for short ones.
    const days = (hi - lo) / cal.perDay;
    const detail = days > 3 * 365 ? 1 : days > 60 ? 2 : 3;
    return { from: cal.format(lo, detail), to: cal.format(Math.max(lo, hi - 1), detail) };
  };
  const out: Together[] = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++)
      for (const a of items[i]!)
        for (const b of items[j]!) {
          const lo = Math.max(a.outer.lo, b.outer.lo);
          const hi = Math.min(a.outer.hi, b.outer.hi);
          if (!(hi > lo)) continue;
          const certain =
            a.inner !== null &&
            b.inner !== null &&
            Math.min(a.inner.hi, b.inner.hi) > Math.max(a.inner.lo, b.inner.lo);
          const cl = certain ? Math.max(a.inner!.lo, b.inner!.lo) : lo;
          const ch = certain ? Math.min(a.inner!.hi, b.inner!.hi) : hi;
          const w = say(cl, ch);
          out.push({
            a: a.words,
            b: b.words,
            ...w,
            certain,
            words: `${a.words} while ${b.words}: ${w.from}–${w.to}${certain ? '' : ' (possibly)'}`,
          });
          if (out.length >= limit) return out;
        }
  return out;
}

// ------------------------------------------------------------------------------------------------------ one mark

/** A mark's panel: an event (its participants by side, where it is told) or a fact (its view, where it is told). */
export function timelineMark(svc: WikiService, slug: string, ref: string, asOf: ReaderDate) {
  const w = svc.wiki(slug);
  const kind = ref.startsWith('f_') ? 'fact' : 'entity';
  const say = describer(svc.store, w.id);
  const told = (blocks: readonly string[]) =>
    blocks.slice(0, 20).flatMap((b) => {
      try {
        const blk = svc.store.block(b);
        const doc = svc.store.document(blk.document_id);
        if (blk.deleted || doc.deleted) return [];
        const owner = doc.entity_id !== null ? svc.store.entity(doc.entity_id) : null;
        const text = blk.text.length > 240 ? `${blk.text.slice(0, 240)}…` : blk.text;
        return [
          {
            block: blk.uid,
            document: doc.uid,
            documentName: doc.name,
            passage: text,
            href: owner
              ? `${readerHref(owner.slug)}/${doc.uid}#${blk.uid}`
              : `/ui/w/doc/${doc.uid}#${blk.uid}`,
          },
        ];
      } catch {
        return [];
      }
    });
  if (kind === 'fact') {
    const f = svc.store.fact(ref);
    if (f.wiki_id !== w.id || f.deleted) throw new WikiError('NOT_FOUND', `No fact ${ref}.`);
    const subject = svc.store.follow(svc.store.entity(f.subject_id));
    if (subject.type_key === 'event' && f.property === 'date')
      return timelineMark(svc, slug, subject.uid, asOf);
    const view = svc.factView(f, say);
    return {
      kind: 'fact' as const,
      fact: view,
      subject: {
        uid: subject.uid,
        name: subject.display_name,
        href: readerHref(subject.slug),
        type: subject.type_key,
      },
      told: told(view.sources ?? []),
    };
  }
  const { uid } = resolve(svc, slug, ref);
  const e = svc.store.follow(svc.store.entity(uid));
  const dates = svc.db
    .prepare<[number], FactRow>(
      "SELECT * FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0 ORDER BY id",
    )
    .all(e.id);
  const q = svc.asOfRange(slug, asOf.spec);
  const sides = participantsInPanel(svc, w.id, e.id, dates, q);
  const mentions = svc.db
    .prepare<[number], { uid: string }>(
      `SELECT DISTINCT b.uid FROM refs r JOIN blocks b ON b.id = r.from_id JOIN documents d ON d.id = b.document_id
        WHERE r.from_kind = 'block' AND r.to_kind = 'entity' AND r.rel = 'mention' AND r.to_id = ?
          AND b.deleted = 0 AND d.deleted = 0 ORDER BY b.id LIMIT 20`,
    )
    .all(e.id)
    .map((r) => r.uid);
  const sources = dates.flatMap((d) => JSON.parse(d.sources) as string[]);
  return {
    kind: 'event' as const,
    event: {
      uid: e.uid,
      name: e.display_name,
      href: readerHref(e.slug),
      type: e.type_key,
      dates: dates.map((d) => ({
        ...svc.factView(d, say),
        precision: d.value_date ? precisionOf(JSON.parse(d.value_date) as DateSpec) : 'unknown',
      })),
    },
    sides,
    told: told([...new Set([...sources, ...mentions])]),
  };
}

/** The participants by side, judged at the event's own date where it has one (else the reader's). */
function participantsInPanel(
  svc: WikiService,
  wikiId: number,
  eventId: number,
  dates: readonly FactRow[],
  q: Range,
) {
  const d = dates.find((x) => x.value_lo !== null && finite(x.value_lo) && finite(x.value_hi ?? POS_MAX));
  const at = d ? { lo: d.value_lo!, hi: d.value_hi! } : q;
  return participantsBySide(svc, wikiId, eventId, at);
}

// ------------------------------------------------------------------------------------------------------ for agents

export interface TimelineItem extends EventLinks {
  readonly lane: string;
  readonly row: string;
  readonly uid: string;
  readonly name: string;
  readonly date: string;
  readonly precision: string;
  readonly truth: Standing;
  readonly reason?: string;
  readonly role?: string;
  readonly side?: string;
  readonly life?: string;
  /** R1.2 (ADR 0151): an event's category. */
  readonly category?: string;
}

/** Every mark of the lanes, flattened in lane order then date order (bins said as counts), for paging. */
export function timelineItems(v: TimelineView): { items: TimelineItem[]; binned: string[]; undated: number } {
  const items: TimelineItem[] = [];
  const binned: string[] = [];
  let undated = 0;
  for (const l of v.lanes)
    for (const r of l.rows) {
      undated += r.undatedTotal;
      if (r.bins) {
        binned.push(
          `${l.name} · ${r.label}: ${r.total} marks in the range; narrow the range (from, to) to list them`,
        );
        continue;
      }
      for (const m of r.marks)
        items.push({
          lane: l.name,
          row: r.member?.name ?? r.label,
          uid: m.entity && m.kind === 'event' ? m.entity : (m.fact ?? m.entity ?? m.id),
          name: m.label,
          date: m.date,
          precision: m.precision,
          truth: m.truth,
          ...(m.reason ? { reason: m.reason } : {}),
          ...(m.after ? { after: m.after } : {}),
          ...(m.followedBy ? { followedBy: m.followedBy } : {}),
          ...(m.role ? { role: m.role } : {}),
          ...(m.side ? { side: m.side } : {}),
          ...(m.life ? { life: m.life } : {}),
          ...(m.category ? { category: m.category } : {}),
        });
    }
  return { items, binned, undated };
}
