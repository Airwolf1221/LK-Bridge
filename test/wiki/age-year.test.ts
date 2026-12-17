/**
 * W2b (ADR 0108, part 4 item 7): a year-only Age-year is the part of its KCY year inside the Age. Arkona's Fourth Age
 * begins on Azah 18th of KCY 1250308 (as LegendKeeper defines it), so “4A 1” runs from Azah 18th to the year's end and
 * the Third Age's last year ends on Azah 17th. Tested on both sides of that mid-year boundary.
 *
 * W7a.3 (ADR 0145): moved here from the importer's tests with the date readers (src/wiki/written-dates.ts).
 */
import { describe, expect, it } from 'vitest';
import { describeDate, rangeOf, WikiCalendar, type DateSpec } from '../../src/wiki/dates.js';
import { cleanTextDate, eventDate, readingDate, textDate, yearDate } from '../../src/wiki/written-dates.js';
import { ARKONA_CALENDAR, freshWiki, WIKI } from './helpers.js';

const cal = new WikiCalendar(1, ARKONA_CALENDAR);
const FOURTH = 'twjv1s1u';
const Y = cal.ageStarts[FOURTH]!.year; // KCY 1250308
const say = (d: DateSpec) => describeDate(cal, d, (u) => u);
const minuteOf = (d: DateSpec) => rangeOf(cal, d, () => null).lo;
const last3A = say({ kind: 'exact', year: Y, month: 'jan', day: 1 }).match(/3A (\d+)$/)![1]!;

describe('a year-only Age-year is clipped to its Age', () => {
  it('“4A 1” runs from the Age’s first day, Azah 18th, to the end of its KCY year', () => {
    expect(cal.ageStarts[FOURTH]).toEqual({ year: Y, month: 'apr', day: 18 });
    const d = (textDate(cal, '4A 1') as { date: DateSpec }).date;
    expect(d).toMatchObject({ kind: 'bounded', from: { kind: 'exact', year: Y, month: 'apr', day: 18 } });
    expect(say(d)).toMatch(/^between Azah 18th, 4A 1 and .+, 4A 1$/);
    // The day before the boundary is outside it; the boundary day and the year's last minute inside.
    const r = rangeOf(cal, d, () => null);
    const day17 = minuteOf({ kind: 'exact', year: Y, month: 'apr', day: 17 });
    const day18 = minuteOf({ kind: 'exact', year: Y, month: 'apr', day: 18 });
    expect(day17 < r.lo).toBe(true);
    expect(r.lo).toBe(day18);
    expect(r.hi).toBe(cal.yearRange(Y).hi);
  });

  it('the Third Age’s last year ends on Azah 17th, the day before', () => {
    const d = (textDate(cal, `3A ${last3A}`) as { date: DateSpec }).date;
    expect(d).toMatchObject({
      kind: 'bounded',
      from: { kind: 'exact', year: Y, month: 'jan', day: 1 },
      to: { kind: 'exact', year: Y, month: 'apr', day: 17 },
    });
    expect(say(d)).toBe(`between Kumikas 1st, 3A ${last3A} and Azah 17th, 3A ${last3A}`);
    const r = rangeOf(cal, d, () => null);
    expect(r.hi).toBe(minuteOf({ kind: 'exact', year: Y, month: 'apr', day: 18 }));
  });

  it('leaves a whole Age-year as the year it is', () => {
    expect((textDate(cal, '4A 2') as { date: DateSpec }).date).toEqual({ kind: 'year', year: Y + 1 });
    expect((textDate(cal, `3A ${Number(last3A) - 1}`) as { date: DateSpec }).date).toEqual({
      kind: 'year',
      year: Y - 1,
    });
    // A finer date is never clipped or widened.
    expect((textDate(cal, 'Azah 20th, 4A 1') as { date: DateSpec }).date).toEqual({
      kind: 'exact',
      year: Y,
      month: 'apr',
      day: 20,
    });
  });

  it('applies to every year-only reading: a timeline event, a consistency reading, a period’s text', () => {
    const start = minuteOf({ kind: 'exact', year: Y, month: 'apr', day: 18 });
    const clipped = yearDate(cal, start);
    expect(eventDate(cal, start, null, 1)).toEqual(clipped);
    expect(cleanTextDate(cal, '4A 1')).toEqual(clipped);
    const reading = {
      start,
      end: null,
      precision: 'year',
      shape: null,
      approximate: false,
      openStart: false,
      openEnd: false,
    };
    expect(readingDate(cal, reading, 5)).toEqual({ date: clipped });
    // A year range whose first year is 4A 1 starts at the Age; one ending in the Third Age's last year ends before it.
    const later = minuteOf({ kind: 'year', year: Y + 2 });
    expect(readingDate(cal, { ...reading, end: later, shape: 'range' }, 5)).toEqual({
      date: {
        kind: 'bounded',
        from: { kind: 'exact', year: Y, month: 'apr', day: 18 },
        to: { kind: 'year', year: Y + 2 },
      },
    });
    const third = minuteOf({ kind: 'year', year: Y - 3 });
    const lastOf3A = minuteOf({ kind: 'exact', year: Y, month: 'jan', day: 1 });
    // W4d.1 (ADR 0128): a timeline event with an end lasted: a span, its end still clipped to the Age.
    expect(eventDate(cal, third, lastOf3A, 1)).toEqual({
      kind: 'span',
      from: { kind: 'year', year: Y - 3 },
      to: { kind: 'exact', year: Y, month: 'apr', day: 17 },
    });
  });

  it('as of a day either side of the boundary, a fact begun in “4A 1” is false, then true', () => {
    const w = freshWiki();
    const d = (textDate(w.calendar(WIKI), '4A 1') as { date: DateSpec }).date;
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'The New Realm' },
      { op: 'create_entity', ref: '$c', type: 'place', name: 'Ulkun' },
      { op: 'link', from: '$p', property: 'capital', to: '$c', start: d },
    ]);
    const held = (day: number) =>
      w
        .asOf(WIKI, 'The New Realm', { kind: 'exact', year: Y, month: 'apr', day }, { includeFalse: true })
        .facts.find((f) => f.property === 'capital')!.truth;
    expect(held(17)).toBe('false');
    expect(held(18)).not.toBe('false');
  });
});
