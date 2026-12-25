/**
 * FLAKE-2: says whether a failed test is a known intermittent failure, from GitHub's own record of CI runs.
 *
 *   npm run ci:history                 the newest CI run of the current branch
 *   npm run ci:history -- <run id>     that run
 *   npm run ci:history -- <PR number>  the newest CI run of that pull request's branch
 *
 * From the run's failed jobs it reads each failed test (file, title and the first line of its error) in both kinds of
 * log: Vitest's (`FAIL  file > title`, the performance budgets' `*.perf.ts` included) and Playwright's (`1) file:line:col › title`, then `Error: …`). It then looks
 * through the CI runs of the last seven days (at most 60 runs, every attempt): for a job of the same name it counts a
 * pass without fetching anything, and fetches the log of a failure (cached under the system's temporary folder; a log
 * GitHub no longer has is skipped and counted). It stops after two minutes and says how far back it got.
 *
 * For each failed test it prints how many of the jobs looked at failed on it, on which branches and when; whether the
 * error's first line is the same (numbers, ids and times ignored); whether one commit has both passed and failed; and a
 * verdict:
 *   - known intermittent failure: the same test and error on at least two other branches, or a pass and a failure on
 *     one commit of another branch;
 *   - seen once before: one other branch;
 *   - new here: nowhere else. Treat it as this change's until shown otherwise.
 * A test that failed on a branch and never again after that branch's next commit was that branch's own bug: it is named
 * as such and not counted. The report ends with one line to paste in a pull request.
 *
 * REST only, through `gh api` (GraphQL is unavailable to sessions), like ci-wait.ts. It never re-runs anything.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { CHECK_JOB, repoFromRemote } from './ci-wait.js';

export const WORKFLOW_FILE = 'ci.yml';
export const WINDOW_DAYS = 7;
export const MAX_RUNS = 60;
export const TIME_LIMIT_MS = 2 * 60_000;
/** gh calls in flight at once. */
export const CONCURRENCY = 6;
/** Below this a number argument is a pull request; run ids are far larger. */
const PR_NUMBER_LIMIT = 10_000_000;

// ---------------------------------------------------------------------------------------------------------------------
// Reading logs

/** One failed test in one job's log. */
export interface TestFailure {
  readonly file: string;
  readonly title: string;
  /** The first line of its error, as the log has it. */
  readonly error: string;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
// #389: the performance budgets are `*.perf.ts` (vitest.perf.config.ts), which a `.test.`/`.spec.` pattern never named.
const TEST_FILE = /(\S+\.(?:test|spec|perf)\.[cm]?[jt]sx?)/;
const VITEST_FAIL = /^\s*FAIL\s/;
const PLAYWRIGHT_FAIL =
  /^\s*\d+\)\s+(?:\[[^\]]+\]\s+›\s+)?(\S+\.(?:test|spec|perf)\.[cm]?[jt]sx?):\d+:\d+\s+›\s+(.+?)\s*$/;
const RETRY = /\s*─+\s*Retry #\d+\s*─+\s*$/;
const SEPARATOR = /^[\s⎯─-]*$|^\s*⎯/;

/** A job log's lines without Actions' timestamps and colour codes. */
export function cleanLines(log: string): string[] {
  return log
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => l.replace(STAMP, ''));
}

/** A Vitest `FAIL` header's file and title, or null. A whole file that failed has the title "(the file)". */
function vitestHeader(line: string): { file: string; title: string } | null {
  if (!VITEST_FAIL.test(line)) return null;
  const m = TEST_FILE.exec(line);
  if (!m) return null;
  const rest = line.slice(m.index + m[1]!.length).trim();
  const title = rest.startsWith('>') ? rest.slice(1).trim() : '(the file)';
  return { file: m[1]!, title };
}

/** The failed tests in a job log, Vitest's and Playwright's, each once. */
export function parseFailures(log: string): TestFailure[] {
  const lines = cleanLines(log);
  const out = new Map<string, TestFailure>();
  // Vitest prints several headers over one error when the tests failed alike: they all take that error.
  let pending: { file: string; title: string }[] = [];
  for (const line of lines) {
    const v = vitestHeader(line);
    const p = v ? null : PLAYWRIGHT_FAIL.exec(line.replace(RETRY, ''));
    const header = v ?? (p ? { file: p[1]!, title: p[2]!.trim() } : null);
    if (header) {
      pending.push(header);
      continue;
    }
    if (pending.length === 0 || SEPARATOR.test(line)) continue;
    const error = line.trim();
    for (const h of pending) {
      const key = testKey(h);
      if (!out.has(key)) out.set(key, { ...h, error });
    }
    pending = [];
  }
  for (const h of pending) if (!out.has(testKey(h))) out.set(testKey(h), { ...h, error: '(no error line)' });
  return [...out.values()];
}

export const testKey = (t: Pick<TestFailure, 'file' | 'title'>): string => `${t.file} > ${t.title}`;

/** An error's first line with times, ids and numbers taken out, for comparing two failures. */
export function normaliseError(error: string): string {
  return error
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?/g, '#')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '#')
    .replace(/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{8,}\b/g, '#')
    .replace(/\d+(?:\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------------------------------------------------
// GitHub's records

export interface Run {
  readonly id: number;
  readonly run_attempt: number;
  readonly head_branch: string;
  readonly head_sha: string;
  readonly created_at: string;
  readonly status: string;
  readonly html_url?: string;
}

export interface Job {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

/** One job of one attempt of one run in the history. */
export interface Sighting {
  readonly runId: number;
  readonly attempt: number;
  readonly branch: string;
  readonly sha: string;
  readonly at: string;
  /** pass: the job succeeded; fail: it failed and its log was read; missing: it failed and GitHub no longer has the log. */
  readonly outcome: 'pass' | 'fail' | 'missing';
  readonly failures: readonly TestFailure[];
}

/** `gh api <path>` (GET), answering the body; throws when GitHub refuses. */
export type Gh = (path: string) => Promise<string>;

export interface HistoryOptions {
  readonly gh: Gh;
  readonly slug: string;
  readonly now: () => number;
  /** Where job logs are kept between runs of the script. */
  readonly cacheDir: string;
  readonly timeLimitMs?: number;
  readonly maxRuns?: number;
}

async function json<T>(gh: Gh, path: string): Promise<T> {
  return JSON.parse(await gh(path)) as T;
}

async function jobsOf(gh: Gh, slug: string, runId: number, attempt: number): Promise<Job[]> {
  const body = await json<{ jobs: Job[] }>(
    gh,
    `repos/${slug}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`,
  );
  return body.jobs;
}

/** A job's log, from the cache or GitHub; null when GitHub no longer has it. */
async function jobLog(o: HistoryOptions, jobId: number): Promise<string | null> {
  const file = join(o.cacheDir, `${jobId}.log`);
  try {
    return await readFile(file, 'utf8');
  } catch {
    // not cached yet
  }
  let log: string;
  try {
    log = await o.gh(`repos/${o.slug}/actions/jobs/${jobId}/logs`);
  } catch {
    return null;
  }
  try {
    await mkdir(o.cacheDir, { recursive: true });
    await writeFile(file, log);
  } catch {
    // a cache that cannot be written only costs time
  }
  return log;
}

/** Runs `tasks` with at most `limit` at once, in order of the list. */
async function pool<T>(items: readonly T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await task(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** The run a number argument names (a run id, or a pull request's newest run), or the current branch's newest. */
export async function resolveRun(
  gh: Gh,
  slug: string,
  arg: string | undefined,
  branch: () => string,
): Promise<Run> {
  const n = arg === undefined ? NaN : Number(arg);
  if (arg !== undefined && !(Number.isInteger(n) && n > 0))
    throw new Error(`ci:history: "${arg}" is neither a run id nor a pull request number`);
  if (n >= PR_NUMBER_LIMIT) return json<Run>(gh, `repos/${slug}/actions/runs/${n}`);
  const ref =
    arg === undefined
      ? branch()
      : (await json<{ head: { ref: string } }>(gh, `repos/${slug}/pulls/${n}`)).head.ref;
  const body = await json<{ workflow_runs: Run[] }>(
    gh,
    `repos/${slug}/actions/workflows/${WORKFLOW_FILE}/runs?branch=${encodeURIComponent(ref)}&per_page=1`,
  );
  const run = body.workflow_runs[0];
  if (!run) throw new Error(`ci:history: no CI run for the branch ${ref}`);
  return run;
}

export interface Target {
  readonly run: Run;
  readonly attempt: number;
  /** Failed tests by job name. A failed job whose log names no test is listed with none. */
  readonly failed: ReadonlyMap<string, readonly TestFailure[]>;
}

/** The newest attempt of the run with a failed job, and the tests that failed in it. */
export async function readTarget(o: HistoryOptions, run: Run): Promise<Target | null> {
  for (let attempt = run.run_attempt; attempt >= 1; attempt--) {
    const failedJobs = (await jobsOf(o.gh, o.slug, run.id, attempt)).filter(
      (j) => j.conclusion === 'failure' && j.name !== CHECK_JOB,
    );
    if (failedJobs.length === 0) continue;
    const failed = new Map<string, TestFailure[]>();
    for (const j of failedJobs) {
      const log = await jobLog(o, j.id);
      failed.set(j.name, log === null ? [] : parseFailures(log));
    }
    return { run, attempt, failed };
  }
  return null;
}

export interface History {
  /** Sightings by job name, for the jobs that failed in the target. */
  readonly byJob: ReadonlyMap<string, readonly Sighting[]>;
  readonly runsLookedAt: number;
  /** The oldest run looked at. */
  readonly reachedBack: string | null;
  /** True when the time limit stopped it before the window or the run limit. */
  readonly ranOutOfTime: boolean;
  readonly logsMissing: number;
}

/** The last WINDOW_DAYS of CI runs, every attempt, for the jobs named (the target's own attempt left out). */
export async function readHistory(o: HistoryOptions, target: Target): Promise<History> {
  const start = o.now();
  const limit = o.timeLimitMs ?? TIME_LIMIT_MS;
  const maxRuns = o.maxRuns ?? MAX_RUNS;
  const since = new Date(start - WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const runs: Run[] = [];
  for (let page = 1; runs.length < maxRuns && page <= 5; page++) {
    const body = await json<{ workflow_runs: Run[] }>(
      o.gh,
      `repos/${o.slug}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=100&page=${page}&created=${encodeURIComponent(`>=${since}`)}`,
    );
    runs.push(...body.workflow_runs.filter((r) => r.status === 'completed'));
    if (body.workflow_runs.length < 100) break;
  }
  const looked = runs.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, maxRuns);
  const names = new Set(target.failed.keys());
  const byJob = new Map<string, Sighting[]>([...names].map((n) => [n, []]));
  let logsMissing = 0;
  let ranOutOfTime = false;
  let reached = 0;
  const done = new Set<number>();
  await pool(looked, CONCURRENCY, async (run) => {
    if (o.now() - start > limit) {
      ranOutOfTime = true;
      return;
    }
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      if (run.id === target.run.id && attempt === target.attempt) continue;
      let jobs: Job[];
      try {
        jobs = await jobsOf(o.gh, o.slug, run.id, attempt);
      } catch {
        continue;
      }
      for (const j of jobs) {
        if (!names.has(j.name) || j.status !== 'completed') continue;
        const base = {
          runId: run.id,
          attempt,
          branch: run.head_branch,
          sha: run.head_sha,
          at: run.created_at,
        };
        if (j.conclusion === 'success') byJob.get(j.name)!.push({ ...base, outcome: 'pass', failures: [] });
        else if (j.conclusion === 'failure') {
          const log = await jobLog(o, j.id);
          if (log === null) logsMissing++;
          byJob
            .get(j.name)!
            .push(
              log === null
                ? { ...base, outcome: 'missing', failures: [] }
                : { ...base, outcome: 'fail', failures: parseFailures(log) },
            );
        }
      }
    }
    done.add(run.id);
  });
  // How far back it got: the newest-first runs it finished without a gap.
  while (reached < looked.length && done.has(looked[reached]!.id)) reached++;
  for (const list of byJob.values()) list.sort((a, b) => a.at.localeCompare(b.at) || a.attempt - b.attempt);
  return {
    byJob,
    runsLookedAt: done.size,
    reachedBack: reached > 0 ? looked[reached - 1]!.created_at : null,
    ranOutOfTime,
    logsMissing,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The verdict

export type Kind = 'known' | 'once' | 'new';

export interface BranchFinding {
  readonly branch: string;
  /** The sightings that failed on this test with the same error. */
  readonly same: readonly Sighting[];
  /** Commits on which the job both passed and failed on this test. */
  readonly bothOnCommit: readonly string[];
  /** Failed, then never again after the branch's next commit: the branch's own bug, not counted. */
  readonly ownBug: boolean;
}

export interface Finding {
  readonly job: string;
  readonly test: TestFailure;
  readonly looked: number;
  readonly passes: number;
  readonly missing: number;
  /** Sightings that failed on this test, whatever the error. */
  readonly failedOnIt: readonly Sighting[];
  readonly sameError: readonly Sighting[];
  readonly differentError: readonly Sighting[];
  /** Branches, the target's included, where the same failure was seen. */
  readonly branches: readonly BranchFinding[];
  /** Other branches that count towards the verdict. */
  readonly counted: readonly BranchFinding[];
  readonly kind: Kind;
}

const failsOn = (s: Sighting, key: string): TestFailure | undefined =>
  s.outcome === 'fail' ? s.failures.find((f) => testKey(f) === key) : undefined;

/** What one branch's sightings of the job say about one failure (sightings oldest first). */
export function branchFinding(
  branch: string,
  sightings: readonly Sighting[],
  test: TestFailure,
): BranchFinding {
  const key = testKey(test);
  const error = normaliseError(test.error);
  const sameOf = (s: Sighting): boolean => {
    const f = failsOn(s, key);
    return f !== undefined && normaliseError(f.error) === error;
  };
  const mine = sightings.filter((s) => s.branch === branch && s.outcome !== 'missing');
  const same = mine.filter(sameOf);
  const failedShas = new Set(same.map((s) => s.sha));
  const bothOnCommit = [...failedShas].filter((sha) =>
    mine.some((s) => s.sha === sha && s.outcome === 'pass'),
  );
  // Its own bug: no pass beside a failure on one commit, and once a later commit has not failed, it never failed again.
  let ownBug = false;
  if (same.length > 0 && bothOnCommit.length === 0) {
    const first = mine.indexOf(same[0]!);
    const after = mine.slice(first);
    const firstClean = after.findIndex((s) => !failsOn(s, key) && !failedShas.has(s.sha));
    ownBug = firstClean >= 0 && after.slice(firstClean).every((s) => !failsOn(s, key));
  }
  return { branch, same, bothOnCommit, ownBug };
}

/** The finding for one failed test, from the history of its job. */
export function judge(
  target: Target,
  job: string,
  test: TestFailure,
  sightings: readonly Sighting[],
): Finding {
  const key = testKey(test);
  const error = normaliseError(test.error);
  // The target's own failure belongs in its branch's record (for a pass on the same commit), not in the counts.
  const own: Sighting = {
    runId: target.run.id,
    attempt: target.attempt,
    branch: target.run.head_branch,
    sha: target.run.head_sha,
    at: target.run.created_at,
    outcome: 'fail',
    failures: [test],
  };
  const all = [...sightings, own].sort((a, b) => a.at.localeCompare(b.at) || a.attempt - b.attempt);
  // Newest first, in the report and in the evidence.
  const failedOnIt = sightings
    .filter((s) => failsOn(s, key))
    .sort((a, b) => b.at.localeCompare(a.at) || b.attempt - a.attempt);
  const sameError = failedOnIt.filter((s) => normaliseError(failsOn(s, key)!.error) === error);
  const differentError = failedOnIt.filter((s) => !sameError.includes(s));
  const branchNames = [...new Set([own.branch, ...sameError.map((s) => s.branch)])];
  const branches = branchNames.map((b) => branchFinding(b, all, test));
  const counted = branches.filter((b) => b.branch !== own.branch && !b.ownBug);
  const kind: Kind =
    counted.length >= 2 || counted.some((b) => b.bothOnCommit.length > 0)
      ? 'known'
      : counted.length === 1
        ? 'once'
        : 'new';
  return {
    job,
    test,
    looked: sightings.length,
    passes: sightings.filter((s) => s.outcome === 'pass').length,
    missing: sightings.filter((s) => s.outcome === 'missing').length,
    failedOnIt,
    sameError,
    differentError,
    branches,
    counted,
    kind,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The report

const when = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const runName = (s: Pick<Sighting, 'runId' | 'attempt'>): string =>
  `run ${s.runId}${s.attempt > 1 ? ` attempt ${s.attempt}` : ''}`;
const shortSha = (sha: string): string => sha.slice(0, 7);

export const VERDICT_WORDS: Record<Kind, string> = {
  known: 'Known intermittent failure',
  once: 'Seen once before',
  new: 'New here',
};

function evidence(f: Finding): string {
  return f.counted
    .map((b) => {
      const runs = (b.bothOnCommit.length > 0 ? b.same.filter((s) => b.bothOnCommit.includes(s.sha)) : b.same)
        .slice()
        .reverse()
        .map(runName)
        .join(', ');
      return `${b.branch} (${runs}${b.bothOnCommit.length > 0 ? `; passed and failed on ${b.bothOnCommit.map(shortSha).join(', ')}` : ''})`;
    })
    .join('; ');
}

/** The verdict in words, with the runs that support it. */
export function verdictLine(f: Finding): string {
  if (f.kind === 'known') return `${VERDICT_WORDS.known}: the same test and error on ${evidence(f)}.`;
  if (f.kind === 'once') return `${VERDICT_WORDS.once}: on one other branch, ${evidence(f)}.`;
  return `${VERDICT_WORDS.new}: not seen on another branch. Treat it as this change's until shown otherwise.`;
}

/** The block printed for one failed test. */
export function findingLines(f: Finding): string[] {
  const out = [`✗ ${testKey(f.test)}  [${f.job}]`, `  error: ${f.test.error}`];
  out.push(
    `  looked at: ${f.looked} other job${f.looked === 1 ? '' : 's'} named ${f.job}, every attempt (${f.passes} passed, ${f.looked - f.passes - f.missing} failed${f.missing ? `, ${f.missing} with the log gone` : ''})`,
  );
  if (f.failedOnIt.length === 0) out.push('  failed on it: none of them');
  else {
    out.push(`  failed on it: ${f.failedOnIt.length} of them`);
    for (const s of f.failedOnIt)
      out.push(
        `    ${s.branch} ${shortSha(s.sha)}, ${runName(s)}, ${when(s.at)}${f.sameError.includes(s) ? '' : ' (a different error)'}`,
      );
    out.push(
      `  same error: ${f.sameError.length} of ${f.failedOnIt.length}${f.differentError.length ? ` (the others: ${[...new Set(f.differentError.map((s) => failsOn(s, testKey(f.test))!.error))].join(' | ')})` : ''}`,
    );
  }
  const both = f.branches.filter((b) => b.bothOnCommit.length > 0);
  out.push(
    both.length === 0
      ? '  same commit passed and failed: no'
      : `  same commit passed and failed: ${both.map((b) => `${b.branch} ${b.bothOnCommit.map(shortSha).join(', ')}`).join('; ')}`,
  );
  for (const b of f.branches.filter((x) => x.ownBug && x.branch !== f.branches[0]?.branch))
    out.push(
      `  ${b.branch}'s own bug: it failed there and never again after the branch's next commit (not counted)`,
    );
  out.push(`  verdict: ${verdictLine(f)}`);
  return out;
}

/** One line for a pull request. */
export function pasteLine(target: Target, findings: readonly Finding[], unread: readonly string[]): string {
  const parts = findings.map((f) => {
    const what = `\`${testKey(f.test)}\``;
    if (f.kind === 'new') return `${what}: new here`;
    return `${what}: ${VERDICT_WORDS[f.kind].toLowerCase()} (${evidence(f)})`;
  });
  for (const j of unread) parts.push(`job ${j}: no failed test in its log`);
  return `ci:history, ${runName({ runId: target.run.id, attempt: target.attempt })} on ${target.run.head_branch}: ${parts.join('; ')}.`;
}

/** The whole report. */
export function report(target: Target, history: History, findings: readonly Finding[]): string[] {
  const out = [
    `ci:history: ${runName({ runId: target.run.id, attempt: target.attempt })} on ${target.run.head_branch} (${shortSha(target.run.head_sha)}), ${when(target.run.created_at)}`,
    `looked at ${history.runsLookedAt} CI run${history.runsLookedAt === 1 ? '' : 's'} back to ${history.reachedBack ? when(history.reachedBack) : 'none'}${history.ranOutOfTime ? ' (stopped at the time limit: that is as far back as it got)' : ''}${history.logsMissing ? `; ${history.logsMissing} failed job log${history.logsMissing === 1 ? '' : 's'} GitHub no longer has, skipped` : ''}`,
    '',
  ];
  const unread: string[] = [];
  for (const [job, tests] of target.failed) if (tests.length === 0) unread.push(job);
  for (const f of findings) out.push(...findingLines(f), '');
  for (const j of unread)
    out.push(`– ${j}: failed, but its log names no failed test (not a test failure, or the log is gone)`, '');
  out.push(pasteLine(target, findings, unread));
  return out;
}

/** Everything: the target run, its failures, the history and the report's lines. */
export async function ciHistory(o: HistoryOptions, run: Run): Promise<string[]> {
  const target = await readTarget(o, run);
  if (!target) return [`ci:history: run ${run.id} on ${run.head_branch} has no failed job.`];
  const history = await readHistory(o, target);
  const findings: Finding[] = [];
  for (const [job, tests] of target.failed)
    for (const t of tests) findings.push(judge(target, job, t, history.byJob.get(job) ?? []));
  return report(target, history, findings);
}

// ---------------------------------------------------------------------------------------------------------------------

const execFileP = promisify(execFile);

const realGh: Gh = async (path) =>
  (await execFileP('gh', ['api', '-X', 'GET', path], { encoding: 'utf8', maxBuffer: 256 << 20 })).stdout;

function repo(): string {
  const fromEnv = process.env['GITHUB_REPOSITORY'];
  if (fromEnv) return fromEnv;
  const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
  const r = repoFromRemote(url);
  if (!r) throw new Error(`ci:history: cannot read owner/repo from the remote ${url.trim()}`);
  return r;
}

async function main(): Promise<void> {
  const o: HistoryOptions = {
    gh: realGh,
    slug: repo(),
    now: () => Date.now(),
    cacheDir: join(tmpdir(), 'lk-bridge-ci-history'),
  };
  const run = await resolveRun(o.gh, o.slug, process.argv[2], () =>
    execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim(),
  );
  for (const line of await ciHistory(o, run)) console.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
