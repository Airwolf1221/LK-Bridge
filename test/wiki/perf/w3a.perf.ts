/**
 * W3a (ADR 0113): the budgets of agents' writes, at the 95th percentile on the fixture world at three times Arkona's
 * estimated size, each through the path an agent's tool call takes (annotated Markdown planned into operations, the
 * revision applied, its changes said in words):
 *
 * - a one-block edit applied: under 60 ms (PERF-4: 300 until December 2026);
 * - a revision across 50 entities (Markdown edits and facts; previewed in words, then applied): under 2.5 s
 *   (PERF-4: 5 s until December 2026);
 * - merging two entities, one with 20 documents and 200 incoming references: under 2 s (each merge then reverted);
 * - a lossless round trip of a document of about 200,000 characters (written as annotated Markdown and read back to no
 *   operations): under 1 s.
 *
 * WRITE-1 (ADR 0164): the same, with an agent's read: `wiki_read`'s page (its anchors marked), a one-block edit from a
 * marked read (compared three ways), and the 200,000-character document sent back as read after another change to it
 * (every passage compared with the history at its mark), within the same budgets.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { BlockContent } from '../../../src/wiki/content.js';
import { blocksToMarkdown } from '../../../src/wiki/markdown.js';
import { markdownPage } from '../../../src/wiki/markdown-page.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const path = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as {
  characters: string[];
  places: string[];
  documents: string[];
  blocks: string[];
  words: string[];
};
const WIKI = 'arkona';
const rnd = uniform(311);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const run = Math.floor(Date.now() / 1000).toString(36);

let w: WikiService;
beforeAll(() => {
  w = WikiService.open(path);
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (W3a: agents’ writes)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
};

const words = (n: number) => Array.from({ length: n }, () => pick(S.words)).join(' ');
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** A paragraph block of a document, with its document. */
function paragraphOf(doc: string): { uid: string; markdown: string } | null {
  const d = w.document(doc);
  const b = d.blocks.find(
    (x) => x.content.type === 'paragraph' && x.text.length > 20 && x.content.frames === undefined,
  );
  if (!b) return null;
  return { uid: b.uid, markdown: blocksToMarkdown([b], w.markdownContext()) };
}

describe('agents’ writes (W3a)', () => {
  it('a one-block edit applied (annotated Markdown, planned, applied, in words): under 60 ms', () => {
    const docs = S.documents.filter((d) => paragraphOf(d) !== null).slice(0, 400);
    const xs = sample(200, (i) => {
      const doc = pick(docs);
      const p = paragraphOf(doc)!;
      const md = p.markdown.replace(/\n([^\n]+)$/, (_, t: string) => `\n${t} Edited ${run} ${i}.`);
      const plan = w.planMarkdown(WIKI, { document: doc, markdown: md });
      const r = w.edit(WIKI, { author: 'mcp:perf/writer' }, plan.ops);
      w.revisionInWords(r.revision);
    });
    budget('W3a one-block edit applied', xs, 60);
  });

  it('a revision across 50 entities (Markdown and facts, previewed in words, applied): under 2.5 s', () => {
    const withDocs = S.characters
      .map((e) => ({ e, doc: w.entity(WIKI, e).documents[0]?.uid }))
      .filter((x): x is { e: string; doc: string } => x.doc !== undefined && paragraphOf(x.doc) !== null)
      .slice(0, 600);
    const xs = sample(
      8,
      (i) => {
        const rev = w.openRevision(WIKI, { author: 'mcp:perf/writer', summary: `50 entities ${run} ${i}` });
        const seen = new Set<string>();
        while (seen.size < 50) {
          const x = pick(withDocs);
          if (seen.has(x.doc)) continue;
          seen.add(x.doc);
          const p = paragraphOf(x.doc)!;
          const md = p.markdown.replace(/\n([^\n]+)$/, (_, t: string) => `\n${t} Revised ${run} ${i}.`);
          w.addOperations(rev, [
            ...w.planMarkdown(WIKI, { document: x.doc, markdown: md }).ops,
            { op: 'set_fact', subject: x.e, property: 'soul', value: { text: `soul ${run} ${i}` } },
          ]);
        }
        const p = w.previewInWords(rev);
        expect(p.changes.length).toBeGreaterThanOrEqual(50);
        w.apply(rev);
      },
      1,
    );
    budget('W3a revision across 50 entities', xs, 2_500);
  });

  it('merging an entity with 20 documents and 200 incoming references: under 2 s (each reverted)', () => {
    const xs: number[] = [];
    for (let i = -1; i < 10; i++) {
      // Set-up, not timed: the entity, its 20 documents, and 200 blocks elsewhere mentioning it.
      const ops: Record<string, unknown>[] = [
        { op: 'create_entity', ref: '$from', type: 'place', name: `Merged ${run} ${i}`, distinct: true },
      ];
      for (let d = 0; d < 20; d++) {
        ops.push({ op: 'create_document', ref: `$d${d}`, entity: '$from', name: `Part ${d}` });
        for (let b = 0; b < 5; b++)
          ops.push({ op: 'insert_block', document: `$d${d}`, content: para(words(40)) });
      }
      const into = pick(S.places);
      for (let k = 0; k < 200; k++)
        ops.push({
          op: 'insert_block',
          document: pick(S.documents),
          content: {
            type: 'paragraph',
            content: [
              { type: 'text', text: `${words(6)} ` },
              { type: 'mention', entity: '$from', words: words(2) },
              { type: 'text', text: '.' },
            ],
          },
        });
      const made = w.edit(WIKI, { author: 'perf' }, ops);
      const from = made.refs.$from!;
      const t = performance.now();
      const m = w.edit(WIKI, { author: 'mcp:perf/writer', summary: 'merge' }, [
        { op: 'merge_entities', from, into },
      ]);
      const ms = performance.now() - t;
      if (i >= 0) xs.push(ms);
      w.revert(WIKI, m.revision, { author: 'perf' });
    }
    budget('W3a merge (20 documents, 200 incoming references)', xs, 2_000);
  });

  it('a lossless round trip of a ~200,000-character document: under 1 s', () => {
    // Set-up, not timed: a document of mixed blocks (headings, marked prose with mentions, lists, a table, quotes).
    const ops: Record<string, unknown>[] = [
      { op: 'create_document', ref: '$doc', entity: pick(S.places), name: `Long chronicle ${run}` },
    ];
    let chars = 0;
    let k = 0;
    while (chars < 200_000) {
      const r = k % 10;
      let content: BlockContent;
      if (r === 0) content = { type: 'heading', level: 2, content: [{ type: 'text', text: words(4) }] };
      else if (r === 7)
        content = {
          type: 'table',
          headerRow: true,
          rows: Array.from({ length: 6 }, () =>
            Array.from({ length: 3 }, () => [{ type: 'text' as const, text: words(3) }]),
          ),
        };
      else if (r === 8)
        content = {
          type: 'list',
          ordered: false,
          items: Array.from({ length: 4 }, () => ({ content: [{ type: 'text' as const, text: words(12) }] })),
        };
      else
        content = {
          type: 'paragraph',
          content: [
            { type: 'text', text: `${words(30)} ` },
            { type: 'text', text: words(4), marks: ['bold'] },
            { type: 'text', text: ` ${words(10)} ` },
            { type: 'mention', entity: pick(S.characters), words: words(2) },
            { type: 'text', text: `. ${words(20)}.` },
          ],
        };
      ops.push({
        op: 'insert_block',
        document: '$doc',
        ...(k > 0 ? { after: `$b${k - 1}` } : {}),
        ref: `$b${k}`,
        content,
      });
      chars += JSON.stringify(content).length / 1.6;
      k++;
    }
    const doc = w.edit(WIKI, { author: 'perf' }, ops).refs.$doc!;
    const size = w.document(doc).blocks.reduce((n, b) => n + b.text.length, 0);
    console.log(`  round-trip document: ${k} blocks, ${size.toLocaleString('en-GB')} characters of text`);

    const xs = sample(
      20,
      () => {
        const d = w.document(doc);
        const markdown = blocksToMarkdown(d.blocks, w.markdownContext());
        const plan = w.planMarkdown(WIKI, { document: doc, markdown, section: doc });
        if (plan.ops.length !== 0)
          throw new Error(`the round trip is not lossless: ${plan.ops.length} operations`);
      },
      2,
    );
    budget('W3a lossless round trip (~200,000 characters)', xs, 1_000);

    // WRITE-1 (ADR 0164): read as an agent reads it (each anchor marked), a passage changed by someone else since, and
    // sent back whole: every passage compared with the history at its mark, the newer one left as it is.
    const d = w.document(doc);
    const read = blocksToMarkdown(d.blocks, { ...w.markdownContext(), readMark: w.readMark() });
    const other = d.blocks.find((b) => b.content.type === 'paragraph')!;
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: other.uid, content: para(`Changed by the owner ${run}.`) },
    ]);
    const marked = sample(
      20,
      () => {
        const plan = w.planMarkdown(
          WIKI,
          { document: doc, markdown: read, section: doc },
          undefined,
          undefined,
          true,
        );
        if (plan.ops.length !== 0)
          throw new Error(`a passage sent as read was changed: ${plan.ops.length} operations`);
      },
      2,
    );
    budget('WRITE-1 a ~200,000-character document sent back as read (compared at its marks)', marked, 1_000);
  });
});

describe('agents’ writes from a marked read (WRITE-1)', () => {
  it('a page of wiki_read, its anchors marked: under 100 ms', () => {
    const docs = S.documents.slice(0, 400);
    const xs = sample(200, () => {
      const d = w.document(pick(docs));
      markdownPage({ ...w.markdownContext(), readMark: w.readMark() }, d.blocks, 12_000);
    });
    budget('WRITE-1 a page of wiki_read (marked)', xs, 100);
  });

  it('a one-block edit from a marked read (compared three ways, applied): under 60 ms', () => {
    const docs = S.documents
      .filter((d) => paragraphOf(d) !== null && w.document(d).blocks.length > 1)
      .slice(0, 400);
    const xs = sample(200, (i) => {
      const doc = pick(docs);
      const d = w.document(doc);
      const p = paragraphOf(doc)!;
      const mark = w.readMark();
      const md = blocksToMarkdown(
        d.blocks.filter((b) => b.uid === p.uid),
        { ...w.markdownContext(), readMark: mark },
      ).replace(/\n([^\n]+)$/, (_, t: string) => `\n${t} Marked ${run} ${i}.`);
      const plan = w.planMarkdown(WIKI, { document: doc, markdown: md }, undefined, undefined, true);
      const r = w.edit(WIKI, { author: 'mcp:perf/writer' }, plan.ops);
      w.revisionInWords(r.revision);
    });
    budget('WRITE-1 one-block edit from a marked read applied', xs, 60);
  });
});
