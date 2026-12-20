/**
 * W5c.2 (ADR 0143): the owner's map editor on the imported fixture map world. A save is one owner revision whatever it
 * holds (drawn, moved, restyled, grouped, linked, dated, hidden, deleted), reverted exactly; a change made on an older
 * version is refused. New moment copies a political layer to a new date (certain then, possibly until the next; the
 * layer before now runs to it). A new map is made of an image the wiki holds, and its tiling is reported as it goes. A
 * painted political image is added with its period, by default until the next moment. Dates are read by the calendar.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPainted, newMap, newMoment, saveMap, tilingOf } from '../../../src/wiki/maps/editor.js';
import { featureStateOf, mapStateOf, type FeatureRow, type MapRow } from '../../../src/wiki/maps/model.js';
import { mapView } from '../../../src/wiki/maps/read.js';
import { tileDirOf } from '../../../src/wiki/maps/tiles.js';
import { readDate } from '../../../src/wiki/reader.js';
import { WikiError } from '../../../src/wiki/store.js';
import { mapWorld, WIKI, type FrozenMapWorld } from './map-world.js';

let w: FrozenMapWorld;
const MAP = 'Ranalore - Map';
const feat = (name: string) =>
  w.svc.db
    .prepare<[string], FeatureRow>('SELECT * FROM map_features WHERE name = ? AND deleted = 0 ORDER BY id')
    .all(name);
const theMap = () =>
  w.svc.db
    .prepare<[string], MapRow & { uid: string }>(
      'SELECT m.*, e.uid FROM maps m JOIN entities e ON e.id = m.entity_id WHERE e.display_name = ?',
    )
    .get(MAP)!;
const uidOf = (name: string) =>
  w.svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
    .get(name)!.uid;
const author = (rev: string) =>
  w.svc.db.prepare<[string], { author: string }>('SELECT author FROM revisions WHERE uid = ?').get(rev)!
    .author;
const refusal = (f: () => unknown): WikiError => {
  try {
    f();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('not refused');
};

beforeAll(() => {
  w = mapWorld();
});
afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

describe('the owner’s map editor', () => {
  it('starts this map on the existing entity without making a duplicate', () => {
    const map = w.svc.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', type: 'map', name: 'Outer Harbour', ref: '$m' },
    ]).refs.$m!;
    const count = () => w.svc.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE type_key='map'").get();
    const before = count();
    const r = newMap(w.svc, WIKI, { map, image: mapStateOf(theMap()).image });
    expect(r.map).toBe(map);
    expect(count()).toEqual(before);
    expect(author(r.revision)).toBe('owner');
    w.svc.revert(WIKI, r.revision, { author: 'owner' });
    expect(w.svc.store.entity(map).deleted).toBe(0);
  });

  it('saves drawing, moving, styling, grouping, linking, dating, hiding and deleting as one revision', () => {
    const port = feat('Port')[0]!;
    const basin = feat('Ranalore Basin')[0]!;
    const mount = feat('Mount Hollow')[0]!;
    const r = saveMap(w.svc, WIKI, {
      map: MAP,
      changes: [
        {
          op: 'add',
          type: 'region',
          name: 'Saltmarsh Reach',
          geometry: {
            polygons: [
              [
                [700, 300],
                [900, 300],
                [900, 450],
              ],
            ],
          },
          style: { color: '#228844' },
          group: 'Political - 4A 300',
          entity: uidOf('Kingdom of Ashar'),
          meaning: 'control',
          start: '4A 300',
          end: '4A 400',
          certainty: 'at_start',
        },
        {
          op: 'change',
          feature: port.uid,
          version: port.version,
          geometry: { point: [510, 255] },
          style: { iconColor: '#112233' },
        },
        { op: 'change', feature: basin.uid, version: basin.version, group: 'Waters', hidden: true },
        { op: 'delete', feature: mount.uid, version: mount.version },
      ],
    });
    expect(author(r.revision)).toBe('owner');
    expect(r.message).toMatch(/Wiki review/);
    const reach = featureStateOf(feat('Saltmarsh Reach')[0]!);
    expect(reach).toMatchObject({
      type: 'region',
      meaning: 'control',
      certainty: 'at_start',
      group: 'Political - 4A 300',
    });
    expect(reach.start).toEqual(readDate(w.svc, WIKI, '4A 300').spec);
    expect(featureStateOf(feat('Port')[0]!).geometry).toEqual({ point: [510, 255] });
    expect(featureStateOf(feat('Ranalore Basin')[0]!)).toMatchObject({ group: 'Waters', hidden: true });
    expect(feat('Mount Hollow')).toEqual([]);
    // One revision, reverted exactly.
    expect(
      w.svc.db
        .prepare<[string], { n: number }>(
          'SELECT COUNT(*) AS n FROM map_changes c JOIN revisions r ON r.id = c.revision_id WHERE r.uid = ?',
        )
        .get(r.revision)!.n,
    ).toBe(4);
    w.svc.revert(WIKI, r.revision, { author: 'owner' });
    expect(feat('Saltmarsh Reach')).toEqual([]);
    expect(featureStateOf(feat('Port')[0]!).geometry).toEqual(featureStateOf(port).geometry);
    expect(feat('Mount Hollow')).toHaveLength(1);
  });

  it('refuses a change made on an older version, and a date the calendar does not read', () => {
    const port = feat('Port')[0]!;
    expect(
      refusal(() =>
        saveMap(w.svc, WIKI, {
          map: MAP,
          changes: [{ op: 'change', feature: port.uid, version: port.version - 1, name: 'Old Port' }],
        }),
      ).code,
    ).toBe('CONFLICT');
    expect(
      refusal(() =>
        saveMap(w.svc, WIKI, {
          map: MAP,
          changes: [{ op: 'change', feature: port.uid, version: port.version, start: 'the Long Night' }],
        }),
      ).code,
    ).toBe('INVALID');
  });

  it('copies a political layer to a new moment: certain then, possibly until the next; the one before now runs to it', () => {
    const before = feat('Kingdom of Ashar').map(featureStateOf);
    expect(before).toHaveLength(2);
    const r = newMoment(w.svc, WIKI, { map: MAP, from: '4A 300', at: '4A 350' });
    expect(r.copied).toBeGreaterThanOrEqual(1);
    const at = (t: string) => readDate(w.svc, WIKI, t).spec;
    const now = feat('Kingdom of Ashar').map(featureStateOf);
    const by = (t: string) => now.find((s) => JSON.stringify(s.start) === JSON.stringify(at(t)))!;
    expect(by('4A 300').end).toEqual(at('4A 350'));
    expect(by('4A 350')).toMatchObject({ end: at('4A 400'), certainty: 'at_start', meaning: 'control' });
    expect(by('4A 350').geometry).toEqual(by('4A 300').geometry);
    // The slider has the new tick, and the copy is certain at it.
    const v = mapView(w.svc, WIKI, MAP, readDate(w.svc, WIKI, '4A 350'));
    expect(v.ticks.map((t) => t.text)).toContain('4A 350');
    expect(v.features.filter((f) => f.name === 'Kingdom of Ashar' && f.truth === 'true')).toHaveLength(1);
    expect(refusal(() => newMoment(w.svc, WIKI, { map: MAP, from: '4A 300', at: '4A 350' })).message).toMatch(
      /already has a moment/,
    );
    expect(refusal(() => newMoment(w.svc, WIKI, { map: MAP, from: '4A 123', at: '4A 360' })).message).toMatch(
      /no political layer/,
    );
  });

  it('makes a new map of an image the wiki holds, and reports its tiling as it goes', () => {
    const image = mapStateOf(theMap()).image;
    const r = newMap(w.svc, WIKI, { name: 'Ranalore (a second chart)', image, place: uidOf('Ranalore') });
    expect(author(r.revision)).toBe('owner');
    const v = mapView(w.svc, WIKI, r.map, readDate(w.svc, WIKI, '4A 300'));
    expect(v).toMatchObject({ name: 'Ranalore (a second chart)', features: [] });
    const t = tilingOf(w.svc, WIKI, r.map, w.dir);
    expect(t.images).toEqual([expect.objectContaining({ role: 'base', state: 'none' })]);
    // While its image is being cut, the tiles written so far.
    const sha = w.svc.db
      .prepare<[string], { sha: string }>(
        'SELECT i.file_sha256 AS sha FROM images i JOIN entities e ON e.id = i.entity_id WHERE e.uid = ?',
      )
      .get(image)!.sha;
    w.svc.db
      .prepare(
        `INSERT INTO map_tiles (sha256, state, width, height, tile_size, max_zoom, tiles, bytes, ms, error, queued_at, started_at, finished_at)
         VALUES (?, 'running', 1000, 500, 256, 2, 0, 0, NULL, NULL, 1, 2, NULL)`,
      )
      .run(sha);
    const tmp = join(w.dir, `${tileDirOf(sha)}.123.abc.tmp`, '0', '0');
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, '0.webp'), 'x');
    writeFileSync(join(tmp, '1.webp'), 'x');
    expect(tilingOf(w.svc, WIKI, r.map, w.dir).images[0]).toMatchObject({
      state: 'running',
      soFar: 2,
      since: 2,
    });
    expect(refusal(() => newMap(w.svc, WIKI, { name: 'Not a map', image: uidOf('Tidegate') })).code).toBe(
      'INVALID',
    );
  });

  it('adds a painted political image with its period, by default until the next moment', () => {
    const m = theMap();
    const image = mapStateOf(m).image;
    addPainted(w.svc, WIKI, {
      map: MAP,
      version: m.version,
      image,
      name: 'Ashar at its height',
      start: '4A 360',
    });
    const p = mapStateOf(theMap()).painted.find((x) => x.name === 'Ashar at its height')!;
    expect(p).toMatchObject({ certainty: 'at_start' });
    expect(p.start).toEqual(readDate(w.svc, WIKI, '4A 360').spec);
    expect(p.end).toEqual(readDate(w.svc, WIKI, '4A 400').spec);
    expect(
      refusal(() =>
        addPainted(w.svc, WIKI, { map: MAP, version: m.version, image, name: 'Stale', start: '4A 370' }),
      ).code,
    ).toBe('CONFLICT');
  });
});
