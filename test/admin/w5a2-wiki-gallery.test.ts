/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- route JSON */
/**
 * W5a.2 (ADR 0134): the gallery's endpoints, `…/api/admin/wiki/gallery/…`, and its thumbnails, through the real admin
 * stack on the imported fixture world: owner session only; every change refused in words while the live wiki is a
 * shadow; a change is one owner revision and announced on the wiki event; the art import streams its files and runs in
 * the background. Thumbnails are served to the owner only, in both WIKI_IMAGE_SERVING modes, with the images' cache
 * header; in `caddy` mode the bridge makes the thumbnail before granting it. No route makes a LegendKeeper request.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WIKI_IMAGE_CACHE, WIKI_IMAGE_GRANT_HEADER } from '../../src/wiki/images/serve.js';
import { thumbPathOf } from '../../src/wiki/images/thumbs.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { onWikiChange } from '../../src/wiki/events.js';
import { imageWorld, png, type ImageWorld } from '../wiki/w5a-world.js';
import { PUBLIC_URL, startAdminStack, type AdminStack } from './helpers.js';

const G = '/api/admin/wiki/gallery';

async function stackIn(mode: 'shadow' | 'primary', serving: 'bridge' | 'caddy' = 'bridge') {
  const x: ImageWorld = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
  const dir = mkdtempSync(join(tmpdir(), `w5a2-gallery-${mode}-`));
  const stack = await startAdminStack({
    env: {
      WIKI_ENABLED: 'true',
      WIKI_MODE: mode,
      WIKI_IMAGE_DIR: x.dir,
      WIKI_IMAGE_SERVING: serving,
      WIKI_TRIAL_DB_PATH: join(dir, 'trial', 'wiki-trial.db'),
    },
  });
  // The fixture world's wiki is named for the stack's project.
  const name = stack.runtime.projects.agentDefault().name;
  x.svc.db.prepare('UPDATE wikis SET slug = ?').run(name);
  stack.runtime.wiki.attach(x.svc);
  return {
    stack,
    x,
    name,
    close: async () => {
      stack.runtime.wiki.attach(null);
      x.close();
      await stack.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** An entity's uid by its name (the wiki is renamed for the stack's project, so not by the fixture's slug). */
const uidOf = (x: ImageWorld, name: string) =>
  x.svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
    .get(name)!.uid;

const shaOf = (x: ImageWorld, uid: string) =>
  x.svc.db
    .prepare<[string], { s: string }>(
      'SELECT i.file_sha256 AS s FROM images i JOIN entities e ON e.id = i.entity_id WHERE e.uid = ?',
    )
    .get(uid)!.s;

describe('the gallery’s endpoints, the live wiki a shadow', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('shadow');
  });
  afterAll(async () => s.close());

  it('are for the owner’s session only', async () => {
    const m = uidOf(s.x, 'Mehrana al-Khalid');
    for (const [method, path] of [
      ['get', `/entity?ref=${m}`],
      ['get', '/list'],
      ['post', '/bulk'],
      ['post', '/import/start'],
    ] as const) {
      const r =
        method === 'get'
          ? await s.stack.get(G + path, { cookie: null })
          : await s.stack.post(G + path, {}, { cookie: null });
      expect(r.status, path).toBe(401);
    }
  });

  it('read an entity’s gallery and an image’s page (not writable), and refuse every change in words', async () => {
    const lk = s.stack.mock.calls.length;
    const m = uidOf(s.x, 'Mehrana al-Khalid');
    const art1 = s.x.imageOf('as_art1');
    const g = await s.stack.get(`${G}/entity?ref=${m}&asOf=${encodeURIComponent('4A 300')}`);
    expect(g.status, g.text).toBe(200);
    expect(g.json).toMatchObject({ writable: false, unreviewed: { count: 3 } });
    const p = await s.stack.get(`${G}/image?ref=${art1}&asOf=${encodeURIComponent('4A 300')}`);
    expect(p.status, p.text).toBe(200);
    expect(p.json).toMatchObject({ uid: art1, documents: [{ name: 'Character Art' }] });
    for (const [path, body] of [
      ['/bulk', { images: [art1], authority: 'mood' }],
      ['/note', { image: art1, region: { kind: 'rect', x: 0, y: 0, w: 0.5, h: 0.5 }, text: 'x' }],
      ['/main-portrait', { image: art1, entity: m }],
      ['/link', { from: art1, rel: 'variant', to: s.x.imageOf('as_art2') }],
      ['/import/start', { upload: 'au_00000000000000000000', choices: {} }],
    ] as const) {
      const r = await s.stack.post(G + path, body);
      expect(r.status, path).toBe(409);
      expect(r.json.error).toMatchObject({ code: 'WIKI_SHADOW', message: expect.stringMatching(/trial/) });
    }
    expect(s.stack.mock.calls.length).toBe(lk);
  });
});

describe('the gallery’s endpoints, the live wiki primary', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('primary');
  });
  afterAll(async () => s.close());

  it('list the Unreviewed queue by default, filtered, and refuse a bad filter in words', async () => {
    const r = await s.stack.get(`${G}/list`);
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ writable: true, unreviewed: 5, total: 5 });
    const tarek = uidOf(s.x, 'Tarek Voss');
    const d = await s.stack.get(`${G}/list?depicts=${tarek}`);
    expect(d.json.images.map((i: any) => i.uid)).toEqual([s.x.imageOf('as_couple')]);
    const bad = await s.stack.get(`${G}/list?batch=nope`);
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe('INVALID');
  });

  it('a bulk change is one owner revision, announced on the wiki event', async () => {
    const seen: string[] = [];
    const off = onWikiChange((c) => seen.push(c.change));
    const before = s.x.svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n;
    const images = [s.x.imageOf('as_art1'), s.x.imageOf('as_art2')];
    const r = await s.stack.post(`${G}/bulk`, { images, authority: 'approved_reference' });
    off();
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ revision: expect.stringMatching(/^r_/), images: 2 });
    expect(s.x.svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM revisions').get()!.n).toBe(
      before + 1,
    );
    expect(seen).toContain('applied');
    const g = await s.stack.get(
      `${G}/entity?ref=${uidOf(s.x, 'Mehrana al-Khalid')}&asOf=${encodeURIComponent('4A 300')}`,
    );
    expect(g.json.sections[0]).toMatchObject({ authority: 'approved_reference', count: 2 });
  });

  it('a note added in place, then a ruling-less change by the owner to its canon', async () => {
    const art2 = s.x.imageOf('as_art2');
    const r = await s.stack.post(`${G}/note`, {
      image: art2,
      region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      text: 'A travelling cloak',
      canon: true,
    });
    expect(r.status, r.text).toBe(200);
    const p = await s.stack.get(`${G}/image?ref=${art2}`);
    expect(p.json.notes).toEqual([expect.objectContaining({ text: 'A travelling cloak', canon: true })]);
    const bad = await s.stack.post(`${G}/note`, { image: art2, text: 'no region' });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toMatch(/region/);
  });

  it('imports files streamed one by one, in the background, and reports the batch', async () => {
    const send = async (name: string, bytes: Buffer, upload?: string) =>
      fetch(
        `${s.stack.base}${G}/import/file?${new URLSearchParams({ name, ...(upload ? { upload } : {}) }).toString()}`,
        {
          method: 'POST',
          headers: {
            cookie: s.stack.cookie,
            'x-csrf-token': s.stack.csrf,
            'content-type': 'application/x-wiki-art',
            origin: PUBLIC_URL,
          },
          body: new Uint8Array(bytes),
        },
      ).then(async (r) => ({
        status: r.status,
        json: (await r.json()) as { upload: string; files: number },
      }));
    const a = await send('new_art.png', await png(250, 250, 10, 10, 10));
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    expect(a.json.upload).toMatch(/^au_/);
    const b = await send('readme.txt', Buffer.from('words'), a.json.upload);
    expect(b.json.files).toBe(2);
    const start = await s.stack.post(`${G}/import/start`, {
      upload: a.json.upload,
      choices: { authority: 'mood' },
      name: 'Test batch',
    });
    expect(start.status, start.text).toBe(200);
    const uid = start.json.batch as string;
    let st: any;
    for (let i = 0; i < 100; i++) {
      st = (await s.stack.get(`${G}/import/batch?uid=${uid}`)).json;
      if (st.state !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(st).toMatchObject({ name: 'Test batch', state: 'done' });
    expect(st.report.created).toEqual([expect.objectContaining({ name: 'New art' })]);
    expect(st.report.skipped).toEqual([expect.objectContaining({ file: 'readme.txt' })]);
    const list = await s.stack.get(`${G}/list?batch=${uid}`);
    expect(list.json.images).toEqual([expect.objectContaining({ authority: 'mood' })]);
    // A wrong content type is refused before anything is read.
    const wrong = await s.stack.post(`${G}/import/file?name=x.png`, {});
    expect(wrong.status).toBe(400);
  });
});

for (const serving of ['bridge', 'caddy'] as const)
  describe(`thumbnails, WIKI_IMAGE_SERVING=${serving}`, () => {
    let s: Awaited<ReturnType<typeof stackIn>>;
    let stack: AdminStack;
    beforeAll(async () => {
      s = await stackIn('primary', serving);
      stack = s.stack;
    });
    afterAll(async () => s.close());

    it('are made on first request and served to the owner only, with the images’ cache header', async () => {
      const sha = shaOf(s.x, s.x.imageOf('as_art1'));
      const url = `/wiki-images/${thumbPathOf(sha, 320)}`;
      expect(existsSync(join(s.x.dir, thumbPathOf(sha, 320)))).toBe(false);
      const anon = await fetch(stack.base + url);
      expect(anon.status).toBe(401);
      expect(anon.headers.get('cache-control')).toBe('no-store');
      expect(existsSync(join(s.x.dir, thumbPathOf(sha, 320)))).toBe(false);
      const cross = await fetch(stack.base + url, {
        headers: { cookie: stack.cookie, 'sec-fetch-site': 'cross-site' },
      });
      expect(cross.status).toBe(403);
      const r = await fetch(stack.base + url, { headers: { cookie: stack.cookie } });
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe(WIKI_IMAGE_CACHE);
      expect(existsSync(join(s.x.dir, thumbPathOf(sha, 320)))).toBe(true);
      if (serving === 'caddy') {
        expect(r.headers.get(WIKI_IMAGE_GRANT_HEADER)).toBe('granted');
      } else {
        expect(r.headers.get('content-type')).toBe('image/webp');
        expect(r.headers.get('etag')).toBe(`"${sha}-320"`);
        expect((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).format).toBe('webp');
        const again = await fetch(stack.base + url, {
          headers: { cookie: stack.cookie, 'if-none-match': `"${sha}-320"` },
        });
        expect(again.status).toBe(304);
      }
    });

    it('answers only the two sizes and an exact fingerprint', async () => {
      const sha = shaOf(s.x, s.x.imageOf('as_art2'));
      const get = (p: string) => fetch(stack.base + p, { headers: { cookie: stack.cookie } });
      expect(
        (await get(`/wiki-images/thumbs/640/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}.webp`)).status,
      ).toBe(404);
      expect((await get(`/wiki-images/thumbs/320/00/00/${sha}.webp`)).status).toBe(404);
      expect((await get(`/wiki-images/thumbs/320/ff/ff/${'f'.repeat(64)}.webp`)).status).toBe(404);
    });
  });
