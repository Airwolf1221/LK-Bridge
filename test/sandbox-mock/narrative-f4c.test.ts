/**
 * CR-2026-11-R4 (the owner's request S): the `narrative-f4c` sandbox check (`test/sandbox/narrative-f4c.ts`) run against
 * the mock LegendKeeper in the ordinary suite, through the same runtime and harness as the owner's run: every item must
 * pass. Twice: with Main CANON already under Narratives (found), and without it (made with the raw client, then deleted).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatNarrativeReport, runNarrativeCheck } from '../sandbox/narrative-f4c.js';
import { N, narrativeWorld, NT, type NarrativeWorld } from '../narrative/world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';
import { LIVE, makeLiveLike } from './live-like.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

describe.each([
  { main: true, label: 'Main CANON found' },
  { main: false, label: 'Main CANON made by the check' },
])('narrative-f4c on the mock ($label)', ({ main }) => {
  let w: NarrativeWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = await narrativeWorld({ main });
    // LegendKeeper as the owner's runs established it (`makeFaithful`): blocks given ids, mentions' names filled in, the
    // test world's own calendar, every page made during the run with its sidebar.
    makeFaithful(w);
    // CR-2026-11-R4: a template copy as LegendKeeper makes one (its documents and their content, in an order it does not
    // state): the Chapter template has a second page document, listed first in a copy (N3's failure on the owner's run).
    w.repo.outside.addDocument(NT.chapter, 'Draft Notes', 'page');
    w.repo.copyTemplateDocuments = 'reversed';
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (C1, N1 to N5), and the throwaway story is gone afterwards', async () => {
    const items = await runNarrativeCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    expectEveryItemPasses(items, formatNarrativeReport(items));
    // Nothing the check made is left on the mock (its story, and Main CANON when it made it).
    const left = [
      ...(w.repo as unknown as { res: Map<string, { name: string; deletedAt: string | null }> }).res.values(),
    ]
      .filter((r) => r.deletedAt === null && /lk-bridge f4c check/.test(r.name))
      .map((r) => r.name);
    expect(left).toEqual([]);
    if (!main)
      expect(w.repo.children(N.narratives).filter((r) => r.name === '[INDEX] Main CANON')).toEqual([]);
    // R4.1: N5 snapshots the story's own pages, never the test world: the only full snapshot is the empty base.
    expect(
      on.sb.runtime.snapshots.index
        .snapshots(on.sb.projectId, { kind: 'full', limit: 10 })
        .map((x) => x.pages),
    ).toEqual([0]);
  });
});

/**
 * R4 A4-07: the same run on a LIVE-LIKE copy: the owner's whole state, not the seed's (test/sandbox-mock/live-like.ts,
 * `LIVE`: the supplementary list changed, the vocabulary and the index tag rule published, Territory and Nation seeded,
 * the switches set, the governance read from `arkona`).
 */
describe('narrative-f4c on the mock, a live-like copy (Main CANON found)', () => {
  let w: NarrativeWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = await narrativeWorld({ main: true });
    makeFaithful(w);
    w.repo.outside.addDocument(NT.chapter, 'Draft Notes', 'page');
    w.repo.copyTemplateDocuments = 'reversed';
    await makeLiveLike(w, LIVE);
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes (C1, N1 to N5) on the owner’s state, and the throwaway story is gone', async () => {
    const items = await runNarrativeCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatNarrativeReport(items);
    expectEveryItemPasses(items, report);
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f4c check/.test(r.name)),
      report,
    ).toEqual([]);
    expect(
      on.sb.runtime.snapshots.index
        .snapshots(on.sb.projectId, { kind: 'full', limit: 10 })
        .map((x) => x.pages),
    ).toEqual([0]);
  });
});
