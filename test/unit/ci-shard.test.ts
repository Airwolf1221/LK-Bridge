/**
 * W1 (ADR 0104, part 4): the CI shards are balanced by duration (scripts/ci-shard.ts). Every test file Vitest would run
 * is in exactly one shard, the same files and timings give the same plan, a file the timings do not know still gets a
 * shard, and the timing project's files (run alone, after the rest) are spread out.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { globSync } from 'node:fs';
import {
  listFiles,
  listPerfFiles,
  PERF_TIMINGS_FILE,
  plan,
  readTimings,
  reportKey,
  shardTime,
  timingsFromReports,
  type TestFile,
  type Timings,
} from '../../scripts/ci-shard.js';

const timings: Timings = {
  note: '',
  parallelism: 2,
  startup: 0,
  timingFileOverhead: 0,
  files: {
    'a.test.ts': 100,
    'b.test.ts': 60,
    'c.test.ts': 50,
    'd.test.ts': 40,
    't1.test.ts': 30,
    't2.test.ts': 30,
  },
};
const files: TestFile[] = [
  ...['a', 'b', 'c', 'd', 'new'].map((x) => ({ file: `${x}.test.ts`, project: 'suite' as const })),
  { file: 't1.test.ts', project: 'timing' },
  { file: 't2.test.ts', project: 'timing' },
];

describe('the duration-balanced shards', () => {
  it('place every file exactly once, deterministically, and spread the timing files', () => {
    const p = plan(files, timings, 2);
    expect(p.flatMap((s) => s.files.map((f) => f.file)).sort()).toEqual(files.map((f) => f.file).sort());
    expect(plan(files, timings, 2)).toEqual(p);
    expect(p.map((s) => s.files.filter((f) => f.project === 'timing').length)).toEqual([1, 1]);
    // The model: the larger of the suite's sum over the parallelism and its longest file plus the rest over the
    // parallelism + 1; then the timing files, each with its overhead; and the start-up once, unless the shard is empty.
    const m = { parallelism: 2, startup: 30, timingFileOverhead: 40 };
    expect(shardTime({ suite: 100, longest: 10, timing: 0, timingFiles: 0 }, m)).toBe(80);
    expect(shardTime({ suite: 100, longest: 70, timing: 0, timingFiles: 0 }, m)).toBe(110);
    expect(shardTime({ suite: 0, longest: 0, timing: 200, timingFiles: 1 }, m)).toBe(270);
    expect(shardTime({ suite: 0, longest: 0, timing: 0, timingFiles: 0 }, m)).toBe(0);
  });

  // Ten minutes a shard less about a minute of the job's own set-up. One file alone may take longer (test/f6c/scale's, until W7a.2
  // 10% rule, since I1.4): the plan then gives it a shard to itself, and no other shard is held up by it.
  it('covers the real suite: every file Vitest lists, in four shards (LEFT-4; nine before), none past nine minutes unless alone', () => {
    const all = listFiles();
    expect(all.length).toBeGreaterThan(300); // W7a (ADR 0145) removes the LegendKeeper-era tests, PR by PR
    expect(all.some((f) => f.project === 'timing')).toBe(true);
    const t = readTimings();
    const p = plan(all, t, 4);
    expect(p.reduce((n, s) => n + s.files.length, 0)).toBe(all.length);
    for (const s of p) if (s.files.length > 1) expect(shardTime(s, t)).toBeLessThan(540);
  });

  it('refreshes the timings from Vitest JSON reports, averaging a file over the reports it is in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-shard-'));
    try {
      const report = (ms: number) => ({
        testResults: [{ name: join(process.cwd(), 'test/x.test.ts'), startTime: 1_000, endTime: 1_000 + ms }],
      });
      writeFileSync(join(dir, 'one.json'), JSON.stringify(report(2_000)));
      writeFileSync(join(dir, 'two.json'), JSON.stringify(report(4_000)));
      expect(timingsFromReports([dir])).toEqual({ 'test/x.test.ts': 3 });
      // A report downloaded from CI names the runner's checkout; the key is still the repository-relative path.
      expect(
        reportKey('/home/runner/work/LK-Bridge/LK-Bridge/test/f6c/scale.test.ts', '/elsewhere/LK-Bridge'),
      ).toBe('test/f6c/scale.test.ts');
      expect(reportKey(join(process.cwd(), 'test/unit/a.test.ts'))).toBe('test/unit/a.test.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // LEFT-4: the performance budgets in two `perf` jobs, each running its files alone, one after another.
  it('LEFT-4 splits the performance budgets in two halves by recorded time, every budget file in exactly one', () => {
    const all = listPerfFiles();
    // Every file vitest.perf.config.ts would run, found without running its global set-up (the world's build).
    expect(all.map((f) => f.file)).toEqual(globSync('test/wiki/perf/**/*.perf.ts').sort());
    expect(all.length).toBeGreaterThanOrEqual(24);
    expect(all.every((f) => f.project === 'timing')).toBe(true);
    const t = readTimings(process.cwd(), PERF_TIMINGS_FILE);
    // Every budget file has a recorded time (a new one counts as the median until the next refresh).
    expect(all.filter((f) => t.files[f.file] === undefined).map((f) => f.file)).toEqual([]);
    const halves = plan(all, t, 2);
    const placed = halves.flatMap((h) => h.files.map((f) => f.file));
    expect(placed.sort()).toEqual(all.map((f) => f.file));
    // The three largest files (w3a, w5c, perf3) are not all on one side, and the halves are within a minute.
    const largest = [
      'test/wiki/perf/w3a.perf.ts',
      'test/wiki/perf/w5c.perf.ts',
      'test/wiki/perf/perf3.perf.ts',
    ];
    expect(halves.every((h) => h.files.some((f) => largest.includes(f.file)))).toBe(true);
    const [a, b] = halves.map((h) => shardTime(h, t));
    expect(Math.abs(a! - b!)).toBeLessThan(60);
    expect(plan(all, t, 2)).toEqual(halves);
  });
});
