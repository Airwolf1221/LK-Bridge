/**
 * W2a (ADR 0105): the import's budgets. The LK-shaped world (lkworld.ts, streaming) at Arkona's measured size and at
 * three times it, each imported in a fresh process (import-probe.ts) with the bridge database opened read-only:
 *
 * - a full import of the 3× world: under 10 minutes, peak memory (maximum resident set) under 1.5 GB;
 * - the 1× world: reported;
 * - a second run over an unchanged world writes nothing;
 * - then W1's reading budgets on the imported 3× world (as-of, search, impact), so they hold on imported content too.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { WikiService } from '../../../src/wiki/service.js';
import { MULTIPLIER, record, sample, stats, summarise } from './results.js';
import { uniform } from './world.js';

interface Probe {
  scale: number;
  counts: Record<string, number>;
  ms: number;
  maxRssMB: number;
  peakHeapMB: number;
  againMs: number;
  againRevisions: number;
  failures: number;
  revisions: number;
  wiki: { blocks: number; entities: number };
}

const probe = fileURLToPath(new URL('./import-probe.ts', import.meta.url));
const dirs: string[] = [];
const run = (scale: number): { out: Probe; dir: string } => {
  const dir = mkdtempSync(join(tmpdir(), `wiki-import-${scale}x-`));
  dirs.push(dir);
  const text = execFileSync(process.execPath, ['--import', 'tsx', probe, String(scale), dir], {
    encoding: 'utf8',
    maxBuffer: 1 << 22,
    timeout: 900_000,
  });
  return { out: JSON.parse(text.trim().split('\n').at(-1)!) as Probe, dir };
};

const lines: string[] = [];
afterAll(() => {
  summarise('Wiki import (W2a)', lines.join(' '));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const once = (name: string, value: number, unit: 'ms' | 'MB', limit: number | null) => {
  const m = record({ name, unit, ...stats([value]), budget: limit });
  console.log(
    `${name}: ${value.toFixed(1)} ${unit}${limit === null ? '' : ` (budget ${limit} ${unit} × ${MULTIPLIER})`}`,
  );
  if (limit !== null) expect(m.p95, name).toBeLessThanOrEqual(limit * MULTIPLIER);
};

let imported3: string | null = null;

describe('the import', () => {
  it('1× Arkona: reported', () => {
    const { out } = run(1);
    expect(out.failures).toBe(0);
    expect(out.againRevisions).toBe(0);
    lines.push(
      `1×: ${out.counts.pages} pages, ${out.counts.blocks} blocks; ${(out.ms / 1000).toFixed(1)} s, peak ${out.maxRssMB.toFixed(0)} MB.`,
    );
    once('import 1× time', out.ms, 'ms', null);
    once('import 1× peak memory', out.maxRssMB, 'MB', null);
    once('import 1× unchanged re-run', out.againMs, 'ms', null);
  }, 900_000);

  it('3× Arkona: under 10 minutes and 1.5 GB; an unchanged re-run writes nothing', () => {
    const { out, dir } = run(3);
    imported3 = join(dir, 'wiki.db');
    expect(out.failures).toBe(0);
    expect(out.againRevisions).toBe(0);
    // The world is at least three times Arkona on every count the design lists.
    expect(out.counts.pages).toBeGreaterThanOrEqual(3 * 1_607);
    expect(out.counts.blocks).toBeGreaterThanOrEqual(3 * 36_166);
    expect(out.counts.mentions).toBeGreaterThanOrEqual(3 * 2_321);
    expect(out.counts.timelineEvents).toBeGreaterThanOrEqual(3 * 1_356);
    lines.push(
      `3×: ${out.counts.pages} pages, ${out.counts.blocks} blocks; ${(out.ms / 1000).toFixed(1)} s, peak ${out.maxRssMB.toFixed(0)} MB.`,
    );
    once('import 3× time', out.ms, 'ms', 600_000);
    once('import 3× peak memory', out.maxRssMB, 'MB', 1_536);
    once('import 3× unchanged re-run', out.againMs, 'ms', null);
  }, 900_000);
});

describe('W1 budgets on the imported 3× world', () => {
  const rnd = uniform(211);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const budget = (name: string, xs: number[], limit: number) => {
    const m = record({ name, unit: 'ms', ...stats(xs), budget: limit });
    console.log(`${name}: p50 ${m.p50.toFixed(2)} ms, p95 ${m.p95.toFixed(2)} ms`);
    expect(m.p95, name).toBeLessThanOrEqual(limit * MULTIPLIER);
  };

  it('as-of, search and impact hold their budgets', () => {
    expect(imported3).not.toBeNull();
    const w = WikiService.open(imported3!);
    try {
      const characters = (
        w.db.prepare("SELECT uid FROM entities WHERE type_key = 'character' AND deleted = 0").all() as {
          uid: string;
        }[]
      ).map((r) => r.uid);
      const subjects = (
        w.db
          .prepare(
            "SELECT uid FROM entities WHERE type_key IN ('polity', 'place', 'character') AND deleted = 0",
          )
          .all() as { uid: string }[]
      ).map((r) => r.uid);
      const words = ['river', 'kingdom', 'archive', 'treaty', 'harbour lantern', 'silver', 'garrison'];
      budget(
        'imported world: as-of one entity',
        sample(300, () => {
          w.asOf('arkona', pick(characters), { kind: 'year', year: 1_251_300 + Math.floor(rnd() * 880) });
        }),
        50,
      );
      budget(
        'imported world: full-text search',
        sample(300, () => {
          w.search('arkona', pick(words), { limit: 20 });
        }),
        100,
      );
      budget(
        'imported world: impact of one change',
        sample(200, () => {
          w.impact(pick(subjects), { depth: 3, limit: 500 });
        }),
        200,
      );
    } finally {
      w.close();
    }
  });
});
