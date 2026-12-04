/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- parsed JSON tool results */
/**
 * M1 (ADR 0093) end to end, against the mock LegendKeeper (never fetched):
 *
 * - `arkona_create_owner` type Map: `<Area> - Map`, Reference Type Map Reference, the Place tag, Subject the area,
 *   Dependencies the area's World or Continent Reference, placed directly after it; its refusals;
 * - the generic creation tools steer a map page to `arkona_create_owner` (type Map);
 * - `add_map_tab`: the base image (given for the first tab, reused after), the governed tab order (Geography, Regions,
 *   political by date, thematic), the name rules, a copy of another tab's features (each read back), its refusals;
 * - the Arkona map's move, rehearsed: “Arkona Map” on Arkona Geography - World recreated as “Arkona - Map”'s Geography
 *   tab (same image, every feature copied and verified, the original left in place); a source changed meanwhile stops
 *   the job before anything is written;
 * - the audit: the map checks (report only) and the map page's place in the ordering check.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { A, m1World, MAP_TEMPLATE, O, PROJECT, type M1World } from './world.js';
import { ownerText } from '../packs/owners-world.js';

vi.setConfig({ testTimeout: 180_000 });

let w: M1World;
beforeAll(async () => {
  w = await m1World();
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const call = (name: string, args: Record<string, unknown>) => w.call(name, { project: 'test', ...args });
const wait = async (r: { body: any; text: string }) => {
  expect(r.body.jobId, r.text).toBeTruthy();
  const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 120_000);
  expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
  return job;
};
const pageNamed = (name: string) =>
  [...w.repo.res.values()].find((r) => r.deletedAt === null && r.name === name);
const childNames = (id: string) => w.repo.children(id).map((x) => x.name);
const docsOf = (id: string) =>
  w.repo
    .liveDocs(w.repo.live(id)!)
    .slice()
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
const mapPkg = (area: string, home: string, over: Record<string, unknown> = {}) => ({
  type: 'Map',
  name: area,
  home,
  status: 'authoritative',
  scope: `The maps of ${area}`,
  temporalScope: '4A 1 - 4A 700',
  markdown: ownerText(`The map page of ${area}: coverage and conventions.`),
  ...over,
});
const rowsOf = (id: string) => Object.fromEntries(w.sidebars.rows(id).map((r) => [r.key, r.text]));

describe('the map page (arkona_create_owner, type Map)', () => {
  it('a dry run: “<Area> - Map”, Map Reference, the Place tag, the area’s Continent Reference as its dependency', async () => {
    const r = await call('arkona_create_owner', { ...mapPkg('Salahad', 'Salahad'), dryRun: true });
    expect(r.isError, r.text).toBe(false);
    const page = r.body.pages[0];
    expect(page.name).toBe('[BSRC] Salahad - Map');
    expect(page.template.id).toBe(MAP_TEMPLATE);
    expect(page.tags).toEqual(['CANON', 'Place']);
    expect(page.facts).toEqual(
      expect.arrayContaining([
        { key: 'Subject', value: 'Salahad' },
        { key: 'Reference Type', value: 'Map Reference' },
      ]),
    );
    expect(page.dependencies).toEqual(['[BSRC] Salahad - Continent Reference']);
  });

  it('refuses another name, another descriptor, another Reference Type, a home with no area Reference', async () => {
    const name = await call('arkona_create_owner', { ...mapPkg('Salahad Atlas', 'Salahad'), dryRun: true });
    expect(name.body.error?.code, name.text).toBe('MAP_SUBJECT_IS_AREA');
    const desc = await call('arkona_create_owner', {
      ...mapPkg('Salahad', 'Salahad', { descriptor: 'Atlas' }),
      dryRun: true,
    });
    expect(desc.body.error?.code, desc.text).toBe('MAP_NAME_FIXED');
    const ref = await call('arkona_create_owner', {
      ...mapPkg('Salahad', 'Salahad', { referenceType: 'Place Reference' }),
      dryRun: true,
    });
    expect(ref.body.error?.code, ref.text).toBe('REFERENCE_TYPE_FIXED');
    const none = await call('arkona_create_owner', { ...mapPkg('Velaria', 'Velaria'), dryRun: true });
    expect(['AREA_REFERENCE_MISSING', 'HOME_NOT_ALLOWED']).toContain(none.body.error?.code);
  });

  it('makes Salahad - Map, placed directly after Salahad - Continent Reference', async () => {
    const r = await call('arkona_create_owner', mapPkg('Salahad', 'Salahad'));
    expect(r.isError, r.text).toBe(false);
    await wait(r);
    const page = pageNamed('[BSRC] Salahad - Map')!;
    expect(page.parentId).toBe(O.salahad);
    expect(page.tags).toEqual(['CANON', 'Place']);
    expect(rowsOf(page.id)).toMatchObject({ Subject: 'Salahad', 'Reference Type': 'Map Reference' });
    const kids = childNames(O.salahad);
    expect(kids.indexOf('[BSRC] Salahad - Map')).toBe(
      kids.indexOf('[BSRC] Salahad - Continent Reference') + 1,
    );
    // One map page per area.
    const again = await call('arkona_create_owner', { ...mapPkg('Salahad', 'Salahad'), dryRun: true });
    expect(
      again.body.error.refusals.map((x: { code: string }) => x.code),
      again.text,
    ).toContain('MAP_PAGE_EXISTS');
  });

  it('Arkona’s stands beside Arkona Geography - World (the owner’s anchor), not Arkona Cosmology - World', async () => {
    const dry = await call('arkona_create_owner', { ...mapPkg('Arkona', 'Arkona'), dryRun: true });
    expect(dry.body.pages?.[0]?.dependencies, dry.text).toEqual(['[BSRC] Arkona Geography - World']);
    await wait(await call('arkona_create_owner', mapPkg('Arkona', 'Arkona')));
    const kids = childNames(O.arkonaIndex);
    expect(kids.indexOf('[BSRC] Arkona - Map')).toBe(kids.indexOf('[BSRC] Arkona Geography - World') + 1);
  });

  it('the generic tools steer a map page to arkona_create_owner, type Map', async () => {
    const r = await call('create_resource', {
      name: 'Velaria - Map',
      template: MAP_TEMPLATE,
      parent: 'Velaria',
      status: 'authoritative',
      facts: { 'Reference Type': 'Map Reference' },
    });
    expect(r.isError).toBe(true);
    expect(r.body.error.code, r.text).toBe('USE_ARKONA_CREATE_OWNER');
    const entry =
      r.body.error.suggestion?.[0]?.args?.owners?.[0] ?? r.body.error.suggestion?.args?.owners?.[0];
    expect(entry?.type, r.text).toBe('Map');
    expect(entry).not.toHaveProperty('referenceType');
  });
});

describe('add_map_tab', () => {
  const salahadMap = () => pageNamed('[BSRC] Salahad - Map')!;
  const tabNames = () => docsOf(salahadMap().id).map((d) => d.name);

  it('the first tab needs an image; Geography takes it and goes after Main', async () => {
    const none = await call('add_map_tab', { page: 'Salahad - Map', name: 'Geography' });
    expect(none.body.error?.code, none.text).toBe('IMAGE_REQUIRED');
    const r = await call('add_map_tab', {
      page: 'Salahad - Map',
      name: 'Geography',
      image: 'Salahad base 1500x700',
    });
    expect(r.isError, r.text).toBe(false);
    const job = await wait(r);
    expect((job.result as { verified?: boolean }).verified).toBe(true);
    expect(tabNames()).toEqual(['Main', 'Geography']);
    const geo = docsOf(salahadMap().id).find((d) => d.name === 'Geography')!;
    expect(w.image(geo.id)).toMatchObject({ assetId: w.assetIds['Salahad base 1500x700'] });
  });

  it('later tabs reuse the base image and take their governed places', async () => {
    for (const name of ['Political - 4A 300', 'Trade Routes', 'Political - 4A 120', 'Regions'])
      await wait(await call('add_map_tab', { page: 'Salahad - Map', name }));
    expect(tabNames()).toEqual([
      'Main',
      'Geography',
      'Regions',
      'Political - 4A 120',
      'Political - 4A 300',
      'Trade Routes',
    ]);
    for (const d of docsOf(salahadMap().id).filter((x) => x.type === 'map'))
      expect(w.image(d.id)?.assetId, d.name).toBe(w.assetIds['Salahad base 1500x700']);
  });

  it('refuses a bad name, a duplicate, an unreadable date, another image, a page that is not a map page', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ name: 'geography' }, 'TAB_NAME_NONSTANDARD'],
      [{ name: 'Geography' }, 'DOCUMENT_EXISTS'],
      [{ name: 'Regions' }, 'DOCUMENT_EXISTS'],
      [{ name: 'Political - sometime' }, 'TAB_DATE_UNREADABLE'],
      [{ name: 'Political: 4A 500' }, 'TAB_NAME_NONSTANDARD'],
      [{ name: 'Main' }, 'TAB_NAME_INVALID'],
      [{ name: 'Climate', image: 'Other 1024' }, 'NOT_THE_BASE_IMAGE'],
      [{ name: 'Climate', copyFrom: { page: A.geography, document: 'Arkona Map' } }, 'COPY_IMAGE_DIFFERS'],
    ];
    const before = w.seen.length;
    for (const [args, code] of cases) {
      const r = await call('add_map_tab', { page: 'Salahad - Map', ...args });
      expect(r.body.error?.code, `${JSON.stringify(args)}: ${r.text}`).toBe(code);
    }
    const other = await call('add_map_tab', { page: 'Salahad - Continent Reference', name: 'Geography' });
    expect(other.body.error?.code, other.text).toBe('NOT_A_MAP_PAGE');
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
  });

  it('a dry run writes nothing and shows the place and the image', async () => {
    const before = w.seen.length;
    const r = await call('add_map_tab', { page: 'Salahad - Map', name: 'Political - 4A 200', dryRun: true });
    expect(r.body.status, r.text).toBe('dry_run');
    expect(r.body.tab).toMatchObject({
      kind: 'political',
      after: 'Political - 4A 120',
      before: 'Political - 4A 300',
    });
    expect(r.body.image.assetId).toBe(w.assetIds['Salahad base 1500x700']);
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
  });
});

describe('the Arkona map’s move (rehearsed on the mock; never run against LegendKeeper)', () => {
  const arkonaPage = () => pageNamed('[BSRC] Arkona - Map')!;
  const args = {
    page: 'Arkona - Map',
    name: 'Geography',
    copyFrom: { page: A.geography, document: 'Arkona Map' },
  };

  it('LegendKeeper’s contract has no document move: the plan copies, with the source’s image', async () => {
    const r = await call('add_map_tab', { ...args, dryRun: true });
    expect(r.body.status, r.text).toBe('dry_run');
    expect(r.body.image).toMatchObject({
      assetId: w.assetIds['Arkona base 2048x1024'],
      why: 'the copied map’s image',
    });
    expect(r.body.copy).toMatchObject({ features: 7, original: 'left in place' });
  });

  it('a source changed between the plan and the lock stops the job before anything is written', async () => {
    const source = w.liveFeatures(w.arkonaMap);
    // The plan reads the features once; the job's check inside the lock reads them again (the 2nd listFeatures from now).
    w.hook(1, () => {
      source.find((f) => f.id === 'pisar001')!.name = 'Isar Harbour (renamed in the app)';
    });
    const before = w.seen.length;
    const r = await call('add_map_tab', args);
    expect(r.body.error?.code, r.text).toBe('VERSION_CONFLICT');
    const job = await rt().engine.wait(PROJECT, String(r.body.error.jobId), 120_000);
    expect(job.status).not.toBe('succeeded');
    expect(w.seen.slice(before).filter((l) => !l.startsWith('GET'))).toEqual([]);
    expect(docsOf(arkonaPage().id).map((d) => d.name)).toEqual(['Main']);
    source.find((f) => f.id === 'pisar001')!.name = 'Isar Harbour';
  });

  it('recreates “Arkona Map” as Arkona - Map’s Geography tab: same image, every feature, the original untouched', async () => {
    const original = w.features(w.arkonaMap);
    const r = await call('add_map_tab', args);
    expect(r.isError, r.text).toBe(false);
    const job = await wait(r);
    expect((job.result as { verified?: boolean }).verified).toBe(true);
    const tab = docsOf(arkonaPage().id).find((d) => d.name === 'Geography')!;
    expect(w.image(tab.id)?.assetId).toBe(w.assetIds['Arkona base 2048x1024']);
    const copied = w.features(tab.id);
    expect(copied).toHaveLength(original.length);
    const byName = (list: Record<string, unknown>[], n: string) => list.find((f) => f.name === n)!;
    for (const f of original) {
      const c = byName(copied, String(f.name));
      expect(c.id).not.toBe(f.id);
      for (const k of ['type', 'rank', 'pos', 'polygon', 'uri', 'color', 'iconShape'])
        expect(c[k], `${String(f.name)} ${k}`).toEqual(f[k]);
      const parent = original.find((p) => p.id === f.parentId);
      if (parent) expect(c.parentId).toBe(byName(copied, String(parent.name)).id);
      else expect(c.parentId ?? null).toBeNull();
    }
    // The original is left in place, unchanged.
    expect(w.features(w.arkonaMap)).toEqual(original);
    expect(w.repo.liveDocs(w.repo.live(A.geography)!).some((d) => d.id === w.arkonaMap)).toBe(true);
  });
});

describe('the audit (report only)', () => {
  it('reports the map checks and orders each map page after its area’s Reference', async () => {
    const salahad = pageNamed('[BSRC] Salahad - Map')!;
    // In the app: a tab named against the rules, one on another image, and an unlinked political region.
    const odd = w.repo.outside.addDocument(salahad.id, 'Political - sometime', 'map');
    const atlas = w.repo.outside.addDocument(salahad.id, 'Map', 'map');
    const p300 = docsOf(salahad.id).find((d) => d.name === 'Political - 4A 300')!;
    w.setImage(odd.id, 'Salahad base 1500x700');
    w.setImage(atlas.id, 'Other 1024');
    w.liveFeatures(p300.id).push(
      {
        id: 'runlink1',
        type: 'region',
        name: 'Free Coast',
        rank: 'a0',
        polygon: [
          [0, 0],
          [-1, 1],
          [0, 1],
        ],
      },
      {
        id: 'rnotpol1',
        type: 'region',
        name: 'Salahad Wells',
        rank: 'a1',
        polygon: [
          [0, 0],
          [-1, 1],
          [0, 1],
        ],
        uri: `lk://resources/${O.salahadReference}`,
      },
      {
        id: 'rpolity1',
        type: 'region',
        name: 'Qasr',
        rank: 'a2',
        polygon: [
          [0, 0],
          [-1, 1],
          [0, 1],
        ],
        uri: `lk://resources/${O.qasr}`,
      },
    );
    w.repo.res.get(O.qasr)!.tags = ['CANON', 'Polity'];
    await w.snapshot();
    const open = (code: string) =>
      rt().audits.store.list(PROJECT, { code: [code], state: 'open', limit: 200 }).findings;
    expect(open('map_tab_date_unreadable').map((f) => f.evidence.tab)).toEqual(['Political - sometime']);
    expect(open('map_tab_name_nonstandard').map((f) => f.evidence.tab)).toEqual(['Map']);
    expect(open('map_tabs_mixed_images').map((f) => f.pageId)).toEqual([salahad.id]);
    const unlinked = open('map_political_region_unlinked').map(
      (f) => (f.evidence.feature as { name: string }).name,
    );
    expect(unlinked.sort()).toEqual(['Free Coast', 'Salahad Wells']);
    expect(open('map_page_name_nonstandard')).toEqual([]);
    // Report only: no fix offered.
    for (const code of ['map_tab_date_unreadable', 'map_tabs_mixed_images', 'map_political_region_unlinked'])
      for (const f of open(code)) expect(f.fix, code).toBeNull();
    // The map pages stand directly after their anchors. Arkona's is in order; Salahad's anchor is itself out of order in
    // the fixture (seeded before the indexes), so the map page is reported only as following it, with the anchor named.
    const ooo = open('out_of_order');
    expect(ooo.map((f) => f.pageName)).not.toContain('[BSRC] Arkona - Map');
    expect(ooo.map((f) => f.pageName)).toContain('[BSRC] Salahad - Continent Reference');
    const sal = ooo.find((f) => f.pageName === '[BSRC] Salahad - Map');
    if (sal) {
      expect(sal.evidence.belongsAfter).toMatchObject({ name: '[BSRC] Salahad - Continent Reference' });
      expect(sal.evidence.mapAnchor).toEqual({
        page: 'Salahad - Map',
        after: 'Salahad - Continent Reference',
      });
      expect((sal.fix as { args: Record<string, unknown> }).args.mapAnchor).toEqual(sal.evidence.mapAnchor);
    }
  });
});
