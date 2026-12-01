import { expect, it } from 'vitest';
import { root, SCALE } from '../../../src/progression/core/fixed.js';
import { project, type Anchor } from '../../../src/progression/core/skill-resources.js';
import { skillsV1 } from '../../../src/progression/core/skill-rules.js';

// Independent 1 ms RK4 reference in absolute AP at 21 decimal places.
const Q = 10n ** 21n;
function slope(value: bigint, cap: bigint) {
  const p = value / cap,
    percent = Q / 100n;
  const smooth = (t: bigint) => (t * t * (3n * Q - 2n * t)) / (Q * Q);
  if (p <= 5n * percent) return Q / 10n;
  if (p <= 25n * percent) {
    const x = smooth((p - 5n * percent) * 5n);
    return Q / 10n + (49n * root(x ** 3n * Q ** 2n, 5n)) / 10n;
  }
  if (p <= 90n * percent) return 5n * Q - (45n * smooth(((p - 25n * percent) * 100n) / 65n)) / 10n;
  if (p >= Q) return Q / 5n;
  return Q / 2n - (3n * smooth((p - 90n * percent) * 10n)) / 10n;
}
function reference(value: bigint, cap: bigint) {
  if (value === cap * Q) return value;
  const a = slope(value, cap);
  const b = slope(value + a / 2000n, cap);
  const c = slope(value + b / 2000n, cap);
  const d = slope(value + c / 1000n, cap);
  const next = value + (a + 2n * b + 2n * c + d) / 6000n;
  return next > cap * Q ? cap * Q : next;
}
it.each([180n, 1000n])(
  'A4 full refill at %s AP stays within 0.001 AP at every millisecond',
  (cap) => {
    const a: Anchor = {
      time: 0n,
      value: 0n,
      remainder: 0n,
      max: cap,
      ruleVersion: skillsV1.version,
      multiplier: SCALE,
      flat: 0n,
      paused: false,
      environment: { factor: SCALE, source: 'fixture', synthetic: true },
      completed: false,
    };
    let fine = 0n,
      peak = 0n;
    while (a.value < cap * SCALE || fine < cap * Q) {
      const time = a.time + 100n;
      for (let ms = 1n; ms <= 100n; ms++) {
        fine = reference(fine, cap);
        const coarse = project('ap', a, a.time + ms).value;
        const difference = coarse * (Q / SCALE) - fine;
        const absolute = difference < 0n ? -difference : difference;
        if (absolute > peak) peak = absolute;
        if (ms === 100n) a.value = coarse;
      }
      a.time = time;
      if (time > cap * 10000n) throw new Error('refill did not finish');
    }
    expect(peak).toBeLessThanOrEqual(Q / 1000n);
    console.info(`AP max ${cap}, peak absolute error ${peak}/${Q} AP, final shared sample ${a.time} ms`);
  },
  120000,
);
