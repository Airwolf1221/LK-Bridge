/**
 * v3 F13 (ADR 0083; R4's rule: every sandbox check runs in the ordinary suite against the mock): the `f13-batch`
 * sandbox check (test/sandbox/f13-batch.ts, B0 to B5) against the faithful mock, through the same runtime and harness as
 * the owner's run: every item passes, the world's own governance is never written, and the throwaway pages are gone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatF13Report, runF13Check } from '../sandbox/f13-batch.js';
import { retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';
import { LIVE, makeLiveLike } from './live-like.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

describe('f13-batch on the mock', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld({ bulk: 20 }));
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (B0 to B5); the world’s governance untouched; the throwaway pages gone', async () => {
    const governance = w.stack.runtime.packs.get('arkona')!.governance;
    const before = governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null));
    const items = await runF13Check(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatF13Report(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['B0 pass', 'B1 pass', 'B2 pass', 'B3 pass', 'B4 pass', 'B5 pass', 'cleanup pass']);
    expect(governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null))).toEqual(
      before,
    );
    expect(
      [...w.repo.res.values()].filter(
        (r) => r.deletedAt === null && /lk-bridge f13|Lkbf |Lkb Probe/.test(r.name),
      ),
      report,
    ).toEqual([]);
  });
});

/**
 * R4 A4-07: the same run on a LIVE-LIKE copy: the owner's whole state, not the seed's (test/sandbox-mock/live-like.ts,
 * `LIVE`: the vocabulary and the index tag rule published, Territory and Nation seeded, the governance read from
 * `arkona`), so the territory's entry and roles are recorded too.
 */
describe('f13-batch on the mock, a live-like copy', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld({ bulk: 20 }));
    await makeLiveLike(w, LIVE);
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (B0 to B5) on the owner’s state (Territory and Nation seeded); the world’s governance untouched; the throwaway pages gone', async () => {
    const governance = w.stack.runtime.packs.get('arkona')!.governance;
    const before = governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null));
    const items = await runF13Check(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatF13Report(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['B0 pass', 'B1 pass', 'B2 pass', 'B3 pass', 'B4 pass', 'B5 pass', 'cleanup pass']);
    expect(governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null))).toEqual(
      before,
    );
    expect(
      [...w.repo.res.values()].filter(
        (r) => r.deletedAt === null && /lk-bridge f13|Lkbf |Lkb Probe/.test(r.name),
      ),
      report,
    ).toEqual([]);
  });
});
