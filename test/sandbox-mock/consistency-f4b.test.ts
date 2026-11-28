/**
 * CR-2026-11-R4 (the owner's request S): the `consistency-f4b` sandbox check (`test/sandbox/consistency-f4b.ts`, F1 to
 * F6) run against the mock LegendKeeper in the ordinary suite, through the same runtime and harness as the owner's run
 * (`createSoakRuntime` pointed at the mock, `copyBridgeState` from the F4b world's database, the raw client of
 * `f4b-probe.ts`): every item must pass, and the throwaway index is gone afterwards. Its F2 reached the owner broken (a
 * governed create of a canon page, which the canon guard rightly refused); here it would have failed the build first.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatConsistencyReport, runConsistencyCheck } from '../sandbox/consistency-f4b.js';
import { f4bWorld, type F4bWorld } from '../consistency/world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';
import { LIVE, makeLiveLike } from './live-like.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

describe('consistency-f4b on the mock', () => {
  let w: F4bWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await f4bWorld());
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (F1 to F6), and the throwaway index is gone afterwards', async () => {
    const items = await runConsistencyCheck(on.sb, on.raw, { bridgeDbPath: on.bridgeDbPath });
    const report = formatConsistencyReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['F1 pass', 'F2 pass', 'F3 pass', 'F4 pass', 'F5 pass', 'F6 pass']);
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /^lk-bridge f4b /.test(r.name)),
      report,
    ).toEqual([]);
    // R4.1: no full snapshot of the test world (the owner's run hung on one): the temporary database's only full
    // snapshot is the empty base, and the probe's three pages are one change snapshot over it.
    const snaps = on.sb.runtime.snapshots.index;
    expect(snaps.snapshots(on.sb.projectId, { kind: 'full', limit: 10 }).map((x) => x.pages)).toEqual([0]);
    expect(
      snaps
        .snapshots(on.sb.projectId, { kind: 'change', limit: 50 })
        .some((x) => x.trigger.check === 'consistency-f4b' && x.pages === 3),
    ).toBe(true);
  });
});

/**
 * R4 A4-07: the same run on a LIVE-LIKE copy: the owner's whole state, not the seed's (test/sandbox-mock/live-like.ts,
 * `LIVE`: the supplementary list changed, the vocabulary and the index tag rule published, Territory and Nation seeded,
 * the switches set, the governance read from `arkona`).
 */
describe('consistency-f4b on the mock, a live-like copy', () => {
  let w: F4bWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await f4bWorld());
    await makeLiveLike(w, LIVE);
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (F1 to F6) on the owner’s state, and the throwaway index is gone', async () => {
    const items = await runConsistencyCheck(on.sb, on.raw, { bridgeDbPath: on.bridgeDbPath });
    const report = formatConsistencyReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['F1 pass', 'F2 pass', 'F3 pass', 'F4 pass', 'F5 pass', 'F6 pass']);
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /^lk-bridge f4b /.test(r.name)),
      report,
    ).toEqual([]);
    expect(
      on.sb.runtime.snapshots.index
        .snapshots(on.sb.projectId, { kind: 'full', limit: 10 })
        .map((x) => x.pages),
    ).toEqual([0]);
  });
});
