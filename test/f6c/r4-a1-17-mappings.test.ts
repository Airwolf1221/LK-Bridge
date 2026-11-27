/**
 * R4 A1-17 (ADR 0080 C2: "the owner's mapping of an exact name is read first"; "F6b agrees"), against the mock
 * LegendKeeper (the retag world, never fetched). Cantha and Jabal al-Noor each have a child "[NAV] Military & Naval
 * Affairs", which matches no role. The owner maps Cantha's to Military & Technology (one row, not "for every page with
 * this name"):
 *
 * - F6b's classifier reads the mapping: Jabal's child of that name is proposed as a nation subindex;
 * - the Nation Subindexes report reads it too: Jabal's child is matched by the owner's mapping (not "unmatched"), with
 *   the role and the unified name;
 * - and "Add missing" binds it as Jabal's Military & Technology.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT, retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { ROOT } from '../discover/world.js';

vi.setConfig({ testTimeout: 180_000 });

const D = {
  continents: 'a117cnt1',
  zarvia: 'a117zar1',
  polities: 'a117pol1',
  cantha: 'a117can1',
  cNav: 'a117cnv1', // [NAV] Military & Naval Affairs, mapped by the owner
  jabal: 'a117jab1',
  jNav: 'a117jnv1', // [NAV] Military & Naval Affairs, undecided
} as const;
const MT = 'Military & Technology';

let w: RetagWorld;
const rt = () => w.stack.runtime;
const svc = () => rt().nationTaxonomy;
const reg = () => rt().registry.forProject(PROJECT).store;
const rowOf = async (id: string) => {
  await svc().prepare(PROJECT);
  return svc().row(PROJECT, id)!;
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
      idx(D.cNav, '[NAV] Military & Naval Affairs', D.cantha);
      idx(D.jabal, '[INDEX] Jabal al-Noor', D.polities, ['Polity']);
      idx(D.jNav, '[NAV] Military & Naval Affairs', D.jabal);
    },
  });
  await rt().packs.commands.approve('owner', 'arkona');
  await w.snapshot();
  // The owner's classification and the seed, before any mapping: neither child matches a role, so neither is bound.
  const ic = rt().indexClassify;
  await ic.prepare(PROJECT);
  for (const id of [D.zarvia, D.cantha, D.jabal])
    ic.decide('owner', PROJECT, { pageId: id, action: 'approve' });
  await ic.prepare(PROJECT);
  svc().seed('owner', PROJECT, 'territory', 'seed');
  svc().seed('owner', PROJECT, 'nation', 'seed');
  expect(reg().bindings(reg().entryBySource(D.jabal)!.id)).toEqual([]);
  expect((await rowOf(D.jNav)).status).toBe('unmatched');
  svc().decide('owner', PROJECT, { pageId: D.cNav, action: 'map', role: MT });
});
afterAll(async () => w?.close());

describe('the owner’s mapping of a name, read by both reports', () => {
  it('F6b’s classifier: Jabal’s child of the mapped name is proposed as a nation subindex', async () => {
    await rt().indexClassify.prepare(PROJECT);
    expect(rt().indexClassify.row(PROJECT, D.jNav)).toMatchObject({
      proposed: 'nav',
      rule: 'nation_subindex',
    });
  });

  it('the Nation Subindexes report: matched by the owner’s mapping, with its role and unified name', async () => {
    expect(await rowOf(D.jNav)).toMatchObject({
      status: 'proposed',
      decision: null,
      match: { role: MT, via: 'mapping', form: 'exact' },
      role: MT,
      proposedName: 'Jabal al-Noor Military & Technology',
    });
    // The mapped row itself keeps its decision.
    expect(await rowOf(D.cNav)).toMatchObject({ status: 'mapped', role: MT });
  });

  it('“Add missing” binds it as Jabal’s Military & Technology', async () => {
    rt().indexClassify.decide('owner', PROJECT, { pageId: D.jNav, action: 'approve' });
    await rt().indexClassify.prepare(PROJECT);
    svc().seed('owner', PROJECT, 'nation', 'add_missing');
    const jabal = reg().entryBySource(D.jabal)!;
    expect(reg().binding(jabal.id, MT)).toMatchObject({ nodeId: D.jNav, status: 'ok' });
    expect(reg().binding(reg().entryBySource(D.cantha)!.id, MT)).toMatchObject({ nodeId: D.cNav });
  });
});
