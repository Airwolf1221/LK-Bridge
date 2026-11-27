/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-01 (docs/reviews/r4.md): the chronology's Apply path judges a repair's job as every Apply does (ADR 0068
 * amendments 2 and 4): a job not finished when the run judges it (still running, queued by a restart, paused) is
 * recorded as stopped and the code stays on; a stale in-lock check (VERSION_CONFLICT) is a FIX_STALE skip. Neither is
 * the JOB_FAILED that switched the code off and amended its governance paragraph.
 *
 * F10's world: the real stack, the Universal Chronology and the Arkona pack's governance against the mock LegendKeeper.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { check, f10World, FOURTH, PROJECT, type F10World } from '../f10/world.js';

type Obj = Record<string, unknown>;
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let w: F10World;
beforeAll(async () => {
  w = await f10World();
}, 120_000);
afterAll(async () => w.close());

const CODE = 'chronology_count_mismatch';
const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
const items = (runId: string) =>
  a()
    .store.items(runId)
    .filter((i) => i.code === CODE);
const restore: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const r of restore.splice(0)) r();
  a().store.setMode(PROJECT, CODE, 'propose', 'owner');
  w.stack.db.prepare('DELETE FROM automation_run_items WHERE code = ?').run(CODE);
});

/** The Fourth Age's count cell in the Main table, set "in the app" (the document's version moves on). */
function setMainCount(text: string): void {
  const main = w.repo.blocks.get(w.mainDoc)! as { version: number; blocks: Obj[] };
  const table = main.blocks.find((b) => b.kind === 'table')!;
  const row = (table.children as Obj[]).find((r) => r.id === w.ages[FOURTH]!.mainRow)!;
  ((row.children as Obj[])[1]!.children as Obj[])[0]!.content = [{ text }];
  main.version++;
}

describe('R4 A1-01: the chronology’s Apply judges its job as every Apply does', () => {
  it('a repair job not finished when the run judges it is recorded as stopped; the code stays at Apply', async () => {
    setMainCount(String(w.rows(FOURTH).length + 2));
    await check(w);
    a().store.setMode(PROJECT, CODE, 'apply', 'owner');
    const before = d().settleMs;
    d().settleMs = 0; // the run judges the job as soon as it is submitted (as after settleMs, or a restart's park)
    restore.push(() => (d().settleMs = before));
    const run = await a().runChronology(PROJECT);
    const its = items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({ outcome: 'stopped', reasonCode: 'NOT_FINISHED', jobId: expect.any(String) }),
    ]);
    expect(run.state).toBe('stopped');
    expect(a().store.mode(PROJECT, CODE)).toBe('apply');
    expect(a().store.setting(PROJECT, CODE)?.stoppedAt ?? null).toBeNull();
    // It finishes by itself, and the count is repaired.
    const job = await w.stack.runtime.engine.wait(PROJECT, its[0]!.jobId!, 20_000);
    expect(job?.status).toBe('succeeded');
  });

  it('a stale in-lock check (the count changed after the plan read it) is a FIX_STALE skip, never a switch-off', async () => {
    setMainCount(String(w.rows(FOURTH).length + 3));
    await check(w);
    a().store.setMode(PROJECT, CODE, 'apply', 'owner');
    // The Main table changes "in the app" after the repair read it, before its job runs.
    const eng = d().engine as { submit: (...x: any[]) => any };
    const real = eng.submit.bind(eng);
    vi.spyOn(eng, 'submit').mockImplementation((req: any) => {
      if (String(req?.origin?.tool ?? '') === `automation.${CODE}`) setMainCount('99');
      return real(req);
    });
    const run = await a().runChronology(PROJECT);
    const its = items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({ outcome: 'skipped', reasonCode: 'FIX_STALE' }),
    ]);
    expect(a().store.mode(PROJECT, CODE)).toBe('apply');
    expect(a().store.setting(PROJECT, CODE)?.stoppedAt ?? null).toBeNull();
  });
});
