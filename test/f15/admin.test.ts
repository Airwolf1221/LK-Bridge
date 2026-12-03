/* eslint-disable @typescript-eslint/no-unsafe-member-access -- the dashboard's answers are untyped JSON */
/**
 * v3 F15 (ADR 0090): the dashboard's split routes through the REAL server and owner session: the plan (no write), the
 * approval (refused without `confirm`, refused for a stale plan), the journal, and resume and cancel of a stopped split.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ownerClient } from '../consistency/world.js';
import { CUTS, f15World, FOURTH, PROJECT, type F15World } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let w: F15World;
let owner: ReturnType<typeof ownerClient>;
beforeAll(async () => {
  w = await f15World();
  owner = ownerClient(w);
});
afterAll(async () => {
  await w?.close();
});

const q = (o: Record<string, string>) => new URLSearchParams({ project: 'test', ...o }).toString();

describe('the split routes', () => {
  it('plans without writing, then starts only when confirmed with the plan as reviewed', async () => {
    const done = w.mark();
    const r = await owner.get(`/chronology/split-plan?${q({ age: FOURTH, cuts: CUTS.join(',') })}`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(done().writes).toBe(0);
    const plan = r.json.plan as { parts: { range: string }[]; cuts: { kcy: number }[]; planKey: string };
    expect(plan.parts.map((p) => p.range)).toEqual(['4A 1 to 4A 100', '4A 101 to 4A 423', '4A 424 onwards']);
    const body = {
      project: 'test',
      age: FOURTH,
      cuts: plan.cuts.map((c) => c.kcy),
      planKey: plan.planKey,
    };
    expect((await owner.post('/chronology/split', body)).status).toBe(400);
    const stale = await owner.post('/chronology/split', { ...body, confirm: true, planKey: 'f'.repeat(32) });
    expect(stale.status).toBe(409);
    expect(stale.json.error?.code ?? stale.json.code).toBe('PLAN_CHANGED');
    // Stopped after its copies (the test's hook): the journal shows it, Resume finishes it.
    w.stack.runtime.chronology.splitHooks.afterPhase = (p) => {
      if (p === 'verify') throw new Error('stopped by the test');
    };
    const started = await owner.post('/chronology/split', { ...body, confirm: true });
    expect(started.status, JSON.stringify(started.json)).toBe(200);
    const id = started.json.split.id as number;
    const stopped = await w.settle(id);
    delete w.stack.runtime.chronology.splitHooks.afterPhase;
    expect(stopped.state).toBe('stopped');
    const list = await owner.get(`/chronology/splits?${q({})}`);
    expect(list.json.splits[0]).toMatchObject({ id, state: 'stopped', phase: 'links' });
    // Stopped before its links step it could be cancelled; it is resumed instead, and a finished split cannot be.
    const resumed = await owner.post(`/chronology/splits/${id}/resume`, { confirm: true, project: 'test' });
    expect(resumed.status, JSON.stringify(resumed.json)).toBe(200);
    expect((await w.settle(id)).state).toBe('complete');
    const again = await owner.post(`/chronology/splits/${id}/cancel`, { confirm: true, project: 'test' });
    expect(again.status).toBe(409);
    expect(w.stack.runtime.chronology.splitting(PROJECT).size).toBe(0);
  });
});
