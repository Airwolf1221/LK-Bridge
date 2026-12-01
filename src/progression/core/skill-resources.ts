import { z } from 'zod';
import { SCALE, div, mul, roundRatio, smooth, rationalPower } from './fixed.js';
import { flat, max, min, nat, requireRule, statKeys, total, type Stats } from './values.js';
import { type RuleSet, resolveRules } from './skill-rules.js';

export type Pool = 'hp' | 'ap' | 'sta';
export type Resolver = typeof resolveRules;
export type Environment = { factor: bigint; source: string; synthetic: boolean } | null;
export const fixedInput = z
  .string()
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,12})?$/)
  .transform((s) => {
    const [whole, part = ''] = s.replace(/^-/, '').split('.');
    return BigInt(whole + part.padEnd(12, '0')) * (s.startsWith('-') ? -1n : 1n);
  });
const bonusInput = z.strictObject({ percent: z.array(fixedInput), flat: fixedInput });
export const effectsInput = z.strictObject({
  hp: z
    .string()
    .regex(/^-?\d+$/)
    .transform(BigInt),
  ap: z
    .string()
    .regex(/^-?\d+$/)
    .transform(BigInt),
  sta: z
    .string()
    .regex(/^-?\d+$/)
    .transform(BigInt),
  apRate: bonusInput,
  staRate: bonusInput,
});
export interface EffectProvider {
  effects(): z.input<typeof effectsInput>;
}
export const emptyEffects = () => ({
  hp: '0',
  ap: '0',
  sta: '0',
  apRate: { percent: [], flat: '0' },
  staRate: { percent: [], flat: '0' },
});
export type Effects = z.output<typeof effectsInput>;

export function baseline(race: string, allocation: Stats | undefined, r: RuleSet) {
  const known =
    race === 'human' ? flat(r.character.human) : race === 'elven' ? flat(r.character.elven) : undefined;
  const stats = allocation ?? known;
  requireRule(stats && r.character.budgets.includes(total(stats)), 'invalid racial budget');
  requireRule(!known || statKeys.every((k) => known[k] === stats[k]), 'fixed racial baseline');
  return stats;
}

export interface Anchor {
  time: bigint;
  value: bigint;
  remainder: bigint;
  max: bigint;
  ruleVersion: string;
  multiplier: bigint;
  flat: bigint;
  paused: boolean;
  environment: Environment;
  completed: boolean;
}
export function pools(r: RuleSet, time: bigint) {
  const anchor = (): Anchor => ({
    time,
    value: 0n,
    remainder: 0n,
    max: 0n,
    ruleVersion: r.version,
    multiplier: SCALE,
    flat: 0n,
    paused: false,
    environment: null,
    completed: false,
  });
  return { hp: anchor(), ap: anchor(), sta: anchor() };
}
export function maxima(stats: Stats, soul: boolean, fx: Effects, r: RuleSet) {
  const { hp, ap, sta } = r.resources;
  return {
    hp: max(0n, stats.STR * hp.STR + stats.END * hp.END + fx.hp),
    ap: soul ? max(0n, stats.INT * ap.INT + stats.MND * ap.MND + fx.ap) : 0n,
    sta: max(0n, stats.AGI * sta.AGI + stats.STR * sta.STR + fx.sta),
  };
}

export function curveB(p: bigint, r: RuleSet) {
  const [a, b, c, d] = r.recovery.knots as readonly [bigint, bigint, bigint, bigint];
  const [low, peak, tail, end] = r.recovery.rates as readonly [bigint, bigint, bigint, bigint];
  const shape = r.recovery.shape;
  const blend = (t: bigint) => smooth(t, shape.smoothing.coefficients);
  if (p <= a) return low;
  if (p <= b) return low + mul(peak - low, rationalPower(blend(div(p - a, b - a)), shape.rising));
  if (p <= c) return peak - mul(peak - tail, blend(div(p - b, c - b)));
  return tail - mul(tail - end, blend(div(min(p, d) - c, d - c)));
}

// Extend the endpoint derivative across an RK stage, then clamp the accepted step.
export function apStep(value: bigint, maximum: bigint, ms: bigint, rate: (p: bigint) => bigint) {
  const increment = (v: bigint) => roundRatio(ms * rate(roundRatio(v, maximum)), 1000n);
  const k1 = increment(value);
  const k2 = increment(value + roundRatio(k1, 2n));
  const k3 = increment(value + roundRatio(k2, 2n));
  const k4 = increment(value + k3);
  return min(maximum * SCALE, value + roundRatio(k1 + 2n * k2 + 2n * k3 + k4, 6n));
}

export function project(
  pool: Pool,
  a: Anchor,
  time: bigint,
  resolve: Resolver = resolveRules,
  options: { synthetic?: boolean } = {},
) {
  requireRule(time >= a.time, 'time precedes anchor');
  const synthetic = pool === 'ap' && (a.environment?.synthetic ?? options.synthetic === true);
  let value = a.value;
  let remainder = a.remainder;
  if (time > a.time && pool === 'ap' && a.completed) throw new Error('DIVINE_RECOVERY_UNAVAILABLE');
  if (time > a.time && pool !== 'hp' && !a.paused && value < a.max * SCALE) {
    const r = resolve(a.ruleVersion);
    if (pool === 'sta') {
      const rate = max(0n, mul(r.recovery.staRate, a.multiplier) + a.flat);
      // Keep the integer division remainder across rate changes and spends.
      const accrued = (time - a.time) * rate + remainder;
      value = min(a.max * SCALE, value + accrued / 1000n);
      remainder = value === a.max * SCALE ? 0n : accrued % 1000n;
    } else {
      const factor = a.environment?.factor ?? (synthetic ? SCALE : undefined);
      requireRule(factor !== undefined, 'UNKNOWN_ENVIRONMENT');
      const rate = (p: bigint) => max(0n, mul(mul(factor, curveB(p, r)), a.multiplier) + a.flat);
      let t = a.time;
      while (t < time && value < a.max * SCALE) {
        const ms = min(time - t, r.recovery.gridMs - (t % r.recovery.gridMs));
        const next = apStep(value, a.max, ms, rate);
        if (next === value && ms === r.recovery.gridMs) break;
        value = next;
        t += ms;
      }
    }
  }
  return { value, remainder, max: a.max, synthetic };
}

type Inputs = Omit<Anchor, 'time' | 'value' | 'remainder'>;
export function reconcilePool(pool: Pool, a: Anchor, next: Inputs, time: bigint, resolve: Resolver) {
  const priorRule = resolve(a.ruleVersion).recovery,
    nextRule = resolve(next.ruleVersion).recovery;
  const sameCurve =
    pool === 'hp' ||
    (pool === 'sta'
      ? priorRule.staRate === nextRule.staRate
      : priorRule.gridMs === nextRule.gridMs &&
        priorRule.shape.rising.power === nextRule.shape.rising.power &&
        priorRule.shape.rising.root === nextRule.shape.rising.root &&
        priorRule.shape.smoothing.coefficients.every(
          (v, i) => v === nextRule.shape.smoothing.coefficients[i],
        ) &&
        priorRule.knots.every((x, i) => x === nextRule.knots[i]) &&
        priorRule.rates.every((x, i) => x === nextRule.rates[i]));
  // A new evidence identifier alone cannot change the integrated trajectory.
  if (
    a.max === next.max &&
    a.multiplier === next.multiplier &&
    a.flat === next.flat &&
    a.paused === next.paused &&
    a.environment?.factor === next.environment?.factor &&
    a.environment?.synthetic === next.environment?.synthetic &&
    a.completed === next.completed &&
    sameCurve
  )
    return;
  const { value, remainder } = project(pool, a, time, resolve);
  const resized = value + (next.max - a.max) * SCALE;
  Object.assign(a, next, {
    time,
    value: max(0n, min(next.max * SCALE, resized)),
    remainder: resized < 0n || resized >= next.max * SCALE ? 0n : remainder,
  });
}
export function pay(pool: Pool, a: Anchor, amount: bigint, time: bigint, resolve: Resolver) {
  requireRule(amount >= 0n, 'negative cost');
  if (amount === 0n) return true;
  const { value, remainder } = project(pool, a, time, resolve);
  if (value < amount) return false;
  a.value = value - amount;
  a.remainder = remainder;
  a.time = time;
  return true;
}
export const milliseconds = nat;
