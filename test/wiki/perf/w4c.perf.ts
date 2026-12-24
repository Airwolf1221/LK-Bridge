/**
 * W4c.1 (ADR 0122): the owner's save from the reader's editor, at the 95th percentile on the fixture world at three
 * times Arkona's estimated size, through the function the save endpoint calls (`saveDocument`):
 *
 * - a one-block save with all the live checks (the paragraph gains a sentence with a proper name new to the world, left
 *   unlinked, so the names phase finds it and files an `unlinked_name` finding): under 60 ms
 *   (PERF-4: 300 until December 2026).
 *
 * Opening the document for the editor (`editorDocument`) is measured too, and reported without a budget.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { BlockContent, Inline } from '../../../src/wiki/content.js';
import { editorDocument, saveDocument } from '../../../src/wiki/owner-edit.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';
import { uniform } from './world.js';

const path = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as { documents: string[] };
const WIKI = 'arkona';
const rnd = uniform(4_031);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const run = Math.floor(Date.now() / 1000)
  .toString(36)
  .replace(/\d/g, '');

/** A name of letters only, new to the world on every call. */
let named = 0;
const freshName = (): string => {
  let n = named++;
  let s = '';
  do {
    s += 'bcdfghjklmnprstvz'[n % 17]! + 'aeiou'[Math.floor(n / 17) % 5]!;
    n = Math.floor(n / 85);
  } while (n > 0);
  return `Ve${s}${run}`;
};

let w: WikiService;
beforeAll(() => {
  w = WikiService.open(path, { liveChecks: true });
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (W4c.1: the owner’s editor)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

type Para = { type: 'paragraph'; content: Inline[] };
const isPara = (c: BlockContent): c is BlockContent & Para =>
  c.type === 'paragraph' && Array.isArray((c as { content?: unknown }).content);

/** Documents with a plain paragraph of some length to edit. */
const editable = () =>
  S.documents
    .filter((doc) =>
      editorDocument(w, WIKI, doc).blocks.some((b) => isPara(b.content) && b.content.content.length > 0),
    )
    .slice(0, 600);

describe('the owner’s editor (W4c.1)', () => {
  it('a one-block owner save with the live checks: under 60 ms', () => {
    const docs = editable();
    expect(docs.length).toBeGreaterThan(0);
    const opened: number[] = [];
    const saved: number[] = [];
    let unlinked = 0;
    const one = (i: number) => {
      const doc = pick(docs);
      let t = performance.now();
      const ed = editorDocument(w, WIKI, doc);
      const open = performance.now() - t;
      const b = ed.blocks.find((x) => isPara(x.content) && x.content.content.length > 0)!;
      const para = b.content as Para;
      const content: Para = {
        ...para,
        content: [...para.content, { type: 'text', text: ` Later ${freshName()} wrote of it (${i}).` }],
      };
      t = performance.now();
      const r = saveDocument(w, WIKI, {
        document: ed.document.uid,
        order: ed.blocks.map((x) => x.uid),
        blocks: [{ uid: b.uid, content }],
        base: Object.fromEntries(ed.blocks.map((x) => [x.uid, x.version])),
      });
      const save = performance.now() - t;
      expect(r.operations).toBe(1);
      if (i < 0) return;
      opened.push(open);
      saved.push(save);
      if (r.unlinked.length) unlinked++;
    };
    for (let i = 0; i < 20; i++) one(-1 - i);
    for (let i = 0; i < 200; i++) one(i);
    expect(unlinked).toBeGreaterThan(0);
    budget('W4c.1 one-block owner save with live checks', saved, 60);
    budget('W4c.1 opening a document for the editor', opened, null);
  });
});
