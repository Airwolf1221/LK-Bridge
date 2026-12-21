/**
 * W2a (ADR 0105): dates into the wiki's date specs, keeping their precision. Nothing is made more precise than written,
 * and nothing undated is given a date.
 *
 * - LegendKeeper minutes with a detail (a timeline event: 1 year, 2 month, 3 day, 4 time) become a year, month, day or
 *   minute; an event with an end becomes a span (W4d.1, ADR 0128: it lasted from its start to its end, true throughout;
 *   until W4d.1 it became a bounded date, which says only that it happened at some moment between them).
 * - The consistency check's readings (minutes, precision, shape, "c.", "by …") become a point, a bounded range, an
 *   approximate date (± the pack's margin in years) or an unknown date by its bound.
 * - Text (the present, a sidebar date) is read by the calendar's own parser; legacy era dates (1E–4E) are converted
 *   through LEGACY_ERA_MAP and recorded as converted.
 *
 * W7a.3 (ADR 0145, decision 4): moved here from the importer (`src/wiki/import/dates.ts`), which has gone; the wiki's
 * date reading (facts, the reader, the checks, the map editor and the once-only passes) uses it.
 */
import { DateParser } from '../calendar/parse.js';
import { DEFAULT_LEGACY_ERA_MAP, parseEraMapSafe } from '../config/canon-defaults.js';
import { convertLegacy, findLegacyDates } from './legacy-dates.js';
import {
  durationPointRange,
  DateProblem,
  rangeOf,
  type DurationPoint,
  type DatePoint,
  type DateSpec,
  type WikiCalendar,
} from './dates.js';

export type Precision = 'year' | 'month' | 'day' | 'minute';

/** The point a minute falls in, at a precision (years are KCY years). */
export function pointAt(cal: WikiCalendar, minute: number, precision: Precision): DatePoint & DateSpec {
  const m = cal.calendar.engine.resolve(minute);
  const month = cal.definition.months[m.monthIndex]!.id;
  switch (precision) {
    case 'year':
      return { kind: 'year', year: m.kcy };
    case 'month':
      return { kind: 'month', year: m.kcy, month };
    case 'day':
      return { kind: 'exact', year: m.kcy, month, day: m.day };
    case 'minute':
      return { kind: 'exact', year: m.kcy, month, day: m.day, hour: m.hour, minute: m.minuteOfHour };
  }
}

const DETAIL: Readonly<Record<number, Precision>> = { 1: 'year', 2: 'month', 3: 'day', 4: 'minute' };

/**
 * W2b (ADR 0108, part 4 item 7): an Age-year is the part of its KCY year inside its Age. Where an Age begins or ends
 * partway through a KCY year (Arkona's Fourth Age begins on Azah 18th), a year-only date such as “4A 1” is that part
 * only: the days from the Age's first day, or up to its last, as a bounded date. Null where the Age covers the whole KCY
 * year (the year alone is exact). The Age is the one the minute falls in.
 */
export function ageYearBounds(cal: WikiCalendar, minute: number): { from: DatePoint; to: DatePoint } | null {
  const m = cal.calendar.engine.resolve(minute);
  // W4g.2 (ADR 0138): the year in the engine's minutes, as `minute` and the era's bounds are.
  const positions = cal.yearRange(m.kcy);
  const year = { lo: cal.toEngine(positions.lo), hi: cal.toEngine(positions.hi) };
  const lo = Math.max(year.lo, m.era.startsAt);
  const hi =
    m.era.endsBefore === null || m.era.endsBefore === undefined
      ? year.hi
      : Math.min(year.hi, m.era.endsBefore);
  if (lo === year.lo && hi === year.hi) return null;
  return { from: pointAt(cal, lo, 'day'), to: pointAt(cal, hi - 1, 'day') };
}

/** A year-only date at a minute: the KCY year, or (an Age beginning or ending inside it) the Age's part of it. */
export function yearDate(cal: WikiCalendar, minute: number): DateSpec {
  const b = ageYearBounds(cal, minute);
  return b ? { kind: 'bounded', from: b.from, to: b.to } : pointAt(cal, minute, 'year');
}

/** A minute at a precision, as a date: a year clipped to its Age (yearDate), anything finer as the point it is. */
function dateAt(cal: WikiCalendar, minute: number, p: Precision): DateSpec {
  return p === 'year' ? yearDate(cal, minute) : pointAt(cal, minute, p);
}

/**
 * A timeline event's date: its start (and end, where it has one) at its detail. W4d.1 (ADR 0128): an event with an end
 * lasted from its start to its end: a span, each end at the event's detail.
 */
export function eventDate(
  cal: WikiCalendar,
  start: number,
  end: number | null | undefined,
  detail: number | null | undefined,
): DateSpec {
  const p = DETAIL[detail ?? 3] ?? 'day';
  if (end === null || end === undefined || end <= start) return dateAt(cal, start, p);
  const from = pointAt(cal, start, p);
  const to = pointAt(cal, end, p);
  if (JSON.stringify(to) === JSON.stringify(from)) return dateAt(cal, start, p);
  return p === 'year' ? clippedRange(cal, start, end, 'span') : { kind: 'span', from, to };
}

/** A year range, each end clipped to its Age where the Age begins or ends inside that end's KCY year. */
function clippedRange(
  cal: WikiCalendar,
  start: number,
  end: number,
  kind: 'bounded' | 'span' = 'bounded',
): DateSpec {
  return {
    kind,
    from: ageYearBounds(cal, start)?.from ?? pointAt(cal, start, 'year'),
    to: ageYearBounds(cal, end)?.to ?? pointAt(cal, end, 'year'),
  };
}

/** A consistency reading (minutes, precision, shape and qualifiers) as a date spec, or why it cannot be one. */
export function readingDate(
  cal: WikiCalendar,
  r: {
    start: number | null;
    end: number | null;
    precision: string | null;
    shape: string | null;
    approximate: boolean;
    openStart: boolean;
    openEnd: boolean;
  },
  margin: number,
): { date: DateSpec } | { why: string } {
  if (r.start === null) return { why: 'no date was read' };
  const p: Precision = r.precision === 'day' ? 'day' : r.precision === 'month' ? 'month' : 'year';
  if (r.openEnd)
    return { why: 'only a lower bound is written (“after …”), which a wiki date cannot hold yet' };
  if (r.openStart) {
    const by = r.end ?? r.start;
    return {
      date: {
        kind: 'unknown',
        by: p === 'year' ? (ageYearBounds(cal, by)?.to ?? pointAt(cal, by, p)) : pointAt(cal, by, p),
      },
    };
  }
  if (r.shape === 'range' && r.end !== null && r.end > r.start) {
    const from = pointAt(cal, r.start, p);
    const to = pointAt(cal, r.end, p);
    if (JSON.stringify(from) !== JSON.stringify(to))
      return {
        date: p === 'year' ? clippedRange(cal, r.start, r.end) : { kind: 'bounded', from, to },
      };
  }
  const at = pointAt(cal, r.start, p);
  if (r.approximate)
    return {
      date: {
        kind: 'approximate',
        year: at.year,
        ...(at.kind !== 'year' ? { month: at.month } : {}),
        ...(at.kind === 'exact' ? { day: at.day } : {}),
        tolerance: { amount: margin, unit: 'years' },
      },
    };
  return { date: dateAt(cal, r.start, p) };
}

/** A date written as text (the present, `5A 931`; a legacy date through the era map), as a point. */
export function textPoint(
  cal: WikiCalendar,
  text: string,
  eraMap: string | null = null,
): { date: DatePoint; legacy?: string } | { why: string } {
  const parser = new DateParser(cal.calendar.engine);
  try {
    const d = parser.parse(text);
    return { date: pointAt(cal, d.start, DETAIL[d.detail] ?? 'day') };
  } catch (e) {
    const map = parseEraMapSafe(eraMap ?? DEFAULT_LEGACY_ERA_MAP) ?? [];
    const found = findLegacyDates(text, map)[0];
    if (found) {
      const c = convertLegacy(cal.calendar, map, found);
      if (c.ok && !c.ambiguous && c.converted) {
        const y = c.converted.kcy[0];
        return { date: { kind: 'year', year: y }, legacy: `${found.text} → ${c.converted.text}` };
      }
      return { why: c.ok ? c.why : c.why };
    }
    return { why: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * W2b: a date only where the whole text is one (the calendar's own parser, strictly): "4A 300" reads, "mortal, before
 * the Fall" does not, and nothing is read out of the middle of a sentence. Null: no date (the text is kept as it is).
 */
export function cleanTextDate(cal: WikiCalendar, text: string): DateSpec | null {
  const parser = new DateParser(cal.calendar.engine);
  try {
    const d = parser.parse(text);
    return dateAt(cal, d.start, DETAIL[d.detail] ?? 'day');
  } catch {
    return null;
  }
}

/**
 * W2b (part 4 item 7): a date written as text, as a date: like textPoint, but a year-only Age-year is clipped to its
 * Age (yearDate). A legacy date converted through the era map is a KCY year (its conversion's precision), not clipped.
 */
export function textDate(
  cal: WikiCalendar,
  text: string,
  eraMap: string | null = null,
): { date: DateSpec; legacy?: string } | { why: string } {
  const parser = new DateParser(cal.calendar.engine);
  try {
    const d = parser.parse(text);
    // W4d.1 (ADR 0128, BR-023): a range written “A – B” lasted from A to B: a span, never its first day alone.
    if (d.end !== null) return { date: eventDate(cal, d.start, d.end, d.detail) };
    return { date: dateAt(cal, d.start, DETAIL[d.detail] ?? 'day') };
  } catch {
    return textPoint(cal, text, eraMap);
  }
}

/**
 * W4g (ADR 0136, FB-050): a time of day after a day, as the wiki shows it (“Azah 16th, 4A 640, 14:30”), checked
 * against the calendar's day (Arkona's has 30 hours of 60 minutes): null when the text has no time.
 */
const TIME = /^(.+?),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u;
function timedDate(
  cal: WikiCalendar,
  text: string,
  world: string,
): { date: DatePoint } | { why: string } | null {
  const m = TIME.exec(text);
  if (!m) return null;
  const day = textDate(cal, m[1]!);
  if ('why' in day) return day;
  if (day.date.kind !== 'exact') return { why: `a time of day goes after a day (“${m[1]}” is not one day)` };
  const hours = cal.calendar.engine.hoursInDay;
  const minutes = cal.calendar.engine.minutesInHour;
  const hour = Number(m[2]);
  const minute = Number(m[3]);
  if (hour >= hours)
    return { why: `${world}’s day has ${hours} hours (0–${hours - 1}); ${hour} is not one of them` };
  if (minute >= minutes)
    return { why: `${world}’s hour has ${minutes} minutes (0–${minutes - 1}); ${minute} is not one of them` };
  // W4g.2 (ADR 0138): to the second, where the calendar has seconds (Arkona's minute has 60).
  if (m[4] === undefined) return { date: { ...day.date, hour, minute } };
  const second = Number(m[4]);
  if (cal.perMinute === 1) return { why: 'this calendar counts no seconds: give the time to the minute' };
  if (second >= cal.perMinute)
    return {
      why: `${world}’s minute has ${cal.perMinute} seconds (0–${cal.perMinute - 1}); ${second} is not one of them`,
    };
  return { date: { ...day.date, hour, minute, second } };
}

/**
 * A written date that is one day (with its time, if given), month or year (or an Age's part of a year), as `textDate`
 * reads it; else why not. W4g.2 (ADR 0138): exported for the owner's date inputs.
 */
export function singleDate(
  cal: WikiCalendar,
  text: string,
  world = 'The world',
): { date: DatePoint } | { why: string } {
  const timed = timedDate(cal, text.trim(), world);
  if (timed) return timed;
  const r = textDate(cal, text);
  if ('why' in r) return r;
  const d = r.date;
  if (d.kind === 'exact' || d.kind === 'month' || d.kind === 'year') return { date: d };
  // An Age's first year, clipped to the Age (one moment within its part of the year): the year itself as a point.
  if (d.kind === 'bounded' && d.from.year === d.to.year && /^\S+\s+\d+$/u.test(text.trim()))
    return { date: { kind: 'year', year: d.from.year } };
  return { why: `“${text}” is not one day, month or year (${d.kind === 'span' ? 'it is a span' : d.kind})` };
}

/** Read each endpoint independently so its calendar precision survives a round trip. */
export function ongoingDate(
  cal: WikiCalendar,
  start: string,
  through: string,
  world: string,
): { date: DateSpec } | { why: string } {
  const parser = cal.calendar.parser;
  const endpoint = (text: string): { date: DurationPoint } | { why: string } => {
    // A structured KCY endpoint without an Age must survive editing without acquiring one.
    const kcy = /^(?:(.+) )?KCY(=+| )(-?\d+)$/iu.exec(text.trim());
    if (kcy && !parser.matchesForm(text)) {
      const year = Number(kcy[3]);
      if (!Number.isSafeInteger(year)) return { why: 'Give a whole KCY year.' };
      if (!kcy[1]) return { date: { kind: 'year', year } };
      const month = parser.monthIndex(kcy[1]);
      if (month !== null) return { date: { kind: 'month', year, month: cal.definition.months[month]!.id } };
      if (kcy[2] !== ' ') return { why: `Unknown calendar month “${kcy[1]}”.` };
      // A prose calendar date can also end in “KCY <year>”, e.g. a day with a weekday.
    }
    const time = TIME.exec(text.trim());
    try {
      const parsed = parser.parse(time ? time[1]! : text);
      if (parsed.end !== null) return { why: 'Give one calendar point.' };
      if (time) return timedDate(cal, text.trim(), world)!;
      const p = pointAt(cal, parsed.start, DETAIL[parsed.detail]!);
      if (p.kind !== 'exact' && parsed.writtenAge) return { date: { ...p, age: parsed.writtenAge } };
      return { date: p };
    } catch (e) {
      return { why: e instanceof Error ? e.message : String(e) };
    }
  };
  const from = endpoint(start);
  if ('why' in from) return { why: `when it began: ${from.why}` };
  const confirmed = endpoint(through);
  if ('why' in confirmed) return { why: `when it was last confirmed: ${confirmed.why}` };
  const date = { kind: 'ongoing', from: from.date, confirmedThrough: confirmed.date } as const;
  try {
    rangeOf(cal, date, () => null);
    return { date };
  } catch (e) {
    if (e instanceof DateProblem) return { why: e.message };
    throw e;
  }
}

/** W4g (ADR 0136, FB-050): what `writtenDateSpec` may need beyond the calendar. */
export interface WrittenDateOptions {
  /** An event by its name (or uid), as its uid; null when there is none. For “at …”, “after …” and “before …”. */
  readonly event?: (name: string) => string | null;
  /** The world's name, for a refusal about its day (“Arkona’s day has 30 hours (0–29)”). */
  readonly world?: string;
}

/**
 * W4d.1 (ADR 0128): a date an agent writes, read faithfully or refused in words, never cut short.
 *
 * - “A – B” (any dash, or “to”), as the calendar's range forms read it: a span, lasting from A to B, both included;
 * - “between A and B”: bounded, at some moment between A and B (uncertainty);
 * - one day, month or year: itself; a legacy era date: converted through the era map.
 *
 * W4g (ADR 0136, FB-050): and every other form the wiki shows a date in, so what is read can be written back: a day with
 * its time (“Azah 16th, 4A 640, 14:30”), “c. 4A 611 (± 5 years)”, “unknown”, “unknown (by …)” and “by …”, and, given
 * a way to find events, “at <event>”, “after <event>”, “before <event>” and both.
 *
 * Anything else is refused with the reason (`why`). `textDate` reads the same forms but for these.
 */
export function writtenDateSpec(
  cal: WikiCalendar,
  text: string,
  eraMap: string | null = null,
  o: WrittenDateOptions = {},
): { date: DateSpec; legacy?: string } | { why: string } {
  const t = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const world = o.world ?? 'The world';
  const one = (x: string) => singleDate(cal, x, world);
  const ongoing = /^ongoing from (.+?), confirmed through (.+)$/iu.exec(t);
  if (ongoing) return ongoingDate(cal, ongoing[1]!, ongoing[2]!, world);
  if (/^unknown$/iu.test(t)) return { date: { kind: 'unknown' } };
  const last = /^unknown after (.+)$/iu.exec(t);
  if (last) {
    const p = one(last[1]!);
    if ('why' in p) return { why: `the last date known: ${p.why}` };
    return { date: { kind: 'unknown', after: p.date } };
  }
  const by = /^(?:unknown \(by (.+)\)|by (.+))$/iu.exec(t);
  if (by) {
    const p = one((by[1] ?? by[2])!);
    if ('why' in p) return { why: `the latest it can be: ${p.why}` };
    return { date: { kind: 'unknown', by: p.date } };
  }
  const approx = /^(?:c\.|circa|about) ?(.+?) \(± ?(\d+) (year|years|day|days)\)$/iu.exec(t);
  if (approx) {
    const p = one(approx[1]!);
    if ('why' in p) return { why: `the date it is about: ${p.why}` };
    if (p.date.kind === 'exact' && p.date.hour !== undefined)
      return { why: 'an approximate date is a year, a month or a day, without a time' };
    const d = p.date;
    return {
      date: {
        kind: 'approximate',
        year: d.year,
        ...(d.kind !== 'year' ? { month: d.month } : {}),
        ...(d.kind === 'exact' ? { day: d.day } : {}),
        tolerance: {
          amount: Number(approx[2]),
          unit: approx[3]!.toLowerCase().startsWith('year') ? 'years' : 'days',
        },
      },
    };
  }
  const between = /^between\s+(.+?)\s+and\s+(.+)$/iu.exec(t);
  if (between) {
    const a = one(between[1]!);
    if ('why' in a) return { why: `the earliest it can be: ${a.why}` };
    const b = one(between[2]!);
    if ('why' in b) return { why: `the latest it can be: ${b.why}` };
    return { date: { kind: 'bounded', from: a.date, to: b.date } };
  }
  // The engine's closed ranges have one precision. Read two complete, differently precise
  // month/day endpoints independently, leaving compressed calendar forms to the engine.
  const parts = t.split(/\s+(?:[–—-]|to)\s+/iu);
  if (parts.length === 2) {
    const parser = new DateParser(cal.calendar.engine);
    const readPoint = (text: string) => {
      try {
        const p = parser.parse(text);
        return p.form === 'day' || p.form === 'month' ? pointAt(cal, p.start, p.form) : null;
      } catch {
        return null;
      }
    };
    const from = readPoint(parts[0]!);
    const to = readPoint(parts[1]!);
    if (from && to && from.kind !== to.kind) {
      const d = { kind: 'span', from, to } as const;
      try {
        // A historical span's month point cannot carry an Age qualifier.
        durationPointRange(cal, from);
        durationPointRange(cal, to);
        rangeOf(cal, d, () => null);
        return { date: d };
      } catch (e) {
        if (e instanceof DateProblem) return { why: e.message };
        throw e;
      }
    }
  }
  // A span whose ends carry times (the calendar's range forms have none).
  if (/\d:\d\d/u.test(t)) {
    if (parts.length === 2) {
      const a = one(parts[0]!);
      if ('why' in a) return { why: `when it began: ${a.why}` };
      const b = one(parts[1]!);
      if ('why' in b) return { why: `when it ended: ${b.why}` };
      return { date: { kind: 'span', from: a.date, to: b.date } };
    }
    const timed = timedDate(cal, t, world);
    if (timed) return timed;
  }
  if (o.event) {
    const find = o.event;
    const events = (list: string): string[] | null => {
      const whole = find(list);
      if (whole) return [whole];
      const each = list.split(/\s+and\s+/u).map((x) => find(x));
      return each.every((x): x is string => x !== null) ? each : null;
    };
    const at = /^at (.+)$/iu.exec(t);
    if (at) {
      const e = find(at[1]!);
      if (e) return { date: { kind: 'event', event: e } };
    }
    const rel = /^(?:after (.+?))?(?:(?:,? | [–—-] )?before (.+))?$/iu.exec(t);
    if (rel && (rel[1] || rel[2])) {
      const after = rel[1] ? events(rel[1]) : [];
      const before = rel[2] ? events(rel[2]) : [];
      if (after && before)
        return {
          date: {
            kind: 'relative',
            ...(after.length ? { after } : {}),
            ...(before.length ? { before } : {}),
          },
        };
      // A single calendar bound, as distinct from an event anchor.
      if (!rel[1] || !rel[2]) {
        const point = one((rel[1] ?? rel[2])!);
        if ('date' in point)
          return {
            date: {
              kind: 'unknown',
              ...(rel[1] ? { after: point.date, exclusive: true } : { by: point.date }),
            },
          };
      }
      return { why: `no event is called “${(after ? rel[2] : rel[1])!}”` };
    }
  }
  return textDate(cal, t, eraMap);
}
