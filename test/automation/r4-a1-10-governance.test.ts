/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-10 (docs/reviews/r4.md): automation's governance reads inside a run (the governance check at its start, and
 * the reads of an amendment it writes) are routine P3 (ADR 0074 decision 4) and paced (ADR 0068 amendment 4): a budget
 * refusal is slept through under F5b.1's rules, or stops the run with a budget reason past the limit, never "No
 * automation runs until the pack is approved again"; a source unreadable for another reason is worded as such. The
 * owner's own setting change stays interactive (P1).
 *
 * The real stack against the mock LegendKeeper (F5b's automation world); the sleep and the engine's reads are the seams.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BudgetExhaustedError } from '../../src/jobs/errors.js';
import type { BudgetTierId } from '../../src/lk/governor/groups.js';
import { automationWorld, PROJECT, type AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let w: AutomationWorld;
beforeAll(async () => {
  w = await automationWorld();
  await w.snapshot();
});
afterAll(async () => w?.close());

const CODE = 'blank_paragraphs';
const only = { codes: new Set([CODE]) };
const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
const restore: (() => void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const r of restore.splice(0)) r();
  await a().setMode('owner', PROJECT, CODE, 'off');
});
const slept: number[] = [];
const seams = () => {
  slept.length = 0;
  const dd = d();
  const before = dd.sleep;
  dd.sleep = (ms: number) => (slept.push(ms), Promise.resolve());
  restore.push(() => (dd.sleep = before));
  const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
};
/** Whether a read is a governance read: a pack source's (packs/service.ts) or Repository Automation's (readDoc). */
const governanceRead = (op: string) =>
  op === 'getDocumentBlocks' && /packs[\\/]service\.ts|readDoc/.test(new Error().stack ?? '');
/**
 * The governance reads, with their priority; the first `n` of them answered by `fail` (a budget refusal, or another
 * error), those whose stack matches `where` only.
 */
const governanceReads = (o: { n?: number; where?: RegExp; fail?: (op: string) => Error } = {}) => {
  const eng = d().engine as { internalRead: (...x: any[]) => any };
  const real = eng.internalRead.bind(eng);
  const seen: string[] = [];
  let left = o.n ?? 0;
  vi.spyOn(eng, 'internalRead').mockImplementation((p: string, op: string, params: any, opts: any) => {
    if (governanceRead(op)) {
      seen.push(`${op}@${String(opts?.priority)}`);
      if (left > 0 && o.fail && (!o.where || o.where.test(new Error().stack ?? ''))) {
        left--;
        throw o.fail(op);
      }
    }
    return real(p, op, params, opts);
  });
  return seen;
};
const refused = (tier: string, afterMs: number) => (op: string) =>
  new BudgetExhaustedError(op, tier as BudgetTierId, Date.now() + afterMs);
const PACK_SOURCE = /packs[\\/]service\.ts/;
const REPOSITORY_AUTOMATION = /readDoc/;

describe('R4 A1-10: a run’s governance reads are routine P3', () => {
  it('every source of the pack and Repository Automation are read at P3', async () => {
    await a().setMode('owner', PROJECT, CODE, 'propose');
    seams();
    const reads = governanceReads();
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').not.toBe('skipped');
    expect(reads.length).toBeGreaterThan(1);
    expect(
      reads.every((r) => r.endsWith('@P3')),
      reads.join(', '),
    ).toBe(true);
  });

  it('the owner’s own setting change stays interactive (P1)', async () => {
    const reads = governanceReads();
    await a().setMode('owner', PROJECT, CODE, 'propose');
    expect(reads.length).toBeGreaterThan(1);
    expect(
      reads.every((r) => r.endsWith('@P1')),
      reads.join(', '),
    ).toBe(true);
  });
});

describe('R4 A1-10: a budget refusal of a governance read is paced', () => {
  it('a pack source refused for 33 s (minute tier) is slept through, and the run goes on', async () => {
    await a().setMode('owner', PROJECT, CODE, 'propose');
    seams();
    governanceReads({ n: 1, where: PACK_SOURCE, fail: refused('key-min', 33_000) });
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('succeeded');
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(30_000);
    expect(run.summary).toMatch(/paused \d+ s for the minute tier/);
  });

  it('Repository Automation refused for 33 s is slept through too', async () => {
    await a().setMode('owner', PROJECT, CODE, 'propose');
    seams();
    governanceReads({ n: 1, where: REPOSITORY_AUTOMATION, fail: refused('key-min', 33_000) });
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('succeeded');
    expect(slept).toHaveLength(1);
  });

  it('a refusal past the limit stops the run with a budget reason, never “approve the pack again”', async () => {
    await a().setMode('owner', PROJECT, CODE, 'propose');
    seams();
    governanceReads({ n: 1, where: PACK_SOURCE, fail: refused('key-hour', 2 * 3_600_000) });
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state, run.summary ?? '').toBe('stopped');
    expect(run.stopReason).toMatch(/hour tier says wait 2 h/);
    expect(run.summary).not.toMatch(/approved again/);
  });
});

describe('R4 A1-10: a source unreadable for another reason is worded as such', () => {
  it('the run is skipped saying the source cannot be read now, not that the pack must be approved again', async () => {
    await a().setMode('owner', PROJECT, CODE, 'propose');
    seams();
    governanceReads({ n: 1, where: PACK_SOURCE, fail: () => new Error('LegendKeeper answered 500') });
    const run = await a().run(PROJECT, 'manual', only);
    expect(run.state).toBe('skipped');
    expect(run.summary).toMatch(/cannot be read/);
    expect(run.summary).not.toMatch(/approved again/);
    expect(run.stopReason).toBe('GOVERNANCE_UNREADABLE');
  });
});
