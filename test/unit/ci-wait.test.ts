/**
 * CI1 (ADR 0117): `npm run ci:wait` polls a commit's check runs until `check` completes, with a fake clock and fixture
 * runs (no GitHub, no `gh`).
 */
import { describe, expect, it } from 'vitest';
import {
  CHECK_JOB,
  MAX_POLL_ERRORS,
  failingJobs,
  jobLine,
  jobLines,
  logTail,
  repoFromRemote,
  runUrl,
  verdict,
  waitForCheck,
  type CheckRun,
} from '../../scripts/ci-wait.js';

const run = (name: string, status: string, conclusion: string | null, seconds = 90, id = 1): CheckRun => ({
  id,
  name,
  status,
  conclusion,
  started_at: '2026-12-14T10:00:00Z',
  completed_at:
    status === 'completed'
      ? new Date(Date.parse('2026-12-14T10:00:00Z') + seconds * 1000).toISOString()
      : null,
  details_url: `https://github.com/o/r/actions/runs/777/job/${id}`,
});

describe('verdict', () => {
  it('is pending until `check` completes, whatever the other jobs did', () => {
    expect(verdict([])).toBe('pending');
    expect(verdict([run('static', 'completed', 'failure')])).toBe('pending');
    expect(verdict([run('static', 'completed', 'failure'), run(CHECK_JOB, 'in_progress', null)])).toBe(
      'pending',
    );
  });
  it('follows the conclusion of `check`', () => {
    expect(verdict([run(CHECK_JOB, 'completed', 'success')])).toBe('success');
    expect(verdict([run(CHECK_JOB, 'completed', 'failure')])).toBe('failure');
    expect(verdict([run(CHECK_JOB, 'completed', 'cancelled')])).toBe('failure');
  });
});

describe('the report', () => {
  it('prints one line per job, `check` last', () => {
    const runs = [
      run(CHECK_JOB, 'completed', 'failure', 400, 9),
      run('test (shard 2/9)', 'completed', 'failure', 61, 3),
      run('static', 'completed', 'success', 45, 2),
      run('perf-images', 'completed', 'skipped', 0, 4),
    ];
    expect(jobLines(runs)).toEqual([
      '– perf-images: skipped (0s)',
      '✓ static: success (45s)',
      '✗ test (shard 2/9): failure (1m01s)',
      '✗ check: failure (6m40s)',
    ]);
    expect(jobLine(run('e2e', 'in_progress', null))).toBe('… e2e: in_progress');
  });

  it('names the failing jobs, not `check`, skipped or green ones', () => {
    const runs = [
      run(CHECK_JOB, 'completed', 'failure'),
      run('a', 'completed', 'failure'),
      run('b', 'completed', 'timed_out'),
      run('c', 'completed', 'skipped'),
      run('d', 'completed', 'success'),
    ];
    expect(failingJobs(runs).map((r) => r.name)).toEqual(['a', 'b']);
  });

  it('prints the tail of a log, without timestamps or colour', () => {
    const log =
      Array.from({ length: 100 }, (_, i) => `2026-12-14T10:00:00.1234567Z \u001b[31mline ${i}\u001b[0m`).join(
        '\n',
      ) + '\n\n';
    const tail = logTail(log, 3).split('\n');
    expect(tail).toEqual(['line 97', 'line 98', 'line 99']);
  });

  it('finds the workflow run and the repository', () => {
    expect(runUrl(run('x', 'completed', 'success', 1, 5))).toBe('https://github.com/o/r/actions/runs/777');
    expect(repoFromRemote('https://github.com/Airwolf1221/LK-Bridge')).toBe('Airwolf1221/LK-Bridge');
    expect(repoFromRemote('git@github.com:Airwolf1221/LK-Bridge.git')).toBe('Airwolf1221/LK-Bridge');
    expect(repoFromRemote('http://local_proxy@127.0.0.1:1234/git/Airwolf1221/LK-Bridge')).toBe(
      'Airwolf1221/LK-Bridge',
    );
  });
});

/** A fake clock: sleeping advances it, and each poll answers the next scripted result. */
function harness(script: (CheckRun[] | Error)[], timeoutMs = 45 * 60_000) {
  let t = 0;
  let polls = 0;
  const notes: string[] = [];
  const opts = {
    fetchRuns: () => {
      const next = script[Math.min(polls++, script.length - 1)]!;
      if (next instanceof Error) throw next;
      return next;
    },
    sleep: (ms: number) => {
      t += ms;
      return Promise.resolve();
    },
    now: () => t,
    intervalMs: 60_000,
    timeoutMs,
    note: (m: string) => notes.push(m),
  };
  return { opts, polls: () => polls, minutes: () => t / 60_000, notes };
}

describe('waitForCheck', () => {
  it('polls once a minute until `check` completes, then reports green', async () => {
    const pending = [run('static', 'completed', 'success'), run(CHECK_JOB, 'in_progress', null)];
    const h = harness([
      [],
      pending,
      pending,
      [run('static', 'completed', 'success'), run(CHECK_JOB, 'completed', 'success')],
    ]);
    const r = await waitForCheck(h.opts);
    expect(r.outcome).toBe('done');
    expect(r.outcome === 'done' && r.verdict).toBe('success');
    expect(h.polls()).toBe(4);
    expect(h.minutes()).toBe(3);
  });

  it('reports red when `check` fails', async () => {
    const h = harness([
      [run('test (shard 1/9)', 'completed', 'failure'), run(CHECK_JOB, 'completed', 'failure')],
    ]);
    const r = await waitForCheck(h.opts);
    expect(r.outcome === 'done' && r.verdict).toBe('failure');
  });

  it('times out after 45 minutes with the runs it last saw', async () => {
    const h = harness([[run(CHECK_JOB, 'in_progress', null)]]);
    const r = await waitForCheck(h.opts);
    expect(r.outcome).toBe('timeout');
    expect(h.minutes()).toBe(45);
    expect(h.polls()).toBe(46);
  });

  it('says once, after 5 minutes, that a commit with no runs may not run CI at all', async () => {
    const h = harness([[]], 8 * 60_000);
    const r = await waitForCheck(h.opts);
    expect(r.outcome).toBe('timeout');
    expect(h.notes).toHaveLength(1);
    expect(h.notes[0]).toMatch(/docs or Markdown/);
  });

  it('survives a failed poll but gives up after repeated ones', async () => {
    const ok = [run(CHECK_JOB, 'completed', 'success')];
    const flaky = harness([new Error('boom'), new Error('boom'), ok]);
    expect((await waitForCheck(flaky.opts)).outcome).toBe('done');
    const down = harness([new Error('network down')]);
    const r = await waitForCheck(down.opts);
    expect(r.outcome).toBe('error');
    expect(r.outcome === 'error' && r.error).toBe('network down');
    expect(down.polls()).toBe(MAX_POLL_ERRORS);
  });
});
