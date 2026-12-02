import { decimal, requireRule } from './values.js';
import { floorRatio, fraction, roundCalculated, type Fraction } from './fixed.js';
import type { RuleSet } from './skill-rules.js';

export type Currency = 'ordinary' | 'racial' | 'ascendant' | 'divine';
interface Entry {
  eventId: string;
  level: bigint;
  kind: 'earned' | 'spent' | 'refunded';
  amount: bigint;
}
function account() {
  return { earned: 0n, spent: 0n, refunded: 0n, unspent: 0n, history: [] as Entry[] };
}
export function progression() {
  return {
    xp: { level: 1n, regime: 'mortal' as 'mortal' | 'divine', p: fraction(0n, 1n) },
    soul: false,
    completed: false,
    treeChoices: 0n,
    currencies: { ordinary: account(), racial: account(), ascendant: account(), divine: account() },
    awards: [] as { eventId: string; amount: bigint; discarded: Fraction }[],
  };
}
export type Progression = ReturnType<typeof progression>;
function post(s: Progression, c: Currency, kind: Entry['kind'], amount: bigint, eventId: string) {
  requireRule(amount > 0n, 'positive amount required');
  const a = s.currencies[c];
  if (kind === 'spent') requireRule(amount <= a.unspent, 'insufficient points');
  if (kind === 'refunded') requireRule(amount <= a.spent - a.refunded, 'excess refund');
  a[kind] += amount;
  a.unspent += kind === 'spent' ? -amount : amount;
  a.history.push({ eventId, level: s.xp.level, kind, amount });
}
export function spend(s: Progression, c: Currency, amount: bigint, id: string) {
  post(s, c, 'spent', amount, id);
}
export function refund(s: Progression, c: Currency, amount: bigint, id: string) {
  requireRule(c !== 'divine', 'UNSUPPORTED');
  post(s, c, 'refunded', amount, id);
}

export function grantLevel(s: Progression, r: RuleSet, id: string) {
  const l = s.xp.level,
    p = r.points;
  post(
    s,
    'ordinary',
    'earned',
    (l === 1n ? p.initialOrdinary : p.perLevel) + (l % p.ordinaryPeriod === 0n ? p.ordinaryBonus : 0n),
    id,
  );
  if (l === 1n || l % p.racialPeriod === 0n)
    post(s, 'racial', 'earned', l === 1n ? p.initialRacial : p.racialBonus, id);
  for (const m of p.ascendant)
    if (l === m.level) {
      post(s, 'ascendant', 'earned', m.points, id);
      if (m.choice) s.treeChoices++;
    }
  for (const m of p.divine) if (s.completed && m.level === l) post(s, 'divine', 'earned', m.points, id);
}
export function complete(s: Progression, r: RuleSet, id: string) {
  requireRule(s.xp.regime === 'divine', 'ascension has not begun');
  requireRule(!s.completed, 'ascension already complete');
  s.completed = true;
  post(s, 'divine', 'earned', r.points.divineCompletion, id);
  for (const m of r.points.divine) if (m.level <= s.xp.level) post(s, 'divine', 'earned', m.points, id);
}

export function interval(level: bigint, regime: Progression['xp']['regime'], r: RuleSet) {
  requireRule(level >= 1n && level <= r.xp.caps.divine, 'invalid level');
  const x = r.xp;
  return regime === 'mortal'
    ? (level + x.mortalOffset) ** 2n
    : roundCalculated(
        x.divineBase * x.numerator ** level,
        x.denominator ** level,
        r.rounding?.divineInterval,
      );
}
export function awardAmount(B: string, C: string, N: string, r?: RuleSet) {
  const b = decimal.parse(B),
    c = decimal.parse(C),
    n = decimal.parse(N);
  return roundCalculated(b.n * c.n * (n.d + n.n), b.d * c.d * n.d, r?.rounding?.xpAward);
}

export function beginAscension(s: Progression, r: RuleSet) {
  const x = s.xp;
  requireRule(x.regime === 'mortal', 'ascension already begun');
  x.regime = 'divine';
  if (r.rounding?.ascensionCarry === 'floor-once') {
    const cost = interval(x.level, x.regime, r);
    x.p = fraction(floorRatio(x.p.n * cost, x.p.d), cost);
  }
}

export function awardXp(s: Progression, r: RuleSet, id: string, amount: bigint) {
  requireRule(amount >= 0n, 'negative award');
  const x = s.xp;
  const cap = x.regime === 'divine' ? r.xp.caps.divine : s.soul ? r.xp.caps.soul : r.xp.caps.mortal;
  // Keep one common denominator until the award runs out or reaches the cap.
  const denominator = x.p.d;
  let remaining = amount * denominator;
  if (x.level < cap) remaining += x.p.n * interval(x.level, x.regime, r);
  while (x.level < cap) {
    const cost = interval(x.level, x.regime, r) * denominator;
    if (remaining < cost) {
      x.p = fraction(remaining, cost);
      remaining = 0n;
      break;
    }
    remaining -= cost;
    x.level++;
    grantLevel(s, r, id);
  }
  if (x.level === cap) x.p = fraction(0n, 1n);
  s.awards.push({ eventId: id, amount, discarded: fraction(remaining, denominator) });
}
