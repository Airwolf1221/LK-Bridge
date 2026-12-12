/**
 * W1: the budgets' raw numbers, written to WIKI_PERF_OUT (default test-results/wiki-perf.json) and, in CI, to the job
 * summary as a table.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Measurement {
  readonly name: string;
  readonly unit: 'ms' | 'MB';
  readonly n: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  /** The budget before the multiplier, or null for a number only reported. */
  readonly budget: number | null;
  readonly multiplier: number;
  readonly pass: boolean | null;
}

export const MULTIPLIER = Number(process.env.WIKI_PERF_MULTIPLIER ?? '1') || 1;
const OUT = process.env.WIKI_PERF_OUT ?? 'test-results/wiki-perf.json';

/** p50, p95 and max of samples (p95: the smallest value at least 95% of samples do not exceed). */
export function stats(xs: readonly number[]): { n: number; p50: number; p95: number; max: number } {
  const v = [...xs].sort((a, b) => a - b);
  const q = (p: number) => v[Math.max(0, Math.ceil(p * v.length) - 1)]!;
  return { n: v.length, p50: q(0.5), p95: q(0.95), max: v[v.length - 1]! };
}

/** Times `f` `n` times after `warm` unmeasured runs. */
export function sample(n: number, f: (i: number) => void, warm = Math.min(20, Math.ceil(n / 10))): number[] {
  for (let i = 0; i < warm; i++) f(-1 - i);
  const xs: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    f(i);
    xs.push(performance.now() - t);
  }
  return xs;
}

export function record(m: Omit<Measurement, 'multiplier' | 'pass'>): Measurement {
  const full: Measurement = {
    ...m,
    multiplier: MULTIPLIER,
    pass: m.budget === null ? null : m.p95 <= m.budget * MULTIPLIER,
  };
  const all: Measurement[] = existsSync(OUT)
    ? (JSON.parse(readFileSync(OUT, 'utf8')) as { measurements: Measurement[] }).measurements
    : [];
  const next = [...all.filter((x) => x.name !== m.name), full];
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ multiplier: MULTIPLIER, measurements: next }, null, 2));
  return full;
}

/** Appends the table of every measurement to the GitHub job summary, if there is one. */
export function summarise(title: string, extra = ''): void {
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (!target || !existsSync(OUT)) return;
  const { measurements } = JSON.parse(readFileSync(OUT, 'utf8')) as { measurements: Measurement[] };
  const f = (x: number) => (x >= 100 ? x.toFixed(0) : x.toFixed(2));
  const rows = measurements.map(
    (m) =>
      `| ${m.name} | ${m.n} | ${f(m.p50)} ${m.unit} | ${f(m.p95)} ${m.unit} | ${f(m.max)} ${m.unit} | ${
        m.budget === null ? 'reported' : `${m.budget} ${m.unit} × ${m.multiplier}`
      } | ${m.pass === null ? '' : m.pass ? 'pass' : '**FAIL**'} |`,
  );
  appendFileSync(
    target,
    [
      `### ${title}`,
      '',
      extra,
      '',
      '| Measurement | n | p50 | p95 | max | Budget | |',
      '|---|---|---|---|---|---|---|',
      ...rows,
      '',
    ].join('\n'),
  );
}
