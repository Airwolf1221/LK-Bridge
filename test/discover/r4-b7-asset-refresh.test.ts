/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- parsed JSON tool results */
/**
 * R4 B7: `browse_asset_tree { refresh: true }` reads the folder live first (v3 F7, ADR 0070 G9). It crashed with
 * "Cannot read properties of undefined (reading 'ctx')": the tool took the asset service's `refreshFolder` off its
 * object and called it detached, so the method lost its `this`. No test had called it with `refresh: true`. G9 (an agent
 * reading the library live before it acts on art) depends on it.
 *
 * Through the MCP transport, against the mock LegendKeeper: the owner changes a NESTED folder in the LegendKeeper app (a
 * new subfolder with an image, an image moved out, one deleted), and the refresh shows what is there now, two levels
 * down, with the requests it made; without `refresh` the bridge's tree still shows what it had.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverWorld, type DiscoverWorld } from './world.js';

let w: DiscoverWorld;
let c: Client;
const call = (name: string, args: Record<string, unknown> = {}) => w.stack.call(c, name, args);
const PATH = 'Characters / Beastkin / Qishen / Mehrana al-Khalid';

beforeAll(async () => {
  w = await discoverWorld();
  c = await w.stack.connect();
});
afterAll(() => w.close());

describe('browse_asset_tree with refresh: true (R4 B7)', () => {
  it('reads a nested folder live and shows what the owner changed in the app', async () => {
    const before = await call('browse_asset_tree', { folder: PATH, depth: 1, includeAssets: true });
    expect(before.isError, before.text).toBe(false);
    const had = before.body.folder.assetCount as number;
    const mehrana = before.body.folder.id as string;
    const [moved, deleted] = (before.body.folder.assets as any[]).slice(0, 2).map((a) => a.id as string);

    // The owner, in the LegendKeeper app: a new subfolder holding one new image; one image moved to the library's top;
    // one deleted. The bridge's asset tree does not see any of it until it reads.
    const wardrobe = w.assets.folder('Wardrobe', mehrana);
    w.assets.image('Mehrana al-Khalid - Court Robe - Front', wardrobe);
    w.assets.outsideMove(moved!, null);
    w.assets.outsideDelete(deleted!);

    const stale = await call('browse_asset_tree', { folder: PATH, depth: 1 });
    expect(stale.body.folder.assetCount).toBe(had);
    expect(stale.body.folder.folders ?? []).toEqual([]);

    const r = await call('browse_asset_tree', { folder: PATH, depth: 1, includeAssets: true, refresh: true });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.refreshed).toMatchObject({ live: true });
    expect(r.body.refreshed.requests).toBeGreaterThan(0);
    expect(r.body.folder.assetCount).toBe(had - 2);
    const shown = (r.body.folder.assets as any[]).map((a) => a.id as string);
    expect(shown).not.toContain(moved);
    expect(shown).not.toContain(deleted);
    const sub = (r.body.folder.folders as any[]).find((f) => f.name === 'Wardrobe');
    expect(sub, JSON.stringify(r.body.folder.folders)).toBeDefined();
    expect(sub.assetCount).toBe(1);
    expect(sub.assets.map((a: any) => a.name)).toEqual(['Mehrana al-Khalid - Court Robe - Front']);
  });

  it('a refresh of a folder two levels down from the asked one reads only that branch', async () => {
    const r = await call('browse_asset_tree', {
      folder: `${PATH} / Wardrobe`,
      depth: 0,
      includeAssets: true,
      refresh: true,
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.path).toBe(`${PATH} / Wardrobe`);
    expect(r.body.folder.assetCount).toBe(1);
  });

  it('without `folder` the refresh is refused with what to give (no read is made)', async () => {
    const r = await call('browse_asset_tree', { refresh: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/REFRESH_NEEDS_FOLDER/);
  });
});
