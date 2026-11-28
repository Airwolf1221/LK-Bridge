/**
 * v3 F13 (ADR 0083, C4): `arkona_create_territory` against the mock LegendKeeper (the owners world with Arkona's
 * continents, never fetched): a continent made in ONE job, placed alphabetically among the continents, with its index,
 * its Reference, its required categories (Conflicts inside Historical Events) and its Territory entry with every role
 * bound; then Revert. A repair of a continent missing Conflicts and its Territory entry (Valdrath, at LegendKeeper's
 * default place). The refusals: a duplicate name, a lost Realmship, a nation not inside a territory's Polities.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROOT } from '../discover/world.js';
import { ownerText, ownersWorld, PROJECT, type OwnersWorld } from '../packs/owners-world.js';

vi.setConfig({ testTimeout: 180_000 });

const D = {
  continents: 'f13cont1',
  alderan: 'f13alde1',
  zephyria: 'f13zeph1',
  valdrath: 'f13vald1',
  valdrathRef: 'f13vref1',
  realmships: 'f13rshp1',
  lost: 'f13lost1',
  sunken: 'f13sunk1',
  upper: 'f13uppr1',
  aPolities: 'f13apol1',
  ash: 'f13ashr1',
} as const;
const VALDRATH_CATEGORIES = [
  'Cultures',
  'Historical Events',
  'Institutions',
  'Polities',
  'Regions',
  'Settlements & Locations',
  'Unique Magic & Technologies',
];

let w: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld({
    toolModes: 'seed',
    seed: (world) => {
      const r = world.repo;
      const idx = (id: string, name: string, parentId: string) => r.seed({ id, name, parentId });
      idx(D.continents, '[NAV] Arkona’s Continents', ROOT);
      idx(D.alderan, '[INDEX] Alderan', D.continents);
      idx(D.zephyria, '[INDEX] Zephyria', D.continents);
      // Valdrath as the live case left it: last instead of between Alderan and Zephyria, no Conflicts.
      idx(D.valdrath, '[INDEX] Valdrath', D.continents);
      r.seed({
        id: D.valdrathRef,
        name: '[BSRC] Valdrath - Continent',
        parentId: D.valdrath,
        referenceType: 'Continent Reference',
      });
      VALDRATH_CATEGORIES.forEach((c, i) =>
        idx(`f13vc${String(i).padStart(3, '0')}`, `[NAV] Valdrath ${c}`, D.valdrath),
      );
      idx(D.realmships, '[NAV] Arkona’s Realmships', ROOT);
      idx(D.lost, '[NAV] Lost Realmships', ROOT);
      idx(D.sunken, '[INDEX] Sunken Vael', D.lost);
      idx(D.upper, '[NAV] Upper Realms', 'divreal1');
      idx(D.aPolities, '[NAV] Alderan Polities', D.alderan);
      r.seed({
        id: D.ash,
        name: '[BSRC] Kingdom of Ash - Polity',
        parentId: D.aPolities,
        referenceType: 'Polity Reference',
      });
    },
  });
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const reg = () => rt().registry.forProject(PROJECT).store;

beforeAll(async () => {
  // The owner approves Alderan and Zephyria in the index classification and seeds the Territory type (Valdrath is
  // never approved: it has no entry, as the live case).
  await rt().indexClassify.prepare(PROJECT);
  for (const id of [D.alderan, D.zephyria])
    rt().indexClassify.decide('owner', PROJECT, { pageId: id, action: 'approve' });
  await rt().indexClassify.prepare(PROJECT);
  const seeded = rt().nationTaxonomy.seed('owner', PROJECT, 'territory', 'seed');
  expect(seeded.created.map((e) => e.plural).sort()).toEqual(['Alderan', 'Zephyria']);
});
const names = (id: string) => w.repo.children(id).map((x) => x.name);
const continent = (over: Record<string, unknown> = {}) => ({
  kind: 'continent',
  name: 'Moravia',
  scope: 'A temperate continent of the west',
  temporalScope: '1A - present',
  markdown: ownerText('The reference for Moravia, a continent of Arkona.'),
  project: 'test',
  ...over,
});

describe('a new continent (C4)', () => {
  it('the dry run names every page with its role, and writes nothing', async () => {
    const before = w.seen.length;
    const r = await w.call('arkona_create_territory', continent({ dryRun: true }));
    expect(r.isError, r.text).toBe(false);
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
    const made = (r.body.territory as { made: { role: string; name: string; parent: string }[] }).made;
    expect(made.map((m) => [m.role, m.name])).toEqual(
      expect.arrayContaining([
        ['index', '[INDEX] Moravia'],
        ['reference', '[BSRC] Moravia - Continent'],
        ['category:Conflicts', '[NAV] Moravia Conflicts'],
        ['category:Historical Events', '[NAV] Moravia Historical Events'],
      ]),
    );
    expect(made).toHaveLength(10);
    expect(made.find((m) => m.role === 'category:Conflicts')!.parent).toBe('[NAV] Moravia Historical Events');
  });

  it('ONE job: placed alphabetically among the continents, every page there; Revert removes it all', async () => {
    const at = w.seen.length;
    const r = await w.call('arkona_create_territory', continent());
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    // The cost the description states (planning and job together).
    const seen = w.seen.slice(at);
    expect([
      seen.filter((l) => l.startsWith('GET')).length,
      seen.filter((l) => !l.startsWith('GET')).length,
    ]).toEqual([71, 31]);
    expect(names(D.continents).slice(0, 3)).toEqual([
      '[INDEX] Alderan',
      '[INDEX] Moravia',
      '[INDEX] Zephyria',
    ]);
    const moravia = w.repo.children(D.continents).find((x) => x.name === '[INDEX] Moravia')!;
    const inside = names(moravia.id);
    expect(inside).toContain('[BSRC] Moravia - Continent');
    expect(inside).toContain('[NAV] Moravia Historical Events');
    expect(inside).not.toContain('[NAV] Moravia Conflicts');
    const events = w.repo.children(moravia.id).find((x) => x.name === '[NAV] Moravia Historical Events')!;
    expect(names(events.id)).toEqual(['[NAV] Moravia Conflicts']);
    // [NAV] first, then [INDEX], then sources, each alphabetical (T11).
    const navs = inside.filter((n) => n.startsWith('[NAV]'));
    expect(navs).toEqual([...navs].sort());
    expect(inside.at(-1)).toBe('[BSRC] Moravia - Continent');
    // The Territory entry, every category bound as its role.
    const entry = reg().entryBySource(moravia.id)!;
    expect(entry.plural).toBe('Moravia');
    const bound = [
      'Cultures',
      'Historical Events',
      'Conflicts',
      'Institutions',
      'Polities',
      'Regions',
      'Settlements & Locations',
      'Unique Magic & Technologies',
    ].map((role) => reg().binding(entry.id, role)?.nodeId);
    expect(bound.every((x) => typeof x === 'string')).toBe(true);
    const rv = await rt().reverts.revert('owner', PROJECT, job.id);
    expect(rv.status, JSON.stringify(rv)).toBe('submitted');
    if (rv.status !== 'submitted') return;
    const done = await rt().engine.wait(PROJECT, rv.revertJobId, 60_000);
    expect(done.status, JSON.stringify(done.lastError)).toBe('succeeded');
    expect(names(D.continents)).not.toContain('[INDEX] Moravia');
    // The registry follows: the entry and its bindings are taken out with the pages.
    for (let i = 0; i < 100 && reg().entry(entry.id); i++) await new Promise((res) => setTimeout(res, 20));
    expect(reg().entry(entry.id)).toBeUndefined();
  });
});

describe('repair (C4)', () => {
  it('Valdrath: only Conflicts is made, and Valdrath is re-placed between Alderan and Zephyria', async () => {
    const dry = await w.call(
      'arkona_create_territory',
      continent({ name: 'Valdrath', repair: true, dryRun: true }),
    );
    expect(dry.isError, dry.text).toBe(false);
    const t = dry.body.territory as { made: { name: string }[]; replaced?: { name: string }[] };
    expect(t.made.map((m) => m.name)).toEqual(['[NAV] Valdrath Conflicts']);
    expect(t.replaced?.map((x) => x.name)).toContain('[INDEX] Valdrath');
    const r = await w.call('arkona_create_territory', continent({ name: 'Valdrath', repair: true }));
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    expect(names(D.continents).slice(0, 3)).toEqual([
      '[INDEX] Alderan',
      '[INDEX] Valdrath',
      '[INDEX] Zephyria',
    ]);
    const events = w.repo.children(D.valdrath).find((x) => x.name === '[NAV] Valdrath Historical Events')!;
    expect(names(events.id)).toEqual(['[NAV] Valdrath Conflicts']);
    // Its Territory entry is recorded, every category bound (the seven it had, and the new Conflicts).
    const entry = reg().entryBySource(D.valdrath)!;
    expect(entry.plural).toBe('Valdrath');
    expect(reg().binding(entry.id, 'Conflicts')?.nodeId).toBe(
      w.repo.children(events.id).find((x) => x.name === '[NAV] Valdrath Conflicts')!.id,
    );
    expect(reg().binding(entry.id, 'Regions')?.nodeId).toBeDefined();
    // Nothing that existed was made again.
    expect(names(D.valdrath).filter((n) => n === '[BSRC] Valdrath - Continent')).toHaveLength(1);
  });
});

describe('a Realmship’s plan (C4)', () => {
  it('a surviving Realmship: under Arkona’s Realmships, its Realmship Reference and categories', async () => {
    const r = await w.call(
      'arkona_create_territory',
      continent({ kind: 'realmship', name: 'Brightsail', dryRun: true }),
    );
    expect(r.isError, r.text).toBe(false);
    const t = r.body.territory as { parent: { name: string }; made: { role: string; name: string }[] };
    expect(t.parent.name).toBe('[NAV] Arkona’s Realmships');
    expect(t.made.map((m) => m.name)).toEqual(
      expect.arrayContaining([
        '[INDEX] Brightsail',
        '[BSRC] Brightsail - Realmship',
        '[NAV] Brightsail Polities',
      ]),
    );
  });
});

describe('the refusals (C4)', () => {
  it('a duplicate name, a lost Realmship, a nation not inside a territory’s Polities', async () => {
    const dup = await w.call('arkona_create_territory', continent({ name: 'Alderan', dryRun: true }));
    expect(dup.text).toMatch(/TERRITORY_EXISTS/);
    const lost = await w.call(
      'arkona_create_territory',
      continent({ kind: 'realmship', name: 'Sunken Vael', dryRun: true }),
    );
    expect(lost.text).toMatch(/REALMSHIP_LOST/);
    const nation = await w.call(
      'arkona_create_territory',
      continent({ kind: 'nation', name: 'Kingdom of Ash', territory: 'Zephyria', dryRun: true }),
    );
    expect(nation.text).toMatch(/NATION_NOT_IN_POLITIES/);
  });
});

describe('nations and Divine Realms (C4)', () => {
  it('a nation with a compact Reference: moved into its new index, its Nation entry, a subindex bound', async () => {
    const r = await w.call('arkona_create_territory', {
      kind: 'nation',
      name: 'Kingdom of Ash',
      territory: 'Alderan',
      shortName: 'Ash',
      subindexes: ['Institutions'],
      scope: 'A volcanic kingdom',
      temporalScope: '3A - present',
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const ash = w.repo.children(D.aPolities).find((x) => x.name === '[INDEX] Kingdom of Ash')!;
    expect(ash).toBeDefined();
    expect(names(ash.id)).toEqual(['[NAV] Ash Institutions', '[BSRC] Kingdom of Ash - Polity']);
    expect(w.repo.children(ash.id).find((x) => x.name === '[BSRC] Kingdom of Ash - Polity')!.id).toBe(D.ash);
    // The Nation type is not seeded here: the entry is left to the owner, and the result said so.
    expect(JSON.stringify(r.body.notes)).toMatch(/Nation type is not seeded/);
  });

  it('a Divine Realm: its index and Reference in its category', async () => {
    const r = await w.call('arkona_create_territory', {
      kind: 'divineRealm',
      name: 'Halls of Dawn',
      category: 'Upper Realms',
      scope: 'The realm of the dawn gods',
      temporalScope: 'Timeless',
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const halls = w.repo.children(D.upper).find((x) => x.name === '[INDEX] Halls of Dawn')!;
    expect(names(halls.id)).toEqual(['[BSRC] Halls of Dawn - Divine Realm']);
  });

  it('at scope propose: ONE proposal', async () => {
    const proposer = await w.stack.connect(w.stack.newToken('f13-propose', 'propose').token);
    const r = await w.stack.call(proposer, 'arkona_create_territory', continent({ name: 'Ostmark' }));
    expect(r.body.status, r.text).toBe('proposal_captured');
  });
});
