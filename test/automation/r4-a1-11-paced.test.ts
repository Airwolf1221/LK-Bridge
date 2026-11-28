/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-11 (docs/reviews/r4.md): `paced`, the automation's pause for a read the budget refused (ADR 0068 amendment 4):
 *
 * - after its sleep it checks again whether the run may go on: "Pause all automation" pressed during the pause stops
 *   the run, and nothing is written;
 * - it judges the day by the wait's row (ADR 0074 amendment 1, A2: by the tier's window), not the tier's id: a learned
 *   operation tier (`group:…`) with a day's window is never slept through.
 *
 * The real stack against the mock LegendKeeper (F5b's automation world); the sleep and the engine's reads are the seams.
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
const only = { codes: new Set([CODE]) };
const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
const restore: (() => void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of restore.splice(0)) r();
  if (a().store.global().paused) a().setGlobalPause('owner', false);
  await a().setMode('owner', PROJECT, CODE, 'off');
});
const slept: number[] = [];
const seams = (during?: () => void) => {
  slept.length = 0;
  const dd = d();
  const before = dd.sleep;
  dd.sleep = (ms: number) => {
    slept.push(ms);
    during?.();
    return Promise.resolve();
  };
  restore.push(() => (dd.sleep = before));
  const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
};
/** The first page's pre-image read refused once, with `err`. */
const refuseFirstPreImage = (err: () => Error) => {
  const eng = d().engine as { internalRead: (...x: any[]) => any };
  const real = eng.internalRead.bind(eng);
  let left = 1;
  vi.spyOn(eng, 'internalRead').mockImplementation((p: string, op: string, params: any, o: any) => {
    if (left > 0 && op === 'getResource' && /preImage/.test(new Error().stack ?? '')) {
      left--;
      throw err();
    }
    return real(p, op, params, o);
  });
};
/** The code's own submissions. */
const submissions = () => {
  const eng = d().engine as { submit: (...x: any[]) => any };
  const real = eng.submit.bind(eng);
  const seen: string[] = [];
  vi.spyOn(eng, 'submit').mockImplementation((req: any) => {
    if (String(req?.origin?.tool ?? '') === `automation.${CODE}`) seen.push(String(req.title));
    return real(req);
  });
  return seen;
};

describe('R4 A1-11: after its pause, the run checks again whether it may go on', () => {
  it('"Pause all automation" pressed during a read’s pause stops the run; nothing is written', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    seams(() => a().setGlobalPause('owner', true)); // the owner presses the brake while the run sleeps
    refuseFirstPreImage(() => new BudgetExhaustedError('getResource', 'key-min', Date.now() + 30_000));
    const subs = submissions();
    const run = await a().run(PROJECT, 'manual', only);
    expect(slept).toHaveLength(1);
    expect(run.state, run.summary ?? '').toBe('stopped');
    expect(run.stopReason).toBe('Pause all automation is on');
    expect(subs).toEqual([]);
    expect(
      a()
        .store.items(run.id)
        .some((i) => i.outcome === 'applied'),
    ).toBe(false);
  });
});

describe('R4 A1-11: the day is judged by the wait’s row, not the tier’s id', () => {
  it('a learned operation tier with a day’s window (5 min to wait) is never slept through: the run stops', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    seams();
    // The governor's own account of the wait: the learned `group:assets` tier, on the day row of floors.
    const wait = {
      row: 'day',
      text: 'maintenance waiting: the assets operation tier (a day) is at its floor',
    };
    refuseFirstPreImage(
      () =>
        new BudgetExhaustedError('getResource', 'group:assets', Date.now() + 300_000, {
          wait,
        }),
    );
    const subs = submissions();
    const run = await a().run(PROJECT, 'manual', only);
    expect(slept).toEqual([]);
    expect(run.state, run.summary ?? '').toBe('stopped');
    expect(run.stopReason).toMatch(/day/);
    expect(run.stopReason).toMatch(/assets operation tier/);
    expect(subs).toEqual([]);
  });

  it('the same tier on the minute and hour row (5 min) is slept through, and the run goes on', async () => {
    await a().setMode('owner', PROJECT, CODE, 'apply');
    seams();
    const wait = {
      row: 'minute-hour',
      text: 'maintenance waiting: the assets operation tier is at its floor',
    };
    refuseFirstPreImage(
      () =>
        new BudgetExhaustedError('getResource', 'group:assets', Date.now() + 300_000, {
          wait,
        }),
    );
    const run = await a().run(PROJECT, 'manual', only);
    expect(slept).toHaveLength(1);
    expect(run.state, run.summary ?? '').toBe('succeeded');
    expect(run.summary).toMatch(/assets operation tier/);
  });
});
