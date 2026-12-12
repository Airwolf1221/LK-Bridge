/**
 * W1 (ADR 0104 decision 5; design topic 2): the date model. A date is the KCY year, the month by its identity and the
 * day, with a precision; its positions are derived through the bridge's calendar engine (Arkona's calendar as
 * LegendKeeper defines it). Nothing here is presented as more precise than written.
 */
import { describe, expect, it } from 'vitest';
import {
  DateProblem,
  describeDate,
  POS_MAX,
  POS_MIN,
  rangeOf,
  WikiCalendar,
  type DateSpec,
} from '../../src/wiki/dates.js';
import { ARKONA_CALENDAR } from './helpers.js';

const cal = new WikiCalendar(1, ARKONA_CALENDAR);
const DAY = 30 * 60; // Arkona: 30 hours of 60 minutes
const none = () => null;
const range = (d: DateSpec, c = cal) => rangeOf(c, d, none);
const say = (d: DateSpec, c = cal) => describeDate(c, d, (u) => (u === 'e_wedding' ? 'the wedding' : u));

describe('dates at every precision', () => {
  it('an exact day: one day of the timeline, written as the owner writes it', () => {
    const d: DateSpec = { kind: 'exact', year: 1250918, month: 'jan', day: 17 };
    const r = range(d);
    expect(r.hi - r.lo).toBe(DAY);
    expect(say(d)).toBe('Kumikas 17th, 4A 611');
  });

  it('a time of day: one minute', () => {
    const d: DateSpec = { kind: 'exact', year: 1250918, month: 'jan', day: 17, hour: 12, minute: 30 };
    expect(range(d).hi - range(d).lo).toBe(1);
    expect(range(d).lo).toBe(
      range({ kind: 'exact', year: 1250918, month: 'jan', day: 17 }).lo + 12 * 60 + 30,
    );
    expect(say(d)).toBe('Kumikas 17th, 4A 611, 12:30');
  });

  it('a month and a year cover all of it, and say no more than that', () => {
    const m: DateSpec = { kind: 'month', year: 1250918, month: 'feb' };
    expect(range(m).hi - range(m).lo).toBe(42 * DAY);
    expect(say(m)).toBe('Isar 4A 611');
    const y: DateSpec = { kind: 'year', year: 1250918 };
    const days = (ARKONA_CALENDAR.months as { length: number }[]).reduce((s, x) => s + x.length, 0);
    expect(range(y).hi - range(y).lo).toBe(days * DAY);
    expect(say(y)).toBe('4A 611');
  });

  it('approximate: a centre with a tolerance in years or days', () => {
    const y = range({ kind: 'year', year: 1250918 });
    const a = range({ kind: 'approximate', year: 1250918, tolerance: { amount: 5, unit: 'years' } });
    expect(a.lo).toBe(range({ kind: 'year', year: 1250913 }).lo);
    expect(a.hi).toBe(range({ kind: 'year', year: 1250923 }).hi);
    expect(a.lo < y.lo && a.hi > y.hi).toBe(true);
    const d = range({
      kind: 'approximate',
      year: 1250918,
      month: 'feb',
      day: 10,
      tolerance: { amount: 3, unit: 'days' },
    });
    expect(d.hi - d.lo).toBe(7 * DAY);
    expect(say({ kind: 'approximate', year: 1250918, tolerance: { amount: 5, unit: 'years' } })).toBe(
      'c. 4A 611 (± 5 years)',
    );
  });

  it('bounded: from the first moment of one to the last of the other', () => {
    const d: DateSpec = {
      kind: 'bounded',
      from: { kind: 'year', year: 1250918 },
      to: { kind: 'month', year: 1250920, month: 'mar' },
    };
    expect(range(d)).toEqual({
      lo: range({ kind: 'year', year: 1250918 }).lo,
      hi: range({ kind: 'month', year: 1250920, month: 'mar' }).hi,
    });
    expect(say(d)).toBe('between 4A 611 and Selaphos 4A 613');
    expect(() =>
      range({ kind: 'bounded', from: { kind: 'year', year: 5 }, to: { kind: 'year', year: 3 } }),
    ).toThrow(DateProblem);
  });

  it('relative and event-anchored dates follow their events; unknown is the whole timeline', () => {
    const wedding = range({ kind: 'exact', year: 1250918, month: 'feb', day: 3 });
    const events = (u: string) => (u === 'e_wedding' ? wedding : null);
    expect(rangeOf(cal, { kind: 'event', event: 'e_wedding' }, events)).toEqual(wedding);
    expect(rangeOf(cal, { kind: 'relative', after: ['e_wedding'] }, events)).toEqual({
      lo: wedding.lo,
      hi: POS_MAX,
    });
    expect(rangeOf(cal, { kind: 'relative', before: ['e_wedding'] }, events)).toEqual({
      lo: POS_MIN,
      hi: wedding.hi,
    });
    expect(rangeOf(cal, { kind: 'event', event: 'e_undated' }, events)).toEqual({ lo: POS_MIN, hi: POS_MAX });
    expect(range({ kind: 'unknown' })).toEqual({ lo: POS_MIN, hi: POS_MAX });
    expect(say({ kind: 'relative', after: ['e_wedding'] })).toBe('after the wedding');
    expect(say({ kind: 'unknown' })).toBe('unknown');
  });
});

describe('the calendar is data: Ages, month identity, changes', () => {
  it('the Ages only display a year: KCY is continuous across them', () => {
    expect(say({ kind: 'year', year: 1 })).toBe('1A 1');
    expect(say({ kind: 'year', year: -5 })).toBe('AA 5');
    expect(range({ kind: 'year', year: -1 }).hi).toBe(range({ kind: 'year', year: 1 }).lo); // no year 0
    expect(cal.shiftYear(1, -1)).toBe(-1);
    expect(cal.shiftYear(-1, 1)).toBe(1);
  });

  it('a month is held by its identity: renaming it changes only its label', () => {
    const def = structuredClone(ARKONA_CALENDAR) as { months: { id: string; name: string }[] };
    def.months[1]!.name = 'Isarine';
    const renamed = new WikiCalendar(2, def);
    const d: DateSpec = { kind: 'exact', year: 1250918, month: 'feb', day: 3 };
    expect(range(d, renamed)).toEqual(range(d));
    expect(say(d, renamed)).toBe('Isarine 3rd, 4A 611');
  });

  it('a date the calendar does not have is refused, never moved: a day past the month, a removed month', () => {
    expect(() => range({ kind: 'exact', year: 1250918, month: 'feb', day: 43 })).toThrow(
      expect.objectContaining({ code: 'DATE_DAY_GONE' }),
    );
    expect(() => range({ kind: 'month', year: 1250918, month: 'no-such-month' })).toThrow(
      expect.objectContaining({ code: 'DATE_MONTH_GONE' }),
    );
    const shorter = structuredClone(ARKONA_CALENDAR) as { months: { id: string; length: number }[] };
    shorter.months[1]!.length = 40;
    expect(() =>
      range({ kind: 'exact', year: 1250918, month: 'feb', day: 41 }, new WikiCalendar(2, shorter)),
    ).toThrow(expect.objectContaining({ code: 'DATE_DAY_GONE' }));
  });

  it('a calendar whose eras restart the whole date is refused for a wiki (dates are KCY years)', () => {
    const def = structuredClone(ARKONA_CALENDAR) as { positiveEras: { resetMode: string }[] };
    def.positiveEras[2]!.resetMode = 'calendar';
    expect(() => new WikiCalendar(2, def)).toThrow(/restarts the whole date/);
  });
});
