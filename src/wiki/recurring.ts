/**
 * W4g.2 part 2c (ADR 0138; the owner's decision 5 of 16 December 2026, FB-013 and FB-010): a date that recurs, as a
 * value of its own kind. A festival on Azah 16th every year, a market every week on one weekday from 08:00 to 20:00.
 *
 * - every year on a month and day; every month on a day; every week on a weekday (Arkona's week has eight);
 * - FB-142: every year, every year in a month, every month or every week whose day is not known (an annual intake, a
 *   weekly council): kept in those words and never placed on a day;
 * - an optional time of day, or a range of times;
 * - the fact's own start and end say when it applies (a festival kept from 3A 91), as for any fact.
 *
 * Months are kept by id, so renaming a month renames it here too; a weekday by its place in the week. Validated against
 * the calendar: the month exists, the day is in it (in some month, for every month), the weekday is one of the week's,
 * and the hours, minutes and seconds are the calendar's (Arkona's day has 30 hours).
 *
 * W5b's timelines will place each occurrence in a span of years; this module says only what recurs and in what words.
 */
import * as z from 'zod';
import { WikiError } from './store.js';
import { absolutePointWords, type WikiCalendar } from './dates.js';

const timeSchema = z
  .object({
    hour: z.number().int().min(0),
    minute: z.number().int().min(0),
    second: z.number().int().min(0).optional(),
  })
  .strict();
export type TimeOfDay = z.infer<typeof timeSchema>;

export const recurringSpecSchema = z
  .object({
    every: z.enum(['year', 'month', 'week']),
    /** A multi-year cycle. Omit for the ordinary annual schedule. */
    interval: z.number().int().min(2).optional(),
    /** A known occurrence year in the calendar's continuous frame (KCY). */
    anchorYear: z.number().int().optional(),
    /** The named Age of a written anchor. */
    anchorEra: z.string().min(1).optional(),
    /** The year number within the recorded Age, independent of its displayed name. */
    anchorOrdinal: z.number().int().optional(),
    /** The calendar's year label at the time the named anchor was recorded. */
    anchorLabel: z.string().min(1).max(200).optional(),
    /** every year: the month's id. */
    month: z.string().min(1).optional(),
    /** every year (with its month) or every month: the day of the month; FB-142: absent when not known. */
    day: z.number().int().min(1).optional(),
    /** every week: the weekday's place in the week, from 0; FB-142: absent when not known. */
    weekday: z.number().int().min(0).optional(),
    /** A time of day, or the start of a range of times. */
    at: timeSchema.optional(),
    /** The end of a range of times (with `at`). */
    until: timeSchema.optional(),
  })
  .strict();
export type RecurringSpec = z.infer<typeof recurringSpecSchema>;

const nth = (n: number) => {
  const t = n % 100;
  return `${n}${t >= 11 && t <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};
const two = (n: number) => String(n).padStart(2, '0');
const clock = (t: TimeOfDay) =>
  `${two(t.hour)}:${two(t.minute)}${t.second !== undefined ? `:${two(t.second)}` : ''}`;

const weekdaysOf = (cal: WikiCalendar) => (cal.definition.weekdays ?? []).map((w) => w.name);
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();

const refuse = (why: string): never => {
  throw new WikiError('INVALID', `Not a recurring date: ${why}.`);
};

/** Find a minute shared by the recorded Age-year and the known part of the schedule.
 * A KCY year can straddle two Ages or be cut short by the calendar's last minute. */
function anchorMinute(cal: WikiCalendar, r: RecurringSpec, year: number): number | null {
  const e = cal.calendar.engine;
  let pieces;
  try {
    pieces = e.yearsOfKcy(year);
  } catch {
    return null;
  }
  let lo = e.minMinute;
  let hi = e.maxMinute;
  let lastEndpoint: number | undefined;
  if (r.month !== undefined) {
    const i = cal.definition.months.findIndex((m) => m.id === r.month);
    const start = e.kcyDayStart(year, i, r.day ?? 1);
    if (start === null) return null;
    const days = r.day === undefined ? e.rules.monthLength(year, i) : 1;
    lo = start;
    hi = start + days * e.minutesPerDay - 1;
    if (r.day !== undefined && r.at) {
      lo = start + r.at.hour * e.minutesInHour + r.at.minute;
      hi = lo;
      if (r.until) lastEndpoint = start + r.until.hour * e.minutesInHour + r.until.minute;
    }
  }
  for (const piece of pieces) {
    if (r.anchorEra !== undefined && piece.era.id !== r.anchorEra) continue;
    if (r.anchorOrdinal !== undefined && piece.year !== r.anchorOrdinal) continue;
    if (lastEndpoint !== undefined && (lastEndpoint < piece.from || lastEndpoint > piece.to)) continue;
    const first = Math.max(piece.from, lo);
    if (first <= Math.min(piece.to, hi)) return first;
  }
  return null;
}

/** Throws, in words, unless the spec is one the calendar has; `world` names whose day it is (the wiki's name). */
export function checkRecurring(cal: WikiCalendar, r: RecurringSpec, world = cal.definition.name): void {
  const months = cal.definition.months;
  if (!recurringSpecSchema.safeParse(r).success) refuse('check the interval, calendar fields and times');
  if (r.interval !== undefined && r.every !== 'year') refuse('only years take an interval');
  if (r.anchorEra !== undefined && r.anchorYear === undefined) refuse('an anchor Age needs its year');
  if (r.anchorYear !== undefined && r.interval === undefined) refuse('an anchor needs a multi-year cycle');
  if (r.every === 'year') {
    if (r.weekday !== undefined) refuse('every year takes a month and day, not a weekday');
    if (r.day !== undefined && r.month === undefined) refuse('a day needs a month');
    if (r.month !== undefined) {
      const m = months.find((x) => x.id === r.month);
      if (!m) return refuse(`the calendar has no month “${r.month}”`);
      if (r.day !== undefined && r.day > m.length) refuse(`${m.name} has ${m.length} days`);
    }
  } else if (r.every === 'month') {
    if (r.month !== undefined || r.weekday !== undefined) refuse('every month takes a day alone');
    const longest = Math.max(...months.map((m) => m.length));
    if (r.day !== undefined && r.day > longest)
      refuse(`no month has ${r.day} days (the longest has ${longest})`);
  } else {
    if (r.month !== undefined || r.day !== undefined) refuse('every week takes a weekday alone');
    const week = weekdaysOf(cal);
    if (r.weekday !== undefined && r.weekday >= week.length) refuse(`the week has ${week.length} days`);
  }
  if (r.until && !r.at) refuse('a range of times needs its start');
  const hours = cal.calendar.engine.hoursInDay;
  const minutes = cal.calendar.engine.minutesInHour;
  const seconds = cal.perMinute;
  for (const t of [r.at, r.until]) {
    if (!t) continue;
    if (t.hour >= hours) refuse(`${world}’s day has ${hours} hours (0–${hours - 1})`);
    if (t.minute >= minutes) refuse(`an hour has ${minutes} minutes (0–${minutes - 1})`);
    if (t.second !== undefined && seconds === 1)
      refuse('this calendar counts no seconds: give the time to the minute');
    if (t.second !== undefined && t.second >= seconds)
      refuse(`a minute has ${seconds} seconds (0–${seconds - 1})`);
  }
  if ((r.anchorOrdinal !== undefined || r.anchorLabel !== undefined) && r.anchorEra === undefined)
    refuse('a named anchor needs its Age');
  if (r.anchorYear !== undefined) {
    const minute = anchorMinute(cal, r, r.anchorYear);
    if (
      minute === null ||
      (r.anchorOrdinal === undefined &&
        r.anchorLabel !== undefined &&
        cal.calendar.engine.format(minute, 1) !== r.anchorLabel)
    )
      refuse('the schedule falls outside the anchor Age-year or calendar');
  }
}

/** Apply the same calendar rules on reads as on writes, keeping incompatible saved facts readable. */
function placeable(cal: WikiCalendar, r: RecurringSpec): boolean {
  try {
    checkRecurring(cal, r);
    return true;
  } catch (error) {
    if (error instanceof WikiError && error.code === 'INVALID') return false;
    throw error;
  }
}

/** “every year on Azah 16th”, “every week on Naelia, 08:00–20:00”; FB-142: “every year in Azah”, “every week”. */
export function recurringWords(cal: WikiCalendar, r: RecurringSpec): string {
  let when: string;
  if (r.every === 'year') {
    when = r.interval === undefined ? 'every year' : `every ${r.interval} years`;
    if (r.month !== undefined) {
      const name = cal.monthName(r.month) ?? r.month;
      when += r.day === undefined ? ` in ${name}` : ` on ${name} ${nth(r.day)}`;
    }
    if (r.anchorYear !== undefined) {
      const label =
        r.anchorLabel ??
        `${absolutePointWords(cal, r.anchorYear)}${r.anchorEra ? ` in Age ${r.anchorEra}` : ''}`;
      when += ` (anchor ${label})`;
    }
  } else if (r.every === 'month')
    when = r.day === undefined ? 'every month' : `every month on the ${nth(r.day)}`;
  else
    when =
      r.weekday === undefined
        ? 'every week'
        : `every week on ${weekdaysOf(cal)[r.weekday] ?? `weekday ${r.weekday + 1}`}`;
  if (r.at) when += `, ${clock(r.at)}${r.until ? `–${clock(r.until)}` : ''}`;
  return placeable(cal, r) ? when : when + ' — the current calendar cannot place this schedule';
}

const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const timeOf = (s: string): TimeOfDay | null => {
  const m = TIME.exec(s.trim());
  if (!m) return null;
  return { hour: +m[1]!, minute: +m[2]!, ...(m[3] !== undefined ? { second: +m[3] } : {}) };
};

// Accept ordinary cardinal and ordinal words below a hundred as well as numeric intervals.
const counts = new Map<string, number>();
const small =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const ordinals =
  'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth'.split(
    ' ',
  );
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
for (let n = 2; n < 100; n++) {
  const ten = tens[Math.floor(n / 10)]!;
  const unit = n % 10;
  const cardinal = n < 20 ? small[n] : unit ? `${ten} ${small[unit]}` : ten;
  const ordinal = n < 20 ? ordinals[n] : unit ? `${ten} ${ordinals[unit]}` : ten.slice(0, -1) + 'ieth';
  counts.set(`${cardinal} years`, n);
  counts.set(`${ordinal} year`, n);
  counts.set(`${nth(n)} year`, n);
}

function readCycle(cal: WikiCalendar, head: string): RecurringSpec | null {
  const match =
    /^every ([a-z]+(?:[- ][a-z]+)?|\d+(?:st|nd|rd|th)?) (years?)(?: (?:in (.+?)|on (.+?) (\d+)(?:st|nd|rd|th)?))?(?: \(anchor (.+)\))?$/iu.exec(
      head,
    );
  if (!match) return null;
  const [, count, unit, inMonth, onMonth, day, anchor] = match;
  const plural = unit!.toLowerCase() === 'years';
  const interval =
    plural && /^\d+$/.test(count!) ? Number(count) : counts.get(fold(`${count!.replace('-', ' ')} ${unit}`));
  if (interval === undefined) return null;
  const spec: RecurringSpec = { every: 'year', interval };
  const name = inMonth ?? onMonth;
  if (name !== undefined) {
    const matches = cal.definition.months.filter((m) => fold(m.name) === fold(name));
    if (matches.length !== 1) return refuse(`“${name}” must name one calendar month`);
    spec.month = matches[0]!.id;
    if (day !== undefined) spec.day = Number(day);
  }
  if (anchor !== undefined) {
    const numeric = /^kcy(?: |=+)(-?\d+)(?: in age (.+))?$/iu.exec(anchor);
    if (numeric && !cal.calendar.parser.matchesForm(anchor)) {
      spec.anchorYear = Number(numeric[1]);
      if (numeric[2] !== undefined) {
        const eras = cal.calendar.engine.eras.filter((era) => era.id === numeric[2]);
        if (eras.length !== 1) return refuse('the anchor must identify one Age');
        spec.anchorEra = eras[0]!.id;
      }
      return spec;
    }
    try {
      const parsed = cal.calendar.parser.parse(anchor);
      if (parsed.form === 'year') {
        spec.anchorYear = parsed.kcy.start;
        spec.anchorEra = parsed.era.id;
        spec.anchorOrdinal = cal.calendar.engine.resolve(parsed.start).year;
        spec.anchorLabel = cal.calendar.engine.format(parsed.start, 1);
      }
    } catch {
      // Give the same instruction for an unrecognised date and a date of the wrong precision.
    }
    if (spec.anchorYear === undefined) refuse('the anchor must be one calendar year');
  }
  return spec;
}

/**
 * Reads the words `recurringWords` writes (and their usual variants: “every Azah 16th”, “yearly on …”, “weekly on …”,
 * “monthly on the 3rd”, a range with “-”, “–” or “to”). FB-142: “every year”, “every year in Azah”, “every month” and
 * “every week” (or “yearly”, “annually”, “monthly”, “weekly”) say the day is not known. Throws in words when they say
 * no recurring date.
 */
export function readRecurring(cal: WikiCalendar, words: string, world?: string): RecurringSpec {
  const text = words.trim().replace(/\s+/g, ' ');
  // The time or times, after the last comma.
  let head = text;
  let at: TimeOfDay | undefined;
  let until: TimeOfDay | undefined;
  const comma = text.lastIndexOf(',');
  if (comma >= 0) {
    const tail = text.slice(comma + 1).trim();
    const [a, b, extra] = tail.split(/\s*(?:–|—|-|\bto\b)\s*/);
    const ta = a ? timeOf(a) : null;
    if (ta) {
      if (extra !== undefined) refuse('give only one range of times');
      at = ta;
      if (b !== undefined) {
        const tb = timeOf(b);
        if (!tb) refuse(`“${tail}” is not a time or a range of times (14:30, or 08:00–20:00)`);
        until = tb!;
      }
      head = text.slice(0, comma).trim();
    }
  }
  const h = fold(head);
  const times = { ...(at ? { at } : {}), ...(until ? { until } : {}) };
  let spec: RecurringSpec | null = null;
  const week = /^(?:every week on|weekly on|every) (.+)$/.exec(h);
  const month = /^(?:every month on|monthly on) (?:the )?(\d+)(?:st|nd|rd|th)?$/.exec(h);
  const year = /^(?:every year on|yearly on|annually on|every) (.+?) (\d+)(?:st|nd|rd|th)?$/.exec(h);
  const cycle = readCycle(cal, head);
  // FB-142: the period alone, or a year's month alone: the day is not known.
  const dayless = /^(?:every (year|month|week)|(yearly|annually|monthly|weekly))(?: in (.+))?$/.exec(h);
  if (cycle) spec = { ...cycle, ...times };
  else if (dayless) {
    const word = dayless[1] ?? dayless[2]!;
    const every =
      word === 'month' || word === 'monthly'
        ? 'month'
        : word === 'week' || word === 'weekly'
          ? 'week'
          : 'year';
    if (dayless[3] === undefined) spec = { every, ...times };
    else if (every === 'year') {
      const matches = cal.definition.months.filter((x) => fold(x.name) === dayless[3]);
      if (matches.length !== 1) refuse(`“${dayless[3]}” must name one calendar month`);
      spec = { every, month: matches[0]!.id, ...times };
    }
  } else if (month) spec = { every: 'month', day: +month[1]!, ...times };
  else if (year) {
    const m = cal.definition.months.find((x) => fold(x.name) === year[1]);
    if (m) spec = { every: 'year', month: m.id, day: +year[2]!, ...times };
  }
  if (!spec && week) {
    const i = weekdaysOf(cal).findIndex((w) => fold(w) === week[1]);
    if (i >= 0) spec = { every: 'week', weekday: i, ...times };
  }
  if (!spec)
    refuse(
      `“${words}” is not one: write “every year on <month> <day>”, “every month on the <day>”, “every week on <weekday>” or “every 13 years in <month>”; when the day is not known, “every year”, “every year in <month>”, “every month” or “every week”; with a time or range after a comma if known`,
    );
  checkRecurring(cal, spec!, world);
  return spec!;
}

/** FB-142: whether the schedule names its day (a month and day, a day of the month, a weekday). */
export const dayKnown = (r: RecurringSpec): boolean =>
  r.every === 'week'
    ? r.weekday !== undefined
    : r.day !== undefined && (r.every === 'month' || r.month !== undefined);

/** The offset of a time of day from the day's first position. */
function timeOffset(cal: WikiCalendar, t: TimeOfDay | undefined): number {
  if (!t) return 0;
  const e = cal.calendar.engine;
  return (t.hour * e.minutesInHour + t.minute) * cal.perMinute + (t.second ?? 0);
}

/**
 * W5b.1 (ADR 0140): where a recurring date falls in [lo, hi), from the calendar engine (each year's month and day, each
 * month that has the day, each day of the weekday), at its time of day where it has one. Null when there are more than
 * `max` (the timeline then says it in words, “every year on Azah 16th”, rather than draw ticks no one can tell apart),
 * and (FB-142) when its day is not known: “every year in Azah” is never placed on a day.
 */
export function occurrences(
  cal: WikiCalendar,
  r: RecurringSpec,
  lo: number,
  hi: number,
  max = 200,
): number[] | null {
  if (!(hi > lo)) return [];
  if (!placeable(cal, r)) return null;
  if (!dayKnown(r)) return null;
  const e = cal.calendar.engine;
  const first = e.resolve(cal.toEngine(lo));
  const last = e.resolve(cal.toEngine(hi - 1));
  const at = timeOffset(cal, r.at);
  const until = r.until ? timeOffset(cal, r.until) : at;
  const supported = (position: number) => {
    const minute = cal.toEngine(position);
    return minute >= e.minMinute && minute <= e.maxMinute;
  };
  const out: number[] = [];
  const push = (dayLo: number) => {
    const p = dayLo + at;
    if (p >= lo && p < hi && supported(p) && supported(dayLo + until)) out.push(p);
    return out.length <= max;
  };
  const months = cal.definition.months;
  if (r.interval !== undefined) {
    // A fact's bounds only clip the view. An anchor fixes the phase in both directions.
    if (r.anchorYear === undefined || r.month === undefined || r.day === undefined) return null;
    const step = r.interval;
    if (!Number.isSafeInteger(step) || step < 2) return null;
    const index = (year: number) => (cal.definition.hasZeroYear || year <= 0 ? year : year - 1);
    const remainder = (index(r.anchorYear) - index(first.kcy)) % step;
    const start = cal.shiftYear(first.kcy, remainder < 0 ? remainder + step : remainder);
    if (start > last.kcy) return [];
    if ((index(last.kcy) - index(start)) / step > max + 1) return null;
    const month = months.findIndex((m) => m.id === r.month);
    for (let year = start; year <= last.kcy; year = cal.shiftYear(year, step)) {
      // The day can fall on either side of a mid-year Age boundary.
      const minute = e.kcyDayStart(year, month, r.day);
      if (minute !== null && !push(cal.fromEngine(minute))) return null;
    }
    return out;
  }
  if (r.every === 'year' || r.every === 'month') {
    const years = last.kcy - first.kcy + 1;
    if ((r.every === 'year' ? years : years * months.length) > max * 2 + months.length * 2) return null;
    for (let kcy = first.kcy; kcy <= last.kcy; kcy = cal.shiftYear(kcy, 1)) {
      for (const m of r.every === 'year' ? months.filter((x) => x.id === r.month) : months) {
        let d: number;
        try {
          d = cal.dayRange(kcy, m.id, r.day!).lo;
        } catch {
          continue; // a month without that day (every month on the 40th), or a year the calendar lacks
        }
        if (!push(d)) return null;
      }
      if (kcy === last.kcy) break;
    }
    return out.sort((a, b) => a - b);
  }
  // Every week, on a weekday.
  const week = (cal.definition.weekdays ?? []).length;
  if (week === 0) return [];
  const perDay = cal.perDay;
  if ((hi - lo) / perDay / week > max + 1) return null;
  let day = cal.fromEngine(e.kcyDayStart(first.kcy, first.monthIndex, first.day) ?? cal.toEngine(lo));
  while (day < hi) {
    const m = e.resolve(cal.toEngine(day));
    if (e.weekdayIndex(m) === r.weekday) {
      if (!push(day)) return null;
      if (!cal.definition.weekResetsEachMonth) {
        for (day += week * perDay; day < hi; day += week * perDay) if (!push(day)) return null;
        break;
      }
    }
    day += perDay;
  }
  return out;
}
