/**
 * UI-3 (ADR 0151, amendment of 24 December 2026; the owner's request of 23 December 2026): the time between any two
 * events the owner picks, not only neighbours (“how long after her coronation did this happen?”). Pure: the reader
 * shares it with the tests.
 *
 * The time itself is worked out by UI-2's function (`timeBetween` in ./timeline-gaps.ts), never by a second one: whole
 * years, months and days in the calendar's words, with the days elapsed where both dates are known to the day, and
 * coarser words, with no day count, where either is known only to the month or the year.
 *
 * - **Either order**: the same time whichever event was picked first; the words say which came first (“B is 2 weeks
 *   (16 days) after A”), from the event picked second.
 * - **An event that lasted** is measured from its start. Where the earlier one lasted, a second line gives the time
 *   from its end to the start of the later, or says that they overlap. (Where only the later one lasted, the earlier
 *   ended where it began, so that line would only repeat the first.)
 * - **Not measurable**: an event with no date, or with one too uncertain (approximate, bounded, relative, recurring, a
 *   start known only “by” a date), is said so in plain words, never guessed.
 */
import type { WikiCalendar } from './dates.js';
import {
  daysWords,
  placeOf,
  timeBetween,
  unitOfEdge,
  type GapShape,
  type GapUnit,
  type Placed,
} from './timeline-gaps.js';

/**
 * One of the two events: its name, its date as written (null: it has none) and its shape on the timeline (null: it has a
 * date that cannot be placed).
 */
export interface MeasureEnd {
  readonly name: string;
  readonly date: string | null;
  readonly shape: GapShape | null;
}

/** A time between two dates: its words (null: none at all, “the same day”), the days elapsed and its unit. */
export interface Span {
  readonly time: string | null;
  readonly days: number | null;
  readonly unit: GapUnit;
}

export type Ends =
  /** The earlier lasted past the start of the later. */
  | { readonly kind: 'overlap' }
  /** From the end of the earlier to the start of the later. */
  | ({ readonly kind: 'apart' } & Span)
  /** The earlier lasted, but when it ended is not known closely enough. */
  | { readonly kind: 'unknown' };

export type Measured =
  | ({
      readonly kind: 'measured';
      /** Where the event picked second stands against the one picked first. */
      readonly relation: 'after' | 'before' | 'same';
      /** Which of the two came first (`same`: they start together at the precision known). */
      readonly earlier: 'first' | 'second' | 'same';
      /** Null where neither lasted, or only the later did. */
      readonly ends: Ends | null;
    } & Span)
  | {
      readonly kind: 'cannot';
      /** Plain words, one for each event that cannot be measured (or for the calendar). */
      readonly reasons: readonly string[];
    };

const lasted = (s: GapShape | null): s is Extract<GapShape, { kind: 'span' }> => s?.kind === 'span';

/** Why an event cannot be measured, in plain words; null when it can. */
export function whyNot(cal: WikiCalendar, e: MeasureEnd): string | null {
  if (e.date === null) return `${e.name} has no date, so it can’t be measured.`;
  if (e.shape && placeOf(cal, e.shape)) return null;
  return `${e.name}’s date (${e.date}) isn’t known closely enough to measure from.`;
}

/** The time between the event picked first, `a`, and the one picked second, `b`. */
export function measureBetween(cal: WikiCalendar, a: MeasureEnd, b: MeasureEnd): Measured {
  const reasons = [whyNot(cal, a), whyNot(cal, b)].filter((r): r is string => r !== null);
  if (reasons.length) return { kind: 'cannot', reasons };
  const pa = placeOf(cal, a.shape!)!;
  const pb = placeOf(cal, b.shape!)!;
  const [lo, hi] = pb.pos < pa.pos ? [pb, pa] : [pa, pb];
  const g = timeBetween(cal, lo, hi);
  if (!g)
    return {
      kind: 'cannot',
      reasons: ['The time between them can’t be worked out in the world’s calendar.'],
    };
  const earlier = g.said === null && g.days === null ? 'same' : pb.pos < pa.pos ? 'second' : 'first';
  const relation = earlier === 'same' ? 'same' : earlier === 'first' ? 'after' : 'before';
  // Where the earlier lasted: from its end to the start of the later, or they overlap.
  const first = earlier === 'second' ? b : a;
  const later = first === a ? pb : pa;
  let ends: Ends | null = null;
  if (earlier === 'same') {
    // Starting on the same day, one of them lasting: they overlap. Only known to the same month or year, which began
    // first is not known, so neither is whether they overlap: the first line says all there is.
    if (g.unit === 'day' && (lasted(a.shape) || lasted(b.shape))) ends = { kind: 'overlap' };
  } else if (lasted(first.shape)) ends = endsOf(cal, first.shape, later);
  return { kind: 'measured', relation, earlier, time: g.said, days: g.days, unit: g.unit, ends };
}

function endsOf(cal: WikiCalendar, s: Extract<GapShape, { kind: 'span' }>, later: Placed): Ends {
  const unit = s.to && !s.open ? unitOfEdge(cal, s.to) : null;
  if (!s.to || !unit) return { kind: 'unknown' };
  const end: Placed = { pos: s.to.lo, unit };
  // At the coarser of the two precisions: the later beginning on the earlier's last day, or before it, overlaps; in
  // the same month or year as it ended, which came first is not known (“ended in the same year … began”).
  const after = later.pos >= end.pos;
  const g = after ? timeBetween(cal, end, later) : timeBetween(cal, later, end);
  if (!g) return { kind: 'unknown' };
  const same = g.said === null;
  if (same ? g.unit === 'day' : !after) return { kind: 'overlap' };
  return { kind: 'apart', time: g.said, days: g.days, unit: g.unit };
}

/** “2 weeks (16 days)”, “14 years, 5 months and 1 day (10,173 days)”, “3 days”. */
export function spanWords(s: Span): string {
  if (s.time === null) return `the same ${s.unit}`;
  return s.days === null ? s.time : `${s.time} ${daysWords(s.days)}`;
}

const SAME: Record<GapUnit, string> = {
  day: 'on the same day as',
  month: 'in the same month as',
  year: 'in the same year as',
};

/**
 * The answer as plain sentences, `first` picked first: “Feast of Ilsa is 2 weeks (16 days) after Oath of Ilsa.”, then
 * the line for an event that lasted. What a screen reader is told, once; the bar draws the same with links.
 */
export function measureSentences(m: Measured, first: string, second: string): string[] {
  if (m.kind === 'cannot') return [...m.reasons];
  const main =
    m.relation === 'same'
      ? `${second} is ${SAME[m.unit]} ${first}.`
      : `${second} is ${spanWords(m)} ${m.relation} ${first}.`;
  const [e, l] = m.earlier === 'second' ? [second, first] : [first, second];
  return m.ends ? [main, endsSentence(m.ends, e, l)] : [main];
}

/** The second line: from the end of the earlier to the start of the later. */
export function endsSentence(ends: Ends, earlier: string, later: string): string {
  switch (ends.kind) {
    case 'overlap':
      return 'They overlap.';
    case 'unknown':
      return `When ${earlier} ended isn’t known closely enough to say how long before ${later} began.`;
    case 'apart':
      return ends.time === null
        ? `${earlier} ended in the same ${ends.unit} ${later} began.`
        : `From the end of ${earlier} to the start of ${later}: ${spanWords(ends)}.`;
  }
}
