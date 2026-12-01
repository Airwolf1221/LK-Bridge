import { requireRule } from './values.js';

export const SCALE = 10n ** 12n;

export function roundRatio(n: bigint, d: bigint): bigint {
  requireRule(d > 0n, 'positive denominator required');
  if (n < 0n) return -roundRatio(-n, d);
  return (2n * n + d) / (2n * d);
}

export function root(n: bigint, degree: bigint): bigint {
  requireRule(n >= 0n && degree > 0n, 'invalid root');
  if (n < 2n || degree === 1n) return n;
  const bits = BigInt(n.toString(2).length);
  let x = 1n << ((bits + degree - 1n) / degree);
  for (;;) {
    const next = ((degree - 1n) * x + n / x ** (degree - 1n)) / degree;
    if (next >= x) return x;
    x = next;
  }
}

export const mul = (a: bigint, b: bigint) => roundRatio(a * b, SCALE);
export const div = (a: bigint, b: bigint) => roundRatio(a * SCALE * (b < 0n ? -1n : 1n), b < 0n ? -b : b);
export const smooth = (t: bigint) => mul(mul(t, t), 3n * SCALE - 2n * t);
export const threeFifths = (x: bigint) => root(x ** 3n * SCALE ** 2n, 5n);

export interface Fraction {
  n: bigint;
  d: bigint;
}
export function fraction(n: bigint, d: bigint): Fraction {
  requireRule(d > 0n, 'positive denominator required');
  let a = n < 0n ? -n : n;
  let b = d;
  while (b) [a, b] = [b, a % b];
  return { n: n / a, d: d / a };
}
