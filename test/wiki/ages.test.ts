/**
 * W2a part 0 (ADR 0105; the design's change of 12 December 2026): each Age begins at a named date (KCY year, month
 * identity and day), not at a point in time. If the length of a year or a month changes, the boundary stays on the same
 * named day and no date's Age label shifts; years within an Age after a mid-year start are numbered as the calendar
 * numbers them.
 */
import { describe, expect, it } from 'vitest';
import { describeDate, WikiCalendar, type DateSpec } from '../../src/wiki/dates.js';
import { ARKONA_CALENDAR, freshWiki, WIKI } from './helpers.js';

const FOURTH = 'twjv1s1u'; // the Fourth Arkonan Age (4A), whose years restart at 1
const say = (c: WikiCalendar, d: DateSpec) => describeDate(c, d, (u) => u);
const dayOf = (year: number, month: string, day: number): DateSpec => ({ kind: 'exact', year, month, day });

/** Arkona's calendar with the Fourth Age beginning partway through a year: Selaphos 10th of its first year. */
function midYear(): { def: Record<string, unknown>; y: number } {
  const derived = new WikiCalendar(1, ARKONA_CALENDAR);
  const y = derived.ageStarts[FOURTH]!.year;
  return { def: { ...ARKONA_CALENDAR, ageStarts: { [FOURTH]: { year: y, month: 'mar', day: 10 } } }, y };
}

/** Arkona's calendar with Isar shortened from 42 days to 30: every year twelve days shorter. */
function shorterYears(def: Record<string, unknown>): Record<string, unknown> {
  const d = structuredClone(def) as { months: { id: string; length: number }[]; ageStarts?: unknown };
  d.months.find((m) => m.id === 'feb')!.length = 30;
  delete d.ageStarts;
  return d;
}

describe('Ages begin at named dates', () => {
  it('a LegendKeeper definition gives each Age the named day its first minute falls on, kept in the definition', () => {
    const cal = new WikiCalendar(1, ARKONA_CALENDAR);
    const engine = new WikiCalendar(1, ARKONA_CALENDAR).calendar.engine;
    for (const era of engine.eras) {
      const named = cal.ageStarts[era.id]!;
      expect(named).toBeDefined();
      const m = engine.resolve(era.startsAt);
      expect(named).toEqual({ year: m.kcy, month: engine.definition.months[m.monthIndex]!.id, day: m.day });
    }
    expect((cal.definition as { ageStarts?: unknown }).ageStarts).toEqual(cal.ageStarts);
  });

  it('a mid-year boundary labels the days on each side of it correctly', () => {
    const { def, y } = midYear();
    const cal = new WikiCalendar(1, def);
    expect(say(cal, dayOf(y, 'mar', 9))).toMatch(/^Selaphos 9th, 3A \d+$/);
    // The year the Age begins in is its year 1, as the calendar numbers it.
    expect(say(cal, dayOf(y, 'mar', 10))).toBe('Selaphos 10th, 4A 1');
    expect(say(cal, dayOf(y, 'jan', 1))).toMatch(/^Kumikas 1st, 3A \d+$/);
    expect(say(cal, dayOf(y, 'cwlf1eid', 4))).toBe('Frostmoot 4th, 4A 1');
    expect(say(cal, dayOf(y + 1, 'jan', 1))).toBe('Kumikas 1st, 4A 2');
    // The Third Age's last year is the same KCY year: it ends the day before.
    const third = say(cal, dayOf(y, 'mar', 9)).match(/3A (\d+)$/)![1];
    expect(say(cal, dayOf(y - 1, 'jan', 1))).toBe(`Kumikas 1st, 3A ${Number(third) - 1}`);
  });

  it('a change of year length moves no Age label', () => {
    const { def, y } = midYear();
    const before = new WikiCalendar(1, def);
    const after = new WikiCalendar(2, shorterYears(def), before);
    // The boundary stays on the same named day.
    expect(after.ageStarts).toEqual(before.ageStarts);
    const days: DateSpec[] = [
      dayOf(y, 'mar', 9),
      dayOf(y, 'mar', 10),
      dayOf(y + 1, 'jan', 1),
      dayOf(1250918, 'jan', 17), // Kumikas 17th, 4A 611 in Arkona's own calendar
      dayOf(
        before.ageStarts['i9861p14']!.year,
        before.ageStarts['i9861p14']!.month,
        before.ageStarts['i9861p14']!.day,
      ),
      dayOf(5, 'mar', 1),
    ];
    for (const d of days) expect(say(after, d)).toBe(say(before, d));
    // Every era's first minute moved (the years are shorter), yet each still falls on its named day.
    const a = after.calendar.engine;
    const b = before.calendar.engine;
    for (const era of a.eras.filter((e) => e.startsAt > 0))
      expect(era.startsAt).toBeLessThan(b.eras.find((x) => x.id === era.id)!.startsAt);
    // As W1 held them (Ages at fixed minutes), the old minute now names a different day: the label would have shifted.
    const old = b.eras.find((e) => e.id === FOURTH)!.startsAt;
    const fixed = createFixedMinute(old);
    expect(fixed).not.toEqual(after.ageStarts[FOURTH]);
  });

  it('the wiki keeps each Age on its named day through a calendar change, and explicit starts win', () => {
    const w = freshWiki();
    const { def } = midYear();
    w.setCalendar(WIKI, def, 'the Fourth Age begins on Selaphos 10th');
    const v2 = w.store.calendar(w.wiki(WIKI).id).ageStarts;
    expect(v2[FOURTH]).toMatchObject({ month: 'mar', day: 10 });
    w.setCalendar(WIKI, shorterYears(ARKONA_CALENDAR), 'Isar is thirty days');
    expect(w.store.calendar(w.wiki(WIKI).id).ageStarts).toEqual(v2);
  });

  it('an Age that begins on a day the calendar no longer has refuses the calendar, never moving the boundary', () => {
    const { def } = midYear();
    const first = new WikiCalendar(1, {
      ...def,
      ageStarts: {
        [FOURTH]: { ...(def.ageStarts as Record<string, { year: number }>)[FOURTH]!, month: 'feb', day: 40 },
      },
    });
    expect(() => new WikiCalendar(2, shorterYears(ARKONA_CALENDAR), first)).toThrow(/never moved silently/);
  });
});

/** The named day a minute falls on in the shorter calendar (how W1's fixed-minute Ages would have read it). */
function createFixedMinute(minute: number) {
  const c = new WikiCalendar(1, { ...shorterYears(ARKONA_CALENDAR) }).calendar.engine;
  const m = c.resolve(minute);
  return { year: m.kcy, month: c.definition.months[m.monthIndex]!.id, day: m.day };
}
