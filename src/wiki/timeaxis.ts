/**
 * W5b.1 (ADR 0140): a timeline's axis, in the world's calendar. Shared by the reader (which draws it) and the tests.
 * Every tick's position and label comes from the calendar engine (`WikiCalendar`): the Ages, the years as each Age
 * numbers them, the month names, the days and the time of day (Arkona's 30-hour day and its seconds come from the
 * calendar's own definition). Nothing about the calendar is worked out here by hand.
 *
 * An axis has two tiers: `major`, the coarser unit in full ("Isar 5A 910"), and `minor`, the finer one as a short part
 * ("3rd"). The finest unit chosen is the one whose ticks stay at least `spacing` pixels apart.
 */
import type { WikiCalendar } from './dates.js';
import { xOf, type AgeBand, type AgeScale, type View, viewRange } from './timescale.js';

export interface Tick {
  readonly p: number;
  readonly x: number;
  readonly label: string;
}

export type AxisUnit = 'age' | 'years' | 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second';

export interface Axis {
  /** The finest unit drawn, with its step (5 years, 10 days, 15 minutes). */
  readonly unit: AxisUnit;
  readonly step: number;
  readonly major: readonly Tick[];
  readonly minor: readonly Tick[];
  /** The calendar detail a point of this axis is said at (1 year … 5 second): choosing a point sets the date so. */
  readonly detail: 1 | 2 | 3 | 4 | 5;
}

/** 1, 2, 5, 10, 20, 50, … at or above n. */
export function niceStep(n: number): number {
  if (!(n > 1)) return 1;
  const k = Math.pow(10, Math.floor(Math.log10(n)));
  for (const m of [1, 2, 5, 10]) if (m * k >= n) return m * k;
  return 10 * k;
}

/** The most ticks a unit may lay down before the axis falls back to a coarser one. */
const MAX_TICKS = 400;

interface Ctx {
  readonly cal: WikiCalendar;
  readonly s: AgeScale;
  readonly v: View;
  readonly lo: number;
  readonly hi: number;
}

const tick = (c: Ctx, p: number, label: string): Tick => ({ p, x: xOf(c.s, c.v, p), label });

/** The eras (Ages) the view touches, as the engine has them, with their first and last positions in it. */
function erasIn(c: Ctx) {
  const e = c.cal.calendar.engine;
  return e.eras
    .map((era) => {
      const first = c.cal.fromEngine(Math.max(era.startsAt, e.minMinute));
      const after = c.cal.fromEngine(era.endsBefore ?? e.maxMinute + 1);
      return { era, first, after };
    })
    .filter((x) => x.after > c.lo && x.first < c.hi);
}

/** Year ticks every `step` years as each Age numbers them (an Age's own first year at its first day). */
function yearTicks(c: Ctx, step: number, label: (p: number) => string): Tick[] | null {
  const e = c.cal.calendar.engine;
  const out: Tick[] = [];
  for (const { era, first, after } of erasIn(c)) {
    const from = Math.max(first, c.lo);
    const to = Math.min(after, c.hi) - 1;
    if (to < from) continue;
    const ka = e.kcyOf(c.cal.toEngine(from));
    const kb = e.kcyOf(c.cal.toEngine(to));
    // The year each Age shows for a KCY, and back: the engine's own numbering (the negative Age counts down).
    const shown = (kcy: number) =>
      e.resolve(Math.max(c.cal.toEngine(c.cal.yearRange(kcy).lo), era.startsAt)).year;
    const da = shown(ka);
    const db = shown(kb);
    const sign = db >= da ? 1 : -1;
    const lo = Math.min(da, db);
    const hi = Math.max(da, db);
    let d = Math.ceil(lo / step) * step;
    if (d === 0 && step === 1) d = 1;
    for (; d <= hi; d += step) {
      if (d === 0) continue;
      const kcy = c.cal.shiftYear(ka, sign * (d - da));
      let p: number;
      try {
        p = Math.max(c.cal.yearRange(kcy).lo, first);
      } catch {
        continue;
      }
      if (p < c.lo || p >= c.hi) continue;
      out.push(tick(c, p, label(p)));
      if (out.length > MAX_TICKS) return null;
    }
  }
  return out;
}

/** Month ticks (every month of every year in view). */
function monthTicks(c: Ctx, label: (p: number) => string): Tick[] | null {
  const e = c.cal.calendar.engine;
  const months = c.cal.definition.months;
  const ka = e.kcyOf(c.cal.toEngine(c.lo));
  const kb = e.kcyOf(c.cal.toEngine(c.hi - 1));
  const out: Tick[] = [];
  for (let kcy = ka; ; kcy = c.cal.shiftYear(kcy, 1)) {
    for (const m of months) {
      let p: number;
      try {
        p = c.cal.monthRange(kcy, m.id).lo;
      } catch {
        continue;
      }
      if (p < c.lo || p >= c.hi) continue;
      out.push(tick(c, p, label(p)));
      if (out.length > MAX_TICKS) return null;
    }
    if (kcy === kb) break;
  }
  return out;
}

/** Ticks every `step` units within each day (days, hours, minutes, seconds), aligned to the calendar's own units. */
function withinDays(
  c: Ctx,
  unit: 'day' | 'hour' | 'minute' | 'second',
  step: number,
  label: (p: number) => string,
): Tick[] | null {
  const perDay = c.cal.perDay;
  const e = c.cal.calendar.engine;
  const len =
    unit === 'day'
      ? perDay
      : unit === 'hour'
        ? e.minutesInHour * c.cal.perMinute
        : unit === 'minute'
          ? c.cal.perMinute
          : 1;
  const out: Tick[] = [];
  if (unit === 'day') {
    // Days of the month at the step (1st, 6th, 11th … at five), so the labels read as the calendar does.
    let p = Math.floor(c.lo / perDay) * perDay;
    if (p < c.lo) p += perDay;
    if ((c.hi - p) / perDay > MAX_TICKS * step) return null;
    for (; p < c.hi; p += perDay) {
      if (step > 1 && (e.resolve(c.cal.toEngine(p)).day - 1) % step !== 0) continue;
      out.push(tick(c, p, label(p)));
      if (out.length > MAX_TICKS) return null;
    }
    return out;
  }
  const every = len * step;
  if ((c.hi - c.lo) / every > MAX_TICKS) return null;
  // Aligned to the day's start (a day is a whole number of the unit).
  const dayStart = Math.floor(c.lo / perDay) * perDay;
  let p = dayStart + Math.ceil((c.lo - dayStart) / every) * every;
  for (; p < c.hi; p += every) {
    const inDay = p - Math.floor(p / perDay) * perDay;
    if (inDay % every !== 0) {
      // A day is not a whole number of steps: start again at the next day.
      p = Math.floor(p / perDay) * perDay + perDay - every;
      continue;
    }
    out.push(tick(c, p, label(p)));
    if (out.length > MAX_TICKS) return null;
  }
  return out;
}

/**
 * The axis for a view: the finest unit whose ticks stay `spacing` pixels apart (and never more than the view can
 * hold), with the next coarser unit in full above it.
 */
export function axisTicks(cal: WikiCalendar, s: AgeScale, v: View, spacing = 64): Axis {
  const { lo, hi } = viewRange(s, v);
  const c: Ctx = { cal, s, v, lo: Math.max(lo, s.lo), hi: Math.min(hi, s.hi) };
  const fits = (ticks: readonly Tick[] | null): ticks is Tick[] => {
    if (!ticks) return false;
    for (let i = 1; i < ticks.length; i++) if (ticks[i]!.x - ticks[i - 1]!.x < spacing) return false;
    return true;
  };
  const full = (detail: 1 | 2 | 3 | 4 | 5) => (p: number) => cal.format(p, detail);
  const ageTicks = (): Tick[] =>
    erasIn(c)
      .filter((x) => x.first >= c.lo)
      .map((x) => tick(c, x.first, cal.format(x.first, 1)));

  const perDay = cal.perDay;
  const days = (c.hi - c.lo) / perDay;
  const e = cal.calendar.engine;
  // From the finest unit that could fit to the coarsest.
  const tries: (() => Axis | null)[] = [];
  if (cal.perMinute > 1 && days < 0.05)
    for (const st of [1, 5, 10, 15, 30])
      tries.push(() => {
        const minor = withinDays(c, 'second', st, (p) => cal.part(p, 'second'));
        return fits(minor)
          ? {
              unit: 'second',
              step: st,
              minor,
              major: withinDays(c, 'minute', 1, full(4)) ?? [],
              detail: 5,
            }
          : null;
      });
  if (days < 2)
    for (const st of [1, 5, 10, 15, 30])
      tries.push(() => {
        const minor = withinDays(c, 'minute', st, (p) => cal.part(p, 'time'));
        return fits(minor)
          ? { unit: 'minute', step: st, minor, major: withinDays(c, 'hour', 1, full(4)) ?? [], detail: 4 }
          : null;
      });
  if (days < 60)
    for (const st of [1, 2, 3, 5, 10, 15].filter((n) => e.hoursInDay % n === 0 || n === 1))
      tries.push(() => {
        const minor = withinDays(c, 'hour', st, (p) => cal.part(p, 'time'));
        return fits(minor)
          ? { unit: 'hour', step: st, minor, major: withinDays(c, 'day', 1, full(3)) ?? [], detail: 4 }
          : null;
      });
  if (days < 4000)
    for (const st of [1, 2, 5, 10])
      tries.push(() => {
        const minor = withinDays(c, 'day', st, (p) => cal.part(p, 'day'));
        return fits(minor)
          ? { unit: 'day', step: st, minor, major: monthTicks(c, full(2)) ?? [], detail: 3 }
          : null;
      });
  tries.push(() => {
    const minor = monthTicks(c, (p) => cal.part(p, 'month'));
    return fits(minor)
      ? { unit: 'month', step: 1, minor, major: yearTicks(c, 1, full(1)) ?? [], detail: 2 }
      : null;
  });
  // Years at a step that fits: from the visible years and the width.
  tries.push(() => {
    const ka = e.kcyOf(cal.toEngine(c.lo));
    const kb = e.kcyOf(cal.toEngine(c.hi - 1));
    const years = Math.max(1, Math.abs(kb - ka));
    let step = niceStep((years * spacing) / Math.max(1, v.width));
    for (let n = 0; n < 6; n++, step = niceStep(step * 2)) {
      const minor = yearTicks(c, step, full(1));
      if (fits(minor)) {
        const coarse = niceStep(step * 10);
        return {
          unit: step === 1 ? 'year' : 'years',
          step,
          minor,
          major: [...ageTicks(), ...((years > coarse ? yearTicks(c, coarse, full(1)) : []) ?? [])].sort(
            (a, b) => a.p - b.p,
          ),
          detail: 1,
        };
      }
    }
    return null;
  });
  for (const t of tries) {
    const a = t();
    if (a) return a;
  }
  return { unit: 'age', step: 1, minor: [], major: ageTicks(), detail: 1 };
}

/**
 * The Ages as the scale needs them, from the calendar engine's eras: each from its first position to the next one's,
 * the last to `end` (the end of the span shown: the later of the present and the last dated thing, which the server
 * sends), with its true length in years from the engine's own year frame.
 */
export function agesOf(cal: WikiCalendar, end: number): AgeBand[] {
  const e = cal.calendar.engine;
  const last = Math.min(end, cal.fromEngine(e.maxMinute + 1));
  const out: AgeBand[] = [];
  for (const era of e.eras) {
    const lo = cal.fromEngine(Math.max(era.startsAt, e.minMinute));
    const hi = Math.min(era.endsBefore === null ? last : cal.fromEngine(era.endsBefore), last);
    if (!(hi > lo)) continue;
    const a = e.kcyOf(cal.toEngine(lo));
    const b = e.kcyOf(cal.toEngine(hi - 1));
    // A calendar without a year 0 skips it.
    const years = b - a + 1 - (a < 0 && b > 0 && cal.definition.hasZeroYear !== true ? 1 : 0);
    out.push({ id: era.id, name: era.name, abbr: era.abbr, lo, hi, years });
  }
  return out;
}
