/**
 * W5b.3 fix (ADR 0144, amendment 1): every start-up pass has a budget. On 17 December 2026 the first start after the
 * deploy never answered `/healthz`: the once-only pass `w5b3-answers-carried-out` asked, per answer and per revision
 * since it, which revision reverted it and which points it made, with no index behind either (its fixture had one
 * answer). These budgets run every pass against the fixture world at three times Arkona's size WITH a history at three
 * times Arkona's (50,000 revisions, 1,200 answers, several hundred cited by later revisions, some of those reverted):
 *
 * - the answers' pass (`w5b3-answers-carried-out-2`): under 5 s;
 * - every pass in `UPGRADES`, in order, as a first start runs them (each one's work done for the first time): each under
 *   10 s, and the held-names recheck that follows them at every start under 10 s;
 * - all of that together, what holds a start before the bridge answers: under 20 s (the deploy waits 60 s);
 * - the map import from a kept snapshot (W5c.1, three times Arkona's estimated 1,500 features, over 30 map pages) and
 *   the map findings pass after it (W5c.2): each under 10 s. They run after the start, in the background, but each map
 *   is a synchronous transaction, so they are held to the same limit.
 *
 * A new pass added to `UPGRADES` is measured here without anything to add. The world is copied first, so the budget
 * files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { SnapshotSource } from '../../../src/audits/reader.js';
import type { Db } from '../../../src/db/open.js';
import type { Manifest } from '../../../src/snapshots/manifest.js';
import { recheckHeldNames } from '../../../src/wiki/checks/held-names.js';
import { MAP_FINDINGS, runMapFindingsPass } from '../../../src/wiki/maps/findings.js';
import { MAP_IMPORT, runMapImport } from '../../../src/wiki/maps/lk-import.js';
import { defineGalleryTypes } from '../../../src/wiki/outfits.js';
import { WikiService } from '../../../src/wiki/service.js';
import {
  ANSWERS_CARRIED_OUT,
  runUpgrades,
  UPGRADES,
  type UpgradeContext,
} from '../../../src/wiki/upgrades.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const PASS_BUDGET = 10_000;
const ANSWERS_BUDGET = 5_000;
const START_BUDGET = 20_000;
const PROJECT = 'perf-project';
/** Three times an estimated 1,500 features for Arkona, over 30 map pages of three tabs each. */
const PAGES = 30;
const PER_TAB = 50;
const rnd = uniform(5_401);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let dir: string;
let w: WikiService;
let bridge: Db;
const lines: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-startup-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  // The bridge's database, for the pass that carries LegendKeeper-era outfits over: empty here (it ran long ago).
  bridge = new Database(':memory:');
});

afterAll(() => {
  w?.close();
  bridge?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (W5b.3 fix: every start-up pass)',
    [`Budget multiplier ${MULTIPLIER}.`, ...lines].join('\n'),
  );
});

describe('the start-up passes, on a world with a history at three times Arkona’s', () => {
  it('the world has the history: 50,000 revisions and 1,200 answers', () => {
    const n = (sql: string) => w.db.prepare<[], { n: number }>(sql).get()!.n;
    expect(n("SELECT COUNT(*) AS n FROM revisions WHERE state IN ('applied', 'verified')")).toBeGreaterThan(
      50_000,
    );
    expect(n("SELECT COUNT(*) AS n FROM questions WHERE state = 'answered'")).toBeGreaterThanOrEqual(1_200);
    expect(n('SELECT COUNT(*) AS n FROM revisions WHERE reverts IS NOT NULL')).toBeGreaterThan(10);
  });

  it('every pass in UPGRADES under 10 s, the answers’ pass under 5 s, and the whole start under 20 s', () => {
    const ctx: UpgradeContext = {
      bridge: { db: bridge, slugOf: () => WIKI },
      trialPath: join(dir, 'no-trial-wiki.db'),
    };
    let total = 0;
    const slow: string[] = [];
    for (const u of UPGRADES) {
      // A first start: whatever the world records, each pass does its work now.
      w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(u.name);
      const began = performance.now();
      const [r] = runUpgrades(w, [u], ctx);
      const ms = performance.now() - began;
      total += ms;
      expect(r, `${u.name} ran`).toBeDefined();
      record({ name: `start: ${u.name}`, unit: 'ms', ...stats([ms]), budget: PASS_BUDGET });
      if (ms >= PASS_BUDGET * MULTIPLIER) slow.push(`${u.name}: ${ms.toFixed(0)} ms`);
      if (u === ANSWERS_CARRIED_OUT) {
        const c = r!.counts as Record<string, number>;
        lines.push(
          `The answers' pass: ${c.carriedOut} carried out, ${c.revisions} revisions recorded, ${c.toDo} to do, ${ms.toFixed(0)} ms.`,
        );
        // Several hundred answers cited, some of them only by revisions since reverted.
        expect(c.carriedOut).toBeGreaterThan(300);
        expect(c.toDo).toBeGreaterThan(500);
        expect(ms, `the answers' pass: ${ms.toFixed(0)} ms`).toBeLessThan(ANSWERS_BUDGET * MULTIPLIER);
      }
    }
    const began = performance.now();
    recheckHeldNames(w.store);
    const held = performance.now() - began;
    total += held;
    record({ name: 'start: the held-names recheck', unit: 'ms', ...stats([held]), budget: PASS_BUDGET });
    record({ name: 'start: every pass together', unit: 'ms', ...stats([total]), budget: START_BUDGET });
    lines.push(`Every start-up pass together: ${(total / 1000).toFixed(1)} s.`);
    expect(slow, slow.join('; ')).toEqual([]);
    expect(held, `the held-names recheck: ${held.toFixed(0)} ms`).toBeLessThan(PASS_BUDGET * MULTIPLIER);
    expect(total, `${total.toFixed(0)} ms`).toBeLessThan(START_BUDGET * MULTIPLIER);
  });

  it('the map import and the map findings pass after it: each under 10 s', async () => {
    defineGalleryTypes(w);
    const wikiId = w.wiki(WIKI).id;
    const places = w.db
      .prepare<[number], { id: number; uid: string; name: string }>(
        "SELECT id, uid, display_name AS name FROM entities WHERE wiki_id = ? AND type_key = 'place' AND deleted = 0 ORDER BY id",
      )
      .all(wikiId);
    const polities = w.db
      .prepare<[number], { name: string }>(
        "SELECT display_name AS name FROM entities WHERE wiki_id = ? AND type_key = 'polity' AND deleted = 0 ORDER BY id",
      )
      .all(wikiId)
      .map((r) => r.name);
    // As the import left the wiki: the full import's run, each map page's place, and each map image held.
    const now = w.store.now();
    w.db
      .prepare(
        "INSERT INTO import_runs (wiki_id, project_id, kind, started_at, finished_at) VALUES (?, ?, 'full', ?, ?)",
      )
      .run(wikiId, PROJECT, now, now);
    const images = w.edit(
      WIKI,
      { author: 'importer' },
      Array.from({ length: PAGES }, (_, i) => ({
        op: 'create_entity',
        ref: `$i${i}`,
        type: 'image',
        name: `Map image ${i}`,
        distinct: true,
      })),
    ).refs;
    const bounds: [[number, number], [number, number]] = [
      [0, 0],
      [75, 100],
    ];
    const pieces = new Map<string, unknown>();
    const pages: Manifest['pages'][number][] = [];
    const pos = (): [number, number] => [rnd() * 75, rnd() * 100];
    for (let i = 0; i < PAGES; i++) {
      const place = places[(i * 37) % places.length]!;
      const sha = `perf-map-image-${String(i).padStart(4, '0')}`.padEnd(64, '0');
      const image = w.store.entity(images[`$i${i}`]!).id;
      w.db
        .prepare(
          "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, 1, 4000, 3000, 'converted', 0)",
        )
        .run(sha);
      w.db
        .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
        .run(image, wikiId, sha);
      w.db
        .prepare(
          "INSERT INTO image_lk (wiki_id, lk_ref, asset_id, origins, state, entity_id, updated_at) VALUES (?, ?, ?, '[\"map\"]', 'local', ?, 0)",
        )
        .run(wikiId, `asset:as_map_${i}`, `as_map_${i}`, image);
      const pageId = `perf-map-page-${i}`;
      w.db
        .prepare(
          "INSERT INTO import_pages (wiki_id, page_id, name, disposition, entity_id, updated_at) VALUES (?, ?, ?, 'canon', ?, 0)",
        )
        .run(wikiId, pageId, `${place.name} - Map`, place.id);
      const mapImage = {
        url: `https://assets.example/map-${i}.png`,
        assetId: `as_map_${i}`,
        width: 4000,
        height: 3000,
        bounds,
      };
      const tab = (id: string, name: string, rank: string, features: unknown[]) => {
        const key = `piece-${pageId}-${id}`;
        pieces.set(key, { settings: { name, rank, mapImage }, features });
        return { id, type: 'map', name, sha256: key, size: 1 };
      };
      const geography = Array.from({ length: PER_TAB }, (_, k) =>
        k % 5 === 4
          ? { id: `f-${i}-g${k}`, type: 'path', name: `Road ${i}.${k}`, polyline: [pos(), pos(), pos()] }
          : k % 5 === 3
            ? { id: `f-${i}-g${k}`, type: 'label', name: `Hills ${i}.${k}`, pos: pos() }
            : { id: `f-${i}-g${k}`, type: 'pin', name: pick(places).name, pos: pos() },
      );
      const political = (m: number) =>
        Array.from({ length: PER_TAB }, (_, k) => {
          const [lat, lng] = pos();
          return {
            id: `f-${i}-p${m}-${k}`,
            type: 'region',
            name: pick(polities),
            polygon: [
              [lat, lng],
              [Math.min(75, lat + 5), lng],
              [Math.min(75, lat + 5), Math.min(100, lng + 5)],
              [lat, Math.min(100, lng + 5)],
            ],
          };
        });
      pages.push({
        id: pageId,
        parentId: null,
        rank: String(i),
        name: `${place.name} - Map`,
        kind: 'page',
        documents: [
          { id: `d-main-${i}`, type: 'page', name: 'Main', sha256: `piece-${pageId}-main`, size: 1 },
          tab(`d-geo-${i}`, 'Geography', 'a', geography),
          tab(`d-p300-${i}`, 'Political - 4A 300', 'b', political(300)),
          tab(`d-p400-${i}`, 'Political - 4A 400', 'c', political(400)),
        ],
      });
    }
    const manifest = { id: 'perf-snapshot', pages } as unknown as Manifest;
    const src: SnapshotSource = {
      fulls: () => [{ id: 'perf-snapshot', takenAt: now }],
      changesAfter: () => [],
      manifest: () => Promise.resolve(manifest),
      piece: (sha) => Promise.resolve(pieces.get(sha) ?? null),
    };

    let began = performance.now();
    const reports = await runMapImport(w, () => src);
    const importMs = performance.now() - began;
    const r = reports![0]!;
    record({ name: 'start: the map import (W5c.1)', unit: 'ms', ...stats([importMs]), budget: PASS_BUDGET });
    lines.push(
      `The map import: ${r.maps} maps, ${r.features.total} features, ${(importMs / 1000).toFixed(1)} s.`,
    );
    expect(r.maps).toBe(PAGES);
    expect(r.features.total).toBe(PAGES * PER_TAB * 3);

    began = performance.now();
    const f = runMapFindingsPass(w, MAP_IMPORT);
    const findingsMs = performance.now() - began;
    record({
      name: 'start: the map findings pass (W5c.2)',
      unit: 'ms',
      ...stats([findingsMs]),
      budget: PASS_BUDGET,
    });
    lines.push(
      `The map findings pass: ${f!.features} features, ${f!.raised} raised, ${(findingsMs / 1000).toFixed(1)} s.`,
    );
    expect(w.db.prepare('SELECT 1 FROM wiki_upgrades WHERE name = ?').get(MAP_FINDINGS)).toBeDefined();
    expect(f!.features).toBe(PAGES * PER_TAB * 3);
    expect(importMs, `the map import: ${importMs.toFixed(0)} ms`).toBeLessThan(PASS_BUDGET * MULTIPLIER);
    expect(findingsMs, `the map findings pass: ${findingsMs.toFixed(0)} ms`).toBeLessThan(
      PASS_BUDGET * MULTIPLIER,
    );
  });
});
