/**
 * R1.2 (ADR 0151): the vertical timeline's margin. Gaps between items from the calendar engine, at the coarser
 * precision of the two; none when either date is too uncertain; a span's length. UI-2 changed the words between two days
 * (test/wiki/ui2-timeline-gaps.test.ts has its rules).
 */
import { describe, expect, it } from 'vitest';
import { gapWords, lastedWords, marginDate, placeOf, type GapShape } from '../../src/wiki/timeline-gaps.js';
import { checkedWiki, WIKI } from './helpers.js';

const w = checkedWiki();
const cal = w.calendar(WIKI);
const M = cal.definition.months.map((m) => m.id);
const dayAt = (y: number, m: number, d: number): GapShape => ({
  kind: 'point',
  ...cal.dayRange(y, M[m]!, d),
});
const monthOf = (y: number, m: number): GapShape => ({
  kind: 'within',
  unit: 'month',
  ...cal.monthRange(y, M[m]!),
});
const yearOf = (y: number): GapShape => ({ kind: 'within', unit: 'year', ...cal.yearRange(y) });
const gap = (a: GapShape, b: GapShape) => gapWords(cal, placeOf(cal, a), placeOf(cal, b));

describe('the timeline list’s margin', () => {
  it('says the gap between days in years, months, weeks and days, with the days elapsed (UI-2; was days below two years, else whole years)', () => {
    expect(gap(dayAt(5900, 0, 3), dayAt(5900, 0, 3))).toBe('the same day');
    expect(gap(dayAt(5900, 0, 3), dayAt(5900, 0, 4))).toBe('1 day later');
    const a = dayAt(5900, 0, 3);
    const b = {
      kind: 'point' as const,
      lo: placeOf(cal, a)!.pos + 571 * cal.perDay,
      hi: placeOf(cal, a)!.pos + 572 * cal.perDay,
    };
    expect(gap(a, b)).toBe('16 months, 2 weeks and 5 days later (571 days)');
    expect(gap(dayAt(5900, 3, 10), dayAt(5903, 3, 9))).toBe(
      '2 years, 20 months and 41 days later (2,147 days)',
    );
    expect(gap(dayAt(5900, 3, 10), dayAt(5903, 3, 10))).toBe('3 years later (2,148 days)');
  });

  it('works at the coarser precision of the two', () => {
    expect(gap(dayAt(5900, 1, 3), monthOf(5900, 4))).toBe('3 months later');
    expect(gap(monthOf(5900, 1), monthOf(5900, 1))).toBe('the same month');
    expect(gap(monthOf(5900, 1), monthOf(5903, 1))).toBe('3 years later');
    expect(gap(dayAt(5900, 1, 3), yearOf(5902))).toBe('2 years later');
    expect(gap(yearOf(5902), dayAt(5902, 6, 1))).toBe('the same year');
  });

  it('counts no year 0 where the calendar has none', () => {
    if (cal.definition.hasZeroYear === true) return;
    expect(gap(yearOf(-1), yearOf(1))).toBe('1 year later');
  });

  it('says no gap when either date is too uncertain', () => {
    const y = cal.yearRange(5900);
    const approx: GapShape = { kind: 'approximate', lo: y.lo, hi: y.hi, centre: y };
    const bounded: GapShape = { kind: 'bounded', lo: y.lo, hi: cal.yearRange(5905).hi };
    expect(gap(approx, dayAt(5910, 0, 1))).toBeNull();
    expect(gap(dayAt(5890, 0, 1), bounded)).toBeNull();
    expect(gap({ kind: 'relative', lo: null, hi: null }, dayAt(5890, 0, 1))).toBeNull();
    // A decade-wide point is not known well enough.
    expect(gap({ kind: 'point', lo: y.lo, hi: cal.yearRange(5909).hi }, dayAt(5910, 0, 1))).toBeNull();
  });

  it('says how long a span lasted as a gap reads, with the days elapsed (UI-2), and writes a date at its precision', () => {
    const from = cal.dayRange(5900, M[0]!, 1);
    const to = cal.dayRange(5900, M[0]!, 20);
    expect(lastedWords(cal, { kind: 'span', from, to })).toBe('for 2 weeks and 3 days (19 days)');
    expect(lastedWords(cal, { kind: 'span', from: cal.yearRange(5900), to: cal.yearRange(5912) })).toBe(
      'for 12 years',
    );
    expect(lastedWords(cal, { kind: 'span', from, to, open: 'present' })).toBeNull();
    expect(marginDate(cal, placeOf(cal, yearOf(5900))!)).toBe(cal.format(cal.yearRange(5900).lo, 1));
    expect(marginDate(cal, placeOf(cal, dayAt(5900, 0, 3))!)).toBe(
      cal.format(cal.dayRange(5900, M[0]!, 3).lo, 3),
    );
  });
});
