/**
 * v3 F5a (ADR 0067; R4's rule: every sandbox check runs in the ordinary suite against the mock): the `tagging-f5a`
 * sandbox check (`test/sandbox/tagging-f5a.ts`, T1 to T6) run against the mock LegendKeeper, through the same runtime
 * and harness as the owner's run: every item must pass, and the throwaway index is gone afterwards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatTaggingReport, runTaggingCheck } from '../sandbox/tagging-f5a.js';
import { retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';
import { LIVE, LIVE_SUPPLEMENTARY, makeLiveLike } from './live-like.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

describe('tagging-f5a on the mock', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (T1 to T6), and the throwaway index is gone afterwards', async () => {
    const items = await runTaggingCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTaggingReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass', 'T6 pass']);
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f5a/.test(r.name)),
      report,
    ).toEqual([]);
    // R4.1: no full snapshot of the test world: the temporary database's only full snapshot is the empty base.
    expect(
      on.sb.runtime.snapshots.index
        .snapshots(on.sb.projectId, { kind: 'full', limit: 10 })
        .map((x) => x.pages),
    ).toEqual([0]);
  });
});

/**
 * R4 A4-01: the owner's case. The owner changed the Approved Supplementary Tags (Cosmology off, Prehistory on) and
 * approved the version the governance check offered, so the copied pack's list is not the seed's. The throwaway page
 * must state that list (the seed's 23 November sentence was offered as a new version and refused the approval,
 * NEW_VERSION_OFFERED, failing T1), and T3 takes its expectation from it.
 */
describe('tagging-f5a on the mock, the owner’s Approved Supplementary Tags', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    const live = await makeLiveLike(w, { supplementary: LIVE_SUPPLEMENTARY });
    expect(live.supplementary).toEqual(LIVE_SUPPLEMENTARY);
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes, T1 reads the approved list and T3 expects its first tag', async () => {
    const items = await runTaggingCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTaggingReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass', 'T6 pass']);
    expect(items.find((i) => i.id === 'T1')?.detail, report).toMatch(
      /supplementary: Chronology, Setting Framework, Prehistory; the probe carries Chronology$/,
    );
    expect(items.find((i) => i.id === 'T3')?.detail, report).toMatch(
      /: CANON, Chronology → CANON, Law, Chronology$/,
    );
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f5a/.test(r.name)),
      report,
    ).toEqual([]);
  });
});

/**
 * R4 A4-07: the same run on a LIVE-LIKE copy: the owner's whole state, not the seed's (test/sandbox-mock/live-like.ts,
 * `LIVE`: the supplementary list changed, the vocabulary and the index tag rule published, Territory and Nation seeded,
 * the switches set, the governance read from `arkona`).
 */
describe('tagging-f5a on the mock, a live-like copy', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    await makeLiveLike(w, LIVE);
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (T1 to T6) on the owner’s state, and the throwaway index is gone', async () => {
    const items = await runTaggingCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTaggingReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass', 'T6 pass']);
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f5a/.test(r.name)),
      report,
    ).toEqual([]);
  });
});
