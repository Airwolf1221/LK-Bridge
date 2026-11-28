/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A1-15 (docs/reviews/r4.md): a guard's refusal at Apply pauses the code for the owner's review, on every Apply path
 * (ADR 0082 amendment 1, ADR 0057 amendment 1: "a refused change is recorded and the code paused for the owner's
 * review; nothing is proposed in its place"), not only on the mechanical path's `applyOne`: the proposal path's direct
 * fixes (`runProposals`), a batch code's page (`applyBatchOne`, `name_nontemplated`) and the retag corrections.
 *
 * The real stack against the mock LegendKeeper: Iuno's world (an `owner_identity_copy_drift` finding, and F5b's retag
 * corrections); the guards' refusals are the engine's (a submission refused with the guard's code).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { entryOf } from '../../src/automation/registry.js';
import { IDENTITY_CODE, identityWorld, PROJECT, resetIdentity } from './r4-identity-world.js';
import type { AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let x: AutomationWorld;
beforeAll(async () => {
  x = await identityWorld();
  const gov = x.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
});
afterAll(async () => x?.close());

const a = () => x.stack.runtime.automation;
const d = () => (a() as any).d;
const view = (code: string) =>
  a()
    .codes(PROJECT)
    .find((c) => c.code === code)!;
const refusal = (code: string) =>
  Object.assign(new Error(`${code}: the guard refuses this change`), { code });
afterEach(() => {
  vi.restoreAllMocks();
  const gov = x.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
  resetIdentity(x);
  for (const code of [IDENTITY_CODE, 'retag_correction', 'name_nontemplated'])
    if (a().store.setting(PROJECT, code)) a().store.setMode(PROJECT, code, 'off', 'owner');
});

describe('R4 A1-15: a guard’s refusal pauses the code on every Apply path', () => {
  it('the proposal path’s direct fix (owner_identity_copy_drift at Apply): guarded, paused, nothing proposed', async () => {
    await a().setMode('owner', PROJECT, IDENTITY_CODE, 'apply');
    const eng = d().engine as { submit: (...y: any[]) => any };
    const real = eng.submit.bind(eng);
    vi.spyOn(eng, 'submit').mockImplementation((req: any) =>
      String(req?.origin?.tool ?? '') === `automation.${IDENTITY_CODE}`
        ? Promise.reject(refusal('WRITE_GUARD_REFUSED'))
        : real(req),
    );
    const run = await a().run(PROJECT, 'manual', { codes: new Set([IDENTITY_CODE]) });
    const its = a().store.items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({ outcome: 'guarded', reasonCode: 'GUARDED', proposalId: null }),
    ]);
    expect(view(IDENTITY_CODE).paused?.reason ?? '').toMatch(
      /a guard refused it.*Paused for the owner’s review/,
    );
    expect(view(IDENTITY_CODE).mode).toBe('apply');
  });

  it('a retag correction at Apply: guarded, paused', async () => {
    await a().setMode('owner', PROJECT, 'retag_correction', 'apply');
    vi.spyOn(d().retag, 'submitApply').mockRejectedValue(refusal('LIFECYCLE_REFUSED'));
    const run = await a().run(PROJECT, 'manual', { codes: new Set(['retag_correction']) });
    const its = a().store.items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({ outcome: 'guarded', reasonCode: 'GUARDED' }),
    ]);
    expect(view('retag_correction').paused?.reason ?? '').toMatch(/a guard refused it/);
  });

  it('a batch code’s page at Apply (name_nontemplated): guarded, paused, the run told to stop the code', async () => {
    a().store.setMode(PROJECT, 'name_nontemplated', 'apply', 'owner');
    const runId = 'aut_00000000000000a1';
    a().store.startRun(runId, PROJECT, 'test');
    vi.spyOn(d().engine, 'submit').mockRejectedValue(refusal('CANONICAL_APPROVAL_REQUIRED'));
    const c = {
      pageId: 'page0001',
      pageName: '[BSRC] A page',
      plan: () => Promise.reject(new Error('unused')),
    };
    const planned = {
      ok: true,
      req: { kind: 'batch_ops', project: PROJECT, steps: [] },
      pre: {},
      expect: {},
    };
    const r = await (a() as any).applyBatchOne(PROJECT, runId, entryOf('name_nontemplated'), c, planned);
    expect(r).toBe('stopCode');
    expect(a().store.items(runId)).toEqual([
      expect.objectContaining({ outcome: 'guarded', reasonCode: 'GUARDED', pageId: 'page0001' }),
    ]);
    expect(view('name_nontemplated').paused?.reason ?? '').toMatch(/a guard refused it/);
  });
});
