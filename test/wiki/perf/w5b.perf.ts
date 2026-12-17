/**
 * W5b.1 (ADR 0140): the timeline's budgets, at the 95th percentile, on a copy of the fixture world at three times
 * Arkona's estimated size:
 *
 * - one lane's data (a character: its lives, events and dated fields): under 100 ms;
 * - a ten-lane timeline (ten characters): under 300 ms;
 * - the whole wiki's lane at overview (every dated event, binned): under 500 ms, and never thousands of elements.
 *
 * The fourth, a frame of panning or zooming with the whole wiki's lane under 16 ms, is measured in the browser
 * (test/e2e/timeline.spec.ts). The world is copied first, so the budget files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readDate, type ReaderDate } from '../../../src/wiki/reader.js';
import { WikiService } from '../../../src/wiki/service.js';
import { timelineScale, timelineView, type LaneSpec } from '../../../src/wiki/timeline.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${source}.sample.json`, 'utf8')) as { characters: string[] };
const WIKI = 'arkona';
const rnd = uniform(5_211);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let dir: string;
let w: WikiService;
let asOf: ReaderDate;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-w5b-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path);
  asOf = readDate(w, WIKI, '4A 600');
  // The scale is worked out once per revision and kept: the first view pays for it, as the first reader would.
  timelineScale(w, WIKI);
});

afterAll(() => {
  w?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  summarise('Wiki performance budgets (W5b.1: timelines)', `Budget multiplier ${MULTIPLIER}.`);
});

function check(name: string, xs: number[], limit: number) {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  expect(m.p95, `${name}: p95 ${m.p95.toFixed(1)} ms`).toBeLessThan(limit * MULTIPLIER);
}

const lane = (entity: string): LaneSpec => ({ kind: 'entity', entity });

describe('timelines at three times Arkona’s size', () => {
  it('one lane’s data: under 100 ms', () => {
    let marks = 0;
    let most = 0;
    const xs = sample(200, () => {
      const v = timelineView(w, WIKI, { lanes: [lane(pick(S.characters))], width: 1200, asOf });
      const n = v.lanes[0]!.rows.reduce((k, r) => k + r.marks.length, 0);
      marks += n;
      most = Math.max(most, n);
    });
    check('W5b: one lane’s data', xs, 100);
    // The lanes drawn hold something: a life and events at least.
    expect(marks).toBeGreaterThan(200);
    record({ name: 'W5b: the most marks in one lane', unit: 'ms', ...stats([most]), budget: null });
  });

  it('a ten-lane timeline: under 300 ms', () => {
    const xs = sample(60, () => {
      const lanes = Array.from({ length: 10 }, () => lane(pick(S.characters)));
      timelineView(w, WIKI, { lanes, width: 1200, asOf });
    });
    check('W5b: a ten-lane timeline', xs, 300);
  });

  it('the whole wiki’s lane at overview: under 500 ms, binned', () => {
    let drawn = 0;
    let events = 0;
    const xs = sample(40, () => {
      const v = timelineView(w, WIKI, { lanes: [{ kind: 'all' }], width: 1200, asOf });
      const rows = v.lanes[0]!.rows;
      drawn = rows.reduce((n, r) => n + r.marks.length + (r.bins?.length ?? 0), 0);
      events = rows.reduce((n, r) => n + r.total, 0);
    });
    check('W5b: the whole wiki’s lane at overview', xs, 500);
    // Thousands of events, a few hundred things to draw.
    expect(events).toBeGreaterThan(1000);
    expect(drawn).toBeLessThan(1000);
    record({
      name: 'W5b: elements drawn for the whole wiki at overview',
      unit: 'ms',
      ...stats([drawn]),
      budget: null,
    });
  });
});
