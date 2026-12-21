/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W4g.2 part 2c (ADR 0138; the owner's decision 5 of 16 December 2026, FB-013 and FB-010): recurring dates, a value
 * kind of their own. Every year on a month and day, every month on a day, every week on a weekday (of eight); with a
 * time or a range of times; validated against the calendar; the fact's own dates say when it applies.
 */
import { describe, expect, it } from 'vitest';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { occurrences, readRecurring, recurringWords } from '../../src/wiki/recurring.js';
import type { WikiService } from '../../src/wiki/service.js';
import { WikiCalendar } from '../../src/wiki/dates.js';
import { ARKONA_CALENDAR, importTypedWiki, WIKI } from './helpers.js';
import { typeCall } from './w4g2-helpers.js';
import { AGENT, OWNER, calendarToolOf, toolsOf, call } from './w5a-tools.js';

async function world() {
  const w = importTypedWiki();
  const added = await typeCall(w, {
    change: {
      op: 'add_field',
      type: 'event',
      field: {
        key: 'observed',
        label: 'Observed',
        value: 'recurring',
        about: 'When a festival or market comes round.',
      },
    },
  });
  expect(added.isError).toBe(false);
  const r = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$f', type: 'event', name: 'Feast of Azah' }])
    .refs as Record<string, string>;
  return { w, f: r.$f!, added: added.body.revision as string };
}

const set = (w: WikiService, subject: string, recurring: unknown, extra: Record<string, unknown> = {}) =>
  w.edit(WIKI, AGENT, [
    { op: 'set_fact', ref: '$x', subject, property: 'observed', value: { recurring } as never, ...extra },
  ]);

describe('2c: recurring dates', () => {
  it('reads and writes the three kinds, with a time or a range', () => {
    const w = importTypedWiki();
    const cal = w.calendar(WIKI);
    for (const words of [
      'every year on Azah 16th',
      'every year on Azah 16th, 14:30',
      'every month on the 3rd',
      'every week on Naelia, 08:00–20:00',
      'every week on Hielyth, 08:00:15–20:00',
    ])
      expect(recurringWords(cal, readRecurring(cal, words))).toBe(words);
    expect(readRecurring(cal, 'yearly on azah 16')).toEqual({
      every: 'year',
      month: expect.any(String),
      day: 16,
    });
    expect(recurringWords(cal, readRecurring(cal, 'weekly on Iunas, 6:00 to 9:30'))).toBe(
      'every week on Iunas, 06:00–09:30',
    );
  });

  it('is validated against the calendar', () => {
    const w = importTypedWiki();
    const cal = w.calendar(WIKI);
    expect(() => readRecurring(cal, 'every year on Azah 37th')).toThrow(/Azah has 36 days/);
    expect(() => readRecurring(cal, 'every year on Smarch 3rd')).toThrow(/is not one/);
    expect(() => readRecurring(cal, 'every month on the 51st')).toThrow(/no month has 51 days/);
    expect(() => readRecurring(cal, 'every week on Sunday')).toThrow(/is not one/);
    expect(() => readRecurring(cal, 'every week on Naelia, 30:00', 'Arkona')).toThrow(
      /Arkona’s day has 30 hours \(0–29\)/,
    );
    expect(() => readRecurring(cal, 'every week on Naelia, 12:60')).toThrow(/an hour has 60 minutes/);
  });

  it('a festival kept every year from 3A 91: stored, shown in words, applied by its dates, reverted', async () => {
    const { w, f, added } = await world();
    const from = cleanTextDate(w.calendar(WIKI), '3A 91')!;
    const r = set(w, f, 'every year on Azah 16th', { start: from });
    const uid = (r.refs as Record<string, string>).$x!;
    const view = w.factView(w.store.fact(uid));
    expect(view.value).toMatchObject({
      text: 'every year on Azah 16th',
      recurring: { every: 'year', day: 16 },
    });
    expect(view.start).toBe('3A 91');
    // Refused in the tool's words, in the wiki's name.
    expect(() => set(w, f, 'every week on Naelia, 31:00')).toThrow(/Arkona’s day has 30 hours \(0–29\)/);
    // The same value as parts.
    const again = set(w, f, {
      every: 'week',
      weekday: 2,
      at: { hour: 8, minute: 0 },
      until: { hour: 20, minute: 0 },
    });
    const v2 = w.factView(w.store.fact((again.refs as Record<string, string>).$x!)).value as { text: string };
    expect(v2.text).toBe('every week on Naelia, 08:00–20:00');
    // A text value is refused for a recurring field, and a recurring value for a text one.
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: f, property: 'observed', value: { text: 'Azah 16th' } },
      ]),
    ).toThrow(/holds a recurring value, not a text/);
    w.revert(WIKI, again.revision, OWNER);
    w.revert(WIKI, r.revision, OWNER);
    expect(w.store.fact(uid).deleted).toBe(1);
    // The field goes once nothing uses it.
    w.revert(WIKI, added, OWNER);
  });
});
describe('FB-121: multi-year ceremonies', () => {
  it('keeps only known precision, independently of the dates the fact applies', async () => {
    const { w, f } = await world();
    const cal = w.calendar(WIKI);
    const tools = toolsOf(w);
    tools.set('calendar_date', calendarToolOf(w));
    const start = cleanTextDate(cal, '3A 91')!;
    const lo = cal.yearRange(cal.calendar.parser.parse('3A 91').kcy.start).lo;
    for (const [input, text] of [
      ['every twenty-five years', 'every 25 years'],
      ['every thirteenth year in Azah', 'every 13 years in Azah'],
      ['every 13 years on Azah 18th', 'every 13 years on Azah 18th'],
      ['every 25 years (anchor 3A 91)', 'every 25 years (anchor 3A 91)'],
      ['every 13 years in Azah (anchor 3A 91)', 'every 13 years in Azah (anchor 3A 91)'],
    ] as const) {
      const spec = readRecurring(cal, input);
      expect(recurringWords(cal, spec)).toBe(text);
      expect(readRecurring(cal, text)).toEqual(spec);
      expect(occurrences(cal, spec, lo, lo + cal.perDay * 50000)).toBeNull();
      const result = await call(tools, 'calendar_date', { date: input });
      expect(result.body).toMatchObject({ form: 'recurring', text, recurring: spec });
      const r = set(w, f, input, { start });
      expect(w.factView(w.store.fact(r.refs.$x!)).value).toEqual({ text, recurring: spec });
      w.revert(WIKI, r.revision, OWNER);
    }
    const recurring = { every: 'year', interval: 13, month: 'apr' };
    expect(readRecurring(cal, 'every 13 years in Azah')).toEqual(recurring);
    const written = await call(tools, 'wiki_set_facts', {
      entity: f,
      facts: [{ property: 'observed', value: { recurring } }],
    });
    expect(written.isError, written.text).toBe(false);
  });

  it('counts continuous years across a mid-year Age change and clips ticks to [lo, hi)', () => {
    const cal = new WikiCalendar(1, { ...ARKONA_CALENDAR, secondsInMinute: 60 });
    const y = cal.calendar.parser.parse('4A 1').kcy.start;
    const words = 'every 13 years on Azah 18th (anchor 4A 14), 29:00:01';
    const spec = readRecurring(cal, words);
    expect(recurringWords(cal, spec)).toBe(words);
    expect(spec).toMatchObject({ interval: 13, anchorYear: y + 13 });
    const tick = (year: number) =>
      cal.fromEngine(
        cal.calendar.engine.kcyDayStart(
          year,
          cal.definition.months.findIndex((m) => m.id === 'apr'),
          18,
        )!,
      ) +
      29 * 3600 +
      1;
    const a = tick(y - 13),
      b = tick(y),
      c = tick(y + 13);
    expect(occurrences(cal, spec, a, c)).toEqual([a, b]);
    expect(occurrences(cal, spec, a + 1, c + 1)).toEqual([b, c]);
    expect(occurrences(cal, spec, b, b)).toEqual([]);
    expect(occurrences(cal, spec, b, c + 1, 1)).toBeNull();
    const quarter = readRecurring(cal, 'every 25 years on Azah 18th (anchor 4A 26)');
    expect(occurrences(cal, quarter, cal.yearRange(y).lo, cal.yearRange(y + 25).hi, 2)).toEqual(
      [y, y + 25].map((year) => tick(year) - 29 * 3600 - 1),
    );
  });

  it('skips the missing year zero in both directions', () => {
    const cal = new WikiCalendar(1, ARKONA_CALENDAR);
    const spec = { every: 'year', interval: 13, anchorYear: 1, month: 'jan', day: 1 } as const;
    expect(occurrences(cal, spec, cal.yearRange(-13).lo, cal.yearRange(14).hi)).toEqual(
      [-13, 1, 14].map((year) => cal.yearRange(year).lo),
    );
  });

  it('refuses invalid intervals, partial days, conflicting schedules and uncertain anchors', async () => {
    const { w, f } = await world();
    for (const value of [
      ...[0, -1, 1, 1.5, Number.MAX_SAFE_INTEGER + 1, '13'].map((interval) => ({ every: 'year', interval })),
      { every: 'year', interval: 13, day: 1 },
      { every: 'year', interval: 13, weekday: 1 },
      { every: 'year', month: 'apr', day: 1, anchorYear: 100 },
      { every: 'week', interval: 13, weekday: 1 },
      { every: 'month', day: 1, anchorYear: 100 },
      { every: 'year', interval: 13, anchorYear: 1.5 },
      { every: 'year', interval: 13, anchorYear: 0 },
      'every 0 years',
      'every -2 years',
      'every 2.5 years',
      'every 13 or 25 years',
      'every 13 years on Azah 0',
      'every 13 years on Azah 37',
      'every 13 years in Smarch',
      'every 13 years (anchor 3A 91 - 3A 92)',
      'every 13 years (anchor 91)',
      'every 13 years in Azah, 30:00',
      'every 13 years, 01:00–02:00–03:00',
    ])
      expect(() => set(w, f, value), JSON.stringify(value)).toThrow();
  });
});

describe('FB-121 review: calendar limits', () => {
  it('preserves an Age-only anchor and rejects a day or month outside that Age', () => {
    const cal = new WikiCalendar(1, ARKONA_CALENDAR);
    for (const when of [
      '(anchor 4A 1)',
      'in Azah (anchor 4A 1)',
      'on Azah 17th (anchor 3A 310)',
      'on Azah 18th (anchor 4A 1)',
    ]) {
      const text = 'every 13 years ' + when;
      const spec = readRecurring(cal, text);
      expect(recurringWords(cal, spec)).toBe(text);
      expect(readRecurring(cal, recurringWords(cal, spec))).toEqual(spec);
    }
    for (const when of [
      'on Kumikas 1st (anchor 4A 1)',
      'in Kumikas (anchor 4A 1)',
      'on Azah 18th (anchor 3A 310)',
      'on Azah 17th (anchor 4A 1)',
    ])
      expect(() => readRecurring(cal, 'every 13 years ' + when)).toThrow(/anchor/);
  });

  it('validates the last supported day on calendar_date and text and structured wiki_set_facts writes', async () => {
    const { w, f } = await world();
    const tools = toolsOf(w);
    tools.set('calendar_date', calendarToolOf(w));
    const cal = w.calendar(WIKI);
    const anchorYear = cal.calendar.parser.parse('5A 931').kcy.start;
    const words = 'every 13 years on Surion 17th (anchor 5A 931)';
    const spec = { every: 'year', interval: 13, month: 'aug', day: 17, anchorYear };
    const write = (recurring: unknown) =>
      call(tools, 'wiki_set_facts', { entity: f, facts: [{ property: 'observed', value: { recurring } }] });
    for (const date of [
      words.replace('17th', '18th'),
      words.replace('Surion 17th', 'Frostmoot 1st'),
      words.replace('on Surion 17th', 'in Frostmoot'),
    ]) {
      expect((await call(tools, 'calendar_date', { date })).isError, date).toBe(true);
      expect((await write(date)).isError, date).toBe(true);
    }
    expect((await write({ ...spec, day: 18 })).isError).toBe(true);
    expect((await call(tools, 'calendar_date', { date: words })).body).toMatchObject({
      text: words,
      recurring: spec,
    });
    const r = set(w, f, spec);
    expect(w.factView(w.store.fact(r.refs.$x!)).value).toMatchObject({
      text: words.replace('5A 931', `KCY ${anchorYear}`),
      recurring: spec,
    });
    w.revert(WIKI, r.revision, OWNER);
    expect((await write(words)).isError).toBe(false);
  });

  it('refuses explicit seconds at either endpoint on a minute calendar and places them on a seconds calendar', () => {
    const minute = new WikiCalendar(1, ARKONA_CALENDAR);
    const second = new WikiCalendar(1, { ...ARKONA_CALENDAR, secondsInMinute: 60 });
    const head = 'every 13 years on Kumikas 1st (anchor 3A 91), ';
    for (const time of ['12:00:30', '12:00–13:00:30', '12:00:00–13:00']) {
      expect(() => readRecurring(minute, head + time)).toThrow(/no seconds/);
      expect(recurringWords(second, readRecurring(second, head + time))).toBe(head + time);
    }
    for (const cal of [minute, second]) {
      const spec = readRecurring(cal, head + (cal.perMinute === 1 ? '12:00' : '12:00:30'));
      const { lo, hi } = cal.yearRange(spec.anchorYear!);
      expect(occurrences(cal, spec, lo, hi)).toEqual([
        lo + 720 * cal.perMinute + (cal.perMinute === 1 ? 0 : 30),
      ]);
    }
  });
});

describe('FB-121 anchor identity and calendar cutoffs', () => {
  const cal = new WikiCalendar(1, ARKONA_CALENDAR);
  it('keeps its written label and ticks after an Age abbreviation changes', () => {
    const words = 'every 13 years on Azah 18th (anchor 4A 2)';
    const spec = readRecurring(cal, words);
    const def = cal.definition;
    const renamed = new WikiCalendar(2, {
      ...def,
      positiveEras: def.positiveEras.map((era) =>
        era.id === spec.anchorEra ? { ...era, abbr: 'Fourth' } : era,
      ),
    });
    for (const current of [cal, renamed, cal]) {
      const { lo, hi } = current.yearRange(spec.anchorYear!);
      expect(recurringWords(current, spec)).toBe(words);
      expect(occurrences(current, spec, lo, hi)).toHaveLength(1);
    }
  });
  it('requires both ends of the anchor time range to fit the last day', () => {
    const words = 'every 13 years on Surion 16th (anchor 5A 931), 12:10–12:49';
    const spec = readRecurring(cal, words);
    const start = cal.toEngine(cal.minuteRange(spec.anchorYear!, 'aug', 16, 12, 0).lo);
    for (const end of [9, 10, 30, 48, 49, 50]) {
      const current = new WikiCalendar(2, { ...cal.definition, maxMinutes: start + end });
      const { lo, hi } = current.yearRange(spec.anchorYear!);
      expect(recurringWords(current, spec)).toBe(
        words + (end < 49 ? ' — the current calendar cannot place this schedule' : ''),
      );
      expect(occurrences(current, spec, lo, hi)).toEqual(end < 49 ? null : [cal.fromEngine(start + 10)]);
    }
    expect(recurringWords(cal, spec)).toBe(words);
  });
  it('round trips a legacy numeric anchor without inferring an Age', () => {
    const named = readRecurring(cal, 'every 13 years on Azah 18th (anchor 4A 2)');
    const spec = {
      every: 'year' as const,
      interval: 13,
      month: 'apr',
      day: 18,
      anchorYear: named.anchorYear!,
    };
    const era = named.anchorEra!;
    const moved = new WikiCalendar(2, {
      ...cal.definition,
      ageStarts: { ...cal.ageStarts, [era]: { ...cal.ageStarts[era], year: spec.anchorYear, day: 19 } },
    });
    const words = `every 13 years on Azah 18th (anchor KCY ${spec.anchorYear})`;
    for (const current of [cal, moved, cal]) {
      expect(recurringWords(current, spec)).toBe(words);
      expect(readRecurring(current, words)).toEqual(spec);
      const withEra = { ...spec, anchorEra: era };
      const explicit = words.replace(')', ` in Age ${era})`);
      if (current !== moved) {
        expect(recurringWords(current, withEra)).toBe(explicit);
        expect(readRecurring(current, explicit)).toEqual(withEra);
      }
      const { lo, hi } = current.yearRange(spec.anchorYear);
      expect(occurrences(current, spec, lo, hi)).toHaveLength(1);
    }
  });
});

it.each(['KCY', 'KĆY'])(
  'FB-121 and FB-112 distinguish the original Age %s from a numeric recurrence anchor',
  (abbr) => {
    const base = new WikiCalendar(1, ARKONA_CALENDAR);
    const era = base.calendar.parser.parse('4A 611').era.id;
    const cal = new WikiCalendar(2, {
      ...base.definition,
      positiveEras: base.definition.positiveEras.map((e) => (e.id === era ? { ...e, abbr } : e)),
    });
    const words = `every 13 years on Azah 18th (anchor ${abbr} 611)`;
    const named = readRecurring(cal, words);
    const year = cal.calendar.parser.parse(`${abbr} 611`).kcy.start;
    expect(named).toMatchObject({ anchorEra: era, anchorOrdinal: 611, anchorYear: year });
    const { lo, hi } = cal.yearRange(year);
    expect(occurrences(cal, named, lo, hi)).toEqual([cal.dayRange(year, 'apr', 18).lo]);
    expect(recurringWords(cal, named)).toBe(words);
    const numeric = { every: 'year' as const, interval: 13, month: 'apr', day: 18, anchorYear: year };
    const absolute = words.replace(
      `${abbr} 611`,
      cal.calendar.parser.matchesForm(`KCY ${year}`) ? `KCY=${year}` : `KCY ${year}`,
    );
    expect(recurringWords(cal, numeric)).toBe(absolute);
    expect(readRecurring(cal, absolute)).toEqual(numeric);
    expect(() => readRecurring(cal, words.replace('611', String(year)))).toThrow();
  },
);

it('FB-121: a later occurrence must fit both endpoints inside the active calendar', () => {
  const cal = new WikiCalendar(1, ARKONA_CALENDAR);
  const spec = readRecurring(cal, 'every 13 years on Surion 16th (anchor 5A 918), 12:10–12:49');
  const first = spec.anchorYear!,
    last = first + 13;
  const start = (year: number) => cal.minuteRange(year, 'aug', 16, 12, 10).lo;
  const cutoff = cal.toEngine(cal.minuteRange(last, 'aug', 16, 12, 30).lo);
  const clipped = new WikiCalendar(2, { ...cal.definition, maxMinutes: cutoff });
  for (const current of [cal, clipped, cal]) {
    const ticks = occurrences(current, spec, start(first), current.yearRange(last).hi);
    expect(ticks).toEqual(current === clipped ? [start(first)] : [start(first), start(last)]);
  }
  // Only the tick start must lie inside the requested view.
  expect(occurrences(cal, spec, start(last), start(last) + 1)).toEqual([start(last)]);
});
