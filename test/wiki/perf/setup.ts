/**
 * W1: the budgets' global set-up. Builds the fixture world at BUDGET_SCALE times the provisional size into a file
 * (WIKI_PERF_DB, else a temporary one), once, and gives the budget files its path and a sample of its uids. W5b.3 fix
 * (ADR 0144, amendment 1): with a history at BUDGET_SCALE times Arkona's (50,000 revisions, 1,200 answers).
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import {
  BUDGET_SCALE,
  generateWorld,
  PROVISIONAL,
  PROVISIONAL_HISTORY,
  scaled,
  scaledHistory,
} from './world.js';

declare module 'vitest' {
  export interface ProvidedContext {
    wikiPerfWorld: string;
  }
}

export default function setup(project: TestProject): () => void {
  // Each run reports afresh.
  rmSync(process.env.WIKI_PERF_OUT ?? 'test-results/wiki-perf.json', { force: true });
  const reuse = process.env.WIKI_PERF_DB;
  const dir = reuse ? null : mkdtempSync(join(tmpdir(), 'wiki-perf-'));
  const path = reuse ?? join(dir!, 'world.db');
  const sample = `${path}.sample.json`;
  if (!existsSync(path) || !existsSync(sample)) {
    rmSync(path, { force: true });
    const size = scaled(PROVISIONAL, BUDGET_SCALE);
    let last = 0;
    const world = generateWorld(size, {
      path,
      // W5b.3 fix (ADR 0144, amendment 1): a history of 50,000 revisions and 1,200 answers, as a wiki in use has.
      history: scaledHistory(PROVISIONAL_HISTORY, BUDGET_SCALE),
      progress: (what, done, of) => {
        const t = performance.now();
        if (t - last > 10_000) {
          last = t;
          console.log(`  building the fixture world: ${what} ${done}/${of}`);
        }
      },
    });
    console.log(
      `Fixture world at ${BUDGET_SCALE}x built in ${(world.ms / 1000).toFixed(1)} s: ${JSON.stringify(world.counts)}`,
    );
    writeFileSync(
      sample,
      JSON.stringify({
        size,
        counts: world.counts,
        buildMs: world.ms,
        characters: world.characters,
        places: world.places,
        events: world.events,
        anchorDates: world.anchorDates,
        relationships: world.relationships,
        documents: world.documents,
        blocks: world.blocks,
        words: world.words,
      }),
    );
    world.w.close();
  }
  project.provide('wikiPerfWorld', path);
  return () => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  };
}
