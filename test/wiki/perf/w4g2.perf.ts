/**
 * W4g.2 (ADR 0137, the owner's decision 6): time to the second, on the fixture world at three times Arkona's estimated
 * size. The once-only pass gives a calendar without seconds 60 a minute and recalculates every position: measured from
 * a world put back to minutes first (itself a calendar change, reported), all inside a transaction that is rolled
 * back, so the world is left as it was for the budget files after this one. Budget: two minutes for the pass (a
 * start-up pass, once); its time is the deploy's estimate for Arkona (a third of the world's).
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { CALENDAR_SECONDS, runUpgrades } from '../../../src/wiki/upgrades.js';
import { MULTIPLIER, record, summarise } from './results.js';

const path = inject('wikiPerfWorld');
const WIKI = 'arkona';

let w: WikiService;
beforeAll(() => {
  w = WikiService.open(path);
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (W4g.2: time to the second)', `Budget multiplier ${MULTIPLIER}.`);
});

describe('time to the second (W4g.2)', () => {
  it('recalculating every position in seconds: under two minutes', () => {
    const dated = w.db
      .prepare<[], { n: number }>(
        'SELECT COUNT(*) AS n FROM facts WHERE deleted = 0 AND (start_date IS NOT NULL OR end_date IS NOT NULL OR value_date IS NOT NULL)',
      )
      .get()!.n;
    w.db.exec('BEGIN');
    try {
      const cal = w.calendar(WIKI);
      let t = performance.now();
      const back = w.setCalendar(
        WIKI,
        { ...cal.definition, ageStarts: cal.ageStarts, secondsInMinute: 1 },
        'perf',
      );
      const backMs = performance.now() - t;
      w.db.exec(`DELETE FROM wiki_upgrades WHERE name = '${CALENDAR_SECONDS.name}'`);
      t = performance.now();
      const counts = runUpgrades(w, [CALENDAR_SECONDS])[0]!.counts;
      const ms = performance.now() - t;
      console.log(
        `Dated facts: ${dated}. Back to minutes: ${back.recalculated} positions in ${(backMs / 1000).toFixed(1)} s. ` +
          `The pass: ${JSON.stringify(counts)} in ${(ms / 1000).toFixed(1)} s.`,
      );
      record({
        name: 'the seconds pass (every position)',
        unit: 'ms',
        p50: ms,
        p95: ms,
        max: ms,
        n: 1,
        budget: 120_000,
      });
      expect(counts.wikis).toBe(1);
      expect(counts.questions).toBe(0);
      expect(ms).toBeLessThanOrEqual(120_000 * MULTIPLIER);
    } finally {
      w.db.exec('ROLLBACK');
    }
  });
});
