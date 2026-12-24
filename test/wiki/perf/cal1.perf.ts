/**
 * CAL-1 (ADR 0163, the owner's decision of 23 December 2026): Highsun and Redfall given thirty days, on the fixture world
 * at three times Arkona's estimated size. The once-only pass recalculates every position, checks every dated fact's
 * words in both calendars, and reads every passage and text fact for the list of text to check. It runs as a start runs
 * it (its own transaction, no savepoint around it), on a copy of the world, so the world is left as it was for the
 * budget files after this one. Budget: ten seconds, as for every start-up pass; its time is the deploy's estimate for
 * Arkona (a third of the world's).
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { runUpgrades } from '../../../src/wiki/upgrades.js';
import { KUMIKAN_768_DAY_YEAR } from '../../../src/wiki/kumikan-year.js';
import { MULTIPLIER, record, summarise } from './results.js';

const BUDGET = 10_000;

let w: WikiService;
let dir: string;
const lines: string[] = [];
beforeAll(() => {
  const source = inject('wikiPerfWorld');
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-cal1-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path);
});
afterAll(() => {
  w?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (CAL-1: a 768-day year)',
    [`Budget multiplier ${MULTIPLIER}.`, ...lines].join('\n'),
  );
});

describe('a 768-day year (CAL-1)', () => {
  it('recalculating every position, checking every date’s words and listing the text to check: under ten seconds', () => {
    const n = (sql: string) => w.db.prepare<[], { n: number }>(sql).get()!.n;
    const dated = n(
      'SELECT COUNT(*) AS n FROM facts WHERE deleted = 0 AND (start_date IS NOT NULL OR end_date IS NOT NULL OR value_date IS NOT NULL)',
    );
    const passages = n('SELECT COUNT(*) AS n FROM blocks WHERE deleted = 0');
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(KUMIKAN_768_DAY_YEAR.name);
    const t = performance.now();
    const counts = runUpgrades(w, [KUMIKAN_768_DAY_YEAR])[0]!.counts;
    const ms = performance.now() - t;
    const listed = (k: string): string => {
      const v = counts[k];
      return String(Array.isArray(v) ? v.length : (v ?? ''));
    };
    const line =
      `Dated facts: ${dated}; passages: ${passages}. The pass: wikis ${listed('wikis')}, recalculated ${listed('recalculated')}, ` +
      `questions ${listed('questions')}; counted ${listed('counted')}, weekday ${listed('weekday')}, year ${listed('year')}, ` +
      `look ${listed('look')} of ${listed('lookTotal')}; in ${(ms / 1000).toFixed(1)} s.`;
    console.log(line);
    lines.push(line);
    record({
      name: 'the 768-day year pass (every position)',
      unit: 'ms',
      p50: ms,
      p95: ms,
      max: ms,
      n: 1,
      budget: BUDGET,
    });
    expect(counts.wikis).toBe(1);
    expect(counts.questions).toBe(0);
    expect(ms).toBeLessThanOrEqual(BUDGET * MULTIPLIER);
  });
});
