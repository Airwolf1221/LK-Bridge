/**
 * W5a.2 (ADR 0134): the gallery's budgets, at the 95th percentile, on a copy of the fixture world at three times
 * Arkona's estimated size, given images at three times Arkona's count (406 page images and 384 library assets), one
 * character depicted by 200 of them:
 *
 * - an entity's gallery data, 200 images: under 100 ms;
 * - a Gallery page of 100 images, filtered (the Unreviewed queue, and by period): under 150 ms;
 * - a bulk change to 200 images (one owner revision, the live checks on): under 5 s;
 * - a 4K image's first thumbnail (320 px): under 500 ms;
 * - an import batch's revision, 200 images, conversion excluded: under 10 s.
 *
 * The world is copied first, so the budget files after this one find it as it was. Each bulk change is rolled back.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bulkChange, entityGallery, galleryList } from '../../../src/wiki/gallery-page.js';
import { ArtImports, DEFAULT_ART_LIMITS } from '../../../src/wiki/images/art-import.js';
import { defineGalleryTypes } from '../../../src/wiki/outfits.js';
import { relativePathOf } from '../../../src/wiki/images/store.js';
import { Thumbnails } from '../../../src/wiki/images/thumbs.js';
import { readDate } from '../../../src/wiki/reader.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${source}.sample.json`, 'utf8')) as { characters: string[] };
const WIKI = 'arkona';
const IMPORTER = { author: 'importer' };
/** Three times Arkona's count. */
const PAGE_IMAGES = 406;
const LIBRARY = 384;
const ON_ONE = 200;
const AUTHORITIES = ['approved_reference', 'alternative', 'mood', 'unreviewed', 'retired'] as const;
const rnd = uniform(5_202);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let dir: string;
let w: WikiService;
let star: string;
const images: string[] = [];
const onStar: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-w5a-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  const wikiId = w.wiki(WIKI).id;
  // The generated world has its own types: the gallery's are defined as W5a's start-up pass defines them.
  defineGalleryTypes(w);
  star = S.characters[0]!;
  // Outfits, then the images: authority, what they depict, an outfit for some, a period (dated or words) for some.
  const outfits = w.edit(
    WIKI,
    IMPORTER,
    Array.from({ length: 40 }, (_, i) => ({
      op: 'create_entity',
      ref: `$o${i}`,
      type: 'outfit',
      name: `Outfit ${i}`,
    })),
  ).refs;
  const outfitUids = Object.values(outfits);
  const file = w.db.prepare(
    "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, 200000, 1600, 1200, 'converted', 0)",
  );
  const insert = w.db.prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)');
  const total = PAGE_IMAGES + LIBRARY;
  for (let start = 0; start < total; start += 100) {
    const ops: unknown[] = [];
    for (let i = start; i < Math.min(total, start + 100); i++) {
      const ref = `$i${i}`;
      ops.push({ op: 'create_entity', ref, type: 'image', name: `Image ${i}`, distinct: true });
      ops.push({ op: 'set_fact', subject: ref, property: 'authority', value: { enum: pick(AUTHORITIES) } });
      // The first 200 page images depict the one character; the rest of the page images someone else; the library none.
      if (i < ON_ONE)
        ops.push({ op: 'set_fact', subject: ref, property: 'depicts', value: { entity: star } });
      else if (i < PAGE_IMAGES)
        ops.push({
          op: 'set_fact',
          subject: ref,
          property: 'depicts',
          value: { entity: pick(S.characters) },
        });
      if (rnd() < 0.5)
        ops.push({ op: 'set_fact', subject: ref, property: 'outfit', value: { entity: pick(outfitUids) } });
      const r = rnd();
      if (r < 0.3) {
        const year = 280 + Math.floor(rnd() * 60);
        const date = readDate(w, WIKI, `4A ${year}`).spec;
        ops.push({
          op: 'set_fact',
          subject: ref,
          property: 'period',
          value: { text: `4A ${year}` },
          start: date,
          end: date,
        });
      } else if (r < 0.5)
        ops.push({
          op: 'set_fact',
          subject: ref,
          property: 'period',
          value: { text: pick(['youth', 'court years', 'exile']) },
        });
    }
    const made = w.edit(WIKI, IMPORTER, ops).refs;
    w.db.transaction(() => {
      for (const [ref, uid] of Object.entries(made)) {
        const id = w.store.entity(uid).id;
        const sha = createHash('sha256').update(uid).digest('hex');
        file.run(sha);
        insert.run(id, wikiId, sha);
        images.push(uid);
        if (Number(ref.slice(2)) < ON_ONE) onStar.push(uid);
      }
    })();
  }
  expect(images.length).toBe(total);
  expect(onStar.length).toBe(ON_ONE);
});
afterAll(() => {
  w.close();
  rmSync(dir, { recursive: true, force: true });
  summarise('Wiki performance budgets (W5a.2: the gallery)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

describe('the gallery (W5a.2)', () => {
  it('an entity’s gallery data, 200 images: under 100 ms', () => {
    const q = w.asOfRange(WIKI, readDate(w, WIKI, '4A 300').spec);
    let total = 0;
    const xs = sample(100, (i) => {
      const g = entityGallery(w, WIKI, star, i % 2 ? q : null, { retired: i % 3 === 0 });
      total = g.total;
    });
    expect(total).toBe(ON_ONE);
    budget('W5a.2 an entity’s gallery data (200 images)', xs, 100);
  });

  it('a Gallery page of 100 images, filtered: under 150 ms', () => {
    let n = 0;
    const queue = sample(100, () => {
      n = galleryList(w, WIKI, {}, { limit: 100 }, null).images.length;
    });
    expect(n).toBe(100);
    budget('W5a.2 a Gallery page, the Unreviewed queue (100 images)', queue, 150);
    const byPeriod = sample(100, () => {
      galleryList(w, WIKI, { period: '4A', authority: 'all' }, { limit: 100 }, null);
    });
    budget('W5a.2 a Gallery page, by period (100 images)', byPeriod, 150);
    const unidentified = sample(50, () => {
      galleryList(w, WIKI, { unidentified: true }, { limit: 100 }, null);
    });
    budget('W5a.2 a Gallery page, unidentified (100 images)', unidentified, 150);
  });

  it('a bulk change to 200 images, one owner revision: under 5 s', () => {
    const xs = sample(
      6,
      (i) => {
        w.db.exec('BEGIN');
        try {
          const r = bulkChange(w, WIKI, {
            images: onStar,
            authority: i % 2 ? 'approved_reference' : 'mood',
            period: { add: 'the perf period' },
          });
          expect(r.revision).not.toBeNull();
        } finally {
          w.db.exec('ROLLBACK');
        }
      },
      1,
    );
    budget('W5a.2 a bulk change to 200 images', xs, 5_000);
  });

  it('a 4K image’s first thumbnail: under 500 ms', async () => {
    const thumbsDir = join(dir, 'thumbs-test');
    const xs: number[] = [];
    for (let i = 0; i < 8; i++) {
      // A 4K picture with detail (noise over a gradient), stored as the pipeline stores it: WebP at quality 90.
      const noise = Buffer.alloc(3840 * 2160 * 3);
      for (let k = 0; k < noise.length; k++) noise[k] = (k * 7 + i * 13 + ((k / 3840) | 0)) & 0xff;
      const webp = await sharp(noise, { raw: { width: 3840, height: 2160, channels: 3 } })
        .webp({ quality: 90 })
        .toBuffer();
      const sha = createHash('sha256').update(webp).digest('hex');
      const p = join(thumbsDir, relativePathOf(sha));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, webp);
      const t = new Thumbnails({ dir: thumbsDir, concurrency: () => 2 });
      const start = performance.now();
      expect(await t.ensure(sha, 320)).toBe(true);
      if (i > 0) xs.push(performance.now() - start);
    }
    budget('W5a.2 a 4K image’s first thumbnail', xs, 500);
  });

  it('an import batch’s revision, 200 images, conversion excluded: under 10 s', async () => {
    const up = join(dir, 'uploads');
    const imageDir = join(dir, 'images');
    const jobs: Promise<unknown>[] = [];
    const art = new ArtImports({
      uploadDir: up,
      imageDir,
      concurrency: () => 2,
      limits: () => ({ ...DEFAULT_ART_LIMITS, maxEntries: 500 }),
      track: (_l, p) => jobs.push(p),
    });
    const xs: number[] = [];
    for (let run = 0; run < 3; run++) {
      let upload: string | undefined;
      for (let i = 0; i < 200; i++) {
        const bytes = await sharp({
          create: {
            width: 8 + (i % 40),
            height: 6 + Math.floor(i / 40) + run * 10,
            channels: 3,
            background: { r: (i * 37) & 255, g: (i * 11 + run * 50) & 255, b: (i * 5) & 255 },
          },
        })
          .png()
          .toBuffer();
        upload = (await art.receive(upload, `art_${run}_${i}.png`, Readable.from([bytes]))).upload;
      }
      const { batch } = await art.start(w, WIKI, upload!, { depicts: [star], authority: 'unreviewed' });
      await Promise.all(jobs);
      jobs.length = 0;
      const s = art.status(w, WIKI, batch);
      expect(s.state, JSON.stringify(s.report?.error ?? s)).toBe('done');
      expect(s.report!.created.length).toBe(200);
      xs.push(s.report!.recordMs!);
      console.log(
        `  batch ${run + 1}: ${s.report!.created.length} images, revision ${s.report!.recordMs} ms, conversion ${s.report!.convertMs} ms, all ${s.report!.ms} ms`,
      );
    }
    budget('W5a.2 an import batch’s revision (200 images, conversion excluded)', xs, 10_000);
  });
});
