import { configDefaults, defineConfig } from 'vitest/config';

/** Every test directory of the ordinary suite (sandbox tests are opt-in: vitest.sandbox.config.ts). */
const INCLUDE = [
  'test/unit/**/*.test.ts',
  'test/contract/**/*.test.ts',
  'test/auth/**/*.test.ts',
  'test/jobs/**/*.test.ts',
  'test/policy/**/*.test.ts',
  'test/tools/**/*.test.ts',
  'test/admin/**/*.test.ts',
  'test/maintenance/**/*.test.ts', // chunk 6 (its UI component tests are in test/ui)
  'test/mappings/**/*.test.ts',
  'test/markdown/**/*.test.ts', // v2 B1: the Markdown converter
  'test/projects/**/*.test.ts', // v2 A1: several LegendKeeper projects in one bridge
  'test/tree/**/*.test.ts', // v2 A2: the repository tree
  'test/secrets/**/*.test.ts', // OPS2: the encrypted secret store, keys and the owner account on the dashboard
  'test/registry/**/*.test.ts', // v2 A3: the type registry, taxonomy, resolution and ordering
  'test/assets/**/*.test.ts', // v2 A4: the asset tree
  'test/discover/**/*.test.ts', // v2 B2: the Discover and Read tools
  'test/pages/**/*.test.ts', // v2 C1: write_page
  'test/facts/**/*.test.ts',
  'test/resources/**/*.test.ts',
  'test/lifecycle/**/*.test.ts', // v2 C2c: the page lifecycle
  'test/calendar/**/*.test.ts', // v2 D1: the calendar engine
  'test/chronology/**/*.test.ts', // v2 D1: chronology sync and the timeline tools
  'test/maps/**/*.test.ts', // v2 D2: the map-feature tools
  'test/images/**/*.test.ts', // v2 D3: the image pipeline
  'test/snapshots/**/*.test.ts', // v2 E1a: snapshots, restore and the rehearsal
  'test/offsite/**/*.test.ts', // v2 E1b: the encrypted Google Drive copy
  'test/audits/**/*.test.ts', // v2 E2: the audits (findings only, read from the snapshots)
  'test/evaluation/**/*.test.ts', // v2 E3: the Evaluation helper (scenarios, windows, grading, results table, compare)
  'test/e4/**/*.test.ts', // v2 E4: the second independent review's regression tests (docs/reviews/E4-2026-11.md)
  'test/lmr/**/*.test.ts', // v3 F2: Last Major Revision on every substantial edit (ADR 0049)
  'test/packs/**/*.test.ts', // v3 F3a: setting packs and the Arkona character tool (ADR 0050)
  'test/appraisal/**/*.test.ts', // v3 F3c: the appraisal tools and the full-text search (ADR 0054)
  'test/consistency/**/*.test.ts', // v3 F4b: the consistency check and "as of a date" (ADR 0064)
  'test/narrative/**/*.test.ts', // v3 F4c: the narrative layout, tools and audit (ADR 0065)
  'test/review/**/*.test.ts', // v3 F3.4: write scope: the review of direct writes, Revert, the rails (ADR 0055)
  'test/blockids/**/*.test.ts', // v3 F3.5: the block-id sweep, an approved narrow automation (ADR 0056)
  'test/automation/**/*.test.ts', // v3 F5b: automatic actions for audits, one finding code at a time (ADR 0068)
  'test/f7/**/*.test.ts', // v3 F7: guided character art (ADR 0070)
  'test/f7b/**/*.test.ts', // v3 F7b: seeing character art, arkona_get_art (ADR 0071)
  'test/f7_1/**/*.test.ts', // v3 F7.1: a Compact Reference becomes the Character Core (ADR 0072)
  'test/f9/**/*.test.ts', // v3 F9: the bulk class P4 and its callers (ADR 0074)
  'test/f7c/**/*.test.ts', // v3 F7c: image archives (ADR 0075)
  'test/f6a1/**/*.test.ts', // v3 F6a.1: the Reference Types hang at Arkona's scale (ADR 0076 amendment 1)
  'test/f7d/**/*.test.ts', // v3 F7d: a character's whole art set in one call (ADR 0077)
  'test/f10/**/*.test.ts', // v3 F10: the chronology repaired soon after an edit (ADR 0078)
  'test/f6b/**/*.test.ts', // v3 F6b: navigation and subject indexes (ADR 0079)
  'test/f6c/**/*.test.ts', // v3 F6c: territories, nations and their subindexes (ADR 0080)
  'test/f6d/**/*.test.ts', // v3 F6d: templated source names (ADR 0082)
  'test/f13/**/*.test.ts', // v3 F13: batch creation, creation steering, item selection (ADR 0083)
  'test/f14/**/*.test.ts', // v3 F14: the chronology prose clean-up and the migration fixes (ADR 0084)
  'test/f15/**/*.test.ts', // v3 F15: splitting a chronology table into parts by year (ADR 0090)
  'test/m1/**/*.test.ts', // M1: map pages and their tabs (ADR 0093)
  'test/snapshots-scale/**/*.test.ts', // the Snapshots freeze at Arkona's scale (ADR 0042 amendment 2)
  'test/sandbox-mock/**/*.test.ts', // CR-2026-11-R4 (S): every sandbox check, run against the mock in the ordinary suite
  'test/inconsistencies/**/*.test.ts', // I1: inconsistencies (ADR 0094)
  'test/c11/**/*.test.ts', // C1.1: automatic edits on formatted text (ADR 0099)
  'test/c12/**/*.test.ts', // C1.2: list settings layered over their defaults (ADR 0100)
  'test/a1/**/*.test.ts', // A1: re-checking multi-page findings; the button only where it works (ADR 0101)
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
const TIMING = ['test/*/scale.test.ts', 'test/snapshots-scale/**/*.test.ts', 'test/f6a1/watchdog.test.ts'];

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
