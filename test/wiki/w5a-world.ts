/**
 * W5a's imported fixture world with images: the fixture's tree (test/wiki/import/fixture.ts) with Mehrana's core image,
 * a Character Art page of two images (period 4A 300), relationship art depicting Mehrana and Tarek, and one library
 * asset; imported as the live wiki was, then given the image type as it stood before W5a (its outfit text), so a pass
 * of W5a runs on the data the live wiki holds. Fixtures only: nothing live is touched.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { runImport } from '../../src/wiki/import/importer.js';
import type { ImportReport } from '../../src/wiki/import/report.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenWiki } from './frozen/worlds.js';
import { buildFixture, entryOf, pageSpecs, type Built, type PageSpec } from './import/fixture.js';

export const WIKI = 'arkona';

/** The image type as W2b defined it (before W5a: outfit was text, authority not single). */
export const IMAGE_BEFORE_W5A = {
  label: 'Image',
  fields: [
    { key: 'depicts', label: 'Depicts', value: 'entity' },
    {
      key: 'authority',
      label: 'Authority',
      value: 'enum',
      values: ['approved_reference', 'alternative', 'mood', 'retired', 'unreviewed'],
    },
    { key: 'outfit', label: 'Outfit', value: 'text' },
    { key: 'period', label: 'Period or form', value: 'text' },
  ],
};

const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const m = (resourceId: string, text?: string) => ({ mention: { resourceId, ...(text ? { text } : {}) } });
const img = (id: string, url: string, alt?: string) => ({ id, kind: 'image', url, ...(alt ? { alt } : {}) });

export const png = (r: number, g: number, b: number, width = 8, height = 6) =>
  sharp({ create: { width, height, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();

interface Bytes {
  core: Buffer;
  art1: Buffer;
  art2: Buffer;
  rel: Buffer;
  lib: Buffer;
}

function specsWith(b: Bytes): PageSpec[] {
  const specs = pageSpecs();
  const core = specs.find((s) => s.id === 'core')!;
  core.images = [{ url: 'https://assets.example/mehrana.png', assetId: 'as_mehrana', bytes: b.core }];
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
          img('a2', 'https://assets.example/art2.png', 'Travelling'),
        ],
      },
    ],
    images: [
      { url: 'https://assets.example/art1.png', assetId: 'as_art1', bytes: b.art1 },
      { url: 'https://assets.example/art2.png', assetId: 'as_art2', bytes: b.art2 },
    ],
  });
  return specs;
}

export interface ImageWorld {
  readonly f: Built;
  readonly svc: WikiService;
  readonly dir: string;
  /** The image entity's uid for a LegendKeeper asset id. */
  imageOf(assetId: string): string;
  /** An entity's uid by its name. */
  uidOf(name: string): string;
  close(): void;
}

/** The image world's bridge side: the fixture's tree with the images above, laid as one full snapshot. */
async function imageFixture(): Promise<Built> {
  const bytes: Bytes = {
    core: await png(200, 30, 30),
    art1: await png(30, 200, 30),
    art2: await png(30, 30, 200),
    rel: await png(120, 120, 30),
    lib: await png(1, 2, 3),
  };
  const f = buildFixture({ specs: specsWith(bytes) });
  f.world.library = [
    { assetId: 'as_lib1', url: 'https://assets.example/lib1.png', bytes: bytes.lib, name: 'Unused emblem' },
  ];
  f.world.snapshots.length = 0;
  f.world.manifests.clear();
  f.world.addSnapshot(
    'full',
    Date.UTC(2026, 11, 12),
    specsWith(bytes).map((s) => entryOf(f.world, s)),
  );
  return f;
}

/**
 * W7a.1 (ADR 0145): the import that made the frozen `images` world (test/wiki/frozen/freeze.ts), kept for the
 * generator only.
 */
export async function importedImageWorld(): Promise<{ svc: WikiService; dir: string; report: ImportReport }> {
  const f = await imageFixture();
  const dir = mkdtempSync(join(tmpdir(), 'lkb-w5a-'));
  const svc = WikiService.open(':memory:');
  const report = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, imageDir: dir });
  if (report.failures.length) throw new Error(`import failed: ${JSON.stringify(report.failures)}`);
  return { svc, dir, report };
}

/**
 * The image world: the frozen `images` world (W7a.1, ADR 0145) with its image files in a new directory, then given
 * the image type as it stood before W5a. `f` is the bridge's side it was imported from (W5a's LegendKeeper outfits pass
 * reads it).
 */
export async function imageWorld(): Promise<ImageWorld> {
  const f = await imageFixture();
  const dir = mkdtempSync(join(tmpdir(), 'lkb-w5a-'));
  const svc = frozenWiki('images', { imageDir: dir });
  // As the live wiki stood before W5a: the image type's outfit was text.
  const w = svc.wiki(WIKI).id;
  svc.store.defineType(w, 'image', IMAGE_BEFORE_W5A, true);
  svc.db.prepare("DELETE FROM types WHERE wiki_id = ? AND key = 'outfit'").run(w);
  return {
    f,
    svc,
    dir,
    imageOf: (assetId) => {
      const row = svc.db
        .prepare<[string], { uid: string }>(
          'SELECT e.uid FROM image_lk k JOIN entities e ON e.id = k.entity_id WHERE k.lk_ref = ?',
        )
        .get(`asset:${assetId}`);
      if (!row) throw new Error(`no image for ${assetId}`);
      return row.uid;
    },
    uidOf: (name) => svc.entity(WIKI, name).uid,
    close: () => {
      svc.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
