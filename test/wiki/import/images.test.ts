/**
 * W2b (ADR 0108): the import's image pass. Bytes from the snapshot store first; an image no snapshot holds fetched
 * through the governor (a mock governor here: no live system is touched); WebP kept byte for byte; one file per set of
 * bytes; the library's unused assets and a map's base image brought in; Character Art and relationship art depicting
 * their entities; a "Visual State / Period" read as the images' period; an owner's approval applied, and nothing else
 * made anything but Unreviewed; the completeness report unclean while an image is missing and clean once it is held.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadAsset } from '../../../src/images/download.js';
import type { LkClient } from '../../../src/lk/client.js';
import { completenessReport } from '../../../src/wiki/images/completeness.js';
import { relativePathOf } from '../../../src/wiki/images/store.js';
import { runImport, type ImportOptions } from '../../../src/wiki/import/importer.js';
import { summarise, type ImportReport } from '../../../src/wiki/import/report.js';
import type { OwnerRuling } from '../../../src/wiki/import/rulings.js';
import { shadowCompare, summariseShadow } from '../../../src/wiki/import/shadow.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, pageSpecs, PROJECT, type Built, type PageSpec } from './fixture.js';

const WIKI = 'arkona';
const HOSTS = ['assets.example'];
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const m = (resourceId: string, text?: string) => ({ mention: { resourceId, ...(text ? { text } : {}) } });
const img = (id: string, url: string, alt?: string) => ({ id, kind: 'image', url, ...(alt ? { alt } : {}) });

const png = (r: number, g: number, b: number) =>
  sharp({ create: { width: 8, height: 6, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();
const webp = (r: number) =>
  sharp({ create: { width: 5, height: 5, channels: 3, background: { r, g: 10, b: 10 } } })
    .webp({ quality: 50 })
    .toBuffer();

interface Bytes {
  core: Buffer;
  art1: Buffer;
  art2: Buffer;
  rel: Buffer;
  map: Buffer;
  lib: Buffer;
  dupA: Buffer;
  fetched: Buffer;
}

/** The fixture's tree with images: a Character Art page, relationship art, a map tab, the library, and duplicates. */
function specsWith(b: Bytes): PageSpec[] {
  const specs = pageSpecs();
  const core = specs.find((s) => s.id === 'core')!;
  core.images = [
    { url: 'https://assets.example/mehrana.png', assetId: 'as_mehrana', bytes: b.core },
    // The sidebar portrait: no snapshot holds its bytes (fetched through the governor when a fetcher is given).
    { url: 'https://assets.example/portrait.png', assetId: null },
  ];
  const rel = specs.find((s) => s.id === 'rel')!;
  rel.docs = [
    {
      id: 'd-rel',
      name: 'Main',
      blocks: [
        { id: 'r1', kind: 'paragraph', content: [t('They met at court.')] },
        img('ri', 'https://assets.example/couple.png', 'The two at court'),
      ],
    },
  ];
  rel.images = [{ url: 'https://assets.example/couple.png', assetId: 'as_couple', bytes: b.rel }];
  specs.push({
    id: 'art',
    parentId: 'mehrana',
    name: '[BSRC] Mehrana al-Khalid - Character Art',
    rows: [
      row('a', 'Reference Type', t('Character Art')),
      row('b', 'Subject', m('mehrana', 'Mehrana al-Khalid')),
      row('c', 'Visual State / Period', t('4A 300')),
    ],
    docs: [
      {
        id: 'd-art',
        name: 'Main',
        blocks: [
          img('a1', 'https://assets.example/art1.png', 'Court dress'),
          img('a2', 'https://assets.example/art2.webp', 'Travelling'),
          // The same bytes as the library's lib asset under another asset: one file.
          img('a3', 'https://assets.example/dup.png'),
          // W2b.1: an address pasted into the words, and a link to it: both become the wiki's own image.
          {
            id: 'a4',
            kind: 'paragraph',
            content: [
              t('The court dress (https://assets.example/art1.png). See '),
              { text: 'the full image', link: 'https://assets.example/art1.png' },
              t('.'),
            ],
          },
        ],
      },
    ],
    images: [
      { url: 'https://assets.example/art1.png', assetId: 'as_art1', bytes: b.art1 },
      { url: 'https://assets.example/art2.webp', assetId: 'as_art2', bytes: b.art2 },
      { url: 'https://assets.example/dup.png', assetId: 'as_dup', bytes: b.dupA },
    ],
  });
  specs.push({
    id: 'mapped',
    parentId: 'pols',
    name: '[BSRC] Ashar Maps - Map Reference',
    rows: [row('a', 'Reference Type', t('Map Reference'))],
    docs: [
      {
        id: 'd-map',
        name: 'Political',
        type: 'map',
        mapImage: { url: 'https://assets.example/map.png', assetId: 'as_map', width: 8, height: 6 },
      },
    ],
    images: [{ url: 'https://assets.example/map.png', assetId: 'as_map', bytes: b.map }],
  });
  return specs;
}

/** A mock LegendKeeper client: the governor runs the request, the transport answers with the bytes. */
function mockLk(bytes: Map<string, Buffer>, calls: string[]): LkClient {
  return {
    governor: {
      execute: async (o: { opId: string; run: (s: AbortSignal) => Promise<unknown> }) => {
        calls.push(o.opId);
        return o.run(new AbortController().signal);
      },
    },
    fetch: (url: string) => {
      const b = bytes.get(url);
      return Promise.resolve(
        b ? new Response(new Uint8Array(b), { status: 200 }) : new Response('', { status: 404 }),
      );
    },
  } as unknown as LkClient;
}

let bytes: Bytes;
let f: Built;
let dir: string;
let svc: WikiService;
let first: ImportReport;
const fetchable = new Map<string, Buffer>();

async function run(o: Partial<ImportOptions> = {}): Promise<ImportReport> {
  return runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, imageDir: dir, ...o });
}

const facts = (entity: string) =>
  svc.db
    .prepare(
      `SELECT f.property, f.value_text, f.value_entity, f.value_text AS value_enum, f.start_date, f.rulings FROM facts f
         JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.deleted = 0 ORDER BY f.property, f.id`,
    )
    .all(entity) as {
    property: string;
    value_text: string | null;
    value_entity: number | null;
    value_enum: string | null;
    start_date: string | null;
    rulings: string;
  }[];

const imageOfBlock = (doc: string, alt: string) => {
  const d = svc.entity(WIKI, doc.split('|')[0]!).documents.find((x) => x.name === doc.split('|')[1]);
  const block = svc.document(d!.uid).blocks.find((x) => x.content.type === 'image' && x.content.alt === alt);
  return block?.content as { type: 'image'; state: string; file?: string; image?: string; source?: string };
};

beforeAll(async () => {
  bytes = {
    core: await png(200, 30, 30),
    art1: await png(30, 200, 30),
    art2: await webp(120),
    rel: await png(30, 30, 200),
    map: await png(90, 90, 90),
    lib: await png(1, 2, 3),
    dupA: await png(1, 2, 3),
    fetched: await png(250, 250, 0),
  };
  f = buildFixture({ specs: specsWith(bytes) });
  f.world.library = [
    { assetId: 'as_lib1', url: 'https://assets.example/lib1.png', bytes: bytes.lib, name: 'Unused emblem' },
  ];
  // The fixture's snapshot was laid with the default library: lay it again with this one.
  f.world.snapshots.length = 0;
  f.world.manifests.clear();
  const { entryOf } = await import('./fixture.js');
  f.world.addSnapshot(
    'full',
    Date.UTC(2026, 11, 12),
    specsWith(bytes).map((s) => entryOf(f.world, s)),
  );
  dir = mkdtempSync(join(tmpdir(), 'lkb-wiki-images-'));
  svc = WikiService.open(':memory:');
  first = await run();
  fetchable.set('https://assets.example/portrait.png', bytes.fetched);
});

afterAll(() => {
  svc.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the image pass', () => {
  it('takes every image from the snapshots first and lists the one no snapshot holds', () => {
    const p = first.imagePass!;
    expect(first.failures).toEqual([]);
    // Library 1, documents 5 (mehrana, couple, art1, art2, dup), map 1, sidebar 1 (portrait).
    expect(p.listed).toMatchObject({ total: 8, library: 1, map: 1, sidebar: 1 });
    // The library asset has the same bytes as `dup`: read and converted once.
    expect(p.bytes).toEqual({ fromSnapshots: 6, fetched: 0, reused: 1 });
    // The printed summary says it plainly.
    const text = summarise(first);
    expect(text).toContain('Images: 8 listed (library 1, documents 5, maps 1, sidebars 1');
    expect(text).toContain('7 local, 1 missing, 0 refused');
    expect(text).toMatch(/authority: \d+ Unreviewed, \d+ ruled by the owner/);
    expect(text).toContain('  - missing: ');
    expect(p.local).toBe(7);
    expect(p.missing).toHaveLength(1);
    const gone = p.missing[0]!;
    expect(gone.ref).toMatch(/^url:[0-9a-f]{64}$/);
    expect(gone.asset).toBeNull();
    expect(gone.pages).toEqual(['[BSRC] Mehrana al-Khalid - Character Core']);
    expect(gone.why).toContain('the running bridge fetches it through the governor');
  });

  it('stores each file once, by the fingerprint of its WebP bytes, and keeps a WebP byte for byte', () => {
    const p = first.imagePass!;
    // Seven local images, two of them the same bytes (dup and the library's lib1): six files.
    expect(p.files.total).toBe(6);
    expect(p.files.shared).toBe(1);
    expect(p.files.webpPassthrough).toBe(1);
    const row = svc.db
      .prepare(
        'SELECT f.sha256, f.mode FROM image_sources s JOIN image_files f ON f.sha256 = s.file_sha256 WHERE s.source_sha256 = ?',
      )
      .get(sha(bytes.art2)) as { sha256: string; mode: string };
    expect(row).toEqual({ sha256: sha(bytes.art2), mode: 'webp_passthrough' });
    expect(readFileSync(join(dir, relativePathOf(row.sha256)))).toEqual(bytes.art2);
    // A PNG became a WebP (its file is named by the WebP's fingerprint, not the PNG's).
    const conv = svc.db
      .prepare('SELECT file_sha256 FROM image_sources WHERE source_sha256 = ?')
      .get(sha(bytes.core)) as { file_sha256: string };
    const file = readFileSync(join(dir, relativePathOf(conv.file_sha256)));
    expect(file.subarray(8, 12).toString('latin1')).toBe('WEBP');
    expect(sha(file)).toBe(conv.file_sha256);
  });

  it('points each image block at its local file and image entity, with no LegendKeeper address', () => {
    const b = imageOfBlock('Mehrana al-Khalid|Character Art', 'Court dress');
    expect(b.state).toBe('local');
    expect(b.file).toMatch(/^[0-9a-f]{64}$/);
    expect(b.image).toMatch(/^e_/);
    expect(b.source).toBeUndefined();
    expect(JSON.stringify(b)).not.toContain('assets.example');
  });

  it('makes Character Art depict its entity, with the period read from “Visual State / Period”', () => {
    const b = imageOfBlock('Mehrana al-Khalid|Character Art', 'Court dress');
    const fs = facts(b.image!);
    const mehrana = svc.entity(WIKI, 'Mehrana al-Khalid');
    const id = (svc.db.prepare('SELECT id FROM entities WHERE uid = ?').get(mehrana.uid) as { id: number })
      .id;
    expect(fs.find((x) => x.property === 'depicts')?.value_entity).toBe(id);
    expect(fs.find((x) => x.property === 'authority')?.value_enum).toBe('unreviewed');
    const period = fs.find((x) => x.property === 'period')!;
    expect(period.value_text).toBe('4A 300');
    expect(JSON.parse(period.start_date!)).toMatchObject({ kind: 'year' });
    expect(first.imagePass!.period).toMatchObject({ images: 3, dated: 3 });
  });

  it('makes relationship art depict the relationship and both participants', () => {
    const b = imageOfBlock('Mehrana al-Khalid & Tarek Voss|Relationship', 'The two at court');
    const depicted = facts(b.image!)
      .filter((x) => x.property === 'depicts')
      .map(
        (x) =>
          (
            svc.db.prepare('SELECT display_name FROM entities WHERE id = ?').get(x.value_entity) as {
              display_name: string;
            }
          ).display_name,
      )
      .sort();
    expect(depicted).toEqual(['Mehrana al-Khalid', 'Mehrana al-Khalid & Tarek Voss', 'Tarek Voss']);
  });

  it('brings in the library’s unused asset and the map’s base image, and records them without addresses', () => {
    const rows = svc.db.prepare('SELECT lk_ref, origins, state FROM image_lk ORDER BY lk_ref').all() as {
      lk_ref: string;
      origins: string;
      state: string;
    }[];
    expect(rows.find((r) => r.lk_ref === 'asset:as_lib1')).toMatchObject({
      origins: '["library"]',
      state: 'local',
    });
    expect(rows.find((r) => r.lk_ref === 'asset:as_map')).toMatchObject({
      origins: '["map"]',
      state: 'local',
    });
    expect(JSON.stringify(rows)).not.toContain('assets.example');
    const lib = svc.db
      .prepare(
        "SELECT e.display_name FROM image_lk l JOIN entities e ON e.id = l.entity_id WHERE l.lk_ref = 'asset:as_lib1'",
      )
      .get() as { display_name: string };
    // The library asset shares its bytes with `dup` on the art page: one entity, named by the library.
    expect(lib.display_name).toBe('Unused emblem');
  });

  it('is unclean while an image is missing, and lists it', () => {
    const r = completenessReport(svc.db, WIKI, dir, { hosts: HOSTS });
    expect(r.clean).toBe(false);
    expect(r.assets.missing).toHaveLength(1);
    expect(r.verdict).toMatch(/^Not clean: 1 LegendKeeper images are not held locally/);
    expect(r.blocks.awaiting).toEqual([]);
    expect(r.addresses.current).toEqual([]);
  });

  it('fetches an image no snapshot holds through the governor, and the report is then clean', async () => {
    const calls: string[] = [];
    const lk = mockLk(fetchable, calls);
    const r = await run({
      fetchImage: async (url) =>
        (await downloadAsset(lk, url, { hosts: HOSTS, priority: 'P4', opId: 'snapshot.image' })).bytes,
    });
    expect(calls).toEqual(['snapshot.image']);
    expect(r.imagePass!.bytes).toEqual({ fromSnapshots: 0, fetched: 1, reused: 7 });
    expect(r.imagePass!.missing).toEqual([]);
    const c = completenessReport(svc.db, WIKI, dir, { hosts: HOSTS });
    expect(c.verdict).toMatch(/^Clean: all 8 LegendKeeper images are held locally/);
    expect(c.clean).toBe(true);
  });

  it('rewrites a held image’s address in the words to the wiki’s own, keeping the words (W2b.1)', () => {
    const d = svc.entity(WIKI, 'Mehrana al-Khalid').documents.find((x) => x.name === 'Character Art')!;
    const para = svc.document(d.uid).blocks.find((x) => JSON.stringify(x.content).includes('court dress ('))!;
    const json = JSON.stringify(para.content);
    expect(json).not.toContain('assets.example');
    const file = imageOfBlock('Mehrana al-Khalid|Character Art', 'Court dress').file!;
    const local = `/wiki-images/${relativePathOf(file)}`;
    expect(json).toContain(`The court dress (${local}). See `);
    expect(json).toContain(`"text":"the full image"`);
    expect(json).toContain(`"href":"${local}"`);
    expect(first.content.proseAddresses).toBe(2);
  });

  it('the shadow comparison reads LegendKeeper’s addresses as the import rewrote them, and counts the pages (W2b.2)', async () => {
    const sh = await shadowCompare(svc, f.world, PROJECT, WIKI);
    expect(sh.differing).toEqual([]);
    expect(sh.pages.matchedByAddressRewrite).toBe(1);
    expect(summariseShadow(sh)).toContain('1 of the matching pages match once LegendKeeper');
  });

  it('reads no bytes and converts nothing on a re-run with nothing new', async () => {
    const r = await run();
    expect(r.imagePass!.bytes).toEqual({ fromSnapshots: 0, fetched: 0, reused: 8 });
    expect(r.imagePass!.files.written).toBe(0);
    expect(r.imagePass!.entities).toMatchObject({ created: 0, updated: 0, unchanged: 7 });
  });

  it('is unclean when a held file goes missing from disk', () => {
    const b = imageOfBlock('Mehrana al-Khalid|Character Art', 'Travelling');
    const p = join(dir, relativePathOf(b.file!));
    const keep = readFileSync(p);
    rmSync(p);
    const r = completenessReport(svc.db, WIKI, dir, { hosts: HOSTS });
    expect(r.clean).toBe(false);
    expect(r.blocks.broken).toEqual([expect.objectContaining({ file: b.file, problem: 'missing' })]);
    expect(r.files.missing).toEqual([b.file]);
    writeFileSync(p, keep);
    expect(existsSync(p)).toBe(true);
    expect(completenessReport(svc.db, WIKI, dir, { hosts: HOSTS }).clean).toBe(true);
  });

  it('applies an owner’s explicit approval, and only to the collection it names', async () => {
    const rulings: OwnerRuling[] = [
      {
        kind: 'image_authority',
        key: 'mehrana-court-art',
        words: 'The court-dress art is the reference for Mehrana.',
        decidedOn: '2026-12-12',
        depicts: 'Mehrana al-Khalid',
        assets: ['as_art1'],
        authority: 'approved_reference',
      },
    ];
    const r = await run({ rulings });
    expect(r.imagePass!.authority.rulingsUsed).toEqual(['mehrana-court-art']);
    const court = facts(imageOfBlock('Mehrana al-Khalid|Character Art', 'Court dress').image!);
    const auth = court.find((x) => x.property === 'authority')!;
    expect(auth.value_enum).toBe('approved_reference');
    expect(JSON.parse(auth.rulings)).toHaveLength(1);
    const travel = facts(imageOfBlock('Mehrana al-Khalid|Character Art', 'Travelling').image!);
    expect(travel.find((x) => x.property === 'authority')?.value_enum).toBe('unreviewed');
    // The ruling is a record, with the owner's words.
    expect(
      svc.db
        .prepare('SELECT words, decided_on FROM rulings WHERE uid = ?')
        .get((JSON.parse(auth.rulings) as string[])[0]),
    ).toEqual({ words: 'The court-dress art is the reference for Mehrana.', decided_on: '2026-12-12' });
  });

  it('applies a page-type ruling to every image on its pages, a per-entity ruling beating it (W2b.1)', async () => {
    const rulings: OwnerRuling[] = [
      {
        kind: 'image_authority',
        key: 'authoritative-character-art',
        words: 'Images on an Authoritative Character Art page are approved references.',
        decidedOn: '2026-12-12',
        pageType: { referenceType: 'character art', lifecycle: 'Authoritative' },
        authority: 'approved_reference',
      },
      {
        kind: 'image_authority',
        key: 'working-character-art',
        words: 'Images on a Working Character Art page are mood.',
        decidedOn: '2026-12-12',
        pageType: { referenceType: 'Character Art', lifecycle: 'Working' },
        authority: 'mood',
      },
      {
        kind: 'image_authority',
        key: 'mehrana-travelling',
        words: 'The travelling art is an alternative.',
        decidedOn: '2026-12-01',
        depicts: 'Mehrana al-Khalid',
        assets: ['as_art2'],
        authority: 'alternative',
      },
    ];
    const r = await run({ rulings });
    const auth = (alt: string | undefined) =>
      facts(imageOfBlock('Mehrana al-Khalid|Character Art', alt as string).image!).find(
        (x) => x.property === 'authority',
      )!;
    // The court dress keeps the earlier per-entity ruling (recorded by the test before); the travelling art takes the
    // per-entity one, though it is older than the page-type ruling; the third image takes the page-type ruling.
    expect(auth('Court dress').value_enum).toBe('approved_reference');
    expect(auth('Travelling').value_enum).toBe('alternative');
    const third = auth(undefined);
    expect(third.value_enum).toBe('approved_reference');
    const ru = svc.db
      .prepare('SELECT words FROM rulings WHERE uid = ?')
      .get((JSON.parse(third.rulings) as string[])[0]) as { words: string };
    expect(ru.words).toBe('Images on an Authoritative Character Art page are approved references.');
    // Images on any other page stay Unreviewed.
    expect(r.imagePass!.authority).toMatchObject({ ruled: 3, unreviewed: 4 });
    const by = Object.fromEntries(r.imagePass!.authority.byRuling.map((x) => [x.key, x]));
    expect(by['authoritative-character-art']).toEqual({
      key: 'authoritative-character-art',
      form: 'page_type',
      pages: 1,
      covers: 3,
      decides: 1,
    });
    expect(by['working-character-art']).toMatchObject({ pages: 0, covers: 0, decides: 0 });
    expect(by['mehrana-travelling']).toMatchObject({ form: 'entity', pages: null, covers: 1, decides: 1 });
    expect(by['mehrana-court-art']).toMatchObject({ covers: 1, decides: 1 });
    expect(r.warnings.some((w) => w.includes('working-character-art'))).toBe(true);
    expect(summarise(r)).toMatch(
      /ruling authoritative-character-art \(page type, 1 pages\): covers 3 images, decides 1/,
    );
    // The ruling's scope is the pages' entities.
    const scope = svc.db
      .prepare(
        `SELECT e.uid FROM ruling_scope s JOIN rulings r ON r.id = s.ruling_id JOIN entities e ON e.id = s.item_id
          WHERE r.uid = ? AND s.item_kind = 'entity'`,
      )
      .all((JSON.parse(third.rulings) as string[])[0]) as { uid: string }[];
    expect(scope.map((x) => x.uid)).toEqual([svc.entity(WIKI, 'Mehrana al-Khalid').uid]);
  });
});

describe('the shadow sync brings in an image a change snapshot adds (WIKI_SHADOW_SYNC)', () => {
  it('re-imports the page with the new image held locally, fetched through the governor', async () => {
    const { ShadowSync } = await import('../../../src/wiki/import/sync.js');
    const { entryOf, PROJECT } = await import('./fixture.js');
    const g = buildFixture();
    const wiki = WikiService.open(':memory:');
    const where = mkdtempSync(join(tmpdir(), 'lkb-wiki-images-'));
    try {
      await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: where });
      const before = (wiki.db.prepare('SELECT COUNT(*) AS n FROM images').get() as { n: number }).n;
      const added = await png(10, 140, 220);
      const bio = { ...g.specs.get('bio')! };
      bio.docs = [
        {
          id: 'd-bio',
          name: 'Main',
          blocks: [
            { id: 'b1', kind: 'paragraph', content: [t('Mehrana in later life.')] },
            img('bi', 'https://assets.example/later.png', 'Later life'),
          ],
        },
      ];
      // A change snapshot does not download images: the bytes come through the (mock) governor.
      bio.images = [{ url: 'https://assets.example/later.png', assetId: 'as_later' }];
      g.world.addSnapshot('change', Date.UTC(2026, 11, 12, 5), [entryOf(g.world, bio)]);
      const calls: string[] = [];
      const lk = mockLk(new Map([['https://assets.example/later.png', added]]), calls);
      const sync = new ShadowSync({
        wiki: () => wiki,
        bridge: () => new BridgeReader(g.db),
        source: () => g.world,
        slugOf: () => WIKI,
        images: () => ({
          imageDir: where,
          fetchImage: async (url) =>
            (await downloadAsset(lk, url, { hosts: HOSTS, priority: 'P4', opId: 'snapshot.image' })).bytes,
        }),
      });
      sync.afterChange(PROJECT, ['bio']);
      await sync.idle();
      const r = sync.recent()[0]!;
      expect(r.failures).toEqual([]);
      expect(calls).toEqual(['snapshot.image']);
      expect(r.imagePass!.bytes.fetched).toBe(1);
      expect((wiki.db.prepare('SELECT COUNT(*) AS n FROM images').get() as { n: number }).n).toBe(before + 1);
      const doc = wiki.entity(WIKI, 'Mehrana al-Khalid').documents.find((d) => d.name === 'Biography')!;
      const block = wiki.document(doc.uid).blocks.find((b) => b.content.type === 'image')!.content as {
        state: string;
        file: string;
      };
      expect(block.state).toBe('local');
      expect(existsSync(join(where, relativePathOf(block.file)))).toBe(true);
    } finally {
      wiki.close();
      rmSync(where, { recursive: true, force: true });
    }
  });
});

describe('an image ruling names one entity or one class of pages (W2b.1)', () => {
  it('takes either form, and refuses both or neither', async () => {
    const { rulingSchema } = await import('../../../src/wiki/import/rulings.js');
    const base = {
      kind: 'image_authority',
      key: 'k',
      words: 'w',
      decidedOn: '2026-12-12',
      authority: 'approved_reference',
    };
    const pageType = { referenceType: 'Character Art', lifecycle: 'Authoritative' };
    expect(rulingSchema.safeParse({ ...base, depicts: 'Mehrana al-Khalid' }).success).toBe(true);
    expect(rulingSchema.safeParse({ ...base, pageType }).success).toBe(true);
    expect(rulingSchema.safeParse({ ...base, depicts: 'Mehrana al-Khalid', pageType }).success).toBe(false);
    expect(rulingSchema.safeParse(base).success).toBe(false);
    expect(
      rulingSchema.safeParse({ ...base, pageType: { referenceType: 'Character Art', lifecycle: 'Canon' } })
        .success,
    ).toBe(false);
  });
});

describe('the owner fetches the missing images without waiting for a snapshot (W2b.1)', () => {
  it('re-imports in the running bridge and fetches every missing image through the governor', async () => {
    const { ShadowSync } = await import('../../../src/wiki/import/sync.js');
    const { PROJECT } = await import('./fixture.js');
    const g = buildFixture({ specs: specsWith(bytes) });
    const wiki = WikiService.open(':memory:');
    const where = mkdtempSync(join(tmpdir(), 'lkb-wiki-images-'));
    try {
      // The owner's import: the sidebar portrait and the library's emblem are in no snapshot, so they are missing.
      const r0 = await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: WIKI, imageDir: where });
      expect(r0.imagePass!.missing).toHaveLength(2);
      const calls: string[] = [];
      const lk = mockLk(
        new Map([
          ['https://assets.example/portrait.png', bytes.fetched],
          ['https://assets.example/lib1.png', bytes.lib],
        ]),
        calls,
      );
      const sync = new ShadowSync({
        wiki: () => wiki,
        bridge: () => new BridgeReader(g.db),
        source: () => g.world,
        slugOf: () => WIKI,
        images: () => ({
          imageDir: where,
          fetchImage: async (url) =>
            (await downloadAsset(lk, url, { hosts: HOSTS, priority: 'P4', opId: 'snapshot.image' })).bytes,
        }),
      });
      expect(sync.fetchMissingImages(PROJECT)).toBe(true);
      await sync.idle();
      const r = sync.recent()[0]!;
      expect(r.failures).toEqual([]);
      expect(calls).toEqual(['snapshot.image', 'snapshot.image']);
      expect(r.imagePass!.bytes.fetched).toBe(2);
      expect(r.imagePass!.missing).toEqual([]);
      expect(completenessReport(wiki.db, WIKI, where, { hosts: HOSTS }).clean).toBe(true);
    } finally {
      wiki.close();
      rmSync(where, { recursive: true, force: true });
    }
  });

  it('refuses before the first import', async () => {
    const { ShadowSync } = await import('../../../src/wiki/import/sync.js');
    const g = buildFixture();
    const wiki = WikiService.open(':memory:');
    const sync = new ShadowSync({
      wiki: () => wiki,
      bridge: () => new BridgeReader(g.db),
      source: () => g.world,
      slugOf: () => WIKI,
      images: () => ({ imageDir: '/nowhere' }),
    });
    expect(sync.fetchMissingImages('p')).toBe(false);
    wiki.close();
  });
});

describe('a LegendKeeper address in the words (W2b.1)', () => {
  it('is rewritten only where the image is held, with trailing punctuation kept outside it', async () => {
    const { rewriteAddresses, newStats } = await import('../../../src/wiki/import/blocks.js');
    const sha = 'a'.repeat(64);
    const localOf = (u: string) =>
      u === 'https://assets.example/x.png' ? { file: sha, image: 'e_x' } : null;
    const stats = newStats();
    const b = {
      key: 'b1',
      parts: [],
      content: {
        type: 'paragraph',
        inline: [
          {
            type: 'text',
            text: 'Held: https://assets.example/x.png, not held: https://assets.example/y.png.',
          },
        ],
      },
    } as never;
    const out = rewriteAddresses(b, localOf, stats) as unknown as { content: unknown };
    expect(JSON.stringify(out.content)).toContain(
      `Held: /wiki-images/aa/aa/${sha}.webp, not held: https://assets.example/y.png.`,
    );
    expect(stats.proseAddresses).toBe(1);
    // An image block's own source (awaiting download) is state, not words.
    const img = {
      key: 'i',
      parts: [],
      content: { type: 'image', source: 'https://assets.example/x.png' },
    } as never;
    expect(rewriteAddresses(img, localOf, stats)).toBe(img);
  });
});
