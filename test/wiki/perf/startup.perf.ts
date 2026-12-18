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
 * - the map findings pass (W5c.2) over three times Arkona's estimated 1,500 map features, on 30 maps: under 10 s. (Until
 *   W7a.3, ADR 0145, the once-only map import that made those maps from a kept snapshot was held to the same limit.)
 *
 * A new pass added to `UPGRADES` is measured here without anything to add. The world is copied first, so the budget
 * files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { recheckHeldNames } from '../../../src/wiki/checks/held-names.js';
import { MAP_FINDINGS, MAP_IMPORT, runMapFindingsPass } from '../../../src/wiki/maps/findings.js';
import { defineGalleryTypes } from '../../../src/wiki/outfits.js';
import { WikiService } from '../../../src/wiki/service.js';
import { cleanTextDate } from '../../../src/wiki/written-dates.js';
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
/** Three times an estimated 1,500 features for Arkona, over 30 maps of three tabs' features each. */
const PAGES = 30;
const PER_TAB = 50;
const rnd = uniform(5_401);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let dir: string;
let w: WikiService;
const lines: string[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-startup-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
});

afterAll(() => {
  w?.close();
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
    const ctx: UpgradeContext = { trialPath: join(dir, 'no-trial-wiki.db') };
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

  it('the map findings pass, over three times Arkona’s maps: under 10 s', () => {
    defineGalleryTypes(w);
    const wikiId = w.wiki(WIKI).id;
    const places = w.db
      .prepare<[number], { uid: string; name: string }>(
        "SELECT uid, display_name AS name FROM entities WHERE wiki_id = ? AND type_key = 'place' AND deleted = 0 ORDER BY id",
      )
      .all(wikiId);
    const polities = w.db
      .prepare<[number], { uid: string }>(
        "SELECT uid FROM entities WHERE wiki_id = ? AND type_key = 'polity' AND deleted = 0 ORDER BY id",
      )
      .all(wikiId)
      .map((r) => r.uid);
    const cal = w.calendar(WIKI);
    const from300 = cleanTextDate(cal, '4A 300')!;
    const from400 = cleanTextDate(cal, '4A 400')!;
    // W7a.3 (ADR 0145): the maps are drawn as the owner draws them (the map import that made them from LegendKeeper's
    // map pages has gone); each one revision, as the import made it: a place's map of three tabs' features, pins
    // linked to places, regions to polities, dated as the political tabs were.
    const W = 4000;
    const H = 3000;
    const at = (): [number, number] => [rnd() * W, rnd() * H];
    let features = 0;
    for (let i = 0; i < PAGES; i++) {
      const place = places[(i * 37) % places.length]!;
      const sha = `perf-map-image-${String(i).padStart(4, '0')}`.padEnd(64, '0');
      const image = w.store.entity(
        w.edit(WIKI, { author: 'owner' }, [
          { op: 'create_entity', ref: '$i', type: 'image', name: `Map image ${i}`, distinct: true },
        ]).refs.$i!,
      ).id;
      w.db
        .prepare(
          "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, 1, 4000, 3000, 'converted', 0)",
        )
        .run(sha);
      w.db
        .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
        .run(image, wikiId, sha);
      const ops: unknown[] = [
        { op: 'create_entity', ref: '$map', type: 'map', name: `${place.name} - Map ${i}`, distinct: true },
        { op: 'create_map', map: '$map', image: w.store.entity(image).uid, place: place.uid },
      ];
      for (let k = 0; k < PER_TAB; k++) {
        const linked = pick(places);
        ops.push(
          k % 5 === 4
            ? {
                op: 'add_feature',
                map: '$map',
                type: 'path',
                name: `Road ${i}.${k}`,
                geometry: { line: [at(), at(), at()] },
                group: 'Geography',
              }
            : k % 5 === 3
              ? {
                  op: 'add_feature',
                  map: '$map',
                  type: 'label',
                  name: `Hills ${i}.${k}`,
                  geometry: { point: at() },
                  group: 'Geography',
                }
              : {
                  op: 'add_feature',
                  map: '$map',
                  type: 'pin',
                  name: linked.name,
                  entity: linked.uid,
                  geometry: { point: at() },
                  group: 'Geography',
                },
        );
      }
      for (const [tab, start, end] of [
        ['Political - 4A 300', from300, from400],
        ['Political - 4A 400', from400, null],
      ] as const)
        for (let k = 0; k < PER_TAB; k++) {
          const [x, y] = at();
          ops.push({
            op: 'add_feature',
            map: '$map',
            type: 'region',
            name: `Region ${i}.${k}`,
            entity: pick(polities),
            meaning: 'control',
            geometry: {
              polygons: [
                [
                  [x, y],
                  [Math.min(W, x + 200), y],
                  [Math.min(W, x + 200), Math.min(H, y + 200)],
                  [x, Math.min(H, y + 200)],
                ],
              ],
            },
            group: tab,
            start,
            ...(end ? { end } : {}),
            certainty: 'at_start',
          });
        }
      w.edit(WIKI, { author: 'owner', summary: `The map of ${place.name}` }, ops);
      features += ops.length - 2;
    }
    expect(features).toBe(PAGES * PER_TAB * 3);
    // The once-only map findings pass runs where the map import is recorded, as it is on the owner's wiki.
    w.db
      .prepare("INSERT OR IGNORE INTO wiki_upgrades (name, applied_at, report) VALUES (?, 0, '{}')")
      .run(MAP_IMPORT);
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(MAP_FINDINGS);

    const began = performance.now();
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
    expect(f!.features).toBeGreaterThanOrEqual(PAGES * PER_TAB * 3);
    expect(findingsMs, `the map findings pass: ${findingsMs.toFixed(0)} ms`).toBeLessThan(
      PASS_BUDGET * MULTIPLIER,
    );
  });
});
