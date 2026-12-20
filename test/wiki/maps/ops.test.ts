/**
 * W5c.1 (ADR 0142): the map operations. Each records the whole state before and after, and a revert puts back exactly
 * what was there (refused, naming the later revision, when it changed since); a change made on an older version is
 * refused; agents link, date, set meaning and fix names, never draw (decision 2); maps and features are found by name;
 * the owner's scale by two points or a value; Review says what each revision did.
 */
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readDate, search } from '../../../src/wiki/reader.js';
import {
  featureStateOf,
  mapChangeWords,
  mapStateOf,
  type FeatureRow,
  type MapRow,
} from '../../../src/wiki/maps/model.js';
import { mapsList } from '../../../src/wiki/maps/read.js';
import { scaleFrom, setMapScale } from '../../../src/wiki/maps/owner.js';
import { WikiError } from '../../../src/wiki/store.js';
import { mapWorld, WIKI, type FrozenMapWorld } from './map-world.js';

let w: FrozenMapWorld;
let mapUid: string;
let imageUid: string;
const OWNER = { author: 'owner' } as const;
const AGENT = { author: 'agent:test', tool: 'wiki_edit' } as const;

const map = () => {
  const r = w.svc.db
    .prepare<[string], MapRow>('SELECT m.* FROM maps m JOIN entities e ON e.id = m.entity_id WHERE e.uid = ?')
    .get(mapUid)!;
  return { row: r, s: mapStateOf(r) };
};
const feat = (uid: string) => {
  const r = w.svc.db.prepare<[string], FeatureRow>('SELECT * FROM map_features WHERE uid = ?').get(uid)!;
  return { row: r, s: featureStateOf(r) };
};
const uidOf = (name: string) =>
  w.svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
    .get(name)!.uid;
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
  mapUid = uidOf('Ranalore - Map');
  imageUid = map().s.image;
});

afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

describe('map operations', () => {
  it('migrates the frozen single place and its creation history, then reverts ordered agent edits', () => {
    const original = map();
    const first = uidOf('Ranalore');
    const second = uidOf('Tidegate');
    expect(original.s.places).toEqual([first]);
    expect(original.s).not.toHaveProperty('place');
    const created = w.svc.db
      .prepare<[number], { before: string | null; after: string }>(
        "SELECT before, after FROM map_changes WHERE item_id=? AND kind='map' ORDER BY revision_id,seq",
      )
      .get(original.row.entity_id)!;
    expect(created.before).toBeNull();
    expect(JSON.parse(created.after)).toEqual(original.s);
    const change = (places: string[]) => w.svc.edit(WIKI, AGENT, [{ op: 'change_map', map: mapUid, places }]);
    const added = change([first, second]);
    const both = map().s;
    expect(both.places).toEqual([first, second]);
    const list = mapsList(w.svc, WIKI, readDate(w.svc, WIKI, '4A 300'));
    expect(list.maps.find((m) => m.uid === mapUid)?.places.map((p) => p.uid)).toEqual([first, second]);
    const reordered = change([second, first]);
    expect(map().s.places).toEqual([second, first]);
    expect(() => change([first, first])).toThrow(/only once/);
    w.svc.revert(WIKI, reordered.revision, OWNER);
    expect(map().s).toEqual(both);
    w.svc.revert(WIKI, added.revision, OWNER);
    expect(map().s).toEqual(original.s);
    const old = w.svc.edit(WIKI, AGENT, [{ op: 'change_map', map: mapUid, place: second }]);
    expect(map().s.places).toEqual([second]);
    w.svc.revert(WIKI, old.revision, OWNER);
    const cleared = change([]);
    expect(map().s.places).toEqual([]);
    w.svc.revert(WIKI, cleared.revision, OWNER);
  });

  it('makes a map and draws on it as the owner, each change kept whole, and reverts exactly', () => {
    const made = w.svc.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$m', type: 'map', name: 'Tidegate Harbour Chart', distinct: true },
      { op: 'create_map', map: '$m', image: imageUid, places: [uidOf('Tidegate'), uidOf('Ranalore')] },
      {
        op: 'add_feature',
        ref: '$p',
        map: '$m',
        type: 'pin',
        name: 'Lighthouse',
        geometry: { point: [10.12345, 20] },
      },
      {
        op: 'add_feature',
        map: '$m',
        type: 'region',
        name: 'Harbour Ward',
        geometry: {
          polygons: [
            [
              [0, 0],
              [10, 0],
              [10, 10],
            ],
          ],
        },
        meaning: 'control',
        start: { kind: 'year', year: 1250607 },
        certainty: 'at_start',
      },
    ]);
    const created = w.svc.db
      .prepare<[number], MapRow>('SELECT * FROM maps WHERE entity_id=?')
      .get(w.svc.store.entity(made.refs.$m!).id)!;
    expect(mapStateOf(created).places).toEqual([uidOf('Tidegate'), uidOf('Ranalore')]);
    const pin = made.refs.$p!;
    expect(pin).toMatch(/^mf_[0-9a-z]{16}$/);
    // A thousandth of a pixel.
    expect(feat(pin).s.geometry).toEqual({ point: [10.123, 20] });
    const moved = w.svc.edit(WIKI, OWNER, [
      {
        op: 'change_feature',
        feature: pin,
        version: 1,
        geometry: { point: [50, 60] },
        style: { iconColor: '#112233' },
      },
    ]);
    expect(feat(pin).row.version).toBe(2);
    // Review says what it did.
    const rev = w.svc.db
      .prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid = ?')
      .get(moved.revision)!;
    expect(mapChangeWords(w.svc.store, rev.id, (u) => u)).toEqual([
      'changes the pin “Lighthouse”: moved or reshaped; restyled',
    ]);
    w.svc.revert(WIKI, moved.revision, OWNER);
    expect(feat(pin).s.geometry).toEqual({ point: [10.123, 20] });
    expect(feat(pin).s.style).toEqual({});
    // Reverting the revision that made the map takes the map and its features away.
    w.svc.revert(WIKI, made.revision, OWNER);
    expect(feat(pin).row.deleted).toBe(1);
  });

  it('refuses a change made on an older version', () => {
    const f = w.svc.db
      .prepare<[], { uid: string; version: number }>(
        "SELECT uid, version FROM map_features WHERE name = 'Mount Hollow'",
      )
      .get()!;
    const e = refusal(() =>
      w.svc.edit(WIKI, OWNER, [
        { op: 'change_feature', feature: f.uid, version: f.version + 3, name: 'Mt Hollow' },
      ]),
    );
    expect(e.code).toBe('CONFLICT');
    const m = refusal(() =>
      w.svc.edit(WIKI, OWNER, [{ op: 'change_map', map: mapUid, version: 99, scale: null }]),
    );
    expect(m.code).toBe('CONFLICT');
  });

  it('refuses a revert when the feature changed since, naming the later revision', () => {
    const f = w.svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM map_features WHERE name = 'River Ash'")
      .get()!.uid;
    const a = w.svc.edit(WIKI, OWNER, [{ op: 'change_feature', feature: f, name: 'River Ashe' }]);
    const b = w.svc.edit(WIKI, OWNER, [{ op: 'change_feature', feature: f, name: 'The Ashe' }]);
    const e = refusal(() => w.svc.revert(WIKI, a.revision, OWNER));
    expect(e.code).toBe('CONFLICT');
    expect(e.message).toContain(b.revision);
    w.svc.revertTogether(WIKI, [b.revision, a.revision], OWNER);
    expect(feat(f).s.name).toBe('River Ash');
  });

  it('lets an agent link, date, set meaning and rename, and never draw', () => {
    const f = w.svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM map_features WHERE name = 'Ashari claims'")
      .get()!.uid;
    w.svc.edit(WIKI, AGENT, [
      {
        op: 'change_feature',
        feature: f,
        entity: uidOf('Kingdom of Ashar'),
        meaning: 'claim',
        name: 'Ashari Claims',
      },
    ]);
    expect(feat(f).s).toMatchObject({ entity: uidOf('Kingdom of Ashar'), name: 'Ashari Claims' });
    for (const op of [
      {
        op: 'change_feature',
        feature: f,
        geometry: {
          polygons: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
          ],
        },
      },
      { op: 'change_feature', feature: f, style: { color: '#000000' } },
      { op: 'change_feature', feature: f, hidden: true },
      { op: 'delete_feature', feature: f },
      { op: 'add_feature', map: mapUid, type: 'pin', geometry: { point: [1, 1] } },
      { op: 'change_map', map: mapUid, scale: { perPixel: 1, unit: 'kilometres' } },
      { op: 'create_map', map: mapUid, image: imageUid, scale: { perPixel: 1, unit: 'kilometres' } },
      { op: 'create_map', map: mapUid, image: imageUid, painted: [] },
      { op: 'create_map', map: mapUid, image: imageUid, speeds: [] },
      { op: 'delete_map', map: mapUid },
    ])
      expect(refusal(() => w.svc.edit(WIKI, AGENT, [op])).code).toBe('OWNER_ONLY');
  });

  it('refuses a meaning on anything but a region, and a geometry that does not fit the type', () => {
    expect(
      refusal(() =>
        w.svc.edit(WIKI, OWNER, [
          { op: 'add_feature', map: mapUid, type: 'pin', geometry: { point: [1, 1] }, meaning: 'control' },
        ]),
      ).code,
    ).toBe('INVALID');
    expect(
      refusal(() =>
        w.svc.edit(WIKI, OWNER, [
          { op: 'add_feature', map: mapUid, type: 'region', geometry: { point: [1, 1] } },
        ]),
      ).code,
    ).toBe('INVALID');
  });

  it('finds maps and features by name', () => {
    const r = search(w.svc, WIKI, 'Hollow');
    expect(r.features?.map((f) => f.name)).toContain('Mount Hollow');
    expect(r.features?.[0]?.href).toMatch(/^\/ui\/w\/map\/e_[0-9a-z]{16}\?feature=mf_/);
    expect(search(w.svc, WIKI, 'Ranalore Map').names.map((n) => n.name)).toContain('Ranalore - Map');
  });

  it('sets the scale by two points and a known distance, or as a value, as one owner revision', () => {
    expect(scaleFrom({ a: [0, 0], b: [300, 400], distance: 1000 }, 'kilometres')).toEqual({
      perPixel: 2,
      unit: 'kilometres',
      from: { a: [0, 0], b: [300, 400], distance: 1000 },
    });
    expect(() => scaleFrom({ a: [1, 1], b: [1, 1], distance: 5 }, 'kilometres')).toThrow(/two points/);
    const v = map().row.version;
    setMapScale(w.svc, WIKI, {
      map: mapUid,
      version: v,
      scale: { a: [0, 0], b: [0, 100], distance: 250 },
      speeds: [{ name: 'On foot', perDay: 30 }],
    });
    expect(map().s.scale).toMatchObject({ perPixel: 2.5, unit: 'kilometres' });
    expect(map().s.speeds).toEqual([{ name: 'On foot', perDay: 30 }]);
    expect(
      refusal(() => setMapScale(w.svc, WIKI, { map: mapUid, version: v, scale: { perPixel: 3 } })).code,
    ).toBe('CONFLICT');
    setMapScale(w.svc, WIKI, {
      map: mapUid,
      version: map().row.version,
      scale: { perPixel: 3, unit: 'leagues' },
    });
    expect(map().s.scale).toEqual({ perPixel: 3, unit: 'leagues' });
  });
});
