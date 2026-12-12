/**
 * W2a (ADR 0105): dates into the wiki's date specs, keeping their precision. Nothing is made more precise than written,
 * and nothing undated is given a date.
 *
 * - LegendKeeper minutes with a detail (a timeline event: 1 year, 2 month, 3 day, 4 time) become a year, month, day or
 *   minute; an event with an end becomes a bounded date.
 * - The consistency check's readings (minutes, precision, shape, "c.", "by …") become a point, a bounded range, an
 *   approximate date (± the pack's margin in years) or an unknown date by its bound.
 * - Text (the present, a sidebar date) is read by the calendar's own parser; legacy era dates (1E–4E) are converted
 *   through LEGACY_ERA_MAP and recorded as converted.
 */
import { DateParser } from '../../calendar/parse.js';
import { DEFAULT_LEGACY_ERA_MAP, parseEraMapSafe } from '../../config/canon-defaults.js';
import { convertLegacy, findLegacyDates } from '../../inconsistencies/legacy.js';
import type { DatePoint, DateSpec, WikiCalendar } from '../dates.js';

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
  const year = cal.yearRange(m.kcy);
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

/** A timeline event's date: its start (and end, where it has one) at its detail. */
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
  return p === 'year' ? clippedRange(cal, start, end) : { kind: 'bounded', from, to };
}

/** A year range, each end clipped to its Age where the Age begins or ends inside that end's KCY year. */
function clippedRange(cal: WikiCalendar, start: number, end: number): DateSpec {
  return {
    kind: 'bounded',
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
        date: p === 'year' ? clippedRange(cal, r.start, r.end) : ({ kind: 'bounded', from, to }),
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
    return { date: dateAt(cal, d.start, DETAIL[d.detail] ?? 'day') };
  } catch {
    return textPoint(cal, text, eraMap);
  }
}
