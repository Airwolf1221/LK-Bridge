/**
 * v3 F14 (ADR 0084, Part A): the lenient STRUCTURAL date reader. After a calendar migration the old dates cannot be read
 * by the current engine (`Kumikas 1st, AA 1,988,119` is outside the compressed Archon Age), and the old calendar
 * definition is not kept (`chronology_calendars` holds one row per calendar, overwritten). So old dates are read by the
 * calendar's own GRAMMAR (its month names, era abbreviations, ordinals, thousands separators, the range forms, and the
 * qualifier words of ADR 0048 before a date) without any era-bound validation: a date's structure, `{ era, year, month?,
 * day? }` for each end, its precision and its qualifier words. It never guesses: a text it cannot tokenise is
 * unreadable (null).
 *
 * Structural keys compare by era, year, month and day at the precision written. The current engine remains the
 * authority for every new date and KCY: nothing here computes minutes or a KCY.
 */
import type { DateForm, DateParser } from './parse.js';
import type { Era } from './definition.js';
import { groupDigits, ordinal } from './template.js';

export type ShapePrecision = 'day' | 'month' | 'year';

/** One end of a date as written. `month` is the month's index (0 is the calendar's first month). */
export interface ShapeEnd {
  /** The era's abbreviation as the calendar writes it. */
  readonly era: string;
  /** The era's position in the calendar (0 is the earliest). */
  readonly eraIndex: number;
  /** A negative (countdown) era: a larger year is earlier. */
  readonly negative: boolean;
  readonly year: number;
  readonly month: number | null;
  readonly day: number | null;
}

/** Where a token of an end stands in the date's text ([start, end), relative to `text`), for a rewrite. */
interface Tokens {
  readonly era?: readonly [number, number];
  readonly year?: readonly [number, number];
  readonly month?: readonly [number, number];
  readonly day?: readonly [number, number];
  /** v3 F14.2: the year is written abbreviated (`74,488–493`): the number of its digits as written. */
  readonly abbreviated?: number;
}

export interface DateShape {
  /** The date's text exactly as written (the qualifier words before it included). */
  readonly text: string;
  /**
   * The calendar's form, or (v3 F14.2) `bare-year-range` (`4A 640–645`, `2A 74,488–493`: the second end a bare year of
   * the same era, abbreviated or not) or `decade` (`4A 130s`: the years 4A 130 to 4A 139, a year range).
   */
  readonly form: DateForm | 'bare-year-range' | 'decade';
  readonly precision: ShapePrecision;
  readonly start: ShapeEnd;
  readonly end: ShapeEnd | null;
  /** The qualifier words before the date (`c.`, `approximately`), lower case; empty for none. */
  readonly qualifiers: readonly string[];
  /**
   * v3 F14.1: the date as the calendar writes it when the text left out a comma of its form (`Camue 20th 4A 90` reads
   * as `Camue 20th, 4A 90`): what the engine reads. Absent when the text is in the form. v3 F14.2: also a range joined
   * by a word (`Azah 23rd to Malakh 28th, 4A 182` → `Azah 23rd - Malakh 28th, 4A 182`), an abbreviated end
   * (`2A 74,488–493` → `2A 74,488–74,493`) and a decade (`4A 130s` → `4A 130–139`).
   */
  readonly canonical?: string;
  /** v3 F14.2: the second end's year was written abbreviated and read with the start's leading digits. */
  readonly abbreviated?: boolean;
  /** @internal where each end's tokens stand in `text`, for {@link rewriteShape}. */
  readonly tokens: { readonly start: Tokens; readonly end: Tokens | null };
}

const QUALIFIER = /^(?:(c\.|ca\.|circa|approx\.|approximately|about|around)\s*)/iu;
const PRECISION: Readonly<Record<1 | 2 | 3, ShapePrecision>> = { 1: 'year', 2: 'month', 3: 'day' };
const DETAIL: Readonly<Record<string, 1 | 2 | 3>> = {
  day: 3,
  year: 1,
  'unknown-year': 1,
  month: 2,
  'date-range': 3,
  'day-range': 3,
  'cross-month-range': 3,
  'month-range': 2,
  'month-range-full': 2,
  'year-range': 1,
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

function eraOf(parser: DateParser, abbr: string | undefined, name: string | undefined): Era | null {
  const cal = parser.cal;
  if (abbr !== undefined) {
    const hits = cal.eraByAbbr(abbr);
    return hits.length === 1 ? hits[0]! : null;
  }
  if (name !== undefined) return cal.eras.find((e) => norm(e.name) === norm(name)) ?? null;
  return cal.eras.length === 1 ? cal.eras[0]! : null;
}

function monthOf(
  parser: DateParser,
  name: string | undefined,
  num: string | undefined,
): number | null | 'bad' {
  const months = parser.cal.definition.months;
  if (name !== undefined) {
    const n = norm(name);
    let i = months.findIndex((m) => norm(m.name) === n);
    if (i < 0) i = months.findIndex((m) => norm(m.name.slice(0, 3)) === n);
    return i < 0 ? 'bad' : i;
  }
  if (num !== undefined) {
    const i = Number(num) - 1;
    return i >= 0 && i < months.length ? i : 'bad';
  }
  return null;
}

const yearOf = (t: string | undefined): number | null => {
  if (t === undefined) return null;
  if (!/^\d+$/.test(t) && !/^\d{1,3}(,\d{3})+$/.test(t)) return null;
  const n = Number(t.replace(/,/g, ''));
  return Number.isSafeInteger(n) ? n : null;
};

/** v3 F14.2: why a date-shaped text the structural reader matched cannot be read (said by hand, never guessed). */
export const RANGE_REVERSED = 'range ends before it starts';
export const DECADE_OR_CENTURY = 'a year ending in 00 with an “s” may be a decade or a century';

/** A year's digits (its thousands separators aside). */
const digitsOf = (t: string) => t.replace(/,/g, '');

/**
 * v3 F14.2: an abbreviated range end (`74,488–493`, `1,239–45`): an end written with fewer digits than its start, which
 * as written would come before it, shares the start's leading digits. Thousands separators may stand on either side
 * or be missing. Null when the end is not abbreviated (it is read as written).
 */
function expandYear(start: ShapeEnd, startText: string, endText: string): number | null {
  const a = digitsOf(startText);
  const b = digitsOf(endText);
  if (b.length >= a.length) return null;
  const asWritten: ShapeEnd = { ...start, year: Number(b) };
  if (compareShapeEnds(asWritten, start) >= 0) return null;
  const n = Number(`${a.slice(0, a.length - b.length)}${b}`);
  return Number.isSafeInteger(n) ? n : null;
}

/** The structure, or why a matched text cannot be read, or null (no date of the calendar's grammar starts the text). */
type ShapeRead = DateShape | { readonly problem: string; readonly text: string } | null;

function readShape(parser: DateParser, input: string): ShapeRead {
  const q = QUALIFIER.exec(input);
  const lead = q ? q[0].length : 0;
  const body = input.slice(lead);
  // v3 F14.1: a comma of the form left out (`Camue 20th 4A 90`) is read as written, never guessed further.
  let m = parser.matchPrefix(body) ?? parser.matchPrefix(body, { lax: true });
  // v3 F14.2: a decade (`4A 130s`): a year form, then an `s` ending the word.
  let decade = false;
  if (!m) {
    const d = /^.*?\d[\d,]*s(?![\p{L}\p{N}])/u.exec(body);
    const y = d ? parser.matchPrefix(body.slice(0, d[0].length - 1)) : null;
    if (d && y && y.form === 'year' && y.match.length === d[0].length - 1) {
      const digits = digitsOf(y.groups.year1 ?? '');
      if (digits.endsWith('00'))
        return { problem: DECADE_OR_CENTURY, text: input.slice(0, lead + d[0].length) };
      if (digits.endsWith('0')) {
        m = y;
        decade = true;
      }
    }
  }
  if (!m) return null;
  const g = m.groups;
  const at = (k: string): readonly [number, number] | undefined => {
    const v = m.indices[k];
    return v ? [v[0] + lead, v[1] + lead] : undefined;
  };
  const era1 = eraOf(parser, g.era1, g.eraName1);
  if (!era1) return null;
  const has2 = g.era2 !== undefined || g.eraName2 !== undefined;
  const era2 = has2 ? eraOf(parser, g.era2, g.eraName2) : era1;
  if (!era2) return null;
  const year1 = yearOf(g.year1);
  const year2 = g.year2 !== undefined ? yearOf(g.year2) : year1;
  if (year1 === null || year2 === null) return null;
  const mon1 = monthOf(parser, g.month1 ?? g.monthAbbr1, g.monthNum1);
  const mon2raw = monthOf(parser, g.month2 ?? g.monthAbbr2, g.monthNum2);
  if (mon1 === 'bad' || mon2raw === 'bad') return null;
  const mon2 = mon2raw ?? mon1;
  const day1 = g.day1 !== undefined ? Number(g.day1) : null;
  const day2 = g.day2 !== undefined ? Number(g.day2) : null;
  if ((day1 !== null && day1 < 1) || (day2 !== null && day2 < 1)) return null;
  const detail = DETAIL[m.form]!;
  const isRange = /range/.test(m.form);
  const end1: ShapeEnd = {
    era: era1.abbr,
    eraIndex: era1.index,
    negative: era1.negative,
    year: year1,
    month: detail >= 2 ? mon1 : null,
    day: detail >= 3 ? day1 : null,
  };
  const tok1: Tokens = {
    ...(at('era1') ? { era: at('era1')! } : {}),
    ...(at('year1') ? { year: at('year1')! } : {}),
    ...((at('month1') ?? at('monthAbbr1') ?? at('monthNum1'))
      ? { month: (at('month1') ?? at('monthAbbr1') ?? at('monthNum1'))! }
      : {}),
    ...(at('day1') ? { day: at('day1')! } : {}),
  };
  let text = input.slice(0, lead + m.match.length);
  let form: DateShape['form'] = m.form;
  let end2: ShapeEnd | null = null;
  let tok2: Tokens | null = null;
  // The canonical text's edits ([start, end) in `text`, and what stands there instead), for the engine.
  const edits: { a: number; b: number; text: string }[] = [];
  let abbreviated = false;
  if (decade) {
    end2 = { ...end1, year: year1 + 9 };
    tok2 = {};
    const grouping = (g.year1 ?? '').includes(',') ? ',' : '';
    edits.push({ a: text.length, b: text.length + 1, text: `–${groupDigits(year1 + 9, grouping)}` });
    text = input.slice(0, text.length + 1);
    form = 'decade';
  } else if (isRange) {
    end2 = {
      era: era2.abbr,
      eraIndex: era2.index,
      negative: era2.negative,
      year: year2,
      month: detail >= 2 ? mon2 : null,
      day: detail >= 3 ? (day2 ?? day1) : null,
    };
    tok2 = {
      ...(at('era2') ? { era: at('era2')! } : {}),
      ...(at('year2') ? { year: at('year2')! } : {}),
      ...((at('month2') ?? at('monthAbbr2') ?? at('monthNum2'))
        ? { month: (at('month2') ?? at('monthAbbr2') ?? at('monthNum2'))! }
        : {}),
      ...(at('day2') ? { day: at('day2')! } : {}),
    };
    // v3 F14.2: a range joined by a word reads as the dash form (the engine reads ` - `).
    if (m.rangeWord) edits.push({ a: m.rangeWord[0] + lead, b: m.rangeWord[1] + lead, text: ' - ' });
  } else if (m.form === 'year') {
    // `4A 640–645`: the second end a bare year of the same era (v3 F14.2: or joined by a word, or abbreviated).
    const rest = input.slice(text.length);
    const bare =
      /^(\s*[-–—]\s*|\s+(?:to|until|through)\s+)(\d{1,3}(?:,\d{3})+|\d+)(?![\p{L}\p{N}]|[,.]\d)/iu.exec(rest);
    const y = bare ? yearOf(bare[2]) : null;
    if (bare && y !== null) {
      const s = text.length + bare[1]!.length;
      const full = expandYear(end1, g.year1 ?? '', bare[2]!);
      end2 = { ...end1, year: full ?? y };
      tok2 = {
        year: [s, s + bare[2]!.length],
        ...(full !== null ? { abbreviated: digitsOf(bare[2]!).length } : {}),
      };
      const whole = input.slice(0, s + bare[2]!.length);
      if (compareShapeEnds(end2, end1) < 0) return { problem: RANGE_REVERSED, text: whole };
      if (/^\s+\p{L}/u.test(bare[1]!)) edits.push({ a: text.length, b: s, text: '–' });
      if (full !== null) {
        abbreviated = true;
        const grouped = (g.year1 ?? '').includes(',') || bare[2]!.includes(',');
        edits.push({ a: s, b: s + bare[2]!.length, text: groupDigits(full, grouped ? ',' : '') });
      }
      text = whole;
      form = 'bare-year-range';
    }
  }
  for (const o of m.omitted) edits.push({ a: o + lead, b: o + lead, text: ',' });
  let canonical: string | undefined;
  if (edits.length > 0) {
    canonical = text;
    for (const e of edits.sort((x, y) => y.a - x.a))
      canonical = `${canonical.slice(0, e.a)}${e.text}${canonical.slice(e.b)}`;
  }
  return {
    text,
    form,
    ...(canonical !== undefined ? { canonical } : {}),
    ...(abbreviated ? { abbreviated: true } : {}),
    precision: PRECISION[detail],
    start: end1,
    end: end2,
    qualifiers: q ? [q[1]!.toLowerCase()] : [],
    tokens: { start: tok1, end: tok2 },
  };
}

/**
 * The structure of the date a text BEGINS with (an optional qualifier word, then one of the calendar's forms, or a year
 * range whose second end is a bare year of the same era: `4A 640–645`), or null when no date of the calendar's grammar
 * starts the text, or a word of it is not the calendar's (an unknown month or era, an era abbreviation several eras
 * share, a year that is not a number). Never validated against the eras' bounds. v3 F14.2: a range joined by `to`,
 * `until` or `through` reads as the dash form; an abbreviated end (`2A 74,488–493`) shares the start's leading digits;
 * a decade (`4A 130s`) is the year range 4A 130 to 4A 139; a range that still ends before it starts is unreadable
 * ({@link readDateShapeWhy} says so).
 */
export function readDateShape(parser: DateParser, input: string): DateShape | null {
  const r = readShape(parser, input);
  return r && !('problem' in r) ? r : null;
}

/** v3 F14.2: as {@link readDateShape}, and when a matched text cannot be read, why (with the text it covers). */
export function readDateShapeWhy(
  parser: DateParser,
  input: string,
): { readonly shape: DateShape } | { readonly problem: string; readonly text: string } | null {
  const r = readShape(parser, input);
  if (!r) return null;
  return 'problem' in r ? r : { shape: r };
}

/** An end's structural key at a precision (never finer than it is written). */
export function shapeKey(e: ShapeEnd, precision: ShapePrecision): string {
  const era = norm(e.era);
  if (precision === 'year' || e.month === null) return `${era}|${e.year}`;
  if (precision === 'month' || e.day === null) return `${era}|${e.year}|m${e.month}`;
  return `${era}|${e.year}|m${e.month}|d${e.day}`;
}

/** The precisions an end is written at, finest last (a day is also its month and its year). */
export function precisionsOf(e: ShapeEnd): ShapePrecision[] {
  return e.month === null ? ['year'] : e.day === null ? ['year', 'month'] : ['year', 'month', 'day'];
}

/** Where an end sorts in the calendar (a countdown era's larger year is earlier); unwritten parts sort first. */
export function shapeOrder(e: ShapeEnd): readonly number[] {
  return [e.eraIndex, e.negative ? -e.year : e.year, e.month ?? -1, e.day ?? -1];
}

export function compareShapeEnds(a: ShapeEnd, b: ShapeEnd): number {
  const x = shapeOrder(a);
  const y = shapeOrder(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** Two ends equal at a precision. */
export const sameAt = (a: ShapeEnd, b: ShapeEnd, p: ShapePrecision): boolean =>
  shapeKey(a, p) === shapeKey(b, p);

/**
 * The date's text with its ends moved to `to` (each end's year, and its month, day or era where they changed), token by
 * token in the original's own form: its year grouping (`1988119` or `1,988,119`), its ordinal suffixes or none, its
 * month names (full or abbreviated), its word order, separators and qualifier words. Null when a token the new end needs
 * has nowhere to go (a compressed range whose ends now fall in different years, a part the original does not write).
 */
/**
 * v3 F14.2: a new year written as the old one was: its grouping, and an abbreviated end (`74,488–493`) abbreviated the
 * same way when the new start shares the new end's leading digits and the short end still reads back to it; written
 * whole otherwise.
 */
function abbreviate(
  year: number,
  grouping: string,
  digits: number | undefined,
  start: { readonly year: number; readonly negative: boolean },
): string {
  if (digits === undefined || start.negative) return groupDigits(year, grouping);
  const a = String(start.year);
  const b = String(year);
  const tail = b.slice(b.length - digits);
  const reads =
    a.length === b.length &&
    digits < b.length &&
    !tail.startsWith('0') &&
    a.slice(0, a.length - digits) === b.slice(0, b.length - digits) &&
    Number(tail) < start.year;
  return reads ? tail : groupDigits(year, grouping);
}

export function rewriteShape(
  parser: DateParser,
  shape: DateShape,
  to: { readonly start: ShapeEnd; readonly end: ShapeEnd | null },
): string | null {
  const edits: { a: number; b: number; text: string }[] = [];
  const months = parser.cal.definition.months;
  const plan = (from: ShapeEnd, want: ShapeEnd, t: Tokens): boolean => {
    if (from.era !== want.era) {
      if (!t.era) return false;
      edits.push({ a: t.era[0], b: t.era[1], text: want.era });
    }
    if (from.year !== want.year) {
      if (!t.year) return false;
      const old = shape.text.slice(t.year[0], t.year[1]);
      // An abbreviated end follows its start's grouping when it is written whole.
      const startYear = shape.tokens.start.year;
      const grouped =
        old.includes(',') ||
        (t.abbreviated !== undefined &&
          startYear !== undefined &&
          shape.text.slice(startYear[0], startYear[1]).includes(','));
      edits.push({
        a: t.year[0],
        b: t.year[1],
        text: abbreviate(want.year, grouped ? ',' : '', t.abbreviated, to.start),
      });
    }
    if (from.month !== null && want.month !== null && from.month !== want.month) {
      if (!t.month) return false;
      const old = shape.text.slice(t.month[0], t.month[1]);
      const name = months[want.month]?.name;
      if (!name) return false;
      const text = /^\d+$/.test(old)
        ? String(want.month + 1)
        : old.length <= 3 && months[from.month]!.name.length > 3
          ? name.slice(0, 3)
          : name;
      edits.push({ a: t.month[0], b: t.month[1], text });
    }
    if (from.day !== null && want.day !== null && from.day !== want.day) {
      if (!t.day) return false;
      // The ordinal suffix stands after the day's digits: it follows the new day (1st → 2nd), and none stays none.
      const suffix = /^(?:st|nd|rd|th)/i.exec(shape.text.slice(t.day[1]));
      edits.push({
        a: t.day[0],
        b: t.day[1] + (suffix ? suffix[0].length : 0),
        text: suffix ? ordinal(want.day) : String(want.day),
      });
    }
    return true;
  };
  // v3 F14.2: a decade moves as a decade (its start year a multiple of ten, its end nine years on), else not at all.
  if (shape.form === 'decade') {
    if (!to.end || to.start.year % 10 !== 0 || to.end.year !== to.start.year + 9) return null;
    if (to.start.year % 100 === 0) return null;
    if (!plan(shape.start, to.start, shape.tokens.start)) return null;
    let out = shape.text;
    for (const e of edits.sort((x, y) => y.a - x.a)) out = `${out.slice(0, e.a)}${e.text}${out.slice(e.b)}`;
    return out;
  }
  if (!plan(shape.start, to.start, shape.tokens.start)) return null;
  if (shape.end && to.end) {
    // A compressed form writes some parts once, for both ends: they must still agree.
    const t2 = shape.tokens.end ?? {};
    const shared = (k: keyof Tokens) => !t2[k];
    if (shared('year') && to.end.year !== to.start.year) return null;
    if (shared('era') && to.end.era !== to.start.era) return null;
    if (shared('month') && to.end.month !== null && to.end.month !== to.start.month) return null;
    const own: Tokens = t2;
    const from2: ShapeEnd = {
      ...shape.end,
      ...(shared('year') ? { year: to.end.year } : {}),
      ...(shared('era') ? { era: to.end.era } : {}),
      ...(shared('month') ? { month: to.end.month } : {}),
    };
    if (!plan(from2, to.end, own)) return null;
  } else if (shape.end || to.end) return null;
  let out = shape.text;
  for (const e of edits.sort((x, y) => y.a - x.a)) out = `${out.slice(0, e.a)}${e.text}${out.slice(e.b)}`;
  return out;
}
