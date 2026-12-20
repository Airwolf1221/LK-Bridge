/**
 * R2.1 (ADR 0152, part 5): the owner's controls on a map's page, on the frozen map world (Ranalore's map: base image A,
 * 1000×500, and painted image B, 2000×1000, the same area; Tidegate's map: image C, 600×600).
 *
 * - Renaming a map: the entity pages' dated rename.
 * - What it shows: the place, with the map's version; stale refused.
 * - Its art: a new base image of the same shape moves every feature (and the scale's points) with the frame, with no
 *   warning; a different shape is warned about first; a painted image replaced and removed; each reverted exactly; the
 *   art stays in the Gallery.
 * - Deleting a map: its features listed and deleted with it, one revision, reverted exactly.
 */
import { describe, expect, it } from 'vitest';
import { mapArtPreview, removePainted, replaceMapArt, setMapScale } from '../../src/wiki/maps/owner.js';
import { saveMap } from '../../src/wiki/maps/editor.js';
import { featureStateOf, mapRow, mapStateOf, type FeatureRow } from '../../src/wiki/maps/model.js';
import { renameEntity } from '../../src/wiki/owner-facts.js';
import { deleteEntityOwner, entityDeletePreview } from '../../src/wiki/owner-pages.js';
import type { WikiService } from '../../src/wiki/service.js';
import { mapWorld, WIKI } from './maps/map-world.js';

const OWNER = { author: 'owner' };

const TABLES: Record<string, string> = {
  entities: 'SELECT uid, type_key, display_name, deleted FROM entities ORDER BY id',
  facts: 'SELECT uid, subject_id, property, value_text, value_entity, deleted FROM facts ORDER BY id',
  mapPlaces: 'SELECT map_id, place_id FROM map_places ORDER BY map_id, place_id',
  maps: 'SELECT entity_id, state, deleted FROM maps ORDER BY entity_id',
  features: 'SELECT uid, entity_id, state, deleted FROM map_features ORDER BY id',
  images: 'SELECT * FROM images ORDER BY entity_id',
};
const dump = (w: WikiService) =>
  Object.fromEntries(Object.entries(TABLES).map(([k, sql]) => [k, w.db.prepare(sql).all()]));

function world() {
  const { svc: w } = mapWorld();
  const maps = w.db
    .prepare<[], { uid: string; name: string; id: number }>(
      'SELECT e.uid, e.display_name AS name, e.id FROM maps m JOIN entities e ON e.id = m.entity_id WHERE m.deleted = 0',
    )
    .all();
  const ranalore = maps.find((m) => !m.name.includes('Tidegate'))!;
  const tidegate = maps.find((m) => m.name.includes('Tidegate'))!;
  const stateOf = (id: number) => mapStateOf(mapRow(w.store, id)!);
  const versionOf = (id: number) => mapRow(w.store, id)!.version;
  const features = (id: number) =>
    w.db
      .prepare<[number], FeatureRow>(
        'SELECT * FROM map_features WHERE map_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(id)
      .map((f) => ({ uid: f.uid, geometry: featureStateOf(f).geometry }));
  const a = stateOf(ranalore.id).image;
  const b = stateOf(ranalore.id).painted[0]!.image;
  const c = stateOf(tidegate.id).image;
  return { w, ranalore, tidegate, stateOf, versionOf, features, a, b, c };
}

describe('a map’s name and what it shows', () => {
  it('renames a map with the entity pages’ dated rename, and reverts', () => {
    const { w, ranalore } = world();
    const r = renameEntity(w, WIKI, {
      entity: ranalore.uid,
      name: 'The Map of Ranalore',
      from: { kind: 'point', text: '4A 300' },
    });
    expect(w.store.entity(ranalore.uid).display_name).toBe('The Map of Ranalore');
    w.revert(WIKI, r.revision, OWNER);
    expect(w.store.entity(ranalore.uid).display_name).toBe(ranalore.name);
  });

  it('changes the place with the map’s version, refuses a stale one, and reverts', () => {
    const { w, ranalore, stateOf, versionOf } = world();
    const place = w.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM entities WHERE display_name = 'Tidegate' AND type_key != 'map'",
      )
      .get()!.uid;
    const was = stateOf(ranalore.id).places;
    const v = versionOf(ranalore.id);
    const r = saveMap(w, WIKI, { map: ranalore.uid, changes: [{ op: 'place', version: v, place }] });
    expect(stateOf(ranalore.id).places).toEqual([place]);
    expect(() =>
      saveMap(w, WIKI, { map: ranalore.uid, changes: [{ op: 'place', version: v, place: null }] }),
    ).toThrow(/changed while you had it open/);
    w.revert(WIKI, r.revision, OWNER);
    expect(stateOf(ranalore.id).places).toEqual(was);
  });
});

describe('a map’s art', () => {
  it('replaces the base image with one of the same shape: features and the scale move with the frame, no warning', () => {
    const { w, ranalore, stateOf, versionOf, features, a, b } = world();
    setMapScale(w, WIKI, {
      map: ranalore.uid,
      version: versionOf(ranalore.id),
      scale: { a: [100, 100], b: [400, 500], distance: 50 },
    });
    const before = dump(w);
    const had = features(ranalore.id);
    expect(had.length).toBeGreaterThan(0);
    const pv = mapArtPreview(w, WIKI, { map: ranalore.uid, image: b });
    expect(pv.sameShape).toBe(true);
    expect(pv.warning).toBeUndefined();
    expect(pv.from).toMatchObject({ uid: a, width: 1000, height: 500 });
    expect(pv.to).toMatchObject({ uid: b, width: 2000, height: 1000 });
    expect(pv.words).toMatch(/kept over the same part of the picture.*stays in the Gallery/);
    const r = replaceMapArt(w, WIKI, { map: ranalore.uid, version: versionOf(ranalore.id), image: b });
    expect(stateOf(ranalore.id).image).toBe(b);
    const now = features(ranalore.id);
    const first = had.find((f) => 'point' in f.geometry)!;
    const moved = now.find((f) => f.uid === first.uid)!.geometry as { point: [number, number] };
    const p0 = (first.geometry as { point: [number, number] }).point;
    expect(moved.point).toEqual([p0[0] * 2, p0[1] * 2]);
    const scale = stateOf(ranalore.id).scale!;
    expect(scale.from).toEqual({ a: [200, 200], b: [800, 1000], distance: 50 });
    expect(scale.perPixel).toBeCloseTo(50 / 1000, 10);
    // The old image is still in the Gallery.
    expect(w.store.entity(a).deleted).toBe(0);
    // One revision, then Revert: as it was.
    w.revert(WIKI, r.revision, OWNER);
    expect(dump(w)).toEqual(before);
  });

  it('warns before saving when the new image’s shape differs, and refuses a stale version', () => {
    const { w, ranalore, versionOf, a, c } = world();
    const pv = mapArtPreview(w, WIKI, { map: ranalore.uid, image: c });
    expect(pv.sameShape).toBe(false);
    expect(pv.warning).toMatch(/different shape .*1 : 1.*2 : 1/);
    const v = versionOf(ranalore.id);
    replaceMapArt(w, WIKI, { map: ranalore.uid, version: v, image: c });
    expect(() => replaceMapArt(w, WIKI, { map: ranalore.uid, version: v, image: a })).toThrow(
      /changed while you had it open/,
    );
  });

  it('replaces and removes a painted image without moving a feature, each reverted', () => {
    const { w, ranalore, stateOf, versionOf, features, b, c } = world();
    const before = dump(w);
    const had = features(ranalore.id);
    const pv = mapArtPreview(w, WIKI, { map: ranalore.uid, image: c, painted: 0 });
    expect(pv.role).toBe('painted');
    expect(pv.from.uid).toBe(b);
    expect(pv.warning).toMatch(/stretched over the base image's frame/);
    const r1 = replaceMapArt(w, WIKI, {
      map: ranalore.uid,
      version: versionOf(ranalore.id),
      image: c,
      painted: 0,
    });
    const p = stateOf(ranalore.id).painted[0]!;
    expect(p.image).toBe(c);
    expect(features(ranalore.id)).toEqual(had);
    const r2 = removePainted(w, WIKI, { map: ranalore.uid, version: versionOf(ranalore.id), painted: 0 });
    expect(stateOf(ranalore.id).painted).toEqual([]);
    expect(w.store.entity(c).deleted).toBe(0);
    w.revert(WIKI, r2.revision, OWNER);
    expect(stateOf(ranalore.id).painted[0]!.image).toBe(c);
    w.revert(WIKI, r1.revision, OWNER);
    expect(dump(w)).toEqual(before);
  });
});

describe('deleting a map', () => {
  it('lists its features, deletes them with it in one revision (the art stays), and reverts exactly', () => {
    const { w, tidegate, c } = world();
    const before = dump(w);
    const pv = entityDeletePreview(w, WIKI, tidegate.uid);
    expect(pv.goes.features.length).toBeGreaterThan(0);
    const r = deleteEntityOwner(w, WIKI, {
      entity: tidegate.uid,
      version: w.store.entity(tidegate.uid).version,
      ...(pv.referred ? { references: 'plain' as const } : {}),
    });
    expect(mapRow(w.store, tidegate.id)!.deleted).toBe(1);
    expect(
      w.db
        .prepare<[number], { n: number }>(
          'SELECT COUNT(*) AS n FROM map_features WHERE map_id = ? AND deleted = 0',
        )
        .get(tidegate.id)!.n,
    ).toBe(0);
    expect(w.store.entity(c).deleted).toBe(0);
    w.revert(WIKI, r.revision, OWNER);
    expect(dump(w)).toEqual(before);
  });
});
