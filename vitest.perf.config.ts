import { defineConfig } from 'vitest/config';

/**
 * W1 (ADR 0104; docs/PLAN-v4.md, "Performance budgets"): the wiki's performance budgets, apart from the ordinary suite
 * (`npm run test:perf`, and its own CI job). The global set-up builds the seeded fixture world at three times Arkona's
 * estimated size once (about a minute); the budget files then run one after another, alone, so no other test competes
 * for the CPU while they measure.
 *
 * - WIKI_PERF_MULTIPLIER (default 1): every budget is multiplied by it. CI sets it (.github/workflows/ci.yml, the
 *   `perf` job) because a shared runner is slower and noisier than the server; the raw numbers are always reported.
 * - WIKI_PERF_DB: a world file to reuse (built if missing), to iterate without rebuilding.
 * - WIKI_PERF_OUT (default test-results/wiki-perf.json): the raw numbers; with GITHUB_STEP_SUMMARY set, a table of
 *   them is added to the job summary.
 */
export default defineConfig({
  test: {
    include: ['test/wiki/perf/**/*.perf.ts'],
    environment: 'node',
    globalSetup: ['test/wiki/perf/setup.ts'],
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 600_000,
    disableConsoleIntercept: true,
  },
});
