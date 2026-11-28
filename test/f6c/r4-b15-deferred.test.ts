/**
 * R4 B15: ADR 0080's two deferred items, end to end against the mock LegendKeeper (the retag world, never fetched).
 *
 * - `arkona_create_owner`'s `createSubindex`, once the Nation type is seeded, binds the subindex it makes as its nation's
 *   role when the job succeeds (as `create_index`'s role form does), so "Add missing" is not needed for it; a role
 *   bound to another index already is refused at planning with `ROLE_BOUND`, naming that index.
 * - F6b's classifier finds a nation by its Nation entry once the type is seeded, wherever its index now sits (as
 *   placement and the Nation Subindexes report do), so a nation moved out of its Polities index is still a nation and
 *   its children still its subindexes; an index directly in Polities without an entry is still a nation by position.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { PROJECT, retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { buildModels, ROOT } from '../discover/world.js';
import { ownerText } from '../packs/owners-world.js';

vi.setConfig({ testTimeout: 180_000 });

const D = {
  continents: 'b15cnts1',
  zarvia: 'b15zarv1',
  zPolities: 'b15zpol1',
  zRegions: 'b15zreg1',
  cantha: 'b15cant1', // [INDEX] Kingdom of Cantha, in Zarvia Polities
  cHalls: 'b15chal1', // [NAV] Cantha Council Halls: Government & Administration is bound to it by hand
  menkhet: 'b15menk1', // [INDEX] Menkhet, in Zarvia Polities when seeded; then moved into Zarvia Regions
  mInst: 'b15mins1', // [NAV] Menkhet Institutions, its subindex
  saba: 'b15saba1', // [INDEX] Kingdom of Saba, in Zarvia Polities: no entry (never approved)
} as const;

let w: RetagWorld;
let writer: Client;
const rt = () => w.stack.runtime;
const svc = () => rt().nationTaxonomy;
const reg = () => rt().registry.forProject(PROJECT).store;
const decideClass = (pageId: string) =>
  rt().indexClassify.decide('owner', PROJECT, { pageId, action: 'approve' });
const classified = async (pageId: string) => {
  await rt().indexClassify.prepare(PROJECT);
  return rt().indexClassify.row(PROJECT, pageId)!;
};

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => {
      const r = world.repo;
      const idx = (id: string, name: string, parentId: string, tags: string[] = ['Navigation']) =>
        r.seed({ id, name, parentId, tags });
      idx(D.continents, '[NAV] Arkona’s Continents', ROOT);
      idx(D.zarvia, '[INDEX] Zarvia', D.continents, ['Place']);
      idx(D.zPolities, '[NAV] Zarvia Polities', D.zarvia);
      idx(D.zRegions, '[NAV] Zarvia Regions', D.zarvia);
      idx(D.cantha, '[INDEX] Kingdom of Cantha', D.zPolities, ['Polity']);
      idx(D.cHalls, '[NAV] Cantha Council Halls', D.cantha);
      idx(D.menkhet, '[INDEX] Menkhet', D.zPolities, ['Polity']);
      idx(D.mInst, '[NAV] Menkhet Institutions', D.menkhet);
      idx(D.saba, '[INDEX] Kingdom of Saba', D.zPolities, ['Polity']);
    },
  });
  await rt().packs.commands.approve('owner', 'arkona');
  await w.snapshot();
  // The owner approves the territory and two nations, then seeds Territory and Nation (Saba is never approved).
  decideClass(D.zarvia);
  await rt().indexClassify.prepare(PROJECT);
  svc().seed('owner', PROJECT, 'territory', 'seed');
  decideClass(D.cantha);
  decideClass(D.menkhet);
  await rt().indexClassify.prepare(PROJECT);
  const seeded = svc().seed('owner', PROJECT, 'nation', 'seed');
  expect(seeded.created.map((e) => e.plural).sort()).toEqual(['Kingdom of Cantha', 'Menkhet']);
  writer = await w.stack.connect(w.stack.newToken('r4-b15-writer', 'write').token);
});
afterAll(async () => w?.close());

const institution = (over: Record<string, unknown>) => ({
  project: 'test',
  type: 'Institution',
  name: 'Royal Mint of Cantha',
  descriptor: 'Institution Reference',
  nation: 'Kingdom of Cantha',
  home: 'Kingdom of Cantha',
  status: 'authoritative',
  referenceType: 'Institution Reference',
  scope: 'The kingdom’s mint',
  temporalScope: '4A 100 - 4A 300',
  markdown: ownerText('The royal mint of Cantha.'),
  ...over,
});

describe('createSubindex binds its role (R4 B15)', () => {
  it('the job binds the new subindex as the nation’s role when it succeeds; the preview says so', async () => {
    const dry = await w.stack.call(
      writer,
      'arkona_create_owner',
      institution({ createSubindex: 'Kingdom of Cantha Institutions', dryRun: true }),
    );
    expect(dry.isError, dry.text).toBe(false);
    expect(dry.body.subindexRole).toEqual({ nation: 'Kingdom of Cantha', role: 'Institutions' });
    const r = await w.stack.call(
      writer,
      'arkona_create_owner',
      institution({ createSubindex: 'Kingdom of Cantha Institutions' }),
    );
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 30_000);
    expect(job?.status, JSON.stringify(job?.lastError)).toBe('succeeded');
    const made = w.repo.children(D.cantha).find((x) => x.name === '[NAV] Kingdom of Cantha Institutions');
    expect(made, JSON.stringify(w.repo.children(D.cantha).map((x) => x.name))).toBeDefined();
    const cantha = reg().entryBySource(D.cantha)!;
    expect(reg().binding(cantha.id, 'Institutions')).toMatchObject({
      nodeId: made!.id,
      origin: 'job',
      status: 'ok',
    });
  });

  it('a role bound to another index already is refused with ROLE_BOUND, naming that index', async () => {
    const cantha = reg().entryBySource(D.cantha)!;
    reg().bind({
      entryId: cantha.id,
      role: 'Government & Administration',
      nodeId: D.cHalls,
      status: 'ok',
      origin: 'owner',
    });
    const r = await w.stack.call(
      writer,
      'arkona_create_owner',
      institution({
        name: 'Treasury of Cantha',
        createSubindex: 'Kingdom of Cantha Government & Administration',
        dryRun: true,
      }),
    );
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/ROLE_BOUND/);
    expect(r.text).toContain('[NAV] Cantha Council Halls');
  });
});

describe('the classifier finds a nation by its entry once seeded (R4 B15)', () => {
  it('a seeded nation moved out of its Polities index is still a nation, its children still its subindexes', async () => {
    expect(await classified(D.menkhet)).toMatchObject({ proposed: 'subject', rule: 'nation' });
    // The owner moves Menkhet into Zarvia Regions (by hand in LegendKeeper).
    w.repo.outside.move(D.menkhet, D.zRegions);
    buildModels(w.stack, w.repo, w.assets);
    const moved = await classified(D.menkhet);
    expect(moved.path).toMatch(/Zarvia Regions \/ Menkhet$/);
    expect(moved).toMatchObject({ proposed: 'subject', rule: 'nation', subject: 'polity' });
    // By position alone, "Menkhet Institutions" under a non-nation "Menkhet" would be a continent category.
    expect(await classified(D.mInst)).toMatchObject({ proposed: 'nav', rule: 'nation_subindex' });
  });

  it('an index directly in Polities without an entry is still a nation by position', async () => {
    expect(reg().entryBySource(D.saba)).toBeUndefined();
    expect(await classified(D.saba)).toMatchObject({
      proposed: 'subject',
      rule: 'nation',
      subject: 'polity',
    });
  });
});
