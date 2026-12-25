/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W5c.2 (ADR 0143): `wiki_map` on the imported fixture map world. Agents read a map as of a date without its geometry
 * (read), find the maps showing an entity (where), what lies at a pin (at), a polity's regions with the places inside
 * them (held), and distances with travel times in the world's days and hours (distance). They link, date and rename
 * features, each a revision by the agent; a change made on an older version is refused, and drawing (geometry, style,
 * hiding) is refused as the owner's. Fixtures only.
 */
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../../src/mcp/server.js';
import type { ToolDeps } from '../../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../../src/mcp/tools/wiki-write.js';
import { MISSING_MAPS, runUpgrades } from '../../../src/wiki/upgrades.js';
import { travelText } from '../../../src/wiki/maps/agent.js';
import { PROJECT } from '../frozen/worlds.js';
import { mapWorld, WIKI, type FrozenMapWorld } from './map-world.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;

let w: FrozenMapWorld;
let tool: McpToolProvider;
const MAP = 'Ranalore - Map';

const places = ['Ranalore', 'Tidegate'];
beforeAll(async () => {
  w = mapWorld();
  tool = wikiWriteTools(deps, () => w.svc, { mode: 'primary' }).find((t) => t.name === 'wiki_map')!;
  const set = await call({ action: 'places', map: MAP, places });
  expect(set.body).toMatchObject({ applied: true });
});
afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

async function call(
  args: Record<string, unknown>,
  provider = tool,
): Promise<{ body: any; isError: boolean }> {
  const r = await provider.handler(provider.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}
const feature = (name: string) =>
  w.svc.db
    .prepare<[string], { uid: string; version: number }>(
      'SELECT uid, version FROM map_features WHERE name = ? AND deleted = 0',
    )
    .get(name)!;

describe('wiki_map', () => {
  it('is a write tool with a short description that keeps drawing the owner’s and facts canon', () => {
    expect(tool.access).toBe('write');
    expect(tool.description.length).toBeLessThan(900);
    expect(tool.description).toMatch(/Never draw/);
    expect(tool.description).toMatch(/never change facts to match a map/);
    // TOOL-11: "Cost: none" left every description; the server's instructions say only lk_read and lk_draft cost.
    expect(tool.description).not.toMatch(/Cost:/);
  });

  it('sets the places on the fixture map and finds it from both pages', async () => {
    for (const entity of places) {
      const where = (await call({ action: 'where', entity })).body;
      expect(where.own).toContainEqual(expect.objectContaining({ name: MAP }));
    }
    const read = (await call({ action: 'read', map: 'Tidegate' })).body;
    expect(read).toMatchObject({ name: MAP, places: places.map((name) => ({ name })) });
    const reverse = await call({
      action: 'places',
      map: MAP,
      places: places.toReversed(),
      version: read.version,
    });
    expect(reverse.body).toMatchObject({ applied: true });
    expect((await call({ action: 'read', map: MAP })).body.place.name).toBe('Tidegate');
    w.svc.revert(WIKI, reverse.body.revision, { author: 'owner' });
  });

  it('reads a map as of a date, with no geometry', async () => {
    const r = (await call({ action: 'read', map: MAP, asOf: '4A 300' })).body;
    expect(r).toMatchObject({ name: MAP, size: { width: 1000, height: 500 }, scale: null });
    expect(r.moments).toEqual(expect.arrayContaining(['4A 300', '4A 400']));
    const names = r.features.map((f: any) => f.name);
    expect(names).toEqual(
      expect.arrayContaining(['Port', 'Tidegate', 'Mount Hollow', 'River Ash', 'Kingdom of Ashar']),
    );
    expect(r.features.some((f: any) => 'geometry' in f)).toBe(false);
    const pins = (await call({ action: 'read', map: MAP, type: 'pin' })).body.features;
    expect(new Set(pins.map((f: any) => f.type))).toEqual(new Set(['pin']));
  });

  it('finds where an entity is shown, what lies at its pin and what a polity holds', async () => {
    const where = (await call({ action: 'where', entity: 'Tidegate' })).body;
    expect(JSON.stringify(where)).toContain(MAP);
    // Tidegate's first pin (“Port”, linked by its uri) is at (500, 250); its second at (200, 400), in the basin.
    const at = (await call({ action: 'at', map: 'Tidegate', at: 'Tidegate', asOf: '4A 300' })).body;
    expect(at.map.places).toMatchObject(places.map((name) => ({ name })));
    expect(at.point).toEqual([500, 250]);
    expect(at.regions.map((f: any) => f.name)).toContain('Kingdom of Ashar');
    expect(at.nearest[0]).toMatchObject({ name: 'Port', entity: { name: 'Tidegate' }, away: '0 pixels' });
    const basin = (await call({ action: 'at', map: 'Tidegate', at: [200, 400], asOf: '4A 300' })).body;
    expect(basin.regions.map((f: any) => f.name).sort()).toEqual(['Kingdom of Ashar', 'Ranalore Basin']);
    const off = await call({ action: 'at', map: 'Tidegate', at: [5000, 1] });
    expect(off.isError).toBe(true);
    const held = (await call({ action: 'held', map: 'Tidegate', entity: 'Kingdom of Ashar', asOf: '4A 300' }))
      .body;
    expect(held.map.places).toMatchObject(places.map((name) => ({ name })));
    expect(held.regions).toHaveLength(1);
    expect(held.regions[0]).toMatchObject({ meaning: 'control', truth: 'true' });
    expect(held.regions[0].places.map((p: any) => p.name)).toEqual(['Tidegate']);
  });

  it('measures, in pixels without a scale, and with travel times in the world’s days once the owner sets one', async () => {
    const bare = (await call({ action: 'distance', map: 'Tidegate', path: 'River Ash' })).body;
    expect(bare).toMatchObject({ pixels: 1118, how: 'along the path “River Ash”' });
    expect(bare.map.places).toMatchObject(places.map((name) => ({ name })));
    expect(bare.note).toMatch(/no scale/);
    const m = w.svc.db
      .prepare<[], { uid: string }>(
        "SELECT e.uid FROM maps m JOIN entities e ON e.id = m.entity_id WHERE e.display_name = 'Ranalore - Map'",
      )
      .get()!.uid;
    w.svc.edit(WIKI, { author: 'owner' }, [
      {
        op: 'change_map',
        map: m,
        scale: { perPixel: 0.5, unit: 'kilometres' },
        speeds: [{ name: 'On foot', perDay: 30 }],
      },
    ]);
    const d = (await call({ action: 'distance', map: 'Tidegate', from: [500, 250], to: [200, 400] })).body;
    // Port (500, 250) to Tidegate (200, 400): 335.4 pixels, 167.7 km; 5.59 days on foot in a 30-hour day.
    expect(d).toMatchObject({
      distance: '168 kilometres',
      how: 'in a straight line',
      travel: [{ speed: 'On foot', time: '5 days and 18 hours' }],
    });
    expect(travelText(1, 30)).toBe('1 day');
    expect(travelText(0.999, 30)).toBe('1 day');
    expect(travelText(0.5, 30)).toBe('15 hours');
  });

  it('links, dates and renames features as the agent; an older version is refused', async () => {
    const mount = feature('Mount Hollow');
    const linked = await call({ action: 'link', feature: mount.uid, entity: 'Ranalore' });
    expect(linked.isError).toBe(false);
    expect(linked.body.revision).toMatch(/^r_/);
    const author = w.svc.db
      .prepare<[string], { author: string }>('SELECT author FROM revisions WHERE uid = ?')
      .get(linked.body.revision)!.author;
    expect(author).not.toBe('owner');
    const stale = await call({
      action: 'rename',
      feature: mount.uid,
      version: mount.version,
      name: 'Mt Hollow',
    });
    expect(stale.isError).toBe(true);
    expect(stale.body.code ?? stale.body.error?.code ?? JSON.stringify(stale.body)).toMatch(/CONFLICT/);
    expect(
      (await call({ action: 'rename', feature: mount.uid, name: 'Mount Hollow (the peak)' })).isError,
    ).toBe(false);
    const claim = feature('Ashari claims');
    const dated = await call({ action: 'date', feature: claim.uid, start: '4A 310', meaning: 'claim' });
    expect(dated.isError).toBe(false);
    const after = (await call({ action: 'read', map: MAP, asOf: '4A 320' })).body.features.find(
      (f: any) => f.uid === claim.uid,
    );
    expect(after).toMatchObject({ meaning: 'claim', period: { start: '4A 310' } });
  });

  it('refuses drawing: geometry, style and hiding are not its to change', () => {
    const f = feature('Port').uid;
    for (const extra of [
      { geometry: { point: [1, 1] } },
      { style: { iconColor: '#000000' } },
      { hidden: true },
    ])
      expect(() => tool.inputSchema.parse({ action: 'rename', feature: f, name: 'X', ...extra })).toThrow();
    expect(() => tool.inputSchema.parse({ action: 'move', feature: f })).toThrow();
  });
});

it('starts only from approved art of this map, closes the finding and reopens it on Revert', async () => {
  const create = wikiWriteTools(deps, () => w.svc, { mode: 'primary' }).find(
    (t) => t.name === 'wiki_create',
  )!;
  const image = w.svc.db
    .prepare<[], { uid: string }>(
      'SELECT e.uid FROM images i JOIN entities e ON e.id=i.entity_id WHERE e.deleted=0 LIMIT 1',
    )
    .get()!.uid;
  const owner = { author: 'owner' };
  const bare = await call({ type: 'map', name: 'North Sound' }, create);
  expect(bare.body.mapNote).toMatch(/no map yet.*wiki_map.*start/);
  expect(bare.body.findings).toContainEqual(
    expect.objectContaining({ kind: 'map', text: expect.stringContaining('has no map yet') }),
  );
  const map = Object.values(bare.body.created)[0] as string;
  const places = ['Tidegate', 'Ranalore'];
  const start = { action: 'start', map, image, places };
  expect(JSON.stringify((await call(start)).body)).toContain('approved_reference');
  const failed = await call({ type: 'map', name: 'West Coast', image }, create);
  expect(failed.isError).toBe(true);
  expect(() => w.svc.resolveMention(WIKI, 'West Coast')).toThrow();
  w.svc.edit(WIKI, owner, [
    { op: 'set_fact', subject: image, property: 'authority', value: { enum: 'approved_reference' } },
  ]);
  expect(JSON.stringify((await call(start)).body)).toContain('must depict');
  w.svc.edit(WIKI, owner, [{ op: 'link', from: image, property: 'depicts', to: map }]);
  const result = await call(start);
  expect(result.body).toMatchObject({ applied: true, resolvedFindings: expect.any(Array) });
  expect((await call({ action: 'read', map })).body.places).toMatchObject(places.map((name) => ({ name })));
  expect(JSON.stringify(result.body.changes)).toContain('started the map');
  expect(JSON.stringify((await call(start)).body)).toContain('already a map');
  const reverted = w.svc.revert(WIKI, result.body.revision, owner);
  expect(reverted.findings?.some((f) => f.kind === 'map')).toBe(true);
  expect((await call({ action: 'read', map })).isError).toBe(true);
  const id = w.svc.store.entity(map).id;
  const open = () =>
    w.svc.db.prepare("SELECT uid FROM findings WHERE kind='map' AND entity_id=? AND state='open'").all(id);
  w.svc.db.prepare("UPDATE findings SET state='resolved' WHERE kind='map' AND entity_id=?").run(id);
  runUpgrades(w.svc, [MISSING_MAPS]);
  expect(open()).toHaveLength(1);
  const made = await call({ type: 'map', name: 'West Coast', image, places }, create);
  expect(made.body).toMatchObject({ applied: true });
  const coast = Object.values(made.body.created)[0];
  expect((await call({ action: 'read', map: coast })).body.places).toMatchObject(
    places.map((name) => ({ name })),
  );
  w.svc.revert(WIKI, made.body.revision, owner);
  expect(w.svc.store.entity(String(coast)).deleted).toBe(1);
  const legacy = await call({ action: 'start', map, image, place: 'Ranalore' });
  expect(legacy.body.applied).toBe(true);
  expect((await call({ action: 'read', map })).body.places).toMatchObject([{ name: 'Ranalore' }]);
  w.svc.revert(WIKI, legacy.body.revision, owner);
});
