/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- tool results and LK blocks are untyped JSON */
/**
 * v3 F14 (ADR 0084): the cost. On a fixture of 150 pages holding 400 fixable mentions: discovery (the map and the
 * prose check) takes no LegendKeeper request; the fixes, one job per page through chronology_prose_fix, take the
 * requests recorded here (ADR 0084 quotes them).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { C } from '../consistency/world.js';
import { f14World, ownerClient, PROJECT, t, para, type F14World } from './world.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 600_000 });

const N = 150;
const pageId = (i: number) => `cost${String(i).padStart(4, '0')}`;
let w: F14World;
let discovery = 0;
beforeAll(async () => {
  w = await f14World({
    seed: (world) => {
      for (let i = 0; i < N; i++)
        world.repo.seed({
          id: pageId(i),
          name: `[BSRC] Cost Page ${i}`,
          parentId: C.humans,
          referenceType: 'General Source',
          tags: ['CANON'],
        });
    },
  });
  // 100 pages with three mentions (two blocks), 50 with two (two blocks): 400 fixable mentions.
  for (let i = 0; i < N; i++)
    w.setBody(pageId(i), [
      para(`c${i}a`, t(`The gate was raised on Camue 1st, 4A 100 (1,250,407 KCY) by page ${i}.`)),
      para(
        `c${i}b`,
        t(i < 100 ? `In 4A 400 the walls of page ${i} were rebuilt.` : `Nothing else on page ${i}.`),
      ),
    ]);
  w.rebuildTree();
  const { before } = await w.migrate();
  const n0 = w.mockCalls();
  await ownerClient(w).post('/chronology/migration-map', {
    confirm: true,
    project: PROJECT,
    snapshotId: before,
  });
  await w.stack.runtime.audits.run(PROJECT, 'manual');
  discovery = w.mockCalls() - n0;
});
afterAll(async () => {
  await w?.close();
});

describe('the cost of the clean-up', () => {
  it('discovery takes no request; 400 fixes on 150 pages take one job per page', async () => {
    expect(discovery).toBe(0);
    const fixable = w.stack.runtime.audits.store.list(PROJECT, {
      code: ['chronology_prose_kcy', 'chronology_prose_old_date'],
      page: 'Cost Page',
      state: 'open',
      limit: 1000,
    }).findings;
    expect(fixable.length).toBe(400);
    const n = w.mockCalls();
    let jobs = 0;
    for (let i = 0; i < N; i++) {
      const r = await w.call('chronology_prose_fix', { project: 'test', page: pageId(i) });
      expect(r.isError, r.text).toBe(false);
      if ((r.body as any).status === 'written') jobs++;
    }
    const calls = w.stack.mock.calls.slice(n);
    const reads = calls.filter((c) => c.method === 'GET').length;
    const writes = calls.length - reads;
    console.log(
      `COST pages=${N} mentions=400 jobs=${jobs} requests=${calls.length} reads=${reads} writes=${writes}`,
    );
    expect(jobs).toBe(N);
    // One write per edited block (the 250 blocks holding the 400 mentions), one sidebar write per page none here.
    expect(writes).toBe(250);
    // Per page: the plan's two reads, the job's checks and read-backs; recorded in ADR 0084.
    expect(reads / N).toBeLessThan(12);
  });
});
