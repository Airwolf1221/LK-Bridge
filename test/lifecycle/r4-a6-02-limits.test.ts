/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON replies */
/**
 * R4 A6-02: three limits an owner can meet are settings, changed on the Settings page and in force at once:
 *
 * - LIFECYCLE_SET_MAX_PAGES (100): the most pages one set change (`subtree: true`) handles, SET_TOO_LARGE above it;
 * - DELETE_COPY_MAX_PAGES (1,000): the most pages copied before one cascade delete, DELETE_COPY_FAILED above it;
 * - ASSET_URL_RELIST_MS (five minutes): how long a successful image URL listing stands before the next live one.
 *
 * Each is set through the owner's route (PUT /api/admin/settings/config/:key), seen to act, and reset.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_CSRF_PURPOSE } from '../../src/admin/guard.js';
import { PROJECT, PUBLIC_URL } from '../tools/helpers.js';
import { lifecycleWorld, type LifecycleWorld } from './world.js';

let w: LifecycleWorld;
let client: Client;
const LIMITS = {
  'key-min': 5000,
  'write-min': 2000,
  'key-hour': 60000,
  'write-hour': 30000,
  'project-hour': 60000,
};
const call = (tool: string, args: Record<string, unknown>) =>
  w.stack.call(client, tool, { project: 'test', ...args });

/** The owner's Settings page: one setting changed, or reset, through its route. */
async function setting(key: string, value: number | null): Promise<void> {
  const s = w.stack.services;
  const session = s.owner.createSession('127.0.0.1', 'vitest');
  const headers = {
    cookie: `${s.owner.sessionCookie}=${session}`,
    origin: PUBLIC_URL,
    'x-csrf-token': s.owner.csrfToken(session, ADMIN_CSRF_PURPOSE),
    'content-type': 'application/json',
  };
  const res =
    value === null
      ? await fetch(`${w.stack.base}/api/admin/settings/config/${key}/reset`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ confirm: true }),
        })
      : await fetch(`${w.stack.base}/api/admin/settings/config/${key}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ value, confirm: true }),
        });
  expect(res.status, `${key}: ${await res.clone().text()}`).toBe(200);
}

/** A page with `n` pages under it. */
function seedTree(root: string, n: number): void {
  w.repo.seed({ id: root, name: `[BSRC] Limit Root ${root}`, parentId: 'locs0001', tags: ['CANON'] });
  for (let i = 0; i < n; i++)
    w.repo.seed({
      id: `${root.slice(0, 5)}k${i}`.padEnd(8, '0'),
      name: `[BSRC] Limit Page ${root} ${i}`,
      parentId: root,
    });
}

beforeAll(async () => {
  w = await lifecycleWorld({ env: { LK_TIER_LIMITS: JSON.stringify(LIMITS) }, limits: LIMITS });
  client = await w.stack.connect();
}, 180_000);
afterAll(async () => w?.close());

describe('the limits are settings, in force at once (R4 A6-02)', () => {
  it('LIFECYCLE_SET_MAX_PAGES: a set larger than the owner’s cap is SET_TOO_LARGE naming it; reset, the default', async () => {
    seedTree('a602set1', 3);
    await w.stack.runtime.tree.sweep(PROJECT);
    await setting('LIFECYCLE_SET_MAX_PAGES', 3);
    const refused = await call('archive_page', { page: 'a602set1', subtree: true, dryRun: true });
    expect(refused.body.error, refused.text).toMatchObject({
      code: 'SET_TOO_LARGE',
      cap: 3,
      pagesAtLeast: 4,
    });
    expect(String(refused.body.error.message)).toMatch(/more than 3 pages .*LIFECYCLE_SET_MAX_PAGES/);
    await setting('LIFECYCLE_SET_MAX_PAGES', null);
    const again = await call('archive_page', { page: 'a602set1', subtree: true, dryRun: true });
    expect(again.body.error?.code, again.text).not.toBe('SET_TOO_LARGE');
  });

  it('DELETE_COPY_MAX_PAGES: a cascade larger than the owner’s limit is refused before anything is deleted', async () => {
    seedTree('a602del1', 3);
    await w.stack.runtime.tree.sweep(PROJECT);
    await setting('DELETE_COPY_MAX_PAGES', 2);
    const r = await call('delete_resource', { page: 'a602del1', cascade: true, confirm: true });
    expect(r.text).toMatch(/DELETE_COPY_FAILED/);
    expect(r.text).toMatch(/more than 2 pages.*DELETE_COPY_MAX_PAGES/);
    expect(w.repo.live('a602del1')).toBeDefined();
    await setting('DELETE_COPY_MAX_PAGES', null);
  });

  it('ASSET_URL_RELIST_MS: a listing 61 seconds old stands under the default, and not under a one-minute window', async () => {
    const assets = w.stack.runtime.assets;
    const url = 'https://assets.legendkeeper.com/a602-not-an-asset.webp';
    const first = await assets.checkUrls(PROJECT, [url]);
    expect(first.refreshed).toBe(true);
    const listedAt = (assets as unknown as { urlListedAt: Map<string, number> }).urlListedAt;
    listedAt.set(PROJECT, Date.now() - 61_000);
    const standing = await assets.checkUrls(PROJECT, [url]);
    expect(standing).toMatchObject({ refreshed: false, requests: 0 });
    expect(standing.retryAfter! - standing.refreshedAt!).toBe(5 * 60_000);
    await setting('ASSET_URL_RELIST_MS', 60_000);
    const read = await assets.checkUrls(PROJECT, [url]);
    expect(read.refreshed).toBe(true);
    expect(read.retryAfter! - read.refreshedAt!).toBe(60_000);
    await setting('ASSET_URL_RELIST_MS', null);
  });
});
