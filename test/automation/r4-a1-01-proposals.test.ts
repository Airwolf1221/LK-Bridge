/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-01 (docs/reviews/r4.md): automation's proposal path (`runProposals`: every code that is not mechanical, here
 * `owner_identity_copy_drift`, default Propose, Apply allowed) follows F5b.1's and F5b.2's rules (ADR 0068 amendments
 * 2 and 4) as the mechanical path does:
 *
 * - its fix plans with the paced P3 reader and submits at P3: a budget refusal of a planning read is slept through and
 *   read again, never a skip;
 * - the budget (`awaitBudget`) and the run's time limit are checked before each finding;
 * - at Apply, a job in `waiting_budget` is waited for; a job not finished when the run judges it is recorded as stopped
 *   (never a failure that switches the code off); a stale in-lock check (VERSION_CONFLICT) is a FIX_STALE skip;
 * - a budget refusal never counts towards the "three skips in a row" pause.
 *
 * The real stack against the mock LegendKeeper; the governor's estimate, the sleep and the engine are the seams.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BudgetExhaustedError } from '../../src/jobs/errors.js';
import type { BudgetTierId } from '../../src/lk/governor/groups.js';
import { setRowOf } from '../f7d/world.js';
import { IDENTITY_CODE as CODE, IUNO, identityWorld, PROJECT, resetIdentity } from './r4-identity-world.js';
import type { AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let x: AutomationWorld;
beforeAll(async () => {
  x = await identityWorld();
});
afterAll(async () => x?.close());

const a = () => x.stack.runtime.automation;
const d = () => (a() as any).d;
const only = { codes: new Set([CODE]) };
const items = (runId: string) => a().store.items(runId);
const SETTINGS = { capPerCode: 25, capPerRun: 100, budgetMaxWaitSeconds: 600, runMaxMinutes: 120 };
const restore: (() => void)[] = [];
const seams = (o: {
  settings?: Partial<typeof SETTINGS>;
  sleep?: (ms: number, s: AbortSignal) => Promise<void>;
  settleMs?: number;
}) => {
  const dd = d();
  const before = { settings: dd.settings, sleep: dd.sleep, settleMs: dd.settleMs };
  dd.settings = () => ({ ...SETTINGS, ...o.settings });
  dd.sleep = o.sleep;
  if (o.settleMs !== undefined) dd.settleMs = o.settleMs;
  restore.push(() => Object.assign(dd, before));
};
const tier = (id: string, timeMs: number, windowMs = 60_000) => ({ tier: id, windowMs, timeMs });
/** The governor's estimate before each finding: `t` every time (null: nothing waits). */
const estimate = (t: ReturnType<typeof tier> | null) => {
  const gov = x.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: t ? [t] : [], operationTiers: [] }));
};
const fromFix = () => /src[\\/]audits[\\/]fixes\.ts/.test(new Error().stack ?? '');
/** The engine's reads made by the fix's planner, with their priority; the first `refuse` of them refused. */
type Engine = { internalRead: (...x: any[]) => any; submit: (...x: any[]) => any };
const fixReads = (refuse?: { n: number; tier: string; afterMs: number }) => {
  const eng = d().engine as Engine;
  const real = eng.internalRead.bind(eng);
  const seen: string[] = [];
  let left = refuse?.n ?? 0;
  vi.spyOn(eng, 'internalRead').mockImplementation((p: string, op: string, params: any, o: any) => {
    if (fromFix()) {
      seen.push(`${op}@${String(o?.priority)}`);
      if (left > 0) {
        left--;
        throw new BudgetExhaustedError(op, refuse!.tier as BudgetTierId, Date.now() + refuse!.afterMs);
      }
    }
    return real(p, op, params, o);
  });
  return seen;
};
/** The priorities of the code's own submissions (proposals and jobs). */
const submissions = () => {
  const eng = d().engine as Engine;
  const real = eng.submit.bind(eng);
  const seen: string[] = [];
  vi.spyOn(eng, 'submit').mockImplementation((req: any) => {
    if (String(req?.origin?.tool ?? '') === `automation.${CODE}`) seen.push(String(req.priority));
    return real(req);
  });
  return seen;
};
const view = () =>
  a()
    .codes(PROJECT)
    .find((c) => c.code === CODE)!;

afterEach(() => {
  vi.restoreAllMocks();
  for (const r of restore.splice(0)) r();
  resetIdentity(x);
  a().store.setMode(PROJECT, CODE, 'propose', 'owner');
});

describe('R4 A1-01: the planning reads are the paced P3 reads', () => {
  it('a planning read refused for 30 s (minute tier) is slept through and read again at P3, never a skip', async () => {
    const slept: number[] = [];
    seams({ sleep: (ms) => (slept.push(ms), Promise.resolve()) });
    estimate(null);
    const reads = fixReads({ n: 1, tier: 'key-min', afterMs: 30_000 });
    const subs = submissions();
    const run = await a().run(PROJECT, 'manual', only);
    const its = items(run.id);
    expect(
      its.some((i) => i.outcome === 'skipped'),
      JSON.stringify(its),
    ).toBe(false);
    expect(its.find((i) => i.outcome === 'proposed')).toBeDefined();
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(25_000);
    expect(run.summary).toMatch(/paused \d+ s for the minute tier/);
    expect(reads.length).toBeGreaterThan(1);
    expect(
      reads.every((r) => r.endsWith('@P3')),
      reads.join(', '),
    ).toBe(true);
    expect(subs).toEqual(['P3']);
  });
});

describe('R4 A1-01: the budget and the time limit before each finding', () => {
  it('a 2 h wait stops the run before the finding, which is recorded as stopped; nothing is proposed', async () => {
    seams({ sleep: () => Promise.resolve() });
    estimate(tier('write-hour', 7_200_000, 3_600_000));
    const subs = submissions();
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('stopped');
    expect(run.stopReason).toMatch(/hour tier says wait 2 h/);
    expect(items(run.id)).toEqual([
      expect.objectContaining({ outcome: 'stopped', reasonCode: 'BUDGET', code: CODE }),
    ]);
    expect(subs).toEqual([]);
  });

  it('the run’s time limit stops it while it pauses before a finding', async () => {
    seams({
      settings: { runMaxMinutes: 0.001 }, // 60 ms
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 120))),
    });
    estimate(tier('write-min', 20_000));
    const subs = submissions();
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state).toBe('stopped');
    expect(run.stopReason).toBe('the run’s time limit was reached');
    expect(subs).toEqual([]);
  });
});

describe('R4 A1-01: at Apply, a job the run cannot judge yet', () => {
  /** The code's jobs read `waiting_budget` for their first `n` reads. */
  const waitingFor = (n: number) => {
    const q = d().engine.queries;
    const real = q.getJob.bind(q);
    let left = n;
    vi.spyOn(q, 'getJob').mockImplementation((p: any, id: any) => {
      const j = real(p, id);
      if (!j || left <= 0 || String(j.origin?.tool ?? '') !== `automation.${CODE}`) return j;
      left--;
      return { ...j, status: 'waiting_budget' };
    });
  };

  it('a job in waiting_budget is waited for, then judged: applied at P3, and the code stays at Apply', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    seams({ sleep: () => Promise.resolve() });
    estimate(null);
    const subs = submissions();
    waitingFor(3);
    const run = await a().run(PROJECT, 'manual', only);
    const its = items(run.id);
    expect(
      its.find((i) => i.outcome === 'applied'),
      JSON.stringify(its),
    ).toBeDefined();
    expect(its.some((i) => i.outcome === 'failed')).toBe(false);
    expect(view().mode).toBe('apply');
    expect(view().stopped).toBeNull();
    expect(subs).toEqual(['P3']);
  });

  it('a job not finished when the run judges it is recorded as stopped, never failed; the code stays at Apply', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    seams({ sleep: () => Promise.resolve(), settleMs: 0 });
    estimate(null);
    const run = await a().run(PROJECT, 'manual', only);
    const its = items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({ outcome: 'stopped', reasonCode: 'NOT_FINISHED', jobId: expect.any(String) }),
    ]);
    expect(run.state).toBe('stopped');
    expect(view().mode).toBe('apply');
    expect(view().stopped).toBeNull();
    // It finishes by itself.
    await x.stack.runtime.engine.wait(PROJECT, its[0]!.jobId!, 20_000);
  });

  it('a stale in-lock check (VERSION_CONFLICT) is a FIX_STALE skip, never a switch-off', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    seams({ sleep: () => Promise.resolve() });
    estimate(null);
    // The Art page changes "in the app" after the fix read it, before its job runs.
    const eng = d().engine as Engine;
    const real = eng.submit.bind(eng);
    vi.spyOn(eng, 'submit').mockImplementation((req: any) => {
      if (String(req?.origin?.tool ?? '') === `automation.${CODE}`) setRowOf(x, IUNO.art, 'Scope', 'changed');
      return real(req);
    });
    const run = await a().run(PROJECT, 'manual', only);
    const its = items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({ outcome: 'skipped', reasonCode: 'FIX_STALE' }),
    ]);
    expect(view().mode).toBe('apply');
    expect(view().stopped).toBeNull();
    setRowOf(x, IUNO.art, 'Scope', '');
  });
});

describe('R4 A1-01: a budget refusal is never a skip', () => {
  it('a refusal that reaches the run (past the pacing) stops it, and three runs never pause the code', async () => {
    a().store.setMode(PROJECT, CODE, 'propose', 'owner'); // a stored setting: the streak counts (R4 A1-03 aside)
    seams({ sleep: () => Promise.resolve() });
    estimate(null);
    vi.spyOn(d().audits, 'proposeFix').mockRejectedValue(
      new BudgetExhaustedError('getResource', 'key-hour', Date.now() + 7_200_000),
    );
    for (let i = 0; i < 3; i++) {
      const run = await a().run(PROJECT, 'manual', only);
      expect(items(run.id).some((it) => it.outcome === 'skipped')).toBe(false);
      expect(run.state).toBe('stopped');
    }
    expect(view().paused).toBeNull();
    expect(a().store.setting(PROJECT, CODE)?.skipStreak ?? 0).toBe(0);
  });
});
