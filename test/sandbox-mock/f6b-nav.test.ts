/**
 * v3 F6b (ADR 0079; R4's rule: every sandbox check runs in the ordinary suite against the mock): the `f6b-nav` sandbox
 * check (test/sandbox/f6b-nav.ts, N0 to N7) against the faithful mock, through the same runtime and harness as the
 * owner's run: every item passes, the world's own governance is never written, and the throwaway index is gone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatNavReport, runNavCheck } from '../sandbox/f6b-nav.js';
import { retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { makeFaithful } from './faithful.js';
import { expectEveryItemPasses, sandboxOnMock, type OnMock } from './harness.js';
import { LIVE, LIVE_WORDS, makeLiveLike, OLDER_FORM } from './live-like.js';

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

describe('f6b-nav on the mock', () => {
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

  it('every item passes (N0 to N7); the world’s governance untouched; the throwaway index gone', async () => {
    const governance = w.stack.runtime.packs.get('arkona')!.governance;
    const before = governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null));
    const items = await runNavCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatNavReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['N0 pass', 'N1 pass', 'N2 pass', 'N3 pass', 'N4 pass', 'N5 pass', 'N6 pass', 'N7 pass']);
    expect(items.find((i) => i.id === 'N7')?.detail, report).toContain('order NAV, INDEX, source');
    expect(governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null))).toEqual(
      before,
    );
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f6b/.test(r.name)),
      report,
    ).toEqual([]);
  });
});

/**
 * R4 A4-02: the owner's case. The index tag rule was published from a section in the older form (a story line, no
 * Narratives line) and approved, so the copied rule records no Narratives line. The throwaway page must state it in that
 * form (the current form, the Narratives line, read as another rule: offered as a new version, refusing the approval,
 * and N0 failed), and N4 reads back all three parts.
 */
describe('f6b-nav on the mock, the index tag rule published in its older form', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    const live = await makeLiveLike(w, { indexTags: OLDER_FORM });
    expect(live.indexTags).toMatchObject({ status: 'published', navTag: 'Navigation' });
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes; N0 writes the older form and N4 reads it back exactly', async () => {
    const items = await runNavCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatNavReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['N0 pass', 'N1 pass', 'N2 pass', 'N3 pass', 'N4 pass', 'N5 pass', 'N6 pass', 'N7 pass']);
    expect(items.find((i) => i.id === 'N0')?.detail, report).toMatch(
      /Navigation and Subject Index Tags \(published: Navigation; the older form, a story line\)/,
    );
    expect(items.find((i) => i.id === 'N4')?.detail, report).toBe(
      'already published (copied); read back exactly',
    );
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f6b/.test(r.name)),
      report,
    ).toEqual([]);
  });
});

/**
 * R4 A4-04: the owner's case. The index tag rule is published with the owner's own words (navigation tag Routing, the
 * character index's Person), so on the copy those are the rule's: N1 tags the probes and N7 reads them back with the
 * APPROVED rule's words (with the seed's Navigation and Character, N7 failed: the fixes wrote the owner's words).
 */
describe('f6b-nav on the mock, the index tag rule published with the owner’s words', () => {
  let w: RetagWorld;
  let on: OnMock;
  beforeAll(async () => {
    w = makeFaithful(await retagWorld());
    const live = await makeLiveLike(w, { indexTags: { ...LIVE_WORDS, narrativeGrammar: true } });
    expect(live.indexTags).toEqual({ status: 'published', navTag: 'Routing', character: 'Person' });
    on = await sandboxOnMock(w.stack);
  });
  afterAll(async () => {
    await on?.close();
    await w?.close();
  });

  it('every item passes; the probes carry, and are fixed to, the owner’s words', async () => {
    const items = await runNavCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatNavReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['N0 pass', 'N1 pass', 'N2 pass', 'N3 pass', 'N4 pass', 'N5 pass', 'N6 pass', 'N7 pass']);
    expect(items.find((i) => i.id === 'N1')?.detail, report).toMatch(/\(Person\), race \w+ \(Routing\)/);
    expect(items.find((i) => i.id === 'N7')?.detail, report).toMatch(
      /^LIVE race "\[NAV\] .*" \[Routing\]; person "\[INDEX\] .*" \[Person\]; order NAV, INDEX, source$/,
    );
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f6b/.test(r.name)),
      report,
    ).toEqual([]);
  });
});

/**
 * R4 A4-07: the same run on a LIVE-LIKE copy: the owner's whole state, not the seed's (test/sandbox-mock/live-like.ts,
 * `LIVE`: the supplementary list changed, the vocabulary and the index tag rule published, Territory and Nation seeded,
 * the switches set, the governance read from `arkona`).
 */
describe('f6b-nav on the mock, a live-like copy', () => {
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

  it('every item passes (N0 to N7) on the owner’s state; the world’s governance untouched; the index gone', async () => {
    const governance = w.stack.runtime.packs.get('arkona')!.governance;
    const before = governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null));
    const items = await runNavCheck(on.sb, on.raw, 'test', { bridgeDbPath: on.bridgeDbPath });
    const report = formatNavReport(items);
    expectEveryItemPasses(items, report);
    expect(
      items.map((i) => `${i.id} ${i.verdict}`),
      report,
    ).toEqual(['N0 pass', 'N1 pass', 'N2 pass', 'N3 pass', 'N4 pass', 'N5 pass', 'N6 pass', 'N7 pass']);
    expect(items.find((i) => i.id === 'N7')?.detail, report).toContain('[Routing]; person');
    expect(governance.map((g) => JSON.stringify(w.repo.blocks.get(g.documentId)?.blocks ?? null))).toEqual(
      before,
    );
    expect(
      [...w.repo.res.values()].filter((r) => r.deletedAt === null && /lk-bridge f6b/.test(r.name)),
      report,
    ).toEqual([]);
  });
});
