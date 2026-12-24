/**
 * UI-3 (ADR 0151, amendment of 24 December 2026; the owner's request of 23 December 2026): the time between any two
 * events, through UI-2's function. On the Kumikan definition in test/fixtures/calendar/oracle.json.
 */
import { describe, expect, it } from 'vitest';
import { rangeOf, type WikiCalendar } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { gapOf, placeOf } from '../../src/wiki/timeline-gaps.js';
import {
  measureBetween,
  measureSentences,
  type Measured,
  type MeasureEnd,
} from '../../src/wiki/event-measure.js';
import { checkedWiki, WIKI } from './helpers.js';

const cal: WikiCalendar = checkedWiki().calendar(WIKI);
const M = cal.definition.months.map((m) => m.id);
const range = (text: string) => {
  const spec = cleanTextDate(cal, text);
  if (!spec) throw new Error(`Not a date: ${text}`);
  return rangeOf(cal, spec, () => null);
};
const on = (name: string, text: string): MeasureEnd => ({
  name,
  date: text,
  shape: { kind: 'point', ...range(text) },
});
const lasting = (name: string, from: string, to: string): MeasureEnd => ({
  name,
  date: `${from} – ${to}`,
  shape: { kind: 'span', from: range(from), to: range(to) },
});
const said = (a: MeasureEnd, b: MeasureEnd) => measureSentences(measureBetween(cal, a, b), a.name, b.name);

describe('UI-3: measuring between two events', () => {
  it('UI-3 two events that aren’t neighbours', () => {
    const coronation = on('Coronation', 'Azah 18th, 4A 534');
    const muster = on('Muster', 'Azah 20th, 4A 540');
    const siege = on('Siege', 'Azaakh 19th, 4A 548');
    // The same words as the margin would give between them, were they neighbours: UI-2's function, not a second one.
    const margin = gapOf(cal, placeOf(cal, coronation.shape!), placeOf(cal, siege.shape!));
    expect(margin).toEqual({ words: '14 years, 5 months and 1 day later', days: 10173 });
    expect(said(coronation, siege)).toEqual([
      'Siege is 14 years, 5 months and 1 day (10,173 days) after Coronation.',
    ]);
    // Either order: the same time, said from the event picked second.
    expect(said(siege, coronation)).toEqual([
      'Coronation is 14 years, 5 months and 1 day (10,173 days) before Siege.',
    ]);
    const ab = measureBetween(cal, coronation, siege);
    const ba = measureBetween(cal, siege, coronation);
    const time = (m: Measured) => (m.kind === 'measured' ? [m.time, m.days] : null);
    expect(time(ab)).toEqual(['14 years, 5 months and 1 day', 10173]);
    expect(time(ba)).toEqual(time(ab));
    expect(ab).toMatchObject({ relation: 'after', earlier: 'first', ends: null });
    expect(ba).toMatchObject({ relation: 'before', earlier: 'second' });
    // Any two: the one between them is skipped over, never counted.
    expect(said(muster, siege)).toEqual([
      'Siege is 8 years, 4 months and 35 days (5,875 days) after Muster.',
    ]);
    // Under a year, in the calendar's weeks; the same day said so.
    expect(said(on('A', 'Azaakh 19th, 4A 548'), on('B', 'Azaakh 35th, 4A 548'))).toEqual([
      'B is 2 weeks (16 days) after A.',
    ]);
    expect(said(on('A', 'Kumikas 1st, 4A 548'), on('B', 'Kumikas 4th, 4A 548'))).toEqual([
      'B is 3 days after A.',
    ]);
    expect(said(on('A', 'Kumikas 1st, 4A 548'), on('B', 'Kumikas 1st, 4A 548'))).toEqual([
      'B is on the same day as A.',
    ]);
  });

  it('UI-3 an event that lasted, apart and overlapping', () => {
    const war = lasting('The War', 'Sarias 1st, 4A 548', 'Surion 1st, 4A 548');
    const feast = on('Feast', 'Kumikas 1st, 4A 549');
    // Measured from its start; then from its end to the start of the later.
    const apart = said(war, feast);
    expect(apart[0]).toMatch(/^Feast is .* after The War\.$/);
    const fromEnd = gapOf(
      cal,
      { pos: range('Surion 1st, 4A 548').lo, unit: 'day' },
      placeOf(cal, feast.shape!),
    );
    expect(apart[1]).toBe(
      `From the end of The War to the start of Feast: ${fromEnd!.words.replace(/ later$/, '')} (${fromEnd!.days!.toLocaleString('en-GB')} days).`,
    );
    // Picked the other way round, the line still runs from the end of the earlier.
    expect(said(feast, war)[1]).toBe(apart[1]);
    // The later beginning while the earlier lasted: they overlap.
    const parley = on('Parley', 'Sarias 9th, 4A 548');
    expect(said(war, parley)).toEqual([
      `Parley is ${said(on('x', 'Sarias 1st, 4A 548'), on('y', 'Sarias 9th, 4A 548'))[0]!.replace(/^y is | after x\.$/g, '')} after The War.`,
      'They overlap.',
    ]);
    expect(said(parley, war)[1]).toBe('They overlap.');
    // On its last day, too.
    expect(said(war, on('Dusk', 'Surion 1st, 4A 548'))[1]).toBe('They overlap.');
    // Starting on the same day.
    expect(said(war, on('Dawn', 'Sarias 1st, 4A 548'))).toEqual([
      'Dawn is on the same day as The War.',
      'They overlap.',
    ]);
    // Only the later lasted: the earlier ended where it began, so there is no second line.
    const oath = on('Oath', 'Kumikas 1st, 4A 547');
    expect(said(oath, war)).toHaveLength(1);
    // Its end not known: said so.
    const ongoing: MeasureEnd = {
      name: 'The Long Watch',
      date: 'from Sarias 1st, 4A 548',
      shape: { kind: 'span', from: range('Sarias 1st, 4A 548'), to: null, open: 'unknown' },
    };
    expect(said(ongoing, feast)[1]).toBe(
      'When The Long Watch ended isn’t known closely enough to say how long before Feast began.',
    );
  });

  it('UI-3 dates known to the month or year, and an event with no date', () => {
    const month = (name: string, y: number, m: number): MeasureEnd => ({
      name,
      date: `month ${m} of ${y}`,
      shape: { kind: 'within', unit: 'month', ...cal.monthRange(y, M[m]!) },
    });
    const year = (name: string, y: number): MeasureEnd => ({
      name,
      date: `${y}`,
      shape: { kind: 'within', unit: 'year', ...cal.yearRange(y) },
    });
    const a = month('A', 4548, 0);
    const b = month('B', 4550, 3);
    // Coarser words, no day count.
    const ab = measureBetween(cal, a, b);
    expect(ab).toMatchObject({ kind: 'measured', unit: 'month', days: null, relation: 'after' });
    expect(said(a, b)).toEqual([
      `B is ${gapOf(cal, placeOf(cal, a.shape!), placeOf(cal, b.shape!))!.words.replace(/ later$/, '')} after A.`,
    ]);
    expect(said(a, b)[0]).not.toMatch(/days?\)/);
    // A day against a month: at the month.
    const day = on('D', cleanWords(4548, 0, 10));
    expect(measureBetween(cal, day, b)).toMatchObject({ unit: 'month', days: null });
    // To the year: years.
    expect(said(year('Y1', 4540), year('Y2', 4548))).toEqual([
      `Y2 is ${gapOf(cal, placeOf(cal, year('', 4540).shape!), placeOf(cal, year('', 4548).shape!))!.words.replace(/ later$/, '')} after Y1.`,
    ]);
    expect(said(year('Y1', 4548), month('M', 4548, 2))).toEqual(['M is in the same year as Y1.']);
    // No date, or one too uncertain: said in plain words, never guessed.
    const none: MeasureEnd = { name: 'A Night Unremembered', date: null, shape: null };
    expect(measureBetween(cal, none, a)).toEqual({
      kind: 'cannot',
      reasons: ['A Night Unremembered has no date, so it can’t be measured.'],
    });
    const vague: MeasureEnd = {
      name: 'The Drift',
      date: 'c. 4A 548',
      shape: { kind: 'approximate', ...cal.yearRange(4548), centre: cal.yearRange(4548) },
    };
    expect(said(a, vague)).toEqual([
      'The Drift’s date (c. 4A 548) isn’t known closely enough to measure from.',
    ]);
    const unplaced: MeasureEnd = { name: 'The Turning', date: 'after the Siege', shape: null };
    expect(said(unplaced, none)).toEqual([
      'The Turning’s date (after the Siege) isn’t known closely enough to measure from.',
      'A Night Unremembered has no date, so it can’t be measured.',
    ]);
  });
});

/** A day of the calendar written as the reader writes it. */
function cleanWords(y: number, m: number, d: number): string {
  return cal.format(cal.dayRange(y, M[m]!, d).lo, 3);
}
