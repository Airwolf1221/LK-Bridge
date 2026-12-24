/**
 * CI1 (ADR 0118): what a session runs while it works. The whole suite is about 9 minutes of recorded test time
 * (test/ci-timings.json; 92 when CI1 came in), and a CI run 5 to 7 (LEFT-4: four shards and two `perf` halves); a
 * session's 4-core container took 30 to 60. So a session checks only what it changed and
 * lets CI (free here: the repository is public) run the rest.
 *
 *   npm run check:quick
 *
 * 1. `npm run typecheck` (the whole project: the type checker is one program and takes about a minute, not hours);
 * 2. eslint and `prettier --check` on the files changed against origin/main (committed, staged, unstaged and new);
 * 3. the test files changed or added, plus the tests that import a changed file (`vitest related --run`). When the
 *    related set's recorded time in test/ci-timings.json is over RELATED_LIMIT_SECONDS (5 minutes), only the changed
 *    test files run and the summary says CI covers the rest.
 *
 * It ends by printing what ran and what was left to CI, and exits 1 when a step failed. It never runs the whole suite.
 * `npm run ci` still does everything, for a person who wants that on their own machine.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { listFiles, readTimings, type Timings } from './ci-shard.js';

/** A related set recorded as longer than this runs only as its changed test files (CI covers the rest). */
export const RELATED_LIMIT_SECONDS = 300;

/** Files eslint reads (its own config ignores the generated and built ones). */
const LINTABLE = /\.[cm]?[jt]sx?$/;

export interface Classified {
  /** Changed test files (those the suite's Vitest configuration includes). */
  readonly tests: string[];
  /** Every other changed file: what `vitest related` is asked about. */
  readonly others: string[];
  /** Changed files eslint reads. */
  readonly lint: string[];
}

/** Splits the changed files into the suite's test files, everything else, and the files eslint reads. */
export function classify(changed: readonly string[], suiteFiles: ReadonlySet<string>): Classified {
  const tests = changed.filter((f) => suiteFiles.has(f)).sort();
  const others = changed.filter((f) => !suiteFiles.has(f)).sort();
  return { tests, others, lint: changed.filter((f) => LINTABLE.test(f)).sort() };
}

const median = (xs: number[]): number => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length === 0 ? 1 : v[Math.floor(v.length / 2)]!;
};

/** The recorded seconds of some test files; a file the timings do not know yet counts as the median (as in ci-shard). */
export function recordedSeconds(files: readonly string[], timings: Pick<Timings, 'files'>): number {
  const fallback = median(Object.values(timings.files));
  return files.reduce((sum, f) => sum + (timings.files[f] ?? fallback), 0);
}

export interface TestPlan {
  /**
   * `related`: `vitest related --run` over the changed files, and its set is within the limit;
   * `changed`: only the changed test files run (nothing else depends on the change, or the set is over the limit, or
   * it could not be worked out); `none`: no test file to run.
   */
  readonly mode: 'related' | 'changed' | 'none';
  /** The test files that will run. */
  readonly run: string[];
  readonly seconds: number;
  /** Why the plan is what it is (printed). */
  readonly reason: string;
}

/**
 * Chooses what tests to run. `related` is the set of test files affected by the change (null: it could not be worked
 * out); `tests` are the changed test files.
 */
export function planTests(
  tests: readonly string[],
  related: readonly string[] | null,
  timings: Pick<Timings, 'files'>,
  limitSeconds = RELATED_LIMIT_SECONDS,
): TestPlan {
  const changedOnly = [...tests].sort();
  const changedPlan = (reason: string): TestPlan =>
    changedOnly.length === 0
      ? { mode: 'none', run: [], seconds: 0, reason }
      : { mode: 'changed', run: changedOnly, seconds: recordedSeconds(changedOnly, timings), reason };
  if (related === null)
    return changedPlan('the related set could not be worked out, so only the changed test files run');
  const all = [...new Set([...related, ...tests])].sort();
  if (all.length === 0)
    return { mode: 'none', run: [], seconds: 0, reason: 'no test file depends on the change' };
  const seconds = recordedSeconds(all, timings);
  if (seconds > limitSeconds)
    return changedPlan(
      `the related set is ${all.length} files, about ${(seconds / 60).toFixed(1)} min recorded (limit ${limitSeconds / 60} min), so only the changed test files run`,
    );
  return { mode: 'related', run: all, seconds, reason: `${all.length} files related to the change` };
}

/** What a session leaves to CI: every suite file not run here, with their recorded time. */
export function leftToCi(
  suiteFiles: readonly string[],
  ran: readonly string[],
  timings: Pick<Timings, 'files'>,
): { files: number; total: number; seconds: number } {
  const done = new Set(ran);
  const rest = suiteFiles.filter((f) => !done.has(f));
  return { files: rest.length, total: suiteFiles.length, seconds: recordedSeconds(rest, timings) };
}

// ---------------------------------------------------------------------------------------------------------------------

const root = process.cwd();
const BASE_REF = 'origin/main';

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
}

function tryGit(...args: string[]): string | null {
  try {
    return git(...args).trim();
  } catch {
    return null;
  }
}

/** The merge base with origin/main (fetching main once if the ref is missing). */
function mergeBase(): string {
  tryGit('fetch', '--quiet', 'origin', 'main');
  const base = tryGit('merge-base', BASE_REF, 'HEAD');
  if (!base) throw new Error(`check:quick: cannot find ${BASE_REF}. Run: git fetch origin main`);
  return base;
}

/** Files changed since the merge base: committed, staged and unstaged edits and new files, that still exist. */
function changedSince(base: string): string[] {
  const tracked = git('diff', '--name-only', '--diff-filter=ACMR', '-z', base).split('\0');
  const fresh = git('ls-files', '--others', '--exclude-standard', '-z').split('\0');
  return [...new Set([...tracked, ...fresh].filter((f) => f !== '' && existsSync(f)))].sort();
}

interface StepResult {
  readonly name: string;
  readonly ok: boolean;
  readonly seconds: number;
  readonly detail: string;
}

function run(name: string, detail: string, command: string, args: string[]): StepResult {
  console.log(`\n▶ ${name}: ${detail}`);
  const t0 = Date.now();
  const r = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  return { name, ok: r.status === 0, seconds: (Date.now() - t0) / 1000, detail };
}

/** `vitest list --changed <base>`: the test files the module graph says the change affects (null: it failed). */
function relatedTests(base: string): string[] | null {
  const r = spawnSync(
    process.execPath,
    ['node_modules/vitest/vitest.mjs', 'list', '--filesOnly', '--json', '--changed', base],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 },
  );
  if (r.status !== 0) return null;
  try {
    const out = r.stdout;
    const list = JSON.parse(out.slice(out.indexOf('['))) as { file: string }[];
    return list.map((x) => relative(root, x.file).split('\\').join('/'));
  } catch {
    return null;
  }
}

const fmt = (s: number): string => (s >= 90 ? `${(s / 60).toFixed(1)} min` : `${Math.round(s)} s`);

function main(): void {
  const base = mergeBase();
  const changed = changedSince(base);
  const all = listFiles(root);
  const suiteFiles = new Set(all.map((f) => f.file));
  const timings = readTimings(root);
  const { tests, others, lint } = classify(changed, suiteFiles);
  console.log(
    `check:quick against ${BASE_REF} (merge base ${base.slice(0, 9)}): ${changed.length} changed files`,
  );

  const steps: StepResult[] = [];
  steps.push(run('typecheck', 'tsc, the whole project', 'npm', ['run', '--silent', 'typecheck']));
  if (lint.length > 0)
    steps.push(run('eslint', `${lint.length} files`, 'npx', ['eslint', '--no-warn-ignored', ...lint]));
  if (changed.length > 0)
    steps.push(
      run('prettier', `${changed.length} files`, 'npx', [
        'prettier',
        '--check',
        '--ignore-unknown',
        ...changed,
      ]),
    );

  const related = tests.length + others.length === 0 ? [] : relatedTests(base);
  const plan = planTests(tests, related, timings);
  if (plan.mode === 'related')
    steps.push(
      run('tests', `vitest related, ${plan.run.length} files`, 'npx', [
        'vitest',
        'related',
        '--run',
        '--passWithNoTests',
        ...others,
        ...tests,
      ]),
    );
  else if (plan.mode === 'changed')
    steps.push(run('tests', `${plan.run.length} changed test files`, 'npx', ['vitest', 'run', ...plan.run]));

  const rest = leftToCi(
    all.map((f) => f.file),
    plan.run,
    timings,
  );
  console.log('\n──────── check:quick: what ran ────────');
  for (const s of steps) console.log(`${s.ok ? '✓' : '✗'} ${s.name} (${s.detail}) ${fmt(s.seconds)}`);
  if (steps.every((s) => s.name !== 'tests')) console.log(`– tests: none run (${plan.reason})`);
  else console.log(`  tests: ${plan.reason}; recorded ~${fmt(plan.seconds)}`);
  console.log('──────── left to CI ────────');
  console.log(
    `${rest.files} of ${rest.total} test files (~${fmt(rest.seconds)} recorded), the browser tests, the wiki performance budgets, the registry and drift checks, shellcheck and the build.`,
  );
  if (
    plan.mode !== 'related' &&
    others.length > 0 &&
    related !== null &&
    plan.run.length < new Set([...related, ...tests]).size
  )
    console.log('CI covers the tests related to the changed source files.');
  console.log('Next: push, open or update the draft PR, and `npm run ci:wait` for the full run.');
  process.exit(steps.every((s) => s.ok) ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
