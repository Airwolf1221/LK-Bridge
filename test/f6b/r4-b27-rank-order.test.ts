/**
 * R4 B27 (the owner's live case): `out_of_order`'s fix compared the page's place against the listing's order, not the
 * visible one. Under "[NAV] Mehranan Empire Institutions" the audit (from the snapshot, by rank) reported
 * "[BSRC] Governance Cultivation - Education" (govcul31, rank PT2) before "[BSRC] General Imperial Cultivation -
 * Education" (gicult31, rank PTW), which is right: LegendKeeper orders ranks by code unit, digits before letters, and
 * shows them in that order. "Apply fix…" answered "The page is already in its [NAV]-first place": the fix read the
 * parent's children from `listResources`, which lists them by id (gicult31 before govcul31), and took that for the
 * page's place.
 *
 * Against the mock LegendKeeper (the retag world, never fetched), with T11's order in force (the approved pack):
 * - the shared table (test/tree/rank-cases.ts): for every case LegendKeeper can hold, its own order, the snapshot's
 *   (what the audit judges), the tree's and the live listing put in sibling order are the same;
 * - the owner's case: the audit reports govcul31; the fix moves it after gicult31 and verifies the place; the next
 *   audit has no finding.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { approve } from '../packs/world.js';
import { PROJECT, retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { PINNED } from '../packs/owners-world.js';
import { ROOT } from '../discover/world.js';
import { buildModel, sourceOf } from '../../src/audits/reader.js';
import { childrenByRank } from '../../src/audits/snapshot-tree.js';
import { inSiblingOrder } from '../../src/tree/rank.js';
import { RANK_CASES } from '../tree/rank-cases.js';

vi.setConfig({ testTimeout: 180_000 });

const B = {
  institutions: 'mehinst1', // [NAV] Mehranan Empire Institutions
  general: 'gicult31', // [BSRC] General Imperial Cultivation - Education, rank PTW
  governance: 'govcul31', // [BSRC] Governance Cultivation - Education, rank PT2
} as const;

const NAMES: Record<string, string> = {
  [B.general]: '[BSRC] General Imperial Cultivation - Education',
  [B.governance]: '[BSRC] Governance Cultivation - Education',
};

/** The world's cases (LegendKeeper gives every page a non-empty rank), each under a [NAV] parent of its own. */
const CASES = RANK_CASES.filter((c) => !c.unitOnly).map((c, i) => ({
  ...c,
  parentId: c.siblings.some((s) => s.id === B.governance) ? B.institutions : `b27case${i}`,
}));

let w: RetagWorld;
const rt = () => w.stack.runtime;
const ids = (xs: readonly { id: string }[]) => xs.map((x) => x.id);
const openOrder = () =>
  rt()
    .audits.store.list(PROJECT, { code: ['out_of_order'], state: 'open', limit: 500 })
    .findings.filter((f) => f.pageId === B.general || f.pageId === B.governance);

beforeAll(async () => {
  w = await retagWorld({
    bulk: 40,
    seed: (world) => {
      const r = world.repo;
      for (const c of CASES) {
        r.seed({
          id: c.parentId,
          name: c.parentId === B.institutions ? '[NAV] Mehranan Empire Institutions' : `[NAV] B27 ${c.what}`,
          parentId: ROOT,
          tags: ['Navigation'],
        });
        // Seeded in id order, then given the case's ranks (LegendKeeper's, not the mock's own).
        for (const s of c.siblings) {
          r.seed({
            id: s.id,
            name: NAMES[s.id] ?? `[BSRC] B27 Sibling ${s.id}`,
            parentId: c.parentId,
            tags: ['Culture'],
            referenceType: 'General Source',
          });
          r.live(s.id)!.rank = s.rank!;
        }
      }
    },
  });
  // T11's order ([NAV] first) in force, as the f6b seed approves it: the Tagging Standard pins the new section.
  const packs = rt().packs;
  packs.store.setGovernance(
    'arkona',
    packs
      .get('arkona')!
      .governance.map((g) =>
        g.key === 'tagging-standard'
          ? { ...g, sections: [...PINNED.tagging, 'Navigation and Subject Index Tags'] }
          : g,
      ),
  );
  await packs.commands.approve('owner', 'arkona');
  expect(rt().indexClassify.auditInput(PROJECT)).toMatchObject({ navOrdering: true });
  await w.snapshot();
});
afterAll(async () => w?.close());

describe('one table: LegendKeeper’s order, the snapshot, the tree and the live listing agree (R4 B27)', () => {
  it('every case LegendKeeper can hold, through every side', async () => {
    const built = await buildModel(sourceOf(rt().snapshots), PROJECT, { propertiesName: 'PROPERTIES' });
    if (!built.ok) throw new Error(`no model: ${built.reason}`);
    const snapshotKids = childrenByRank(built.model);
    for (const c of CASES) {
      const label = `${c.what} (under ${c.parentId})`;
      // LegendKeeper's own order (the mock shows its pages by rank).
      expect(ids(w.repo.children(c.parentId)), label).toEqual(c.order);
      // The snapshot side: what the audit judges.
      expect(ids(snapshotKids.get(c.parentId) ?? []), label).toEqual(c.order);
      // The tree (SQL).
      expect(ids(rt().tree.queries.children(PROJECT, c.parentId).data), label).toEqual(c.order);
      // The live side: the listing, through the governed read, comes in id order; put in sibling order it agrees.
      const r = await w.callRead('lk_api_read', {
        project: 'test',
        operationId: 'listResources',
        params: { query: { parentId: c.parentId, limit: 100 } },
        detail: 'full',
      });
      expect(r.isError, r.text).toBe(false);
      // The tool's result is the listing as LegendKeeper answered it: { data, hasMore, nextCursor }.
      const listed = (r.body.result as { data: { id: string; rank: string }[] }).data.map(({ id, rank }) => ({
        id,
        rank,
      }));
      expect(ids(listed), `${label}: the listing’s own order`).toEqual(ids(c.siblings));
      expect(ids(inSiblingOrder(listed)), label).toEqual(c.order);
    }
  });
});

describe('the owner’s case: ids gicult31/govcul31, ranks PTW/PT2, under a [NAV] (R4 B27)', () => {
  it('the audit reports Governance Cultivation out of [NAV]-first order, belonging after General Imperial Cultivation', () => {
    const f = openOrder();
    expect(
      f.map((x) => [x.pageId, x.message]),
      JSON.stringify(w.repo.children(B.institutions).map((c) => [c.id, c.rank])),
    ).toEqual([[B.governance, expect.stringMatching(/\[NAV\] first/) as unknown]]);
    expect(f[0]!.message).toMatch(/belongs after “General Imperial Cultivation - Education”/);
    expect(f[0]!.fix?.args).toMatchObject({ pageId: B.governance, parentId: B.institutions, order: 'nav' });
  });

  it('Apply fix moves the page after General Imperial Cultivation and verifies its place (it was “already in its place”)', async () => {
    const f = openOrder()[0]!;
    const r = await rt().audits.proposeFix('owner', PROJECT, f.id, {});
    // Before R4 B27: { status: 'nothing_to_do', message: 'The page is already in its [NAV]-first place.' }.
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'proposal_captured', fix: 'move_resource' });
    if (r.status !== 'proposal_captured') return;
    // The planned move: after gicult31, and the place the verify step checks (read back by rank).
    const ops = rt().policy.proposals.detail(r.proposalId)!.ops;
    const move = ops.find((s) => s.op === 'moveResource')!.params as { body: unknown };
    expect(move.body).toEqual({ parentId: B.institutions, after: B.general });
    const verify = ops.find((s) => s.op === 'bridge.verify')!.params as {
      body: { targets: { placement?: unknown }[] };
    };
    expect(verify.body.targets[0]!.placement).toEqual({
      parentId: B.institutions,
      after: B.general,
      before: null,
    });
    const before = w.repo.mutations.length;
    const done = await approve(w, r.proposalId);
    expect(done.job?.status, JSON.stringify(done.job?.lastError)).toBe('succeeded');
    // Verified: the place read back (by rank) is the planned one. A mismatch would not fail the job; it is an error row.
    expect(done.job?.result).toMatchObject({ verified: true });
    expect(w.repo.mutations.slice(before)).toEqual([{ op: 'moveResource', id: B.governance }]);
    expect(ids(w.repo.children(B.institutions))).toEqual([B.general, B.governance]);
  });

  it('the next audit has no finding on either page; the fix is gone', async () => {
    await w.snapshot();
    expect(openOrder()).toEqual([]);
  });
});
