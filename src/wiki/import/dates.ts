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

/** A timeline event's date: its start (and end, where it has one) at its detail. */
export function eventDate(
  cal: WikiCalendar,
  start: number,
  end: number | null | undefined,
  detail: number | null | undefined,
): DateSpec {
  const p = DETAIL[detail ?? 3] ?? 'day';
  const from = pointAt(cal, start, p);
  if (end === null || end === undefined || end <= start) return from;
  const to = pointAt(cal, end, p);
  if (JSON.stringify(to) === JSON.stringify(from)) return from;
  return { kind: 'bounded', from, to };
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
  if (r.openStart) return { date: { kind: 'unknown', by: pointAt(cal, r.end ?? r.start, p) } };
  if (r.shape === 'range' && r.end !== null && r.end > r.start) {
    const from = pointAt(cal, r.start, p);
    const to = pointAt(cal, r.end, p);
    if (JSON.stringify(from) !== JSON.stringify(to))
      return { date: { kind: 'bounded', from, to } as DateSpec };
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
  return { date: at };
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
    return pointAt(cal, d.start, DETAIL[d.detail] ?? 'day');
  } catch {
    return null;
  }
}
