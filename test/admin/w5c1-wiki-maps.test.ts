/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W5c.1 (ADR 0142): maps through the real admin stack. The once-only map import waits, unrecorded, while the bridge's
 * snapshot store holds no full snapshot of the project; the tiles are cut in the background for every image a map uses
 * (never blocking a request) and served from disk to the owner only; the map, the list, an entity's maps and the
 * slider's dates are read as of a date; the scale is set as one owner revision (409 on an old version). No route makes
 * a LegendKeeper request.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importLkMaps, MAP_IMPORT } from '../../src/wiki/maps/lk-import.js';
import { tileDirOf, tileUrlOf } from '../../src/wiki/maps/tiles.js';
import { PROJECT } from '../wiki/import/fixture.js';
import { importedMapWorld, type MapWorld } from '../wiki/maps/map-world.js';
import { startAdminStack, type AdminStack } from './helpers.js';

const R = '/api/admin/wiki/read';
const imageDir = mkdtempSync(join(tmpdir(), 'lkb-w5c1-maps-'));
let stack: AdminStack;
let w: MapWorld;
let mapUid: string;

beforeAll(async () => {
  stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary', WIKI_IMAGE_DIR: imageDir },
  });
  const name = stack.runtime.projects.agentDefault().name;
  w = await importedMapWorld({ wiki: name, dir: imageDir });
  await importLkMaps(w.svc, name, w.f.world, PROJECT);
  mapUid = w.svc.db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE type_key = 'map' AND display_name = 'Ranalore - Map'",
    )
    .get()!.uid;
  stack.runtime.wiki.attach(w.svc);
  await stack.runtime.wiki.mapsImported();
  await stack.runtime.wiki.tiles!.idle();
}, 60_000);

afterAll(async () => {
  stack.runtime.wiki.attach(null);
  w.svc.close();
  await stack.close();
  rmSync(imageDir, { recursive: true, force: true });
});

describe('maps in the admin stack', () => {
  it('leaves the once-only import unrecorded while no full snapshot of the project can be read', () => {
    expect(w.svc.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(MAP_IMPORT)).toBeUndefined();
  });

  it('cuts tiles for every image a map uses, in the background, and records each one’s time', () => {
    const p = stack.runtime.wiki.tiles!.progress();
    expect(p).toMatchObject({ waiting: 0, running: 0, failed: 0, done: 3 });
    expect(p.tiles).toBeGreaterThan(3);
    for (const r of w.svc.db
      .prepare<[], { sha256: string; ms: number }>('SELECT sha256, ms FROM map_tiles')
      .all()) {
      expect(existsSync(join(imageDir, tileDirOf(r.sha256), '0', '0', '0.webp'))).toBe(true);
      expect(r.ms).toBeGreaterThanOrEqual(0);
    }
  });

  it('serves a tile from disk to the owner only, and nothing outside the tile paths', async () => {
    const sha = w.svc.db
      .prepare<[], { sha256: string }>('SELECT sha256 FROM map_tiles ORDER BY sha256')
      .get()!.sha256;
    const url = tileUrlOf(sha).replace('{z}', '0').replace('{y}', '0').replace('{x}', '0');
    const r = await fetch(stack.base + url, { headers: { cookie: stack.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect((await fetch(stack.base + url)).status).toBe(401);
    const bad = await fetch(stack.base + url.replace('/0.webp', '/0.png'), {
      headers: { cookie: stack.cookie },
    });
    expect(bad.status).toBe(404);
    const far = await fetch(stack.base + url.replace(/\/0\/0\/0\.webp$/, '/0/9/9.webp'), {
      headers: { cookie: stack.cookie },
    });
    expect(far.status).toBe(404);
  });

  it('reads a map as of a date, the list nested by place, an entity’s maps and the slider’s dates', async () => {
    const v = (await stack.get(`${R}/map?ref=${mapUid}&asOf=${encodeURIComponent('4A 400')}`)).json;
    expect(v.name).toBe('Ranalore - Map');
    expect(v.shown.painted).toBe(0);
    expect(v.image.tiles.state).toBe('done');
    expect(
      v.features.find((f: any) => f.name === 'Kingdom of Ashar' && f.group === 'Political - 4A 400').truth,
    ).toBe('true');
    // A place gives its first map.
    const byPlace = (await stack.get(`${R}/map?ref=Ranalore&asOf=${encodeURIComponent('4A 400')}`)).json;
    expect(byPlace.uid).toBe(mapUid);
    const list = (await stack.get(`${R}/maps?asOf=${encodeURIComponent('4A 400')}`)).json;
    expect(list.total).toBe(2);
    const ranalore = list.maps.find((m: any) => m.name === 'Ranalore - Map');
    expect(ranalore.place.name).toBe('Ranalore');
    const of = (await stack.get(`${R}/maps-of?ref=Tidegate&asOf=${encodeURIComponent('4A 400')}`)).json;
    expect(of.own.map((m: any) => m.name)).toEqual(['Ranalore - Map — Tidegate']);
    expect(of.shownOn[0].features.map((f: any) => f.name).sort()).toEqual(['Port', 'Tidegate']);
    const dates = (await stack.get(`${R}/map-dates?pos=${v.ticks[0].lo}&detail=1`)).json;
    expect(dates.dates[0].text).toContain('300');
    expect((await stack.get(`${R}/map-dates?pos=abc`)).status).toBe(400);
  });

  it('sets the scale as one owner revision, refusing an old version', async () => {
    const lk = stack.mock.calls.length;
    const v = (await stack.get(`${R}/map?ref=${mapUid}`)).json;
    const ok = await stack.post('/api/admin/wiki/edit/map/scale', {
      map: mapUid,
      version: v.version,
      scale: { a: [0, 0], b: [0, 100], distance: 500 },
      speeds: [{ name: 'Riding', perDay: 60 }],
    });
    expect(ok.status).toBe(200);
    const after = (await stack.get(`${R}/map?ref=${mapUid}`)).json;
    expect(after.scale).toMatchObject({ perPixel: 5, unit: 'kilometres' });
    expect(after.hoursPerDay).toBe(30);
    const stale = await stack.post('/api/admin/wiki/edit/map/scale', {
      map: mapUid,
      version: v.version,
      scale: null,
    });
    expect(stale.status).toBe(409);
    expect(stack.mock.calls.length).toBe(lk);
  });
});
