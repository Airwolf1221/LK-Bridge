/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * W5a.3 (ADR 0139): agents import art. `wiki_image`'s `import` on the imported fixture world (test/wiki/w5a-world.ts),
 * with outbound fetching mocked by loopback https servers and a scripted DNS, as the upload guard's own tests do
 * (test/review/r2-images/ssrf-guard.test.ts): 127.0.0.2 plays a public host, 127.0.0.1 an internal one. Nothing here
 * leaves the machine; nothing live is touched.
 *
 * - Base64, a data: URI and an https address, one or several in a call: one batch and one revision by the agent,
 *   recording the agent and each image's host (never its address) and credit; each image's uid and thumbnail answered.
 * - An image already held makes no new image; the call's choices apply to it only with alsoHeld.
 * - Refusals: a private address (literal, resolved, or a redirect to one), a port not allowlisted, past the count and
 *   size caps, a non-image, URLs switched off; and nothing is stored.
 * - Authority stays unreviewed without a ruling, is refused without one, and is set with one about what it depicts.
 * - The revision reverts; a removed image is not made again.
 * - Large or slow work is a batch followed with bridge_job_status; only by the agent who started it.
 * - An image is placed in a document with ![words](its uid) through wiki_edit.
 */
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseOutboundPortAllowlist } from '../../src/auth/ports.js';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { GuardOptions } from '../../src/mcp/tools/upload-http.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { followBatch } from '../../src/mcp/tools/wiki-art.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { imagePage } from '../../src/wiki/gallery-page.js';
import { ArtImports, DEFAULT_ART_LIMITS } from '../../src/wiki/images/art-import.js';
import { Thumbnails } from '../../src/wiki/images/thumbs.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { certificate } from '../images/world.js';
import { OWNER } from './w5a-tools.js';
import { imageWorld, png, WIKI, type ImageWorld } from './w5a-world.js';

let PNG: Buffer;
let port = 0;
const internalHits: string[] = [];
const publicHits: string[] = [];
let internal: Server;
let publicHost: Server;

beforeAll(async () => {
  PNG = await png(10, 220, 140, 40, 30);
  const { key, cert } = certificate();
  internal = createServer({ key, cert }, (req, res) => {
    internalHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
  });
  await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
  port = (internal.address() as AddressInfo).port;
  publicHost = createServer({ key, cert }, (req, res) => {
    publicHits.push(`${req.method} ${req.url}`);
    const u = req.url ?? '';
    if (u.startsWith('/go?to=')) {
      res.writeHead(302, { location: decodeURIComponent(u.slice(7)) }).end();
      return;
    }
    if (u.startsWith('/text')) {
      res.writeHead(200, { 'content-type': 'image/png' }).end('not an image at all');
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
  });
  await new Promise<void>((r) => publicHost.listen(port, '127.0.0.2', r));
});
afterAll(async () => {
  for (const s of [internal, publicHost]) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/**
 * The guard as the bridge builds it, with a scripted DNS: assets.test is public, storage.test is not (the names the
 * shared test certificate covers).
 */
const guard = (): GuardOptions => ({
  resolve: (host) =>
    Promise.resolve(
      (host === 'assets.test' ? ['127.0.0.2'] : host === 'storage.test' ? ['127.0.0.1'] : []).map(
        (address) => ({
          address,
          family: 4,
        }),
      ),
    ),
  ca: certificate().cert,
  allowAddress: (a) => a === '127.0.0.2',
  allowedPorts: parseOutboundPortAllowlist(`assets.test:${port},storage.test:${port}`),
});

const settings = () => ({
  upload: { maxBytes: 10 * 1024 * 1024, allowUrlSource: true, fetchTimeoutMs: 5000 },
  images: { maxPixels: 100_000_000, convertTimeoutMs: 60_000 },
  wikiArtImportMaxImages: 20,
  wikiArtImportMaxBytes: 64 * 1024 * 1024,
});

const AGENT_CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  tool: 'wiki_image',
} as never;
const OTHER_CTX = { principal: { principalId: 'grant_2', profile: 'writer', label: 'ChatGPT' } } as never;
const AUTHOR = 'mcp:Claude desktop/writer';

let x: ImageWorld;
let art: ArtImports;
let thumbs: Thumbnails;
let up: string;
let deps: ToolDeps & { settings: ReturnType<typeof settings> };
let tools: Map<string, McpToolProvider>;
let mehrana: string;
let tarek: string;

function build(mode: 'primary' | 'shadow' = 'primary') {
  tools = new Map(
    [
      ...wikiTools(deps, () => x.svc, { mode, imageDir: () => x.dir, art: () => art, thumbs: () => thumbs }),
      ...wikiWriteTools(deps, () => x.svc, { mode, sweepCap: () => 50 }),
    ].map((t) => [t.name, t]),
  );
}

beforeEach(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
  mehrana = x.uidOf('Mehrana al-Khalid');
  tarek = x.uidOf('Tarek Voss');
  up = mkdtempSync(join(tmpdir(), 'lkb-w5a3-up-'));
  thumbs = new Thumbnails({ dir: x.dir, concurrency: () => 2 });
  art = new ArtImports({
    uploadDir: up,
    imageDir: x.dir,
    concurrency: () => 2,
    limits: () => DEFAULT_ART_LIMITS,
    thumbs,
  });
  deps = {
    selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
    projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
    settings: settings(),
    uploadGuard: guard(),
  } as unknown as ToolDeps & { settings: ReturnType<typeof settings> };
  build();
  internalHits.length = 0;
  publicHits.length = 0;
});
afterEach(() => {
  x.close();
  rmSync(up, { recursive: true, force: true });
});

interface Called {
  body: any;
  isError: boolean;
  content: readonly { type: string; text?: string; data?: string; mimeType?: string }[];
}

async function call(name: string, args: Record<string, unknown>, ctx: unknown = AGENT_CTX): Promise<Called> {
  const tool = tools.get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), ctx as never);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true, content: r.content };
}

const importing = (imp: Record<string, unknown>, ctx?: unknown) => call('wiki_image', { import: imp }, ctx);
const b64 = (b: Buffer) => b.toString('base64');
const url = (path: string, host = 'assets.test') => `https://${host}:${port}${path}`;
const count = (sql: string, ...p: unknown[]) => x.svc.db.prepare<unknown[], { n: number }>(sql).get(...p)!.n;
const images = () => count("SELECT COUNT(*) AS n FROM entities WHERE type_key = 'image' AND deleted = 0");
const revisions = () => count('SELECT COUNT(*) AS n FROM revisions');
const factOf = (image: string, property: string) =>
  x.svc.db
    .prepare<[string, string], { value_text: string | null; value_entity: number | null }>(
      `SELECT f.value_text, f.value_entity FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(image, property);

describe('wiki_image import', () => {
  it('imports base64 as one revision by the agent, unreviewed, recording the agent and the credit, with its thumbnail', async () => {
    const before = images();
    const r = await importing({
      images: [
        {
          base64: b64(await png(250, 10, 10, 30, 20)),
          name: 'Mehrana—at court',
          credit: 'Sketch by Ilse, given by the owner',
        },
      ],
      depicts: ['Mehrana al-Khalid'],
      period: '4A 300',
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body).toMatchObject({ status: 'done', done: true, batch: expect.stringMatching(/^ib_/) });
    expect(r.body.images).toEqual([
      expect.objectContaining({
        n: 1,
        name: 'Mehrana - at court',
        new: true,
        credit: 'Sketch by Ilse, given by the owner',
      }),
    ]);
    expect(images()).toBe(before + 1);
    const image = r.body.images[0].image as string;
    // The revision is the agent's, from wiki_image, on Review and revertible.
    const rev = x.svc.db
      .prepare<[string], { author: string; tool: string | null; state: string }>(
        'SELECT author, tool, state FROM revisions WHERE uid = ?',
      )
      .get(r.body.revision as string)!;
    expect(rev).toMatchObject({ author: AUTHOR, tool: 'wiki_image', state: 'verified' });
    expect(factOf(image, 'authority')).toEqual([expect.objectContaining({ value_text: 'unreviewed' })]);
    expect(factOf(image, 'depicts')).toHaveLength(1);
    expect(factOf(image, 'period')).toHaveLength(1);
    // The batch records the agent; its item the credit, and no host for data given in the conversation.
    const b = x.svc.db
      .prepare<[string], { author: string; source: string }>(
        'SELECT author, source FROM image_batches WHERE uid = ?',
      )
      .get(r.body.batch as string)!;
    expect(b).toEqual({ author: AUTHOR, source: 'upload' });
    const item = x.svc.db
      .prepare<[string], { credit: string | null; source_host: string | null; held: number }>(
        `SELECT i.credit, i.source_host, i.held FROM image_batch_items i JOIN image_batches b ON b.id = i.batch_id
          WHERE b.uid = ?`,
      )
      .get(r.body.batch as string)!;
    expect(item).toEqual({ credit: 'Sketch by Ilse, given by the owner', source_host: null, held: 0 });
    // Its thumbnail follows the JSON as image content (WebP, 320 px at most).
    const shown = r.content.filter((c) => c.type === 'image');
    expect(shown).toHaveLength(1);
    expect(shown[0]!.mimeType).toBe('image/webp');
    expect(Buffer.from(shown[0]!.data!, 'base64').subarray(8, 12).toString()).toBe('WEBP');
  });

  it('takes a data: URI, an https address and several images in one call: one batch, one revision, hosts only', async () => {
    const revs = revisions();
    const r = await importing({
      images: [
        { base64: `data:image/png;base64,${b64(await png(1, 100, 200, 12, 9))}`, name: 'From a data URI' },
        { url: url('/gallery/private-path/tarek.png?token=secret'), credit: 'Commission, artist unknown' },
        { base64: b64(await png(200, 200, 1, 9, 12)) },
      ],
      depicts: ['Tarek Voss'],
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.images).toHaveLength(3);
    expect(revisions()).toBe(revs + 1);
    expect(publicHits).toEqual(['GET /gallery/private-path/tarek.png?token=secret']);
    const fetched = r.body.images.find((i: any) => i.from === 'assets.test');
    expect(fetched).toMatchObject({ new: true, credit: 'Commission, artist unknown' });
    expect(r.content.filter((c) => c.type === 'image')).toHaveLength(3);
    // Of the address only the host is kept: never its path or query, in the batch, its items or the answer.
    const stored = JSON.stringify(
      x.svc.db
        .prepare(
          'SELECT b.*, i.* FROM image_batches b JOIN image_batch_items i ON i.batch_id = b.id WHERE b.uid = ?',
        )
        .all(r.body.batch as string),
    );
    expect(stored).toContain('assets.test');
    for (const leak of ['private-path', 'token', 'secret']) {
      expect(stored).not.toContain(leak);
      expect(JSON.stringify(r.body)).not.toContain(leak);
    }
  });

  it('makes no new image of one already held: names it, and applies the call’s choices only with alsoHeld', async () => {
    const held = x.imageOf('as_art1');
    const bytes = await png(30, 200, 30); // the fixture's art1
    const before = images();
    const r = await importing({ images: [{ base64: b64(bytes) }], depicts: ['Tarek Voss'] });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.images).toEqual([
      expect.objectContaining({ image: held, new: false, alreadyHeld: true, choicesApplied: false }),
    ]);
    expect(images()).toBe(before);
    const tarekId = x.svc.store.entity(tarek).id;
    expect(factOf(held, 'depicts').some((f) => f.value_entity === tarekId)).toBe(false);
    // Its thumbnail is answered too, so the agent sees which image it already is.
    expect(r.content.filter((c) => c.type === 'image')).toHaveLength(1);
    const again = await importing({
      images: [{ base64: b64(bytes) }],
      depicts: ['Tarek Voss'],
      alsoHeld: true,
    });
    expect(again.body.images[0]).toMatchObject({ image: held, alreadyHeld: true, choicesApplied: true });
    expect(factOf(held, 'depicts').some((f) => f.value_entity === tarekId)).toBe(true);
    expect(images()).toBe(before);
  });

  describe('refuses, storing nothing', () => {
    const nothingStored = (before: { images: number; revisions: number }) => {
      expect(images()).toBe(before.images);
      expect(revisions()).toBe(before.revisions);
    };
    const state = () => ({ images: images(), revisions: revisions() });

    it('a private address, written as one or resolved to one, and a redirect to one; the internal host never asked', async () => {
      const s = state();
      const literal = await importing({ images: [{ url: 'https://10.0.0.7/x.png' }] });
      expect(literal).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_URL_REFUSED' } } });
      const resolved = await importing({ images: [{ url: url('/x.png', 'storage.test') }] });
      expect(resolved).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_URL_REFUSED' } } });
      const redirected = await importing({
        images: [{ url: url(`/go?to=${encodeURIComponent(url('/x.png', 'storage.test'))}`) }],
      });
      expect(redirected).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_URL_REFUSED' } } });
      expect(internalHits).toEqual([]);
      nothingStored(s);
      // Words, never the address.
      expect(JSON.stringify(redirected.body)).not.toContain('/go?to=');
    });

    it('a port not allowlisted, and addresses when they are switched off', async () => {
      const s = state();
      const r = await importing({ images: [{ url: 'https://assets.test:8443/x.png' }] });
      expect(r).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_URL_REFUSED' } } });
      deps.settings.upload.allowUrlSource = false;
      const off = await importing({ images: [{ url: url('/x.png') }] });
      expect(off).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_URL_SOURCE_DISABLED' } } });
      expect(publicHits).toEqual([]);
      nothingStored(s);
    });

    it('past the count cap and the size caps: an image’s bytes, and all of a call’s', async () => {
      const s = state();
      const one = b64(await png(9, 9, 9));
      deps.settings.wikiArtImportMaxImages = 2;
      const many = await importing({ images: [{ base64: one }, { base64: one }, { base64: one }] });
      expect(many).toMatchObject({ isError: true, body: { error: { code: 'TOO_MANY_IMAGES' } } });
      deps.settings.wikiArtImportMaxImages = 20;
      deps.settings.upload.maxBytes = 50;
      const big = await importing({ images: [{ base64: b64(await png(5, 6, 7, 200, 200)) }] });
      expect(big).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_TOO_LARGE' } } });
      deps.settings.upload.maxBytes = 10 * 1024 * 1024;
      // All of a call's bytes: data is sized before it is decoded; fetched images as they arrive.
      deps.settings.wikiArtImportMaxBytes = PNG.length + 10;
      const given = await importing({ images: [{ base64: b64(PNG) }, { base64: b64(PNG) }] });
      expect(given).toMatchObject({ isError: true, body: { error: { code: 'TOO_LARGE' } } });
      const fetched = await importing({ images: [{ url: url('/a.png') }, { url: url('/b.png') }] });
      expect(fetched).toMatchObject({ isError: true, body: { error: { code: 'TOO_LARGE' } } });
      nothingStored(s);
    });

    it('what is not an image, given or fetched', async () => {
      const s = state();
      const given = await importing({ images: [{ base64: b64(Buffer.from('plain words, not a picture')) }] });
      expect(given).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_NOT_AN_IMAGE' } } });
      const fetched = await importing({ images: [{ url: url('/text') }] });
      expect(fetched).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_NOT_AN_IMAGE' } } });
      nothingStored(s);
    });

    it('in shadow, and for an import given beside an entity', async () => {
      const one = b64(await png(9, 9, 9));
      const both = await call('wiki_image', { entity: mehrana, import: { images: [{ base64: one }] } });
      expect(both).toMatchObject({ isError: true, body: { error: { code: 'INVALID' } } });
      build('shadow');
      const s = state();
      const r = await importing({ images: [{ base64: one }] });
      expect(r).toMatchObject({ isError: true, body: { error: { code: 'WIKI_SHADOW' } } });
      nothingStored(s);
    });
  });

  describe('authority', () => {
    const ruling = (scope: string[]) =>
      x.svc.edit(WIKI, OWNER, [
        {
          op: 'create_ruling',
          ref: '$r',
          summary: 'This sketch is the reference for her face',
          words: 'Use it as her reference.',
          decidedOn: '2026-12-16',
          scope,
        },
      ]).refs.$r!;

    it('stays unreviewed without a ruling, and is refused when asked for without one', async () => {
      const s = { images: images(), revisions: revisions() };
      const r = await importing({
        images: [{ base64: b64(await png(1, 1, 250)) }],
        depicts: [mehrana],
        authority: 'approved_reference',
      });
      expect(r).toMatchObject({ isError: true, body: { error: { code: 'RULING_REQUIRED' } } });
      expect({ images: images(), revisions: revisions() }).toEqual(s);
    });

    it('is refused with a ruling about something else, and set with one whose scope names what it depicts', async () => {
      const other = ruling([tarek]);
      const off = await importing({
        images: [{ base64: b64(await png(1, 1, 250)) }],
        depicts: [mehrana],
        authority: 'approved_reference',
        rulings: [other],
      });
      expect(off).toMatchObject({ isError: true, body: { error: { code: 'RULING_REQUIRED' } } });
      const about = ruling([mehrana]);
      const r = await importing({
        images: [{ base64: b64(await png(1, 1, 250)) }],
        depicts: [mehrana],
        authority: 'approved_reference',
        rulings: [about],
      });
      expect(r.isError, JSON.stringify(r.body)).toBe(false);
      expect(factOf(r.body.images[0].image as string, 'authority')).toEqual([
        expect.objectContaining({ value_text: 'approved_reference' }),
      ]);
    });
  });

  it('reverts as one revision; an image removed by the revert is not made again', async () => {
    const before = images();
    const r = await importing({
      images: [{ base64: b64(await png(77, 7, 177)) }, { base64: b64(await png(7, 177, 77)) }],
    });
    expect(images()).toBe(before + 2);
    const back = await call('wiki_revert', { revision: r.body.revision });
    expect(back.isError, JSON.stringify(back.body)).toBe(false);
    expect(images()).toBe(before);
    const again = await importing({ images: [{ base64: b64(await png(77, 7, 177)) }] });
    expect(again).toMatchObject({ isError: true, body: { error: { code: 'IMAGE_REMOVED' } } });
    expect(images()).toBe(before);
  });

  it('runs as a job the agent follows with bridge_job_status, its own only', async () => {
    const r = await importing({ images: [{ url: url('/slow.png') }], waitSeconds: 0 });
    expect(r.isError).toBe(false);
    expect(r.body).toMatchObject({ status: 'running', done: false, jobId: expect.stringMatching(/^ib_/) });
    const rt = { wiki: () => x.svc, art: () => art, thumbs: () => thumbs };
    const pd = { ...deps, project: { id: 'p1', name: WIKI, isDefault: true } } as never;
    expect(await followBatch(rt, pd, r.body.jobId as string, 1, OTHER_CTX)).toBeNull();
    const followed = await followBatch(rt, pd, r.body.jobId as string, 25, AGENT_CTX);
    const body = JSON.parse((followed!.content[0] as { text: string }).text.split('\n')[0]!);
    expect(body).toMatchObject({
      status: 'done',
      done: true,
      images: [expect.objectContaining({ from: 'assets.test' })],
    });
    expect(followed!.content.filter((c) => c.type === 'image')).toHaveLength(1);
  });

  it('places an imported image in a document with ![words](its uid), as the reader embeds one', async () => {
    const r = await importing({
      images: [{ base64: b64(await png(140, 40, 220, 20, 20)) }],
      depicts: [mehrana],
    });
    const image = r.body.images[0].image as string;
    const doc = x.svc.db
      .prepare<[string], { uid: string }>(
        `SELECT d.uid FROM documents d JOIN entities e ON e.id = d.entity_id WHERE e.uid = ? AND d.deleted = 0
          ORDER BY d.id LIMIT 1`,
      )
      .get(mehrana)!.uid;
    const read = await call('wiki_read', { document: doc });
    const last = [...(read.body.markdown as string).matchAll(/<!-- (b_[0-9a-z]{16})/g)].pop()![1]!;
    const placed = await call('wiki_edit', {
      document: doc,
      after: last,
      markdown: `![Mehrana – at court](${image})`,
    });
    expect(placed.isError, JSON.stringify(placed.body)).toBe(false);
    const block = x.svc.db
      .prepare<[string], { content: string }>(
        `SELECT b.content FROM blocks b JOIN documents d ON d.id = b.document_id
          WHERE d.uid = ? AND b.deleted = 0 AND b.content LIKE '%"image":%' ORDER BY b.id DESC LIMIT 1`,
      )
      .get(doc)!;
    const sha = x.svc.db
      .prepare<[string], { sha: string }>(
        'SELECT i.file_sha256 AS sha FROM images i JOIN entities e ON e.id = i.entity_id WHERE e.uid = ?',
      )
      .get(image)!.sha;
    expect(JSON.parse(block.content)).toMatchObject({
      type: 'image',
      state: 'local',
      image,
      file: sha,
      alt: 'Mehrana - at court',
    });
    // The image's page lists the document it is embedded in, and wiki_read shows the image's address.
    expect(JSON.stringify(imagePage(x.svc, WIKI, image, null))).toContain(doc);
    expect((await call('wiki_read', { document: doc })).body.markdown).toContain(`${sha}.webp`);
    // Not an image: refused in words.
    const wrong = await call('wiki_edit', { document: doc, after: last, markdown: `![Tarek](${tarek})` });
    expect(wrong).toMatchObject({ isError: true, body: { error: { code: 'INVALID' } } });
  });

  it('the guide covers importing, credit, rulings, identifying and placing, each topic short', async () => {
    const art = (await call('wiki_guide', { topic: 'art' })).body.guide as string;
    expect(art).toMatch(/wiki_image import/);
    expect(art).toMatch(/credit/);
    expect(art).toMatch(/never set it unless the owner ruled/);
    expect(art).toMatch(/topic gallery/);
    expect(art).toMatch(/!\[caption words\]/);
    expect(art).toMatch(/bridge_job_status/);
    const gallery = (await call('wiki_guide', { topic: 'gallery' })).body.guide as string;
    expect(gallery).toMatch(/topic art/);
    const markdown = (await call('wiki_guide', { topic: 'markdown' })).body.guide as string;
    expect(markdown).toMatch(/!\[caption\]\(e_/);
    const overview = (await call('wiki_guide', {})).body.guide as string;
    expect(overview).toMatch(/gallery, art[,.]/);
    for (const g of [art, gallery, markdown, overview]) expect(g.length).toBeLessThan(1600);
  });
});
