import type { RuleSet } from '../core/skill-rules.js';
import { fraction } from '../core/fixed.js';
import { interval } from '../core/skill-xp.js';
import { requireRule, SCALE, statKeys } from '../core/values.js';
import type { Graph } from '../skills/definitions.js';
import type { SkillProjection } from '../skills/views.js';

// Logical keys are independent of the labels on a particular Working fixture.
export const statistics = [
  'STR',
  'AGI',
  'END',
  'INT',
  'MND',
  'Level',
  'Progress',
  'Cap',
  'Ordinary',
  'Racial',
  'Ascendant',
  'Divine',
] as const;
export const pools = ['HP', 'AP', 'STA'] as const;
export const linkKinds = ['ability', 'improvement', 'signature', 'system'] as const;
export type Value = string | null | string[] | { current: number; max: number };
export type Fields = Record<string, Value>;
export const marker = 'Projection';

const xpNumber = new Intl.NumberFormat('en-GB');

function progressText(xp: NonNullable<SkillProjection>['xp'], cap: bigint, rules: RuleSet): string {
  if (xp.level === cap) return 'At cap';
  const cost = interval(xp.level, xp.regime, rules);
  const scaled = xp.p.n * cost;
  const remainder = scaled % xp.p.d;
  if (rules.rounding?.ascensionCarry === 'floor-once')
    return `${xpNumber.format(scaled / xp.p.d)} / ${xpNumber.format(cost)} XP`;
  // V1 preserves the exact fractional XP carried through ascension.
  requireRule(remainder === 0n || xp.regime === 'divine', 'NON_INTEGRAL_MORTAL_XP_PROGRESS');
  const whole = xpNumber.format((scaled - remainder) / xp.p.d);
  const part = remainder ? fraction(remainder, xp.p.d) : null;
  const into = part ? `${whole} ${xpNumber.format(part.n)}⁄${xpNumber.format(part.d)}` : whole;
  return `${into} / ${xpNumber.format(cost)} XP`;
}

export function nativeFields(view: SkillProjection, graphs: readonly Graph[], rules: RuleSet): Fields {
  if (!view) return {};
  const { xp, soul, balances } = view;
  const caps = rules.xp.caps;
  const cap = xp.regime === 'divine' ? caps.divine : soul ? caps.soul : caps.mortal;
  const values: Fields = {
    Level: String(xp.level),
    Progress: progressText(xp, cap, rules),
    Cap: String(cap),
  };
  for (const stat of statKeys) values[stat] = String(view.stats[stat] + view.attributeBonuses[stat]);
  for (const [currency, account] of Object.entries(balances))
    values[currency[0]!.toUpperCase() + currency.slice(1)] =
      account.earned +
      ' earned / ' +
      account.spent +
      ' spent / ' +
      account.refunded +
      ' refunded / ' +
      account.unspent +
      ' unspent';
  for (const pool of pools) {
    const { value, max, unresolved } = view.resources[pool.toLowerCase() as keyof typeof view.resources];
    requireRule(value !== null, unresolved ?? 'UNRESOLVED_RESOURCE');
    if (pool === 'AP' && !soul) {
      values.AP = null;
      continue;
    }
    // The meter is a numeric display. Replay retains exact fixed-point trillionths.
    requireRule(max > 0n && max <= BigInt(Number.MAX_SAFE_INTEGER), 'METER_RANGE');
    values[pool] = {
      current: Number(value / SCALE) + Number(value % SCALE) / Number(SCALE),
      max: Number(max),
    };
  }
  for (const category of linkKinds) {
    const ids = new Set<string>();
    for (const p of view.purchases) {
      const n = graphs.find((g) => g.graphId === p.graphId && g.digest === p.digest)!.node(p.nodeId);
      if (n.category === category && n.lkRef) ids.add(n.lkRef);
    }
    values[category] = [...ids].sort();
  }
  for (const key of infoboxRows) {
    const v = key === 'Regime' ? xp.regime : values[key];
    values['box/' + key] = typeof v === 'string' ? v : v && 'current' in v ? v.current + '/' + v.max : '0/0';
  }
  return values;
}

// The Working proposal leaves the native layout open. These are the v1 fixture labels.
export const infoboxRows = ['Level', 'Progress', 'Regime', 'Cap', 'HP', 'AP', 'STA'] as const;
export const statGroup = 'System Statistics';
export const meterGroup = 'System Pools';
export const boxGroup = 'Skills';
export const collectionNames = {
  ability: 'Abilities',
  improvement: 'Improvements',
  signature: 'Signatures',
  system: 'System Nodes',
};
