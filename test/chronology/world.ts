/**
 * The oracle calendar (Kumikan Epochal, v2 D1, ADR 0038) the calendar tests read dates against. W7a.5 (ADR 0145): the
 * chronology world that built a Universal Chronology on the mock LegendKeeper went with the chronology sync; its
 * calendar stays.
 */
import { readFileSync } from 'node:fs';
import { createCalendar } from '../../src/calendar/index.js';

type Obj = Record<string, unknown>;

export const ORACLE = JSON.parse(
  readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8'),
) as {
  calendar: Obj;
  events: Obj[];
};
export const CAL = createCalendar(ORACLE.calendar);
