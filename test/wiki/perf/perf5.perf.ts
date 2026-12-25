/**
 * PERF-5 (issue #398): a large revision, a pass that writes after the bridge is listening, and the enrichment rebuild
 * after the start-up passes, on the fixture world at three times Arkona's estimated size with its history (9,000 events,
 * 95,000 facts, 50,000 revisions).
 *
 * On the deploy of 25 December 2026 the once-only pass `event-titles-undated` wrote one revision of 1,577 renames in 62 s
 * (about 40 ms an operation), so `/healthz` went unanswered and the deploy reported failure. Each rename undated an
 * event's title, a correction whose loose ends asked SQLite for the facts of the event or naming it with an `OR` that
 * walked every live fact; the same-event check asked the date index for thousands of rows per event. Measured on this
 * world before the fix: 159 s for 1,500 renames (106 ms an operation). Budgets:
 *
 * - a revision of 20 event renames: under 200 ms;
 * - a revision of 1,500 event renames: under 1,500 ms (1 ms an operation; measured about 0.55 to 0.75);
 * - a pass written in slices (src/wiki/sliced-write.ts) of 1,500 renames: no revision holds the loop for 200 ms, and
 *   `/healthz` answers within 1 s throughout;
 * - the enrichment due-state rebuild over every page, with tens of thousands of open checks: no turn of the loop over
 *   200 ms (its time per page is reported).
 *
 * Each event's title is first given a start, as the live events' were before FB-144, so each rename is the correction the
 * live pass made.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { dueIndex } from '../../../src/wiki/enrichment-due.js';
import { WikiService } from '../../../src/wiki/service.js';
import { SLICE_LIMIT_MS, writeInSlices } from '../../../src/wiki/sliced-write.js';
import { startAdminStack } from '../../admin/helpers.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const PASS_AUTHOR = 'bridge (perf-5)';
const SMALL_BUDGET = 200;
const LARGE = 1_500;
const LARGE_BUDGET = 1_500;
const HEALTH_BUDGET = 1_000;
const WARM = 20;

let dir: string;
let w: WikiService;
let events: { uid: string; name: string }[] = [];
const lines: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-perf5-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  // Events with one name, their titles dated (as the live ones were): the first date of the world's events.
  const rows = w.db
    .prepare<[], { id: number; uid: string; fact: number; name: string }>(
      `SELECT e.id, e.uid, f.id AS fact, f.value_text AS name FROM entities e
         JOIN facts f ON f.subject_id = e.id AND f.property = 'name' AND f.deleted = 0
        WHERE e.type_key = 'event' AND e.deleted = 0 GROUP BY e.id HAVING count(*) = 1 ORDER BY e.id
        LIMIT ${WARM + 20 + 2 * LARGE}`,
    )
    .all();
  expect(rows.length).toBe(WARM + 20 + 2 * LARGE);
  const dated = w.db
    .prepare<[], { d: string; lo: number; hi: number }>(
      `SELECT value_date AS d, value_lo AS lo, value_hi AS hi FROM facts
        WHERE property = 'date' AND deleted = 0 AND json_extract(value_date, '$.kind') = 'exact' LIMIT 1`,
    )
    .get()!;
  const date = w.db.prepare('UPDATE facts SET start_date = ?, start_lo = ?, start_hi = ? WHERE id = ?');
  w.db.transaction(() => {
    for (const r of rows) date.run(dated.d, dated.lo, dated.hi, r.fact);
  })();
  events = rows.map((r) => ({ uid: r.uid, name: r.name }));
});

afterAll(() => {
  w?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (PERF-5: large revisions, passes after start-up, the enrichment rebuild)',
    [`Budget multiplier ${MULTIPLIER}.`, ...lines].join('\n'),
  );
});

const renames = (xs: readonly { uid: string; name: string }[]) =>
  xs.map((e) => ({ op: 'rename_entity', entity: e.uid, name: e.name }));

/** The gaps between turns of the event loop while `run` runs (ms). */
async function loopGaps<T>(run: () => Promise<T>): Promise<{ out: T; gaps: number[] }> {
  const gaps: number[] = [];
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    gaps.push(now - last);
    last = now;
  }, 1);
  try {
    const out = await run();
    gaps.push(performance.now() - last);
    return { out, gaps };
  } finally {
    clearInterval(timer);
  }
}

describe('PERF-5: a revision of many event renames', () => {
  it('PERF-5 20 renames under 200 ms, 1,500 under 1.5 s', () => {
    // One revision first, unmeasured, so the world's pages are read in (as on a bridge that has been running).
    w.edit(WIKI, { author: 'mcp:perf/writer', summary: 'PERF-5: warm' }, renames(events.slice(0, WARM)));
    const t0 = performance.now();
    const small = w.edit(
      WIKI,
      { author: 'mcp:perf/writer', summary: 'PERF-5: 20' },
      renames(events.slice(WARM, 20 + WARM)),
    );
    const smallMs = performance.now() - t0;
    expect(small.changes).toBeGreaterThanOrEqual(20);
    const t1 = performance.now();
    const large = w.edit(
      WIKI,
      { author: 'mcp:perf/writer', summary: 'PERF-5: 1,500' },
      renames(events.slice(20 + WARM, 20 + WARM + LARGE)),
    );
    const largeMs = performance.now() - t1;
    expect(large.changes).toBeGreaterThanOrEqual(LARGE);
    record({
      name: 'PERF-5: a revision of 20 event renames',
      unit: 'ms',
      ...stats([smallMs]),
      budget: SMALL_BUDGET,
    });
    record({
      name: 'PERF-5: a revision of 1,500 event renames',
      unit: 'ms',
      ...stats([largeMs]),
      budget: LARGE_BUDGET,
    });
    lines.push(
      `20 renames: ${smallMs.toFixed(0)} ms. 1,500 renames: ${largeMs.toFixed(0)} ms (${(largeMs / LARGE).toFixed(2)} ms an operation).`,
    );
    expect(smallMs, `20 renames: ${smallMs.toFixed(0)} ms`).toBeLessThan(SMALL_BUDGET * MULTIPLIER);
    expect(largeMs, `1,500 renames: ${largeMs.toFixed(0)} ms`).toBeLessThan(LARGE_BUDGET * MULTIPLIER);
  });
});

describe('PERF-5: a pass written in slices after the bridge is listening', () => {
  it('PERF-5 /healthz answers within 1 s throughout a pass writing 1,500 records', async () => {
    const stack = await startAdminStack();
    try {
      const waits: number[] = [];
      let writing = true;
      const poll = (async () => {
        while (writing) {
          const t = performance.now();
          const r = await fetch(`${stack.base}/healthz`, { signal: AbortSignal.timeout(5_000) });
          expect(r.status).toBe(200);
          waits.push(performance.now() - t);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      })();
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { out: r, gaps } = await loopGaps(() =>
        writeInSlices(
          w,
          WIKI,
          PASS_AUTHOR,
          (part) => `PERF-5: event titles (part ${part})`,
          renames(events.slice(20 + WARM + LARGE)),
        ),
      );
      writing = false;
      await poll;
      expect(r).toMatchObject({ written: LARGE, stopped: false });
      record({
        name: 'PERF-5: /healthz while a pass writes 1,500 records',
        unit: 'ms',
        ...stats(waits),
        budget: HEALTH_BUDGET,
      });
      record({
        name: 'PERF-5: the longest revision of the sliced pass',
        unit: 'ms',
        ...stats([r.longestMs]),
        budget: SLICE_LIMIT_MS,
      });
      record({
        name: 'PERF-5: event-loop gaps during the sliced pass',
        unit: 'ms',
        ...stats(gaps),
        budget: null,
      });
      lines.push(
        `The sliced pass: ${r.revisions.length} revisions, ${r.writeMs} ms writing, the longest ${r.longestMs} ms; /healthz answered ${waits.length} times, the slowest in ${Math.max(...waits).toFixed(0)} ms.`,
      );
      expect(waits.length).toBeGreaterThan(5);
      expect(Math.max(...waits), 'the slowest /healthz').toBeLessThan(HEALTH_BUDGET);
      expect(r.longestMs, 'the longest revision').toBeLessThan(SLICE_LIMIT_MS * MULTIPLIER);
    } finally {
      await stack.close();
    }
  });
});

describe('PERF-5: the enrichment due-state rebuild after the passes', () => {
  it('PERF-5 the rebuild gives the loop a turn at least every 200 ms, and its time per page', async () => {
    // Every page enriched some way back, so the renames above (and the history since) leave open checks.
    w.db
      .exec(`INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,outcome,revisions)
      SELECT e.id,(SELECT max(application_seq) FROM revisions)-20000,e.type_key,v.checklist_version,v.fields_version,'fixture',1,'enriched','[]'
        FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
       WHERE e.deleted=0 AND e.person_id IS NULL;
      UPDATE enrichment_check_start SET seq=(SELECT max(application_seq) FROM revisions)-20000;`);
    const logged: Record<string, number>[] = [];
    const log = {
      info: (o: object) => logged.push(o as Record<string, number>),
      warn: (o: object) => logged.push(o as Record<string, number>),
    };
    const t = performance.now();
    const { gaps } = await loopGaps(() => dueIndex(w).rebuild(log));
    const ms = performance.now() - t;
    const done = logged.find((o) => 'pages' in o)!;
    expect(done).toBeDefined();
    const perPage = ms / done.pages!;
    record({
      name: 'PERF-5: event-loop gaps during the enrichment rebuild',
      unit: 'ms',
      ...stats(gaps),
      budget: SLICE_LIMIT_MS,
    });
    record({
      name: 'PERF-5: the enrichment rebuild, per page',
      unit: 'ms',
      ...stats([perPage]),
      budget: null,
    });
    lines.push(
      `The enrichment rebuild: ${done.pages} pages, ${done.openChecks} open checks, ${(ms / 1000).toFixed(1)} s (${perPage.toFixed(2)} ms a page); the longest turn ${Math.max(...gaps).toFixed(0)} ms.`,
    );
    expect(done.openChecks).toBeGreaterThan(10_000);
    expect(Math.max(...gaps), 'the longest turn of the rebuild').toBeLessThan(SLICE_LIMIT_MS * MULTIPLIER);
    await dueIndex(w).close();
  });
});
