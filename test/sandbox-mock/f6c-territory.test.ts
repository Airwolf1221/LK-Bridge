/**
 * v3 F6c (ADR 0080; R4's rule: every sandbox check runs in the ordinary suite against the mock): the `f6c-territory`
 * sandbox check (test/sandbox/f6c-territory.ts, T0 to T5) against the faithful mock, through the same runtime and
 * harness as the owner's run: every item passes, the world's own governance is never written, and the throwaway index
 * is gone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatTerritoryReport, runTerritoryCheck } from '../sandbox/f6c-territory.js';
import { retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';
import { LIVE, LIVE_SWITCHES, LIVE_TREE, makeLiveLike, roleRows } from './live-like.js';
import { ProjectStore } from '../../src/projects/index.js';
import { PROJECT } from '../tools/helpers.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

describe('f6c-territory on the mock', () => {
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

  it('every item passes (T0 to T5); the world’s governance untouched; the throwaway index gone', async () => {
    const governance = w.stack.runtime.packs.get('arkona')!.governance;
    const before = governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null));
    const items = await runTerritoryCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTerritoryReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T0 pass', 'T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass']);
    expect(items.find((i) => i.id === 'T5')?.detail, report).toMatch(/Military & Technology/);
    expect(governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null))).toEqual(
      before,
    );
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f6c/.test(r.name)),
      report,
    ).toEqual([]);
  });
});

/**
 * R4 A4-03: the owner's case. The per-project switches are the owner's, as copied, and the owner has switched
 * `nation_subindex_nonstandard` off on `test`: T0 switches the two codes T4 applies on in the temporary database and
 * prints the copied values (the code reported nothing, and T4 failed: "0 rename finding(s), expected 2").
 */
describe('f6c-territory on the mock, the owner’s switches (one off)', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    const live = await makeLiveLike(w, { switches: LIVE_SWITCHES });
    expect(live.switches).toMatchObject({ checkNationSubindexNames: false, checkTerritoryCategories: true });
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes; T0 prints the copied switches and switches both on, the bridge’s own left as they are', async () => {
    const items = await runTerritoryCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTerritoryReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T0 pass', 'T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass']);
    expect(items.find((i) => i.id === 'T0')?.detail, report).toMatch(
      /copied switches: checkNationSubindexNames off, checkTerritoryCategories on; each on in the temporary database$/,
    );
    // Only the temporary database is switched: the bridge's (the world's) keeps the owner's value.
    expect(new ProjectStore(w.stack.db).byId(PROJECT)?.settings).toMatchObject({
      checkNationSubindexNames: false,
    });
  });
});

/**
 * R4 A4-05: the owner's case. Territory and Nation are seeded on `test` with their role bindings, one of them the owner's
 * mapping of a subindex no name matches. The copy must carry the bindings (registry_roles): without them T2's "Add
 * missing" derived them again by name in the copy (origin `add_missing`, a nation subindex `needs_review`), and the
 * owner's mapping was lost from it.
 */
describe('f6c-territory on the mock, Territory and Nation seeded with roles', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    const live = await makeLiveLike(w, { registry: true });
    expect(live.bindings.find((b) => b.node_id === LIVE_TREE.court)).toMatchObject({
      role: 'Household & Court',
      status: 'ok',
    });
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes; the temporary database keeps every binding of the bridge’s, unchanged', async () => {
    const items = await runTerritoryCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTerritoryReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T0 pass', 'T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass']);
    expect(on.sb.projectId).toBe(PROJECT);
    const bridge = roleRows(w.stack.db);
    expect(bridge.length).toBe(Object.keys(LIVE_TREE.categories).length + 2);
    expect(roleRows(on.sb.db), report).toEqual(expect.arrayContaining(bridge));
  });
});

/**
 * R4 A4-07: the same run on a LIVE-LIKE copy: the owner's whole state, not the seed's (test/sandbox-mock/live-like.ts,
 * `LIVE`: the supplementary list changed, the vocabulary and the index tag rule published, Territory and Nation seeded,
 * the switches set, the governance read from `arkona`).
 */
describe('f6c-territory on the mock, a live-like copy', () => {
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

  it('every item passes (T0 to T5) on the owner’s state; governance untouched; the bindings kept; the index gone', async () => {
    const governance = w.stack.runtime.packs.get('arkona')!.governance;
    const before = governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null));
    const items = await runTerritoryCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatTerritoryReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['T0 pass', 'T1 pass', 'T2 pass', 'T3 pass', 'T4 pass', 'T5 pass']);
    expect(items.find((i) => i.id === 'T5')?.detail, report).toMatch(/Military & Technology/);
    expect(governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null))).toEqual(
      before,
    );
    expect(roleRows(on.sb.db), report).toEqual(expect.arrayContaining(roleRows(w.stack.db)));
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f6c/.test(r.name)),
      report,
    ).toEqual([]);
  });
});
