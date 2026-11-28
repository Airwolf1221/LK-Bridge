/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-08 (docs/reviews/r4.md): a code at Propose whose run stops part-way (a budget wait past the limit before a
 * page, or a planning read the budget holds past it) proposes what it had planned: ONE proposal, each planned page an
 * item (ADR 0068 decision 4.4), and the page about to be done is recorded as stopped (amendment 2.1). A stop from a
 * planning read carries the code's count and its page, so the run's summary counts the pages done.
 *
 * The real stack against the mock LegendKeeper (F5b's automation world); the governor's estimate, the sleep and the
 * engine's reads are the seams.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BudgetExhaustedError } from '../../src/jobs/errors.js';
import { automationWorld, PROJECT, type AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let w: AutomationWorld;
beforeAll(async () => {
  w = await automationWorld();
  await w.snapshot();
});
afterAll(async () => w?.close());

const CODE = 'out_of_order';
const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
const only = { codes: new Set([CODE]) };
const items = (runId: string) => a().store.items(runId);
const findings = () =>
  w.stack.runtime.audits.store.list(PROJECT, { code: [CODE], state: 'open', limit: 100 }).findings;
const restore: (() => void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of restore.splice(0)) r();
  await a().setMode('owner', PROJECT, CODE, 'off');
  w.stack.db.prepare('DELETE FROM automation_run_items WHERE code = ?').run(CODE);
});
const noSleep = () => {
  const dd = d();
  const before = dd.sleep;
  dd.sleep = () => Promise.resolve();
  restore.push(() => (dd.sleep = before));
};
/** The estimate before each page: clear for the first `n` pages, then a 2 h wait (past the 600 s limit). */
const clearFor = (n: number) => {
  const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  let calls = 0;
  vi.spyOn(gov, 'estimate').mockImplementation(() =>
    ++calls <= n
      ? { tiers: [], operationTiers: [] }
      : { tiers: [{ tier: 'write-hour', windowMs: 3_600_000, timeMs: 7_200_000 }], operationTiers: [] },
  );
};
/** The pre-image read of every page after the first `n` refused for 2 h (past the limit). */
const refusePlanningAfter = (n: number) => {
  const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
  const eng = d().engine as { internalRead: (...x: any[]) => any };
  const real = eng.internalRead.bind(eng);
  const pages = new Set<string>();
  vi.spyOn(eng, 'internalRead').mockImplementation((p: string, op: string, params: any, o: any) => {
    const stack = new Error().stack ?? '';
    if (op === 'getResource' && /preImage/.test(stack) && !/verify/.test(stack)) {
      const id = String(params?.path?.resourceId);
      if (!pages.has(id) && pages.size >= n)
        throw new BudgetExhaustedError(op, 'key-hour', Date.now() + 2 * 3_600_000);
      pages.add(id);
    }
    return real(p, op, params, o);
  });
};

/**
 * The world's out_of_order findings in the order a run takes them (by name): Apple Reach, Harrow Pact and Kamigawa
 * Miyuki (planned), then Kumi the Elder, the fourth page, where the runs stop. (Before R4 B27 the fix took Harrow Pact
 * for "in its place already": it read the parent's listing, which is in id order, for the order LegendKeeper shows.)
 */
const PLANNED = ['apapple1', 'miyukref', 'rttwo001'];
const FOURTH = 'kumi0001';

describe('R4 A1-08: Propose stopped part-way proposes what it planned', () => {
  it('a 2 h wait before the fourth page: the planned pages are ONE proposal, the fourth is recorded stopped', async () => {
    expect(findings().length).toBeGreaterThanOrEqual(4);
    await a().setMode('owner', PROJECT, CODE, 'propose');
    noSleep();
    clearFor(3);
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('stopped');
    expect(run.stopReason).toMatch(/hour tier says wait 2 h/);
    const its = items(run.id);
    const proposed = its.filter((i) => i.outcome === 'proposed');
    expect(proposed.map((i) => i.pageId).sort(), JSON.stringify(its)).toEqual(PLANNED);
    expect(new Set(proposed.map((i) => i.proposalId)).size).toBe(1);
    expect(proposed[0]!.proposalId).toEqual(expect.any(String));
    expect(its.filter((i) => i.outcome === 'stopped')).toEqual([
      expect.objectContaining({ reasonCode: 'BUDGET', pageId: FOURTH }),
    ]);
    expect(run.summary).toMatch(/out_of_order: 3 pages/);
  });

  it('a planning read held past the limit on the fourth page: the planned pages are proposed, the fourth is stopped', async () => {
    await a().setMode('owner', PROJECT, CODE, 'propose');
    noSleep();
    refusePlanningAfter(3);
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('stopped');
    const its = items(run.id);
    const proposed = its.filter((i) => i.outcome === 'proposed');
    expect(proposed.map((i) => i.pageId).sort(), JSON.stringify(its)).toEqual(PLANNED);
    expect(new Set(proposed.map((i) => i.proposalId)).size).toBe(1);
    expect(its.filter((i) => i.outcome === 'stopped')).toEqual([
      expect.objectContaining({ reasonCode: 'BUDGET', pageId: FOURTH }),
    ]);
    expect(run.summary).toMatch(/out_of_order: 4 pages/);
  });
});

describe('R4 A1-08: a budget stop from a planning read carries the count and the page', () => {
  it('at Apply, after pages were applied: the summary counts the pages, and the stopped item names its page', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    noSleep();
    refusePlanningAfter(3);
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('stopped');
    const its = items(run.id);
    expect(its.filter((i) => i.outcome === 'applied').length, JSON.stringify(its)).toBeGreaterThan(0);
    expect(its.filter((i) => i.outcome === 'stopped')).toEqual([
      expect.objectContaining({ reasonCode: 'BUDGET', pageId: FOURTH }),
    ]);
    expect(run.summary).toMatch(/out_of_order: 4 pages/);
  });
});
