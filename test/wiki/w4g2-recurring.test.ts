/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W4g.2 part 2c (ADR 0138; the owner's decision 5 of 16 December 2026, FB-013 and FB-010): recurring dates, a value
 * kind of their own. Every year on a month and day, every month on a day, every week on a weekday (of eight); with a
 * time or a range of times; validated against the calendar; the fact's own dates say when it applies.
 */
import { describe, expect, it } from 'vitest';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { readRecurring, recurringWords } from '../../src/wiki/recurring.js';
import type { WikiService } from '../../src/wiki/service.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { typeCall } from './w4g2-helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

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
