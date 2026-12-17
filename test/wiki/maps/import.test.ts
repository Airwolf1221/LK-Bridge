/**
 * W5c.1 (ADR 0142): LegendKeeper's maps brought into the wiki from the kept full snapshot (fixtures only: no live system
 * is read). One map per map page, of the place its Subject resolved to; the geography tab undated and meaning
 * containment; political tabs dated by their moment (certain then, "possibly" until the next); an undated political
 * tab a question for the owner; a political tab with its own image of the same area a painted political image, one of
 * another area a map of its own; geometry converted exactly; links by `uri`, then by an exact name whose type fits,
 * never guessed; a political region's meaning from its name; idempotent, and the pass once only.
 */
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDate } from '../../../src/wiki/reader.js';
import {
  importLkMaps,
  MAP_IMPORT,
  pixelGeometry,
  politicalMeaning,
  runMapImport,
  tabKindOf,
  type MapImportReport,
} from '../../../src/wiki/maps/lk-import.js';
import { featureStateOf, mapStateOf, type FeatureRow, type MapRow } from '../../../src/wiki/maps/model.js';
import { mapView } from '../../../src/wiki/maps/read.js';
import { PROJECT } from '../import/fixture.js';
import { BOUNDS, importedMapWorld, WIKI, type MapWorld } from './map-world.js';

let w: MapWorld;
let report: MapImportReport;

const features = () =>
  w.svc.db
    .prepare<[], FeatureRow>('SELECT * FROM map_features ORDER BY id')
    .all()
    .map((r) => ({ row: r, s: featureStateOf(r) }));
const feature = (name: string, group?: string) =>
  features().find((f) => f.s.name === name && (group === undefined || f.s.group === group))!;
const mapNamed = (name: string) => {
  const e = w.svc.db
    .prepare<[string], { id: number; uid: string }>(
      "SELECT id, uid FROM entities WHERE display_name = ? AND type_key = 'map'",
    )
    .get(name)!;
  const r = w.svc.db.prepare<[number], MapRow>('SELECT * FROM maps WHERE entity_id = ?').get(e.id)!;
  return { uid: e.uid, row: r, s: mapStateOf(r) };
};
const uidOf = (name: string) =>
  w.svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
    .get(name)!.uid;

beforeAll(async () => {
  w = await importedMapWorld();
  report = await importLkMaps(w.svc, WIKI, w.f.world, PROJECT);
});

afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

describe('the map import', () => {
  it('reports maps, tabs, features by type, links, moments and questions', () => {
    expect(report).toMatchObject({
      pages: 1,
      maps: 2,
      revisions: 2,
      tabs: { total: 5, geography: 1, political: 3, thematic: 1, empty: 0 },
      features: { total: 11, pin: 4, label: 1, region: 5, path: 1, folders: 1, hidden: 1 },
      noPosition: 1,
      links: { byUri: 1, byName: 3, unlinked: 7, ambiguous: 0 },
      moments: { read: 2, questions: 1 },
      questions: ['Ranalore - Map › Political - The Long Night'],
      missingImages: [],
      noPlace: [],
      already: 0,
    });
    expect(report.unlinked).toContain('Ranalore - Map › Geography › Mount Hollow');
    // The cases the owner's correction names, each listed.
    expect(report.painted).toEqual([
      'Ranalore - Map › Political - 4A 400: a painted political image on the map “Ranalore - Map”',
    ]);
    expect(report.separate).toHaveLength(1);
    expect(report.separate[0]).toContain(
      'Ranalore - Map › Tidegate: another area (600×600 against 1000×500)',
    );
  });

  it('makes one map per page, of the place its Subject resolved to, on the base image', () => {
    const m = mapNamed('Ranalore - Map');
    expect(m.s.place).toBe(uidOf('Ranalore'));
    expect(m.row.deleted).toBe(0);
    const base = w.svc.db
      .prepare<[number], { width: number; height: number }>(
        'SELECT f.width, f.height FROM images i JOIN image_files f ON f.sha256 = i.file_sha256 WHERE i.entity_id = ?',
      )
      .get(m.row.image_id)!;
    expect(base).toEqual({ width: 1000, height: 500 });
  });

  it('converts geometry exactly: fixture pins land on known pixels', () => {
    // [lat, lng] (25, 50) is the centre of a 1000×500 image whose bounds are [[0, 0], [50, 100]].
    expect(feature('Port').s.geometry).toEqual({ point: [500, 250] });
    expect(feature('Tidegate').s.geometry).toEqual({ point: [200, 400] });
    expect(feature('Mount Hollow').s.geometry).toEqual({ point: [800, 100] });
    expect(feature('River Ash').s.geometry).toEqual({
      line: [
        [0, 0],
        [1000, 500],
      ],
    });
    expect(feature('Ranalore Basin').s.geometry).toEqual({
      polygons: [
        [
          [0, 500],
          [500, 500],
          [500, 250],
          [0, 250],
        ],
      ],
    });
    // The pure conversion, on a frame of another size (scaled to the stored file).
    const frame = { width: 2000, height: 1000, bounds: BOUNDS };
    expect(pixelGeometry('pin', { pos: [50, 0] }, frame, { width: 1000, height: 500 })).toEqual({
      point: [0, 0],
    });
    expect(pixelGeometry('pin', { pos: [0, 100] }, frame, { width: 1000, height: 500 })).toEqual({
      point: [1000, 500],
    });
    expect(pixelGeometry('pin', {}, frame, { width: 1000, height: 500 })).toBeNull();
  });

  it('keeps the geography tab undated, its regions meaning containment, with names, styles, groups and hidden flags', () => {
    const basin = feature('Ranalore Basin').s;
    expect(basin).toMatchObject({
      meaning: 'geography',
      start: null,
      end: null,
      certainty: 'throughout',
      group: 'Geography',
    });
    expect(basin.style).toEqual({ color: '#336699', fillOpacity: 0.3 });
    expect(feature('Port').s.style).toEqual({ iconShape: 'pin', iconColor: '#aa3300' });
    expect(feature('Mount Hollow').s.style).toEqual({ labelSize: 'large' });
    // A pin in a hidden folder: hidden, and kept, its folder its group.
    expect(feature('Hidden Cove').s).toMatchObject({ hidden: true, group: 'Geography / Secrets' });
    expect(features().some((f) => f.s.name === 'Nowhere')).toBe(false);
  });

  it('links by uri, then by an exact name whose type fits; never guesses', () => {
    expect(feature('Port').s.entity).toBe(uidOf('Tidegate'));
    expect(feature('Tidegate').s.entity).toBe(uidOf('Tidegate'));
    expect(feature('Kingdom of Ashar', 'Political - 4A 300').s.entity).toBe(uidOf('Kingdom of Ashar'));
    expect(feature('Mount Hollow').s.entity).toBeNull();
    expect(feature('Ashari claims').s.entity).toBeNull();
  });

  it('dates political tabs by their moment until the next one, and reads a claim from the name', () => {
    const a300 = feature('Kingdom of Ashar', 'Political - 4A 300').s;
    const a400 = feature('Kingdom of Ashar', 'Political - 4A 400').s;
    expect(a300).toMatchObject({ meaning: 'control', certainty: 'at_start' });
    expect(a300.start?.kind).toBe('year');
    expect(a300.end).toEqual(a400.start);
    expect(a400.end).toBeNull();
    expect(feature('Ashari claims').s.meaning).toBe('claim');
    expect(politicalMeaning('Political - Sovereignty 4A 1', 'Ashar')).toBe('sovereignty');
    expect(politicalMeaning('Political - 4A 1', 'Ashar')).toBe('control');
    expect(tabKindOf('Political - 4A 300', () => false)).toEqual({ kind: 'political', dateText: '4A 300' });
    expect(tabKindOf('Geography', () => false).kind).toBe('geography');
    expect(tabKindOf('Trade Routes', () => false).kind).toBe('thematic');
  });

  it('asks the owner about a political tab with no readable date, and never guesses its moment', () => {
    const dark = feature('The Dark').s;
    expect(dark.start).toEqual({ kind: 'unknown' });
    const q = w.svc.db
      .prepare<[], { text: string; state: string }>(
        "SELECT text, state FROM questions WHERE text LIKE '%The Long Night%'",
      )
      .all();
    expect(q).toHaveLength(1);
    expect(q[0]!.state).toBe('open');
    expect(q[0]!.text).toContain('“Political - The Long Night” of the map “Ranalore - Map”');
  });

  it('keeps a political tab with its own image of the same area as a painted image on the map, its features scaled', () => {
    const m = mapNamed('Ranalore - Map');
    expect(m.s.painted).toHaveLength(1);
    expect(m.s.painted[0]).toMatchObject({ name: 'Political - 4A 400', certainty: 'at_start', end: null });
    // Drawn on a 2000×1000 image, scaled to the base image's 1000×500.
    expect(feature('Kingdom of Ashar', 'Political - 4A 400').s.geometry).toEqual({
      polygons: [
        [
          [0, 500],
          [800, 500],
          [800, 0],
          [0, 0],
        ],
      ],
    });
  });

  it('makes a tab of another area a map of its own, of the place its name names', () => {
    const m = mapNamed('Ranalore - Map — Tidegate');
    expect(m.s.place).toBe(uidOf('Tidegate'));
    expect(feature('Harbour').s.geometry).toEqual({ point: [300, 300] });
  });

  it('shows what held as of a date: certain at the moment, possibly until the next, the painted image in its period', () => {
    const at = (text: string) =>
      mapView(w.svc, WIKI, mapNamed('Ranalore - Map').uid, readDate(w.svc, WIKI, text));
    const truth = (v: ReturnType<typeof at>, name: string, group: string) =>
      v.features.find((f) => f.name === name && f.group === group)?.truth;
    const v300 = at('4A 300');
    expect(truth(v300, 'Kingdom of Ashar', 'Political - 4A 300')).toBe('true');
    expect(truth(v300, 'Kingdom of Ashar', 'Political - 4A 400')).toBe('false');
    expect(v300.shown.painted).toBeNull();
    const v350 = at('4A 350');
    expect(truth(v350, 'Kingdom of Ashar', 'Political - 4A 300')).toBe('possibly');
    const v400 = at('4A 400');
    expect(truth(v400, 'Kingdom of Ashar', 'Political - 4A 300')).toBe('false');
    expect(truth(v400, 'Kingdom of Ashar', 'Political - 4A 400')).toBe('true');
    expect(v400.shown.painted).toBe(0);
    expect(v400.shown.image.width).toBe(2000);
    // The undated tab reads possibly everywhere; the geography always holds; the hidden pin is counted, not shown.
    expect(truth(v400, 'The Dark', 'Political - The Long Night')).toBe('possibly');
    expect(truth(v400, 'Ranalore Basin', 'Geography')).toBe('true');
    expect(v400.features.some((f) => f.name === 'Hidden Cove')).toBe(false);
    expect(v400.counts.hidden).toBe(1);
    expect(v400.ticks.map((t) => t.text)).toEqual(
      expect.arrayContaining([expect.stringContaining('300'), expect.stringContaining('400')]),
    );
  });

  it('is idempotent, and the pass at start runs once', async () => {
    const before = w.svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n;
    const again = await importLkMaps(w.svc, WIKI, w.f.world, PROJECT);
    expect(again).toMatchObject({ maps: 0, already: 2, revisions: 0 });
    expect(w.svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n).toBe(before);
    const first = await runMapImport(w.svc, () => w.f.world);
    expect(first?.[0]).toMatchObject({ maps: 0, already: 2 });
    expect(w.svc.db.prepare('SELECT name FROM wiki_upgrades WHERE name = ?').get(MAP_IMPORT)).toBeTruthy();
    expect(await runMapImport(w.svc, () => w.f.world)).toBeNull();
  });

  it('is one revision per map, by the import, reverted exactly', () => {
    const m = mapNamed('Ranalore - Map — Tidegate');
    const rev = w.svc.db
      .prepare<[number], { uid: string; author: string }>('SELECT uid, author FROM revisions WHERE id = ?')
      .get(m.row.created_rev!)!;
    expect(rev.author).toBe('importer');
    w.svc.revert(WIKI, rev.uid, { author: 'owner' });
    expect(mapNamed('Ranalore - Map — Tidegate').row.deleted).toBe(1);
    expect(feature('Harbour').row.deleted).toBe(1);
  });
});
