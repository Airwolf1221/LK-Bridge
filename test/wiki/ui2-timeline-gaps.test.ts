/**
 * UI-2 (ADR 0151, amended 24 December 2026; the owner's rules of 23 December 2026): between two dates known to the day,
 * the margin says whole years, then whole months (every month counts, however short), then the days left over, in the
 * calendar's weeks and days under a year, and the days elapsed in brackets. Known to the month, years and months; to
 * the year, years; neither has a day count. On the Kumikan definition in test/fixtures/calendar/oracle.json.
 */
import { describe, expect, it } from 'vitest';
import { rangeOf, WikiCalendar } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import {
  gapOf,
  gapWords,
  lastedWords,
  partsBetween,
  placeOf,
  type GapShape,
} from '../../src/wiki/timeline-gaps.js';
import { ARKONA_CALENDAR, checkedWiki, WIKI } from './helpers.js';

const cal = checkedWiki().calendar(WIKI);
const M = cal.definition.months.map((m) => m.id);

const on = (c: WikiCalendar, text: string): GapShape => {
  const spec = cleanTextDate(c, text);
  if (!spec) throw new Error(`Not a date: ${text}`);
  return { kind: 'point', ...rangeOf(c, spec, () => null) };
};
const gapIn = (c: WikiCalendar) => (a: string, b: string) =>
  gapWords(c, placeOf(c, on(c, a)), placeOf(c, on(c, b)));
const gap = gapIn(cal);
const monthOf = (y: number, m: number): GapShape => ({
  kind: 'within',
  unit: 'month',
  ...cal.monthRange(y, M[m]!),
});
const yearOf = (y: number): GapShape => ({ kind: 'within', unit: 'year', ...cal.yearRange(y) });
const shapes = (a: GapShape, b: GapShape) => gapOf(cal, placeOf(cal, a), placeOf(cal, b));

describe('UI-2: how long between', () => {
  it('UI-2 a gap says years, months and days, and the days elapsed', () => {
    expect(gap('Azah 18th, 4A 534', 'Azaakh 19th, 4A 548')).toBe(
      '14 years, 5 months and 1 day later (10,173 days)',
    );
    expect(gap('Azaakh 19th, 4A 548', 'Azaakh 35th, 4A 548')).toBe('2 weeks later (16 days)');
    expect(gap('Isar 1st, 4A 548', 'Selaphos 9th, 4A 548')).toBe('1 month and 1 week later (50 days)');
    expect(gap('Sarias 1st, 4A 548', 'Surion 1st, 4A 548')).toBe('2 months later (34 days)');
    expect(gap('Kumikas 1st, 4A 548', 'Kumikas 1st, 4A 549')).toBe('1 year later (716 days)');
    expect(gap('Kumikas 1st, 4A 548', 'Kumikas 4th, 4A 548')).toBe('3 days later');
    // The words and the count apart, for the margin to lay out.
    expect(
      gapOf(cal, placeOf(cal, on(cal, 'Sarias 1st, 4A 548')), placeOf(cal, on(cal, 'Surion 1st, 4A 548'))),
    ).toEqual({ words: '2 months later', days: 34 });
    expect(
      gapOf(cal, placeOf(cal, on(cal, 'Kumikas 1st, 4A 548')), placeOf(cal, on(cal, 'Kumikas 4th, 4A 548'))),
    ).toEqual({ words: '3 days later', days: null });
    expect(gap('Kumikas 1st, 4A 548', 'Kumikas 1st, 4A 548')).toBe('the same day');
    // A span reads the same way, in one run.
    const from = rangeOf(cal, cleanTextDate(cal, 'Sarias 1st, 4A 548')!, () => null);
    const to = rangeOf(cal, cleanTextDate(cal, 'Surion 1st, 4A 548')!, () => null);
    expect(lastedWords(cal, { kind: 'span', from, to })).toBe('for 2 months (34 days)');
    expect(lastedWords(cal, { kind: 'span', from, to: from })).toBe('within a day');
  });

  it('UI-2 a short month counts as a month', () => {
    expect(gap('Sarias 18th, 4A 548', 'Highsun 4th, 4A 548')).toBe('2 weeks later (16 days)');
    expect(gap('Sarias 18th, 4A 548', 'Surion 1st, 4A 548')).toBe('1 month later (17 days)');
    expect(gap('Sarias 18th, 4A 548', 'Surion 2nd, 4A 548')).toBe('1 month and 1 day later (18 days)');
    expect(gap('Sarias 18th, 4A 548', 'Surion 18th, 4A 548')).toBe('2 months later (34 days)');
    expect(gap('Camue 50th, 4A 548', 'Redfall 4th, 4A 548')).toBe('1 month and 3 days later (40 days)');
    expect(gap('Camue 50th, 4A 548', 'Meshaph 1st, 4A 548')).toBe('2 months later (41 days)');
  });

  it('UI-2 a gap never goes backwards', () => {
    const n = cal.definition.months.length;
    // Adding the parts back to the start: whole years, then months (each reached on the start's day, or on the first of
    // the month after one too short for it), then the days left over.
    const reached = (kcy: number, mi: number, day: number) => {
      if (cal.monthLength(kcy, mi) >= day) return cal.dayRange(kcy, M[mi]!, day).lo;
      return mi + 1 < n ? cal.monthRange(kcy, M[mi + 1]!).lo : cal.yearRange(cal.shiftYear(kcy, 1)).lo;
    };
    const addBack = (
      start: { kcy: number; mi: number; day: number },
      p: { years: number; months: number; rest: number },
    ) => {
      let kcy = cal.shiftYear(start.kcy, p.years);
      let mi = start.mi + p.months;
      while (mi >= n) {
        mi -= n;
        kcy = cal.shiftYear(kcy, 1);
      }
      return reached(kcy, mi, start.day) + p.rest * cal.perDay;
    };
    for (const [mi, day] of [
      [0, 1],
      [5, 18],
      [6, 4],
      [11, 50],
      [n - 1, 4],
    ] as const) {
      const start = { kcy: 5900, mi, day };
      const a = cal.dayRange(5900, M[mi]!, day).lo;
      const end = cal.yearRange(5903).hi;
      let last: [number, number, number] = [-1, 0, 0];
      for (let b = a; b < end; b += cal.perDay) {
        const p = partsBetween(cal, a, b)!;
        const now: [number, number, number] = [p.years, p.months, p.rest];
        const later =
          now[0] > last[0] ||
          (now[0] === last[0] && (now[1] > last[1] || (now[1] === last[1] && now[2] > last[2])));
        if (!later)
          throw new Error(
            `From ${cal.format(a, 3)}, ${cal.format(b, 3)} goes backwards: ${now.join(',')} after ${last.join(',')}`,
          );
        expect(addBack(start, p)).toBe(b);
        expect(p.elapsed).toBe((b - a) / cal.perDay);
        last = now;
      }
    }
  });

  it('UI-2 dates known to the month or year have no day count', () => {
    expect(shapes(monthOf(5900, 1), monthOf(5902, 4))).toEqual({
      words: '2 years and 3 months later',
      days: null,
    });
    expect(shapes(monthOf(5900, 1), monthOf(5900, 1))).toEqual({ words: 'the same month', days: null });
    const day: GapShape = { kind: 'point', ...cal.dayRange(5900, M[1]!, 3) };
    expect(shapes(day, monthOf(5900, 4))).toEqual({ words: '3 months later', days: null });
    expect(shapes(day, monthOf(5902, 0))).toEqual({ words: '1 year and 20 months later', days: null });
    expect(shapes(day, yearOf(5914))).toEqual({ words: '14 years later', days: null });
    expect(shapes(yearOf(5900), yearOf(5914))).toEqual({ words: '14 years later', days: null });
    expect(
      lastedWords(cal, { kind: 'span', from: cal.monthRange(5900, M[0]!), to: cal.monthRange(5900, M[3]!) }),
    ).toBe('for 3 months');
  });

  it('UI-2 a gap across the point where the calendar has no year 0', () => {
    if (cal.definition.hasZeroYear === true) return;
    const last = M.length - 1;
    expect(shapes(monthOf(-1, last), monthOf(1, 0))).toEqual({ words: '1 month later', days: null });
    expect(shapes(monthOf(-1, 0), monthOf(1, 2))).toEqual({ words: '1 year and 2 months later', days: null });
    expect(shapes(yearOf(-1), yearOf(1))).toEqual({ words: '1 year later', days: null });
    const day = (y: number, m: number, d: number): GapShape => ({
      kind: 'point',
      ...cal.dayRange(y, M[m]!, d),
    });
    expect(shapes(day(-1, last, 1), day(1, 0, 1))).toEqual({
      words: '1 month later',
      days: cal.monthLength(-1, last),
    });
    expect(shapes(day(-1, 3, 10), day(1, 3, 10))).toEqual({
      words: '1 year later',
      days: (cal.yearRange(1).lo - cal.yearRange(-1).lo) / cal.perDay,
    });
  });

  it('UI-2 a calendar without weekdays says days', () => {
    const { weekdays: _w, epochWeekday: _e, ...rest } = ARKONA_CALENDAR;
    const plain = new WikiCalendar(1, rest);
    expect(plain.definition.weekdays ?? []).toEqual([]);
    const g = gapIn(plain);
    expect(g('Azaakh 19th, 4A 548', 'Azaakh 35th, 4A 548')).toBe('16 days later');
    expect(g('Isar 1st, 4A 548', 'Selaphos 9th, 4A 548')).toBe('1 month and 8 days later (50 days)');
    expect(g('Azah 18th, 4A 534', 'Azaakh 19th, 4A 548')).toBe(
      '14 years, 5 months and 1 day later (10,173 days)',
    );
  });
});
