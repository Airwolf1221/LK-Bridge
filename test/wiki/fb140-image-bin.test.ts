/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * FB-140 (ADR 0162): deleting an image for good, through a seven-day bin. On the frozen map world (its images on disk:
 * A the base image of Ranalore's map, B a painted image of it, C Tidegate's base image) with one more image, D, used
 * everywhere an image can be: in a page and a chapter, as Mehrana's main portrait, linked to B, with a note, as a
 * painted image of the map, in a collection and mentioned in prose. Fixtures only: nothing live is touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtImports, DEFAULT_ART_LIMITS } from '../../src/wiki/images/art-import.js';
import {
  binImages,
  binPreview,
  binView,
  DELETED_LIST,
  dueNow,
  ImageBin,
  imageUses,
  imagesOf,
  readDeletedList,
  reconcileDeleted,
  takeOutOfBin,
  type BinRow,
} from '../../src/wiki/images/bin.js';
import { checkImageDir } from '../../src/wiki/images/verify.js';
import { relativePathOf, WikiImageFiles } from '../../src/wiki/images/store.js';
import { THUMB_SIZES, thumbPathOf } from '../../src/wiki/images/thumbs.js';
import { tileDirOf } from '../../src/wiki/maps/tiles.js';
import { makeMainPortrait } from '../../src/wiki/gallery-page.js';
import { deleteEntityOwner } from '../../src/wiki/owner-pages.js';
import { fill, renderBlocks } from '../../src/wiki/render.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { PROJECT } from './frozen/worlds.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { mapWorld, WIKI } from './maps/map-world.js';
import { IMAGE_BEFORE_W5A, imageWorld, png } from './w5a-world.js';
import { ARKONA_CALENDAR } from './helpers.js';
import { startAdminStack } from '../admin/helpers.js';
import { DriveDeletionsDb } from '../../src/offsite/image-deletions.js';

const OWNER = { author: 'owner' } as const;
const DAY = 86_400_000;

interface World {
  svc: WikiService;
  dir: string;
  /** The image used everywhere. */
  d: { uid: string; sha: string; source: Buffer };
  a: string;
  b: string;
  map: string;
  mehrana: string;
  blocks: { page: string; chapter: string; caption: string; mention: string };
  collection: string;
  path?: string;
}

const worlds: World[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) {
    try {
      w.svc.close();
    } catch {
      // closed by the test
    }
    rmSync(w.dir, { recursive: true, force: true });
  }
});

const imageUid = (svc: WikiService, sha: string) =>
  svc.db
    .prepare<[string], { uid: string }>(
      'SELECT e.uid FROM images i JOIN entities e ON e.id = i.entity_id WHERE i.file_sha256 = ?',
    )
    .get(sha)!.uid;

async function binWorld(o: { file?: boolean } = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'lkb-fb140-'));
  const path = o.file ? join(dir, 'wiki.db') : undefined;
  const images = join(dir, 'wiki-images');
  mkdirSync(images);
  const base = mapWorld({ dir: images });
  let svc = base.svc;
  if (path) {
    svc.db.exec(`VACUUM INTO '${path}'`);
    svc.close();
    svc = WikiService.open(path);
  }
  const wikiId = svc.wiki(WIKI).id;
  const files = new WikiImageFiles(svc.db, images);
  const source = await png(200, 30, 90, 40, 30);
  const stored = await files.put(source);
  const made = svc.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$d', type: 'image', name: 'Mehrana in green', distinct: true },
  ]);
  const d = made.refs.$d!;
  svc.db
    .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
    .run(svc.store.entity(d).id, wikiId, stored.sha256);
  const map = svc.db
    .prepare<[], { uid: string; state: string }>(
      "SELECT e.uid, m.state FROM maps m JOIN entities e ON e.id = m.entity_id WHERE json_array_length(m.state, '$.painted') > 0",
    )
    .get()!;
  const st = JSON.parse(map.state) as { image: string; painted: { image: string }[] };
  const mehrana = svc.entity(WIKI, 'Mehrana al-Khalid').uid;
  const core = svc.entity(WIKI, 'Mehrana al-Khalid').documents.find((x) => x.name === 'Character Core')!.uid;
  const r = svc.edit(WIKI, OWNER, [
    {
      op: 'insert_block',
      ref: '$page',
      document: core,
      content: { type: 'image', state: 'local', file: stored.sha256, image: d, alt: 'Mehrana in green' },
    },
    {
      op: 'insert_block',
      ref: '$caption',
      document: core,
      after: '$page',
      content: {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Mehrana in green, as she was at court.' }],
      },
    },
    {
      op: 'insert_block',
      ref: '$mention',
      document: core,
      after: '$caption',
      content: {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'See ' },
          { type: 'mention', entity: d, words: 'the green portrait' },
          { type: 'text', text: '.' },
        ],
      },
    },
    { op: 'create_document', ref: '$story', kind: 'narrative', name: 'Chapter One' },
    {
      op: 'insert_block',
      ref: '$chapter',
      document: '$story',
      content: { type: 'image', state: 'local', file: stored.sha256, image: d },
    },
    { op: 'set_fact', subject: d, property: 'depicts', value: { entity: mehrana } },
    { op: 'link_images', from: d, to: st.painted[0]!.image, rel: 'variant' },
    {
      op: 'add_image_note',
      image: d,
      region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      text: 'Her sash is green silk.',
    },
    {
      op: 'change_map',
      map: map.uid,
      painted: [
        ...st.painted,
        { image: d, name: 'Political - 4A 500', start: null, end: null, certainty: 'throughout' },
      ],
    },
    { op: 'create_collection', ref: '$col', title: 'Favourite art', list: [{ entity: d }] },
  ]);
  makeMainPortrait(svc, WIKI, { image: d, entity: mehrana });
  const w: World = {
    svc,
    dir: images,
    d: { uid: d, sha: stored.sha256, source },
    a: st.image,
    b: st.painted[0]!.image,
    map: map.uid,
    mehrana,
    blocks: {
      page: r.refs.$page!,
      chapter: r.refs.$chapter!,
      caption: r.refs.$caption!,
      mention: r.refs.$mention!,
    },
    collection: r.refs.$col!,
    ...(path ? { path } : {}),
  };
  worlds.push({ ...w, dir });
  return w;
}

const uses = (w: World, uid: string) => {
  const [img] = imagesOf(w.svc, w.svc.wiki(WIKI).id, [uid]);
  return imageUses(w.svc.db, w.svc.wiki(WIKI).id, [img!]).get(img!.id)!;
};
const binRow = (w: World, uid = w.d.uid) =>
  w.svc.db
    .prepare<[number], BinRow>('SELECT * FROM image_bin WHERE image_id = ? ORDER BY id DESC LIMIT 1')
    .get(w.svc.store.entity(uid).id)!;
const blockDeleted = (w: World, uid: string) => w.svc.store.block(uid).deleted === 1;
const refusal = (f: () => unknown): WikiError => {
  try {
    f();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('not refused');
};
const later = (w: World, days: number) => () => w.svc.store.now() + days * DAY;

describe('FB-140: deleting an image for good, through a bin', () => {
  it('FB-140 an image in the bin is taken off everything that uses it, and Revert puts it all back', async () => {
    const w = await binWorld();
    const kinds = uses(w, w.d.uid)
      .map((u) => u.kind)
      .sort();
    expect(kinds).toEqual(
      ['block', 'block', 'collection', 'image_link', 'mention', 'note', 'painted', 'portrait'].sort(),
    );
    const before = w.svc.store.now();
    const r = binImages(w.svc, WIKI, [w.d.uid], { author: 'owner', agent: false });
    expect(r.images).toHaveLength(1);
    expect(r.revisions).toEqual([r.images[0]!.revision]);
    expect(r.images[0]!.takenOff).toEqual(
      expect.arrayContaining([expect.stringMatching(/main portrait of Mehrana/)]),
    );
    // Off everything: the blocks, the main portrait, the link, the note, the painted image, the collection, the
    // mention (its words kept); its entity deleted. The caption beside it stays.
    expect(blockDeleted(w, w.blocks.page)).toBe(true);
    expect(blockDeleted(w, w.blocks.chapter)).toBe(true);
    expect(blockDeleted(w, w.blocks.caption)).toBe(false);
    const mention = w.svc.store.block(w.blocks.mention);
    expect(mention.content).not.toContain(w.d.uid);
    expect(mention.content).toContain('the green portrait');
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(1);
    const n = (sql: string, ...p: unknown[]) => (w.svc.db.prepare(sql).get(...p) as { n: number }).n;
    const id = w.svc.store.entity(w.d.uid).id;
    expect(
      n(
        "SELECT COUNT(*) AS n FROM facts WHERE property = 'main_portrait' AND deleted = 0 AND value_entity = ?",
        id,
      ),
    ).toBe(0);
    expect(n('SELECT COUNT(*) AS n FROM image_links WHERE from_image = ? OR to_image = ?', id, id)).toBe(0);
    expect(n('SELECT COUNT(*) AS n FROM image_notes WHERE image_id = ? AND deleted = 0', id)).toBe(0);
    expect(
      w.svc.db
        .prepare('SELECT state FROM maps m JOIN entities e ON e.id = m.entity_id WHERE e.uid = ?')
        .get(w.map),
    ).not.toMatchObject({ state: expect.stringContaining(w.d.uid) });
    expect(
      n('SELECT COUNT(*) AS n FROM collections WHERE uid = ? AND items LIKE ?', w.collection, `%${w.d.uid}%`),
    ).toBe(0);
    // A row waits in the bin; the file stays.
    const row = binRow(w);
    expect(row).toMatchObject({
      state: 'waiting',
      name: 'Mehrana in green',
      asked_by: 'owner',
      owner_words: null,
    });
    expect(row.due_at - row.binned_at).toBe(7 * DAY);
    expect(row.binned_at).toBeGreaterThanOrEqual(before);
    expect(existsSync(join(w.dir, relativePathOf(w.d.sha)))).toBe(true);
    expect(binView(w.svc, WIKI).waiting).toEqual([
      expect.objectContaining({ name: 'Mehrana in green', image: w.d.uid, state: 'waiting' }),
    ]);
    // Revert puts everything back, and the row is marked restored.
    w.svc.revert(WIKI, r.revisions[0]!, OWNER);
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(0);
    expect(blockDeleted(w, w.blocks.page)).toBe(false);
    expect(blockDeleted(w, w.blocks.chapter)).toBe(false);
    expect(w.svc.store.block(w.blocks.mention).content).toContain(w.d.uid);
    expect(
      uses(w, w.d.uid)
        .map((u) => u.kind)
        .sort(),
    ).toEqual(kinds);
    expect(binRow(w).state).toBe('restored');
    expect(binView(w.svc, WIKI).waiting).toEqual([]);
    // Reverting that revert puts it back in the bin to wait.
    const back = w.svc.db
      .prepare<[], { uid: string }>('SELECT uid FROM revisions ORDER BY id DESC LIMIT 1')
      .get()!.uid;
    w.svc.revert(WIKI, back, OWNER);
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(1);
    expect(binRow(w)).toMatchObject({ state: 'waiting', restored_rev: null });
    // The entity page's own Delete never deletes an image.
    const img = w.svc.store.entity(w.b);
    expect(
      refusal(() =>
        deleteEntityOwner(w.svc, WIKI, { entity: w.b, version: img.version, references: 'plain' }),
      ).message,
    ).toMatch(/Delete for good/);
  });

  it('FB-140 images put in the bin together leave it one at a time', async () => {
    const w = await binWorld();
    const r = binImages(w.svc, WIKI, [w.d.uid, w.b], { author: 'owner', agent: false });
    expect(r.revisions).toHaveLength(2);
    expect(
      binView(w.svc, WIKI)
        .waiting.map((x) => x.image)
        .sort(),
    ).toEqual([w.d.uid, w.b].sort());
    takeOutOfBin(w.svc, WIKI, binRow(w, w.b).uid, 'owner');
    expect(w.svc.store.entity(w.b).deleted).toBe(0);
    expect(binRow(w, w.b).state).toBe('restored');
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(1);
    expect(binRow(w).state).toBe('waiting');
    // Making it due now (the owner's Delete now) leaves the other waiting.
    expect(dueNow(w.svc, WIKI, [binRow(w).uid])).toBe(1);
    expect(binRow(w).due_at).toBeLessThanOrEqual(w.svc.store.now());
  });

  it('FB-140 the base image of a map is not binned', async () => {
    const w = await binWorld();
    const p = binPreview(w.svc, WIKI, [w.a]);
    expect(p.images[0]!.refused).toMatch(/base image of the map .*give the map another image first/);
    const e = refusal(() => binImages(w.svc, WIKI, [w.a], { author: 'owner', agent: false }));
    expect(e.code).toBe('IN_USE');
    expect(e.message).toMatch(/is the base image of the map/);
    expect(w.svc.store.entity(w.a).deleted).toBe(0);
    expect(w.svc.db.prepare('SELECT COUNT(*) AS n FROM image_bin').get()).toEqual({ n: 0 });
  });

  /** D in the bin, with thumbnails, tiles and a staged original on disk beside its file. */
  const binnedWithDerived = async (o: { file?: boolean } = {}) => {
    const w = await binWorld(o);
    const r = binImages(w.svc, WIKI, [w.d.uid], { author: 'owner', agent: false });
    for (const size of THUMB_SIZES) {
      const p = join(w.dir, thumbPathOf(w.d.sha, size));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, 'thumb');
    }
    const tile = join(w.dir, tileDirOf(w.d.sha), '0', '0', '0.webp');
    mkdirSync(join(tile, '..'), { recursive: true });
    writeFileSync(tile, 'tile');
    w.svc.db
      .prepare(
        "INSERT INTO map_tiles (sha256, state, width, height, max_zoom, tiles, bytes, queued_at) VALUES (?, 'done', 40, 30, 0, 1, 4, 0)",
      )
      .run(w.d.sha);
    const staging = join(w.dir, '..', 'wiki-art-uploads');
    mkdirSync(join(staging, 'af_upload'), { recursive: true });
    writeFileSync(join(staging, 'af_upload', 'received.png'), w.d.source);
    writeFileSync(join(staging, 'af_upload', 'other.png'), await png(1, 2, 3, 40, 30));
    return { w, r, staging };
  };
  const gone = (w: World, staging: string) => {
    expect(existsSync(join(w.dir, relativePathOf(w.d.sha)))).toBe(false);
    for (const size of THUMB_SIZES) expect(existsSync(join(w.dir, thumbPathOf(w.d.sha, size)))).toBe(false);
    expect(existsSync(join(w.dir, tileDirOf(w.d.sha)))).toBe(false);
    expect(existsSync(join(staging, 'af_upload', 'received.png'))).toBe(false);
    expect(existsSync(join(staging, 'af_upload', 'other.png'))).toBe(true);
    const n = (sql: string) => (w.svc.db.prepare(sql).get(w.d.sha) as { n: number }).n;
    expect(n('SELECT COUNT(*) AS n FROM images WHERE file_sha256 = ?')).toBe(0);
    expect(n('SELECT COUNT(*) AS n FROM image_sources WHERE file_sha256 = ?')).toBe(0);
    expect(n('SELECT COUNT(*) AS n FROM image_files WHERE sha256 = ?')).toBe(0);
    expect(n('SELECT COUNT(*) AS n FROM map_tiles WHERE sha256 = ?')).toBe(0);
    expect(binRow(w)).toMatchObject({ state: 'deleted', deleted_at: expect.any(Number) });
    expect([...readDeletedList(w.dir).keys()]).toEqual([w.d.sha]);
    // The other images are untouched.
    expect(existsSync(join(w.dir, relativePathOf(imageSha(w, w.b))))).toBe(true);
  };
  const imageSha = (w: World, uid: string) =>
    w.svc.db
      .prepare<[number], { sha: string }>('SELECT file_sha256 AS sha FROM images WHERE entity_id = ?')
      .get(w.svc.store.entity(uid).id)!.sha;
  const job = (w: World, staging: string, o: { afterStep?: (s: string) => void; days?: number } = {}) =>
    new ImageBin({
      dir: w.dir,
      stagingDir: staging,
      wiki: () => w.svc,
      now: later(w, o.days ?? 8),
      ...(o.afterStep ? { afterStep: o.afterStep } : {}),
    });

  it('FB-140 a due image is removed from disk with its thumbnails, tiles and rows', async () => {
    const { w, staging } = await binnedWithDerived();
    // Not before it is due.
    expect(await job(w, staging, { days: 6 }).run()).toMatchObject({ deleted: 0 });
    expect(binRow(w).state).toBe('waiting');
    const r = await job(w, staging).run();
    expect(r).toMatchObject({ deleted: 1, returned: 0, failed: 0 });
    expect(r.files).toBe(1 + THUMB_SIZES.length + 1 + 1);
    gone(w, staging);
    // The list file is whole JSON, one fingerprint to a line.
    const text = readFileSync(join(w.dir, DELETED_LIST), 'utf8');
    expect(JSON.parse(text)).toMatchObject({ images: [{ sha256: w.d.sha, name: 'Mehrana in green' }] });
    expect(text.split('\n').filter((l) => l.includes(w.d.sha))).toHaveLength(1);
    expect(binView(w.svc, WIKI).deleted).toEqual([
      expect.objectContaining({ name: 'Mehrana in green', deletedAt: expect.any(Number) }),
    ]);
  });

  it.each(['deleting', 'files', 'rows'] as const)(
    'FB-140 a stop after the step “%s” is finished by the next run',
    async (step) => {
      const { w, staging } = await binnedWithDerived();
      const r = await job(w, staging, {
        afterStep: (s) => {
          if (s === step) throw new Error(`stopped after ${s}`);
        },
      }).run();
      expect(r.failed).toBe(1);
      if (step !== 'rows') expect(binRow(w).state).toBe('deleting');
      await job(w, staging).run();
      gone(w, staging);
    },
  );

  it('FB-140 an image used again is not deleted when its time comes', async () => {
    const { w, staging } = await binnedWithDerived();
    const tarek = w.svc.entity(WIKI, 'Tarek Voss');
    const doc = tarek.documents[0]!.uid;
    w.svc.edit(WIKI, OWNER, [
      { op: 'insert_block', document: doc, content: { type: 'image', state: 'local', file: w.d.sha } },
    ]);
    const r = await job(w, staging).run();
    expect(r).toMatchObject({ deleted: 0, returned: 1 });
    const row = binRow(w);
    expect(row.state).toBe('waiting');
    expect(row.reason).toMatch(
      /^Not deleted on .*: it is in use again \(shown in the document .* of Tarek Voss\)\.$/,
    );
    expect(existsSync(join(w.dir, relativePathOf(w.d.sha)))).toBe(true);
    expect(binView(w.svc, WIKI).waiting[0]!.reason).toBe(row.reason);
  });

  it('FB-140 a revert after the deletion is refused in plain words, and history shows the name', async () => {
    const { w, r, staging } = await binnedWithDerived();
    await job(w, staging).run();
    const e = refusal(() => w.svc.revert(WIKI, r.revisions[0]!, OWNER));
    expect(e.code).toBe('IMAGE_DELETED');
    expect(e.message).toMatch(/^Mehrana in green was deleted for good on \d{1,2} [A-Z][a-z]+ \d{4}/);
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(1);
    expect(refusal(() => takeOutOfBin(w.svc, WIKI, binRow(w).uid, 'owner')).code).toBe('IMAGE_DELETED');
    // Where the picture was, its name: nothing asks for the missing file.
    const html = fill(
      w.svc,
      w.svc.wiki(WIKI).id,
      renderBlocks([
        { uid: w.blocks.page, content: { type: 'image', state: 'local', file: w.d.sha, image: w.d.uid } },
      ]),
    );
    expect(html).toContain('Deleted image: Mehrana in green');
    expect(html).not.toContain(relativePathOf(w.d.sha));
    expect(w.svc.sayer(w.svc.wiki(WIKI).id).blockText({ type: 'image', state: 'local', file: w.d.sha })).toBe(
      'Deleted image: Mehrana in green',
    );
    // Another image's block is drawn as before.
    const b = imageSha(w, w.b);
    expect(
      fill(
        w.svc,
        w.svc.wiki(WIKI).id,
        renderBlocks([{ uid: 'b_x', content: { type: 'image', state: 'local', file: b } }]),
      ),
    ).toContain(relativePathOf(b));
  });

  it('FB-140 a restore passes over an image deleted on purpose, and still stops for one that is missing', async () => {
    const { w, staging } = await binnedWithDerived({ file: true });
    // The backup taken before the deletion still records the file.
    const older = join(w.dir, '..', 'older.db');
    w.svc.db.exec(`VACUUM INTO '${older}'`);
    await job(w, staging).run();
    const old = WikiService.open(older);
    try {
      expect(checkImageDir(old.db, w.dir)).toMatchObject({ missing: [], corrupt: [], passedOver: 1 });
      // An image missing that was never deleted on purpose still stops it.
      rmSync(join(w.dir, relativePathOf(imageSha(w, w.b))));
      expect(checkImageDir(old.db, w.dir)).toMatchObject({
        missing: [relativePathOf(imageSha(w, w.b))],
        passedOver: 1,
      });
    } finally {
      old.close();
    }
  });

  it('FB-140 an older database restored deletes the listed image again', async () => {
    const w = await binWorld({ file: true });
    const older = join(w.dir, '..', 'older.db');
    w.svc.db.exec(`VACUUM INTO '${older}'`);
    binImages(w.svc, WIKI, [w.d.uid], { author: 'owner', agent: false });
    const staging = join(w.dir, '..', 'wiki-art-uploads');
    await job(w, staging).run();
    w.svc.close();
    // The older database, put back over the same images: the image is still in it, live, shown on Mehrana's page.
    const old = WikiService.open(older);
    worlds.push({ ...w, svc: old, dir: join(w.dir, '..') });
    expect(old.store.entity(w.d.uid).deleted).toBe(0);
    const again = reconcileDeleted(old, w.dir);
    expect(again).toEqual({ again: 1, listed: 0, unlisted: 0 });
    expect(old.store.entity(w.d.uid).deleted).toBe(1);
    expect(
      old.db.prepare<[], { author: string }>('SELECT author FROM revisions ORDER BY id DESC LIMIT 1').get(),
    ).toEqual({ author: 'bridge (deleted-images)' });
    const r = await new ImageBin({ dir: w.dir, wiki: () => old }).run();
    expect(r.deleted).toBe(1);
    expect(old.db.prepare('SELECT COUNT(*) AS n FROM image_files WHERE sha256 = ?').get(w.d.sha)).toEqual({
      n: 0,
    });
    // The block that showed it reads its name.
    const page = old.store.block(w.blocks.page);
    expect(page.deleted).toBe(0);
    const html = fill(
      old,
      old.wiki(WIKI).id,
      renderBlocks([{ uid: page.uid, content: JSON.parse(page.content) as never }]),
    );
    expect(html).toContain('Deleted image: Mehrana in green');
    // A second start finds nothing more to do.
    expect(reconcileDeleted(old, w.dir)).toEqual({ again: 0, listed: 0, unlisted: 0 });
  });

  it('FB-140 a fingerprint that is not 64 hex characters never reaches the disk', async () => {
    const w = await binWorld();
    const canary = join(w.dir, '..', 'canary.webp');
    writeFileSync(canary, 'keep me');
    const bad = `${'../'.repeat(20)}cana`;
    expect(bad).toHaveLength(64);
    const id = w.svc.store.entity(w.d.uid).id;
    w.svc.db
      .prepare(
        `INSERT INTO image_bin (uid, wiki_id, image_id, file_sha256, name, bytes, asked_by, revision_id, binned_at, due_at)
         VALUES ('bn_bad', ?, ?, ?, 'Bad', 0, 'owner', NULL, 0, 0)`,
      )
      .run(w.svc.wiki(WIKI).id, id, bad);
    const r = await new ImageBin({ dir: w.dir, wiki: () => w.svc }).run();
    expect(r).toMatchObject({ deleted: 0, failed: 1 });
    expect(existsSync(canary)).toBe(true);
    expect(existsSync(join(w.dir, relativePathOf(w.d.sha)))).toBe(true);
    expect(() => relativePathOf(bad)).toThrow(/Not an image fingerprint/);
  });

  it('FB-140 the same picture imported again: in the bin, and after it was deleted', async () => {
    const { w, staging } = await binnedWithDerived();
    const jobs: Promise<unknown>[] = [];
    const art = new ArtImports({
      uploadDir: join(w.dir, '..', 'uploads'),
      imageDir: w.dir,
      concurrency: () => 1,
      limits: () => DEFAULT_ART_LIMITS,
      track: (_l, p) => jobs.push(p),
    });
    const importAgain = async () => {
      const { upload } = await art.receive(undefined, 'green.png', Readable.from([w.d.source]));
      const { batch } = await art.start(w.svc, WIKI, upload, { authority: 'unreviewed' });
      await Promise.all(jobs.splice(0));
      return art.status(w.svc, WIKI, batch).report!;
    };
    // While it waits: the import says it is in the bin, and makes no second image.
    const waiting = await importAgain();
    expect(waiting.created).toEqual([]);
    expect(waiting.binned).toEqual([
      expect.objectContaining({
        file: 'green.png',
        image: w.d.uid,
        name: 'Mehrana in green',
        goes: binRow(w).due_at,
      }),
    ]);
    expect(w.svc.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE type_key = 'image'").get()).toEqual({
      n: 4,
    });
    // After it was deleted for good: a new image in the ordinary way (a new uid), and off the list.
    await job(w, staging).run();
    expect(readDeletedList(w.dir).has(w.d.sha)).toBe(true);
    const after = await importAgain();
    expect(after.created).toHaveLength(1);
    const fresh = after.created[0]!.image;
    expect(fresh).not.toBe(w.d.uid);
    expect(w.svc.store.entity(fresh).deleted).toBe(0);
    expect(imageUid(w.svc, w.d.sha)).toBe(fresh);
    expect(existsSync(join(w.dir, relativePathOf(w.d.sha)))).toBe(true);
    expect(readDeletedList(w.dir).has(w.d.sha)).toBe(false);
    // The old one stays deleted, and the new one renders as itself.
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(1);
    expect(
      fill(
        w.svc,
        w.svc.wiki(WIKI).id,
        renderBlocks([
          { uid: 'b_x', content: { type: 'image', state: 'local', file: w.d.sha, image: fresh } },
        ]),
      ),
    ).toContain(relativePathOf(w.d.sha));
  });

  const importer = (w: World) => {
    const jobs: Promise<unknown>[] = [];
    const art = new ArtImports({
      uploadDir: join(w.dir, '..', 'uploads'),
      imageDir: w.dir,
      concurrency: () => 1,
      limits: () => DEFAULT_ART_LIMITS,
      track: (_l, p) => jobs.push(p),
    });
    return async () => {
      const { upload } = await art.receive(undefined, 'green.png', Readable.from([w.d.source]));
      const { batch } = await art.start(w.svc, WIKI, upload, { authority: 'unreviewed' });
      await Promise.all(jobs.splice(0));
      return art.status(w.svc, WIKI, batch).report!;
    };
  };
  /** The wiki's clock set past the deletion, as it is when the owner imports the picture again. */
  const pastTheDeletion = (w: World) => {
    const at = Date.parse(readDeletedList(w.dir).get(w.d.sha)!.deletedAt) + DAY;
    (w.svc.store as unknown as { now: () => number }).now = () => at;
  };
  const heldOf = (w: World) =>
    w.svc.db
      .prepare<[string], { n: number }>('SELECT COUNT(*) AS n FROM images WHERE file_sha256 = ?')
      .get(w.d.sha)!.n;

  it('FB-140 a picture imported again is never deleted at start-up, even if the list still names it', async () => {
    const { w, staging } = await binnedWithDerived();
    await job(w, staging).run();
    const entry = readDeletedList(w.dir).get(w.d.sha)!;
    expect(entry).toBeDefined();
    pastTheDeletion(w);
    const after = await importer(w)();
    expect(after.created).toHaveLength(1);
    const fresh = after.created[0]!.image;
    expect(readDeletedList(w.dir).has(w.d.sha)).toBe(false);
    // A stop between the import and taking the fingerprint off the list: the list still names it.
    writeFileSync(
      join(w.dir, DELETED_LIST),
      JSON.stringify({ images: [{ sha256: entry.sha256, name: entry.name, deletedAt: entry.deletedAt }] }),
    );
    const revisions = w.svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    expect(reconcileDeleted(w.svc, w.dir)).toEqual({ again: 0, listed: 0, unlisted: 1 });
    expect(w.svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual(revisions);
    expect(readDeletedList(w.dir).has(w.d.sha)).toBe(false);
    expect(await job(w, staging, { days: 0 }).run()).toMatchObject({ deleted: 0, failed: 0 });
    // The new image, its entity and its file all stay.
    expect(w.svc.store.entity(fresh).deleted).toBe(0);
    expect(imageUid(w.svc, w.d.sha)).toBe(fresh);
    expect(existsSync(join(w.dir, relativePathOf(w.d.sha)))).toBe(true);
    expect(
      w.svc.db
        .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM image_bin WHERE image_id = ?')
        .get(w.svc.store.entity(fresh).id)!.n,
    ).toBe(0);
    // A second start finds nothing to do.
    expect(reconcileDeleted(w.svc, w.dir)).toEqual({ again: 0, listed: 0, unlisted: 0 });
  });

  it('FB-140 an import that cannot take the picture off the list records nothing, and the list keeps it', async () => {
    const { w, staging } = await binnedWithDerived();
    await job(w, staging).run();
    pastTheDeletion(w);
    // The list cannot be written: its temporary file's name is taken by a folder.
    const blocked = `${join(w.dir, DELETED_LIST)}.${process.pid}.tmp`;
    mkdirSync(blocked);
    const failed = await importer(w)();
    expect(failed.error).toBeTruthy();
    expect(failed.created).toEqual([]);
    expect(heldOf(w)).toBe(0);
    expect(readDeletedList(w.dir).has(w.d.sha)).toBe(true);
    expect(reconcileDeleted(w.svc, w.dir)).toEqual({ again: 0, listed: 0, unlisted: 0 });
    // Once the list can be written, the same import goes through.
    rmSync(blocked, { recursive: true });
    const again = await importer(w)();
    expect(again.created).toHaveLength(1);
    expect(heldOf(w)).toBe(1);
    expect(readDeletedList(w.dir).has(w.d.sha)).toBe(false);
  });

  it('FB-140 wiki_delete on an image needs the owner’s words, and an agent cannot skip the bin', async () => {
    const w = await binWorld();
    const deps = {
      selector: { select: () => ({ ok: true, project: { id: PROJECT, name: WIKI, isDefault: true } }) },
      projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: WIKI }) },
    } as unknown as ToolDeps;
    const primary = { mode: 'primary' as const };
    const tools = new Map(
      [...wikiTools(deps, () => w.svc, primary), ...wikiWriteTools(deps, () => w.svc, primary)].map((t) => [
        t.name,
        t,
      ]),
    );
    const CTX = {
      principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
    } as never;
    const call = async (name: string, args: Record<string, unknown>) => {
      const t = tools.get(name)!;
      const r = await t.handler(t.inputSchema.parse(args), CTX);
      const text = (r.content[0] as { text: string }).text;
      const body: any = JSON.parse(text.split('\n')[0]!);
      return { body, text, isError: r.isError === true };
    };
    const t = tools.get('wiki_delete')!;
    // Nothing in the tool asks for the bin to be skipped, emptied or shortened.
    const keys = Object.keys((t.inputSchema as unknown as { shape: Record<string, unknown> }).shape);
    expect(keys).toEqual(expect.arrayContaining(['images', 'ownerWords', 'preview']));
    expect(keys.filter((k) => /now|days|wait|empty/i.test(k))).toEqual([]);
    // Without the owner's words: refused, nothing changed.
    const bare = await call('wiki_delete', { images: [w.d.uid] });
    expect(bare.isError).toBe(true);
    expect(bare.body.error.code).toBe('OWNER_WORDS_REQUIRED');
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(0);
    // A preview: what uses it, that it is approved reference art, when it would go; nothing changed.
    const p = await call('wiki_delete', { images: [w.d.uid], preview: true });
    expect(p.isError, p.text).toBe(false);
    expect(p.body).toMatchObject({ preview: true, applied: false, approvedReference: 1 });
    expect(p.body.images[0].usedBy).toEqual(
      expect.arrayContaining(['the main portrait of Mehrana al-Khalid', 'in the collection “Favourite art”']),
    );
    expect(p.body.goes).toMatch(/\(in 7 days\), unless reverted/);
    expect(w.svc.store.entity(w.d.uid).deleted).toBe(0);
    // A map's base image is refused, naming the map.
    const base = await call('wiki_delete', { images: [w.a], ownerWords: 'Delete the old map art.' });
    expect(base.isError).toBe(true);
    expect(base.body.error.message).toMatch(/base image of the map/);
    // With them: it goes in the bin (by name, as entity), the answer naming what it was taken off and when it goes.
    const words = 'Please delete the green portrait of Mehrana, I never want it again.';
    const r = await call('wiki_delete', { entity: 'Mehrana in green', ownerWords: words });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.inBin).toEqual([
      expect.objectContaining({
        image: w.d.uid,
        name: 'Mehrana in green',
        takenOff: expect.arrayContaining(['the main portrait of Mehrana al-Khalid']),
        goes: expect.stringMatching(/^\d{1,2} [A-Z][a-z]+ \d{4}$/),
      }),
    ]);
    expect(binRow(w)).toMatchObject({
      state: 'waiting',
      owner_words: words,
      asked_by: expect.stringMatching(/^mcp:/),
    });
    expect(binRow(w).due_at - binRow(w).binned_at).toBe(7 * DAY);
    // delete_entity on an image, in a revision, is refused and points to wiki_delete.
    const agent = { author: 'mcp:test/writer' };
    const e = refusal(() => w.svc.edit(WIKI, agent, [{ op: 'delete_entity', entity: w.b, plain: true }]));
    expect(e.message).toMatch(/Use wiki_delete with images/);
    // So is bin_image without the owner's words.
    expect(refusal(() => w.svc.edit(WIKI, agent, [{ op: 'bin_image', image: w.b }])).code).toBe(
      'OWNER_WORDS_REQUIRED',
    );
    expect(w.svc.store.entity(w.b).deleted).toBe(0);
  });
});

describe('FB-140: “Delete now” with no image directory', () => {
  it('FB-140 “Delete now” with no image directory is refused before anything goes in the bin', async () => {
    const x = await imageWorld();
    const stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
    // A wiki runtime made without an image directory has no bin job.
    const rt = stack.runtime.wiki as unknown as { bin: unknown };
    const bin = rt.bin;
    rt.bin = null;
    try {
      x.svc.db.prepare('UPDATE wikis SET slug = ?').run(stack.runtime.projects.agentDefault().name);
      stack.runtime.wiki.attach(x.svc);
      const art = x.imageOf('as_art1');
      const r = await stack.post('/api/admin/wiki/gallery/bin', {
        images: [art],
        now: true,
        confirmNow: true,
      });
      expect(r.status, r.text).toBe(503);
      expect((r.json as { error: { code: string } }).error.code).toBe('IMAGES_UNAVAILABLE');
      expect(x.svc.db.prepare('SELECT COUNT(*) AS n FROM image_bin').get()).toEqual({ n: 0 });
      expect(x.svc.store.entity(art).deleted).toBe(0);
    } finally {
      rt.bin = bin;
      stack.runtime.wiki.attach(null);
      x.close();
      await stack.close();
    }
  });
});

describe('FB-140 part 2: the Bin says what became of each copy on Drive', () => {
  it('FB-140 the Bin shows each deleted image as removed from Drive, waiting, or the error', async () => {
    const x = await imageWorld();
    const stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
    try {
      x.svc.db.prepare('UPDATE wikis SET slug = ?').run(stack.runtime.projects.agentDefault().name);
      stack.runtime.wiki.attach(x.svc);
      const slug = stack.runtime.projects.agentDefault().name;
      const art = x.imageOf('as_art1');
      binImages(x.svc, slug, [art], { author: 'owner', agent: false });
      // As the bin's job leaves it once the file has gone.
      x.svc.db
        .prepare("UPDATE image_bin SET state = 'deleted', deleted_at = ?")
        .run(Date.parse('2026-12-20T10:00:00Z'));
      const sha = x.svc.db.prepare<[], { file_sha256: string }>('SELECT file_sha256 FROM image_bin').get()!
        .file_sha256;
      const read = async () => {
        const r = await stack.get('/api/admin/wiki/gallery/bin');
        expect(r.status, r.text).toBe(200);
        return r.json as {
          deleted: { name: string; drive: unknown; file?: string }[];
          olderDriveFolders: string[];
        };
      };
      // Off-site copies are not set up here: waiting, and no fingerprint in the answer.
      let v = await read();
      expect(v.deleted).toHaveLength(1);
      expect(v.deleted[0]!.drive).toEqual({ state: 'waiting', at: null, error: null });
      expect(v.deleted[0]!.file).toBeUndefined();
      expect(v.olderDriveFolders).toEqual([]);
      // What the runner records, as the runner would (it is a separate process on the same database).
      const offsite = stack.runtime.offsite;
      for (const [k, val] of [
        ['drive_client_id', 'id'],
        ['drive_client_secret', 'secret'],
        ['drive_refresh_token', 'refresh'],
        ['drive_crypt_password', 'TESTCRYPTPASSWORD-0123456789abcdef'],
        ['drive_crypt_salt', 'TESTCRYPTSALT-fedcba9876543210'],
      ] as const)
        offsite.o.secrets.write('offsite', k, val, { source: 'dashboard' });
      const rows = new DriveDeletionsDb(offsite.o.db, () => Date.parse('2026-12-21T05:00:00Z'));
      rows.want([{ sha256: sha }]);
      rows.failed(sha, 'Drive did not delete it (rclone exit 1): quota exceeded.');
      v = await read();
      expect(v.deleted[0]!.drive).toMatchObject({
        state: 'failed',
        error: 'Drive did not delete it (rclone exit 1): quota exceeded.',
      });
      rows.removed(sha);
      v = await read();
      expect(v.deleted[0]!.drive).toEqual({
        state: 'removed',
        at: Date.parse('2026-12-21T05:00:00Z'),
        error: null,
      });
    } finally {
      stack.runtime.wiki.attach(null);
      x.close();
      await stack.close();
    }
  });

  it('FB-140 an image whose file another image still uses is shown as kept on Drive', async () => {
    const x = await imageWorld();
    const stack = await startAdminStack({
      env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary', WIKI_IMAGE_DIR: x.dir },
    });
    try {
      x.svc.db.prepare('UPDATE wikis SET slug = ?').run(stack.runtime.projects.agentDefault().name);
      stack.runtime.wiki.attach(x.svc);
      const slug = stack.runtime.projects.agentDefault().name;
      const art = x.imageOf('as_art1');
      const sha = x.svc.db
        .prepare<[number], { file_sha256: string }>('SELECT file_sha256 FROM images WHERE entity_id = ?')
        .get(x.svc.store.entity(art).id)!.file_sha256;
      expect(existsSync(join(x.dir, relativePathOf(sha)))).toBe(true);
      // Another image on the same file: in a second wiki of the same database (a file is stored once, whichever wiki
      // uses it; within one wiki a file has one image).
      const other = x.svc.createWiki('other', 'Other', ARKONA_CALENDAR);
      x.svc.store.defineType(other.id, 'image', IMAGE_BEFORE_W5A, true);
      const twin = x.svc.edit('other', OWNER, [
        { op: 'create_entity', ref: '$t', type: 'image', name: 'The same picture again', distinct: true },
      ]).refs.$t!;
      x.svc.db
        .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
        .run(x.svc.store.entity(twin).id, other.id, sha);
      // The first deleted for good, its wait over, by the bridge's own job (wired to the off-site copy).
      const r = binImages(x.svc, slug, [art], { author: 'owner', agent: false });
      dueNow(x.svc, slug, [r.images[0]!.bin]);
      expect((await stack.runtime.wiki.bin!.run()).deleted).toBe(1);
      // The file stays (the twin uses it): never listed, and the runner is asked nothing.
      expect(existsSync(join(x.dir, relativePathOf(sha)))).toBe(true);
      expect(readDeletedList(x.dir).has(sha)).toBe(false);
      expect(
        (await stack.runtime.offsite.pendingRequestsList()).filter((q) => q.kind === 'delete_images'),
      ).toEqual([]);
      const g = await stack.get('/api/admin/wiki/gallery/bin');
      expect(g.status, g.text).toBe(200);
      const v = g.json as { deleted: { name: string; drive: unknown }[] };
      expect(v.deleted).toHaveLength(1);
      expect(v.deleted[0]!.drive).toEqual({ state: 'kept', at: null, error: null });
    } finally {
      stack.runtime.wiki.attach(null);
      x.close();
      await stack.close();
    }
  });
});
