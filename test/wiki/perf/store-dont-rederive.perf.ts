/**
 * Performance review of December 2026 (docs/reviews/2026-12-performance-audit.md), "store it, don't
 * re-derive it": the budgets guarding the paths this work changed, on the fixture world at three
 * times Arkona's estimated size.
 *
 * - A one-block prose apply with all the live checks: under 60 ms at p95 (the W3b budget; PERF-4: 300 until December 2026). The
 *   prose check's identity vocabulary is now built once per wiki and cached behind the stamp of
 *   the facts and aliases it is built from (finding 1), so the applies after the first no longer
 *   pay a whole-wiki vocabulary build inside the apply transaction.
 * - `wiki_sweep next` (five entities): under 100 ms at p95 (the sweep budget). The queue now reads
 *   the ranking maintained on write in `sweep_rank` (finding 3) instead of re-deriving every
 *   candidate's latest revision from its whole history on each handout.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { blocksToMarkdown } from '../../../src/wiki/markdown.js';
import { WikiService } from '../../../src/wiki/service.js';
import { Sweeps } from '../../../src/wiki/sweep.js';
import { MULTIPLIER, record, stats, summarise } from './results.js';
import { uniform } from './world.js';

const path = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as {
  characters: string[];
  documents: string[];
  words: string[];
};
const WIKI = 'arkona';
const rnd = uniform(9_117);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const run = Math.floor(Date.now() / 1000).toString(36);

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
beforeAll(() => {
  w = WikiService.open(path, { liveChecks: true });
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (store it, don’t re-derive it)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

/** A paragraph block of a document, as annotated Markdown. */
function paragraphOf(doc: string): { uid: string; markdown: string } | null {
  const d = w.document(doc);
  const b = d.blocks.find(
    (x) => x.content.type === 'paragraph' && x.text.length > 20 && x.content.frames === undefined,
  );
  if (!b) return null;
  return { uid: b.uid, markdown: blocksToMarkdown([b], w.markdownContext()) };
}

describe('store it, don’t re-derive it', () => {
  it('a one-block prose apply with all the live checks: under 60 ms', () => {
    const docs = S.documents.filter((d) => paragraphOf(d) !== null).slice(0, 60);
    expect(docs.length).toBeGreaterThan(10);
    const timed: number[] = [];
    for (let i = 0; i < 25; i++) {
      const doc = pick(docs);
      const p = paragraphOf(doc)!;
      const who = freshName();
      const md = p.markdown.replace(
        /\n([^\n]+)$/,
        (_, t: string) => `\n${t} The courier ${who} carried word of it (${run}-${i}).`,
      );
      const ops: Record<string, unknown>[] = [
        ...w.planMarkdown(WIKI, { document: doc, markdown: md }).ops,
        { op: 'resolve_name', name: who, notEntity: 'a passing courier, unnamed elsewhere (perf)' },
      ];
      const t = performance.now();
      const r = w.edit(WIKI, { author: 'mcp:perf/writer' }, ops);
      timed.push(performance.now() - t);
      expect(r.checked).toBe(true);
    }
    budget('One-block prose apply with live checks (vocabulary cached)', timed, 60);
  });

  it('wiki_sweep next (five entities) over the maintained ranking: under 100 ms', () => {
    const s = new Sweeps(w, WIKI);
    const nexts: number[] = [];
    let runUid: string | undefined;
    for (let i = 0; i < 40; i++) {
      const t = performance.now();
      const r = s.next({ ...(runUid ? { run: runUid } : {}), limit: 5, cap: 1_000_000 });
      nexts.push(performance.now() - t);
      runUid = r.run;
      const first = r.entities[0];
      expect(first, 'an entity handed out').toBeDefined();
      s.record({ run: runUid, entity: first!.entity, outcome: 'clean' });
    }
    budget('Sweep next (5 entities, stored ranking)', nexts, 100);
  });
});
