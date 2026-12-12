/**
 * W1 (ADR 0104, part 4): the CI shards are balanced by duration (scripts/ci-shard.ts). Every test file Vitest would run
 * is in exactly one shard, the same files and timings give the same plan, a file the timings do not know still gets a
 * shard, and the timing project's files (run alone, after the rest) are spread out.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  listFiles,
  plan,
  readTimings,
  shardTime,
  timingsFromReports,
  type TestFile,
  type Timings,
} from '../../scripts/ci-shard.js';

const timings: Timings = {
  note: '',
  parallelism: 2,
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
    // The model: the larger of the longest suite file and the suite's sum over the parallelism, plus the timing files.
    expect(shardTime({ suite: 100, longest: 80, timing: 10 }, 2)).toBe(90);
  });

  it('covers the real suite: every file Vitest lists, in seven shards, none estimated past ten minutes', () => {
    const all = listFiles();
    expect(all.length).toBeGreaterThan(800);
    expect(all.some((f) => f.project === 'timing')).toBe(true);
    const t = readTimings();
    const p = plan(all, t, 7);
    expect(p.reduce((n, s) => n + s.files.length, 0)).toBe(all.length);
    for (const s of p) expect(shardTime(s, t.parallelism)).toBeLessThan(600);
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
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
