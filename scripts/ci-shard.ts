/**
 * W1 (ADR 0104, part 4): the CI test shards, balanced by duration. Vitest's own `--shard` splits the files by a hash of
 * their paths; the long files then gathered by chance (one shard 21 minutes, another 8). This assigns every test file
 * to one shard from the per-file durations in test/ci-timings.json, so the shards finish together.
 *
 *   npx tsx scripts/ci-shard.ts files <shard> <of>   the absolute paths of one shard's files, one per line
 *   npx tsx scripts/ci-shard.ts plan <of>            each shard's estimated time and file count
 *   npx tsx scripts/ci-shard.ts refresh <dir>...     rewrite test/ci-timings.json from Vitest JSON reports
 *
 * The files come from Vitest itself (`vitest list --filesOnly --json`), so every file the suite would run is assigned to
 * exactly one shard: the plan is checked for that before anything is printed. A file the timings do not know yet (new
 * since the last refresh) counts as the median duration.
 *
 * The model: within a shard, the `suite` project's files run in parallel (four workers on a four-core runner, about
 * PARALLELISM times faster than one after one: measured from the CI logs), and the `timing` project's files run after
 * them, alone (vitest.config.ts). A shard's time is the larger of its longest suite file and its suite files' sum over
 * PARALLELISM, plus its timing files' sum. Files are placed longest first, each on the shard it lengthens least.
 *
 * Refreshing the timings (when the shards drift apart, or after many new tests): every CI test shard uploads its Vitest
 * JSON report as an artefact (`test-timings-<n>`). Download a green run's and refresh:
 *
 *   gh run download <run id> --pattern 'test-timings-*' --dir /tmp/timings
 *   npx tsx scripts/ci-shard.ts refresh /tmp/timings
 *
 * then commit test/ci-timings.json. Several runs' directories average out a noisy run.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TIMINGS_FILE = 'test/ci-timings.json';
/** How much faster the suite project's files run together than one after another, on a CI runner (logs, Dec 2026). */
export const PARALLELISM = 2.4;

export interface TestFile {
  /** Repository-relative path. */
  readonly file: string;
  readonly project: 'suite' | 'timing';
}

export interface Timings {
  readonly note: string;
  readonly parallelism: number;
  /** Seconds per repository-relative test file. */
  readonly files: Readonly<Record<string, number>>;
}

export interface Shard {
  readonly files: TestFile[];
  suite: number;
  longest: number;
  timing: number;
}

export const shardTime = (s: Pick<Shard, 'suite' | 'longest' | 'timing'>, p = PARALLELISM): number =>
  Math.max(s.longest, s.suite / p) + s.timing;

const median = (xs: number[]): number => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length === 0 ? 1 : v[Math.floor(v.length / 2)]!;
};

/** Assigns every file to one of `n` shards (deterministic: same files and timings, same plan). */
export function plan(files: readonly TestFile[], timings: Timings, n: number): Shard[] {
  const known = Object.values(timings.files);
  const fallback = median(known);
  const seconds = (f: TestFile) => timings.files[f.file] ?? fallback;
  const shards: Shard[] = Array.from({ length: n }, () => ({ files: [], suite: 0, longest: 0, timing: 0 }));
  const order = [...files].sort((a, b) => seconds(b) - seconds(a) || (a.file < b.file ? -1 : 1));
  for (const f of order) {
    const d = seconds(f);
    let best = 0;
    let bestTime = Infinity;
    shards.forEach((s, i) => {
      const t =
        f.project === 'timing'
          ? shardTime({ ...s, timing: s.timing + d }, timings.parallelism)
          : shardTime({ ...s, suite: s.suite + d, longest: Math.max(s.longest, d) }, timings.parallelism);
      if (t < bestTime - 1e-9) {
        bestTime = t;
        best = i;
      }
    });
    const s = shards[best]!;
    s.files.push(f);
    if (f.project === 'timing') s.timing += d;
    else {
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

export function readTimings(root = process.cwd()): Timings {
  return JSON.parse(readFileSync(join(root, TIMINGS_FILE), 'utf8')) as Timings;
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
      const file = relative(root, t.name).split('\\').join('/');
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

function main(argv: readonly string[]): void {
  const [cmd, ...rest] = argv;
  const root = process.cwd();
  if (cmd === 'files' || cmd === 'plan') {
    const n = Number(cmd === 'files' ? rest[1] : rest[0]);
    const k = Number(rest[0]);
    if (!Number.isInteger(n) || n < 1 || (cmd === 'files' && !(Number.isInteger(k) && k >= 1 && k <= n)))
      throw new Error('usage: ci-shard.ts files <shard> <of> | plan <of>');
    const shards = plan(listFiles(root), readTimings(root), n);
    if (cmd === 'files') {
      for (const f of shards[k - 1]!.files) console.log(resolve(root, f.file));
      return;
    }
    const t = readTimings(root);
    shards.forEach((s, i) =>
      console.log(
        `shard ${i + 1}/${n}: ~${Math.round(shardTime(s, t.parallelism))} s (suite ${Math.round(s.suite)} s over ${t.parallelism}, longest ${Math.round(s.longest)} s; timing ${Math.round(s.timing)} s), ${s.files.length} files`,
      ),
    );
    return;
  }
  if (cmd === 'refresh') {
    if (rest.length === 0) throw new Error('usage: ci-shard.ts refresh <report dir or file>...');
    const files = timingsFromReports(rest, root);
    const old = readTimings(root);
    writeFileSync(
      join(root, TIMINGS_FILE),
      `${JSON.stringify({ note: old.note, parallelism: old.parallelism, files }, null, 1)}\n`,
    );
    console.log(`${TIMINGS_FILE}: ${Object.keys(files).length} files.`);
    return;
  }
  throw new Error('usage: ci-shard.ts files <shard> <of> | plan <of> | refresh <dir>...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
