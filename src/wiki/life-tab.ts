/**
 * FB-147 (the owner's decision of 22 December 2026): a person's Life tab, their life told in chapters, one for each name
 * they bore, with each chapter's offices, homes, people and turning points. It shows what is recorded and adds nothing
 * to canon: every line is a fact (or a relationship's participation) as stored, dated as it is recorded, and an event
 * joins a line only when it falls on the same day.
 *
 * - Each life (headed "First life", "Second life"… when there are several), with its birth and death; the one the
 *   reader's date falls in is open.
 * - Chapters: one for each lived name of that life, in the order the page's names already have (`nameOrder`). A chapter
 *   runs from its name's start to the next one's. A name placed only by the order keeps its place ("Dates not known");
 *   a name with neither a date nor a place is in "Also known as". Retrospective names and aliases are not chapters.
 * - Lines: offices, titles, memberships, allegiance, homes, culture, state of life and divinity that began or ended, and
 *   relationships that began or ended (named by the other person, with the phase's first words). A fact already running
 *   when a chapter opened is not repeated; offices still held are named at its head.
 * - Turning points: an event on the day of a line joins it; the rest are counted at the chapter's foot.
 * - Open points about a fact in the chapter show there, in their own words.
 * - The portrait at the chapter's last day (the reader's date for the present chapter), where it differs from the one
 *   before.
 *
 * One query for each kind of fact (names, facts, relationships, events, points), never one for each line.
 */
import { describer, judge } from './asof.js';
import { POS_MAX, POS_MIN, type DateSpec } from './dates.js';
import { portraitAt } from './gallery.js';
import { imageUrlOf } from './images/store.js';
import { datedName, endedName, orderOf, type NameRow } from './name-order.js';
import { resolve, type ReaderDate } from './reader.js';
import { readerHref } from './render.js';
import type { WikiService } from './service.js';
import type { EntityRow, FactRow } from './store.js';

/** The fields a chapter's lines come from, with their icon and their words when they begin and end. */
const FIELDS: Record<string, { icon: LifeIcon; began: (x: string) => string; ended: (x: string) => string }> =
  {
    office: { icon: 'office', began: (x) => `Became ${x}`, ended: (x) => `No longer ${x}` },
    title: { icon: 'title', began: (x) => `Took the title ${x}`, ended: (x) => `Gave up the title ${x}` },
    member_of: { icon: 'member', began: (x) => `Joined ${x}`, ended: (x) => `Left ${x}` },
    allegiance: {
      icon: 'allegiance',
      began: (x) => `Sworn to ${x}`,
      ended: (x) => `No longer sworn to ${x}`,
    },
    residence: { icon: 'home', began: (x) => `Settled in ${x}`, ended: (x) => `Left ${x}` },
    culture: { icon: 'culture', began: (x) => `Took up ${x} ways`, ended: (x) => `Gave up ${x} ways` },
    life_state: { icon: 'life', began: (x) => `Became ${x}`, ended: (x) => `No longer ${x}` },
    divinity: { icon: 'divine', began: (x) => `Divinity: ${x}`, ended: (x) => `Divinity ended: ${x}` },
  };
export const LIFE_FIELDS = Object.keys(FIELDS);

export type LifeIcon =
  'office' | 'title' | 'member' | 'allegiance' | 'home' | 'culture' | 'life' | 'divine' | 'person';

/** When a chapter has more lines than this, it is divided by Age, then by century of that Age. */
export const CHAPTER_LINES = 12;
/** An open point's words are cut to about this many characters (the rest behind "more"). */
export const POINT_WORDS = 120;
/** The most characters of a life wiki_entity gives at once (lifeFrom continues it). */
export const LIFE_TEXT_MAX = 12_000;

export interface LifeEventLink {
  readonly uid: string;
  readonly name: string;
  readonly href: string;
  readonly date: string | null;
}

export interface LifeLine {
  readonly icon: LifeIcon;
  /** What changed, in words ("Became Empress of Tianluo"). */
  readonly words: string;
  /** Its date as recorded ("between 3A 67 and Zahras 5th, 3A 78"). */
  readonly date: string;
  /** The fact (or facts: an office and a title of the same words) behind it, for the owner's fact menu. */
  readonly facts: readonly string[];
  /** The entity it names (an office, a place, the other person), to follow. */
  readonly link?: { readonly uid: string; readonly name: string; readonly href: string };
  /** Events on the same day, as links ("Adopted by Mira Solenne"). */
  readonly events: readonly LifeEventLink[];
  /** Only when it is in doubt: contested or unresolved, with the reason. */
  readonly doubt?: { readonly truth: string; readonly reason?: string };
  /** For ordering: the earliest moment of its date. */
  readonly at: number;
}

export interface LifeChapterPart {
  /** The Age, and the century of that Age, when a long chapter is divided (null: not divided). */
  readonly age: string | null;
  readonly century: string | null;
  readonly lines: readonly LifeLine[];
}

export interface LifeUnknown {
  readonly point: string;
  readonly text: string;
  /** The facts of the chapter it is about. */
  readonly facts: readonly string[];
}

export interface LifeChapter {
  /** The name (the fact it is, to edit). */
  readonly name: string;
  readonly fact: string | null;
  /** Its dates in the calendar's words, or "Dates not known". */
  readonly dates: string;
  readonly dated: boolean;
  /** Offices held when it opened ("Still Empress of Tianluo"). */
  readonly still: readonly { readonly name: string; readonly href?: string; readonly fact: string }[];
  readonly parts: readonly LifeChapterPart[];
  /** Events in the chapter that joined no line. */
  readonly events: readonly LifeEventLink[];
  readonly unknowns: readonly LifeUnknown[];
  readonly portrait?: {
    readonly uid: string;
    readonly name: string;
    readonly src: string;
    readonly href: string;
  };
  /** It holds the reader's date: "Now, 5A 931" or "At 5A 900". */
  readonly now?: string;
}

export interface LifeStory {
  readonly uid: string;
  readonly ordinal: number | null;
  /** "First life"… (null when the person has one life). */
  readonly heading: string | null;
  readonly name: string;
  readonly href: string;
  readonly born: string | null;
  readonly died: string | null;
  /** The reader's date falls in it (or, when none does, it is the one shown open). */
  readonly open: boolean;
  readonly chapters: readonly LifeChapter[];
  readonly alsoKnownAs: readonly { readonly name: string; readonly fact: string }[];
}

export interface LifeTab {
  readonly uid: string;
  readonly name: string;
  readonly date: ReaderDate;
  readonly lives: readonly LifeStory[];
}

const ORDINALS = [
  'First',
  'Second',
  'Third',
  'Fourth',
  'Fifth',
  'Sixth',
  'Seventh',
  'Eighth',
  'Ninth',
  'Tenth',
];
export const lifeHeading = (n: number): string => (ORDINALS[n - 1] ?? `Life ${n},`) + ' life';

const key = (s: string) => s.normalize('NFC').trim().toLocaleLowerCase();
const isDated = (json: string | null) =>
  json !== null && (JSON.parse(json) as { kind: string }).kind !== 'unknown';

/** Whether a person (or one of its lives) has at least two dated lines to show: the Life tab's test. */
export function hasLifeLines(svc: WikiService, ids: readonly number[]): boolean {
  if (!ids.length) return false;
  const m = ids.map(() => '?').join(', ');
  const dated = (col: string) =>
    `(CASE WHEN ${col} IS NOT NULL AND json_extract(${col}, '$.kind') != 'unknown' THEN 1 ELSE 0 END)`;
  const fields = LIFE_FIELDS.map((f) => `'${f}'`).join(', ');
  const row = svc.db
    .prepare<number[], { n: number | null }>(
      `SELECT ifnull((SELECT SUM(${dated('start_date')} + ${dated('end_date')}) FROM facts
                WHERE subject_id IN (${m}) AND property IN (${fields}) AND deleted = 0), 0)
            + ifnull((SELECT SUM(${dated('f.start_date')} + ${dated('f.end_date')}) FROM facts f
                 JOIN entities r ON r.id = f.subject_id
                WHERE f.property = 'participant' AND f.deleted = 0 AND f.value_entity IN (${m})
                  AND r.type_key = 'relationship' AND r.deleted = 0), 0) AS n`,
    )
    .get(...ids, ...ids);
  return (row?.n ?? 0) >= 2;
}

interface Bound {
  readonly row: EntityRow;
  readonly lo: number;
  readonly hi: number;
  readonly born: string | null;
  readonly died: string | null;
}

/** The Life tab of a person (or of a life read on its own: its person's). */
export function lifeTab(svc: WikiService, slug: string, ref: string, date: ReaderDate): LifeTab {
  const w = svc.wiki(slug);
  const say = describer(svc.store, w.id);
  const ctx = svc.undatedContext(w.id);
  const cal = svc.store.calendar(w.id);
  const words = (json: string | null): string | null => {
    if (!json) return null;
    try {
      return say.date(JSON.parse(json) as DateSpec);
    } catch {
      return null;
    }
  };
  let e = svc.store.entity(resolve(svc, slug, ref).uid);
  if (e.person_id !== null) e = svc.store.entity(e.person_id);
  const q = svc.asOfRange(slug, date.spec);
  const lifeRows = svc.db
    .prepare<[number], EntityRow>(
      'SELECT * FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal, id',
    )
    .all(e.id);
  const records = lifeRows.length ? lifeRows : [e];
  const ids = [e.id, ...lifeRows.map((l) => l.id)];
  const m = ids.map(() => '?').join(', ');

  // Each life's span, from its birth and death.
  const spans = svc.db
    .prepare<
      number[],
      {
        subject_id: number;
        property: string;
        value_date: string | null;
        lo: number | null;
        hi: number | null;
      }
    >(
      `SELECT subject_id, property, value_date, value_lo AS lo, value_hi AS hi FROM facts
        WHERE subject_id IN (${m}) AND property IN ('born', 'died') AND deleted = 0 ORDER BY id`,
    )
    .all(...ids);
  const bounds: Bound[] = records.map((row) => {
    const born = spans.find((s) => s.subject_id === row.id && s.property === 'born');
    const died = spans.find((s) => s.subject_id === row.id && s.property === 'died');
    return {
      row,
      lo: born?.lo ?? POS_MIN,
      hi: died?.hi ?? POS_MAX,
      born: words(born?.value_date ?? null),
      died: words(died?.value_date ?? null),
    };
  });
  /** The life a moment of the person's own falls in (the last one begun by then, else the first). */
  const lifeAt = (at: number): Bound => {
    let found = bounds[0]!;
    for (const b of bounds) if (b.lo <= at) found = b;
    return found;
  };
  const lifeOfSubject = (subject: number, at: number): Bound =>
    bounds.find((b) => b.row.id === subject && subject !== e.id) ?? lifeAt(at);

  // Names: each life's lived names, and the person's that fall in it (all of them with one life).
  const nameRows = svc.db
    .prepare<number[], NameRow & { subject_id: number }>(
      `SELECT id, uid, subject_id, value_text, role, start_date, end_date, start_lo, start_hi, end_lo, end_hi FROM facts
        WHERE subject_id IN (${m}) AND property = 'name' AND deleted = 0 AND ifnull(role, '') NOT IN ('alias', 'retrospective')
        ORDER BY start_lo, id`,
    )
    .all(...ids);

  // The line facts, all kinds at once.
  const factRows = svc.db
    .prepare<number[], FactRow>(
      `SELECT * FROM facts WHERE subject_id IN (${m}) AND deleted = 0
          AND property IN (${LIFE_FIELDS.map((f) => `'${f}'`).join(', ')}) ORDER BY start_lo, id`,
    )
    .all(...ids);
  const entityNames = new Map<number, EntityRow>();
  const named = (id: number) => {
    let r = entityNames.get(id);
    if (!r) {
      r = svc.store.follow(svc.store.entity(id));
      entityNames.set(id, r);
    }
    return r;
  };

  // Relationships: each participation of the person or a life, with the other participants and the phases.
  const parts = svc.db
    .prepare<number[], FactRow & { rel_uid: string; rel_name: string; rel_slug: string }>(
      `SELECT f.*, r.uid AS rel_uid, r.display_name AS rel_name, r.slug AS rel_slug FROM facts f
         JOIN entities r ON r.id = f.subject_id
        WHERE f.property = 'participant' AND f.deleted = 0 AND f.value_entity IN (${m})
          AND r.type_key = 'relationship' AND r.deleted = 0 ORDER BY f.id`,
    )
    .all(...ids);
  const relIds = [...new Set(parts.map((p) => p.subject_id))];
  const relFacts = relIds.length
    ? svc.db
        .prepare<number[], FactRow>(
          `SELECT * FROM facts WHERE subject_id IN (${relIds.map(() => '?').join(', ')}) AND deleted = 0
              AND property IN ('participant', 'phase') ORDER BY start_lo, id`,
        )
        .all(...relIds)
    : [];

  // Events it (or a life) took part in, with their dates.
  const events = svc.db
    .prepare<
      number[],
      {
        uid: string;
        name: string;
        slug: string;
        via: number;
        value_date: string | null;
        lo: number | null;
        hi: number | null;
      }
    >(
      `SELECT ev.uid, ev.display_name AS name, ev.slug, p.value_entity AS via, d.value_date, d.value_lo AS lo, d.value_hi AS hi
         FROM facts p JOIN entities ev ON ev.id = p.subject_id
         LEFT JOIN facts d ON d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0
        WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${m})
          AND ev.type_key = 'event' AND ev.deleted = 0
        GROUP BY ev.id ORDER BY d.value_lo, ev.id`,
    )
    .all(...ids)
    .filter(
      (r) =>
        r.lo !== null && r.value_date !== null && (JSON.parse(r.value_date) as DateSpec).kind !== 'unknown',
    );

  // Open points about its facts.
  const pointRows = svc.db
    .prepare<number[], { uid: string; text: string; fact: string }>(
      `SELECT p.uid, p.text, f.uid AS fact FROM points p JOIN point_items pi ON pi.point_id = p.id AND pi.item_kind = 'fact'
         JOIN facts f ON f.id = pi.item_id
        WHERE p.state = 'open' AND f.subject_id IN (${m}) AND f.deleted = 0
       UNION
       SELECT p.uid, p.text, f.uid AS fact FROM facts f JOIN points p ON p.id = f.point_id
        WHERE p.state = 'open' AND f.subject_id IN (${m}) AND f.deleted = 0`,
    )
    .all(...ids, ...ids);

  // ------------------------------------------------------------------------------------------- lines, per life

  interface Pending extends Omit<LifeLine, 'events'> {
    readonly life: Bound;
    readonly lo: number;
    readonly hi: number;
    readonly property: string;
  }
  const lines: Pending[] = [];
  const doubtOf = (f: FactRow, lo: number, hi: number) => {
    const j = judge(svc.store, f, { lo, hi: Math.max(hi, lo + 1) }, say, ctx);
    return j.truth === 'contested' || j.truth === 'unresolved'
      ? { doubt: { truth: j.truth, ...(j.reason ? { reason: j.reason } : {}) } }
      : {};
  };
  const valueOf = (f: FactRow) => {
    if (f.value_entity !== null) {
      const v = named(f.value_entity);
      return { text: v.display_name, link: { uid: v.uid, name: v.display_name, href: readerHref(v.slug) } };
    }
    return { text: f.value_text ?? (f.value_number !== null ? String(f.value_number) : '') };
  };
  for (const f of factRows) {
    const def = FIELDS[f.property]!;
    const v = valueOf(f);
    if (!v.text) continue;
    for (const side of ['start', 'end'] as const) {
      const json = side === 'start' ? f.start_date : f.end_date;
      if (!isDated(json)) continue;
      const lo = side === 'start' ? f.start_lo : f.end_lo;
      const hi = side === 'start' ? f.start_hi : f.end_hi;
      lines.push({
        life: lifeOfSubject(f.subject_id, lo),
        lo,
        hi,
        at: lo,
        property: f.property,
        icon: def.icon,
        words: (side === 'start' ? def.began : def.ended)(v.text),
        date: words(json) ?? '',
        facts: [f.uid],
        ...(v.link ? { link: v.link } : {}),
        ...doubtOf(f, lo, hi),
      });
    }
  }
  // Relationships: named by the other person, with the phase's first words.
  const own = new Set(ids);
  for (const p of parts) {
    const others = relFacts.filter(
      (o) => o.property === 'participant' && o.value_entity !== null && !own.has(o.value_entity),
    );
    const phases = relFacts.filter((o) => o.subject_id === p.subject_id && o.property === 'phase');
    const other = others.find((o) => o.subject_id === p.subject_id);
    const who = other?.value_entity != null ? named(other.value_entity) : null;
    const otherWho = who?.person_id != null ? named(who.person_id) : who;
    for (const side of ['start', 'end'] as const) {
      const json = side === 'start' ? p.start_date : p.end_date;
      if (!isDated(json)) continue;
      const lo = side === 'start' ? p.start_lo : p.end_lo;
      const hi = side === 'start' ? p.start_hi : p.end_hi;
      const phase =
        side === 'start'
          ? (phases.find((ph) => ph.start_lo >= lo && ph.start_lo < Math.max(hi, p.end_lo)) ??
            phases.find((ph) => ph.start_lo <= lo && ph.end_hi > lo))
          : undefined;
      const first = phase?.value_text ? firstWords(phase.value_text) : null;
      const whom = otherWho?.display_name ?? p.rel_name;
      lines.push({
        life: lifeOfSubject(p.value_entity!, lo),
        lo,
        hi,
        at: lo,
        property: 'participant',
        icon: 'person',
        words:
          side === 'start'
            ? first
              ? key(first).includes(key(whom))
                ? first
                : `${whom}: ${first}`
              : otherWho
                ? `Bound to ${whom}`
                : `${p.rel_name} began`
            : otherWho
              ? `Parted from ${whom}`
              : `${p.rel_name} ended`,
        date: words(json) ?? '',
        facts: [p.uid, ...(phase ? [phase.uid] : [])],
        link: otherWho
          ? { uid: otherWho.uid, name: otherWho.display_name, href: readerHref(otherWho.slug) }
          : { uid: p.rel_uid, name: p.rel_name, href: readerHref(p.rel_slug) },
        ...doubtOf(p, lo, hi),
      });
    }
  }
  // An office and a title of the same words from the same day are one line.
  const merged: Pending[] = [];
  for (const l of lines.sort((a, b) => a.lo - b.lo || a.hi - b.hi)) {
    if (l.property === 'title') {
      const office = lines.find(
        (o) =>
          o.property === 'office' &&
          o.lo === l.lo &&
          o.hi === l.hi &&
          o.link &&
          key(o.link.name) === key(l.words.replace(/^(Took the title|Gave up the title) /, '')) &&
          o.words.startsWith('Became') === l.words.startsWith('Took'),
      );
      if (office) {
        const at = merged.indexOf(office);
        if (at >= 0) merged[at] = { ...office, facts: [...office.facts, ...l.facts] };
        else (office as { facts: readonly string[] }).facts = [...office.facts, ...l.facts];
        continue;
      }
    }
    merged.push(l);
  }

  // ------------------------------------------------------------------------------------------- the lives

  const present = bounds.find((b) => b.lo < q.hi && b.hi > q.lo && (b.lo !== POS_MIN || b.hi !== POS_MAX));
  const openLife = present ?? [...bounds].reverse().find((b) => b.lo <= q.lo) ?? bounds[0]!;
  const usedEvents = new Set<string>();
  const lives: LifeStory[] = bounds.map((b) => {
    // The names of this life (and the person's that fall in it), in the page's order.
    const single = bounds.length === 1;
    const candidates = nameRows.filter((n) => {
      if (n.subject_id === b.row.id) return true;
      if (n.subject_id !== e.id) return false;
      if (single) return true;
      const at = datedName(n) ? (isDated(n.start_date) ? n.start_lo : n.end_lo) : null;
      return at !== null && at >= b.lo && at < b.hi;
    });
    // The same name on the person and the life is one name (the dated one, else the life's).
    const byWords = new Map<string, NameRow>();
    for (const n of candidates) {
      const k = key(n.value_text ?? '');
      if (!k) continue;
      const had = byWords.get(k);
      if (!had || (!datedName(had) && datedName(n))) byWords.set(k, n);
    }
    const rows = candidates.filter((n) => byWords.get(key(n.value_text ?? '')) === n);
    const order = orderOf(rows);
    const placedRows =
      rows.length === 1
        ? rows
        : order.sequence.filter((r) => datedName(r) || (order.ordered && order.standing.get(r.id) !== 'aka'));
    const aka = rows.filter((r) => !placedRows.includes(r));
    const heads: { name: string; fact: string | null; row: NameRow | null }[] = placedRows.length
      ? placedRows.map((r) => ({ name: r.value_text ?? '', fact: r.uid, row: r }))
      : [{ name: b.row.display_name, fact: null, row: null }];

    // Each chapter's opening moment: its start, else (the first) the life's, else unknown.
    const from = heads.map((h, i) => {
      if (!h.row) return b.lo;
      if (isDated(h.row.start_date)) return h.row.start_lo;
      if (i === 0) return b.lo;
      return null;
    });
    const until = heads.map((_, i) => {
      for (let j = i + 1; j < heads.length; j++) if (from[j] !== null) return from[j]!;
      const r = heads[i]!.row;
      return r && endedName(r) && i === heads.length - 1 ? r.end_hi : b.hi;
    });
    const chapterOf = (lo: number) => {
      let at = 0;
      for (let i = 0; i < heads.length; i++) if (from[i] !== null && from[i]! <= lo) at = i;
      return at;
    };
    const mine = merged.filter((l) => l.life === b);
    const myEvents = events.filter((ev) => {
      const via = ev.via === e.id ? lifeAt(ev.lo!) : bounds.find((x) => x.row.id === ev.via);
      return via === b;
    });
    let lastPortrait: string | null = null;
    const isOpen = b === openLife;
    const chapters: LifeChapter[] = heads.map((h, i) => {
      const dated =
        from[i] !== null &&
        (i > 0 || !h.row || isDated(h.row.start_date) || endedName(h.row) || b.lo !== POS_MIN);
      const inIt = mine.filter((l) => from[i] !== null && chapterOf(l.lo) === i);
      const evs = myEvents.filter((ev) => from[i] !== null && chapterOf(ev.lo!) === i);
      const withEvents: LifeLine[] = inIt.map(({ life: _l, lo, hi, property: _p, ...l }) => {
        const joined = evs
          .filter((ev) => ev.lo === lo && ev.hi === hi)
          .map((ev) => {
            usedEvents.add(ev.uid);
            return { uid: ev.uid, name: ev.name, href: readerHref(ev.slug), date: words(ev.value_date) };
          });
        return { ...l, events: joined };
      });
      const rest = evs
        .filter((ev) => !withEvents.some((l) => l.events.some((x) => x.uid === ev.uid)))
        .map((ev) => ({ uid: ev.uid, name: ev.name, href: readerHref(ev.slug), date: words(ev.value_date) }));
      // Offices still held when it opened.
      const opened = from[i] ?? null;
      const still =
        i > 0 && opened !== null
          ? factRows
              .filter(
                (f) =>
                  f.property === 'office' &&
                  lifeOfSubject(f.subject_id, f.start_lo) === b &&
                  f.start_hi <= opened &&
                  f.end_lo > opened,
              )
              .map((f) => {
                const v = valueOf(f);
                return { name: v.text, ...(v.link ? { href: v.link.href } : {}), fact: f.uid };
              })
          : [];
      const chapterFacts = new Set(inIt.flatMap((l) => l.facts));
      const unknowns = [...new Set(pointRows.filter((p) => chapterFacts.has(p.fact)).map((p) => p.uid))].map(
        (uid) => {
          const ps = pointRows.filter((p) => p.uid === uid);
          return { point: uid, text: ps[0]!.text, facts: ps.map((p) => p.fact) };
        },
      );
      // The portrait at its last day (the reader's date, for the present chapter), where it differs from the one before.
      const holdsDate =
        isOpen &&
        dated &&
        opened !== null &&
        opened <= q.lo &&
        until[i]! > q.lo &&
        b.lo < q.hi &&
        b.hi > q.lo;
      const end = until[i]!;
      const moment = holdsDate
        ? { lo: q.lo, hi: q.hi }
        : end !== POS_MAX
          ? { lo: end - 1, hi: end }
          : opened !== null && opened !== POS_MIN
            ? { lo: opened, hi: opened + 1 }
            : null;
      const pic = moment ? portraitAt(svc, [b.row.id, e.id], moment) : null;
      const portrait =
        pic && pic.uid !== lastPortrait
          ? {
              uid: pic.uid,
              name: pic.name,
              src: imageUrlOf(pic.sha),
              href: readerHref(svc.store.entity(pic.id).slug),
            }
          : undefined;
      if (pic) lastPortrait = pic.uid;
      const nextRow = heads.slice(i + 1).find((x, j) => from[i + 1 + j] !== null)?.row;
      return {
        name: h.name,
        fact: h.fact,
        dates: chapterDates(i === 0, h.row, nextRow ?? null, words, b),
        dated,
        still,
        parts: divide(withEvents, cal),
        events: rest,
        unknowns,
        ...(portrait ? { portrait } : {}),
        ...(holdsDate ? { now: date.present ? `Now, ${date.text}` : `At ${date.text}` } : {}),
      };
    });
    return {
      uid: b.row.uid,
      ordinal: b.row.ordinal,
      heading: bounds.length > 1 ? lifeHeading(bounds.indexOf(b) + 1) : null,
      name: b.row.display_name,
      href: readerHref(b.row.slug),
      born: b.born,
      died: b.died,
      open: isOpen,
      chapters,
      alsoKnownAs: aka.map((r) => ({ name: r.value_text ?? '', fact: r.uid })),
    };
  });
  return { uid: e.uid, name: e.display_name, date, lives };
}

/** A phase's first words (up to five, or to the first comma or full stop). */
export function firstWords(text: string): string {
  const cut = text
    .trim()
    .split(/[,.;:]/u)[0]!
    .trim();
  const ws = cut.split(/\s+/u);
  return ws.length > 5 ? ws.slice(0, 5).join(' ') + '…' : cut;
}

/** A chapter's dates in words: from its name's start to the next one's (or its own end). */
function chapterDates(
  first: boolean,
  row: NameRow | null,
  next: NameRow | null,
  words: (json: string | null) => string | null,
  life: Bound,
): string {
  if (row && !first && !isDated(row.start_date) && !endedName(row)) return 'Dates not known';
  if (!row)
    return life.born && life.died
      ? `${life.born} to ${life.died}`
      : life.born
        ? `From ${life.born}`
        : life.died
          ? `Until ${life.died}`
          : 'Dates not known';
  // The first chapter (an undated name, or one known only by its end) opens with the life.
  const start = isDated(row.start_date) ? words(row.start_date) : first ? life.born : null;
  const end =
    next && isDated(next.start_date)
      ? words(next.start_date)
      : endedName(row)
        ? words(row.end_date)
        : !next
          ? life.died
          : null;
  if (start && end) return `${cap(start)} to ${end}`;
  if (start) return `From ${start}`;
  if (end) return `Until ${end}`;
  return 'Dates not known';
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** More than {@link CHAPTER_LINES} lines are divided by Age, then by century of that Age. */
function divide(
  lines: readonly LifeLine[],
  cal: ReturnType<WikiService['store']['calendar']>,
): LifeChapterPart[] {
  const sorted = [...lines].sort((a, b) => a.at - b.at);
  if (sorted.length <= CHAPTER_LINES) return [{ age: null, century: null, lines: sorted }];
  const place = (at: number) => {
    try {
      const m = cal.calendar.engine.resolve(cal.toEngine(at));
      const c = Math.floor(Math.abs(m.year) / 100) * 100;
      return { age: m.era.name, century: `${m.era.hideAbbr ? '' : m.era.abbr + ' '}${c}s`.trim() };
    } catch {
      return { age: null, century: null };
    }
  };
  const byAge: { age: string | null; lines: LifeLine[] }[] = [];
  for (const l of sorted) {
    const p = place(l.at);
    const last = byAge.at(-1);
    if (last && last.age === p.age) last.lines.push(l);
    else byAge.push({ age: p.age, lines: [l] });
  }
  const out: LifeChapterPart[] = [];
  for (const g of byAge) {
    if (g.lines.length <= CHAPTER_LINES) {
      out.push({ age: g.age, century: null, lines: g.lines });
      continue;
    }
    let last: { age: string | null; century: string | null; lines: LifeLine[] } | undefined;
    for (const l of g.lines) {
      const c = place(l.at).century;
      if (last && last.century === c) last.lines.push(l);
      else out.push((last = { age: g.age, century: c, lines: [l] }));
    }
  }
  return out;
}

/** Cut to about {@link POINT_WORDS} characters, at a word. */
export function cutWords(text: string, max = POINT_WORDS): string {
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/\s+\S*$/u, '') + '…';
}

/**
 * For agents (wiki_entity `life: true`): the same chapters as text, at most `max` characters, from chapter `from` (counted
 * across lives, from 0). Returns the text and where the next part starts (null: it is all there).
 */
export function lifeText(
  tab: LifeTab,
  from = 0,
  max = LIFE_TEXT_MAX,
): { text: string; lifeFrom: number | null } {
  const out: string[] = [];
  let n = 0;
  let size = 0;
  const push = (s: string) => {
    out.push(s);
    size += s.length + 1;
  };
  for (const l of tab.lives) {
    const head = `${l.heading ? l.heading + ': ' : ''}${l.name}${l.born || l.died ? ` (${[l.born ? 'born ' + l.born : null, l.died ? 'died ' + l.died : null].filter(Boolean).join(', ')})` : ''}${l.open ? ' [open at the date]' : ''} · ${l.uid}`;
    let headed = false;
    for (const c of l.chapters) {
      if (n < from) {
        n++;
        continue;
      }
      const block: string[] = [];
      if (!headed) block.push(`## ${head}`);
      block.push(`### ${c.name} (${c.dates})${c.fact ? ` · ${c.fact}` : ''}${c.now ? ` · ${c.now}` : ''}`);
      if (c.still.length) block.push(`Still ${c.still.map((s) => s.name).join(', ')}`);
      for (const p of c.parts) {
        if (p.age || p.century) block.push(`#### ${[p.age, p.century].filter(Boolean).join(', ')}`);
        for (const x of p.lines)
          block.push(
            `- ${x.date}: ${x.words}${x.events.length ? ` (${x.events.map((ev) => `${ev.name} · ${ev.uid}`).join('; ')})` : ''}${x.doubt ? ` [${x.doubt.truth}]` : ''} · ${x.facts.join(', ')}`,
          );
      }
      for (const u of c.unknowns) block.push(`- Not known: ${cutWords(u.text)} · ${u.point}`);
      if (c.events.length) block.push(`and ${c.events.length} more event${c.events.length === 1 ? '' : 's'}`);
      const s = block.join('\n');
      if (out.length && size + s.length > max) return { text: out.join('\n'), lifeFrom: n };
      push(s);
      headed = true;
      n++;
    }
    if (l.alsoKnownAs.length && n > from)
      push(`Also known as: ${l.alsoKnownAs.map((a) => `${a.name} · ${a.fact}`).join('; ')}`);
  }
  return { text: out.join('\n'), lifeFrom: null };
}
