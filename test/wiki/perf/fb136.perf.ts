/**
 * FB-136 (issue #262): a fact change on a much-mentioned person, at the 95th percentile on the fixture world at three
 * times Arkona's estimated size, through the service's edit (the owner's revision, the live checks on):
 *
 * - changing the culture of a person mentioned in 1,000 passages on 1,000 pages: under 300 ms. The prose check holds
 *   every mentioning passage to the new fact; the canon document checks (W7a.4) examine only the pages whose own words
 *   changed, so none of the 1,000 pages is read whole. Live, before the fix, one such change blocked the process for
 *   over five seconds.
 *
 * The fixture world has no person mentioned so widely, so the mentions are added to a copy of it in the set-up (one
 * passage on each of 1,000 pages of other entities, as the importer, unchecked). Each change is made inside a
 * transaction that is rolled back, so every measurement starts from the same world.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const OWNER = { author: 'owner' };
const IMPORTER = { author: 'importer' };
const MENTIONS = 1_000;

let dir: string;
let w: WikiService;
/** The much-mentioned person, and their culture fact. */
let hub: { person: string; name: string; fact: string };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-fb136-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  const wikiId = w.wiki(WIKI).id;
  // A person whose life has a culture: proseRecheck brings back every passage mentioning them when it changes.
  hub = w.db
    .prepare<[number], { person: string; name: string; fact: string }>(
      `SELECT p.uid AS person, p.display_name AS name, f.uid AS fact FROM facts f
         JOIN entities l ON l.id = f.subject_id AND l.deleted = 0
         JOIN entities p ON p.id = l.person_id AND p.deleted = 0
        WHERE f.property = 'culture' AND f.deleted = 0 AND p.wiki_id = ?
        ORDER BY p.id LIMIT 1`,
    )
    .get(wikiId)!;
  expect(hub, 'a person with a culture fact').toBeDefined();
  // One page document on each of 1,000 other entities.
  const pages = w.db
    .prepare<[number, string], { uid: string }>(
      `SELECT MIN(d.uid) AS uid FROM documents d JOIN entities e ON e.id = d.entity_id
        WHERE d.wiki_id = ? AND d.deleted = 0 AND d.kind IN ('entity', 'description') AND e.uid <> ? AND e.person_id IS NULL
        GROUP BY d.entity_id ORDER BY d.entity_id LIMIT ${MENTIONS}`,
    )
    .all(wikiId, hub.person)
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
            { type: 'text', text: 'In those years ' },
            { type: 'mention', entity: hub.person, words: hub.name },
            { type: 'text', text: ' passed this way, and was remembered.' },
          ],
        },
      })),
    );
  const mentions = w.db
    .prepare<[string], { passages: number; pages: number }>(
      `SELECT COUNT(DISTINCT b.id) AS passages, COUNT(DISTINCT d.entity_id) AS pages
         FROM refs r JOIN blocks b ON b.id = r.from_id AND b.deleted = 0 JOIN documents d ON d.id = b.document_id
        WHERE r.from_kind = 'block' AND r.rel = 'mention' AND r.to_kind = 'entity'
          AND r.to_id = (SELECT id FROM entities WHERE uid = ?)`,
    )
    .get(hub.person)!;
  expect(mentions.passages).toBeGreaterThanOrEqual(MENTIONS);
  expect(mentions.pages).toBeGreaterThanOrEqual(MENTIONS);
  console.log(
    `The hub: ${hub.name} (${hub.person}), mentioned in ${mentions.passages} passages on ${mentions.pages} pages.`,
  );
});
afterAll(() => {
  w?.close();
  rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (FB-136: a fact change on a much-mentioned person)',
    `Budget multiplier ${MULTIPLIER}.`,
  );
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

describe('a fact change on a much-mentioned person (FB-136)', () => {
  it('changing the culture of a person mentioned in 1,000 passages on 1,000 pages: under 300 ms', () => {
    const changed: number[] = [];
    for (let i = 0; i < 60; i++) {
      w.db.exec('BEGIN');
      try {
        const t = performance.now();
        w.edit(WIKI, OWNER, [
          { op: 'set_fact', fact: hub.fact, value: { text: `Perfculture ${i % 2 ? 'A' : 'B'}` } },
        ]);
        const ms = performance.now() - t;
        if (i >= 10) changed.push(ms);
      } finally {
        w.db.exec('ROLLBACK');
      }
    }
    budget('FB-136 changing the culture of a person mentioned on 1,000 pages', changed, 300);
  });
});
