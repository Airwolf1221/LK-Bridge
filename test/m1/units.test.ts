/**
 * M1 (ADR 0093): the pure parts of map pages: names, the area Reference chosen, the anchored sibling order, the tab
 * names (political dates read whole by the calendar), the tab order, and the feature copy's plan.
 */
import { describe, expect, it } from 'vitest';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import {
  addTabJob,
  chooseAreaReference,
  classifyTab,
  compareTabs,
  copySourceDifferences,
  featureHash,
  imageKeyOf,
  isMapPage,
  mapAnchorsFor,
  mapPageName,
  NEW_DOCUMENT,
  planFeatureCopy,
  tabAnchor,
  tabDateReader,
  withMapAnchors,
  type Tab,
} from '../../src/maps/index.js';
import { compareSiblings } from '../../src/registry/ordering.js';
import { CAL } from '../chronology/world.js';

const rules = ARKONA_PACK.rules.maps!;
const read = tabDateReader(CAL);

describe('the map page', () => {
  it('is named “<Area> - Map” and recognised by its Reference Type, else its name', () => {
    expect(mapPageName(rules, 'Ranalore')).toBe('Ranalore - Map');
    expect(isMapPage(rules, { displayName: 'Anything', referenceType: 'Map Reference' })).toBe(true);
    expect(isMapPage(rules, { displayName: 'Ranalore - Map', referenceType: 'Continent Reference' })).toBe(
      false,
    );
    expect(isMapPage(rules, { displayName: 'Ranalore - Map', referenceType: null })).toBe(true);
  });

  it('stands beside the owner’s anchor, the only Reference, or the one whose Subject is the area', () => {
    const geo = { id: 'g', displayName: 'Arkona Geography - World' };
    const cos = { id: 'c', displayName: 'Arkona Cosmology - World' };
    expect(chooseAreaReference(rules, 'Arkona', [cos, geo])).toMatchObject({ ok: true, reference: geo });
    const ran = { id: 'r', displayName: 'Ranalore - Continent' };
    expect(chooseAreaReference(rules, 'Ranalore', [ran])).toMatchObject({ ok: true, reference: ran });
    const other = { id: 'o', displayName: 'Old Ranalore - Continent' };
    expect(chooseAreaReference(rules, 'Ranalore', [other, ran])).toMatchObject({ ok: true, reference: ran });
    expect(chooseAreaReference(rules, 'Salahad', [])).toMatchObject({
      ok: false,
      code: 'AREA_REFERENCE_MISSING',
    });
    expect(
      chooseAreaReference(rules, 'Salahad', [
        { id: 'a', displayName: 'East - Continent' },
        { id: 'b', displayName: 'West - Continent' },
      ]),
    ).toMatchObject({ ok: false, code: 'AREA_REFERENCE_AMBIGUOUS' });
  });

  it('sorts directly after its area’s Reference, everything else alphabetical', () => {
    const kids = [
      { id: '1', displayName: 'Ranalore - Continent', kind: 'bsrc', referenceType: 'Continent Reference' },
      { id: '2', displayName: 'Ranalore - Map', kind: 'bsrc', referenceType: 'Map Reference' },
      { id: '3', displayName: 'Ranalore Cultures', kind: 'index', referenceType: null },
      { id: '4', displayName: 'Ranalore Abbey', kind: 'bsrc', referenceType: null },
      { id: '5', displayName: 'Ranalore - Ledger', kind: 'bsrc', referenceType: null },
    ];
    const anchors = mapAnchorsFor(rules, { displayName: 'Ranalore', kind: 'index' }, () => kids);
    const cmp = withMapAnchors(compareSiblings, anchors);
    const order = [...kids]
      .map((k) => ({ ...k, kind: k.kind as 'index' }))
      .sort(cmp)
      .map((k) => k.displayName);
    expect(order.indexOf('Ranalore - Map')).toBe(order.indexOf('Ranalore - Continent') + 1);
    // Without the anchor, “Ranalore - Ledger” sorts between the Continent Reference and the map page.
    const plain = [...kids]
      .map((k) => ({ ...k, kind: k.kind as 'index' }))
      .sort(compareSiblings)
      .map((k) => k.displayName);
    expect(plain.indexOf('Ranalore - Map')).toBe(plain.indexOf('Ranalore - Ledger') + 1);
    expect(order.indexOf('Ranalore - Ledger')).toBe(order.indexOf('Ranalore - Map') + 1);
    // Only in an index, and only the parent's own map page.
    expect(
      mapAnchorsFor(rules, { displayName: 'Ranalore', kind: 'bsrc' }, () => kids)('Ranalore - Map'),
    ).toBeNull();
    expect(anchors('Salahad - Map')).toBeNull();
  });
});

describe('the tab names', () => {
  it('accepts Geography, Regions, a political date read whole, and thematic names', () => {
    expect(classifyTab(rules, 'Geography', read)).toMatchObject({ ok: true, tab: { kind: 'geography' } });
    expect(classifyTab(rules, 'Regions', read)).toMatchObject({ ok: true, tab: { kind: 'regions' } });
    const p = classifyTab(rules, 'Political - 4A 300', read);
    expect(p).toMatchObject({ ok: true, tab: { kind: 'political', date: { text: '4A 300' } } });
    expect(classifyTab(rules, 'Trade Routes', read)).toMatchObject({ ok: true, tab: { kind: 'thematic' } });
  });

  it('refuses reserved names written another way, other political forms and unreadable dates', () => {
    expect(classifyTab(rules, 'geography', read)).toMatchObject({ ok: false, code: 'TAB_NAME_NONSTANDARD' });
    expect(classifyTab(rules, 'Political: 4A 300', read)).toMatchObject({
      ok: false,
      code: 'TAB_NAME_NONSTANDARD',
    });
    expect(classifyTab(rules, 'Political-4A 300', read)).toMatchObject({
      ok: false,
      code: 'TAB_NAME_NONSTANDARD',
    });
    expect(classifyTab(rules, 'Political - sometime', read)).toMatchObject({
      ok: false,
      code: 'TAB_DATE_UNREADABLE',
    });
    // The date must be the whole rest of the name.
    expect(classifyTab(rules, 'Political - 4A 300 onwards', read)).toMatchObject({
      ok: false,
      code: 'TAB_DATE_UNREADABLE',
    });
    expect(classifyTab(rules, 'Map', read)).toMatchObject({ ok: false, code: 'TAB_NAME_NONSTANDARD' });
    expect(classifyTab(rules, '  ', read)).toMatchObject({ ok: false, code: 'TAB_NAME_INVALID' });
  });

  it('orders Main, Geography, Regions, political by date, thematic', () => {
    const t = (n: string) => {
      const c = classifyTab(rules, n, read);
      if (!c.ok) throw new Error(n);
      return c.tab;
    };
    const tabs: Tab[] = [
      t('Trade Routes'),
      t('Political - 4A 400'),
      t('Regions'),
      t('Political - 4A 120'),
      t('Main'),
      t('Geography'),
    ];
    expect([...tabs].sort(compareTabs).map((x) => x.name)).toEqual([
      'Main',
      'Geography',
      'Regions',
      'Political - 4A 120',
      'Political - 4A 400',
      'Trade Routes',
    ]);
  });

  it('places a new tab after the last document that belongs before it', () => {
    const docs = [
      { id: 'main', name: 'Main', type: 'page', rank: 'a0' },
      { id: 'geo', name: 'Geography', type: 'map', rank: 'a1' },
      { id: 'p4', name: 'Political - 4A 400', type: 'map', rank: 'a2' },
      { id: 'trade', name: 'Trade Routes', type: 'map', rank: 'a3' },
      { id: 'notes', name: 'Notes', type: 'page', rank: 'a4' },
    ];
    const t = (n: string) => (classifyTab(rules, n, read) as { tab: Tab }).tab;
    expect(tabAnchor(rules, docs, t('Regions'), read)).toBe('geo');
    expect(tabAnchor(rules, docs, t('Political - 4A 120'), read)).toBe('geo');
    expect(tabAnchor(rules, docs, t('Political - 4A 500'), read)).toBe('p4');
    expect(tabAnchor(rules, docs, t('Climate'), read)).toBe('notes');
    expect(tabAnchor(rules, docs.slice(0, 1), t('Geography'), read)).toBe('main');
  });
});

describe('the feature copy', () => {
  const features = [
    { id: 'fold0001', type: 'folder', name: 'Cities', rank: 'a0' },
    {
      id: 'pin00001',
      type: 'pin',
      name: 'Ashgate',
      parentId: 'fold0001',
      rank: 'a0',
      pos: [-10, 20],
      iconGlyph: 'castle',
    },
    {
      id: 'reg00001',
      type: 'region',
      name: 'Qasr',
      rank: 'a1',
      polygon: [
        [0, 0],
        [1, 1],
        [0, 1],
      ],
      uri: 'lk://resources/qasrref1',
      labelSize: 'large',
    },
    { id: 'sub00001', type: 'folder', name: 'Ruins', parentId: 'fold0001', rank: 'a1' },
    { id: 'pin00002', type: 'pin', name: 'Old Gate', parentId: 'sub00001', rank: 'a0', pos: [-5, 5] },
  ];
  let n = 0;
  const plan = planFeatureCopy(features, () => `new${String(++n).padStart(5, '0')}`);

  it('mints new ids, remaps parents, sends folders first, keeps ranks and drops the label size', () => {
    const ids = plan.bodies.map((b) => b.id);
    const pos = (old: string) => ids.indexOf(plan.ids.get(old)!);
    expect(pos('fold0001')).toBeLessThan(pos('pin00001'));
    expect(pos('sub00001')).toBeLessThan(pos('pin00002'));
    const oldGate = plan.bodies.find((b) => b.name === 'Old Gate')!;
    expect(oldGate.parentId).toBe(plan.ids.get('sub00001'));
    expect(oldGate.rank).toBe('a0');
    expect(plan.bodies.find((b) => b.name === 'Qasr')).not.toHaveProperty('labelSize');
    expect(plan.labelSizesLeftOut).toBe(1);
    expect(plan.bodies.find((b) => b.name === 'Qasr')!.uri).toBe('lk://resources/qasrref1');
    expect(plan.verify.present).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect(ids.every((id) => !features.some((f) => f.id === id))).toBe(true);
  });

  it('the source check reports a feature changed, gone or added meanwhile', () => {
    expect(copySourceDifferences('src', features, { hashes: plan.hashes })).toEqual([]);
    const changed = features.map((f) => (f.id === 'pin00001' ? { ...f, name: 'Ashgate Keep' } : f));
    expect(copySourceDifferences('src', changed, { hashes: plan.hashes })[0]).toMatchObject({
      actual: 'changed meanwhile',
    });
    expect(copySourceDifferences('src', features.slice(1), { hashes: plan.hashes })[0]).toMatchObject({
      actual: '(gone)',
    });
    const added = [...features, { id: 'pin00009', type: 'pin', name: 'New', pos: [0, 0] }];
    expect(copySourceDifferences('src', added, { hashes: plan.hashes })[0]).toMatchObject({
      actual: 'added meanwhile',
    });
    expect(featureHash(features[0]!)).toBe(plan.hashes.fold0001);
  });

  it('the job: check, create, image and place, each feature, verify; no job-level lock', () => {
    const job = addTabJob({
      tool: 'add_map_tab',
      page: { id: 'mappage1', name: '[BSRC] Arkona - Map' },
      name: 'Geography',
      rank: 'a5',
      image: { assetId: 'asset001', url: null },
      copy: {
        from: {
          resourceId: 'bwrldgeo',
          documentId: 'pi75x7lh',
          page: '[BSRC] Arkona Geography - World',
          document: 'Arkona Map',
        },
        plan,
      },
    });
    expect(job.steps.map((s) => s.op)).toEqual([
      expect.stringMatching(/expect/i),
      'createDocument',
      'updateDocument',
      ...features.map(() => 'createFeature'),
      expect.stringMatching(/verify/i),
    ]);
    expect(job.holdDocuments).toEqual([]);
    expect(job.steps[2]!.params!.path).toMatchObject({ documentId: NEW_DOCUMENT });
    expect(job.steps[2]!.bindFrom).toEqual({ step: 2, to: 'path.documentId' });
    expect(job.steps[1]!.params!.body).toEqual({ name: 'Geography', type: 'map' });
    expect(job.steps[2]!.params!.body).toEqual({ mapImage: { assetId: 'asset001' }, rank: 'a5' });
  });

  it('compares images by asset id, else url', () => {
    expect(imageKeyOf({ assetId: 'a1', url: 'u' })).toBe('asset:a1');
    expect(imageKeyOf({ assetId: null, url: 'u' })).toBe('url:u');
    expect(imageKeyOf(null)).toBeNull();
  });
});
