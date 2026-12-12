/**
 * W1 (ADR 0104): helpers for the wiki's tests. Every test builds its own in-memory wiki over Arkona's calendar as
 * LegendKeeper defines it (test/fixtures/calendar/oracle.json): no LegendKeeper, no bridge database.
 */
import { readFileSync } from 'node:fs';
import { seededRandom } from '../../src/wiki/ids.js';
import { WikiService } from '../../src/wiki/service.js';

export const ARKONA_CALENDAR = (
  JSON.parse(readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8')) as {
    calendar: Record<string, unknown>;
  }
).calendar;

export const WIKI = 'arkona';

/** A fresh wiki in memory, with a fixed clock and seeded uids (deterministic). */
export function freshWiki(seed = 1): WikiService {
  let t = Date.UTC(2026, 11, 12);
  const svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(seed) });
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  return svc;
}

/** A day of a KCY year, by month id (`jan` is Kumikas, `feb` Isar, …). */
export const day = (year: number, month: string, d: number) => ({
  kind: 'exact' as const,
  year,
  month,
  day: d,
});
export const yearOf = (year: number) => ({ kind: 'year' as const, year });
export const at = (event: string) => ({ kind: 'event' as const, event });
