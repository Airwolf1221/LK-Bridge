/**
 * R1.2 (ADR 0151; the owner's decisions of 18 December 2026): the vertical timeline's margin. Each item's date at a
 * sensible precision, and the time since the one before it, worked out by the calendar engine: years from its KCY years
 * (no year 0 where the calendar has none), months from its months, days from its days. Nothing here counts a month's
 * days or a year's months by hand.
 *
 * UI-2 (the owner's rules of 23 December 2026): between two dates known to the day, whole years, then whole months
 * (every month counts, however short), then the days left over, in the calendar's weeks and days under a year
 * (“2 weeks later”), in days at a year or more; and the days elapsed after them (“14 years, 5 months and 1 day later
 * (10,173 days)”). Known to the month, years and months; to the year, years; neither has a day count.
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
export function unitOfEdge(cal: WikiCalendar, e: Edge | null): GapUnit | null {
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

function resolve(
  cal: WikiCalendar,
  pos: number,
): { kcy: number; monthIndex: number; day: number; epochDay: number } {
  return cal.calendar.engine.resolve(cal.toEngine(pos));
}

/** A KCY year as a count (…, -1, 0, 1, …): a calendar without a year 0 goes from -1 straight to 1. */
function yearIndex(cal: WikiCalendar, kcy: number): number {
  return cal.definition.hasZeroYear === true || kcy <= 0 ? kcy : kcy - 1;
}

const count = (n: number) => n.toLocaleString('en-GB');
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/**
 * UI-2: the time between two dates, in its words (“2 weeks later”, “the same month”, “for 2 months”) and the days
 * elapsed, which the margin lays out under the words. `days` is null where the dates are not both known to the day, or
 * the words already are only days (“3 days later”).
 */
export interface Gap {
  readonly words: string;
  readonly days: number | null;
}

/** “(10,173 days)”: the days elapsed, as said after a gap's words. */
export function daysWords(days: number): string {
  return `(${plural(days, 'day')})`;
}

const withDays = (g: Gap): string => (g.days === null ? g.words : `${g.words} ${daysWords(g.days)}`);

interface Day {
  readonly kcy: number;
  readonly monthIndex: number;
  readonly day: number;
}

const monthId = (cal: WikiCalendar, i: number) => cal.definition.months[i]!.id;

/** The month after month `mi` of the KCY year `kcy` that occurs, into the next year where it must. */
function nextMonth(cal: WikiCalendar, kcy: number, mi: number): { kcy: number; mi: number } {
  const n = cal.definition.months.length;
  for (let step = 0; step < 64 * n; step++) {
    mi += 1;
    if (mi >= n) {
      mi = 0;
      kcy = cal.shiftYear(kcy, 1);
    }
    if (cal.monthLength(kcy, mi) > 0) return { kcy, mi };
  }
  throw new Error('The calendar has no month that occurs.');
}

/**
 * When the day `day` of month `mi` of the KCY year `kcy` is reached: that day; where the month is too short to have it
 * (or that year lacks the month), the first of the month after it, when it is over (the owner's rule, UI-2).
 */
function reached(cal: WikiCalendar, kcy: number, mi: number, day: number): number {
  if (cal.monthLength(kcy, mi) >= day) return cal.dayRange(kcy, monthId(cal, mi), day).lo;
  const next = nextMonth(cal, kcy, mi);
  return cal.monthRange(next.kcy, monthId(cal, next.mi)).lo;
}

/**
 * Whole years, then whole months, then the days left over, from day `a` to day `b` (not before it). Every month counts,
 * however short. Whole years by subtraction, then at most a year's months stepped through: never every month between,
 * because this world's dates run over 100,000 years.
 */
function yearsMonthsDays(cal: WikiCalendar, a: Day, b: Day): { years: number; months: number; rest: number } {
  const end = cal.dayRange(b.kcy, monthId(cal, b.monthIndex), b.day).lo;
  let years = yearIndex(cal, b.kcy) - yearIndex(cal, a.kcy);
  let at = reached(cal, cal.shiftYear(a.kcy, years), a.monthIndex, a.day);
  if (at > end) {
    years -= 1;
    at = reached(cal, cal.shiftYear(a.kcy, years), a.monthIndex, a.day);
  }
  let months = 0;
  let m = { kcy: cal.shiftYear(a.kcy, years), mi: a.monthIndex };
  for (let i = 0; i <= 2 * cal.definition.months.length; i++) {
    m = nextMonth(cal, m.kcy, m.mi);
    const next = reached(cal, m.kcy, m.mi, a.day);
    if (next > end) break;
    months += 1;
    at = next;
  }
  return { years, months, rest: Math.round((end - at) / cal.perDay) };
}

function partsOf(
  cal: WikiCalendar,
  ra: ReturnType<typeof resolve>,
  rb: ReturnType<typeof resolve>,
): { years: number; months: number; rest: number; elapsed: number } {
  return { ...yearsMonthsDays(cal, ra, rb), elapsed: rb.epochDay - ra.epochDay };
}

/**
 * The whole years, whole months and days left over from the day of `a` to the day of `b`, and the days elapsed (null:
 * `b` is before `a`). What the words say, before the days left over are put in weeks.
 */
export function partsBetween(
  cal: WikiCalendar,
  a: number,
  b: number,
): { years: number; months: number; rest: number; elapsed: number } | null {
  if (b < a) return null;
  return partsOf(cal, resolve(cal, a), resolve(cal, b));
}

/** Parts that are nothing left out, the last two joined with “and”: “14 years, 5 months and 1 day”. */
function joined(parts: readonly (readonly [number, string])[]): string {
  const said = parts.filter(([n]) => n > 0).map(([n, one]) => plural(n, one));
  return said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : (said[0] ?? '');
}

/** The time from `a` to `b` at `unit`: its words without “later” or “for” (null: none at all), and the days elapsed. */
function between(
  cal: WikiCalendar,
  a: number,
  b: number,
  unit: GapUnit,
): { said: string | null; days: number | null; unit: GapUnit } | null {
  if (b < a) return null;
  const ra = resolve(cal, a);
  const rb = resolve(cal, b);
  if (unit === 'year') {
    const years = yearIndex(cal, rb.kcy) - yearIndex(cal, ra.kcy);
    return { said: years ? plural(years, 'year') : null, days: null, unit };
  }
  if (unit === 'month') {
    const first = (r: typeof ra): Day => ({ kcy: r.kcy, monthIndex: r.monthIndex, day: 1 });
    const g = yearsMonthsDays(cal, first(ra), first(rb));
    const said = joined([
      [g.years, 'year'],
      [g.months, 'month'],
    ]);
    return { said: said || null, days: null, unit };
  }
  const g = partsOf(cal, ra, rb);
  const elapsed = g.elapsed;
  if (elapsed === 0) return { said: null, days: null, unit };
  // Under a year, the days left over in the calendar's own weeks and days; at a year or more, in days.
  const week = cal.definition.weekdays?.length ?? 0;
  const inWeeks = g.years === 0 && week > 1;
  const weeks = inWeeks ? Math.floor(g.rest / week) : 0;
  const days = inWeeks ? g.rest % week : g.rest;
  const said = joined([
    [g.years, 'year'],
    [g.months, 'month'],
    [weeks, 'week'],
    [days, 'day'],
  ]);
  const onlyDays = g.years === 0 && g.months === 0 && weeks === 0;
  return { said, days: onlyDays ? null : elapsed, unit };
}

const coarser = (a: GapUnit, b: GapUnit): GapUnit => (RANK[a] >= RANK[b] ? a : b);

/** Whether `b` falls on the same day as `a`, both known to the day: the gap `arrange` tells apart by order. */
export function sameDay(cal: WikiCalendar, a: Placed | null, b: Placed | null): boolean {
  if (!a || !b || a.unit !== 'day' || b.unit !== 'day' || b.pos < a.pos) return false;
  try {
    return resolve(cal, a.pos).epochDay === resolve(cal, b.pos).epochDay;
  } catch {
    return false;
  }
}

/**
 * The time from `a` to `b` (not before it) at the coarser of their precisions, without “later” or “for”: its words
 * (null: none at all, the same day, month or year), the days elapsed and the unit it was said at. Null when it cannot be
 * said (outside the calendar). The margin's gaps and UI-3's measuring both say the time through this.
 */
export function timeBetween(
  cal: WikiCalendar,
  a: Placed,
  b: Placed,
): { said: string | null; days: number | null; unit: GapUnit } | null {
  try {
    return between(cal, a.pos, b.pos, coarser(a.unit, b.unit));
  } catch {
    return null; // outside the calendar
  }
}

/** The time from `a` to `b` (“2 weeks later”, 16 days; “the same month”); null when it cannot be said. */
export function gapOf(cal: WikiCalendar, a: Placed | null, b: Placed | null): Gap | null {
  if (!a || !b) return null;
  const g = timeBetween(cal, a, b);
  if (!g) return null;
  return g.said === null
    ? { words: `the same ${g.unit}`, days: null }
    : { words: `${g.said} later`, days: g.days };
}

/** “14 years, 5 months and 1 day later (10,173 days)”, “the same month”: the time from `a` to `b` in one run. */
export function gapWords(cal: WikiCalendar, a: Placed | null, b: Placed | null): string | null {
  const g = gapOf(cal, a, b);
  return g && withDays(g);
}

/** How long a span lasted (“for 2 months”, 34 days; “within a day”); null when either end is too uncertain. */
export function lastedOf(cal: WikiCalendar, s: GapShape): Gap | null {
  if (s.kind !== 'span' || !s.from || !s.to || s.open || s.lead) return null;
  const a = unitOfEdge(cal, s.from);
  const b = unitOfEdge(cal, s.to);
  if (!a || !b) return null;
  try {
    const g = between(cal, s.from.lo, s.to.lo, coarser(a, b));
    if (!g) return null;
    return g.said === null
      ? { words: `within a ${g.unit}`, days: null }
      : { words: `for ${g.said}`, days: g.days };
  } catch {
    return null;
  }
}

/** How long a span lasted in one run, as its card says it: “for 2 months (34 days)”. */
export function lastedWords(cal: WikiCalendar, s: GapShape): string | null {
  const g = lastedOf(cal, s);
  return g && withDays(g);
}

/** A date at the precision it is known to, as the calendar writes it. */
export function marginDate(cal: WikiCalendar, p: Placed): string {
  try {
    return cal.format(p.pos, DETAIL[p.unit]);
  } catch {
    return '';
  }
}
