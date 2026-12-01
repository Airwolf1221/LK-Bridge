import { SCALE, digest, requireRule } from './values.js';

const policy = {
  xp: {
    mortalOffset: 10n,
    divineBase: 3000n,
    numerator: 41n,
    denominator: 40n,
    caps: { mortal: 100n, soul: 250n, divine: 500n },
  },
  points: {
    initialOrdinary: 3n,
    perLevel: 1n,
    ordinaryPeriod: 25n,
    ordinaryBonus: 5n,
    initialRacial: 1n,
    racialPeriod: 10n,
    racialBonus: 1n,
    ascendant: [
      { level: 50n, points: 4n, choice: true },
      { level: 100n, points: 4n, choice: false },
      { level: 200n, points: 8n, choice: true },
      { level: 250n, points: 8n, choice: false },
    ],
    divineCompletion: 50n,
    divine: [
      { level: 400n, points: 50n },
      { level: 500n, points: 50n },
    ],
  },
  character: { human: 25n, elven: 30n, budgets: [125n, 150n], adultTotal: 20n, adultMax: 10n },
  attributes: { percentRounding: 'half-up-once' as const },
  resources: { hp: { END: 25n, STR: 5n }, ap: { INT: 4n, MND: 2n }, sta: { AGI: 9n, STR: 3n } },
  recovery: {
    gridMs: 100n,
    staRate: 5n * SCALE,
    stacking: 'additive' as const,
    shape: {
      smoothing: { kind: 'smoothstep' as const, coefficients: [3n, -2n] as [bigint, bigint] },
      rising: { power: 3n, root: 5n },
    },
    knots: [5n, 25n, 90n, 100n].map((x) => (x * SCALE) / 100n),
    rates: [1n, 50n, 5n, 2n].map((x) => (x * SCALE) / 10n),
  },
  actions: {
    pay: 'initiation' as const,
    cooldownTrigger: 'completion' as const,
    interruptRefund: false,
    unpaidUpkeep: 'terminate' as const,
  },
};
type Frozen<T> = { readonly [K in keyof T]: Frozen<T[K]> };
function freeze<T>(x: T): Frozen<T> {
  if (x && typeof x === 'object') {
    for (const v of Object.values(x)) freeze(v);
    Object.freeze(x);
  }
  return x;
}
export type RulePolicy = typeof policy;
export function defineRules(version: string, data: Frozen<RulePolicy>) {
  const { xp, points, character, attributes, resources, recovery, actions } = data;
  requireRule(attributes.percentRounding === 'half-up-once', 'unsupported attribute rounding');
  const { coefficients } = recovery.shape.smoothing;
  const { power, root } = recovery.shape.rising;
  requireRule(power > 0n && root > 0n, 'invalid recovery exponent');
  requireRule(coefficients[0] + coefficients[1] === 1n, 'invalid smoothing endpoint');
  const content = structuredClone({
    version,
    xp,
    points,
    character,
    attributes,
    resources,
    recovery,
    actions,
  });
  return freeze({ ...content, digest: digest(content) });
}
export const skillsV1 = defineRules('skills-v1', policy);
export type RuleSet = typeof skillsV1;

export function ruleRegistry(...rules: RuleSet[]) {
  const versions = new Map(rules.map((r) => [r.version, r]));
  requireRule(versions.size === rules.length, 'duplicate rule version');
  return (version: string) => {
    const r = versions.get(version);
    requireRule(r, 'unknown rule version');
    return r;
  };
}
export const resolveRules = ruleRegistry(skillsV1);
