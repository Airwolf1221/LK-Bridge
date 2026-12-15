/**
 * W4b.2 (ADR 0121, amendment 1): `wiki_image`. An agent sees the wiki's images from its own store: an entity's approved
 * reference images first, then alternatives and mood pieces (unreviewed and retired ones only when asked), each with its
 * name, authority, outfit, period and pinned notes, as image content scaled to at most 1,568 px; an image entity alone;
 * paged; the stored file never altered. Fixture images and one large image made here.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_SETTINGS } from '../../src/config/tools.js';
import type { McpToolProvider, McpToolResult } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { WikiImageFiles } from '../../src/wiki/images/store.js';
import type { WikiService } from '../../src/wiki/service.js';
import { keptInPrimary, PRIMARY_TOOLS } from '../../src/wiki/primary-tools.js';
import { importTypedWiki, WIKI } from './helpers.js';

const FIX = join(import.meta.dirname, '../fixtures/images');
const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
  settings: { images: DEFAULT_IMAGE_SETTINGS },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'reader', label: 'Claude desktop' } } as never;

let dir: string;
let svc: WikiService;
let tool: McpToolProvider;
let noStore: McpToolProvider;
const shaOf: Record<string, string> = {};
const uidOf: Record<string, string> = {};
let bigBytes: Buffer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-image-'));
  svc = importTypedWiki(1, { liveChecks: false });
  const files = new WikiImageFiles(svc.db, dir);
  // A large portrait (3000 × 2000) to scale, and the fixtures as they are.
  const big = await sharp({
    create: { width: 3000, height: 2000, channels: 3, background: { r: 120, g: 40, b: 90 } },
  })
    .png()
    .toBuffer();
  const sources: Record<string, Buffer> = {
    portrait: big,
    alt: readFileSync(join(FIX, 'alpha.png')),
    mood: readFileSync(join(FIX, 'orientation-6.jpg')),
    unreviewed: readFileSync(join(FIX, 'already.webp')),
    retired: readFileSync(join(FIX, 'png-named.jpg')),
    young: await sharp({
      create: { width: 30, height: 50, channels: 3, background: { r: 10, g: 90, b: 30 } },
    })
      .png()
      .toBuffer(),
  };
  for (const [k, b] of Object.entries(sources)) shaOf[k] = (await files.put(b)).sha256;
  bigBytes = readFileSync(
    join(dir, shaOf.portrait!.slice(0, 2), shaOf.portrait!.slice(2, 4), `${shaOf.portrait}.webp`),
  );

  const r = svc.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek Voss' },
    { op: 'create_entity', ref: '$portrait', type: 'image', name: 'Mehrana - Portrait' },
    { op: 'link', from: '$portrait', property: 'depicts', to: '$m' },
    { op: 'set_fact', subject: '$portrait', property: 'authority', value: { enum: 'approved_reference' } },
    // W5a (ADR 0133): an outfit is an entity.
    { op: 'create_entity', ref: '$robes', type: 'outfit', name: 'Court robes' },
    { op: 'set_fact', subject: '$portrait', property: 'outfit', value: { entity: '$robes' } },
    { op: 'set_fact', subject: '$portrait', property: 'period', value: { text: 'As sultana' } },
    { op: 'create_entity', ref: '$alt', type: 'image', name: 'Mehrana - Riding' },
    { op: 'link', from: '$alt', property: 'depicts', to: '$m' },
    { op: 'set_fact', subject: '$alt', property: 'authority', value: { enum: 'alternative' } },
    { op: 'create_entity', ref: '$young', type: 'image', name: 'Mehrana - Young' },
    { op: 'link', from: '$young', property: 'depicts', to: '$m1' },
    { op: 'set_fact', subject: '$young', property: 'authority', value: { enum: 'approved_reference' } },
    { op: 'create_entity', ref: '$mood', type: 'image', name: 'Mehrana - Storm' },
    { op: 'link', from: '$mood', property: 'depicts', to: '$m' },
    { op: 'set_fact', subject: '$mood', property: 'authority', value: { enum: 'mood' } },
    { op: 'create_entity', ref: '$unrev', type: 'image', name: 'Mehrana - Sketch' },
    { op: 'link', from: '$unrev', property: 'depicts', to: '$m' },
    { op: 'set_fact', subject: '$unrev', property: 'authority', value: { enum: 'unreviewed' } },
    { op: 'create_entity', ref: '$ret', type: 'image', name: 'Mehrana - Old design' },
    { op: 'link', from: '$ret', property: 'depicts', to: '$m' },
    { op: 'set_fact', subject: '$ret', property: 'authority', value: { enum: 'retired' } },
  ]).refs;
  Object.assign(uidOf, r);
  const w = svc.wiki(WIKI);
  const link = svc.db.prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)');
  for (const [ref, k] of [
    ['$portrait', 'portrait'],
    ['$alt', 'alt'],
    ['$young', 'young'],
    ['$mood', 'mood'],
    ['$unrev', 'unreviewed'],
    ['$ret', 'retired'],
  ] as const)
    link.run(svc.store.entity(r[ref]!).id, w.id, shaOf[k]!);
  svc.db
    .prepare(
      `INSERT INTO image_notes (uid, wiki_id, image_id, region, text, canon, author, created_at, updated_at)
       VALUES ('in_1', ?, ?, ?, 'The silver circlet is canon.', 1, 'owner', 0, 0)`,
    )
    .run(
      w.id,
      svc.store.entity(r.$portrait!).id,
      JSON.stringify({ kind: 'rect', x: 0.4, y: 0, w: 0.2, h: 0.1 }),
    );

  tool = wikiTools(
    deps,
    () => svc,
    () => null,
    { mode: 'primary', imageDir: () => dir },
  ).find((t) => t.name === 'wiki_image')!;
  noStore = wikiTools(
    deps,
    () => svc,
    () => null,
    { mode: 'primary' },
  ).find((t) => t.name === 'wiki_image')!;
});

afterAll(() => {
  svc.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Shown {
  n: number;
  name: string;
  authority: string;
  authorityMeans: string;
  depicts: { name: string }[];
  notes: unknown[];
}
interface Seen {
  type: string;
  total: number;
  notShown?: Record<string, number>;
  images: Shown[];
  nextCursor?: string;
  note?: string;
}

async function see(args: Record<string, unknown>, t = tool): Promise<{ body: Seen; r: McpToolResult }> {
  const r = await t.handler(t.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!) as Seen, r };
}

const imagesIn = (r: McpToolResult) =>
  r.content.filter((c): c is { type: 'image'; data: string; mimeType: string } => c.type === 'image');

describe('wiki_image', () => {
  it('is a read-only wiki tool, kept in primary and in the tool table; arkona_get_art stays withdrawn', () => {
    expect(tool.access).toBe('read');
    expect(keptInPrimary('wiki_image')).toBe(true);
    expect(PRIMARY_TOOLS.wiki_image).toMatchObject({ verdict: 'kept', group: 'Images and character art' });
    expect(keptInPrimary('arkona_get_art')).toBe(false);
    expect(PRIMARY_TOOLS.arkona_get_art!.why).toMatch(/wiki_image replaces it/);
  });

  it('gives an entity’s approved reference images first, then alternatives and mood; unreviewed and retired left out', async () => {
    const { body, r } = await see({ entity: 'Mehrana al-Azraq' });
    expect(body.images.map((i) => [i.name, i.authority])).toEqual([
      ['Mehrana - Portrait', 'approved_reference'],
      ['Mehrana - Young', 'approved_reference'],
      ['Mehrana - Riding', 'alternative'],
      ['Mehrana - Storm', 'mood'],
    ]);
    expect(body.total).toBe(4);
    expect(body.notShown).toEqual({ unreviewed: 1, retired: 1 });
    const portrait = body.images[0]!;
    expect(portrait).toMatchObject({
      outfit: 'Court robes',
      period: 'As sultana',
      depicts: [{ name: 'Mehrana al-Azraq' }],
      stored: { width: 3000, height: 2000 },
      shownAtMost: { width: 1568, height: 1045 },
    });
    expect(portrait.authorityMeans).toMatch(/canon for appearance/);
    expect(portrait.notes).toEqual([
      expect.objectContaining({
        text: 'The silver circlet is canon.',
        canon: 'what this region shows is canon',
      }),
    ]);
    // An image through a life is the person's too.
    expect(body.images[1]!.depicts[0]!.name).toMatch(/Mehrana/);
    expect(imagesIn(r)).toHaveLength(4);
  });

  it('scales each image for the model (longest side at most 1,568 px) and never alters the stored file', async () => {
    const { r } = await see({ entity: 'Mehrana al-Azraq', limit: 1 });
    const [img] = imagesIn(r);
    expect(img!.mimeType).toMatch(/^image\/(webp|jpeg)$/);
    const meta = await sharp(Buffer.from(img!.data, 'base64')).metadata();
    expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(1568);
    expect(meta.width).toBe(1568);
    const path = join(
      dir,
      shaOf.portrait!.slice(0, 2),
      shaOf.portrait!.slice(2, 4),
      `${shaOf.portrait}.webp`,
    );
    const after = readFileSync(path);
    expect(after.equals(bigBytes)).toBe(true);
    expect(createHash('sha256').update(after).digest('hex')).toBe(shaOf.portrait);
    // A small image is never enlarged.
    const small = imagesIn((await see({ entity: uidOf.$alt })).r)[0]!;
    const sm = await sharp(Buffer.from(small.data, 'base64')).metadata();
    expect([sm.width, sm.height]).toEqual([40, 24]);
  });

  it('pages: a few a call, then nextCursor', async () => {
    const a = await see({ entity: 'Mehrana al-Azraq', limit: 3 });
    expect(a.body.images.map((i) => i.n)).toEqual([1, 2, 3]);
    expect(a.body.nextCursor).toBe('3');
    expect(imagesIn(a.r)).toHaveLength(3);
    const b = await see({ entity: 'Mehrana al-Azraq', limit: 3, cursor: a.body.nextCursor });
    expect(b.body.images.map((i) => i.name)).toEqual(['Mehrana - Storm']);
    expect(b.body.nextCursor).toBeUndefined();
  });

  it('shows unreviewed and retired images only when asked, and says what they mean', async () => {
    const { body } = await see({ entity: 'Mehrana al-Azraq', unreviewed: true, retired: true, limit: 6 });
    expect(body.images.map((i) => i.authority)).toEqual([
      'approved_reference',
      'approved_reference',
      'alternative',
      'mood',
      'unreviewed',
      'retired',
    ]);
    expect(body.notShown).toBeUndefined();
    expect(body.images[4]!.authorityMeans).toMatch(/establishes nothing/);
  });

  it('given an image entity: that image alone', async () => {
    const { body, r } = await see({ entity: 'Mehrana - Riding' });
    expect(body.type).toBe('image');
    expect(body.images.map((i) => i.name)).toEqual(['Mehrana - Riding']);
    expect(imagesIn(r)).toHaveLength(1);
  });

  it('says when nothing depicts an entity, and never offers an appearance', async () => {
    const { body, r } = await see({ entity: 'Tarek Voss' });
    expect(body.images).toEqual([]);
    expect(body.note).toMatch(/do not invent an appearance/);
    expect(imagesIn(r)).toHaveLength(0);
  });

  it('says so in place of an image it cannot show', async () => {
    const { r } = await see({ entity: 'Mehrana - Riding' }, noStore);
    expect(imagesIn(r)).toHaveLength(0);
    expect(r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')).toMatch(
      /Image 1 \(Mehrana - Riding\) cannot be shown/,
    );
  });
});
