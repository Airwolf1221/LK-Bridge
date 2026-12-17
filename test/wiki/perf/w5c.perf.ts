/**
 * W5c.1 (ADR 0142): the maps' budgets, at the 95th percentile, on a copy of the fixture world at three times Arkona's
 * estimated size, given one map at three times Arkona's estimated features all on it (4,500: political regions over
 * twelve moments, pins of places, paths and labels; linked to the world's polities and places), on a base image of
 * 16,000 pixels square (WebP's limit is 16,383):
 *
 * - a tile from disk, through the image route (the owner's session checked): under 20 ms;
 * - the map's features as of a date (the reader's whole map payload, each feature's truth at the date, the polities'
 *   own facts consulted): under 100 ms;
 * - cutting the 16,000-pixel image's tiles: its time reported; meanwhile the event loop is never held (its longest
 *   delay under 50 ms) and a tile request is answered (under 100 ms at the worst).
 *
 * The slider's frame time (under 16 ms) is measured in the browser: e2e/maps.spec.ts. The world is copied first, so
 * the budget files after this one find it as it was.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { registerWikiImages } from '../../../src/wiki/images/serve.js';
import { relativePathOf } from '../../../src/wiki/images/store.js';
import { mapView } from '../../../src/wiki/maps/read.js';
import { MapTiler, maxZoomOf, tileUrlOf } from '../../../src/wiki/maps/tiles.js';
import { defineGalleryTypes } from '../../../src/wiki/outfits.js';
import { readDate } from '../../../src/wiki/reader.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MAP_TYPE_DEFINED, runUpgrades } from '../../../src/wiki/upgrades.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${source}.sample.json`, 'utf8')) as { places: string[] };
const WIKI = 'arkona';
const OWNER = { author: 'owner' };
const SIDE = 16_000;
/** Three times an estimated 1,500 features for Arkona, all on one map (the worst case). */
const MOMENTS = 12;
const REGIONS_PER_MOMENT = 150;
const CLAIMS = 100;
const SOVEREIGNTY = 50;
const PINS = 2_000;
const PATHS = 400;
const LABELS = 150;
const TOTAL = MOMENTS * REGIONS_PER_MOMENT + CLAIMS + SOVEREIGNTY + PINS + PATHS + LABELS;
const rnd = uniform(5_301);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let dir: string;
let imageDir: string;
let w: WikiService;
let mapUid: string;
let sha: string;
let app: FastifyInstance;
const TOKEN = 'perf-session';
const lines: string[] = [];

/** A ring of `n` points around a centre, jittered. */
const ring = (cx: number, cy: number, r: number, n: number): [number, number][] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const k = r * (0.75 + rnd() * 0.5);
    return [
      Math.min(SIDE, Math.max(0, Math.round(cx + Math.cos(a) * k))),
      Math.min(SIDE, Math.max(0, Math.round(cy + Math.sin(a) * k))),
    ];
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-w5c-'));
  imageDir = join(dir, 'images');
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  defineGalleryTypes(w);
  runUpgrades(w, [MAP_TYPE_DEFINED]);
  const wikiId = w.wiki(WIKI).id;

  // The base image: 16,000 pixels square, blocks of colour (lossless: libwebp's lossy encoder overflows its first
  // partition on a noisy image this large), written into the store as the importer would.
  let t = performance.now();
  const made0 = join(dir, 'base.webp');
  const noise = await sharp({
    create: {
      width: 250,
      height: 250,
      channels: 3,
      background: '#000',
      noise: { type: 'gaussian', mean: 128, sigma: 50 },
    },
  })
    .png()
    .toBuffer();
  await sharp(noise)
    .resize(SIDE, SIDE, { kernel: 'nearest' })
    .webp({ lossless: true, effort: 0 })
    .toFile(made0);
  const bytes = readFileSync(made0);
  sha = createHash('sha256').update(bytes).digest('hex');
  const file = join(imageDir, relativePathOf(sha));
  mkdirSync(dirname(file), { recursive: true });
  renameSync(made0, file);
  lines.push(`The 16,000-pixel base image made in ${((performance.now() - t) / 1000).toFixed(1)} s.`);

  const polities = w.db
    .prepare<[number], { uid: string }>(
      "SELECT uid FROM entities WHERE wiki_id = ? AND type_key = 'polity' AND deleted = 0",
    )
    .all(wikiId)
    .map((r) => r.uid);
  const made = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$i', type: 'image', name: 'The world, painted', distinct: true },
    { op: 'create_entity', ref: '$m', type: 'map', name: 'The world', distinct: true },
  ]).refs;
  w.db
    .prepare(
      "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, ?, ?, ?, 'converted', 0)",
    )
    .run(sha, bytes.length, SIDE, SIDE);
  w.db
    .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
    .run(w.store.entity(made.$i!).id, wikiId, sha);
  mapUid = made.$m!;
  w.edit(WIKI, OWNER, [{ op: 'create_map', map: mapUid, image: made.$i!, place: S.places[0]! }]);

  // The features, in batches as an owner's revisions.
  t = performance.now();
  const moments = Array.from({ length: MOMENTS }, (_, i) => readDate(w, WIKI, `4A ${200 + i * 15}`).spec);
  const ops: Record<string, unknown>[] = [];
  for (let m = 0; m < MOMENTS; m++)
    for (let i = 0; i < REGIONS_PER_MOMENT; i++)
      ops.push({
        op: 'add_feature',
        map: mapUid,
        type: 'region',
        name: `Region ${m}.${i}`,
        geometry: { polygons: [ring(rnd() * SIDE, rnd() * SIDE, 300 + rnd() * 900, 40)] },
        group: `Political - moment ${m}`,
        entity: pick(polities),
        meaning: 'control',
        start: moments[m],
        ...(m + 1 < MOMENTS ? { end: moments[m + 1] } : {}),
        certainty: 'at_start',
      });
  for (let i = 0; i < CLAIMS + SOVEREIGNTY; i++)
    ops.push({
      op: 'add_feature',
      map: mapUid,
      type: 'region',
      name: `${i < CLAIMS ? 'Claim' : 'Sovereignty'} ${i}`,
      geometry: { polygons: [ring(rnd() * SIDE, rnd() * SIDE, 500 + rnd() * 900, 40)] },
      group: 'Political - claims',
      entity: pick(polities),
      meaning: i < CLAIMS ? 'claim' : 'sovereignty',
      start: pick(moments),
    });
  for (let i = 0; i < PINS; i++)
    ops.push({
      op: 'add_feature',
      map: mapUid,
      type: 'pin',
      name: `Pin ${i}`,
      geometry: { point: [Math.round(rnd() * SIDE), Math.round(rnd() * SIDE)] },
      entity: pick(S.places),
    });
  for (let i = 0; i < PATHS; i++) {
    const x = rnd() * SIDE;
    const y = rnd() * SIDE;
    ops.push({
      op: 'add_feature',
      map: mapUid,
      type: 'path',
      name: `Road ${i}`,
      geometry: {
        line: Array.from({ length: 20 }, (_, k) => [
          Math.min(SIDE, Math.round(x + k * 80)),
          Math.min(SIDE, Math.round(y + (rnd() - 0.5) * 400)),
        ]),
      },
      group: 'Roads',
    });
  }
  for (let i = 0; i < LABELS; i++)
    ops.push({
      op: 'add_feature',
      map: mapUid,
      type: 'label',
      name: `Label ${i}`,
      geometry: { point: [Math.round(rnd() * SIDE), Math.round(rnd() * SIDE)] },
    });
  for (let i = 0; i < ops.length; i += 500) w.edit(WIKI, OWNER, ops.slice(i, i + 500));
  const n = w.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM map_features WHERE deleted = 0').get()!
    .n;
  expect(n).toBe(TOTAL);
  lines.push(`${TOTAL} features drawn in ${((performance.now() - t) / 1000).toFixed(1)} s.`);

  // The image route, the owner's session accepted.
  app = Fastify({ logger: false });
  await app.register(fastifyCookie);
  registerWikiImages(app, {
    owner: {
      sessionCookie: 'lkb_session',
      peekSession: (tok: string) => (tok === TOKEN ? ({} as never) : undefined),
    },
    imageDir: () => imageDir,
    mode: () => 'bridge',
  });
  await app.ready();
}, 900_000);

afterAll(async () => {
  await app?.close();
  w?.close();
  rmSync(dir, { recursive: true, force: true });
  summarise('Wiki performance budgets (W5c.1: maps)', `Budget multiplier ${MULTIPLIER}. ${lines.join(' ')}`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

const tileUrl = (z: number, y: number, x: number) =>
  tileUrlOf(sha).replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x));
const getTile = (z: number, y: number, x: number) =>
  app.inject({ method: 'GET', url: tileUrl(z, y, x), cookies: { lkb_session: TOKEN } });

describe('maps (W5c.1)', () => {
  it('cutting a 16,000-pixel image’s tiles holds no request: its time reported', async () => {
    const tiler = new MapTiler({ dir: imageDir, db: () => w.db });
    const delay = monitorEventLoopDelay({ resolution: 10 });
    // While it cuts, another map's tile (already on disk) is asked for again and again.
    const other = 'ab'.repeat(32);
    const otherTile = join(imageDir, 'tiles', 'ab', 'ab', other, '0', '0', '0.webp');
    mkdirSync(dirname(otherTile), { recursive: true });
    writeFileSync(
      otherTile,
      await sharp({ create: { width: 256, height: 256, channels: 3, background: '#888' } })
        .webp()
        .toBuffer(),
    );
    const answers: number[] = [];
    delay.enable();
    const t = performance.now();
    expect(tiler.sync().queued).toBe(1);
    let cutting = true;
    const done = tiler.idle().then(() => {
      cutting = false;
    });
    let lastTick = performance.now();
    let worstTick = 0;
    while (cutting) {
      await new Promise((r) => setTimeout(r, 25));
      const now = performance.now();
      worstTick = Math.max(worstTick, now - lastTick - 25);
      lastTick = now;
      const s = performance.now();
      const r = await app.inject({
        method: 'GET',
        url: `/wiki-images/tiles/ab/ab/${other}/0/0/0.webp`,
        cookies: { lkb_session: TOKEN },
      });
      answers.push(performance.now() - s);
      expect(r.statusCode).toBe(200);
    }
    await done;
    delay.disable();
    const ms = performance.now() - t;
    const p = tiler.progress();
    expect(p.done).toBe(1);
    expect(p.failed).toBe(0);
    const maxZ = maxZoomOf(SIDE, SIDE);
    lines.push(
      `Tiling the 16,000-pixel image: ${p.tiles} tiles over zooms 0 to ${maxZ} in ${(ms / 1000).toFixed(1)} s; ` +
        `the event loop's longest delay ${(delay.max / 1e6).toFixed(1)} ms; ${answers.length} requests answered meanwhile.`,
    );
    console.log(lines[lines.length - 1]);
    record({
      name: 'W5c.1 tiling a 16,000-pixel image (reported)',
      unit: 'ms',
      p50: ms,
      p95: ms,
      max: ms,
      n: 1,
      budget: null,
    });
    budget('W5c.1 a request while tiles are cut', answers, 100);
    record({
      name: 'W5c.1 the event loop’s longest delay while tiles are cut',
      unit: 'ms',
      p50: delay.percentile(50) / 1e6,
      p95: delay.percentile(95) / 1e6,
      max: delay.max / 1e6,
      n: answers.length,
      budget: 50,
    });
    expect(delay.max / 1e6, 'the event loop is held while tiles are cut').toBeLessThanOrEqual(
      50 * MULTIPLIER,
    );
    expect(worstTick).toBeLessThanOrEqual(50 * MULTIPLIER);
  });

  it('a tile from disk: under 20 ms', async () => {
    const maxZ = maxZoomOf(SIDE, SIDE);
    const side = Math.ceil(SIDE / 256);
    const xs: number[] = [];
    for (let i = -20; i < 300; i++) {
      const z = i % 3 === 0 ? maxZ : maxZ - 1 - (i % 2);
      const n = Math.ceil(side / 2 ** (maxZ - z));
      const s = performance.now();
      const r = await getTile(z, Math.floor(rnd() * n), Math.floor(rnd() * n));
      const ms = performance.now() - s;
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toBe('image/webp');
      if (i >= 0) xs.push(ms);
    }
    budget('W5c.1 a tile from disk', xs, 20);
  });

  it(`the map’s ${TOTAL} features as of a date: under 100 ms`, () => {
    const dates = ['4A 210', '4A 290', '4A 340', '4A 380'].map((d) => readDate(w, WIKI, d));
    let shown = 0;
    const xs = sample(60, (i) => {
      const v = mapView(w, WIKI, mapUid, dates[Math.abs(i) % dates.length]!);
      shown = v.counts.shown;
      expect(v.features.length).toBe(TOTAL);
    });
    expect(shown).toBeGreaterThan(0);
    budget(`W5c.1 a map’s features as of a date (${TOTAL})`, xs, 100);
  });
});
