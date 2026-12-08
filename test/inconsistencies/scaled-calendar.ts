/**
 * I1.2 (ADR 0096, part 6): the oracle calendar (Arkona's Kumikan Epochal) with its ages moved so that they run where
 * the owner's brief counts them: 1A to KCY 50,000, 2A from KCY 50,000 to 124,999, 3A 1 = KCY 124,999. The months, the
 * years and every age's length past 2A are the oracle's own; only where 2A and the later ages start moves.
 */
import { readFileSync } from 'node:fs';
import { createCalendar, type Calendar } from '../../src/calendar/index.js';

const ORACLE = JSON.parse(
  readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8'),
) as { calendar: { positiveEras: { abbr: string; startsAt: number }[]; maxMinutes: number } };

/** One ordinary year of the oracle, in minutes. */
const YEAR = 1_288_800;

export function scaledCalendarDefinition(): Record<string, unknown> {
  const def = structuredClone(ORACLE.calendar);
  for (const p of def.positiveEras) {
    if (p.abbr === '2A') p.startsAt -= 450_000 * YEAR;
    else if (p.abbr !== '1A') p.startsAt -= 1_125_000 * YEAR;
  }
  def.maxMinutes -= 1_125_000 * YEAR;
  return def as unknown as Record<string, unknown>;
}

export const SCALED: Calendar = createCalendar(scaledCalendarDefinition());
