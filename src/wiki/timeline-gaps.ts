/**
 * R1.2 (ADR 0151; the owner's decisions of 18 December 2026): the vertical timeline's margin. Each item's date at a
 * sensible precision, and the time since the one before it (“571 days later”, “2 years later”), worked out by the
 * calendar engine: years from its KCY years (no year 0 where the calendar has none), months from its months, days from
 * its days. Nothing here counts a month's days or a year's months by hand.
 *
 * A gap is said only between two dates that are each known to a day, a month or a year, at the coarser of the two;
 * when either is approximate, bounded, relative, recurring or unknown there is no gap, never a guess.
 */
import type { WikiCalendar } from './dates.js';

export type GapUnit = 'day' | 'month' | 'year';

/** A date known well enough for a gap: its position and how finely it is known. */
export interface Placed {
  readonly pos: number;
  readonly unit: GapUnit;
}

interface Edge {
  readonly lo: number;
  readonly hi: number;
}

/** The shapes of a timeline's marks (src/wiki/timeline.ts), as much of them as the margin reads. */
export type GapShape =
  | { kind: 'point'; lo: number; hi: number }
  | { kind: 'within'; lo: number; hi: number; unit: 'month' | 'year' }
  | { kind: 'approximate'; lo: number; hi: number; centre: Edge }
  | { kind: 'bounded'; lo: number; hi: number }
  | { kind: 'relative'; lo: number | null; hi: number | null }
  | { kind: 'span'; from: Edge | null; to: Edge | null; open?: string; lead?: unknown }
  | { kind: 'value'; lo: number; hi: number }
  | { kind: 'recurring'; lo: number | null; hi: number | null };

const RANK: Record<GapUnit, number> = { day: 0, month: 1, year: 2 };
const DETAIL: Record<GapUnit, 1 | 2 | 3> = { day: 3, month: 2, year: 1 };

/** How finely an edge is known, from its width: a day (or finer), a month, a year; wider, not well enough. */
function unitOfEdge(cal: WikiCalendar, e: Edge | null): GapUnit | null {
  if (!e || !(e.hi > e.lo)) return null;
  const days = (e.hi - e.lo) / cal.perDay;
  if (days <= 1) return 'day';
  // A month or a year of this calendar: the engine's own lengths, at the edge's start.
  const m = resolve(cal, e.lo);
  try {
    const month = cal.monthRange(m.kcy, cal.definition.months[m.monthIndex]!.id);
    if (e.lo === month.lo && e.hi === month.hi) return 'month';
    const year = cal.yearRange(m.kcy);
    if (e.lo === year.lo && e.hi === year.hi) return 'year';
  } catch {
    /* outside the calendar */
  }
  return null;
}

/** Where a mark stands for the margin and the gaps, and how finely (null: not well enough for a gap). */
export function placeOf(cal: WikiCalendar, s: GapShape): Placed | null {
  switch (s.kind) {
    case 'point':
    case 'value': {
      const unit = unitOfEdge(cal, { lo: s.lo, hi: s.hi });
      return unit ? { pos: s.lo, unit } : null;
    }
    case 'within':
      return { pos: s.lo, unit: s.unit };
    case 'span': {
      // A start known only as “unknown (by X)” is not a date to count from.
      if (s.lead) return null;
      const unit = unitOfEdge(cal, s.from);
      return unit && s.from ? { pos: s.from.lo, unit } : null;
    }
    default:
      return null;
  }
}

function resolve(cal: WikiCalendar, pos: number): { kcy: number; monthIndex: number; day: number } {
  return cal.calendar.engine.resolve(cal.toEngine(pos));
}

/** A KCY year as a count (…, -1, 0, 1, …): a calendar without a year 0 goes from -1 straight to 1. */
function yearIndex(cal: WikiCalendar, kcy: number): number {
  return cal.definition.hasZeroYear === true || kcy <= 0 ? kcy : kcy - 1;
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** The whole time from `a` to `b` at `unit`, as a count and its unit (null: `b` is before `a`). */
function between(
  cal: WikiCalendar,
  a: number,
  b: number,
  unit: GapUnit,
): { n: number; unit: GapUnit } | null {
  if (b < a) return null;
  const ra = resolve(cal, a);
  const rb = resolve(cal, b);
  const years = yearIndex(cal, rb.kcy) - yearIndex(cal, ra.kcy);
  if (unit === 'year') return { n: years, unit: 'year' };
  const perYear = cal.definition.months.length;
  const months = years * perYear + (rb.monthIndex - ra.monthIndex);
  if (unit === 'month')
    return months < 24 ? { n: months, unit: 'month' } : { n: Math.floor(months / perYear), unit: 'year' };
  const days = Math.floor(b / cal.perDay) - Math.floor(a / cal.perDay);
  if (days < 731) return { n: days, unit: 'day' };
  // Whole years: one fewer where `b` falls earlier in its year than `a` in its.
  const short = rb.monthIndex < ra.monthIndex || (rb.monthIndex === ra.monthIndex && rb.day < ra.day);
  return { n: years - (short ? 1 : 0), unit: 'year' };
}

const coarser = (a: GapUnit, b: GapUnit): GapUnit => (RANK[a] >= RANK[b] ? a : b);

/** “571 days later”, “2 years later”, “the same month”: the time from `a` to `b`; null when it cannot be said. */
export function gapWords(cal: WikiCalendar, a: Placed | null, b: Placed | null): string | null {
  if (!a || !b) return null;
  const g = between(cal, a.pos, b.pos, coarser(a.unit, b.unit));
  if (!g) return null;
  if (g.n === 0) return `the same ${g.unit}`;
  return `${plural(g.n, g.unit, `${g.unit}s`)} later`;
}

/** How long a span lasted (“for 571 days”, “for 2 years”, “within a day”); null when either end is too uncertain. */
export function lastedWords(cal: WikiCalendar, s: GapShape): string | null {
  if (s.kind !== 'span' || !s.from || !s.to || s.open || s.lead) return null;
  const a = unitOfEdge(cal, s.from);
  const b = unitOfEdge(cal, s.to);
  if (!a || !b) return null;
  const g = between(cal, s.from.lo, s.to.lo, coarser(a, b));
  if (!g) return null;
  if (g.n === 0) return `within a ${g.unit}`;
  return `for ${plural(g.n, g.unit, `${g.unit}s`)}`;
}

/** A date at the precision it is known to, as the calendar writes it. */
export function marginDate(cal: WikiCalendar, p: Placed): string {
  try {
    return cal.format(p.pos, DETAIL[p.unit]);
  } catch {
    return '';
  }
}
