/**
 * PERF-4 (issue #279, parts 1 and 2): a one-block edit on a long page, at the 95th percentile on a copy of the fixture
 * world at three times Arkona's estimated size, through the service's edit with the live checks on:
 *
 * - one block changed on a page of 1,400 blocks: under 50 ms. The canon document checks (W7a.4, dates and design
 *   history) remember what each passage's words gave and share one date reader per calendar, so only the changed
 *   passage is read again. Before the fix every passage of the page was read, and a reader made for every date in it
 *   (measured at 100 ms in the audit of 22 December 2026).
 *
 * The page is added to the copy in the set-up, as the importer writes (unchecked); each paragraph holds a date.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';

const source = inject('wikiPerfWorld');
const WIKI = 'arkona';
const BLOCKS = 1_400;

let dir: string;
let w: WikiService;
let blocks: string[];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-perf4-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  w = WikiService.open(path, { liveChecks: true });
  const { refs } = w.edit(WIKI, { author: 'importer' }, [
    { op: 'create_entity', ref: '$e', type: 'place', name: 'Perf Four Chronicle' },
    { op: 'create_document', ref: '$d', entity: '$e', name: 'Annals' },
  ]);
  const doc = (refs as Record<string, string>).$d!;
  blocks = [];
  for (let i = 0; i < BLOCKS; i += 200) {
    const r = w.edit(
      WIKI,
      { author: 'importer' },
      Array.from({ length: Math.min(200, BLOCKS - i) }, (_, j) => ({
        op: 'insert_block' as const,
        ref: `$b${j}`,
        document: doc,
        content:
          (i + j) % 40 === 0
            ? { type: 'heading', level: 2, content: [{ type: 'text', text: `The ${i + j}th year` }] }
            : {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: `In 4A ${100 + ((i + j) % 500)} the harvest of the ${i + j}th year came in late. The river rose in spring, and the mills on its banks were idle for a month.`,
                  },
                ],
              },
      })),
    );
    blocks.push(...Object.values(r.refs as Record<string, string>));
  }
  expect(w.document(doc).blocks).toHaveLength(BLOCKS);
});
afterAll(() => {
  w?.close();
  rmSync(dir, { recursive: true, force: true });
  summarise(
    'Wiki performance budgets (PERF-4: one block on a long page)',
    `Budget multiplier ${MULTIPLIER}.`,
  );
});

describe('one block on a long page (PERF-4)', () => {
  it('one block changed on a page of 1,400 blocks, the live checks on: under 50 ms', () => {
    const xs = sample(60, (i) => {
      const block = blocks[(Math.abs(i) * 37) % blocks.length]!;
      w.edit(WIKI, { author: 'owner' }, [
        {
          op: 'edit_block',
          block,
          content: {
            type: 'paragraph',
            content: [
              { type: 'text', text: `In 4A ${300 + (Math.abs(i) % 200)} the mills turned again (${i}).` },
            ],
          },
        },
      ]);
    });
    const name = 'PERF-4 one block changed on a page of 1,400 blocks';
    const m = record({ name, unit: 'ms', ...stats(xs), budget: 50 });
    console.log(
      `${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`,
    );
    expect(m.p95, `${name} p95 (budget 50 ms × ${MULTIPLIER})`).toBeLessThanOrEqual(50 * MULTIPLIER);
  });
});
