/**
 * W4g.2 part 2e (ADR 0138; the owner's decision 6 of 16 December 2026): time to the second. Arkona's day has 30 hours
 * of 60 minutes, each of 60 seconds; positions are seconds. A once-only pass gives a calendar without seconds 60 a
 * minute and recalculates every position (dates are kept as written). A time is shown only where one was given.
 */
import { describe, expect, it } from 'vitest';
import type { DatePoint, DateSpec } from '../../src/wiki/dates.js';
import { cleanTextDate, writtenDateSpec } from '../../src/wiki/written-dates.js';
import { timeOfDay, timeProblem } from '../../src/mcp/tools/calendar-date.js';
import { CAL } from '../chronology/world.js';
import { CALENDAR_SECONDS, runUpgrades } from '../../src/wiki/upgrades.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

const read = (w: ReturnType<typeof freshWiki>, t: string) => {
  const r = writtenDateSpec(w.calendar(WIKI), t, null, { world: 'Arkona' });
  if ('why' in r) throw new Error(r.why);
  return r.date;
};

describe('2e: time to the second', () => {
  it('a wiki’s calendar has 60 seconds a minute; a day has 30 hours', () => {
    const w = freshWiki();
    const cal = w.calendar(WIKI);
    expect(cal.perMinute).toBe(60);
    expect(cal.perDay).toBe(30 * 60 * 60);
    const day = cal.dayRange(
      cleanTextDate(cal, '4A 640')!.kind === 'year' ? 1 : 1,
      cal.definition.months[3]!.id,
      16,
    );
    expect(day.hi - day.lo).toBe(108_000);
  });

  it('reads and shows a time to the minute or the second, and refuses a 31st hour or a 61st second', () => {
    const w = freshWiki();
    const say = (d: DateSpec) => w.sayer(w.wiki(WIKI).id).date(d);
    expect(say(read(w, 'Azah 16th, 4A 640, 14:30'))).toBe('Azah 16th, 4A 640, 14:30');
    expect(read(w, 'Azah 16th, 4A 640, 14:30:15')).toMatchObject({
      kind: 'exact',
      hour: 14,
      minute: 30,
      second: 15,
    });
    expect(say(read(w, 'Azah 16th, 4A 640, 14:30:15'))).toBe('Azah 16th, 4A 640, 14:30:15');
    expect(say(read(w, 'Azah 16th, 4A 640, 29:59:59'))).toBe('Azah 16th, 4A 640, 29:59:59');
    // Never a time not given.
    expect(say(read(w, 'Azah 16th, 4A 640'))).toBe('Azah 16th, 4A 640');
    expect(() => read(w, 'Azah 16th, 4A 640, 30:00')).toThrow(/Arkona’s day has 30 hours \(0–29\)/);
    expect(() => read(w, 'Azah 16th, 4A 640, 14:30:60')).toThrow(/Arkona’s minute has 60 seconds \(0–59\)/);
    // A span and a bounded date with times.
    expect(say(read(w, 'Azah 16th, 4A 640, 08:00 - Azah 16th, 4A 640, 20:00'))).toBe(
      'Azah 16th, 4A 640, 08:00 – Azah 16th, 4A 640, 20:00',
    );
    expect(say(read(w, 'between Azah 16th, 4A 640, 08:00:05 and Azah 16th, 4A 640, 08:00:09'))).toBe(
      'between Azah 16th, 4A 640, 08:00:05 and Azah 16th, 4A 640, 08:00:09',
    );
  });

  it('orders the events of one day by their times, to the second', () => {
    const w = freshWiki();
    const at = (t: string) => read(w, t);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$c', type: 'event', name: 'The Second Charge' },
      { op: 'set_fact', subject: '$c', property: 'date', value: { date: at('Azah 16th, 4A 640, 14:30:15') } },
      { op: 'create_entity', ref: '$a', type: 'event', name: 'The First Charge' },
      { op: 'set_fact', subject: '$a', property: 'date', value: { date: at('Azah 16th, 4A 640, 14:30:02') } },
      { op: 'create_entity', ref: '$m', type: 'event', name: 'The Muster' },
      { op: 'set_fact', subject: '$m', property: 'date', value: { date: at('Azah 16th, 4A 640, 06:00') } },
    ]).refs as Record<string, string>;
    const order = w.db
      .prepare<[], { uid: string }>(
        "SELECT e.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE f.property = 'date' AND f.deleted = 0 ORDER BY f.value_lo",
      )
      .all()
      .map((x) => x.uid);
    expect(order).toEqual([r.$m, r.$a, r.$c]);
    // The two charges are both on that day, and both in its fourteenth-and-a-half hour.
    const asOf = w.asOf(WIKI, r.$a!, at('Azah 16th, 4A 640, 14:30:02'));
    expect(asOf.facts.find((f) => f.property === 'date')!.truth).toBe('true');
    void AGENT;
  });

  it('the once-only pass gives a calendar without seconds 60 a minute, recalculating every position; twice is once', () => {
    const w = freshWiki();
    const cal0 = w.calendar(WIKI);
    // As a wiki was before W4g.2: positions in minutes.
    w.setCalendar(
      WIKI,
      { ...cal0.definition, ageStarts: cal0.ageStarts, secondsInMinute: 1 },
      'before W4g.2',
    );
    expect(w.calendar(WIKI).perMinute).toBe(1);
    const d = (t: string) => cleanTextDate(w.calendar(WIKI), t)!;
    w.setPresent(WIKI, d('5A 931') as DatePoint);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'The Reed Ford' },
      { op: 'set_fact', ref: '$d', subject: '$e', property: 'date', value: { date: d('Azah 16th, 4A 640') } },
    ]).refs as Record<string, string>;
    const pos = () =>
      w.db
        .prepare<[string], { value_lo: number; value_hi: number; value_date: string }>(
          'SELECT value_lo, value_hi, value_date FROM facts WHERE uid = ?',
        )
        .get(r.$d!)!;
    const before = pos();
    expect(before.value_hi - before.value_lo).toBe(30 * 60);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${CALENDAR_SECONDS.name}'`);
    const first = runUpgrades(w, [CALENDAR_SECONDS])[0]!.counts;
    expect(first).toMatchObject({ wikis: 1, had: 0, questions: 0 });
    expect(first.recalculated).toBeGreaterThanOrEqual(1);
    expect(typeof first.ms).toBe('number');
    const after = pos();
    expect(after.value_date).toBe(before.value_date);
    expect([after.value_lo, after.value_hi]).toEqual([before.value_lo * 60, before.value_hi * 60]);
    expect(w.calendar(WIKI).perMinute).toBe(60);
    w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${CALENDAR_SECONDS.name}'`);
    expect(runUpgrades(w, [CALENDAR_SECONDS])[0]!.counts).toMatchObject({
      wikis: 0,
      had: 1,
      recalculated: 0,
    });
    expect(pos()).toEqual(after);
  });

  it('calendar_date reads a time after a day, and refuses one Arkona’s day does not have', () => {
    const t = timeOfDay('Azah 16th, 4A 640, 14:30:15')!;
    expect(t).toEqual({ day: 'Azah 16th, 4A 640', hour: 14, minute: 30, second: 15, words: '14:30:15' });
    expect(timeOfDay('Azah 16th, 4A 640')).toBeNull();
    expect(timeOfDay('Kumikas 19th, 4A 100 - Meshaph 10th, 4A 102')).toBeNull();
    expect(timeProblem(CAL, t, 'Arkona')).toBeNull();
    expect(timeProblem(CAL, timeOfDay('Azah 16th, 4A 640, 30:00')!, 'Arkona')).toBe(
      'Arkona’s day has 30 hours (0–29); 30 is not one of them.',
    );
    expect(timeProblem(CAL, timeOfDay('Azah 16th, 4A 640, 29:59:60')!, 'Arkona')).toMatch(
      /60 seconds \(0–59\)/,
    );
  });
});
