/**
 * W3b (ADR 0114): the budgets of the live checks, at the 95th percentile on the fixture world at three times Arkona's
 * estimated size, through the path an agent's tool call takes. Each edit adds prose with a proper name (resolved as not
 * an entity, so the names phase does its full work) and a dated fact (so the life-span check has something to judge):
 *
 * - a one-block edit applied with all the live checks (names, integrity, life spans, prose against facts, deductions):
 *   under 60 ms (PERF-4: 300 until December 2026);
 * - the checks on a revision across 50 entities (the whole revision previewed in words and applied, checks
 *   included): under 2.5 s (PERF-4: 5 s until December 2026).
 *
 * The checks' own share is reported beside each (the same kind of revision through a connection with the checks off).
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { DateSpec } from '../../../src/wiki/dates.js';
import { blocksToMarkdown } from '../../../src/wiki/markdown.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const path = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as {
  characters: string[];
  documents: string[];
  words: string[];
};
const WIKI = 'arkona';
const rnd = uniform(4_313);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const run = Math.floor(Date.now() / 1000).toString(36);
const Y = 1_250_918; // the fixture world's present (4A 611)

/** A name of letters only, new to the world on every call: the names phase must find it and its resolution. */
let named = 0;
const freshName = (): string => {
  let n = named++;
  let s = '';
  do {
    s += 'bcdfghjklmnprstvz'[n % 17]! + 'aeiou'[Math.floor(n / 17) % 5]!;
    n = Math.floor(n / 85);
  } while (n > 0);
  return `Qa${s}${run.replace(/\d/g, '')}`;
};

let w: WikiService;
/** The same world through a connection with the live checks off, for the checks' share. */
let unchecked: WikiService;
beforeAll(() => {
  w = WikiService.open(path, { liveChecks: true });
  unchecked = WikiService.open(path, { liveChecks: false });
});
afterAll(() => {
  unchecked.close();
  w.close();
  summarise('Wiki performance budgets (W3b: live checks)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

/** A paragraph block of a document, as annotated Markdown. */
function paragraphOf(svc: WikiService, doc: string): { uid: string; markdown: string } | null {
  const d = svc.document(doc);
  const b = d.blocks.find(
    (x) => x.content.type === 'paragraph' && x.text.length > 20 && x.content.frames === undefined,
  );
  if (!b) return null;
  return { uid: b.uid, markdown: blocksToMarkdown([b], svc.markdownContext()) };
}

/** One entity's share of an edit: a sentence naming someone new (resolved), and a dated fact. */
function editOps(svc: WikiService, e: string, doc: string, tag: string): Record<string, unknown>[] {
  const p = paragraphOf(svc, doc)!;
  const who = freshName();
  const md = p.markdown.replace(
    /\n([^\n]+)$/,
    (_, t: string) => `\n${t} The courier ${who} carried word of it ${tag}.`,
  );
  const year = Y - 1 - Math.floor(rnd() * 40);
  const start: DateSpec = { kind: 'year', year };
  return [
    ...svc.planMarkdown(WIKI, { document: doc, markdown: md }).ops,
    { op: 'resolve_name', name: who, notEntity: 'a passing courier, unnamed elsewhere (perf)' },
    { op: 'set_fact', subject: e, property: 'soul', value: { text: `soul ${tag}` }, start },
  ];
}

const withDocs = () =>
  S.characters
    .map((e) => ({ e, doc: w.entity(WIKI, e).documents[0]?.uid }))
    .filter((x): x is { e: string; doc: string } => x.doc !== undefined && paragraphOf(w, x.doc) !== null)
    .slice(0, 600);

describe('the live checks (W3b)', () => {
  it('a one-block edit applied with all the live checks: under 60 ms', () => {
    const xs = withDocs();
    const one = (svc: WikiService, i: number) => {
      const x = pick(xs);
      const r = svc.edit(WIKI, { author: 'mcp:perf/writer' }, editOps(svc, x.e, x.doc, `${run}-${i}`));
      svc.revisionInWords(r.revision);
      return r;
    };
    let checked = 0;
    const timed = sample(200, (i) => {
      if (one(w, i).checked) checked++;
    });
    expect(checked).toBeGreaterThan(0);
    const m = budget('W3b one-block edit with live checks', timed, 60);
    const base = sample(100, (i) => void one(unchecked, 1_000 + i));
    const b = budget('W3b one-block edit, checks off (for the checks’ share)', base, null);
    console.log(`  the checks’ share at p50: ${(m.p50 - b.p50).toFixed(2)} ms`);
  });

  it('the checks on a revision across 50 entities (previewed in words, applied): under 2.5 s', () => {
    const xs = withDocs();
    const fifty = (svc: WikiService, i: number) => {
      const rev = svc.openRevision(WIKI, {
        author: 'mcp:perf/writer',
        summary: `W3b 50 entities ${run} ${i}`,
      });
      const seen = new Set<string>();
      while (seen.size < 50) {
        const x = pick(xs);
        if (seen.has(x.e)) continue;
        seen.add(x.e);
        svc.addOperations(rev, editOps(svc, x.e, x.doc, `${run}-${i}-${seen.size}`));
      }
      const p = svc.previewInWords(rev);
      expect(p.changes.length).toBeGreaterThanOrEqual(50);
      return svc.apply(rev);
    };
    const timed = sample(8, (i) => void expect(fifty(w, i).checked).toBe(true), 1);
    const m = budget('W3b checks on a revision across 50 entities', timed, 2_500);
    const base = sample(4, (i) => void fifty(unchecked, 100 + i), 1);
    const b = budget('W3b revision across 50 entities, checks off (for the checks’ share)', base, null);
    console.log(`  the checks’ share at p50: ${(m.p50 - b.p50).toFixed(0)} ms`);
  });
});
