/**
 * CI1 (ADR 0117): waits for CI's `check` job on one commit and reports it, so a session can run the full suite on GitHub
 * (free here: the repository is public) instead of in its own container.
 *
 *   npm run ci:wait [sha]                       the commit's sha (default: HEAD)
 *   npm run ci:wait -- [sha] --interval 60 --timeout 45
 *
 * Polls the REST check-runs of the commit once a minute, quietly (GraphQL is unavailable to sessions), until the job
 * `check` has completed. It then prints one line per job and the run's address. For each job that did not succeed it
 * prints the job's name and the tail of its log (REST actions/jobs/{id}/logs). Exit code 0 when `check` succeeded, 1
 * otherwise (a failure, or no result within the timeout: 45 minutes by default).
 *
 * It needs `gh` signed in (a session has it) and a pushed commit. A change to docs or Markdown alone starts no CI run
 * (.github/workflows/ci.yml), so there is no `check` to wait for: the script says so rather than waiting for ever.
 */
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const DEFAULT_INTERVAL_SECONDS = 60;
export const DEFAULT_TIMEOUT_MINUTES = 45;
/** Lines of a failing job's log that are printed. */
export const LOG_TAIL_LINES = 60;
/** Consecutive failed polls (network, rate limit) before the script gives up. */
export const MAX_POLL_ERRORS = 5;
/** A commit with no check run at all after this long is probably a change CI does not run for. */
export const NO_RUNS_HINT_SECONDS = 300;

/** The part of a check run this script reads. */
export interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly started_at: string | null;
  readonly completed_at: string | null;
  readonly html_url?: string | null;
  readonly details_url?: string | null;
}

export type Verdict = 'pending' | 'success' | 'failure';

export const CHECK_JOB = 'check';

/** `check` completed with success: green; completed otherwise: red; not completed (or not there yet): pending. */
export function verdict(runs: readonly CheckRun[]): Verdict {
  const check = runs.find((r) => r.name === CHECK_JOB);
  if (!check || check.status !== 'completed') return 'pending';
  return check.conclusion === 'success' ? 'success' : 'failure';
}

const GOOD = new Set(['success', 'neutral', 'skipped']);

/** A completed job that did not succeed (a skipped one did not fail). */
export const isFailure = (r: CheckRun): boolean => r.status === 'completed' && !GOOD.has(r.conclusion ?? '');

export function duration(r: Pick<CheckRun, 'started_at' | 'completed_at'>): string {
  if (!r.started_at || !r.completed_at) return '';
  const s = Math.max(0, Math.round((Date.parse(r.completed_at) - Date.parse(r.started_at)) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

/** One line for a job: its symbol, name, state and time. */
export function jobLine(r: CheckRun): string {
  if (r.status !== 'completed') return `… ${r.name}: ${r.status}`;
  const t = duration(r);
  const state = r.conclusion ?? 'unknown';
  const mark = state === 'success' ? '✓' : state === 'skipped' || state === 'neutral' ? '–' : '✗';
  return `${mark} ${r.name}: ${state}${t ? ` (${t})` : ''}`;
}

/** The report's job lines: `check` last, the rest by name. */
export function jobLines(runs: readonly CheckRun[]): string[] {
  return [...runs]
    .sort((a, b) =>
      a.name === CHECK_JOB ? 1 : b.name === CHECK_JOB ? -1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    .map(jobLine);
}

/** The jobs whose log is printed: every one that did not succeed, except the `check` aggregate (it only says which). */
export function failingJobs(runs: readonly CheckRun[]): CheckRun[] {
  return runs.filter((r) => isFailure(r) && r.name !== CHECK_JOB);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /;

/** The last `lines` lines of a job log, without Actions' timestamps and colour codes. */
export function logTail(log: string, lines = LOG_TAIL_LINES): string {
  const all = log
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => l.replace(STAMP, ''));
  while (all.length > 0 && all[all.length - 1]!.trim() === '') all.pop();
  return all.slice(-lines).join('\n');
}

/** owner/repo from a git remote URL (https, ssh or a proxy URL ending in owner/repo[.git]). */
export function repoFromRemote(url: string): string | null {
  const m = /([^/:]+)\/([^/:]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The workflow run's address, from a job's details URL (…/actions/runs/<run>/job/<job>). */
export function runUrl(r: Pick<CheckRun, 'details_url' | 'html_url'>): string | null {
  const m = /^(https:\/\/[^/]+\/[^/]+\/[^/]+\/actions\/runs\/\d+)/.exec(r.details_url ?? r.html_url ?? '');
  return m ? m[1]! : null;
}

export interface WaitOptions {
  /** The commit's check runs now (throws when the poll fails). */
  readonly fetchRuns: () => CheckRun[] | Promise<CheckRun[]>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly intervalMs: number;
  readonly timeoutMs: number;
  /** Called with a note worth saying once while waiting (quiet otherwise). */
  readonly note?: (message: string) => void;
}

export type WaitResult =
  | { readonly outcome: 'done'; readonly verdict: 'success' | 'failure'; readonly runs: CheckRun[] }
  | { readonly outcome: 'timeout'; readonly runs: CheckRun[] }
  | { readonly outcome: 'error'; readonly runs: CheckRun[]; readonly error: string };

/** Polls until `check` completes, the timeout passes, or polling fails MAX_POLL_ERRORS times running. */
export async function waitForCheck(o: WaitOptions): Promise<WaitResult> {
  const start = o.now();
  let runs: CheckRun[] = [];
  let errors = 0;
  let hinted = false;
  for (;;) {
    try {
      runs = await o.fetchRuns();
      errors = 0;
      const v = verdict(runs);
      if (v !== 'pending') return { outcome: 'done', verdict: v, runs };
      if (!hinted && runs.length === 0 && o.now() - start >= NO_RUNS_HINT_SECONDS * 1000) {
        hinted = true;
        o.note?.(
          'no check run for this commit after 5 minutes: is it pushed? (A change to docs or Markdown alone starts no CI run.)',
        );
      }
    } catch (e) {
      errors++;
      if (errors >= MAX_POLL_ERRORS)
        return { outcome: 'error', runs, error: e instanceof Error ? e.message : String(e) };
    }
    const left = o.timeoutMs - (o.now() - start);
    if (left <= 0) return { outcome: 'timeout', runs };
    await o.sleep(Math.min(o.intervalMs, left));
  }
}

// ---------------------------------------------------------------------------------------------------------------------

function gh(args: string[]): string {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 256 << 20,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function repo(): string {
  const fromEnv = process.env['GITHUB_REPOSITORY'];
  if (fromEnv) return fromEnv;
  const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
  const r = repoFromRemote(url);
  if (!r) throw new Error(`ci:wait: cannot read owner/repo from the remote ${url.trim()}`);
  return r;
}

/** Every check run of the commit (REST, paged by hand). */
function fetchCheckRuns(slug: string, sha: string): CheckRun[] {
  const out: CheckRun[] = [];
  for (let page = 1; page <= 10; page++) {
    const body = JSON.parse(
      gh([
        'api',
        '-X',
        'GET',
        `repos/${slug}/commits/${sha}/check-runs`,
        '-f',
        'per_page=100',
        '-f',
        `page=${page}`,
      ]),
    ) as { total_count: number; check_runs: CheckRun[] };
    out.push(...body.check_runs);
    if (out.length >= body.total_count || body.check_runs.length === 0) break;
  }
  return out;
}

function jobLog(slug: string, id: number): string {
  try {
    return logTail(gh(['api', '-X', 'GET', `repos/${slug}/actions/jobs/${id}/logs`]));
  } catch (e) {
    return `(the log could not be read: ${e instanceof Error ? e.message.split('\n')[0] : String(e)})`;
  }
}

function numberArg(args: string[], flag: string, fallback: number): number {
  const i = args.indexOf(flag);
  if (i < 0) return fallback;
  const n = Number(args[i + 1]);
  if (!(n > 0)) throw new Error(`ci:wait: ${flag} needs a positive number`);
  args.splice(i, 2);
  return n;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const intervalS = numberArg(args, '--interval', DEFAULT_INTERVAL_SECONDS);
  const timeoutMin = numberArg(args, '--timeout', DEFAULT_TIMEOUT_MINUTES);
  const sha = (args[0] ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })).trim();
  const slug = repo();
  console.log(`ci:wait ${slug}@${sha.slice(0, 9)}: polling every ${intervalS} s, up to ${timeoutMin} min`);
  const result = await waitForCheck({
    fetchRuns: () => fetchCheckRuns(slug, sha),
    sleep: (ms) => sleep(ms),
    now: () => Date.now(),
    intervalMs: intervalS * 1000,
    timeoutMs: timeoutMin * 60_000,
    note: (m) => console.log(`ci:wait: ${m}`),
  });
  const { runs } = result;
  for (const line of jobLines(runs)) console.log(line);
  const url = runs.map(runUrl).find((u) => u !== null);
  if (url) console.log(`run: ${url}`);
  if (result.outcome === 'timeout') {
    const open = runs.filter((r) => r.status !== 'completed').map((r) => r.name);
    console.error(
      `ci:wait: TIMED OUT after ${timeoutMin} minutes: \`${CHECK_JOB}\` has not completed${open.length ? ` (still running: ${open.join(', ')})` : runs.length ? '' : ' and the commit has no check runs'}. Run \`npm run ci:wait ${sha.slice(0, 9)}\` again to keep waiting.`,
    );
    process.exit(1);
  }
  if (result.outcome === 'error') {
    console.error(`ci:wait: stopped, ${MAX_POLL_ERRORS} polls in a row failed: ${result.error}`);
    process.exit(1);
  }
  for (const r of failingJobs(runs)) {
    console.log(`\n──── ${r.name}: ${r.conclusion} — last ${LOG_TAIL_LINES} lines of its log ────`);
    console.log(jobLog(slug, r.id));
  }
  if (result.verdict === 'success') {
    console.log(`\nci:wait: GREEN. \`${CHECK_JOB}\` succeeded.`);
    process.exit(0);
  }
  console.error(
    `\nci:wait: RED. \`${CHECK_JOB}\` ${runs.find((r) => r.name === CHECK_JOB)?.conclusion ?? 'failed'}.`,
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
