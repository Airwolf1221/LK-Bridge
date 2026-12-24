/**
 * W1 (ADR 0104, part 4): the CI test shards, balanced by duration. Vitest's own `--shard` splits the files by a hash of
 * their paths; the long files then gathered by chance (one shard 21 minutes, another 8). This assigns every test file
 * to one shard from the per-file durations in test/ci-timings.json, so the shards finish together.
 *
 *   npx tsx scripts/ci-shard.ts files <shard> <of>   the absolute paths of one shard's files, one per line
 *   npx tsx scripts/ci-shard.ts plan <of>            each shard's estimated time and file count
 *   npx tsx scripts/ci-shard.ts refresh <dir>...     rewrite test/ci-timings.json from Vitest JSON reports
 *   npx tsx scripts/ci-shard.ts perf-files <half> <of>   the same for the wiki's performance budgets (`perf` jobs)
 *   npx tsx scripts/ci-shard.ts perf-plan <of>
 *   npx tsx scripts/ci-shard.ts perf-refresh <dir>...    rewrite test/ci-perf-timings.json
 *
 * The files come from Vitest itself (`vitest list --filesOnly --json`), so every file the suite would run is assigned to
 * exactly one shard: the plan is checked for that before anything is printed. A file the timings do not know yet (new
 * since the last refresh) counts as the median duration.
 *
 * The model (calibrated on the per-file reports of CI run 48926445070, 12 December 2026; its numbers are in
 * test/ci-timings.json): within a shard the `suite` project's files run in parallel, about `parallelism` times faster
 * than one after one, and the `timing` project's files run after them, alone (vitest.config.ts). A long suite file may
 * start late, while the others share the remaining workers, so a shard's suite part takes the larger of its sum over
 * `parallelism` and its longest file plus the rest over `parallelism + 1`. Each timing file adds its own duration and
 * `timingFileOverhead` (its world's set-up outside the file's reported time), and every shard pays `startup` once.
 * That is the test step only: the job's own set-up comes on top (about a minute on a cache miss). Files are placed
 * longest first, each on the shard it lengthens least, so a file longer than a fair share ends up alone.
 *
 * Refreshing the timings (when the shards drift apart, or after many new tests): every CI test shard uploads its Vitest
 * JSON report as an artefact (`test-timings-<n>`). Download a green run's and refresh:
 *
 *   gh run download <run id> --pattern 'test-timings-*' --dir /tmp/timings
 *   npx tsx scripts/ci-shard.ts refresh /tmp/timings
 *
 * then commit test/ci-timings.json. Several runs' directories average out a noisy run.
 *
 * LEFT-4 (24 December 2026): the wiki's performance budgets (vitest.perf.config.ts, 24 files one after another, about
 * six minutes of tests after a world build of nearly three) had one job, which took nearly nine minutes while every
 * other job took under four. They now run in `perf` jobs split the same way: every file is a `timing` file (run alone,
 * one after another, so the measurements stay fair), from test/ci-perf-timings.json, whose `startup` is the fixture
 * world's build that every half pays. The files are those vitest.perf.config.ts includes, found by its own globs
 * (`vitest list` would run its global set-up, the world's build, first). Each `perf` job uploads its JSON report
 * (`perf-timings-<n>`): `gh run download <run id> --pattern 'perf-timings-*' --dir /tmp/perf` and `perf-refresh` it.
 */
import { execFileSync } from 'node:child_process';
import { globSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import perfConfig from '../vitest.perf.config.js';

export const TIMINGS_FILE = 'test/ci-timings.json';
/** LEFT-4: the performance budgets' recorded seconds per file (the header). */
export const PERF_TIMINGS_FILE = 'test/ci-perf-timings.json';

export interface TestFile {
  /** Repository-relative path. */
  readonly file: string;
  readonly project: 'suite' | 'timing';
}

/** The shard model's constants, in seconds (see the header). */
export interface Model {
  readonly parallelism: number;
  readonly startup: number;
  readonly timingFileOverhead: number;
}

export interface Timings extends Model {
  readonly note: string;
  /** Seconds per repository-relative test file. */
  readonly files: Readonly<Record<string, number>>;
}

export interface Shard {
  readonly files: TestFile[];
  suite: number;
  longest: number;
  timing: number;
  timingFiles: number;
}

/** A shard's estimated test step, in seconds (the model in the header). */
export function shardTime(s: Pick<Shard, 'suite' | 'longest' | 'timing' | 'timingFiles'>, m: Model): number {
  const p = m.parallelism;
  const suite = s.suite > 0 ? Math.max(s.suite / p, s.longest + (s.suite - s.longest) / (p + 1)) : 0;
  const timing = s.timing + s.timingFiles * m.timingFileOverhead;
  return suite + timing > 0 ? m.startup + suite + timing : 0;
}

const median = (xs: number[]): number => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length === 0 ? 1 : v[Math.floor(v.length / 2)]!;
};

/** Assigns every file to one of `n` shards (deterministic: same files and timings, same plan). */
export function plan(files: readonly TestFile[], timings: Timings, n: number): Shard[] {
  const known = Object.values(timings.files);
  const fallback = median(known);
  const seconds = (f: TestFile) => timings.files[f.file] ?? fallback;
  const shards: Shard[] = Array.from({ length: n }, () => ({
    files: [],
    suite: 0,
    longest: 0,
    timing: 0,
    timingFiles: 0,
  }));
  const order = [...files].sort((a, b) => seconds(b) - seconds(a) || (a.file < b.file ? -1 : 1));
  for (const f of order) {
    const d = seconds(f);
    let best = 0;
    let bestTime = Infinity;
    shards.forEach((s, i) => {
      const t =
        f.project === 'timing'
          ? shardTime({ ...s, timing: s.timing + d, timingFiles: s.timingFiles + 1 }, timings)
          : shardTime({ ...s, suite: s.suite + d, longest: Math.max(s.longest, d) }, timings);
      if (t < bestTime - 1e-9) {
        bestTime = t;
        best = i;
      }
    });
    const s = shards[best]!;
    s.files.push(f);
    if (f.project === 'timing') {
      s.timing += d;
      s.timingFiles += 1;
    } else {
      s.suite += d;
      s.longest = Math.max(s.longest, d);
    }
  }
  // Every file exactly once.
  const placed = shards.flatMap((s) => s.files.map((f) => f.file));
  if (placed.length !== files.length || new Set(placed).size !== files.length)
    throw new Error(`ci-shard: the plan places ${placed.length} files, not the suite's ${files.length}.`);
  for (const s of shards) s.files.sort((a, b) => (a.file < b.file ? -1 : 1));
  return shards;
}

/** The suite's files as Vitest resolves them (both projects of vitest.config.ts). */
export function listFiles(root = process.cwd()): TestFile[] {
  const out = execFileSync(
    process.execPath,
    [join(root, 'node_modules/vitest/vitest.mjs'), 'list', '--filesOnly', '--json'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 << 20,
    },
  );
  const list = JSON.parse(out.slice(out.indexOf('['))) as { file: string; projectName: string }[];
  return list.map((x) => ({
    file: relative(root, x.file).split('\\').join('/'),
    project: x.projectName === 'timing' ? 'timing' : 'suite',
  }));
}

export function readTimings(root = process.cwd(), file = TIMINGS_FILE): Timings {
  return JSON.parse(readFileSync(join(root, file), 'utf8')) as Timings;
}

/** LEFT-4: the performance budgets' files, by vitest.perf.config.ts's own globs; each runs alone (`timing`). */
export function listPerfFiles(root = process.cwd()): TestFile[] {
  const include = perfConfig.test?.include ?? [];
  const exclude = perfConfig.test?.exclude ?? [];
  if (include.length === 0) throw new Error('ci-shard: vitest.perf.config.ts includes no files.');
  const found = new Set(include.flatMap((g) => globSync(g, { cwd: root, exclude: [...exclude] })));
  return [...found]
    .map((f) => f.split('\\').join('/'))
    .sort()
    .map((file) => ({ file, project: 'timing' as const }));
}

/**
 * A report's file path as a repository-relative key. Reports written here are under `root`; those downloaded from CI
 * name the runner's checkout (`/home/runner/work/<repo>/<repo>/test/…`), so a path outside `root` keeps the part from
 * its first `test/` directory on.
 */
export function reportKey(name: string, root = process.cwd()): string {
  const rel = relative(root, name).split('\\').join('/');
  if (!rel.startsWith('../') && !isAbsolute(rel)) return rel;
  const full = name.split('\\').join('/');
  const at = full.indexOf('/test/');
  return at >= 0 ? full.slice(at + 1) : rel;
}

/** Per-file seconds from Vitest JSON reports (`--reporter=json`), averaged over every report a file appears in. */
export function timingsFromReports(paths: readonly string[], root = process.cwd()): Record<string, number> {
  const sums = new Map<string, number[]>();
  const reports = paths.flatMap((p) =>
    statSync(p).isDirectory()
      ? readdirSync(p, { recursive: true })
          .map(String)
          .filter((f) => f.endsWith('.json'))
          .map((f) => join(p, f))
      : [p],
  );
  for (const r of reports) {
    const j = JSON.parse(readFileSync(r, 'utf8')) as {
      testResults?: { name: string; startTime: number; endTime: number }[];
    };
    for (const t of j.testResults ?? []) {
      const file = reportKey(t.name, root);
      const s = (t.endTime - t.startTime) / 1000;
      if (!(s >= 0)) continue;
      sums.set(file, [...(sums.get(file) ?? []), s]);
    }
  }
  return Object.fromEntries(
    [...sums]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([f, xs]) => [f, Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10]),
  );
}

const USAGE =
  'usage: ci-shard.ts files <shard> <of> | plan <of> | refresh <dir>... | perf-files <half> <of> | perf-plan <of> | perf-refresh <dir>...';

function main(argv: readonly string[]): void {
  const [given, ...rest] = argv;
  const root = process.cwd();
  // LEFT-4: the perf- commands do the same for the performance budgets, from their own files and timings.
  const perf = given?.startsWith('perf-') ?? false;
  const cmd = perf ? given!.slice('perf-'.length) : given;
  const timingsFile = perf ? PERF_TIMINGS_FILE : TIMINGS_FILE;
  if (cmd === 'files' || cmd === 'plan') {
    const n = Number(cmd === 'files' ? rest[1] : rest[0]);
    const k = Number(rest[0]);
    if (!Number.isInteger(n) || n < 1 || (cmd === 'files' && !(Number.isInteger(k) && k >= 1 && k <= n)))
      throw new Error(USAGE);
    const t = readTimings(root, timingsFile);
    const shards = plan(perf ? listPerfFiles(root) : listFiles(root), t, n);
    if (cmd === 'files') {
      for (const f of shards[k - 1]!.files) console.log(resolve(root, f.file));
      return;
    }
    shards.forEach((s, i) =>
      console.log(
        `${perf ? 'perf half' : 'shard'} ${i + 1}/${n}: ~${Math.round(shardTime(s, t))} s of tests (suite ${Math.round(s.suite)} s, longest ${Math.round(s.longest)} s; timing ${Math.round(s.timing)} s in ${s.timingFiles} files), ${s.files.length} files`,
      ),
    );
    return;
  }
  if (cmd === 'refresh') {
    if (rest.length === 0) throw new Error(USAGE);
    const files = timingsFromReports(rest, root);
    const old = readTimings(root, timingsFile);
    writeFileSync(
      join(root, timingsFile),
      `${JSON.stringify(
        {
          note: old.note,
          parallelism: old.parallelism,
          startup: old.startup,
          timingFileOverhead: old.timingFileOverhead,
          files,
        },
        null,
        1,
      )}\n`,
    );
    console.log(`${timingsFile}: ${Object.keys(files).length} files.`);
    return;
  }
  throw new Error(USAGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
