/**
 * CI1 (ADR 0118): `npm run check:quick` chooses its tests from the change and the recorded timings, and says what it left
 * to CI. The choosing is pure; these tests give it fixture files and timings (nothing runs).
 */
import { describe, expect, it } from 'vitest';
import {
  RELATED_LIMIT_SECONDS,
  classify,
  leftToCi,
  planTests,
  recordedSeconds,
} from '../../scripts/check-quick.js';

const timings = {
  files: {
    'test/a/one.test.ts': 10,
    'test/a/two.test.ts': 20,
    'test/b/slow.test.ts': 400,
    'test/b/mid.test.ts': 30,
  },
};

describe('classify', () => {
  it('separates the suite’s test files, everything else and what eslint reads', () => {
    const suite = new Set(['test/a/one.test.ts', 'test/a/two.test.ts']);
    const c = classify(
      ['src/x.ts', 'docs/a.md', 'test/a/two.test.ts', 'package.json', 'ui/y.tsx', 'test/a/one.test.ts'],
      suite,
    );
    expect(c.tests).toEqual(['test/a/one.test.ts', 'test/a/two.test.ts']);
    expect(c.others).toEqual(['docs/a.md', 'package.json', 'src/x.ts', 'ui/y.tsx']);
    expect(c.lint).toEqual(['src/x.ts', 'test/a/one.test.ts', 'test/a/two.test.ts', 'ui/y.tsx']);
  });
});

describe('recordedSeconds', () => {
  it('sums the recorded times, a file not recorded yet counting as the median', () => {
    expect(recordedSeconds(['test/a/one.test.ts', 'test/a/two.test.ts'], timings)).toBe(30);
    // Median of 10, 20, 30, 400 is the third value, 30.
    expect(recordedSeconds(['test/a/one.test.ts', 'test/new.test.ts'], timings)).toBe(40);
  });
});

describe('planTests', () => {
  it('runs the related set (with the changed tests) when it is within the limit', () => {
    const p = planTests(['test/a/one.test.ts'], ['test/a/two.test.ts', 'test/b/mid.test.ts'], timings);
    expect(p.mode).toBe('related');
    expect(p.run).toEqual(['test/a/one.test.ts', 'test/a/two.test.ts', 'test/b/mid.test.ts']);
    expect(p.seconds).toBe(60);
  });

  it('runs only the changed test files when the related set is over 5 minutes, and says why', () => {
    expect(RELATED_LIMIT_SECONDS).toBe(300);
    const p = planTests(['test/a/one.test.ts'], ['test/a/two.test.ts', 'test/b/slow.test.ts'], timings);
    expect(p.mode).toBe('changed');
    expect(p.run).toEqual(['test/a/one.test.ts']);
    expect(p.reason).toMatch(/over|limit/);
    expect(p.reason).toMatch(/only the changed test files/);
  });

  it('runs nothing when the related set is over the limit and no test file changed', () => {
    const p = planTests([], ['test/b/slow.test.ts'], timings);
    expect(p.mode).toBe('none');
    expect(p.run).toEqual([]);
  });

  it('falls back to the changed test files when the related set could not be worked out', () => {
    const p = planTests(['test/a/two.test.ts'], null, timings);
    expect(p.mode).toBe('changed');
    expect(p.run).toEqual(['test/a/two.test.ts']);
    expect(p.reason).toMatch(/could not be worked out/);
  });

  it('runs nothing when nothing depends on the change', () => {
    expect(planTests([], [], timings).mode).toBe('none');
  });

  it('is within the limit at exactly 5 minutes', () => {
    const p = planTests([], ['a'], { files: { a: 300 } });
    expect(p.mode).toBe('related');
  });
});

describe('leftToCi', () => {
  it('counts every suite file not run here, with its recorded time', () => {
    const suite = Object.keys(timings.files);
    const left = leftToCi(suite, ['test/a/one.test.ts', 'test/b/slow.test.ts'], timings);
    expect(left).toEqual({ files: 2, total: 4, seconds: 50 });
  });
});
