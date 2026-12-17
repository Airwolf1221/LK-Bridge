/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * FB-072 (ADR 0149): an agent (ChatGPT) could not import eight attached ZIPs of art: `wiki_image import` took only base64
 * or a public https url. Two more ways in, each one image or a ZIP of images, through the same pipeline:
 *
 * - `file`, ChatGPT's conversation file: its download mocked by a loopback https server with a scripted DNS, as the
 *   upload guard's own tests do (127.0.0.2 plays a public host). Single and ZIP; an expired link refused.
 * - a prepared upload: `prepare` answers the link and script, the file is sent to the real single-use endpoint
 *   (`POST /uploads/<id>`, src/images/http.ts, served here in process), and `import` takes its id. Single and ZIP; a
 *   wrong hash and an expired link refused.
 * - A url that is a local path is refused, naming the two ways in, and nothing is stored.
 * - A ZIP folder whose name matches an outfit of what the images depict is suggested, never applied.
 *
 * The imported fixture world (test/wiki/w5a-world.ts); nothing leaves the machine; nothing live is touched.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseOutboundPortAllowlist } from '../../src/auth/ports.js';
import { SlidingWindowLimiter } from '../../src/auth/rate-limit.js';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { uploadsPlugin } from '../../src/images/http.js';
import { UploadSlots } from '../../src/images/slots.js';
import { ImageStore } from '../../src/images/store.js';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { GuardOptions } from '../../src/mcp/tools/upload-http.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { followBatch } from '../../src/mcp/tools/wiki-art.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { ArtImports, DEFAULT_ART_LIMITS } from '../../src/wiki/images/art-import.js';
import { Thumbnails } from '../../src/wiki/images/thumbs.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { zip } from '../f7c/zip.js';
import { certificate } from '../images/world.js';
import { imageWorld, png, WIKI, type ImageWorld } from './w5a-world.js';

let PNG: Buffer;
let ZIP: Buffer;
let port = 0;
let files: Server;
const served: string[] = [];

/** The ZIP every test imports: two outfit folders, a top-level image, a duplicate and a file that is not an image. */
async function artZip(): Promise<Buffer> {
  return zip([
    { name: 'Court Qipao/' },
    { name: 'Court Qipao/front_view.png', data: await png(200, 30, 30, 20, 16) },
    { name: 'Court Qipao/back-view.png', data: await png(30, 200, 30, 20, 16), method: 'deflate' },
    { name: 'Wardrobe/Riding_Leathers/side.png', data: await png(30, 30, 200, 20, 16) },
    { name: 'portrait.png', data: await png(90, 90, 20, 20, 16) },
    { name: 'copy/portrait again.png', data: await png(90, 90, 20, 20, 16) },
    { name: 'notes.txt', data: Buffer.from('not an image') },
  ]);
}

beforeAll(async () => {
  PNG = await png(10, 220, 140, 40, 30);
  ZIP = await artZip();
  const { key, cert } = certificate();
  // ChatGPT's file store, as the bridge sees it: an octet-stream download, or a link that has expired.
  files = createServer({ key, cert }, (req, res) => {
    served.push(req.url ?? '');
    const u = req.url ?? '';
    if (u.startsWith('/files/gone')) return void res.writeHead(403).end('expired');
    if (u.startsWith('/files/art.zip'))
      return void res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(ZIP);
    if (u.startsWith('/files/notes')) return void res.writeHead(200).end('plain words');
    res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(PNG);
  });
  await new Promise<void>((r) => files.listen(0, '127.0.0.2', r));
  port = (files.address() as AddressInfo).port;
});
afterAll(async () => {
  files.closeAllConnections();
  await new Promise((r) => files.close(r));
});

const guard = (): GuardOptions => ({
  resolve: (host) =>
    Promise.resolve((host === 'assets.test' ? ['127.0.0.2'] : []).map((address) => ({ address, family: 4 }))),
  ca: certificate().cert,
  allowAddress: (a) => a === '127.0.0.2',
  allowedPorts: parseOutboundPortAllowlist(`assets.test:${port}`),
});
const fileUrl = (path: string) => `https://assets.test:${port}${path}`;
const chatgptFile = (path: string, name: string) => ({
  download_url: fileUrl(path),
  file_id: `file_${name.replace(/\W/g, '')}`,
  file_name: name,
});

const settings = () => ({
  upload: { maxBytes: 10 * 1024 * 1024, allowUrlSource: true, fetchTimeoutMs: 5000, putTimeoutMs: 5000 },
  images: {
    maxPixels: 100_000_000,
    convertTimeoutMs: 60_000,
    archiveMaxUncompressedBytes: 64 * 1024 * 1024,
  },
  wikiArtImportMaxImages: 20,
  wikiArtImportMaxBytes: 64 * 1024 * 1024,
});

const AGENT_CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'ChatGPT' },
  scope: 'write',
  tool: 'wiki_image',
} as never;
const OTHER_CTX = {
  principal: { principalId: 'grant_2', profile: 'writer', label: 'Claude' },
  scope: 'write',
} as never;

let x: ImageWorld;
let art: ArtImports;
let up: string;
let slotDir: string;
let bridgeDb: Db;
let clock: number;
let slots: UploadSlots;
let fileSourceOn: boolean;
let endpoint: FastifyInstance;
let publicUrl: string;
let tools: Map<string, McpToolProvider>;
let deps: ToolDeps;
let mehrana: string;

beforeEach(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
  mehrana = x.uidOf('Mehrana al-Khalid');
  up = mkdtempSync(join(tmpdir(), 'lkb-fb072-up-'));
  slotDir = mkdtempSync(join(tmpdir(), 'lkb-fb072-slots-'));
  const thumbs = new Thumbnails({ dir: x.dir, concurrency: () => 2 });
  art = new ArtImports({
    uploadDir: up,
    imageDir: x.dir,
    concurrency: () => 2,
    limits: () => DEFAULT_ART_LIMITS,
    thumbs,
  });
  // The bridge's side of the binary endpoint: its slots and limits, unchanged (src/images/slots.ts, http.ts).
  bridgeDb = openDatabase(':memory:');
  runMigrations(bridgeDb);
  bridgeDb
    .prepare("INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', ?, 0, 0)")
    .run(WIKI);
  clock = Date.now();
  const now = () => clock;
  const store = new ImageStore(bridgeDb, now);
  slots = new UploadSlots(store, slotDir);
  fileSourceOn = true;
  const images = {
    slots,
    store,
    settings: { images: { bodyTimeoutMs: 5000, idleTimeoutMs: 5000 } },
    rate: {
      prepare: new SlidingWindowLimiter(100, 3_600_000, now),
      upload: new SlidingWindowLimiter(100, 3_600_000, now),
      ip: new SlidingWindowLimiter(100, 3_600_000, now),
    },
    fileSourceEnabled: () => fileSourceOn,
  };
  endpoint = Fastify();
  await endpoint.register(uploadsPlugin, { images: images as never, scopeOf: () => 'write' });
  publicUrl = await endpoint.listen({ host: '127.0.0.1', port: 0 });
  deps = {
    selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
    projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
    settings: settings(),
    uploadGuard: guard(),
    services: { images },
    publicUrl,
  } as unknown as ToolDeps;
  tools = new Map(
    [
      ...wikiTools(deps, () => x.svc, {
        mode: 'primary',
        imageDir: () => x.dir,
        art: () => art,
        thumbs: () => thumbs,
      }),
      ...wikiWriteTools(deps, () => x.svc, { mode: 'primary', sweepCap: () => 50 }),
    ].map((t) => [t.name, t]),
  );
  served.length = 0;
});
afterEach(async () => {
  await endpoint.close();
  bridgeDb.close();
  x.close();
  rmSync(up, { recursive: true, force: true });
  rmSync(slotDir, { recursive: true, force: true });
});

interface Called {
  body: any;
  isError: boolean;
  content: readonly { type: string; text?: string }[];
}

async function call(args: Record<string, unknown>, ctx: unknown = AGENT_CTX): Promise<Called> {
  const tool = tools.get('wiki_image')!;
  const r = await tool.handler(tool.inputSchema.parse(args), ctx as never);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true, content: r.content };
}

const count = (sql: string, ...p: unknown[]) => x.svc.db.prepare<unknown[], { n: number }>(sql).get(...p)!.n;
const images = () => count("SELECT COUNT(*) AS n FROM entities WHERE type_key = 'image' AND deleted = 0");
const batches = () => count('SELECT COUNT(*) AS n FROM image_batches');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const factsOf = (image: string, property: string) =>
  x.svc.db
    .prepare<[string, string], { value_entity: number | null }>(
      `SELECT f.value_entity FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = ? AND f.deleted = 0`,
    )
    .all(image, property);

/** Two outfits Mehrana wears, named as two of the ZIP's folders (one by its alias). */
function outfits(): { qipao: string; leathers: string } {
  const r = x.svc.edit(WIKI, { author: 'owner', summary: 'Mehrana’s outfits' }, [
    { op: 'create_entity', ref: '$q', type: 'outfit', name: 'Court Qipao', distinct: true },
    { op: 'set_fact', subject: '$q', property: 'worn_by', value: { entity: mehrana } },
    { op: 'create_entity', ref: '$l', type: 'outfit', name: 'Hunting dress', distinct: true },
    { op: 'set_fact', subject: '$l', property: 'worn_by', value: { entity: mehrana } },
    { op: 'set_fact', subject: '$l', property: 'alias', value: { text: 'Riding leathers' } },
  ]);
  expect(r.revision).toBeTruthy();
  const uid = (name: string) =>
    x.svc.db
      .prepare<[string], { uid: string }>(
        "SELECT uid FROM entities WHERE type_key = 'outfit' AND display_name = ? AND deleted = 0",
      )
      .get(name)!.uid;
  return { qipao: uid('Court Qipao'), leathers: uid('Hunting dress') };
}

/** prepare, then the file sent as the script sends it; returns the upload id and the endpoint's answer. */
/** An image in the batch's report. */
type Img = {
  name: string;
  image: string;
  folder?: string | null;
  suggestedOutfit?: { outfit: string; name: string };
};

async function prepared(
  bytes: Buffer,
  type: string,
  name: string,
  send: Buffer = bytes,
): Promise<{ upload: string; status: number; answer: any; prep: any }> {
  const prep = await call({ prepare: { sha256: sha(bytes), bytes: bytes.length, type, name } });
  expect(prep.isError, JSON.stringify(prep.body)).toBe(false);
  const res = await fetch(prep.body.endpoint.url as string, {
    method: 'POST',
    headers: {
      authorization: (prep.body.header as string).replace(/^Authorization: /, ''),
      'content-type': 'application/octet-stream',
    },
    body: new Uint8Array(send),
  });
  return {
    upload: prep.body.upload as string,
    status: res.status,
    answer: await res.json(),
    prep: prep.body,
  };
}

describe('file: ChatGPT’s conversation file', () => {
  it('is declared as ChatGPT’s file parameter', () => {
    expect(tools.get('wiki_image')!.meta).toMatchObject({ 'openai/fileParams': ['file'] });
  });

  it('imports one attached image as one revision by the agent, unreviewed, credited, named as given', async () => {
    const before = images();
    const r = await call({
      file: chatgptFile('/files/one.png', 'mehrana-at-court.png'),
      import: { credit: 'Drawn by Ilse', depicts: ['Mehrana al-Khalid'] },
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body).toMatchObject({ status: 'done', done: true, revision: expect.stringMatching(/^r_/) });
    expect(r.body.images).toEqual([
      expect.objectContaining({ n: 1, name: 'Mehrana at court', new: true, credit: 'Drawn by Ilse' }),
    ]);
    expect(images()).toBe(before + 1);
    const image = r.body.images[0].image as string;
    expect(factsOf(image, 'depicts')).toHaveLength(1);
    // Unreviewed: the gallery's queue lists it.
    expect(
      count(
        `SELECT COUNT(*) AS n FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE e.uid = ? AND f.property = 'authority' AND f.deleted = 0 AND f.value_text = 'unreviewed'`,
        image,
      ),
    ).toBe(1);
    expect(JSON.stringify(r.body)).toMatch(/unreviewed/);
    // The link is a capability: never stored or answered.
    expect(JSON.stringify(r.body)).not.toContain('assets.test');
    expect(
      JSON.stringify(x.svc.db.prepare('SELECT * FROM image_batch_items').all()) +
        JSON.stringify(x.svc.db.prepare('SELECT * FROM image_batches').all()),
    ).not.toContain('/files/');
    // The downloaded file is removed once the batch is done.
    expect(readdirSync(up).filter((f) => f.startsWith('af_'))).toEqual([]);
  });

  it('imports an attached ZIP: each image named from its file name, its folder listed, converted once, the rest skipped', async () => {
    const before = images();
    const r = await call({
      file: chatgptFile('/files/art.zip', 'mehrana.zip'),
      import: { credit: 'Commissioned from Ilse', depicts: ['Mehrana al-Khalid'] },
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    const got = r.body.images as Img[];
    expect(got.map((i) => [i.name, i.folder]).sort()).toEqual(
      [
        ['Back view', 'Court Qipao'],
        ['Front view', 'Court Qipao'],
        ['Portrait', null],
        ['Side', 'Wardrobe/Riding_Leathers'],
      ].sort(),
    );
    for (const i of got) expect(i).toMatchObject({ new: true, credit: 'Commissioned from Ilse' });
    expect(images()).toBe(before + 4);
    // The second portrait is the same picture: one image, the duplicate listed; the text file skipped.
    expect(r.body.duplicates).toEqual([
      { file: 'mehrana.zip › copy/portrait again.png', sameAs: 'mehrana.zip › portrait.png' },
    ]);
    expect(r.body.skipped).toEqual([expect.objectContaining({ file: 'mehrana.zip › notes.txt' })]);
    // One revision for the whole ZIP.
    expect(count('SELECT COUNT(*) AS n FROM revisions WHERE uid = ?', r.body.revision)).toBe(1);
    expect(readdirSync(up).filter((f) => f.startsWith('af_'))).toEqual([]);
  });

  it('refuses an expired link with ChatGPT’s words, and a file that is neither an image nor a ZIP', async () => {
    const before = images();
    const gone = await call({ file: chatgptFile('/files/gone', 'art.zip') });
    expect(gone).toMatchObject({ isError: true, body: { error: { code: 'FILE_URL_EXPIRED' } } });
    expect(gone.body.error.message).toMatch(/temporary/);
    const words = await call({ file: chatgptFile('/files/notes', 'notes.txt') });
    expect(words).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_NOT_AN_IMAGE' } } });
    expect(images()).toBe(before);
  });

  it('is refused when the project’s file source is switched off (fileSourceEnabled), before anything is fetched', async () => {
    fileSourceOn = false;
    const had = batches();
    const r = await call({ file: chatgptFile('/files/one.png', 'one.png') });
    expect(r).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_FILE_SOURCE_DISABLED' } } });
    expect(served).toEqual([]);
    expect(batches()).toBe(had);
  });
});

describe('upload: prepare, the single-use endpoint, then import', () => {
  it('prepare answers the link, the header and scripts bound to the file, in primary only', async () => {
    const prep = await call({
      prepare: { sha256: sha(PNG), bytes: PNG.length, type: 'image/png', name: 'portrait.png' },
    });
    expect(prep.isError).toBe(false);
    expect(prep.body).toMatchObject({
      upload: expect.stringMatching(/^upl_/),
      endpoint: { method: 'POST', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/uploads\/upl_/) },
      header: expect.stringMatching(/^Authorization: Upload /),
      bound: { sha256: sha(PNG), bytes: PNG.length, type: 'image/png' },
    });
    expect(prep.body.scripts.python).toContain(sha(PNG));
    expect(prep.body.scripts.curl).toContain('--data-binary');
    expect(prep.body.next).toMatch(/wiki_image \{ import: \{ images: \[\{ upload: "upl_/);
    // The capability travels in the header, never in the link.
    expect(prep.body.endpoint.url).not.toContain(prep.body.header.split(' ').pop());
  });

  it('imports one image sent with the script', async () => {
    const before = images();
    const p = await prepared(PNG, 'image/png', 'Tarek on the wall.png');
    expect(p.status).toBe(201);
    expect(p.answer).toMatchObject({ status: 'received', sha256: sha(PNG) });
    const r = await call({ import: { images: [{ upload: p.upload, credit: 'The owner’s sketch' }] } });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.images).toEqual([
      expect.objectContaining({ name: 'Tarek on the wall', new: true, credit: 'The owner’s sketch' }),
    ]);
    expect(images()).toBe(before + 1);
    // Each upload works once.
    const again = await call({ import: { images: [{ upload: p.upload }] } });
    expect(again).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_ID_USED' } } });
  });

  it('imports a ZIP sent with the script, as the ChatGPT file’s', async () => {
    const p = await prepared(ZIP, 'application/zip', 'mehrana.zip');
    expect(p.status).toBe(201);
    const r = await call({ import: { images: [{ upload: p.upload }], depicts: ['Mehrana al-Khalid'] } });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect((r.body.images as Img[]).map((i) => i.folder).sort()).toEqual(
      ['Court Qipao', 'Court Qipao', 'Wardrobe/Riding_Leathers', null].sort(),
    );
    // The received file has left the endpoint's folder, and the import's own copy is gone.
    expect(readdirSync(slotDir)).toEqual([]);
    expect(readdirSync(up).filter((f) => f.startsWith('af_'))).toEqual([]);
  });

  it('a large ZIP runs in the background: a jobId followed with bridge_job_status’s batch path', async () => {
    const p = await prepared(ZIP, 'application/zip', 'mehrana.zip');
    const r = await call({ import: { images: [{ upload: p.upload }], waitSeconds: 0 } });
    expect(r.body).toMatchObject({ jobId: expect.stringMatching(/^ib_/), done: false, status: 'running' });
    const rt = { wiki: () => x.svc, art: () => art, thumbs: () => null };
    const pd = { ...deps, project: { id: 'p1', name: WIKI, isDefault: true } } as never;
    const f = await followBatch(rt, pd, r.body.jobId as string, 25, AGENT_CTX);
    const done = JSON.parse((f!.content[0] as { text: string }).text.split('\n')[0]!);
    expect(done).toMatchObject({ status: 'done', done: true });
    expect(done.images).toHaveLength(4);
  });

  it('refuses a file whose hash differs from the one prepared: nothing kept, nothing to import', async () => {
    const had = batches();
    const other = Buffer.from(PNG);
    other[other.length - 1] = other[other.length - 1]! ^ 0xff;
    const p = await prepared(PNG, 'image/png', 'portrait.png', other);
    expect(p.status).toBe(422);
    expect(p.answer).toMatchObject({ error: 'hash_mismatch' });
    const r = await call({ import: { images: [{ upload: p.upload }] } });
    expect(r.isError).toBe(true);
    expect(['UPLOAD_NOT_RECEIVED', 'UPLOAD_EXPIRED']).toContain(r.body.error.code);
    expect(batches()).toBe(had);
  });

  it('refuses an expired link (the capability lasts 5 minutes), and a received file left past 15 minutes', async () => {
    const had = batches();
    const prep = await call({
      prepare: { sha256: sha(PNG), bytes: PNG.length, type: 'image/png', name: 'late.png' },
    });
    clock += 6 * 60_000;
    const late = await fetch(prep.body.endpoint.url as string, {
      method: 'POST',
      headers: { authorization: (prep.body.header as string).replace(/^Authorization: /, '') },
      body: new Uint8Array(PNG),
    });
    expect(late.status).toBe(403);
    expect(await late.json()).toMatchObject({ error: 'upload_refused' });
    const never = await call({ import: { images: [{ upload: prep.body.upload }] } });
    expect(never).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_NOT_RECEIVED' } } });
    // Received, then left too long.
    const p = await prepared(PNG, 'image/png', 'left.png');
    expect(p.status).toBe(201);
    clock += 16 * 60_000;
    const stale = await call({ import: { images: [{ upload: p.upload }] } });
    expect(stale).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_EXPIRED' } } });
    expect(batches()).toBe(had);
  });

  it('an upload is this connection’s alone, and an unknown id is refused in words', async () => {
    const p = await prepared(PNG, 'image/png', 'mine.png');
    const theirs = await call({ import: { images: [{ upload: p.upload }] } }, OTHER_CTX);
    expect(theirs).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_ID_UNKNOWN' } } });
    expect(theirs.body.error.message).toMatch(/prepare/);
    const unknown = await call({ import: { images: [{ upload: 'upl_nothing' }] } });
    expect(unknown).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_ID_UNKNOWN' } } });
    // The refused call let go of nothing it took: the owner can still import it.
    const mine = await call({ import: { images: [{ upload: p.upload }] } });
    expect(mine.isError, JSON.stringify(mine.body)).toBe(false);
  });
});

describe('a url that is not a public https address', () => {
  it('a local path is refused clearly, naming file and prepare/upload, and nothing is stored', async () => {
    const before = images();
    const had = batches();
    for (const path of ['/mnt/data/art.zip', 'sandbox:/mnt/data/art.zip', 'file:///mnt/data/art.zip']) {
      const r = await call({ import: { images: [{ url: path, name: 'Art' }] } });
      expect(r, path).toMatchObject({ isError: true, body: { error: { code: 'UPLOAD_URL_REFUSED' } } });
      const m = r.body.error.message as string;
      expect(m).toMatch(/public https/);
      expect(m).toMatch(/\bfile\b/);
      expect(m).toMatch(/prepare/);
      expect(m).toMatch(/upload/);
      expect(m).toMatch(/Nothing was imported/);
    }
    expect(images()).toBe(before);
    expect(batches()).toBe(had);
  });
});

describe('a ZIP folder named as an outfit', () => {
  it('suggests the outfit of what the images depict (by name or alias), and applies none', async () => {
    const o = outfits();
    const r = await call({
      file: chatgptFile('/files/art.zip', 'mehrana.zip'),
      import: { depicts: ['Mehrana al-Khalid'] },
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    const byName = new Map((r.body.images as Img[]).map((i) => [i.name, i]));
    expect(byName.get('Front view')?.suggestedOutfit).toEqual({ outfit: o.qipao, name: 'Court Qipao' });
    expect(byName.get('Back view')?.suggestedOutfit).toEqual({ outfit: o.qipao, name: 'Court Qipao' });
    expect(byName.get('Side')?.suggestedOutfit).toEqual({ outfit: o.leathers, name: 'Hunting dress' });
    expect([...byName.keys()].sort()).toEqual(['Back view', 'Front view', 'Portrait', 'Side']);
    expect(byName.get('Portrait')?.suggestedOutfit).toBeUndefined();
    expect(r.body.outfits).toMatch(/NOT applied/);
    for (const i of r.body.images as Img[]) expect(factsOf(i.image, 'outfit'), i.name).toEqual([]);
  });

  it('applies the outfit only when given, and then suggests nothing', async () => {
    const o = outfits();
    const r = await call({
      file: chatgptFile('/files/art.zip', 'mehrana.zip'),
      import: { depicts: ['Mehrana al-Khalid'], outfit: 'Court Qipao' },
    });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.outfits).toBeUndefined();
    const outfitId = x.svc.store.entity(o.qipao).id;
    for (const i of r.body.images as Img[]) {
      expect(i.suggestedOutfit).toBeUndefined();
      expect(factsOf(i.image, 'outfit')).toEqual([{ value_entity: outfitId }]);
    }
  });

  it('suggests nothing without depicts: an outfit is someone’s', async () => {
    outfits();
    const r = await call({ file: chatgptFile('/files/art.zip', 'mehrana.zip') });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    for (const i of r.body.images as Img[]) expect(i.suggestedOutfit).toBeUndefined();
    expect(existsSync(up)).toBe(true);
  });
});
