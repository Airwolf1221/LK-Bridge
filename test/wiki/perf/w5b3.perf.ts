/**
 * W5b.3 (ADR 0144): one finding per occasion, at three times Arkona's estimated size (9,000 events), with big days
 * added: 24 occasions of 13 events each, every event of a day sharing one person (a coronation's receptions and
 * pledges), stored as W5b.2 left them (a finding per pair, 78 a day):
 *
 * - the live check for one event whose date, name or participants changed, followed through its whole occasion:
 *   still under 25 ms at the 95th percentile (one sample in five is an event of a big day);
 * - the once-only pass that regroups the stored pairs into occasions, over every stored event: still under 5 s.
 *
 * The world is copied first, so the budget files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Findings } from '../../../src/wiki/checks/findings.js';
import { SameEvents, sameEventFindings } from '../../../src/wiki/checks/same-event.js';
import { WikiService } from '../../../src/wiki/service.js';
import { runUpgrades, SAME_EVENT_OCCASIONS } from '../../../src/wiki/upgrades.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const rnd = uniform(5_213);
const DAYS = 24;
const PER_DAY = 13;
/** A day's events, named with no two words of substance in common. */
const NAMES = [
  'Fangyi is crowned',
  'The Lotus Guard swears fealty',
  'Envoys of Kurogane arrive',
  'A feast in the Jade Hall',
  'The amnesty proclaimed',
  'Lanterns lit over the river',
  'Tribute from the hill clans',
  'The high priestess blesses the regalia',
  'Horse races at the eastern gate',
  'Poets recite the founding saga',
  'The treasury opened to the poor',
  'Fireworks above the harbour',
  'Banners raised on the walls',
];

let dir: string;
let w: WikiService;
let events: number[];
let big: number[];
let wikiId: number;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-w5b3-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path);
  wikiId = w.wiki(WIKI).id;
  // The big days: a day written to the day, and a person, each.
  const days = w.db
    .prepare<[number, number], { value_date: string }>(
      `SELECT DISTINCT value_date FROM facts WHERE wiki_id = ? AND property = 'date' AND deleted = 0
          AND json_extract(value_date, '$.kind') = 'exact' LIMIT ?`,
    )
    .all(wikiId, DAYS)
    .map((r) => JSON.parse(r.value_date) as unknown);
  const people = w.db
    .prepare<[number, number], { uid: string }>(
      "SELECT uid FROM entities WHERE wiki_id = ? AND type_key = 'character' AND deleted = 0 ORDER BY id LIMIT ?",
    )
    .all(wikiId, DAYS)
    .map((r) => r.uid);
  expect(days.length).toBe(DAYS);
  big = [];
  days.forEach((date, d) => {
    const ops = Array.from({ length: PER_DAY }, (_, i) => [
      { op: 'create_entity', ref: `$e${i}`, type: 'event', name: `${NAMES[i]} ${d}`, distinct: true },
      { op: 'set_fact', subject: `$e${i}`, property: 'date', value: { date } },
      { op: 'link', from: `$e${i}`, property: 'participant', to: people[d]! },
    ]).flat();
    const r = w.edit(WIKI, { author: 'importer', tool: 'import' }, ops);
    for (let i = 0; i < PER_DAY; i++) big.push(w.store.entity(r.refs[`$e${i}`]!).id);
  });
  // As W5b.2 left the wiki: a finding per likely pair, participant-only ones included.
  new Findings(w.store).reconcile(
    wikiId,
    null,
    { kinds: [], items: new Set() },
    new SameEvents(w.store, wikiId).allPairs(),
  );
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
  summarise('Wiki performance budgets (W5b.3: one finding per occasion)', `Budget multiplier ${MULTIPLIER}.`);
});

describe('occasions at three times Arkona’s size', () => {
  it('the once-only pass that regroups the stored pairs: under 5 s', () => {
    const began = performance.now();
    const [r] = runUpgrades(w, [SAME_EVENT_OCCASIONS]);
    const ms = performance.now() - began;
    record({ name: 'W5b.3: the once-only pass', unit: 'ms', ...stats([ms]), budget: 5_000 });
    const c = r!.counts as Record<string, number>;
    for (const k of ['closed', 'occasions', 'raised', 'largest'])
      record({ name: `W5b.3: the pass's ${k}`, unit: 'ms', ...stats([c[k]!]), budget: null });
    expect(c.occasions).toBeGreaterThanOrEqual(DAYS);
    expect(c.largest).toBeGreaterThanOrEqual(PER_DAY);
    expect(ms, `${ms.toFixed(0)} ms`).toBeLessThan(5_000 * MULTIPLIER);
  });

  it('the live check for one changed event, through its occasion: under 25 ms', () => {
    expect(events.length).toBeGreaterThan(5_000);
    const xs = sample(200, () => {
      const pool = rnd() < 0.2 ? big : events;
      sameEventFindings(w.store, wikiId, [pool[Math.floor(rnd() * pool.length)]!]);
    });
    const m = record({ name: 'W5b.3: the live check for one event', unit: 'ms', ...stats(xs), budget: 25 });
    expect(m.p95, `p95 ${m.p95.toFixed(1)} ms`).toBeLessThan(25 * MULTIPLIER);
  });
});
