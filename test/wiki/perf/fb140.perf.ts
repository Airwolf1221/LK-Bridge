/**
 * FB-140 (ADR 0162): where an image is used, at the 95th percentile, on a copy of the fixture world at three times
 * Arkona's estimated size, given 800 images, 400 of them placed in documents across the world (and 400 more blocks of
 * prose beside them), 100 the main portrait of a character:
 *
 * - the uses of 50 images at once (image blocks by image and by file, facts, links, notes, maps, mentions, collections
 *   and lanes; migration 0051's indexes, never a scan of every block): under 100 ms;
 * - the owner's dialog for 50 images (the uses, their authority, sizes and LegendKeeper origin): under 200 ms.
 *
 * The world is copied first, so the budget files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { binPreview, imageUses, imagesOf } from '../../../src/wiki/images/bin.js';
import { defineGalleryTypes } from '../../../src/wiki/outfits.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${source}.sample.json`, 'utf8')) as { characters: string[] };
const WIKI = 'arkona';
const IMPORTER = { author: 'importer' };
const IMAGES = 800;
const PLACED = 400;
const PORTRAITS = 100;
const rnd = uniform(14_001);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let dir: string;
let w: WikiService;
const placed: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-fb140-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: false });
  const wikiId = w.wiki(WIKI).id;
  defineGalleryTypes(w);
  const docs = w.db
    .prepare<[number], { uid: string }>(
      "SELECT uid FROM documents WHERE wiki_id = ? AND kind = 'entity' AND deleted = 0 ORDER BY id",
    )
    .all(wikiId)
    .map((d) => d.uid);
  const file = w.db.prepare(
    "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, 200000, 1600, 1200, 'converted', 0)",
  );
  const insert = w.db.prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)');
  const all: { uid: string; sha: string }[] = [];
  for (let start = 0; start < IMAGES; start += 100) {
    const ops: unknown[] = [];
    for (let i = start; i < start + 100; i++)
      ops.push({ op: 'create_entity', ref: `$i${i}`, type: 'image', name: `Image ${i}`, distinct: true });
    const made = w.edit(WIKI, IMPORTER, ops).refs;
    w.db.transaction(() => {
      for (const uid of Object.values(made)) {
        const sha = createHash('sha256').update(uid).digest('hex');
        file.run(sha);
        insert.run(w.store.entity(uid).id, wikiId, sha);
        all.push({ uid, sha });
      }
    })();
  }
  // Placed in documents across the world, each with a paragraph beside it; the first hundred a character's portrait.
  for (let start = 0; start < PLACED; start += 50) {
    const ops: unknown[] = [];
    for (let i = start; i < start + 50; i++) {
      const img = all[i]!;
      const doc = pick(docs);
      ops.push({
        op: 'insert_block',
        document: doc,
        content: { type: 'image', state: 'local', file: img.sha, image: img.uid },
      });
      ops.push({
        op: 'insert_block',
        document: doc,
        content: { type: 'paragraph', content: [{ type: 'text', text: `A caption for image ${i}.` }] },
      });
      if (i < PORTRAITS) {
        const who = pick(S.characters);
        ops.push({ op: 'set_fact', subject: img.uid, property: 'depicts', value: { entity: who } });
        ops.push({
          op: 'set_fact',
          subject: img.uid,
          property: 'authority',
          value: { enum: 'approved_reference' },
        });
        ops.push({ op: 'set_fact', subject: who, property: 'main_portrait', value: { entity: img.uid } });
      }
      placed.push(img.uid);
    }
    w.edit(WIKI, IMPORTER, ops);
  }
  expect(placed).toHaveLength(PLACED);
});

afterAll(() => {
  w.close();
  rmSync(dir, { recursive: true, force: true });
  summarise('Wiki performance budgets (FB-140: where an image is used)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
};

describe('where an image is used (FB-140)', () => {
  it('the uses of 50 images at once: under 100 ms', () => {
    const wikiId = w.wiki(WIKI).id;
    let found = 0;
    const xs = sample(60, (i) => {
      const fifty = Array.from({ length: 50 }, (_, k) => placed[(Math.abs(i) * 7 + k * 3) % PLACED]!);
      const imgs = imagesOf(w, wikiId, fifty);
      found = [...imageUses(w.db, wikiId, imgs).values()].reduce((n, u) => n + u.length, 0);
    });
    expect(found).toBeGreaterThanOrEqual(50);
    budget('FB-140 the uses of 50 images', xs, 100);
  });

  it('the owner’s dialog for 50 images: under 200 ms', () => {
    const xs = sample(30, (i) => {
      const fifty = Array.from({ length: 50 }, (_, k) => placed[(Math.abs(i) * 11 + k) % PLACED]!);
      const p = binPreview(w, WIKI, fifty);
      expect(p.images).toHaveLength(50);
    });
    budget('FB-140 the dialog for 50 images', xs, 200);
  });
});
