/**
 * FB-146, part 1 (issue #271): a correction's loose ends, at the 95th percentile on the fixture world at three times
 * Arkona's estimated size. The lists are reached through the indexes alone (`refs`, `facts`, the points' and questions'
 * items) and at most 1,000 passages are read for one revision:
 *
 * - an ordinary event moved (a date corrected in place): under 150 ms;
 * - an event mentioned in 1,000 passages on 1,000 pages, each keeping the old date: under 300 ms.
 *
 * What is timed is the loose ends of the applied revision (`looseEnds`, the same work as apply does, and wiki_impact
 * with a revision). Each correction is made inside a transaction that is rolled back, so every measurement starts from
 * the same world. The fixture world has no event mentioned so widely, so the mentions are added to a copy of it in the
 * set-up (as the importer, unchecked).
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { describeDate, type DateSpec } from '../../../src/wiki/dates.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const AGENT = { author: 'mcp:perf' };
const IMPORTER = { author: 'importer' };
const MENTIONS = 1_000;

let dir: string;
let w: WikiService;
type Event = { event: string; name: string; fact: string; date: DateSpec };
let ordinary: Event;
let hub: Event;

const exactEvents = (wikiId: number) =>
  w.db
    .prepare<[number], { event: string; name: string; fact: string; value_date: string }>(
      `SELECT e.uid AS event, e.display_name AS name, f.uid AS fact, f.value_date FROM facts f
         JOIN entities e ON e.id = f.subject_id AND e.deleted = 0 AND e.type_key = 'event'
        WHERE f.property = 'date' AND f.deleted = 0 AND e.wiki_id = ? AND json_extract(f.value_date, '$.kind') = 'exact'
        ORDER BY e.id LIMIT 2`,
    )
    .all(wikiId)
    .map((r) => ({ event: r.event, name: r.name, fact: r.fact, date: JSON.parse(r.value_date) as DateSpec }));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-fb146-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  const wikiId = w.wiki(WIKI).id;
  const events = exactEvents(wikiId);
  expect(events, 'two events dated to a day').toHaveLength(2);
  [ordinary, hub] = events as [Event, Event];
  const words = describeDate(w.calendar(WIKI), hub.date, () => '');
  const pages = w.db
    .prepare<[number, string], { uid: string }>(
      `SELECT MIN(d.uid) AS uid FROM documents d JOIN entities e ON e.id = d.entity_id
        WHERE d.wiki_id = ? AND d.deleted = 0 AND d.kind IN ('entity', 'description') AND e.uid <> ? AND e.person_id IS NULL
        GROUP BY d.entity_id ORDER BY d.entity_id LIMIT ${MENTIONS}`,
    )
    .all(wikiId, hub.event)
    .map((r) => r.uid);
  expect(pages).toHaveLength(MENTIONS);
  for (let i = 0; i < pages.length; i += 100)
    w.edit(
      WIKI,
      IMPORTER,
      pages.slice(i, i + 100).map((document, j) => ({
        op: 'insert_block' as const,
        ref: `$m${j}`,
        document,
        content: {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'It was at ' },
            { type: 'mention', entity: hub.event, words: hub.name },
            { type: 'text', text: ` on ${words} that this place was named.` },
          ],
        },
      })),
    );
});
afterAll(() => {
  w?.close();
  rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (FB-146: loose ends of a correction)',
    `Budget multiplier ${MULTIPLIER}.`,
  );
});

const budget = (name: string, xs: number[], limit: number) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

/** Moves an event by a day, then times its loose ends; all rolled back. */
function measure(e: Event, runs: number): { ms: number[]; saysOld: number } {
  const ms: number[] = [];
  let saysOld = 0;
  if (e.date.kind !== 'exact') throw new Error('an exact date');
  for (let i = 0; i < runs; i++) {
    w.db.exec('BEGIN');
    try {
      const moved = { ...e.date, day: e.date.day === 1 ? 2 : 1 };
      const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: e.fact, value: { date: moved } }]);
      const t = performance.now();
      const l = w.looseEnds(WIKI, r.revision);
      const took = performance.now() - t;
      saysOld = l.saysOld.length;
      if (i >= 5) ms.push(took);
    } finally {
      w.db.exec('ROLLBACK');
    }
  }
  return { ms, saysOld };
}

describe('loose ends of a correction (FB-146)', () => {
  it('an ordinary event moved: under 150 ms', () => {
    budget('FB-146 loose ends of an ordinary event moved', measure(ordinary, 45).ms, 150);
  });

  it('an event mentioned in 1,000 passages, each keeping the old date: under 300 ms', () => {
    const r = measure(hub, 25);
    expect(r.saysOld).toBeGreaterThanOrEqual(MENTIONS - 10);
    budget('FB-146 loose ends of an event mentioned in 1,000 passages', r.ms, 300);
  });
});
