/**
 * W4e (ADR 0132): retiring a document, at the 95th percentile on the fixture world at three times Arkona's estimated
 * size, through the service's edit (an agent's revision, the live checks on):
 *
 * - retiring the world's largest document (the long chronology, thousands of blocks): under the 300 ms budget for an
 *   edit. Each retirement is made inside a transaction that is rolled back, so the world is left as it was for the
 *   budget files after this one.
 *
 * Its preview is measured too, and reported without a budget.
 */
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

const path = inject('wikiPerfWorld');
const WIKI = 'arkona';
const AGENT = { author: 'mcp:perf/writer' };

let w: WikiService;
beforeAll(() => {
  w = WikiService.open(path, { liveChecks: true });
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (W4e: retiring a document)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

describe('retiring a document (W4e)', () => {
  it('retiring the largest document: under 300 ms', () => {
    const largest = w.db
      .prepare<[], { uid: string; n: number }>(
        `SELECT d.uid, COUNT(*) AS n FROM documents d JOIN blocks b ON b.document_id = d.id AND b.deleted = 0
          WHERE d.deleted = 0 AND d.entity_id IS NOT NULL GROUP BY d.id ORDER BY n DESC LIMIT 1`,
      )
      .get()!;
    expect(largest.n).toBeGreaterThan(1000);
    console.log(`The largest document: ${largest.uid}, ${largest.n} blocks.`);
    // Links to it would refuse a retirement without a redirect: the entity itself is given, as an agent would.
    const owner = w.db
      .prepare<[string], { uid: string }>(
        'SELECT e.uid FROM documents d JOIN entities e ON e.id = d.entity_id WHERE d.uid = ?',
      )
      .get(largest.uid)!.uid;
    const op = { op: 'retire_document', document: largest.uid, redirect: owner };
    const retired: number[] = [];
    const previewed: number[] = [];
    for (let i = 0; i < 60; i++) {
      let t = performance.now();
      w.retirePreview(WIKI, { document: largest.uid, redirect: owner });
      const p = performance.now() - t;
      w.db.exec('BEGIN');
      try {
        t = performance.now();
        w.edit(WIKI, AGENT, [op]);
        const ms = performance.now() - t;
        if (i >= 10) {
          retired.push(ms);
          previewed.push(p);
        }
      } finally {
        w.db.exec('ROLLBACK');
      }
    }
    expect(w.store.document(largest.uid).deleted).toBe(0);
    budget('W4e retiring the largest document', retired, 300);
    budget('W4e the retirement’s preview', previewed, null);
  });
});
