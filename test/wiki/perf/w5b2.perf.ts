/**
 * W5b.2 (ADR 0141): likely duplicate events, at three times Arkona's estimated size (9,000 events):
 *
 * - the live check for one event whose date, name or participants changed (its pairs, and those of the events its open
 *   findings pair it with): under 25 ms at the 95th percentile;
 * - the once-only pass over every stored event: under 5 s, once (its counts are recorded beside the time).
 *
 * The world is copied first, so the budget files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sameEventFindings } from '../../../src/wiki/checks/same-event.js';
import { WikiService } from '../../../src/wiki/service.js';
import { runUpgrades, STORED_SAME_EVENTS } from '../../../src/wiki/upgrades.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const rnd = uniform(5_212);

let dir: string;
let w: WikiService;
let events: number[];
let wikiId: number;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-w5b2-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path);
  wikiId = w.wiki(WIKI).id;
  events = w.db
    .prepare<[number], { id: number }>(
      "SELECT id FROM entities WHERE wiki_id = ? AND type_key = 'event' AND deleted = 0 ORDER BY id",
    )
    .all(wikiId)
    .map((r) => r.id);
});

afterAll(() => {
  w?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  summarise('Wiki performance budgets (W5b.2: likely duplicate events)', `Budget multiplier ${MULTIPLIER}.`);
});

describe('likely duplicate events at three times Arkona’s size', () => {
  it('the live check for one changed event: under 25 ms', () => {
    expect(events.length).toBeGreaterThan(5_000);
    const xs = sample(200, () => {
      sameEventFindings(w.store, wikiId, [events[Math.floor(rnd() * events.length)]!]);
    });
    const m = record({ name: 'W5b.2: the live check for one event', unit: 'ms', ...stats(xs), budget: 25 });
    expect(m.p95, `p95 ${m.p95.toFixed(1)} ms`).toBeLessThan(25 * MULTIPLIER);
  });

  it('the once-only pass over every stored event: under 5 s', () => {
    const began = performance.now();
    const [r] = runUpgrades(w, [STORED_SAME_EVENTS]);
    const ms = performance.now() - began;
    record({ name: 'W5b.2: the once-only pass', unit: 'ms', ...stats([ms]), budget: 5_000 });
    const c = r!.counts as Record<string, number>;
    for (const k of ['events', 'pairs', 'names', 'participant', 'edges', 'raised'])
      record({ name: `W5b.2: the pass's ${k}`, unit: 'ms', ...stats([c[k]!]), budget: null });
    expect(c.events).toBeGreaterThan(5_000);
    expect(ms, `${ms.toFixed(0)} ms`).toBeLessThan(5_000 * MULTIPLIER);
  });
});
