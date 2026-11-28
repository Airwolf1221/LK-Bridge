/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- parsed JSON replies */
/**
 * R4 A1-04 (ADR 0080 C3 and C4: "two subindexes for one role: merge or re-map first … neither is renamed"), against the
 * mock LegendKeeper (the retag world, never fetched). The reviewer's case: Cantha has "[NAV] Government & Institutions"
 * (an approved variant of Government & Administration) and "[NAV] Government & Administration" (the role itself).
 *
 * - the report shows the collision on both rows; Accept and Map of either into that role are refused (`COLLISION`,
 *   naming the other subindex), on the service and on the dashboard's route, and nothing is recorded;
 * - "…for every page with this name": the row the owner acted on is refused when its nation holds the role already;
 *   another nation's row that would collide is skipped (`collision`, naming the other subindex), the rest mapped;
 * - `nation_subindex_nonstandard` takes the report's collision set: a decision on a colliding row (one recorded before
 *   this refusal existed, or a sibling that appeared after the decision) is never renamed;
 * - a re-map resolves it: one of the two mapped to another role, the other can be accepted, and both are renamed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT, retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { ROOT } from '../discover/world.js';
import { ownerHttp, type OwnerHttp } from '../automation/helpers.js';
import { NationTaxonomyError } from '../../src/packs/nations/service.js';
import { unifiedName } from '../../src/packs/nations/roles.js';

vi.setConfig({ testTimeout: 180_000 });

const D = {
  continents: 'a104cnt1',
  zarvia: 'a104zar1',
  polities: 'a104pol1',
  cantha: 'a104can1',
  govInst: 'a104gin1', // [NAV] Government & Institutions → Government & Administration (a variant)
  govAdm: 'a104gad1', // [NAV] Government & Administration → the role itself
  cNav: 'a104cnv1', // [NAV] Military & Naval Affairs → unmatched
  jabal: 'a104jab1',
  jMil: 'a104jml1', // [NAV] Military & Technology → the role itself
  jNav: 'a104jnv1', // [NAV] Military & Naval Affairs → unmatched (the same name as cNav)
  jInst: 'a104jin1', // [NAV] Institutions → accepted first; its colliding sibling appears later
  jSchools: 'a104jsc1', // [NAV] Institutions & Education → Institutions (a variant), seeded after the decision
} as const;
const GA = 'Government & Administration';
const MT = 'Military & Technology';

let w: RetagWorld;
let http: OwnerHttp;
const rt = () => w.stack.runtime;
const svc = () => rt().nationTaxonomy;
const rowOf = async (id: string) => {
  await svc().prepare(PROJECT);
  return svc().row(PROJECT, id)!;
};
const findings = (code: string) =>
  rt().audits.store.list(PROJECT, { code: [code], state: 'open', limit: 500 }).findings;
const refusal = (f: () => unknown): NationTaxonomyError => {
  try {
    f();
  } catch (e) {
    if (e instanceof NationTaxonomyError) return e;
    throw e;
  }
  throw new Error('not refused');
};

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => {
      const r = world.repo;
      const idx = (id: string, name: string, parentId: string, tags: string[] = ['Navigation']) =>
        r.seed({ id, name, parentId, tags });
      idx(D.continents, '[NAV] Arkona’s Continents', ROOT);
      idx(D.zarvia, '[INDEX] Zarvia', D.continents, ['Place']);
      idx(D.polities, '[NAV] Zarvia Polities', D.zarvia);
      idx(D.cantha, '[INDEX] Kingdom of Cantha', D.polities, ['Polity']);
      idx(D.govInst, '[NAV] Government & Institutions', D.cantha);
      idx(D.govAdm, '[NAV] Government & Administration', D.cantha);
      idx(D.cNav, '[NAV] Military & Naval Affairs', D.cantha);
      idx(D.jabal, '[INDEX] Jabal al-Noor', D.polities, ['Polity']);
      idx(D.jMil, '[NAV] Military & Technology', D.jabal);
      idx(D.jNav, '[NAV] Military & Naval Affairs', D.jabal);
      idx(D.jInst, '[NAV] Institutions', D.jabal);
    },
  });
  await rt().packs.commands.approve('owner', 'arkona');
  await w.snapshot();
  http = ownerHttp(w);
  http.stepUp();
});
afterAll(async () => w?.close());

describe('the reviewer’s case: two children of Cantha for Government & Administration', () => {
  it('the report shows the collision on both rows', async () => {
    const gi = await rowOf(D.govInst);
    const ga = await rowOf(D.govAdm);
    expect(gi).toMatchObject({ status: 'proposed', role: GA, match: { via: 'variant' } });
    expect(ga).toMatchObject({ status: 'proposed', role: GA, match: { via: 'role' } });
    expect(gi.collision.map((c) => c.id)).toEqual([D.govAdm]);
    expect(ga.collision.map((c) => c.id)).toEqual([D.govInst]);
  });

  it('Accept of either is refused (COLLISION), naming the other subindex; nothing is recorded', async () => {
    const e = refusal(() => svc().decide('owner', PROJECT, { pageId: D.govInst, action: 'accept' }));
    expect(e.code).toBe('COLLISION');
    expect(e.message).toContain('[NAV] Government & Administration');
    expect(e.details).toMatchObject({ role: GA, with: [{ id: D.govAdm }] });
    const f = refusal(() => svc().decide('owner', PROJECT, { pageId: D.govAdm, action: 'accept' }));
    expect(f.code).toBe('COLLISION');
    expect(f.message).toContain('[NAV] Government & Institutions');
    expect(svc().decisions.decision(PROJECT, D.govInst)).toBeNull();
    expect(svc().decisions.decision(PROJECT, D.govAdm)).toBeNull();
    // The dashboard's route says the same (409), and records nothing either.
    const r = await http.post('/nation-subindexes/decide', {
      pageId: D.govInst,
      action: 'accept',
      confirm: true,
    });
    expect(r.status, JSON.stringify(r.json)).toBe(409);
    expect(r.json.error.code).toBe('COLLISION');
    expect(r.json.error.message).toContain('[NAV] Government & Administration');
    expect(svc().decisions.decision(PROJECT, D.govInst)).toBeNull();
  });

  it('Map into the role the other holds is refused too (COLLISION)', () => {
    const e = refusal(() =>
      svc().decide('owner', PROJECT, {
        pageId: D.govInst,
        action: 'map',
        role: 'government & administration',
      }),
    );
    expect(e.code).toBe('COLLISION');
    expect(e.message).toContain('[NAV] Government & Administration');
    // Neither specialist nor "not a subindex" gives a role: never a collision.
    expect(svc().decisions.decision(PROJECT, D.govInst)).toBeNull();
  });
});

describe('“…for every page with this name”', () => {
  it('maps the row whose nation does not hold the role; another nation’s row that would collide is skipped', async () => {
    const r = await http.post('/nation-subindexes/map-all', { pageId: D.cNav, role: MT, confirm: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.mapped).toBe(1);
    expect(r.json.decisions.map((d: any) => d.pageId)).toEqual([D.cNav]);
    expect(r.json.skipped).toEqual([
      { id: D.jNav, reason: 'collision', with: [{ id: D.jMil, name: '[NAV] Military & Technology' }] },
    ]);
    expect(svc().decisions.decision(PROJECT, D.jNav)).toBeNull();
    expect((await rowOf(D.cNav)).status).toBe('mapped');
  });

  it('the row the owner acted on is refused when its nation holds the role (COLLISION); nothing is written', async () => {
    const before = svc().decisions.decisions(PROJECT).length;
    const r = await http.post('/nation-subindexes/map-all', { pageId: D.jNav, role: MT, confirm: true });
    expect(r.status, JSON.stringify(r.json)).toBe(409);
    expect(r.json.error.code).toBe('COLLISION');
    expect(r.json.error.message).toContain('[NAV] Military & Technology');
    expect(svc().decisions.decisions(PROJECT)).toHaveLength(before);
    const e = refusal(() => svc().decide('owner', PROJECT, { pageId: D.jNav, action: 'map', role: MT }));
    expect(e.code).toBe('COLLISION');
    // A role no other child of Jabal holds is mapped.
    expect(
      svc().decide('owner', PROJECT, { pageId: D.jNav, action: 'map', role: 'Household & Court' }).row.status,
    ).toBe('mapped');
    // Idempotent: again from Cantha's row, Jabal's (decided now) is skipped as decided.
    const again = await http.post('/nation-subindexes/map-all', { pageId: D.cNav, role: MT, confirm: true });
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    expect(again.json.skipped).toEqual([{ id: D.jNav, reason: 'already_decided' }]);
  });
});

describe('nation_subindex_nonstandard takes the report’s collision set', () => {
  it('a decision on a colliding row (recorded before the refusal existed) is never renamed', async () => {
    // As the reviewed code let the owner record it: an accept on one of the two.
    const nation = (await rowOf(D.govInst)).nation;
    svc().decisions.put(PROJECT, 'owner', {
      pageId: D.govInst,
      nationId: D.cantha,
      pageName: '[NAV] Government & Institutions',
      action: 'accept',
      role: GA,
      proposedName: unifiedName(nation, GA),
      via: 'accept',
      reason: '',
    });
    expect((await rowOf(D.govInst)).collision.map((c) => c.id)).toEqual([D.govAdm]);
    await w.snapshot();
    const mine = findings('nation_subindex_nonstandard').filter(
      (f) => f.pageId === D.govInst || f.pageId === D.govAdm,
    );
    expect(mine.map((f) => [f.pageId, f.fix?.args?.to ?? null])).toEqual([]);
    // The mapped row with no collision is renamed as before.
    expect(findings('nation_subindex_nonstandard').find((f) => f.pageId === D.cNav)?.fix?.args).toMatchObject(
      {
        to: '[NAV] Kingdom of Cantha Military & Technology',
      },
    );
  });

  it('nor is one whose colliding sibling appeared after the decision', async () => {
    expect(svc().decide('owner', PROJECT, { pageId: D.jInst, action: 'accept' }).row.status).toBe('accepted');
    await w.snapshot();
    expect(
      findings('nation_subindex_nonstandard').find((f) => f.pageId === D.jInst)?.fix?.args,
    ).toMatchObject({
      to: '[NAV] Jabal al-Noor Institutions',
    });
    // A second Institutions subindex is made in Jabal (by hand, in LegendKeeper), and the tree sees it.
    w.repo.seed({
      id: D.jSchools,
      name: '[NAV] Institutions & Education',
      parentId: D.jabal,
      tags: ['Navigation'],
    });
    await rt().tree.sweep(PROJECT, 'manual');
    await rt().tree.whenIdle();
    expect((await rowOf(D.jInst)).collision.map((c) => c.id)).toEqual([D.jSchools]);
    await w.snapshot();
    expect(findings('nation_subindex_nonstandard').some((f) => f.pageId === D.jInst)).toBe(false);
  });
});

describe('a re-map resolves the collision', () => {
  it('one of the two mapped to another role; the other is then accepted; both are renamed', async () => {
    svc().undo('owner', PROJECT, D.govInst);
    const m = svc().decide('owner', PROJECT, { pageId: D.govInst, action: 'map', role: 'Institutions' });
    expect(m.row).toMatchObject({ status: 'mapped', role: 'Institutions', collision: [] });
    const a = svc().decide('owner', PROJECT, { pageId: D.govAdm, action: 'accept' });
    expect(a.row).toMatchObject({ status: 'accepted', role: GA, collision: [] });
    await w.snapshot();
    const byPage = new Map(findings('nation_subindex_nonstandard').map((f) => [f.pageId, f]));
    expect(byPage.get(D.govInst)?.fix?.args).toMatchObject({ to: '[NAV] Kingdom of Cantha Institutions' });
    expect(byPage.get(D.govAdm)?.fix?.args).toMatchObject({
      to: '[NAV] Kingdom of Cantha Government & Administration',
    });
  });
});
