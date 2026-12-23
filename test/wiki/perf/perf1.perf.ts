/**
 * PERF-1 (the performance audit of 22 December 2026, finding 1): the closed vocabularies (every culture, race and life
 * state in use, with their aliases) read their aliases in one query. On a copy of the fixture world at three times
 * Arkona's estimated size, given 140 more races and cultures in use (each an entity with two aliases), at the 95th
 * percentile, with the live checks on:
 *
 * - a one-block edit previewed (in words, as an agent's tool shows it) just after an entity was created, so the
 *   vocabulary is built afresh inside the preview: under 60 ms;
 * - an event created with one paragraph (a new name, so the vocabulary is built afresh inside the revision): under 60 ms.
 *
 * The world is copied first, so the budget files after this one find it as it was.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { blocksToMarkdown } from '../../../src/wiki/markdown.js';
import { WikiService } from '../../../src/wiki/service.js';
import { IMPORT_TYPES } from '../../../src/wiki/types.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';
import { uniform } from './world.js';

const source = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${source}.sample.json`, 'utf8')) as {
  characters: string[];
  documents: string[];
};
const WIKI = 'arkona';
const IMPORTER = { author: 'importer' };
const AGENT = { author: 'mcp:perf/writer' };
const Y = 1_250_918; // the fixture world's present (4A 611)
const RACES = 70;
const CULTURES = 70;
const rnd = uniform(27_601);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

/** A capitalised word of letters only, new on every call (“Zaboru”). */
let named = 0;
const freshWord = (lead: string): string => {
  let n = named++;
  let s = '';
  do {
    s += 'bdgklmnrstvz'[n % 12]! + 'aeiou'[Math.floor(n / 12) % 5]!;
    n = Math.floor(n / 60);
  } while (n > 0);
  return `${lead}${s}`;
};

let dir: string;
let w: WikiService;
/** The races and cultures added, by name and entity. */
const values: { name: string; uid: string }[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'wiki-perf-perf1-'));
  const path = join(dir, 'world.db');
  copyFileSync(source, path);
  for (const x of ['-wal', '-shm']) if (existsSync(source + x)) copyFileSync(source + x, path + x);
  // Written unchecked, as an import would; measured with the checks on.
  const setup = WikiService.open(path, { liveChecks: false });
  for (const key of ['species', 'culture'] as const)
    setup.defineType(WIKI, key, IMPORT_TYPES[key], { approved: true });
  for (let start = 0; start < RACES + CULTURES; start += 20) {
    const ops: unknown[] = [];
    for (let i = start; i < Math.min(RACES + CULTURES, start + 20); i++) {
      const race = i < RACES;
      const name = freshWord(race ? 'Zo' : 'Ka');
      ops.push(
        { op: 'create_entity', ref: `$v${i}`, type: race ? 'species' : 'culture', name },
        { op: 'set_fact', subject: `$v${i}`, property: 'alias', value: { text: `${name}kin` } },
        { op: 'set_fact', subject: `$v${i}`, property: 'alias', value: { text: `Old ${name}` } },
        { op: 'create_entity', ref: `$p${i}`, type: 'character', name: freshWord('Pe'), firstLife: `$l${i}` },
        { op: 'set_fact', subject: `$l${i}`, property: race ? 'species' : 'culture', value: { text: name } },
      );
    }
    const { refs } = setup.edit(WIKI, IMPORTER, ops);
    for (let i = start; i < Math.min(RACES + CULTURES, start + 20); i++)
      values.push({ name: setup.store.entity(refs[`$v${i}`]!).display_name, uid: refs[`$v${i}`]! });
  }
  setup.close();
  w = WikiService.open(path, { liveChecks: true });
  const distinct = w.db
    .prepare<[], { n: number }>(
      `SELECT COUNT(DISTINCT property || ':' || value_text) n FROM facts
        WHERE property IN ('species', 'culture', 'life_state') AND deleted = 0 AND value_text IS NOT NULL`,
    )
    .get()!.n;
  expect(distinct).toBeGreaterThanOrEqual(RACES + CULTURES);
});

afterAll(() => {
  w.close();
  rmSync(dir, { recursive: true, force: true });
  summarise('Wiki performance budgets (PERF-1: the closed vocabularies)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
};

/** Times `f` after `untimed` (unmeasured) each round, `warm` rounds first. */
const rounds = (n: number, untimed: (i: number) => void, f: (i: number) => void, warm = 10): number[] => {
  const xs: number[] = [];
  for (let i = -warm; i < n; i++) {
    untimed(i);
    const t = performance.now();
    f(i);
    if (i >= 0) xs.push(performance.now() - t);
  }
  return xs;
};

/** A paragraph block of a character's first document, as annotated Markdown. */
const paragraphs = () =>
  S.characters
    .map((e) => w.entity(WIKI, e).documents[0]?.uid)
    .filter((d): d is string => d !== undefined)
    .slice(0, 300)
    .flatMap((doc) => {
      const b = w
        .document(doc)
        .blocks.find(
          (x) => x.content.type === 'paragraph' && x.text.length > 20 && x.content.frames === undefined,
        );
      return b ? [{ doc, markdown: blocksToMarkdown([b], w.markdownContext()) }] : [];
    });

describe('the closed vocabularies at three times Arkona’s size (PERF-1)', () => {
  it('a one-block edit previewed just after an entity was created: under 60 ms', () => {
    const xs = paragraphs();
    expect(xs.length).toBeGreaterThan(50);
    let rev = '';
    const timed = rounds(
      60,
      (i) => {
        // A new entity moves the vocabulary's version: the preview builds it afresh.
        w.edit(WIKI, AGENT, [{ op: 'create_entity', type: 'place', name: freshWord('Ve'), distinct: true }]);
        const p = pick(xs);
        const v = pick(values);
        const md = p.markdown.replace(
          /\n([^\n]+)$/,
          (_, t: string) => `\n${t} A [[${v.uid}|${v.name}]] kept watch (${i}).`,
        );
        rev = w.openRevision(WIKI, { ...AGENT, summary: `PERF-1 preview ${i}` });
        w.addOperations(rev, w.planMarkdown(WIKI, { document: p.doc, markdown: md }).ops);
      },
      () => {
        w.previewInWords(rev);
      },
    );
    w.abandon(WIKI, rev);
    budget('PERF-1 one-block preview after a new entity', timed, 60);
  });

  it('an event created with one paragraph: under 60 ms', () => {
    const timed = rounds(
      60,
      () => undefined,
      (i) => {
        const who = pick(S.characters);
        const v = pick(values);
        w.edit(WIKI, AGENT, [
          {
            op: 'create_entity',
            ref: '$e',
            type: 'event',
            name: `Vigil of ${freshWord('Ru')}`,
            distinct: true,
          },
          {
            op: 'set_fact',
            subject: '$e',
            property: 'date',
            value: { date: { kind: 'year', year: Y - 10 - (i & 63) } },
          },
          { op: 'create_document', ref: '$d', entity: '$e', name: 'Description', description: true },
          {
            op: 'insert_block',
            document: '$d',
            content: {
              type: 'paragraph',
              content: [
                { type: 'mention', entity: who, words: w.entity(WIKI, who).name },
                { type: 'text', text: ' kept the vigil among the ' },
                { type: 'mention', entity: v.uid, words: v.name },
                { type: 'text', text: ' of the hills.' },
              ],
            },
          },
        ]);
      },
    );
    budget('PERF-1 event created with one paragraph', timed, 60);
  });
});
