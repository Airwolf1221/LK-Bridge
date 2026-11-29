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
}

export interface DateShape {
  /** The date's text exactly as written (the qualifier words before it included). */
  readonly text: string;
  readonly form: DateForm | 'bare-year-range';
  readonly precision: ShapePrecision;
  readonly start: ShapeEnd;
  readonly end: ShapeEnd | null;
  /** The qualifier words before the date (`c.`, `approximately`), lower case; empty for none. */
  readonly qualifiers: readonly string[];
  /**
   * v3 F14.1: the date as the calendar writes it when the text left out a comma of its form (`Camue 20th 4A 90` reads
   * as `Camue 20th, 4A 90`): what the engine reads. Absent when the text is in the form.
   */
  readonly canonical?: string;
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

/**
 * The structure of the date a text BEGINS with (an optional qualifier word, then one of the calendar's forms, or a year
 * range whose second end is a bare year of the same era: `4A 640–645`), or null when no date of the calendar's grammar
 * starts the text, or a word of it is not the calendar's (an unknown month or era, an era abbreviation several eras
 * share, a year that is not a number). Never validated against the eras' bounds.
 */
export function readDateShape(parser: DateParser, input: string): DateShape | null {
  const q = QUALIFIER.exec(input);
  const lead = q ? q[0].length : 0;
  const body = input.slice(lead);
  // v3 F14.1: a comma of the form left out (`Camue 20th 4A 90`) is read as written, never guessed further.
  const m = parser.matchPrefix(body) ?? parser.matchPrefix(body, { lax: true });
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
  if (isRange) {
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
  } else if (m.form === 'year') {
    // `4A 640–645`: the second end a bare year of the same era.
    const rest = input.slice(text.length);
    const bare = /^(\s*[-–—]\s*)(\d{1,3}(?:,\d{3})+|\d+)(?![\p{L}\p{N}]|[,.]\d)/u.exec(rest);
    const y = bare ? yearOf(bare[2]) : null;
    if (bare && y !== null) {
      const s = text.length + bare[1]!.length;
      end2 = { ...end1, year: y };
      tok2 = { year: [s, s + bare[2]!.length] };
      text = input.slice(0, s + bare[2]!.length);
      form = 'bare-year-range';
    }
  }
  let canonical: string | undefined;
  if (m.omitted.length > 0) {
    canonical = text;
    for (const at of [...m.omitted].reverse())
      canonical = `${canonical.slice(0, at + lead)},${canonical.slice(at + lead)}`;
  }
  return {
    text,
    form,
    ...(canonical !== undefined ? { canonical } : {}),
    precision: PRECISION[detail],
    start: end1,
    end: end2,
    qualifiers: q ? [q[1]!.toLowerCase()] : [],
    tokens: { start: tok1, end: tok2 },
  };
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
      edits.push({ a: t.year[0], b: t.year[1], text: groupDigits(want.year, old.includes(',') ? ',' : '') });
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
