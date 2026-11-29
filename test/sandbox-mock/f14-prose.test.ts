/**
 * v3 F14 (ADR 0084; R4's rule: every sandbox check runs in the ordinary suite against the mock): the `f14-prose` sandbox
 * check (test/sandbox/f14-prose.ts, P1 to P5) against the faithful mock, through the same runtime and harness as the
 * owner's run, on the chronology world's mock (lanes and events of any timeline) built on the owners' world (the
 * Arkona pack attached): every item passes, and the throwaway pages are gone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatF14Report, runF14Check } from '../sandbox/f14-prose.js';
import { ownersWorld } from '../packs/owners-world.js';
import { chronologyWorld, type ChronologyWorld } from '../chronology/world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

describe('f14-prose on the mock', () => {
  let w: ChronologyWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(
      await chronologyWorld({
        base: (x) => ownersWorld({ ...x, toolModes: 'seed' }),
        env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }) },
        limits: { 'key-min': 5000, 'write-min': 2000 },
      }),
    );
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (P1 to P5), and the throwaway pages are gone', async () => {
    const items = await runF14Check(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatF14Report(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['P1 pass', 'P2 pass', 'P3 pass', 'P4 pass', 'P5 pass', 'cleanup pass']);
    expect(items.find((i) => i.id === 'P3')?.detail, report).toMatch(/^F14 MAP cmm_/);
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f14 /.test(r.name)),
      report,
    ).toEqual([]);
  });
});
