/**
 * W4a (ADR 0119): the reading view's budgets, at the 95th percentile on the fixture world at three times Arkona's
 * estimated size, through the same functions the reader's endpoints call:
 *
 * - an entity page's data (header, identity facts as of the date, lives, portrait, tabs, sidebar): under 25 ms (PERF-4: 100 until December 2026);
 * - a document's HTML from the cache (references filled in as they stand): under 5 ms (PERF-4: 20 until December 2026);
 * - a cold render of the largest document (Arkona's is about 150,000 characters): under 60 ms (PERF-4: 500 until December 2026);
 * - the reader's search (names with "formerly", passages, facts): under 30 ms (PERF-4: 100 until December 2026);
 * - R2.2 (ADR 0152): within the page's budget, the generated tabs' counts (under 10 ms alone), and a link's preview
 *   card (under 30 ms);
 * - DASH-10: Browse (a page of a type, every filter's counts judged at the date, as each page judges its facts), at the
 *   present and at an earlier date, with and without a filter: under 50 ms once the date has been read (the next page,
 *   another filter), and under 200 ms the first time at a date after a change.
 *
 * The world's very largest document (the generated chronology, several times Arkona's largest) is rendered cold too,
 * and reported without a budget.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  browse,
  clearIdentityCache,
  entityPage,
  generatedTabs,
  linkPreview,
  readDate,
  resolve,
  search,
  type ReaderDate,
} from '../../../src/wiki/reader.js';
import { clearRenderCache, renderDocument } from '../../../src/wiki/render.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const path = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as {
  characters: string[];
  places: string[];
  documents: string[];
  words: string[];
};
const WIKI = 'arkona';
/** Arkona's largest document, in characters of text (the brief's figure); the budgeted cold render is the world's
 * largest document at or under a tenth more than it. */
const LARGEST = 150_000;
const rnd = uniform(4_119);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

let w: WikiService;
let date: ReaderDate;
beforeAll(() => {
  w = WikiService.open(path);
  // The fixture world's present (4A 611), named: the world may have no present set.
  date = readDate(w, WIKI, '4A 611');
});
afterAll(() => {
  w.close();
  summarise('Wiki performance budgets (W4a: the reading view)', `Budget multiplier ${MULTIPLIER}.`);
});

const budget = (name: string, xs: number[], limit: number | null) => {
  const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
  console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms, max ${m.max.toFixed(2)} ms`);
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ms × ${MULTIPLIER})`).toBeLessThanOrEqual(limit * MULTIPLIER);
  return m;
};

/** Documents by their text's length, largest first. */
function sizes(): { uid: string; chars: number; blocks: number }[] {
  return w.db
    .prepare<[], { uid: string; chars: number; blocks: number }>(
      `SELECT d.uid, SUM(length(b.text)) AS chars, COUNT(*) AS blocks
         FROM documents d JOIN blocks b ON b.document_id = d.id AND b.deleted = 0
        WHERE d.deleted = 0
        GROUP BY d.id ORDER BY chars DESC`,
    )
    .all();
}

describe('the reading view', () => {
  it('an entity page’s data: under 25 ms', () => {
    const people = [...S.characters, ...S.places];
    const xs = sample(300, () => {
      // As the reader's route asks (R1.1, ADR 0151): a life's address opens its person's page.
      const p = entityPage(w, WIKI, pick(people), date, { onPerson: true });
      expect(p.name.name.length).toBeGreaterThan(0);
    });
    budget('Reader: an entity page’s data', xs, 25);
  });

  // R2.2 (ADR 0152, part 7): the page's data now works out which generated tabs hold something; those looks are
  // inside the page's budget above, and measured alone here (a small share of it).
  it('the generated tabs’ counts, within the page’s budget: under 10 ms', () => {
    const people = [...S.characters, ...S.places];
    const xs = sample(300, () => {
      const e = w.store.entity(resolve(w, WIKI, pick(people)).uid);
      const tabs = generatedTabs(w, w.wiki(WIKI).id, e, false);
      expect(Array.isArray(tabs)).toBe(true);
    });
    budget('Reader: the generated tabs’ counts', xs, 10);
  });

  // DASH-10: the counts now follow the date (each fact judged as its page judges it), so they are measured with the page.
  it('Browse, its counts judged at the date: under 50 ms, and 200 ms the first time', () => {
    const earlier = readDate(w, WIKI, '4A 400');
    const species = browse(w, WIKI, date, { type: 'character', limit: 1 }).facets.species[0]?.value;
    const asks = [
      { d: date, f: {} },
      { d: date, f: { type: 'character' } },
      { d: earlier, f: { type: 'character' } },
      { d: date, f: { type: 'character', ...(species ? { species } : {}) } },
      { d: earlier, f: { type: 'place', text: 'a' } },
    ];
    const run = (i: number) => {
      const a = asks[(i < 0 ? -i : i) % asks.length]!;
      expect(browse(w, WIKI, a.d, a.f).total).toBeGreaterThanOrEqual(0);
    };
    budget('Reader: Browse with its counts, the date read before', sample(100, run), 50);
    const cold = sample(
      30,
      (i) => {
        clearIdentityCache(w);
        run(i);
      },
      3,
    );
    budget('Reader: Browse with its counts, the first time at a date', cold, 200);
  });

  it('a link’s preview card: under 30 ms', () => {
    const people = [...S.characters, ...S.places];
    const xs = sample(300, () => {
      expect(linkPreview(w, WIKI, pick(people), date).name.length).toBeGreaterThan(0);
    });
    budget('Reader: a link’s preview', xs, 30);
  });

  it('a document’s HTML from the cache: under 5 ms', () => {
    const docs = Array.from({ length: 200 }, () => pick(S.documents));
    for (const d of docs) renderDocument(w, WIKI, d);
    const xs = sample(500, (i) => {
      const r = renderDocument(w, WIKI, docs[(i < 0 ? -i : i) % docs.length]!);
      expect(r.cached).toBe(true);
    });
    budget('Reader: a document’s HTML, cached', xs, 5);
  });

  it('a cold render of the largest document (about 150,000 characters): under 60 ms', () => {
    const all = sizes();
    const largest = all.find((d) => d.chars <= LARGEST * 1.1) ?? all[all.length - 1]!;
    console.log(
      `Largest document within Arkona's size: ${largest.chars.toLocaleString('en-GB')} characters in ${largest.blocks} blocks`,
    );
    expect(largest.chars).toBeGreaterThan(LARGEST * 0.5);
    const xs = sample(
      30,
      () => {
        clearRenderCache(w);
        const r = renderDocument(w, WIKI, largest.uid);
        expect(r.cached).toBe(false);
      },
      3,
    );
    budget('Reader: the largest document, rendered cold', xs, 60);

    // The world's very largest, several times Arkona's: reported, not budgeted.
    const huge = all[0]!;
    if (huge.uid !== largest.uid) {
      const ys = sample(
        5,
        () => {
          clearRenderCache(w);
          renderDocument(w, WIKI, huge.uid);
        },
        1,
      );
      budget(
        `Reader: the world's largest document (${huge.chars.toLocaleString('en-GB')} characters), cold`,
        ys,
        null,
      );
    }
  });

  it('the reader’s search: under 30 ms', () => {
    const xs = sample(300, () => {
      search(w, WIKI, pick(S.words));
    });
    budget('Reader: search (names, passages, facts)', xs, 30);
  });
});
