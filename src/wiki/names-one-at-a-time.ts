/**
 * W4i (ADR 0150, the owner's decision of 17 December 2026): a name, a given name and a surname are each one at a time;
 * a new one ends the old the day before. The once-only clean-up of what is already stored:
 *
 * For each subject and each of the three fields, its lived values (no alias, no retrospective name, none placed in an
 * order) with a known start, in order of start. An earlier value with no end, where the next value surely began after
 * it, is ended:
 * - the day before an exact start (a day, or a day with a time), as an exact date;
 * - "before" any other known start (a month, a year, an approximate or a bounded date): the "before X" end form, ending
 *   somewhere between the earlier value's own start and X.
 *
 * Nothing else is touched: a value whose start is unknown (or only "by …"), two values whose starts cannot be told apart
 * (the same day), an end already set, the same value twice (a duplicate, W4g) and values in an order are left as they
 * are, and the overlap check raises what overlaps among them as findings for the sweeps. No date is invented: an end
 * comes only from the next value's own start, and no start, value, status or end already set changes.
 */
import { NOT_ONE_AT_A_TIME_ROLES, overlapFindings, singleFieldFacts } from './checks/overlaps.js';
import { Findings } from './checks/findings.js';
import { DateProblem, rangeOf, type DatePoint, type DateSpec, type WikiCalendar } from './dates.js';
import { afterOf } from './name-order.js';
import type { FactRow } from './store.js';
import type { WikiService } from './service.js';

/** The fields the owner's decision covers. */
export const NAME_FIELDS = ['name', 'given_name', 'surname'] as const;
export type NameField = (typeof NAME_FIELDS)[number];

/** Who the clean-up's revision is by. */
export const NAMES_PASS_AUTHOR = 'bridge (w4i-names-one-at-a-time)';

const RULE = 'names are one at a time (the owner’s decision, 17 December 2026)';
/** The note on a value ended the day before the next began. */
export const endedDayBeforeNote = (next: string): string => `Ended the day before ${next} began: ${RULE}.`;
/** The note on a value ended "before" the next began (a start known only to a month, a year or a range). */
export const endedBeforeNote = (next: string): string => `Ended before ${next} began: ${RULE}.`;

/** Why an overlap among names was left for the sweeps. */
export type LeftBecause = 'unknownStart' | 'sameDay' | 'setDates' | 'duplicate' | 'inOrder' | 'other';

export interface PlannedEnd {
  readonly fact: FactRow;
  readonly property: NameField;
  readonly end: DateSpec;
  readonly form: 'dayBefore' | 'before';
  readonly note: string;
}

const parsed = (d: string | null): DateSpec | null => (d ? (JSON.parse(d) as DateSpec) : null);

const START_KINDS: ReadonlySet<string> = new Set([
  'exact',
  'month',
  'year',
  'approximate',
  'bounded',
  'span',
]);

/** A start that is a date: not absent, not "unknown" (nor only "by …"), not anchored to an event. */
export const knownStart = (f: FactRow): boolean =>
  f.date_problem === null && START_KINDS.has(parsed(f.start_date)?.kind ?? '');

/** `a` surely began before `b` did (their starts cannot both fall in one moment). */
const surelyBefore = (a: FactRow, b: FactRow): boolean => a.start_hi <= b.start_lo;

/** The centre of an approximate date, at its own precision. */
const centre = (d: Extract<DateSpec, { kind: 'approximate' }>): DatePoint =>
  d.month === undefined
    ? { kind: 'year', year: d.year }
    : d.day === undefined
      ? { kind: 'month', year: d.year, month: d.month }
      : { kind: 'exact', year: d.year, month: d.month, day: d.day };

/** The earliest a start may be, as a point (the "before X" form's first bound). */
function fromPoint(cal: WikiCalendar, f: FactRow): DatePoint | null {
  const d = parsed(f.start_date);
  switch (d?.kind) {
    case 'exact':
    case 'month':
    case 'year':
      return d;
    case 'bounded':
    case 'span':
      return d.from;
    case 'approximate':
      if (d.tolerance.amount === 0) return centre(d);
      return d.tolerance.unit === 'years'
        ? { kind: 'year', year: cal.shiftYear(d.year, -d.tolerance.amount) }
        : cal.dayAt(f.start_lo);
    default:
      return null;
  }
}

/** The latest a start may be, as a point (X in "before X"). */
function toPoint(cal: WikiCalendar, f: FactRow): DatePoint | null {
  const d = parsed(f.start_date);
  switch (d?.kind) {
    case 'month':
    case 'year':
      return d;
    case 'bounded':
    case 'span':
      return d.to;
    case 'approximate':
      if (d.tolerance.amount === 0) return centre(d);
      return d.tolerance.unit === 'years'
        ? { kind: 'year', year: cal.shiftYear(d.year, d.tolerance.amount) }
        : cal.dayAt(f.start_hi - 1);
    default:
      return null;
  }
}

/** The values of one order (`order_names`): each carrying `after:` and each named by one. */
function inAnOrder(rows: readonly FactRow[]): Set<number> {
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  const out = new Set<number>();
  for (const r of rows) {
    const a = afterOf(r.role);
    if (a === null) continue;
    out.add(r.id);
    const p = byUid.get(a);
    if (p) out.add(p.id);
  }
  return out;
}

const sameValue = (a: FactRow, b: FactRow): boolean =>
  a.value_kind === b.value_kind &&
  (a.value_text ?? '') === (b.value_text ?? '') &&
  (a.value_entity ?? 0) === (b.value_entity ?? 0);

/**
 * The end an earlier value takes from the next one's start, or null when the next one's start gives none it can take
 * (they began the same day, or their starts cannot be told apart).
 */
export function endFromNext(
  cal: WikiCalendar,
  a: FactRow,
  b: FactRow,
): { end: DateSpec; form: 'dayBefore' | 'before' } | null {
  if (!knownStart(a) || !knownStart(b) || !surelyBefore(a, b)) return null;
  const next = parsed(b.start_date)!;
  try {
    if (next.kind === 'exact') {
      const first = cal.dayRange(next.year, next.month, next.day).lo;
      const end = cal.dayAt(first - 1);
      // The earlier value surely began by the end of the day before (a start that day with a time may not have).
      if (a.start_hi > first) return null;
      return { end, form: 'dayBefore' };
    }
    const from = fromPoint(cal, a);
    const to = toPoint(cal, b);
    if (!from || !to) return null;
    const end: DateSpec = { kind: 'bounded', from, to };
    rangeOf(cal, end, () => null);
    return { end, form: 'before' };
  } catch (e) {
    if (e instanceof DateProblem) return null;
    throw e;
  }
}

export interface NamesPlan {
  /** Subjects with lived values of the field, by field. */
  readonly subjects: Record<NameField, number>;
  readonly ends: readonly PlannedEnd[];
}

/** The ends the clean-up would set in one wiki (nothing written). */
export function planNameEnds(svc: WikiService, wikiId: number): NamesPlan {
  const store = svc.store;
  const cal = store.calendar(wikiId);
  const ids = singleFieldFacts(store, wikiId, NAME_FIELDS);
  const rows = new Map<string, FactRow[]>();
  const one = store.db.prepare<[number], FactRow>('SELECT * FROM facts WHERE id = ?');
  for (const id of ids) {
    const f = one.get(id)!;
    if (NOT_ONE_AT_A_TIME_ROLES.has(f.role ?? '')) continue;
    const k = `${f.subject_id}|${f.property}`;
    let list = rows.get(k);
    if (!list) rows.set(k, (list = []));
    list.push(f);
  }
  const subjects: Record<NameField, number> = { name: 0, given_name: 0, surname: 0 };
  const ends: PlannedEnd[] = [];
  for (const list of rows.values()) {
    const property = list[0]!.property as NameField;
    subjects[property]++;
    const ordered = inAnOrder(list);
    const lived = list
      .filter((f) => f.role === null && !ordered.has(f.id) && knownStart(f))
      .sort((x, y) => x.start_lo - y.start_lo || x.start_hi - y.start_hi || x.id - y.id);
    for (let i = 0; i + 1 < lived.length; i++) {
      const a = lived[i]!;
      const b = lived[i + 1]!;
      // An end already set is the author's; the same value twice is a duplicate (W4g): the sweeps retract the copy.
      if (a.end_date !== null || sameValue(a, b)) continue;
      const e = endFromNext(cal, a, b);
      if (!e) continue;
      const next = b.value_text ?? '';
      const note = e.form === 'dayBefore' ? endedDayBeforeNote(next) : endedBeforeNote(next);
      ends.push({ fact: a, property, end: e.end, form: e.form, note });
    }
  }
  return { subjects, ends };
}

/** A note added after the one a fact has (never replacing it). */
export const appendNote = (had: string | null, note: string): string =>
  had ? `${/[.!?…]$/u.test(had.trim()) ? had.trim() : `${had.trim()}.`} ${note}` : note;

/** Why the overlap between two facts was left to the sweeps. */
export function leftBecause(
  cal: WikiCalendar,
  a: FactRow,
  b: FactRow,
  duplicate: boolean,
  ordered: ReadonlySet<number>,
): LeftBecause {
  if (duplicate) return 'duplicate';
  if (!knownStart(a) || !knownStart(b)) return 'unknownStart';
  if (ordered.has(a.id) || ordered.has(b.id)) return 'inOrder';
  const [x, y] = a.start_lo <= b.start_lo ? [a, b] : [b, a];
  // Starts that cannot be told apart, or on one day (at two times of it): the day before would precede the first.
  const day = (pos: number) => cal.dayAt(pos);
  if (!surelyBefore(x, y) || JSON.stringify(day(x.start_hi - 1)) === JSON.stringify(day(y.start_lo)))
    return 'sameDay';
  if (x.end_date !== null) return 'setDates';
  return 'other';
}

export interface NamesPassCounts {
  readonly wikis: number;
  readonly revisions: readonly string[];
  readonly subjects: Record<NameField, number>;
  readonly endedDayBefore: Record<NameField, number>;
  readonly endedBefore: Record<NameField, number>;
  readonly findings: Record<NameField, Record<LeftBecause, number>>;
}

const zero = (): Record<NameField, number> => ({ name: 0, given_name: 0, surname: 0 });
const zeroReasons = (): Record<LeftBecause, number> => ({
  unknownStart: 0,
  sameDay: 0,
  setDates: 0,
  duplicate: 0,
  inOrder: 0,
  other: 0,
});

/**
 * The clean-up over every wiki: one revision per wiki (by {@link NAMES_PASS_AUTHOR}, on Review, revertible as a whole)
 * ending each earlier value, then the overlaps left in the three fields raised as findings, as W4g's pass raised them.
 */
export function namesOneAtATime(svc: WikiService): NamesPassCounts {
  const wikis = svc.db
    .prepare<[], { id: number; slug: string; calendar_version: number | null }>(
      'SELECT id, slug, calendar_version FROM wikis ORDER BY id',
    )
    .all();
  const subjects = zero();
  const endedDayBefore = zero();
  const endedBefore = zero();
  const findings: Record<NameField, Record<LeftBecause, number>> = {
    name: zeroReasons(),
    given_name: zeroReasons(),
    surname: zeroReasons(),
  };
  const revisions: string[] = [];
  const openOverlaps = svc.db.prepare<[number], { key: string; details: string }>(
    "SELECT key, details FROM findings WHERE wiki_id = ? AND kind = 'overlap' AND state = 'open'",
  );
  const fieldRowsOf = svc.db.prepare<[number, string], FactRow>(
    'SELECT * FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0',
  );
  for (const w of wikis) {
    if (w.calendar_version === null) continue;
    const cal = svc.store.calendar(w.id);
    // The findings open before, so those raised now (by the revision's own checks, or after it) are counted.
    const before = new Set(openOverlaps.all(w.id).map((r) => r.key));
    const plan = planNameEnds(svc, w.id);
    for (const f of NAME_FIELDS) subjects[f] += plan.subjects[f];
    if (plan.ends.length) {
      for (const e of plan.ends) (e.form === 'dayBefore' ? endedDayBefore : endedBefore)[e.property]++;
      const day = plan.ends.filter((e) => e.form === 'dayBefore').length;
      const r = svc.edit(
        w.slug,
        {
          author: NAMES_PASS_AUTHOR,
          summary: `Names one at a time (W4i, ADR 0150; the owner’s decision of 17 December 2026): ${plan.ends.length} name${plan.ends.length === 1 ? '' : 's'} ended where the next began (${day} the day before, ${plan.ends.length - day} before it)`,
        },
        plan.ends.map((e) => ({
          op: 'set_fact' as const,
          fact: e.fact.uid,
          end: e.end,
          note: appendNote(e.fact.note, e.note),
        })),
      );
      revisions.push(r.revision);
    }
    // What is left overlapping in the three fields: findings for the sweeps, through the overlap check.
    const o = overlapFindings(svc.store, w.id, singleFieldFacts(svc.store, w.id, NAME_FIELDS));
    new Findings(svc.store).reconcile(w.id, null, { kinds: [], items: new Set() }, o.found);
    const orderedCache = new Map<string, Set<number>>();
    for (const r of openOverlaps.all(w.id)) {
      if (before.has(r.key)) continue;
      const d = JSON.parse(r.details) as { facts?: string[]; property?: string; duplicate?: boolean };
      if (!d.facts || d.facts.length !== 2 || !(NAME_FIELDS as readonly string[]).includes(d.property ?? ''))
        continue;
      const property = d.property as NameField;
      const [a, b] = d.facts.map((u) => svc.store.fact(u)) as [FactRow, FactRow];
      const k = `${a.subject_id}|${property}`;
      let ordered = orderedCache.get(k);
      if (!ordered) orderedCache.set(k, (ordered = inAnOrder(fieldRowsOf.all(a.subject_id, property))));
      findings[property][leftBecause(cal, a, b, d.duplicate === true, ordered)]++;
    }
  }
  return { wikis: wikis.length, revisions, subjects, endedDayBefore, endedBefore, findings };
}
