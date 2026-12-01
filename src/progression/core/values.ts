import { createHash } from 'node:crypto';
import { z } from 'zod';

export const SCALE = 10n ** 12n;

export function requireRule(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}
export const nat = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .transform(BigInt);
export const name = z.string().trim().min(1);
export const statKeys = ['STR', 'AGI', 'END', 'INT', 'MND'] as const;
export type Stats = Record<(typeof statKeys)[number], bigint>;
export const statInput = z.strictObject({ STR: nat, AGI: nat, END: nat, INT: nat, MND: nat });
export const flat = (n: bigint): Stats => ({ STR: n, AGI: n, END: n, INT: n, MND: n });
export const total = (s: Stats) => Object.values(s).reduce((a, b) => a + b, 0n);
export const min = (a: bigint, b: bigint) => (a < b ? a : b);
export const max = (a: bigint, b: bigint) => (a > b ? a : b);
export const decimal = z
  .string()
  .regex(/^(0|[1-9]\d*)(\.\d+)?$/)
  .transform((s) => {
    const [whole, fraction = ''] = s.split('.');
    return { n: BigInt(whole + fraction), d: 10n ** BigInt(fraction.length) };
  });
export const awardInput = z.strictObject({ B: nat, C: decimal, S: decimal, P: decimal });
export function award({ B, C, S, P }: z.output<typeof awardInput>) {
  requireRule(C.n * 10n >= C.d && C.n <= 3n * C.d, 'challenge outside range');
  requireRule(S.n * 2n >= S.d && S.n <= 5n * S.d, 'significance outside range');
  requireRule(P.n <= P.d, 'contribution outside range');
  return (B * C.n * S.n * P.n) / (C.d * S.d * P.d);
}
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v === 'bigint') return v.toString();
    if (v && typeof v === 'object' && !Array.isArray(v))
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return v;
  });
}

export function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
