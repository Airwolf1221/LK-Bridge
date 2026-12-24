/**
 * The wiki's dates (W1, ADR 0104 decision 5; design topic 2). A date is stored as the named date, never as a position:
 * the KCY year, the month by its identity (the calendar's month id, not its place in the year) and the day, with a
 * precision. Its earliest and latest positions on the timeline (minutes from the calendar's epoch) are DERIVED through
 * the bridge's calendar engine (`src/calendar/`, reused unchanged) and recalculated when the calendar changes.
 *
 * Precisions: exact (to the day, or to the time of day), month, year, approximate (a centre with a tolerance), bounded
 * (at some moment between two dates: uncertainty), span (lasting from one date to another, true throughout: a duration;
 * W4d.1, ADR 0128), relative (after or before events), at an event, and unknown. The kind is kept and shown: no date is
 * presented as more precise than the owner made it.
 *
 * Positions are a half-open interval [lo, hi) of the calendar's smallest unit: every moment the date could denote. W4g.2
 * (ADR 0138, the owner's decision 6 of 16 December 2026): that unit is the second where the calendar has seconds
 * (`secondsInMinute`; Arkona's minute has 60), else the minute. The engine counts minutes, so a position is the
 * engine's minute times the seconds in a minute, plus the second ({@link WikiCalendar.toEngine} and `fromEngine` cross
 * between the two; nothing else may). An open side is {@link POS_MIN} or {@link POS_MAX}, so index range scans need no
 * NULL handling.
 */
import * as z from 'zod';
import { CalendarError, createCalendar, type Calendar, type CalendarDefinition } from '../calendar/index.js';
import type { Era } from '../calendar/definition.js';
import { tokenize } from '../calendar/template.js';

export const POS_MIN = -Number.MAX_SAFE_INTEGER;
export const POS_MAX = Number.MAX_SAFE_INTEGER;

// --------------------------------------------------------------------------------------------------- the schema

const year = z.number().int();
const monthId = z.string().min(1);

const exact = z
  .object({
    kind: z.literal('exact'),
    year,
    month: monthId,
    day: z.number().int().min(1),
    hour: z.number().int().min(0).optional(),
    minute: z.number().int().min(0).optional(),
    /** W4g.2 (ADR 0138): to the second, where the calendar has seconds. */
    second: z.number().int().min(0).optional(),
  })
  .strict();
const month = z.object({ kind: z.literal('month'), year, month: monthId }).strict();
const yearOnly = z.object({ kind: z.literal('year'), year }).strict();
const point = z.discriminatedUnion('kind', [exact, month, yearOnly]);
export const datePointSchema = point;
// A month or year cut by an Age boundary needs its Age to retain the written precision.
const durationPoint = z.discriminatedUnion('kind', [
  exact,
  month.extend({ age: z.string().min(1).optional() }),
  yearOnly.extend({ age: z.string().min(1).optional() }),
]);
export type DurationPoint = z.infer<typeof durationPoint>;

export const dateSpecSchema = z.discriminatedUnion('kind', [
  exact,
  month,
  yearOnly,
  z
    .object({
      kind: z.literal('approximate'),
      year,
      month: monthId.optional(),
      day: z.number().int().min(1).optional(),
      tolerance: z.object({ amount: z.number().int().min(0), unit: z.enum(['years', 'days']) }).strict(),
    })
    .strict(),
  z.object({ kind: z.literal('bounded'), from: point, to: point }).strict(),
  // W4d.1 (ADR 0128): lasting from `from` to `to`, both included, each end at its own precision: true throughout.
  z.object({ kind: z.literal('span'), from: point, to: point }).strict(),
  z.object({ kind: z.literal('ongoing'), from: durationPoint, confirmedThrough: durationPoint }).strict(),
  z.object({ kind: z.literal('event'), event: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal('relative'),
      after: z.array(z.string().min(1)).optional(),
      before: z.array(z.string().min(1)).optional(),
    })
    .strict()
    .refine((r) => (r.after?.length ?? 0) + (r.before?.length ?? 0) > 0, {
      message: 'a relative date names at least one event it is after or before',
    }),
  // W2a (ADR 0105): `by` — unknown, but no later than this point. A fact current in canon and imported without dates
  // began at an unknown time by the wiki's present; nothing more is claimed.
  z
    .object({
      kind: z.literal('unknown'),
      by: point.optional(),
      after: point.optional(),
      exclusive: z.literal(true).optional(),
    })
    .strict()
    .refine((d) => !d.exclusive || !!d.after, { message: 'Only a lower bound can be exclusive.' })
    .refine((d) => !d.by || !d.after, { message: 'An unknown date takes only one bound.' }),
]);
export type DateSpec = z.infer<typeof dateSpecSchema>;
export type DatePoint = z.infer<typeof point>;

/** The events a date is anchored to (the anchor index, both ways). */
export function anchorsOf(d: DateSpec | null | undefined): string[] {
  if (!d) return [];
  if (d.kind === 'event') return [d.event];
  if (d.kind === 'relative') return [...(d.after ?? []), ...(d.before ?? [])];
  return [];
}

/** Rewrites the events a date names (a revision's local `$refs` to uids). */
export function mapAnchors(d: DateSpec, f: (ref: string) => string): DateSpec {
  if (d.kind === 'event') return { ...d, event: f(d.event) };
  if (d.kind === 'relative')
    return {
      ...d,
      ...(d.after ? { after: d.after.map(f) } : {}),
      ...(d.before ? { before: d.before.map(f) } : {}),
    };
  return d;
}

// ------------------------------------------------------------------------------------------------- the calendar

export type DateProblemCode = 'DATE_YEAR_GONE' | 'DATE_MONTH_GONE' | 'DATE_DAY_GONE' | 'DATE_INVALID';

/** A date that does not exist in the calendar (refused on a write; a question for the owner after a calendar change). */
export class DateProblem extends Error {
  constructor(
    readonly code: DateProblemCode,
    message: string,
  ) {
    super(message);
    this.name = 'DateProblem';
  }
}

/**
 * W4g.2 (ADR 0138, the owner's decision 6): a wiki's time is to the second. LegendKeeper's definitions count minutes
 * only, so a wiki calendar's minute has 60 seconds unless its definition says otherwise.
 */
export function withSeconds(definition: unknown): unknown {
  const given = definition as Record<string, unknown> | null;
  return given && typeof given === 'object' && given.secondsInMinute === undefined
    ? { ...given, secondsInMinute: 60 }
    : definition;
}

export interface Range {
  readonly lo: number;
  readonly hi: number;
}

/** A named day of a KCY year: where an Age begins (design 2A as changed on 12 December 2026; ADR 0105). */
export const ageStartSchema = z.object({ year, month: monthId, day: z.number().int().min(1) }).strict();
export type AgeStart = z.infer<typeof ageStartSchema>;

/**
 * CAL-1 (ADR 0163): the calendar's last minute as a named moment: the KCY year, month id and day, and the minute of that
 * day (the engine's minutes). Kept across calendar versions as an Age's start is.
 */
export interface CalendarEnd extends AgeStart {
  readonly minute: number;
}

/**
 * One version of a wiki's calendar, over the bridge's calendar engine. KCY is the engine's continuous year (its epoch
 * frame); the Ages are only how a year is displayed. A calendar whose eras restart the whole date (`resetMode:
 * 'calendar'`) has no single KCY year for a month and day, so it is refused for a wiki.
 *
 * Each Age begins at a named date, not at a point in time (the design's change of 12 December 2026): the definition
 * holds `ageStarts`, the KCY year, month id and day each era (Age) begins on, and the era's first minute (`startsAt`,
 * which LegendKeeper's definitions give) is derived from it through the epoch frame alone. So when the length of a year
 * or a month changes, the boundary stays on the same named day and no date's Age label shifts. An era the definition
 * names no start for keeps the previous version's (`previous`), or, the first time, the named day its `startsAt` falls
 * on. Years within an Age are numbered exactly as the engine numbers them (a `year` reset counts the year the Age
 * begins in as its year 1).
 *
 * CAL-1 (ADR 0163): the calendar's end (`maxMinutes`, a raw minute in LegendKeeper's definitions) is kept the same way.
 * When a version is made from a previous one and its definition carries the previous end unchanged, the end falls on
 * the same KCY year, month, day and minute of the day as before, however the year's length changed; a different
 * `maxMinutes` is an explicit new end, and wins. A calendar that does not have that day is refused, as for an Age. A
 * definition with no `maxMinutes` has no end.
 */
export class WikiCalendar {
  readonly calendar: Calendar;
  private readonly monthIndexById = new Map<string, number>();
  /** Where each Age begins, by era id. */
  readonly ageStarts: Readonly<Record<string, AgeStart>>;
  /** CAL-1 (ADR 0163): the named moment the calendar ends on, or null for a calendar without an end. */
  readonly end: CalendarEnd | null;

  constructor(
    readonly version: number,
    definition: unknown,
    previous?: WikiCalendar,
  ) {
    // The year and month structure first: an Age's first minute depends on it alone.
    const structure = createCalendar(definition).engine;
    const raw = definition as Record<string, unknown>;
    const parsed = z.record(z.string(), ageStartSchema).optional().safeParse(raw.ageStarts);
    if (!parsed.success)
      throw new CalendarError(
        'CALENDAR_UNSUPPORTED',
        `The calendar's Age starts cannot be read: ${parsed.error.issues[0]?.message ?? ''}`,
      );
    const given: Record<string, AgeStart> = parsed.data ?? {};
    const months = structure.definition.months;
    const ageStarts: Record<string, AgeStart> = {};
    const startOf = (era: { id: string; startsAt: number; name: string }): number => {
      const named =
        given[era.id] ??
        previous?.ageStarts[era.id] ??
        (() => {
          const m = structure.resolve(era.startsAt);
          return { year: m.kcy, month: months[m.monthIndex]!.id, day: m.day };
        })();
      const monthIndex = months.findIndex((x) => x.id === named.month);
      const minute = monthIndex < 0 ? null : structure.kcyDayStart(named.year, monthIndex, named.day);
      if (minute === null)
        throw new CalendarError(
          'CALENDAR_UNSUPPORTED',
          `The Age “${era.name}” begins on day ${named.day} of month “${named.month}”, KCY ${named.year}, which this calendar does not have: an Age's start is never moved silently.`,
        );
      ageStarts[era.id] = named;
      return minute;
    };
    const def = structure.definition;
    // CAL-1 (ADR 0163): the end carried over from the previous version stays on its named moment.
    const kept =
      typeof def.maxMinutes === 'number' && previous?.end && previous.definition.maxMinutes === def.maxMinutes
        ? previous.end
        : null;
    let maxMinutes = def.maxMinutes;
    if (kept) {
      const monthIndex = months.findIndex((x) => x.id === kept.month);
      const dayStart = monthIndex < 0 ? null : structure.kcyDayStart(kept.year, monthIndex, kept.day);
      if (dayStart === null || kept.minute >= structure.minutesPerDay)
        throw new CalendarError(
          'CALENDAR_UNSUPPORTED',
          `The calendar ends on day ${kept.day} of month “${kept.month}”, KCY ${kept.year}, which this calendar does not have: the calendar's end is never moved silently.`,
        );
      maxMinutes = dayStart + kept.minute;
    }
    const derived = {
      ...def,
      ...(def.negativeEra ? { negativeEra: { ...def.negativeEra, startsAt: startOf(def.negativeEra) } } : {}),
      positiveEras: def.positiveEras.map((e) => ({ ...e, startsAt: startOf(e) })),
      ...(maxMinutes === undefined ? {} : { maxMinutes }),
      ageStarts,
    };
    this.ageStarts = ageStarts;
    this.calendar = createCalendar(derived);
    if (this.calendar.engine.eras.some((e) => e.resetMode === 'calendar'))
      throw new CalendarError(
        'CALENDAR_UNSUPPORTED',
        'A wiki calendar cannot have an era that restarts the whole date: wiki dates are held as KCY years.',
      );
    this.end = endOf(this.calendar);
    this.calendar.engine.definition.months.forEach((m, i) => this.monthIndexById.set(m.id, i));
  }

  get definition(): CalendarDefinition {
    return this.calendar.engine.definition;
  }

  /**
   * W4g.2 (ADR 0138): positions in a minute: the calendar's seconds in a minute (60 for Arkona), or 1 for a calendar
   * without seconds (positions in minutes, as before W4g.2).
   */
  get perMinute(): number {
    return (this.definition as { secondsInMinute?: number }).secondsInMinute ?? 1;
  }

  /** Positions in a day (Arkona's: 30 hours of 60 minutes of 60 seconds). */
  get perDay(): number {
    return this.calendar.engine.minutesPerDay * this.perMinute;
  }

  /** The engine's minute a position falls in. */
  toEngine(pos: number): number {
    return Math.floor(pos / this.perMinute);
  }

  /** The first position of an engine minute. */
  fromEngine(minute: number): number {
    return minute * this.perMinute;
  }

  /** The month's current name (its label; renaming a month changes only this). */
  monthName(id: string): string | null {
    const i = this.monthIndexById.get(id);
    return i === undefined ? null : this.definition.months[i]!.name;
  }

  private monthIndex(id: string): number {
    const i = this.monthIndexById.get(id);
    if (i === undefined)
      throw new DateProblem('DATE_MONTH_GONE', `The calendar has no month with id “${id}”.`);
    return i;
  }

  private pieces(kcy: number) {
    try {
      return this.calendar.engine.yearsOfKcy(kcy);
    } catch (e) {
      if (e instanceof CalendarError)
        throw new DateProblem('DATE_YEAR_GONE', `KCY ${kcy} is not a year of this calendar: ${e.message}`);
      throw e;
    }
  }

  /** Every moment of the KCY year. */
  yearRange(kcy: number): Range {
    const p = this.pieces(kcy);
    return { lo: this.fromEngine(p[0]!.from), hi: this.fromEngine(p[p.length - 1]!.to + 1) };
  }

  /** The era and era year to compose a day of a KCY year with (the epoch frame: any era of the year gives the same minute). */
  private eraYear(kcy: number): { era: Era; year: number } {
    const p = this.pieces(kcy)[0]!;
    return { era: p.era, year: p.year };
  }

  /** A position (the engine's minute, in positions). */
  private compose(kcy: number, monthId: string, day: number, hour = 0, minute = 0): number {
    const { era, year: y } = this.eraYear(kcy);
    const monthIndex = this.monthIndex(monthId);
    try {
      return this.fromEngine(this.calendar.engine.compose({ era, year: y, monthIndex, day, hour, minute }));
    } catch (e) {
      if (e instanceof CalendarError) {
        const code: DateProblemCode =
          e.code === 'DATE_IMPOSSIBLE_DAY'
            ? 'DATE_DAY_GONE'
            : e.code === 'DATE_INVALID_YEAR'
              ? 'DATE_YEAR_GONE'
              : 'DATE_INVALID';
        throw new DateProblem(code, e.message);
      }
      throw e;
    }
  }

  monthRange(kcy: number, monthId: string): Range {
    const lo = this.compose(kcy, monthId, 1);
    const { era, year: y } = this.eraYear(kcy);
    const len = this.calendar.engine.monthLength(era, y, this.monthIndex(monthId));
    return { lo, hi: lo + len * this.perDay };
  }

  /** UI-2 (ADR 0151): days in the month (by its place in the year) of a KCY year; 0 where that year lacks it. */
  monthLength(kcy: number, monthIndex: number): number {
    const { era, year: y } = this.eraYear(kcy);
    return this.calendar.engine.monthLength(era, y, monthIndex);
  }

  dayRange(kcy: number, monthId: string, day: number): Range {
    const lo = this.compose(kcy, monthId, day);
    return { lo, hi: lo + this.perDay };
  }

  minuteRange(kcy: number, monthId: string, day: number, hour: number, minute: number): Range {
    const lo = this.compose(kcy, monthId, day, hour, minute);
    return { lo, hi: lo + this.perMinute };
  }

  /** W4g.2 (ADR 0138): one second of a day; refused where the calendar has no seconds or the second is not one. */
  secondRange(
    kcy: number,
    monthId: string,
    day: number,
    hour: number,
    minute: number,
    second: number,
  ): Range {
    if (this.perMinute === 1)
      throw new DateProblem('DATE_INVALID', 'This calendar counts no seconds: give the time to the minute.');
    if (second >= this.perMinute)
      throw new DateProblem(
        'DATE_INVALID',
        `A minute has ${this.perMinute} seconds (0–${this.perMinute - 1}); ${second} is not one of them.`,
      );
    const lo = this.compose(kcy, monthId, day, hour, minute) + second;
    return { lo, hi: lo + 1 };
  }

  /**
   * W4i (ADR 0150): the day a position falls in, as a day of the calendar (KCY year, month id, day): the day before a
   * date is the day holding the position just before it. From the engine's own resolution: nothing worked out by hand.
   */
  dayAt(pos: number): { kind: 'exact'; year: number; month: string; day: number } {
    const m = this.calendar.engine.resolve(this.toEngine(pos));
    return { kind: 'exact', year: m.kcy, month: this.definition.months[m.monthIndex]!.id, day: m.day };
  }

  /** KCY `kcy` moved by `n` years (a calendar without a year 0 skips it). */
  shiftYear(kcy: number, n: number): number {
    if (this.definition.hasZeroYear === true) return kcy + n;
    // Labels …, -2, -1, 1, 2, … as indices …, -2, -1, 0, 1, … (the engine's year frame).
    const index = (kcy > 0 ? kcy - 1 : kcy) + n;
    return index >= 0 ? index + 1 : index;
  }

  /**
   * W5b.1 (ADR 0140): one part of a position as the calendar writes it, for a timeline's short axis labels under a
   * fuller one: the month's name (`Isar`), the day of the month (`3rd`), the time of day (`14:30`), or the time to the
   * second (`14:30:05`). From the engine's own templates: nothing is worked out by hand.
   */
  part(pos: number, part: 'month' | 'day' | 'time' | 'second'): string {
    const minute = this.toEngine(pos);
    const m = this.calendar.engine.resolve(minute);
    const t = (template: string) => this.calendar.engine.render(tokenize(template), m);
    if (part === 'month') return t('MMMM');
    if (part === 'day') return t('D^');
    const hm = t('HH:mm');
    return part === 'time' ? hm : `${hm}:${String(pos - this.fromEngine(minute)).padStart(2, '0')}`;
  }

  /**
   * A position as the calendar writes it, at a detail (1 year, 2 month, 3 day, 4 time to the minute, 5 to the second):
   * the Ages are display only.
   */
  format(pos: number, detail: 1 | 2 | 3 | 4 | 5): string {
    const minute = this.toEngine(pos);
    if (detail < 5) return this.calendar.engine.format(minute, detail as 1 | 2 | 3 | 4);
    const second = pos - this.fromEngine(minute);
    return `${this.calendar.engine.format(minute, 4)}:${String(second).padStart(2, '0')}`;
  }
}

/** CAL-1 (ADR 0163): the named moment a calendar's last minute falls on, or null for a calendar without an end. */
function endOf(calendar: Calendar): CalendarEnd | null {
  const engine = calendar.engine;
  if (typeof engine.definition.maxMinutes !== 'number') return null;
  let m;
  try {
    m = engine.resolve(engine.maxMinute);
  } catch (e) {
    if (e instanceof CalendarError) return null;
    throw e;
  }
  return {
    year: m.kcy,
    month: engine.definition.months[m.monthIndex]!.id,
    day: m.day,
    minute: m.hour * engine.minutesInHour + m.minuteOfHour,
  };
}

// -------------------------------------------------------------------------------------------- deriving positions

/** The positions of the events a date may be anchored to: null when the event has no date, or an unknown one. */
export type EventPositions = (event: string, seen: ReadonlySet<string>) => Range | null;

const pointRange = (cal: WikiCalendar, p: DatePoint): Range => {
  switch (p.kind) {
    case 'exact':
      return p.hour === undefined
        ? cal.dayRange(p.year, p.month, p.day)
        : p.second !== undefined
          ? cal.secondRange(p.year, p.month, p.day, p.hour, p.minute ?? 0, p.second)
          : cal.minuteRange(p.year, p.month, p.day, p.hour, p.minute ?? 0);
    case 'month':
      return cal.monthRange(p.year, p.month);
    case 'year':
      return cal.yearRange(p.year);
  }
};

/** A named point can straddle the first or last supported minute of the calendar. */
export function supportedPointRange(cal: WikiCalendar, point: DatePoint): Range {
  const r = pointRange(cal, point);
  const engine = cal.calendar.engine;
  const lo = Math.max(r.lo, cal.fromEngine(engine.minMinute));
  const hi = Math.min(r.hi, cal.fromEngine(engine.maxMinute + 1));
  if (lo >= hi) throw new DateProblem('DATE_INVALID', 'The endpoint falls outside the supported calendar.');
  return { lo, hi };
}

export function durationPointRange(cal: WikiCalendar, point: DurationPoint): Range {
  if (
    point.kind === 'exact' &&
    ((point.minute !== undefined && point.hour === undefined) ||
      (point.second !== undefined && (point.hour === undefined || point.minute === undefined)))
  )
    throw new DateProblem(
      'DATE_INVALID',
      'A minute requires an hour, and a second requires an hour and minute.',
    );
  const whole = supportedPointRange(cal, point);
  if (point.kind === 'exact') return whole;
  const eraAt = (p: number) => cal.calendar.engine.resolve(cal.toEngine(p)).era;
  if (!point.age) {
    if (eraAt(whole.lo).id !== eraAt(whole.hi - 1).id)
      throw new DateProblem(
        'DATE_INVALID',
        'This endpoint straddles an Age boundary. Include the Age or write the date in calendar words.',
      );
    return whole;
  }
  const era = cal.calendar.engine.eras.find((e) => e.id === point.age);
  if (!era) throw new DateProblem('DATE_INVALID', 'The calendar has no such Age.');
  const lo = Math.max(whole.lo, cal.fromEngine(era.startsAt));
  const hi = Math.min(whole.hi, era.endsBefore == null ? whole.hi : cal.fromEngine(era.endsBefore));
  if (hi <= lo) throw new DateProblem('DATE_INVALID', 'The endpoint falls outside its named Age.');
  return { lo, hi };
}

export function spanBounds(cal: WikiCalendar, d: Extract<DateSpec, { kind: 'span' | 'ongoing' }>) {
  return d.kind === 'ongoing'
    ? { start: durationPointRange(cal, d.from), through: durationPointRange(cal, d.confirmedThrough) }
    : { start: supportedPointRange(cal, d.from), through: supportedPointRange(cal, d.to) };
}

/** How finely a point is written: 1 a year, 2 a month, 3 a day, 4 a time, 5 to the second. */
export function pointDetail(p: DatePoint) {
  return p.kind === 'year'
    ? 1
    : p.kind === 'month'
      ? 2
      : p.hour === undefined
        ? 3
        : p.second === undefined
          ? 4
          : 5;
}

// A calendar can use KCY as an Age abbreviation, a month name or literal date text.
export function absolutePointWords(cal: WikiCalendar, year: number, month?: string): string {
  const prefix = month === undefined ? '' : month + ' ';
  // Preserve the world's own syntax, including a literal equals sign in a custom template.
  let separator = ' ';
  while (cal.calendar.parser.matchesForm(`${prefix}KCY${separator}${year}`)) {
    separator = separator === ' ' ? '=' : separator + '=';
  }
  return `${prefix}KCY${separator}${year}`;
}

export function durationPointWords(cal: WikiCalendar, p: DurationPoint): string {
  try {
    const { lo } = durationPointRange(cal, p);
    if (p.kind !== 'exact' && !p.age) {
      return absolutePointWords(
        cal,
        p.year,
        p.kind === 'month' ? (cal.monthName(p.month) ?? p.month) : undefined,
      );
    }
    return cal.format(lo, pointDetail(p));
  } catch (e) {
    if (!(e instanceof DateProblem)) throw e;
    if (p.kind === 'exact') return `${writtenDate(cal, p)} (not in this calendar)`;
    // Keep a removed month or Age editable after a calendar revision.
    const absolute = absolutePointWords(
      cal,
      p.year,
      p.kind === 'month' ? (cal.monthName(p.month) ?? p.month) : undefined,
    );
    return `${absolute}${p.age ? ` (Age ${p.age})` : ''} (not in this calendar)`;
  }
}

/**
 * Every moment a date could denote, as [lo, hi). Throws {@link DateProblem} for a date the calendar does not have. An
 * unknown date, or one anchored to an event with no date, is the whole timeline.
 */
export function rangeOf(
  cal: WikiCalendar,
  d: DateSpec,
  events: EventPositions,
  seen: ReadonlySet<string> = new Set(),
): Range {
  switch (d.kind) {
    case 'exact':
    case 'month':
    case 'year':
      return pointRange(cal, d);
    case 'approximate': {
      const centre =
        d.month === undefined
          ? cal.yearRange(d.year)
          : d.day === undefined
            ? cal.monthRange(d.year, d.month)
            : cal.dayRange(d.year, d.month, d.day);
      if (d.tolerance.unit === 'days') {
        const span = d.tolerance.amount * cal.perDay;
        return { lo: centre.lo - span, hi: centre.hi + span };
      }
      const n = d.tolerance.amount;
      if (n === 0) return centre;
      return {
        lo: cal.yearRange(cal.shiftYear(d.year, -n)).lo,
        hi: cal.yearRange(cal.shiftYear(d.year, n)).hi,
      };
    }
    case 'ongoing':
    case 'span': {
      const { start, through } = spanBounds(cal, d);
      if (through.hi <= start.lo)
        throw new DateProblem(
          'DATE_INVALID',
          d.kind === 'ongoing'
            ? 'The confirmation falls before the start.'
            : 'A span’s end is before its start.',
        );
      return { lo: start.lo, hi: through.hi };
    }
    case 'bounded': {
      const a = pointRange(cal, d.from);
      const b = pointRange(cal, d.to);
      if (b.hi <= a.lo) throw new DateProblem('DATE_INVALID', 'A bounded date’s end is before its start.');
      return { lo: a.lo, hi: b.hi };
    }
    case 'event':
      return events(d.event, seen) ?? { lo: POS_MIN, hi: POS_MAX };
    case 'relative': {
      let lo = POS_MIN;
      let hi = POS_MAX;
      for (const e of d.after ?? []) {
        const r = events(e, seen);
        if (r && r.lo > lo) lo = r.lo;
      }
      for (const e of d.before ?? []) {
        const r = events(e, seen);
        if (r && r.hi < hi) hi = r.hi;
      }
      if (hi <= lo)
        throw new DateProblem('DATE_INVALID', 'A relative date’s events leave no time between them.');
      return { lo, hi };
    }
    case 'unknown':
      // A fact with this end still held through the last second of X.
      // Plain “after X” begins beyond X. A last known end (“unknown
      // after X”) includes the whole of X, as in existing records.
      if (d.after) return { lo: pointRange(cal, d.after).hi - (d.exclusive ? 0 : 1), hi: POS_MAX };
      return d.by ? { lo: POS_MIN, hi: pointRange(cal, d.by).hi } : { lo: POS_MIN, hi: POS_MAX };
  }
}

const ordinalDay = (cal: WikiCalendar, p: { year: number; month: string; day: number }) =>
  cal.format(cal.dayRange(p.year, p.month, p.day).lo, 3);

/** A date as the owner wrote it, never more precise: `Kumikas 17th, 4A 611`, `c. 4A 611 (± 5 years)`, `after the wedding`. */
export function describeDate(cal: WikiCalendar, d: DateSpec, eventName: (uid: string) => string): string {
  try {
    switch (d.kind) {
      case 'exact':
      case 'month':
      case 'year':
        return cal.format(supportedPointRange(cal, d).lo, pointDetail(d));
      case 'approximate': {
        const c =
          d.month === undefined
            ? cal.format(cal.yearRange(d.year).lo, 1)
            : d.day === undefined
              ? cal.format(cal.monthRange(d.year, d.month).lo, 2)
              : ordinalDay(cal, { year: d.year, month: d.month, day: d.day });
        return `c. ${c} (± ${d.tolerance.amount} ${d.tolerance.unit === 'years' ? (d.tolerance.amount === 1 ? 'year' : 'years') : d.tolerance.amount === 1 ? 'day' : 'days'})`;
      }
      case 'bounded':
        return `between ${describeDate(cal, d.from, eventName)} and ${describeDate(cal, d.to, eventName)}`;
      case 'ongoing':
        return `ongoing from ${durationPointWords(cal, d.from)}, confirmed through ${durationPointWords(cal, d.confirmedThrough)}`;
      case 'span':
        return `${describeDate(cal, d.from, eventName)} – ${describeDate(cal, d.to, eventName)}`;
      case 'event':
        return `at ${eventName(d.event)}`;
      case 'relative': {
        const parts: string[] = [];
        if (d.after?.length) parts.push(`after ${d.after.map(eventName).join(' and ')}`);
        if (d.before?.length) parts.push(`before ${d.before.map(eventName).join(' and ')}`);
        return parts.join(', ');
      }
      case 'unknown':
        if (d.after) return `${d.exclusive ? '' : 'unknown '}after ${describeDate(cal, d.after, eventName)}`;
        return d.by ? `unknown (by ${describeDate(cal, d.by, eventName)})` : 'unknown';
    }
  } catch (e) {
    if (e instanceof DateProblem) return `${writtenDate(cal, d)} (not in this calendar)`;
    throw e;
  }
}

const nth = (n: number) => {
  const t = n % 100;
  return `${n}${t >= 11 && t <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};

/**
 * A date the current calendar does not have, as it was written (design 2A: kept, never moved): the month by its name
 * where the calendar still has it (else its id), the day as written, the year in eras where it still exists (else as
 * a KCY year).
 */
function writtenDate(cal: WikiCalendar, d: DateSpec): string {
  const year = (kcy: number) => {
    try {
      const pieces = cal.calendar.engine.yearsOfKcy(kcy);
      if (pieces.length === 1) return cal.calendar.engine.format(pieces[0]!.from, 1);
    } catch (e) {
      if (!(e instanceof CalendarError)) throw e;
    }
    return absolutePointWords(cal, kcy);
  };
  const point = (p: { year: number; month?: string | undefined; day?: number | undefined }) =>
    p.month === undefined
      ? year(p.year)
      : p.day === undefined
        ? `${cal.monthName(p.month) ?? p.month} ${year(p.year)}`
        : `${cal.monthName(p.month) ?? p.month} ${nth(p.day)}, ${year(p.year)}`;
  switch (d.kind) {
    case 'exact': {
      if (d.hour === undefined) return point(d);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${point(d)}, ${pad(d.hour)}:${pad(d.minute ?? 0)}${d.second === undefined ? '' : ':' + pad(d.second)}`;
    }
    case 'month':
    case 'year':
      return point(d);
    case 'approximate':
      return `c. ${point(d)} (± ${d.tolerance.amount} ${d.tolerance.unit})`;
    case 'bounded':
      return `between ${point(d.from)} and ${point(d.to)}`;
    case 'ongoing':
      return `ongoing from ${point(d.from)}, confirmed through ${point(d.confirmedThrough)}`;
    case 'span':
      return `${point(d.from)} – ${point(d.to)}`;
    default:
      return 'a date';
  }
}

/**
 * W4d.1 (ADR 0128): whether a date certainly covers a whole stretch of time. A span is true at every moment from its
 * first to its last; every other kind names one moment somewhere in its range (a bounded date, an approximate one, a
 * month or a day alike), so it is certain at a query only when its whole range lies inside the query.
 */
export const isSpan = (
  d: DateSpec | null | undefined,
): d is Extract<DateSpec, { kind: 'span' | 'ongoing' }> => d?.kind === 'span' || d?.kind === 'ongoing';

/** The note a fact imported without dates carries (W2a); the reader says it once under a list, not on every fact. */
export const IMPORTED_WITHOUT_DATES = 'imported without dates';
