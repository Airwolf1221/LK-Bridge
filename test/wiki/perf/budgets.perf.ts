/**
 * W1 (ADR 0104; docs/PLAN-v4.md, "Performance budgets"): the wiki's budgets, measured at the 95th percentile on the
 * fixture world at three times Arkona's estimated size. Each is an acceptance criterion of W1; the raw numbers go to
 * WIKI_PERF_OUT and the CI job summary.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { DateSpec } from '../../../src/wiki/dates.js';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

const path = inject('wikiPerfWorld');
const S = JSON.parse(readFileSync(`${path}.sample.json`, 'utf8')) as {
  counts: Record<string, number>;
  buildMs: number;
  characters: string[];
  places: string[];
  events: string[];
  anchorDates: string[];
  documents: string[];
  blocks: string[];
  words: string[];
};
const WIKI = 'arkona';
const Y = 1_250_918;
const rnd = uniform(97);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const year = (y: number): DateSpec => ({ kind: 'year', year: y });

let w: WikiService;
beforeAll(() => {
  w = WikiService.open(path);
});
afterAll(() => {
  w.close();
  summarise(
    'Wiki performance budgets (W1)',
    `Fixture world: ${Object.entries(S.counts)
      .map(([k, v]) => `${k} ${v.toLocaleString('en-GB')}`)
      .join(', ')}; built in ${(S.buildMs / 1000).toFixed(1)} s. Budget multiplier ${MULTIPLIER}.`,
  );
});

const budget = (name: string, xs: number[], limit: number | null, unit: 'ms' | 'MB' = 'ms') => {
  const m = record({ name, unit, ...stats(xs), budget: limit });
  console.log(
    `${name}: p50 ${m.p50.toFixed(2)} ${unit}, p95 ${m.p95.toFixed(2)} ${unit}, max ${m.max.toFixed(2)} ${unit}`,
  );
  if (limit !== null)
    expect(m.p95, `${name} p95 (budget ${limit} ${unit} × ${MULTIPLIER})`).toBeLessThanOrEqual(
      limit * MULTIPLIER,
    );
};

describe('reading', () => {
  it('as-of one entity: under 50 ms', () => {
    const xs = sample(500, () => {
      w.asOf(WIKI, pick(S.characters), year(Y - Math.floor(rnd() * 1500)));
    });
    budget('as-of one entity', xs, 50);
  });

  it('as-of a whole property across the wiki (the when-true index): reported', () => {
    const props = ['controlled_by', 'living', 'title', 'residence', 'name'];
    const xs = sample(300, () => {
      w.holdersAsOf(WIKI, pick(props), year(Y - Math.floor(rnd() * 2000)), { limit: 1000 });
    });
    budget('as-of a property across the wiki', xs, null);
  });

  it('full-text search: under 100 ms', () => {
    const names = w.db
      .prepare<[], { display_name: string }>('SELECT display_name FROM entities WHERE id % 7 = 0 LIMIT 2000')
      .all()
      .map((r) => r.display_name);
    // What is searched for: names (whole, or a first word typed so far), words of the text, and two-word phrases.
    const query = () => {
      const r = rnd();
      if (r < 0.4) return pick(names);
      if (r < 0.55)
        return pick(names)
          .split(' ')[0]!
          .slice(0, 4 + Math.floor(rnd() * 3));
      if (r < 0.8) return pick(S.words);
      return `${pick(S.words)} ${pick(S.words)}`;
    };
    const xs = sample(500, () => {
      w.search(WIKI, query());
    });
    budget('full-text search', xs, 100);
  });

  it('full-text search, worst case (the commonest word, in nearly every block): reported', () => {
    const xs = sample(
      20,
      () => {
        w.search(WIKI, 'the');
      },
      2,
    );
    budget('full-text search, worst case (“the”)', xs, null);
  });

  it('impact of one change: under 200 ms', () => {
    const xs = sample(300, (i) => {
      w.impact(i % 2 === 0 ? pick(S.anchorDates) : pick(S.characters));
    });
    budget('impact of one change', xs, 200);
  });
});

describe('writing', () => {
  it('saving a one-block edit: under 300 ms', () => {
    const xs = sample(300, (i) => {
      w.edit(WIKI, { author: 'perf' }, [
        {
          op: 'edit_block',
          block: pick(S.blocks),
          content: {
            type: 'paragraph',
            content: [
              { type: 'text', text: `${pick(S.words)} ${pick(S.words)} edited ${i}. ${pick(S.words)}.` },
            ],
          },
        },
      ]);
    });
    budget('saving a one-block edit', xs, 300);
  });

  it('moving an event, its anchored facts following: reported', () => {
    const xs = sample(100, () => {
      w.edit(WIKI, { author: 'perf' }, [
        { op: 'set_fact', fact: pick(S.anchorDates), value: { date: year(Y - Math.floor(rnd() * 50)) } },
      ]);
    });
    budget('moving an event (anchored facts follow)', xs, null);
  });

  it('applying a 50-entity revision: under 5 s', () => {
    // Unique across runs on a reused world (WIKI_PERF_DB): document names must not clash with an earlier run's, and
    // each rename must begin after the name it ends (the next free year is kept beside the world).
    const yearFile = `${path}.rename-year`;
    let n = existsSync(yearFile) ? Number(readFileSync(yearFile, 'utf8')) : 1;
    const xs = sample(
      10,
      () => {
        const ops: Record<string, unknown>[] = [];
        for (let k = 0; k < 50; k++) {
          const e = pick(S.characters);
          n++;
          ops.push({
            op: 'rename_entity',
            entity: e,
            name: `Renamed ${n} ${pick(S.words)}`,
            // Each rename later than any before it (a rename must begin after the name it ends began).
            start: year(Y + n),
          });
          ops.push({ op: 'set_fact', subject: e, property: 'soul', value: { text: `soul ${n}` } });
          ops.push({ op: 'create_document', ref: `$d${k}`, entity: e, name: `Revision notes ${n}` });
          for (let b = 0; b < 3; b++)
            ops.push({
              op: 'insert_block',
              document: `$d${k}`,
              content: {
                type: 'paragraph',
                content: [
                  { type: 'text', text: `${pick(S.words)} ${pick(S.words)} ${pick(S.words)}. ` },
                  { type: 'mention', entity: pick(S.places), words: pick(S.words) },
                ],
              },
            });
        }
        const r = w.edit(WIKI, { author: 'perf', summary: '50 entities' }, ops);
        expect(r.changes).toBeGreaterThanOrEqual(50 * 5);
      },
      1,
    );
    writeFileSync(yearFile, String(n + 1));
    budget('applying a 50-entity revision', xs, 5_000);
  });
});

describe('the process', () => {
  const probe = fileURLToPath(new URL('./probe.ts', import.meta.url));
  const run = (mode: string) =>
    execFileSync(process.execPath, ['--import', 'tsx', probe, mode, path], {
      encoding: 'utf8',
      maxBuffer: 1 << 20,
    });

  it('cold start, a new process to its first answer: under 10 s', () => {
    w.close();
    const total: number[] = [];
    const store: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const out = JSON.parse(run('cold').trim().split('\n').at(-1)!) as {
        openMs: number;
        firstAnswerMs: number;
      };
      total.push(performance.now() - t);
      store.push(out.openMs + out.firstAnswerMs);
    }
    w = WikiService.open(path);
    budget('cold start (process start to first answer)', total, 10_000);
    budget('cold start (store open and first answer only)', store, null);
  });

  it('steady memory under a mixed workload: under 1 GB', () => {
    const out = JSON.parse(run('steady').trim().split('\n').at(-1)!) as {
      rssBytes: number;
      maxRssBytes: number;
    };
    budget('steady memory (resident, mixed workload)', [out.rssBytes / 1e6], 1_000, 'MB');
    budget('peak memory (maximum resident)', [out.maxRssBytes / 1e6], null, 'MB');
  });
});
