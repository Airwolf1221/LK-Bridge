/**
 * TOOL-5b (issue #401): the once-only pass `enrichment-handout-edits-marked` runs after the bridge is listening, so it
 * keeps PERF-5's rule (issue #398): no turn of the event loop over 200 ms. On the fixture world at three times Arkona's
 * estimated size (50,000 revisions), with 2,000 recorded handouts made for it, each held across about 25 revisions by
 * its holder, one of which touches the page held:
 *
 * - the reading: no turn of the loop over 200 ms (its time per handout is reported);
 * - the marking, one transaction: under 200 ms.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runHandoutEditsMarked } from '../../../src/wiki/enrichment-handout-edits.js';
import { WikiService } from '../../../src/wiki/service.js';
import { SLICE_LIMIT_MS } from '../../../src/wiki/sliced-write.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

const source = inject('wikiPerfWorld');
const HANDOUTS = 2_000;
const WINDOW = 25;

let dir: string;
let w: WikiService;
const lines: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-tool5b-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  // The busiest writer's revisions that touch a page, in the order applied: each one's page handed out to that writer
  // just before it, and recorded WINDOW of the writer's revisions later.
  const writer = w.db
    .prepare<[], { author: string }>(
      `SELECT author FROM revisions WHERE application_seq IS NOT NULL AND applied_at IS NOT NULL
        GROUP BY author ORDER BY count(*) DESC LIMIT 1`,
    )
    .get()!.author;
  const revs = w.db
    .prepare<[string], { seq: number; at: number; page: number; type: string; wiki: number }>(
      `SELECT r.application_seq seq,r.applied_at at,e.id page,e.type_key type,e.wiki_id wiki FROM revisions r
         JOIN revision_entities x ON x.revision_id=r.id JOIN entities e ON e.id=x.person_id
        WHERE r.author=? AND r.application_seq IS NOT NULL AND r.applied_at IS NOT NULL AND r.mixed_authorship=0
          AND e.deleted=0 AND e.person_id IS NULL
        GROUP BY r.id ORDER BY r.application_seq`,
    )
    .all(writer);
  expect(revs.length).toBeGreaterThan(HANDOUTS + WINDOW);
  const step = Math.floor((revs.length - WINDOW) / HANDOUTS);
  const versions = w.db.prepare<[number, string], { c: number; f: number }>(
    'SELECT checklist_version c,fields_version f FROM enrichment_types WHERE wiki_id=? AND type_key=?',
  );
  const hand = w.db.prepare(
    `INSERT INTO enrichment_handed(token,entity_id,author,principal_id,expires,application_seq,type_key,checklist_version,
       fields_version,flag_id,state,recorded_at,outcome) VALUES (?,?,?,NULL,0,?,?,?,?,0,'recorded',?,'enriched')`,
  );
  const enriched = w.db.prepare(
    `INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,author,recorded_at,
       outcome,revisions,handout_token) VALUES (?,?,?,?,?,?,?,'enriched','[]',?)`,
  );
  w.db.transaction(() => {
    for (let i = 0; i < HANDOUTS; i++) {
      const r = revs[i * step]!;
      const end = revs[i * step + WINDOW]!;
      const v = versions.get(r.wiki, r.type) ?? { c: 1, f: 1 };
      const token = `tool5b-perf-${i}`;
      hand.run(token, r.page, writer, r.seq - 1, r.type, v.c, v.f, end.at);
      enriched.run(r.page, r.seq - 1, r.type, v.c, v.f, writer, end.at, token);
    }
  })();
  lines.push(`${HANDOUTS} handouts to ${writer}, each held across about ${WINDOW} of its revisions.`);
});

afterAll(() => {
  w?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (TOOL-5b: the handout edits pass)',
    [`Budget multiplier ${MULTIPLIER}.`, ...lines].join('\n'),
  );
});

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

describe('TOOL-5b: the handout edits pass after the bridge is listening', () => {
  it('TOOL-5b gives the loop a turn at least every 200 ms, and marks in one transaction under 200 ms', async () => {
    const t = performance.now();
    const { out, gaps } = await loopGaps(() => runHandoutEditsMarked(w));
    const ms = performance.now() - t;
    const c = out!;
    expect(c.handouts).toBe(HANDOUTS);
    expect(c.marked).toBeGreaterThan(0);
    record({
      name: 'TOOL-5b: event-loop gaps during the pass',
      unit: 'ms',
      ...stats(gaps),
      budget: SLICE_LIMIT_MS,
    });
    record({
      name: 'TOOL-5b: the marking transaction',
      unit: 'ms',
      ...stats([c.writeMs]),
      budget: SLICE_LIMIT_MS,
    });
    record({ name: 'TOOL-5b: the pass, per handout', unit: 'ms', ...stats([ms / HANDOUTS]), budget: null });
    lines.push(
      `The pass: ${c.considered} revisions considered, ${c.marked} marked, ${(ms / 1000).toFixed(1)} s (${c.readMs} ms reading, ${c.writeMs} ms marking); the longest turn ${Math.max(...gaps).toFixed(0)} ms.`,
    );
    expect(Math.max(...gaps), 'the longest turn of the pass').toBeLessThan(SLICE_LIMIT_MS * MULTIPLIER);
    expect(c.writeMs, 'the marking transaction').toBeLessThan(SLICE_LIMIT_MS * MULTIPLIER);
  });
});
