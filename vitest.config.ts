import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Every test directory of the ordinary suite (sandbox tests are opt-in: vitest.sandbox.config.ts). LEFT-2 (#349): the 33
 * directories W7a emptied were taken out; the shards still run every test file.
 */
const INCLUDE = [
  'test/unit/**/*.test.ts',
  'test/contract/**/*.test.ts',
  'test/auth/**/*.test.ts',
  'test/jobs/**/*.test.ts',
  'test/policy/**/*.test.ts',
  'test/tools/**/*.test.ts',
  'test/admin/**/*.test.ts',
  'test/maintenance/**/*.test.ts', // chunk 6 (its UI component tests are in test/ui)
  'test/projects/**/*.test.ts', // v2 A1: several LegendKeeper projects in one bridge
  'test/tree/**/*.test.ts', // v2 A2: the repository tree
  'test/secrets/**/*.test.ts', // OPS2: the encrypted secret store, keys and the owner account on the dashboard
  'test/discover/**/*.test.ts', // v2 B2: the Discover and Read tools
  'test/calendar/**/*.test.ts', // v2 D1: the calendar engine
  'test/chronology/**/*.test.ts', // v2 D1: chronology sync and the timeline tools
  'test/images/**/*.test.ts', // v2 D3: the image pipeline
  'test/snapshots/**/*.test.ts', // v2 E1a: snapshots, restore and the rehearsal
  'test/offsite/**/*.test.ts', // v2 E1b: the encrypted Google Drive copy
  'test/e4/**/*.test.ts', // v2 E4: the second independent review's regression tests (docs/reviews/E4-2026-11.md)
  'test/review/**/*.test.ts', // v3 F3.4: write scope: the review of direct writes, Revert, the rails (ADR 0055)
  'test/f9/**/*.test.ts', // v3 F9: the bulk class P4 and its callers (ADR 0074)
  'test/f7c/**/*.test.ts', // v3 F7c: image archives (ADR 0075)
  'test/f6a1/**/*.test.ts', // v3 F6a.1: the Reference Types hang at Arkona's scale (ADR 0076 amendment 1)
  'test/c11/**/*.test.ts', // C1.1: automatic edits on formatted text (ADR 0099)
  'test/c12/**/*.test.ts', // C1.2: list settings layered over their defaults (ADR 0100)
  'test/wiki/**/*.test.ts', // W1: the wiki's store, model and time (ADR 0104); its budgets run apart (npm run test:perf)
  'test/ui/**/*.test.{ts,tsx}',
];

/**
 * The timing tests: each compares durations (the 10% rule, a request under 500 ms, the event loop never held for
 * 100 ms, memory flat) or measures the event loop itself, so none may share the machine with other test files. F6d's CI
 * run showed it: its new 1,500-page audit timing test, sharded beside F6c's 10% rule and the F6a.1 watchdog, made both
 * of those miss by a few per cent. They run as a project of their own, one file at a time, after the rest of each shard
 * (`sequence.groupOrder`); every other file runs in parallel as before.
 */
const TIMING = ['test/*/scale.test.ts', 'test/f6a1/watchdog.test.ts'];

export default defineConfig({
  test: {
    environment: 'node',
    // v2 E4 (backlog 2): realistic defaults. Most files start the real server, runtime, mock LegendKeeper and MCP client;
    // under the full suite's load (4 workers) a test that takes 2 s alone took more than Vitest's 5-second default (seen
    // in C2d.1, D3, E1a and E3b), and a world's set-up more than the 10-second hook default. Tests that are long by
    // design (sandbox dry runs that wait for budget, property tests) keep their own, longer timeouts.
    testTimeout: 20_000,
    hookTimeout: 60_000,
    // test/ui/*.tsx run in jsdom (a docblock in each file); the JSX needs no plugin to compile.
    setupFiles: [],
    projects: [
      {
        extends: true,
        test: {
          name: 'suite',
          include: INCLUDE,
          exclude: [...configDefaults.exclude, ...TIMING],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'timing',
          include: TIMING,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
