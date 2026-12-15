/**
 * OPS (ADR 0123 amendment): the nightly sweep's `next`, at the 95th percentile on the fixture world at three times
 * Arkona's estimated size, through the function `wiki_sweep next` calls (`Sweeps.next`):
 *
 * - `next` (five entities, in a run that goes on handing them out, as a night's agent asks): under 100 ms. On the live
 *   wiki it held the event loop for about 45 s a call, because the latest revision of every candidate entity was read by
 *   scanning the facts and blocks tables (the partial indexes leave out deleted rows, which the subqueries must count).
 *
 * `record` (one review, which reads the same latest revision for its entity) is measured too, and reported without a
 * budget.
 *
 * - The Wiki review page's open findings (`GET /api/admin/wiki/findings`, a page of 50, newest first) with 50,000
 *   findings in the world, 40,000 of them open: under 50 ms. It took 2.1 s once on the live wiki, reading and sorting
 *   every open finding's row for a page of them; the rebuilt Review page reloads it on every event.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { Sweeps } from '../../../src/wiki/sweep.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

const path = inject('wikiPerfWorld');
const WIKI = 'arkona';

let w: WikiService;
beforeAll(() => {
  w = WikiService.open(path);
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (the nightly sweep)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

describe('the nightly sweep', () => {
  it('wiki_sweep next (five entities): under 100 ms; record measured', () => {
    const s = new Sweeps(w, WIKI);
    const calls = Number(process.env.WIKI_PERF_SWEEP_CALLS ?? '40');
    const nexts: number[] = [];
    const records: number[] = [];
    let run: string | undefined;
    for (let i = 0; i < calls; i++) {
      let t = performance.now();
      const r = s.next({ ...(run ? { run } : {}), limit: 5, cap: 1_000_000 });
      nexts.push(performance.now() - t);
      run = r.run;
      const first = r.entities[0];
      expect(first, 'an entity handed out').toBeDefined();
      t = performance.now();
      s.record({ run, entity: first!.entity, outcome: 'clean' });
      records.push(performance.now() - t);
    }
    budget('Sweep next (5 entities)', nexts, 100);
    budget('Sweep record (one review)', records, null);
  });
});

describe('the open findings', () => {
  it('a page of the open findings, newest first, among 50,000: under 50 ms', () => {
    const wid = w.wiki(WIKI).id;
    const have = (w.db.prepare('SELECT COUNT(*) AS n FROM findings').get() as { n: number }).n;
    const ins = w.db.prepare(
      `INSERT INTO findings (uid, wiki_id, kind, key, text, details, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    w.db.transaction(() => {
      for (let i = have; i < 50_000; i++)
        ins.run(
          `i_perf${String(i).padStart(12, '0')}`,
          wid,
          i % 3 ? 'unlinked_name' : 'prose',
          `perf:${i}`,
          `A name left unlinked in a passage: “Somebody ${i}”, said in words for the owner.`,
          JSON.stringify({ words: 'x'.repeat(400), i }),
          i % 5 ? 'open' : 'resolved',
          1_700_000_000_000 + i,
        );
    })();
    const xs: number[] = [];
    for (let i = 0; i < 60; i++) {
      const t = performance.now();
      const r = w.findings(WIKI, { limit: 50, ...(i % 2 ? { offset: 50 } : {}) });
      xs.push(performance.now() - t);
      expect(r.findings).toHaveLength(50);
    }
    budget('Open findings (a page of 50 among 50,000)', xs, 50);
  });
});
