/**
 * PERF-4 (issue #279, part 1): the wiki's date reading (`cleanTextDate`, `textPoint`, `textDate`, and the canon
 * check's refusals) shares one reader per calendar engine instead of making one, and compiling every pattern, for
 * every date it reads. The cases are the owner's 330 real LegendKeeper dates (the calendar oracle) and the two date
 * styles' examples; each is read with the shared reader and checked against a reader made afresh.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DateParser, parserFor, sharedReadersBuilt } from '../../src/calendar/parse.js';
import { WikiCalendar } from '../../src/wiki/dates.js';
import { cleanTextDate, textDate, textPoint } from '../../src/wiki/written-dates.js';
import { ARKONA_CALENDAR } from './helpers.js';

const oracle = JSON.parse(
  readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8'),
) as { calendar: unknown; events: { formattedStart: string }[] };

const CASES = [
  ...oracle.events.map((e) => e.formattedStart),
  'Kumikas 1st, AA 1988119',
  'Kumikas 1st, AA 1,988,119',
  'Isar 17th, 1A 8,501',
  'Zahras 1A 8501',
  'AA 1,988,119',
  '4A 881 - 4A 900',
  'Jehet 11th - 18th, 4A 424',
  'Camue 51st, 4A 2',
  'mortal, before the Fall',
  'Unknown',
];

/** Everything the wiki's readers give for a text, errors included. */
function readAll(cal: WikiCalendar, text: string): unknown {
  let parsed: unknown;
  try {
    const d = parserFor(cal.calendar.engine).parse(text);
    parsed = [d.start, d.end, d.form, d.detail];
  } catch (e) {
    parsed = String(e);
  }
  return { parsed, clean: cleanTextDate(cal, text), point: textPoint(cal, text), date: textDate(cal, text) };
}

/** The same, read by a reader made afresh for each text (what the wiki did before). */
function expected(cal: WikiCalendar, text: string): unknown {
  const fresh = new DateParser(cal.calendar.engine);
  let parsed: unknown;
  try {
    const d = fresh.parse(text);
    parsed = [d.start, d.end, d.form, d.detail];
  } catch (e) {
    parsed = String(e);
  }
  return parsed;
}

describe('PERF-4: one date reader per calendar', () => {
  it('PERF-4 the same dates are read with one shared reader', () => {
    const calendars = [new WikiCalendar(1, oracle.calendar), new WikiCalendar(1, ARKONA_CALENDAR)];
    // Each calendar's engine has its own reader, and asking again gives the same one.
    const [a, b] = calendars.map((c) => parserFor(c.calendar.engine));
    expect(a).not.toBe(b);
    expect(parserFor(calendars[0]!.calendar.engine)).toBe(a);
    expect(calendars[0]!.calendar.parser).toBe(a);

    const before = sharedReadersBuilt();
    const first = new Map<string, unknown>();
    // Two calendars in turn, every case forwards; then backwards with the calendars the other way round.
    for (const cal of calendars)
      for (const text of CASES) {
        const r = readAll(cal, text);
        expect((r as { parsed: unknown }).parsed).toEqual(expected(cal, text));
        first.set(`${calendars.indexOf(cal)}:${text}`, r);
      }
    for (const cal of [...calendars].reverse())
      for (const text of [...CASES].reverse())
        expect(readAll(cal, text), text).toEqual(first.get(`${calendars.indexOf(cal)}:${text}`));
    // Over 1,300 dates read, and no reader made: each calendar's was made with it.
    expect(sharedReadersBuilt()).toBe(before);

    // A changed calendar is a new engine, and gets a reader of its own.
    const changed = new WikiCalendar(2, ARKONA_CALENDAR);
    expect(parserFor(changed.calendar.engine)).not.toBe(b);
    expect(sharedReadersBuilt()).toBeGreaterThan(before);
  });
});
