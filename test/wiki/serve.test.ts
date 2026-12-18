/**
 * W2b (ADR 0108): the wiki's images over HTTP (owner only, cached privately for a year, never open to the world), and
 * the admin completeness report. Against the admin stack and the mock LegendKeeper: no live system.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WikiImageFiles, imageUrlOf } from '../../src/wiki/images/store.js';
import { WIKI_IMAGE_CACHE } from '../../src/wiki/images/serve.js';
import { WikiService } from '../../src/wiki/service.js';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';
import { ARKONA_CALENDAR } from './helpers.js';

const imageDir = mkdtempSync(join(tmpdir(), 'lkb-wiki-images-'));
let stack: AdminStack;
let svc: WikiService;
let sha: string;
let bytes: Buffer;

beforeAll(async () => {
  stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_IMAGE_DIR: imageDir } });
  const project = stack.runtime.projects.agentDefault().name;
  svc = WikiService.open(':memory:');
  svc.createWiki(project, 'Test', ARKONA_CALENDAR);
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#7a3' } })
    .png()
    .toBuffer();
  const files = new WikiImageFiles(svc.db, imageDir);
  sha = (await files.put(png)).sha256;
  bytes = readFileSync(files.pathOf(sha));
  stack.runtime.wiki.attach(svc);
});
afterAll(async () => {
  stack.runtime.wiki?.attach(null);
  svc?.close();
  await stack.close();
});

describe('serving wiki images', () => {
  it('sends the owner the file, cached privately for a year with the fingerprint as its ETag', async () => {
    const r = await fetch(stack.base + imageUrlOf(sha), { headers: { cookie: stack.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect(r.headers.get('cache-control')).toBe(WIKI_IMAGE_CACHE);
    expect(r.headers.get('etag')).toBe(`"${sha}"`);
    expect(Buffer.from(await r.arrayBuffer()).equals(bytes)).toBe(true);
    const again = await fetch(stack.base + imageUrlOf(sha), {
      headers: { cookie: stack.cookie, 'if-none-match': `"${sha}"` },
    });
    expect(again.status).toBe(304);
  });

  it('opens the full-size file inline, at its uploaded resolution (R2.1, ADR 0152: “Full size” and a tile’s link)', async () => {
    const big = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#357' } })
      .png()
      .toBuffer();
    const full = (await new WikiImageFiles(svc.db, imageDir).put(big)).sha256;
    const r = await fetch(stack.base + imageUrlOf(full), { headers: { cookie: stack.cookie } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect(r.headers.get('content-disposition')).toBe('inline');
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([2400, 1600]);
    const anon = await fetch(stack.base + imageUrlOf(full));
    expect(anon.status).toBe(401);
  });

  it('refuses anyone without an owner session, and another site', async () => {
    const anon = await fetch(stack.base + imageUrlOf(sha));
    expect(anon.status).toBe(401);
    expect(anon.headers.get('cache-control')).toBe('no-store');
    const bad = await fetch(stack.base + imageUrlOf(sha), { headers: { cookie: 'lkb_session=nope' } });
    expect(bad.status).toBe(401);
    const cross = await fetch(stack.base + imageUrlOf(sha), {
      headers: { cookie: stack.cookie, 'sec-fetch-site': 'cross-site' },
    });
    expect(cross.status).toBe(403);
  });

  it('answers only an exact fingerprint path', async () => {
    const get = (p: string) => fetch(stack.base + p, { headers: { cookie: stack.cookie } });
    expect((await get(`/wiki-images/00/00/${sha}.webp`)).status).toBe(404);
    expect((await get(`/wiki-images/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.png`)).status).toBe(404);
    expect((await get(`/wiki-images/${sha.slice(0, 2)}/${sha.slice(2, 4)}/..%2F..%2Fbridge.db`)).status).toBe(
      404,
    );
    const absent = 'f'.repeat(64);
    expect((await get(imageUrlOf(absent))).status).toBe(404);
  });

  it('does not count looking at an image as a use of the session', async () => {
    const r = await fetch(stack.base + imageUrlOf(sha), { headers: { cookie: stack.cookie } });
    expect(r.headers.get('set-cookie')).toBeNull();
  });
});

describe('GET /api/admin/wiki/images', () => {
  it('is gone with the shadow sync’s Wiki page (W4f, ADR 0135): the switch-over check reports completeness', async () => {
    expect((await stack.get('/api/admin/wiki/images')).status).toBe(404);
  });
});
