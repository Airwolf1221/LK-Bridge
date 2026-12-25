/**
 * FLAKE-2: `npm run ci:history` says whether a failed test is a known intermittent failure, from saved, shortened CI
 * logs (test/fixtures/ci-history) and a fake `gh` (no GitHub).
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ciHistory,
  normaliseError,
  parseFailures,
  readHistory,
  readTarget,
  resolveRun,
  type Gh,
  type HistoryOptions,
  type Run,
} from '../../scripts/ci-history.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/ci-history/${name}`, import.meta.url), 'utf8');
const PLAYWRIGHT = fixture('playwright-e2e.txt');
const VITEST = fixture('vitest-shard.txt');
const PERF = fixture('vitest-perf.txt');
const E2E_TEST =
  'test/e2e/zzzz-image-bin.spec.ts > FB-140 the dialog, the bin and Delete now, at a phone’s width';
const E2E_ERROR = 'Error: expect(locator).toContainText(expected) failed';
/** The same test, failing with another error. */
const PLAYWRIGHT_OTHER = PLAYWRIGHT.replace(E2E_ERROR, 'Error: page.goto: net::ERR_CONNECTION_REFUSED');
const PASSED = 'all good\n';

interface FakeJob {
  readonly name: string;
  readonly conclusion: 'success' | 'failure';
  /** The log; null when GitHub no longer has it. */
  readonly log?: string | null;
}
interface FakeRun {
  readonly id: number;
  readonly branch: string;
  readonly sha: string;
  readonly at: string;
  /** One list of jobs per attempt. */
  readonly attempts: readonly (readonly FakeJob[])[];
}

const NOW = Date.parse('2026-12-24T21:00:00Z');
const SLUG = 'o/r';

/** A fake `gh api` over the runs given, and the paths it was asked for. */
function fakeGh(runs: readonly FakeRun[]): { gh: Gh; asked: string[] } {
  const asked: string[] = [];
  const jobIds = new Map<string, number>();
  const logs = new Map<number, string | null>();
  let next = 1000;
  const jobsOf = (r: FakeRun, attempt: number) =>
    r.attempts[attempt - 1]!.map((j) => {
      const key = `${r.id}/${attempt}/${j.name}`;
      if (!jobIds.has(key)) {
        jobIds.set(key, next);
        logs.set(next++, j.log === undefined ? (j.conclusion === 'success' ? PASSED : PLAYWRIGHT) : j.log);
      }
      return { id: jobIds.get(key)!, name: j.name, status: 'completed', conclusion: j.conclusion };
    });
  const asRun = (r: FakeRun): Run => ({
    id: r.id,
    run_attempt: r.attempts.length,
    head_branch: r.branch,
    head_sha: r.sha,
    created_at: r.at,
    status: 'completed',
  });
  const gh: Gh = (path) => Promise.resolve().then(() => answer(path));
  const answer = (path: string): string => {
    asked.push(path);
    let m: RegExpExecArray | null;
    if ((m = /^repos\/o\/r\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(path))) {
      const r = runs.find((x) => x.id === Number(m![1]))!;
      return JSON.stringify({ jobs: jobsOf(r, Number(m[2])) });
    }
    if ((m = /^repos\/o\/r\/actions\/jobs\/(\d+)\/logs$/.exec(path))) {
      const log = logs.get(Number(m[1]));
      if (log === null || log === undefined) throw new Error('HTTP 410: Gone');
      return log;
    }
    if ((m = /^repos\/o\/r\/actions\/runs\/(\d+)$/.exec(path)))
      return JSON.stringify(asRun(runs.find((x) => x.id === Number(m![1]))!));
    if ((m = /^repos\/o\/r\/pulls\/(\d+)$/.exec(path))) return JSON.stringify({ head: { ref: 'fix/pr' } });
    if ((m = /^repos\/o\/r\/actions\/workflows\/ci\.yml\/runs\?branch=([^&]+)&per_page=1$/.exec(path))) {
      const b = decodeURIComponent(m[1]!);
      const mine = runs.filter((r) => r.branch === b).sort((a, z) => z.at.localeCompare(a.at));
      return JSON.stringify({ workflow_runs: mine.slice(0, 1).map(asRun) });
    }
    if (/^repos\/o\/r\/actions\/workflows\/ci\.yml\/runs\?per_page=100&page=1&created=/.test(path))
      return JSON.stringify({ workflow_runs: runs.map(asRun) });
    throw new Error(`fake gh: unexpected ${path}`);
  };
  return { gh, asked };
}

const options = (gh: Gh, now: () => number = () => NOW): HistoryOptions => ({
  gh,
  slug: SLUG,
  now,
  cacheDir: mkdtempSync(join(tmpdir(), 'ci-history-test-')),
});

const fail = (log: string | null = PLAYWRIGHT): FakeJob => ({ name: 'e2e', conclusion: 'failure', log });
const pass: FakeJob = { name: 'e2e', conclusion: 'success' };
const TARGET: FakeRun = {
  id: 90000500,
  branch: 'fix/mine',
  sha: 'aaaaaaa1',
  at: '2026-12-24T20:00:00Z',
  attempts: [[fail()]],
};

async function reportFor(history: readonly FakeRun[], target: FakeRun = TARGET): Promise<string> {
  const { gh } = fakeGh([target, ...history]);
  const o = options(gh);
  const run = await resolveRun(gh, SLUG, String(target.id), () => target.branch);
  return (await ciHistory(o, run)).join('\n');
}

describe('reading the logs', () => {
  it('reads a Playwright failure: file, title and the first line of its error', () => {
    expect(parseFailures(PLAYWRIGHT)).toEqual([
      {
        file: 'test/e2e/zzzz-image-bin.spec.ts',
        title: 'FB-140 the dialog, the bin and Delete now, at a phone’s width',
        error: E2E_ERROR,
      },
    ]);
  });

  it('reads a Vitest failure, with its timestamps and colour codes', () => {
    expect(VITEST).toContain('\u001b[');
    const [f, ...rest] = parseFailures(VITEST);
    expect(rest).toEqual([]);
    expect(f!.file).toBe('test/tools/w3b2-tools-newest.test.ts');
    expect(f!.title).toBe(
      'the stage each tool arrived in > E-24 schema change: should a new action or filter be announced in LATER_OPTIONS?',
    );
    expect(f!.error).toMatch(/^Error: Snapshot `the stage each tool arrived in > .* 1` mismatched$/);
  });

  it('#389 reads a failed performance budget (a `*.perf.ts` file) in a `perf` job’s log', () => {
    expect(PERF).toContain('\u001b[');
    expect(parseFailures(PERF)).toEqual([
      {
        file: 'test/wiki/perf/due.perf.ts',
        title: 'keeps three live dashboards responsive during agent edits and the entire due drain',
        error: 'AssertionError: expected 166.9365939999998 to be less than 100',
      },
    ]);
  });

  it('gives each of several Vitest headers over one error that error, and reads a file that failed whole', () => {
    const log = [
      ' FAIL  suite  test/a.test.ts > one',
      ' FAIL  suite  test/a.test.ts > two',
      'AssertionError: expected 1 to be 2',
      '⎯⎯⎯[1/2]⎯',
      ' FAIL  suite  test/b.test.ts [ test/b.test.ts ]',
      "Error: Cannot find module './gone.js'",
    ].join('\n');
    expect(parseFailures(log)).toEqual([
      { file: 'test/a.test.ts', title: 'one', error: 'AssertionError: expected 1 to be 2' },
      { file: 'test/a.test.ts', title: 'two', error: 'AssertionError: expected 1 to be 2' },
      { file: 'test/b.test.ts', title: '(the file)', error: "Error: Cannot find module './gone.js'" },
    ]);
  });

  it('reads nothing from a log with no failed test', () => {
    expect(parseFailures('Run npm run lint\n  12:3  error  no-unused-vars\n')).toEqual([]);
  });
});

describe('FLAKE-2 the verdict', () => {
  it('FLAKE-2 the same error on two other branches is a known intermittent failure', async () => {
    const out = await reportFor([
      { id: 90000401, branch: 'fix/b', sha: 'bbbbbbb1', at: '2026-12-23T10:00:00Z', attempts: [[fail()]] },
      { id: 90000402, branch: 'fix/c', sha: 'ccccccc1', at: '2026-12-22T10:00:00Z', attempts: [[fail()]] },
      { id: 90000403, branch: 'fix/d', sha: 'ddddddd1', at: '2026-12-22T09:00:00Z', attempts: [[pass]] },
    ]);
    expect(out).toContain(`✗ ${E2E_TEST}  [e2e]`);
    expect(out).toContain('failed on it: 2 of them');
    expect(out).toContain('fix/b bbbbbbb, run 90000401, 2026-12-23 10:00 UTC');
    expect(out).toContain('same error: 2 of 2');
    expect(out).toContain(
      'verdict: Known intermittent failure: the same test and error on fix/b (run 90000401); fix/c (run 90000402).',
    );
    expect(out.split('\n').at(-1)).toBe(
      `ci:history, run 90000500 on fix/mine: \`${E2E_TEST}\`: known intermittent failure (fix/b (run 90000401); fix/c (run 90000402)).`,
    );
  });

  it('FLAKE-2 a pass and a failure on one commit of another branch is a known intermittent failure', async () => {
    const out = await reportFor([
      {
        id: 90000401,
        branch: 'fix/b',
        sha: 'bbbbbbb1',
        at: '2026-12-23T10:00:00Z',
        attempts: [[fail()], [pass]],
      },
    ]);
    expect(out).toContain('same commit passed and failed: fix/b bbbbbbb');
    expect(out).toContain(
      'verdict: Known intermittent failure: the same test and error on fix/b (run 90000401; passed and failed on bbbbbbb).',
    );
  });

  it('FLAKE-2 the same test with a different error isn’t counted as the same failure', async () => {
    const out = await reportFor([
      {
        id: 90000401,
        branch: 'fix/b',
        sha: 'bbbbbbb1',
        at: '2026-12-23T10:00:00Z',
        attempts: [[fail(PLAYWRIGHT_OTHER)]],
      },
      {
        id: 90000402,
        branch: 'fix/c',
        sha: 'ccccccc1',
        at: '2026-12-22T10:00:00Z',
        attempts: [[fail(PLAYWRIGHT_OTHER)]],
      },
    ]);
    expect(out).toContain('failed on it: 2 of them');
    expect(out).toContain('fix/b bbbbbbb, run 90000401, 2026-12-23 10:00 UTC (a different error)');
    expect(out).toContain('same error: 0 of 2 (the others: Error: page.goto: net::ERR_CONNECTION_REFUSED)');
    expect(out).toContain('verdict: New here');
  });

  it('FLAKE-2 a failure seen nowhere else is new here', async () => {
    const out = await reportFor([
      { id: 90000401, branch: 'fix/b', sha: 'bbbbbbb1', at: '2026-12-23T10:00:00Z', attempts: [[pass]] },
      {
        id: 90000402,
        branch: 'fix/c',
        sha: 'ccccccc1',
        at: '2026-12-22T10:00:00Z',
        attempts: [[pass], [pass]],
      },
    ]);
    expect(out).toContain('looked at: 3 other jobs named e2e, every attempt (3 passed, 0 failed)');
    expect(out).toContain('failed on it: none of them');
    expect(out).toContain(
      "verdict: New here: not seen on another branch. Treat it as this change's until shown otherwise.",
    );
    expect(out.split('\n').at(-1)).toBe(`ci:history, run 90000500 on fix/mine: \`${E2E_TEST}\`: new here.`);
  });

  it('FLAKE-2 one other branch is seen once before', async () => {
    const out = await reportFor([
      { id: 90000401, branch: 'fix/b', sha: 'bbbbbbb1', at: '2026-12-23T10:00:00Z', attempts: [[fail()]] },
    ]);
    expect(out).toContain('verdict: Seen once before: on one other branch, fix/b (run 90000401).');
  });

  it('FLAKE-2 a failure fixed by its own branch’s next commit isn’t intermittent', async () => {
    const out = await reportFor([
      { id: 90000401, branch: 'fix/b', sha: 'bbbbbbb1', at: '2026-12-22T10:00:00Z', attempts: [[fail()]] },
      { id: 90000402, branch: 'fix/b', sha: 'bbbbbbb2', at: '2026-12-22T11:00:00Z', attempts: [[pass]] },
      { id: 90000403, branch: 'fix/c', sha: 'ccccccc1', at: '2026-12-22T12:00:00Z', attempts: [[fail()]] },
      { id: 90000404, branch: 'fix/c', sha: 'ccccccc2', at: '2026-12-22T13:00:00Z', attempts: [[pass]] },
      { id: 90000405, branch: 'fix/c', sha: 'ccccccc3', at: '2026-12-22T14:00:00Z', attempts: [[pass]] },
    ]);
    expect(out).toContain('failed on it: 2 of them');
    expect(out).toContain("fix/b's own bug: it failed there and never again after the branch's next commit");
    expect(out).toContain("fix/c's own bug");
    expect(out).toContain('verdict: New here');
  });

  it('FLAKE-2 a failure that comes back on its branch after a clean commit still counts', async () => {
    const out = await reportFor([
      { id: 90000401, branch: 'fix/b', sha: 'bbbbbbb1', at: '2026-12-22T10:00:00Z', attempts: [[fail()]] },
      { id: 90000402, branch: 'fix/b', sha: 'bbbbbbb2', at: '2026-12-22T11:00:00Z', attempts: [[pass]] },
      { id: 90000403, branch: 'fix/b', sha: 'bbbbbbb3', at: '2026-12-22T12:00:00Z', attempts: [[fail()]] },
      { id: 90000404, branch: 'fix/c', sha: 'ccccccc1', at: '2026-12-22T13:00:00Z', attempts: [[fail()]] },
    ]);
    expect(out).not.toContain('own bug');
    expect(out).toContain(
      'verdict: Known intermittent failure: the same test and error on fix/c (run 90000404); fix/b (run 90000403, run 90000401).',
    );
  });

  it('FLAKE-2 numbers and ids in an error don’t make it a different one', async () => {
    expect(normaliseError('Timeout 5000ms exceeded at 2026-12-24T11:03:45.677Z for b_ht8h0r6w0mvcv7yg')).toBe(
      normaliseError('Timeout 30000ms exceeded at 2026-12-23T09:00:01Z for b_dmk01hv0p3a4nvec'),
    );
    expect(normaliseError('run 3f2c9a1b-0d4e-4f5a-9b6c-7d8e9f0a1b2c failed with 3')).toBe(
      normaliseError('run 00000000-1111-2222-3333-444444444444 failed with 12'),
    );
    expect(normaliseError('expected true to be false')).not.toBe(normaliseError('expected false to be true'));
    const withId = (id: string, ms: number) =>
      PLAYWRIGHT.replace(E2E_ERROR, `Error: block ${id} not ready after ${ms}ms`);
    const target: FakeRun = { ...TARGET, attempts: [[fail(withId('b_aaaaaaaaaaaaaaa1', 5000))]] };
    const out = await reportFor(
      [
        {
          id: 90000401,
          branch: 'fix/b',
          sha: 'bbbbbbb1',
          at: '2026-12-23T10:00:00Z',
          attempts: [[fail(withId('b_q8h0r6w0mvcv7yg2', 5012))]],
        },
        {
          id: 90000402,
          branch: 'fix/c',
          sha: 'ccccccc1',
          at: '2026-12-22T10:00:00Z',
          attempts: [[fail(withId('b_zz01hv0p3a4nvec9', 4999))]],
        },
      ],
      target,
    );
    expect(out).toContain('same error: 2 of 2');
    expect(out).toContain('verdict: Known intermittent failure');
  });
});

describe('FLAKE-2 the history', () => {
  it('skips and counts a log GitHub no longer has, and fetches no log for a pass', async () => {
    const runs: FakeRun[] = [
      TARGET,
      {
        id: 90000401,
        branch: 'fix/b',
        sha: 'bbbbbbb1',
        at: '2026-12-23T10:00:00Z',
        attempts: [[fail(null)], [pass]],
      },
      { id: 90000402, branch: 'fix/c', sha: 'ccccccc1', at: '2026-12-22T10:00:00Z', attempts: [[pass]] },
    ];
    const { gh, asked } = fakeGh(runs);
    const o = options(gh);
    const out = (await ciHistory(o, await resolveRun(gh, SLUG, '90000500', () => 'x'))).join('\n');
    expect(out).toContain('1 failed job log GitHub no longer has, skipped');
    expect(out).toContain('(2 passed, 0 failed, 1 with the log gone)');
    // The target's log and the gone one: the passes were counted from the jobs list alone.
    expect(asked.filter((p) => p.endsWith('/logs'))).toHaveLength(2);
  });

  it('reads both kinds of job, and only the jobs of the same name', async () => {
    const shard = (conclusion: 'success' | 'failure'): FakeJob => ({
      name: 'test (shard 3/9)',
      conclusion,
      log: conclusion === 'failure' ? VITEST : PASSED,
    });
    const target: FakeRun = {
      ...TARGET,
      attempts: [[fail(), shard('failure'), { name: 'check', conclusion: 'failure' }]],
    };
    const out = await reportFor(
      [
        {
          id: 90000401,
          branch: 'fix/b',
          sha: 'bbbbbbb1',
          at: '2026-12-23T10:00:00Z',
          attempts: [[pass, shard('failure')]],
        },
        {
          id: 90000402,
          branch: 'fix/c',
          sha: 'ccccccc1',
          at: '2026-12-22T10:00:00Z',
          attempts: [[pass, shard('failure')]],
        },
        {
          id: 90000403,
          branch: 'fix/d',
          sha: 'ddddddd1',
          at: '2026-12-22T09:00:00Z',
          attempts: [[{ name: 'static', conclusion: 'failure', log: VITEST }]],
        },
      ],
      target,
    );
    expect(out).toContain(`✗ ${E2E_TEST}  [e2e]`);
    expect(out).toContain('[test (shard 3/9)]');
    expect(out).toContain(
      'looked at: 2 other jobs named test (shard 3/9), every attempt (0 passed, 2 failed)',
    );
    expect(out).toMatch(/w3b2-tools-newest\.test\.ts > [^`]*`: known intermittent failure/);
    expect(out).toContain(`\`${E2E_TEST}\`: new here`);
  });

  it('takes the newest attempt with a failed job, and says when a failed job names no test', async () => {
    const target: FakeRun = {
      ...TARGET,
      attempts: [[{ name: 'static', conclusion: 'failure', log: 'eslint: 3 problems\n' }], [pass]],
    };
    const { gh } = fakeGh([target]);
    const t = await readTarget(options(gh), await resolveRun(gh, SLUG, '90000500', () => 'x'));
    expect(t!.attempt).toBe(1);
    const out = (await ciHistory(options(gh), await resolveRun(gh, SLUG, '90000500', () => 'x'))).join('\n');
    expect(out).toContain('– static: failed, but its log names no failed test');
    expect(out.split('\n').at(-1)).toContain('job static: no failed test in its log');
  });

  it('stops at the time limit and says how far back it got', async () => {
    const history: FakeRun[] = Array.from({ length: 20 }, (_, i) => ({
      id: 90000300 + i,
      branch: `fix/${i}`,
      sha: `s${i}`,
      at: new Date(Date.parse('2026-12-24T19:00:00Z') - i * 3_600_000).toISOString(),
      attempts: [[pass]],
    }));
    const { gh } = fakeGh([TARGET, ...history]);
    let clock = NOW;
    // Every reading of the clock is ten seconds later: the two minutes run out part of the way through.
    const o = options(gh, () => (clock += 10_000));
    const t = (await readTarget(o, await resolveRun(gh, SLUG, '90000500', () => 'x')))!;
    const h = await readHistory(o, t);
    expect(h.ranOutOfTime).toBe(true);
    expect(h.runsLookedAt).toBeGreaterThan(0);
    expect(h.runsLookedAt).toBeLessThan(21);
    expect(h.reachedBack).not.toBeNull();
  });

  it('finds the run from a pull request’s number or the current branch', async () => {
    const runs: FakeRun[] = [
      { id: 90000501, branch: 'fix/pr', sha: 'p1', at: '2026-12-24T10:00:00Z', attempts: [[pass]] },
      { id: 90000502, branch: 'fix/pr', sha: 'p2', at: '2026-12-24T11:00:00Z', attempts: [[pass]] },
      TARGET,
    ];
    const { gh } = fakeGh(runs);
    expect((await resolveRun(gh, SLUG, '288', () => 'x')).id).toBe(90000502);
    expect((await resolveRun(gh, SLUG, undefined, () => 'fix/mine')).id).toBe(90000500);
    await expect(resolveRun(gh, SLUG, 'abc', () => 'x')).rejects.toThrow(
      /neither a run id nor a pull request/,
    );
  });
});
