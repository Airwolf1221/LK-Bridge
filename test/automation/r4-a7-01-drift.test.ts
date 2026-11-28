/**
 * R4 A7-01: the automation the day LegendKeeper adds a field to every paragraph and every run (the vendored spec has
 * neither). The document read-back of a fix that lands while the field appears passes, and the code stays on; the
 * governance approved before the field appeared still reads as approved; the bridge's own governance paragraph is
 * written and the approval carried over it. The field is recorded as API drift.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { P } from '../appraisal/world.js';
import type { Drift } from '../contract/mock-lk.js';
import { automationWorld, PROJECT, type AutomationWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000 });

const DRIFT: Drift = { ParagraphBlock: { textAlign: 'start' }, Run: { color: null } };
let w: AutomationWorld;
beforeAll(async () => {
  w = await automationWorld();
  await w.snapshot();
});
afterAll(async () => w?.close());

const a = () => w.stack.runtime.automation;
const drift = () =>
  w.stack.runtime.engine.queries.listErrors(PROJECT, { limit: 200 }).filter((e) => e.code === 'API_DRIFT');

describe('R4 A7-01: a field LegendKeeper adds to paragraphs and runs', () => {
  it('a document fix read back as the field appears is applied, and the code stays on', async () => {
    await a().setMode('owner', PROJECT, 'blank_paragraphs', 'apply');
    // The fix is planned on the page as it was; from its first block write on, LegendKeeper answers with the field.
    const flip = /\/docs\/[^/]+\/blocks\/[^/]+$/;
    w.overrides.set(flip, (req) => {
      if (req.method === 'DELETE') w.stack.mock.drift = DRIFT;
      return undefined;
    });
    try {
      const run = await a().run(PROJECT, 'manual');
      const done = a()
        .store.items(run.id)
        .filter((i) => i.code === 'blank_paragraphs');
      expect(done.length, JSON.stringify(run)).toBeGreaterThan(0);
      expect(
        done.find((i) => i.pageId === P.blanks),
        JSON.stringify(done),
      ).toMatchObject({ outcome: 'applied' });
      expect(done.some((i) => i.reasonCode === 'VERIFICATION_FAILED')).toBe(false);
      expect(a().store.setting(PROJECT, 'blank_paragraphs')?.mode).toBe('apply');
      const named = drift().map((e) => e.message);
      expect(named.some((m) => m.includes('“textAlign”') && m.includes('ParagraphBlock'))).toBe(true);
      expect(named.some((m) => m.includes('“color”') && m.includes('Run'))).toBe(true);
    } finally {
      w.overrides.delete(flip);
      w.stack.mock.drift = undefined;
      await a().setMode('owner', PROJECT, 'blank_paragraphs', 'off');
    }
  });

  it('the governance approved before the field appeared still holds, and the approval is carried over a write', async () => {
    // Approved (and carried) with nothing extra; from now on every paragraph and run carries the field.
    w.stack.mock.drift = DRIFT;
    try {
      const before = await a().governanceState(PROJECT);
      expect(before, before.message).toMatchObject({ ok: true });
      const r = await a().setMode('owner', PROJECT, 'heading_links', 'apply');
      expect(r).toMatchObject({ changed: true, governance: 'written', approvalCarried: true });
      const after = await a().governanceState(PROJECT);
      expect(after, after.message).toMatchObject({ ok: true });
    } finally {
      w.stack.mock.drift = undefined;
      await a().setMode('owner', PROJECT, 'heading_links', 'off');
    }
  });
});
