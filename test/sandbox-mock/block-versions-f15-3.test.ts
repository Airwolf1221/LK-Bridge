/**
 * v3 F15.3 (R4's rule: every sandbox check runs in the ordinary suite against the mock): the `block-versions-f15-3`
 * sandbox check (test/sandbox/block-versions-f15-3.ts) against the faithful mock, through the same runtime and harness as
 * the owner's run.
 *
 * 1. As the mock behaves (a block write answers the version a read then gives): every row passes, and nothing is left.
 * 2. With LegendKeeper's suspected behaviour SIMULATED (a second version bump a moment after an `updateBlock` or
 *    `insertBlock` that carries a mention): the plain rows still pass, the mention rows are NOTED, and the report's
 *    tables and computed lines name them. That proves the check can see what it is looking for; it says nothing about
 *    what LegendKeeper does (the owner's run decides).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatBlockVersionsReport, runBlockVersionsCheck } from '../sandbox/block-versions-f15-3.js';
import { narrativeWorld, type NarrativeWorld } from '../narrative/world.js';
import { API_KEY } from '../tools/helpers.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

type Repo = NarrativeWorld['repo'] & {
  readonly res: Map<string, { id: string; name: string; deletedAt: string | null }>;
  readonly blocks: Map<string, { version: number; blocks: unknown[] }>;
};

const FAST = { observeAtMs: [0, 60, 150] as const, settleMs: 0 };

describe('block-versions-f15-3 on the mock', () => {
  let w: NarrativeWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = await narrativeWorld();
    makeFaithful(w);
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });
  const left = () =>
    [...(w.repo as Repo).res.values()]
      .filter((r) => r.deletedAt === null && /f15-3/.test(r.name))
      .map((r) => r.name);

  it('every row passes when a write answers the version a read gives, and nothing is left behind', async () => {
    const items = await runBlockVersionsCheck(on.sb, { apiKey: API_KEY, ...FAST });
    const report = formatBlockVersionsReport(items);
    expectEveryItemPasses(items, report);
    // Ten cases, three rows each, the seed check, the clean-up.
    expect(items.filter((i) => i.single)).toHaveLength(10);
    expect(items.filter((i) => i.chain?.via === 'raw')).toHaveLength(10);
    expect(items.filter((i) => i.chain?.via === 'job')).toHaveLength(10);
    expect(items.filter((i) => i.verdict !== 'pass').map((i) => `${i.id} ${i.verdict}`)).toEqual([]);
    expect(report).toContain('Send back everything between the two rules');
    expect(report).toContain('Part 2, raw: the second write was accepted in every case');
    expect(left()).toEqual([]);
  });

  it('with a second bump after a mention write simulated, the mention rows are NOTED and the plain ones pass', async () => {
    // The suspected second bump, made deterministic: a write that carries a mention marks its document, and the bump lands
    // when the next request reaches that document (a moment after the answer, before anything chained to it).
    const pending = new Set<string>();
    const re = /\/resources\/[^/]+\/docs\/([^/]+)\/blocks(?:\/[^/]+)?(?:\/move)?$/;
    w.overrides.set(re, (req) => {
      const id = re.exec(req.path.replace(/\/$/, ''))?.[1];
      if (!id) return undefined;
      if (pending.delete(id)) {
        const doc = (w.repo as Repo).blocks.get(id);
        if (doc) doc.version++;
      }
      if (
        (req.method === 'PATCH' || req.method === 'POST') &&
        JSON.stringify(req.body ?? {}).includes('"mention"')
      )
        pending.add(id);
      return undefined;
    });
    try {
      const items = await runBlockVersionsCheck(on.sb, { apiKey: API_KEY, ...FAST });
      const report = formatBlockVersionsReport(items);
      if (process.env.F15_3_PRINT) process.stdout.write(report);
      const verdict = (id: string) => items.find((i) => i.id === id)?.verdict;
      // A plain write answers what a read gives, whatever the mention cases do.
      for (const id of ['U1.1', 'U1.2', 'U1.3', 'I1.1', 'D1.1', 'M1.1'])
        expect(verdict(id), report).toBe('pass');
      // A write that carries a mention is bumped again after its answer: the later reads differ.
      for (const id of ['U2.1', 'U3.1', 'U4.1', 'I2.1']) expect(verdict(id), report).toBe('noted');
      expect(report).toMatch(/NOT so for [^\n]*U2\.1/);
      expect(report).toMatch(/Of those, \d+ involve a mention \(/);
      // The job's second step reads the document inside the lock and finds it moved: refused, nothing sent for it.
      const job = items.find((i) => i.id === 'U2.3')?.chain;
      expect(job?.refused, report).toBe(true);
      expect(job?.second, report).toMatch(/VERSION_CONFLICT, nothing sent/);
      expect(
        items.filter((i) => i.verdict === 'fail' || i.verdict === 'inconclusive'),
        report,
      ).toEqual([]);
      expect(left()).toEqual([]);
    } finally {
      w.overrides.delete(re);
    }
  });
});
