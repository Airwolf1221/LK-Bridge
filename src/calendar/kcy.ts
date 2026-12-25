/**
 * KCY cells (v2 D1, ADR 0038). KCY is the continuous year count (no era resets): the calendar engine works it out from
 * the definition (`CalendarEngine.kcyOf`). How a table WRITES it (a thousands separator, the minus sign, how a range is
 * joined, whether a range inside one year is written as one value or as a range) is learned from the real tables and
 * confirmed by the owner; nothing here invents a format: the style is an input.
 */
import { groupDigits } from './template.js';

export interface KcyStyle {
  /** Between groups of three digits (`1,250,308`); `''` for none. */
  readonly grouping: string;
  /** The sign of a negative KCY (the Archon Age): `-` or `−`. */
  readonly minus: string;
  /** Between the two values of a range, exactly as written (spaces included). */
  readonly rangeSeparator: string;
  /** A dated range whose two ends fall in the same year: one value, or a range with the same value at both ends. */
  readonly sameYearRange: 'single' | 'range';
}

/**
 * The style used until the owner confirms the one learned from the tables: thousands commas and a hyphen-minus (the
 * owner's own example, `-1,988,119`), ` - ` between the ends (as the date forms), and, for a range whose two ends fall
 * in the same KCY, the single value (v3 F2.1, the owner, 16 November 2026: `Kumikas 17th - 24th, 4A 611` is
 * `1,250,918`; it was a range, after the Jehet 4A 424 row).
 */
export const DEFAULT_KCY_STYLE: KcyStyle = {
  grouping: ',',
  minus: '-',
  rangeSeparator: ' - ',
  sameYearRange: 'single',
};

export interface KcyValue {
  readonly start: number;
  /** Null for a single date (no end). */
  readonly end: number | null;
}

const one = (n: number, s: KcyStyle) => {
  const body = groupDigits(Math.abs(n), s.grouping);
  return n < 0 ? `${s.minus}${body}` : body;
};

/** A KCY value as the tables write it. */
export function formatKcy(v: KcyValue, s: KcyStyle): string {
  if (v.end === null) return one(v.start, s);
  if (v.end === v.start && s.sameYearRange === 'single') return one(v.start, s);
  return `${one(v.start, s)}${s.rangeSeparator}${one(v.end, s)}`;
}
