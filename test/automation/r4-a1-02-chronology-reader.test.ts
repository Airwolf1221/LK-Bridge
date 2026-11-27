/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-02 (docs/reviews/r4.md): the chronology's reads under a budget refusal.
 *
 * - Inside an automation run a repair's read refused by the budget is the automation's to pace (ADR 0068 amendment 4):
 *   a short wait is the run's logged pause, a day-tier wait (or one past AUTOMATION_BUDGET_MAX_WAIT_SECONDS) stops the
 *   run with a budget reason. The chronology's own reader no longer sleeps through it unseen.
 * - The check's own reader waits abortably (a stop, or its caller's signal, ends the wait at once) and only up to a
 *   bound: a day-long wait is not slept through.
 *
 * F10's world: the real stack, the Universal Chronology and the Arkona pack's governance against the mock LegendKeeper.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BackgroundRunner } from '../../src/background.js';
import { BudgetExhaustedError } from '../../src/jobs/errors.js';
import type { BudgetTierId } from '../../src/lk/governor/groups.js';
import { check, f10World, FOURTH, PROJECT, type F10World } from '../f10/world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let w: F10World;
beforeAll(async () => {
  w = await f10World();
}, 120_000);
afterAll(async () => w.close());

const CODE = 'chronology_row_without_event';
const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
const SETTINGS = { capPerCode: 25, capPerRun: 100, budgetMaxWaitSeconds: 600, runMaxMinutes: 120 };
const restore: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const r of restore.splice(0)) r();
  a().store.setMode(PROJECT, CODE, 'propose', 'owner');
  w.stack.db.prepare('DELETE FROM automation_run_items WHERE code = ?').run(CODE);
});
const seams = (o: { settings?: Partial<typeof SETTINGS>; sleep?: (ms: number) => Promise<void> }) => {
  const dd = d();
  const before = { settings: dd.settings, sleep: dd.sleep };
  dd.settings = () => ({ ...SETTINGS, ...o.settings });
  dd.sleep = o.sleep;
  restore.push(() => Object.assign(dd, before));
};
/** The first `n` P3 `listCalendars` reads (the chronology's own, at the start of a check or a repair) refused. */
const refuseCalendar = (n: number, tier: string, afterMs: number) => {
  const eng = w.stack.runtime.engine as unknown as { internalRead: (...x: any[]) => any };
  const real = eng.internalRead.bind(eng);
  let left = n;
  const refused: number[] = [];
  vi.spyOn(eng, 'internalRead').mockImplementation((p: string, op: string, params: any, o: any) => {
    if (op === 'listCalendars' && o?.priority === 'P3' && left > 0) {
      left--;
      refused.push(Date.now());
      throw new BudgetExhaustedError(op, tier as BudgetTierId, Date.now() + afterMs);
    }
    return real(p, op, params, o);
  });
  return refused;
};
/** A row of the Fourth Age without its event: one `chronology_row_without_event` finding. */
async function rowWithoutEvent(name: string): Promise<void> {
  const list = w.liveEvents(w.ages[FOURTH]!.timeline);
  const at = list.findIndex((e: any) => e.name === name);
  if (at < 0) throw new Error(`no event ${name}`);
  list.splice(at, 1);
  await check(w);
  a().store.setMode(PROJECT, CODE, 'apply', 'owner');
}

describe('R4 A1-02: a repair’s read inside an automation run is the automation’s to pace', () => {
  it('a day-tier refusal (3 s) stops the run with a budget reason, as the day tier is never slept through', async () => {
    await rowWithoutEvent('A comet is seen over Isar');
    const slept: number[] = [];
    seams({ settings: { budgetMaxWaitSeconds: 1 }, sleep: (ms) => (slept.push(ms), Promise.resolve()) });
    const refused = refuseCalendar(1, 'key-day', 3_000);
    const t0 = Date.now();
    const run = await a().runChronology(PROJECT);
    expect(refused).toHaveLength(1);
    expect(run.state, run.summary ?? '').toBe('stopped');
    expect(run.stopReason).toMatch(/day tier/);
    expect(Date.now() - t0, 'nothing slept through the 3 s').toBeLessThan(2_500);
    const its = a()
      .store.items(run.id)
      .filter((i) => i.code === CODE);
    expect(its.some((i) => i.outcome === 'applied')).toBe(false);
    expect(its.find((i) => i.outcome === 'stopped')).toMatchObject({ reasonCode: 'BUDGET' });
  });

  it('a short minute-tier refusal (2 s) is the run’s own pause, logged, and the row is then synced', async () => {
    await rowWithoutEvent('Ashgate falls to the Isar host');
    const slept: number[] = [];
    seams({ sleep: (ms) => (slept.push(ms), Promise.resolve()) });
    refuseCalendar(1, 'key-min', 2_000);
    const t0 = Date.now();
    const run = await a().runChronology(PROJECT);
    expect(run.state, run.summary ?? '').toBe('succeeded');
    expect(slept, 'the automation’s own sleep paused for it').toHaveLength(1);
    expect(run.summary).toMatch(/paused \d+ s for the minute tier/);
    expect(Date.now() - t0, 'the chronology did not sleep it itself').toBeLessThan(1_800);
    expect(
      a()
        .store.items(run.id)
        .find((i) => i.code === CODE && i.outcome === 'applied'),
    ).toBeDefined();
  });
});

describe('R4 A1-02: the check’s own reader waits abortably, and only up to a bound', () => {
  it('a refusal for 30 s is waited out, and the caller’s abort ends the wait at once', async () => {
    refuseCalendar(1, 'key-min', 30_000);
    const ac = new AbortController();
    const t0 = Date.now();
    const p = w.stack.runtime.chronology.check(PROJECT, 'test', 'P3', { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    await expect(p).rejects.toThrow(/stopping/);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('a wait longer than the bound (the day tier, 3 h) is not slept: the check stops, saying the budget', async () => {
    refuseCalendar(1, 'key-day', 3 * 3_600_000);
    const t0 = Date.now();
    const p = w.stack.runtime.chronology.check(PROJECT, 'test', 'P3');
    const r = await Promise.race([
      p.then(
        () => 'finished',
        (e: unknown) => `refused: ${String((e as Error).message)}`,
      ),
      new Promise<string>((res) => setTimeout(() => res('still sleeping'), 5_000)),
    ]);
    expect(r).toMatch(/^refused: .*budget/i);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});

describe('R4 A1-02: the background runner’s stop reaches the automation’s run of the chronology codes', () => {
  it('a stop while the run pauses for budget ends it at once, never spinning through sleeps the stop cut short', async () => {
    await rowWithoutEvent('The Week of Lanterns');
    // The automation's background work is the runtime's runner (its stop aborts this signal): a stand-in here.
    const dd = d();
    const ac = new AbortController();
    const before = dd.background as Pick<BackgroundRunner, 'track'>;
    dd.background = {
      track: (label: string, p: Promise<unknown>) => before.track(label, p),
      signal: ac.signal,
    };
    restore.push(() => (dd.background = before));
    seams({ settings: { runMaxMinutes: 0.05 } }); // the real, abortable sleep; the run's time limit 3 s
    const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
    vi.spyOn(gov, 'estimate').mockImplementation(() => ({
      tiers: [{ tier: 'write-min', windowMs: 60_000, timeMs: 30_000 }],
      operationTiers: [],
    }));
    const running = a().runChronology(PROJECT);
    await vi.waitFor(() => expect(a().pausing(PROJECT)).not.toBeNull(), { timeout: 30_000, interval: 25 });
    ac.abort();
    const run = await running;
    expect(run.state).toBe('stopped');
    expect(run.stopReason).toBe('the bridge is stopping');
    expect((run.summary ?? '').match(/paused/g) ?? []).toHaveLength(1);
  });
});
