/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- the service's seams */
/**
 * R4 A1-03 (docs/reviews/r4.md): a code running at its default mode (no `automation_settings` row: 18 codes at
 * Propose, the chronology, art, Core and identity codes, `index_prefix` and `index_tags` among them) is paused by
 * ADR 0068 decision 4.7's "three findings skipped in a row for the same reason", as a code with a stored setting is;
 * the row the pause needs is made with the code's default mode; a stop journals the code's real mode; and a success
 * between two skips breaks the streak (they are no longer "in a row").
 *
 * The real stack against the mock LegendKeeper: `owner_identity_copy_drift` (default Propose) and Iuno's Art page.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditError } from '../../src/audits/errors.js';
import { entryOf } from '../../src/automation/registry.js';
import { IDENTITY_CODE as CODE, identityWorld, PROJECT, resetIdentity } from './r4-identity-world.js';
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
const view = () =>
  a()
    .codes(PROJECT)
    .find((c) => c.code === CODE)!;
/** Back to the code's default: no stored setting at all. */
const toDefault = () => x.stack.db.prepare('DELETE FROM automation_settings WHERE code = ?').run(CODE);
const stale = () => new AuditError('FIX_STALE', 'The page changed since the audit; nothing was proposed.');

beforeAll(() => {
  // The governor's estimate never waits (the budget is not what is tested here).
  const gov = x.stack.runtime.projects.anyClient(PROJECT)!.governor as any;
  vi.spyOn(gov, 'estimate').mockImplementation(() => ({ tiers: [], operationTiers: [] }));
});
afterEach(() => {
  resetIdentity(x);
  toDefault();
});

describe('R4 A1-03: the skip-streak pause at a code’s default mode', () => {
  it('three runs skipping the finding for the same reason pause the code at its default Propose', async () => {
    toDefault();
    expect(a().store.setting(PROJECT, CODE)).toBeNull();
    expect(view().mode).toBe('propose');
    const fix = vi.spyOn(d().audits, 'proposeFix').mockRejectedValue(stale());
    try {
      for (let i = 0; i < 3; i++) {
        const run = await a().run(PROJECT, 'manual', only);
        expect(items(run.id)).toEqual([
          expect.objectContaining({ outcome: 'skipped', reasonCode: 'FIX_STALE' }),
        ]);
      }
    } finally {
      fix.mockRestore();
    }
    expect(view().paused?.reason ?? '').toMatch(
      /3 findings skipped in a row for the same reason \(FIX_STALE/,
    );
    // The row the pause needs holds the code's default mode: nothing else changed.
    expect(a().store.setting(PROJECT, CODE)).toMatchObject({ mode: 'propose', skipStreak: 3 });
    expect(view().mode).toBe('propose');
    // Paused: the next run leaves the code alone.
    const next = await a().run(PROJECT, 'manual', only);
    expect(items(next.id)).toEqual([]);
    expect(
      a()
        .automated(PROJECT)
        .find((c) => c.code === CODE)?.paused,
    ).toBe(true);
  });

  it('a proposal between two skips breaks the streak: three skips not in a row do not pause the code', async () => {
    toDefault();
    const real = d().audits.proposeFix.bind(d().audits);
    let n = 0;
    // skip, skip, a proposal (the real fix), skip: never three in a row.
    const fix = vi.spyOn(d().audits, 'proposeFix').mockImplementation((...args: unknown[]) => {
      n++;
      return n === 3 ? real(...args) : Promise.reject(stale());
    });
    try {
      for (let i = 0; i < 4; i++) {
        if (i === 3) resetIdentity(x); // the proposal recorded: forget it, so the finding is taken again
        await a().run(PROJECT, 'manual', only);
      }
    } finally {
      fix.mockRestore();
    }
    expect(n).toBe(4);
    expect(view().paused).toBeNull();
    expect(a().store.setting(PROJECT, CODE)?.skipStreak).toBe(1);
  });
});

describe('R4 A1-03: a stop journals the code’s real mode', () => {
  it('a code at its default Propose switched off by the engine is journalled from Propose, not from Off', async () => {
    toDefault();
    await (a() as any).stopCode(PROJECT, entryOf(CODE)!, 'UNEXPECTED_ERROR on “a page”: a test');
    const change = a().store.changes(PROJECT, CODE, 1)[0]!;
    expect(change).toMatchObject({ from: 'propose', to: 'off', principal: 'automation' });
    expect(view().mode).toBe('off');
  });
});
