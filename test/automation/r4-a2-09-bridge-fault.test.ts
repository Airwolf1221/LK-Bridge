/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- the service's seams and the engine's spies */
/**
 * R4 A2-09 (docs/reviews/r4.md): at Apply the automation's request is direct (`automationApply`), and the engine turns
 * any propose verdict on a direct request into a denial, so "a guard made it a proposal" cannot happen there. If a
 * direct Apply ever comes back as a proposal it is a bridge fault, as ADR 0081 D1 prescribes ("reported, never a silent
 * proposal"): the item is recorded as failed with the proposal, and the code is switched off with the reason (on the
 * mechanical path's `applyOne`, a batch code's `applyBatchOne` and the retag corrections), no longer a quiet
 * "guarded" item with the code paused (or, for a batch, the run going on).
 *
 * The real stack against the mock LegendKeeper (F5b's automation world); the engine's submission is the seam.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { entryOf } from '../../src/automation/registry.js';
import { automationWorld, PROJECT, type AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

let w: AutomationWorld;
beforeAll(async () => {
  w = await automationWorld();
  await w.snapshot();
});
afterAll(async () => w?.close());

const a = () => w.stack.runtime.automation;
const d = () => (a() as any).d;
const view = (code: string) =>
  a()
    .codes(PROJECT)
    .find((c) => c.code === code)!;
const noWait = () => {
  const gov = w.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
};
afterEach(() => vi.restoreAllMocks());

describe('R4 A2-09: a direct Apply that comes back as a proposal is a reported bridge fault', () => {
  it('the mechanical path (blank_paragraphs): the item failed with the proposal, and the code switched off', async () => {
    await a().setMode('owner', PROJECT, 'blank_paragraphs', 'apply');
    noWait();
    const eng = d().engine as { submit: (...x: any[]) => any };
    const real = eng.submit.bind(eng);
    vi.spyOn(eng, 'submit').mockImplementation((req: any) =>
      String(req?.origin?.tool ?? '') === 'automation.blank_paragraphs'
        ? Promise.resolve({ status: 'proposal_captured', proposalId: 'prop_fault1' })
        : real(req),
    );
    const run = await a().run(PROJECT, 'manual', { codes: new Set(['blank_paragraphs']) });
    const its = a().store.items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({
        outcome: 'failed',
        reasonCode: 'UNEXPECTED_PROPOSAL',
        proposalId: 'prop_fault1',
      }),
    ]);
    expect(its[0]!.reason).toMatch(/bridge fault/);
    expect(view('blank_paragraphs').mode).toBe('off');
    expect(view('blank_paragraphs').stopped?.reason ?? '').toMatch(/UNEXPECTED_PROPOSAL.*bridge fault/);
  });

  it('the retag corrections: the same', async () => {
    await a().setMode('owner', PROJECT, 'retag_correction', 'apply');
    noWait();
    vi.spyOn(d().retag, 'submitApply').mockResolvedValue({
      batch: { id: 'rtb_fault' },
      proposalId: 'prop_fault2',
      jobId: null,
    });
    const run = await a().run(PROJECT, 'manual', { codes: new Set(['retag_correction']) });
    const its = a().store.items(run.id);
    expect(its, JSON.stringify(its)).toEqual([
      expect.objectContaining({
        outcome: 'failed',
        reasonCode: 'UNEXPECTED_PROPOSAL',
        proposalId: 'prop_fault2',
      }),
    ]);
    expect(view('retag_correction').mode).toBe('off');
  });

  it('a batch code’s page (name_nontemplated): the same, and the code’s run stops', async () => {
    a().store.setMode(PROJECT, 'name_nontemplated', 'apply', 'owner');
    const runId = 'aut_00000000000000b2';
    a().store.startRun(runId, PROJECT, 'test');
    vi.spyOn(d().engine, 'submit').mockResolvedValue({
      status: 'proposal_captured',
      proposalId: 'prop_fault3',
    });
    const c = {
      pageId: 'page0002',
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
      expect.objectContaining({
        outcome: 'failed',
        reasonCode: 'UNEXPECTED_PROPOSAL',
        proposalId: 'prop_fault3',
      }),
    ]);
    expect(view('name_nontemplated').mode).toBe('off');
  });
});
