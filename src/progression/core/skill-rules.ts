import { SCALE, digest, requireRule, total, type Stats } from './values.js';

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
export type CalculatedRounding = 'half-up-once' | 'floor-once';
type RacialBaseline = { budget: bigint; array: Stats };
export type RulePolicy = Omit<typeof policy, 'attributes' | 'character'> & {
  attributes: { percentRounding: CalculatedRounding };
  character: Omit<typeof policy.character, 'human' | 'elven'> &
    (
      | { human: bigint; elven: bigint; racialArrays?: never; variantRaces?: never }
      | { racialArrays: Record<string, RacialBaseline>; variantRaces: string[] }
    );
  rounding?: {
    divineInterval: 'floor-once';
    xpAward: 'floor-once';
    ascensionCarry: 'floor-once';
    poolMaximum: 'floor-once';
    currentPool: 'floor-once';
  };
};
export function defineRules(version: string, data: Frozen<RulePolicy>) {
  const { xp, points, character, attributes, resources, recovery, actions, rounding } = data;
  requireRule(
    attributes.percentRounding === 'half-up-once' || attributes.percentRounding === 'floor-once',
    'unsupported attribute rounding',
  );
  for (const { budget, array } of Object.values(character.racialArrays ?? {}))
    requireRule(character.budgets.includes(budget) && total(array) === budget, 'invalid racial budget');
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
    ...(rounding ? { rounding } : {}),
  });
  return freeze({ ...content, digest: digest(content) });
}
export const skillsV1 = defineRules('skills-v1', policy);
export type RuleSet = typeof skillsV1;

// Stat baselines and adulthood, ordered STR / AGI / END / INT / MND.
const row = (budget: bigint, STR: bigint, AGI: bigint, END: bigint, INT: bigint, MND: bigint) => ({
  budget,
  array: { STR, AGI, END, INT, MND },
});
const human = row(125n, 25n, 25n, 25n, 25n, 25n);
const qishen = row(150n, 35n, 30n, 30n, 25n, 30n);
const even150 = row(150n, 30n, 30n, 30n, 30n, 30n);
const racialArrays = {
  human,
  'high-human': human,
  foxian: row(125n, 20n, 30n, 20n, 25n, 30n),
  jaiiri: row(150n, 25n, 30n, 35n, 30n, 30n),
  karu: row(125n, 15n, 35n, 25n, 25n, 25n),
  qishen,
  'velaran-qishen': qishen,
  saru: row(125n, 25n, 25n, 25n, 25n, 25n),
  seyaru: row(150n, 35n, 30n, 25n, 30n, 30n),
  dwarf: row(150n, 30n, 25n, 35n, 30n, 30n),
  orc: row(150n, 35n, 30n, 35n, 25n, 25n),
  goblin: row(125n, 15n, 30n, 20n, 35n, 25n),
  vitra: row(150n, 20n, 30n, 30n, 35n, 35n),
  'sun-elf': row(150n, 35n, 30n, 35n, 25n, 25n),
  'moon-elf': row(150n, 25n, 30n, 25n, 35n, 35n),
  'high-elf': even150,
  'dark-elf': even150,
  'sea-elf': even150,
  'wood-elf': row(125n, 20n, 35n, 20n, 25n, 25n),
  'sky-elf': row(125n, 20n, 35n, 15n, 30n, 25n),
  'true-dragon': even150,
  dragonkin: even150,
  therian: row(150n, 25n, 30n, 25n, 35n, 35n),
  daemon: even150,
  genie: even150,
  faerie: row(125n, 20n, 30n, 20n, 25n, 30n),
  'sarkaz-male': row(150n, 35n, 25n, 30n, 30n, 30n),
  'sarkaz-female': row(150n, 25n, 35n, 30n, 30n, 30n),
};

export const variantRaceIds = ['nephilim', 'devil'] as const;
export const skillsV2 = defineRules('skills-v2', {
  ...policy,
  character: {
    budgets: policy.character.budgets,
    adultTotal: policy.character.adultTotal,
    adultMax: policy.character.adultMax,
    racialArrays,
    variantRaces: [...variantRaceIds],
  },
  attributes: { percentRounding: 'floor-once' },
  rounding: {
    divineInterval: 'floor-once',
    xpAward: 'floor-once',
    ascensionCarry: 'floor-once',
    poolMaximum: 'floor-once',
    currentPool: 'floor-once',
  },
});

export function ruleRegistry(...rules: RuleSet[]) {
  const versions = new Map(rules.map((r) => [r.version, r]));
  requireRule(versions.size === rules.length, 'duplicate rule version');
  return (version: string) => {
    const r = versions.get(version);
    requireRule(r, 'unknown rule version');
    return r;
  };
}
export const resolveRules = ruleRegistry(skillsV1, skillsV2);
