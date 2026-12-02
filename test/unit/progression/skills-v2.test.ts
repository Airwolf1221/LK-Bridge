import { expect, it } from 'vitest';
import { skillsV1, skillsV2 } from '../../../src/progression/core/skill-rules.js';
import { appendSkill, emptyLedger, replaySkills } from '../../../src/progression/core/skill-ledger.js';
import { MemoryRacialVariantRegistry } from '../../../src/progression/core/racial-variants.js';
import { interval } from '../../../src/progression/core/skill-xp.js';
import { SCALE } from '../../../src/progression/core/fixed.js';
import { emptyEffects, project } from '../../../src/progression/core/skill-resources.js';
import { statKeys } from '../../../src/progression/core/values.js';
import { loadGraph } from '../../../src/progression/skills/definitions.js';
import { MemorySkillStore } from '../../../src/progression/skills/store.js';
import { definition, fx, node } from './skills-graph/fixture.js';
import { k5 } from './k5-fixture.js';

it('defaults new streams to v2, inherits a v1 pin and never changes the v1 bytes or digest', () => {
  expect(skillsV1.digest).toBe('16e6cf2de295c21b076e9abb31587fd4ecda8d24b6fd031e23ca64233477e999');
  expect(skillsV2.digest).not.toBe(skillsV1.digest);
  const command = {
    eventId: 'create',
    source: 'synthetic-owner',
    at: '0',
    body: { type: 'character.create', race: 'human', soul: true },
  } as const;
  const old = appendSkill(emptyLedger(), { ...command, ruleVersion: skillsV1.version });
  const next = appendSkill(old, { ...command, eventId: 'time', body: { type: 'time.elapse' } });
  expect(next.events.map(({ ruleVersion }) => ruleVersion)).toEqual(['skills-v1', 'skills-v1']);
  expect(replaySkills(next.events)).toEqual(next);

  const store = new MemorySkillStore([]).character('new');
  expect(store.read().rule).toMatchObject({ version: 'skills-v2' });
  const plan = store.validate(command);
  expect(plan.ok).toBe(true);
  expect(plan.diff.appended[0]).toMatchObject({ ruleVersion: 'skills-v2', ruleDigest: skillsV2.digest });
  store.commit(plan.event, null);
  expect(store.commit(plan.event, null).appended).toBe(false);
  expect(store.readback().matches).toBe(true);
});

it('floors calculated XP once and carries only whole XP into divine ascension', () => {
  expect([1n, 120n, 499n, 250n, 400n].map((level) => interval(level, 'divine', skillsV2))).toEqual([
    3075n,
    58074n,
    673488346n,
    1439088n,
    58434241n,
  ]);
  expect([250n, 400n].map((level) => interval(level, 'divine', skillsV1))).toEqual([1439089n, 58434242n]);
  for (const rules of [skillsV1, skillsV2]) {
    const reward = k5({ rules });
    reward.send({ type: 'xp.award', B: '25', C: '0.75', N: '0.1' });
    expect(reward.state.awards[0]?.amount).toBe(rules === skillsV1 ? 21n : 20n);
    const carry = k5({ rules });
    carry.level(120n);
    carry.xp(10140n);
    expect(carry.state.xp.p).toEqual({ n: 3n, d: 5n });
    carry.send({ type: 'ascension.begin' });
    const progress = rules === skillsV1 ? '34,844 2⁄5 / 58,074 XP' : '34,844 / 58,074 XP';
    expect(carry.native()).toMatchObject({ Progress: progress, 'box/Progress': progress });
    expect(carry.state.xp.p.n * 58074n).toBe(rules === skillsV1 ? 174222n : 34844n * carry.state.xp.p.d);
    carry.xp(1n);
    if (rules === skillsV2) expect(carry.native().Progress).toBe('34,845 / 58,074 XP');
    expect(carry.replay()).toEqual(carry.snap);
  }
});

const pct = (target: Parameters<typeof fx>[0], value: string, extra: Parameters<typeof fx>[2] = {}) =>
  fx(target, value, { kind: 'percent', ...extra });

it.each([skillsV1, skillsV2])('applies D63 once, then flats, under $version', (rules) => {
  const tree = loadGraph(
    definition({
      nodes: [
        node('anchor', { effects: [] }),
        node('skill', { effects: [pct('STR', '0.1')] }),
        node('flat', {
          category: 'system',
          transit: false,
          effects: [fx('STR', '5', { stackGroup: 'system' })],
        }),
        node('mastery', {
          category: 'mastery',
          transit: false,
          mastery: {
            qualifiers: ['anchor'],
            options: [{ id: 'chosen', effect: pct('STR', '0.1', { stackGroup: 'mastery' }) }],
          },
        }),
      ],
      edges: [
        ['entry', 'anchor'],
        ['entry', 'skill'],
      ],
    }),
    rules,
  );
  const run = (flatFirst: boolean, slices: boolean) => {
    const f = k5({ rules, graphs: [tree] });
    f.buy(tree, 'anchor');
    const grant = () =>
      f.send({
        type: 'system.grant',
        graph: { graphId: tree.graphId, version: tree.version, digest: tree.digest },
        nodeId: 'flat',
        basis: 'independent',
      });
    const skill = () => f.buy(tree, 'skill');
    const mastery = () => f.buy(tree, 'mastery', 'chosen');
    if (flatFirst) grant();
    (flatFirst ? mastery : skill)();
    const tie = rules === skillsV1 ? 28 : 27;
    expect(f.native().STR).toBe(String(tie + (flatFirst ? 5 : 0)));
    if (slices) for (const t of [37n, 100n, 237n]) f.send({ type: 'time.elapse' }, t);
    (flatFirst ? skill : mastery)();
    expect(f.native().STR).toBe(flatFirst ? '35' : '30');
    if (!flatFirst) grant();
    expect(f.state.stats.STR).toBe(25n);
    expect(f.native().STR).toBe('35');
    expect(f.replay()).toEqual(f.snap);
    return f.native();
  };
  expect(run(false, false)).toEqual(run(true, true));
});

it('only accepts percentages of pool maxima in v2, floors before flats and preserves deficits', () => {
  const input = definition({
    nodes: [
      node('a', {
        effects: [
          pct('SKL_HP', '0.014'),
          pct('SKL_AP', '0.014'),
          pct('SKL_STA', '0.014'),
          fx('SKL_HP', '100'),
          fx('SKL_AP', '100'),
          fx('SKL_STA', '60'),
        ],
      }),
    ],
  });
  expect(() => loadGraph(input, skillsV1)).toThrow('no approved rounding rule');
  const graph = loadGraph(input, skillsV2);
  expect(() => k5({ rules: skillsV1, graphs: [graph] }).buy(graph, 'a')).toThrow('no approved rounding rule');
  const fxSet = {
    type: 'effects.set' as const,
    effects: {
      ...emptyEffects(),
      poolPercent: { hp: ['0.005'], ap: ['0.005'], sta: ['0.005'] },
    },
  };
  expect(() => k5({ rules: skillsV1 }).send(fxSet)).toThrow('no approved rounding rule');
  const f = k5({ graphs: [graph] });
  for (const pool of ['hp', 'ap', 'sta'] as const) f.send({ type: 'resource.spend', pool, amount: '10' });
  f.send(fxSet);
  f.buy(graph, 'a');
  expect(f.native()).toMatchObject({
    HP: { current: 854, max: 864 },
    AP: { current: 242, max: 252 },
    STA: { current: 355, max: 365 },
  });
  const soulless = k5({ soul: false, graphs: [graph] });
  soulless.buy(graph, 'a');
  expect(soulless.native()).toMatchObject({ AP: null, 'box/AP': '0/0' });
  soulless.send({ type: 'soul.manifest' });
  expect(soulless.native().AP).toEqual({ current: 252, max: 252 });
  expect(f.replay()).toEqual(f.snap);
});

it('retains the same fixed-point AP recovery but displays and pays only against whole points in v2', () => {
  const runs = [skillsV1, skillsV2].map((rules) => {
    const f = k5({ rules });
    f.send({ type: 'environment.set', environment: { synthetic: true } });
    f.send({ type: 'resource.spend', pool: 'ap', amount: '150' });
    return f;
  });
  for (const [t, current] of [
    [9900n, 0.99],
    [10000n, 1],
    [11000n, 1.1],
  ] as const) {
    const [legacy, currentRules] = runs;
    for (const f of runs) f.send({ type: 'time.elapse' }, t);
    expect(legacy!.native().AP).toEqual({ current, max: 150 });
    expect(currentRules!.native().AP).toEqual({ current: Math.floor(current), max: 150 });
    expect(project('ap', legacy!.state.pools.ap, t)).toEqual(project('ap', currentRules!.state.pools.ap, t));
  }
  const [legacy, current] = runs;
  const spend = { type: 'resource.spend', pool: 'ap', amount: '1.05' } as const;
  expect(() => current!.send(spend)).toThrow('insufficient resources');
  legacy!.send(spend);
  expect(legacy!.state.pools.ap.value).toBe(SCALE / 20n);
  current!.send({ ...spend, amount: '1' });
  expect(current!.state.pools.ap.value).toBe(SCALE / 10n);
  expect(current!.native().AP).toEqual({ current: 0, max: 150 });
});

// Independent transcriptions of the approved rows, including each alias.
const rows: [string, number, number[]][] = [
  ['human high-human', 125, [25, 25, 25, 25, 25]],
  ['foxian', 125, [20, 30, 20, 25, 30]],
  ['jaiiri', 150, [25, 30, 35, 30, 30]],
  ['karu', 125, [15, 35, 25, 25, 25]],
  ['qishen velaran-qishen', 150, [35, 30, 30, 25, 30]],
  ['saru', 125, [25, 25, 25, 25, 25]],
  ['seyaru', 150, [35, 30, 25, 30, 30]],
  ['dwarf', 150, [30, 25, 35, 30, 30]],
  ['orc', 150, [35, 30, 35, 25, 25]],
  ['goblin', 125, [15, 30, 20, 35, 25]],
  ['vitra', 150, [20, 30, 30, 35, 35]],
  ['sun-elf', 150, [35, 30, 35, 25, 25]],
  ['moon-elf', 150, [25, 30, 25, 35, 35]],
  ['high-elf dark-elf sea-elf', 150, [30, 30, 30, 30, 30]],
  ['wood-elf', 125, [20, 35, 20, 25, 25]],
  ['sky-elf', 125, [20, 35, 15, 30, 25]],
  ['true-dragon dragonkin', 150, [30, 30, 30, 30, 30]],
  ['therian', 150, [25, 30, 25, 35, 35]],
  ['daemon genie', 150, [30, 30, 30, 30, 30]],
  ['faerie', 125, [20, 30, 20, 25, 30]],
  ['sarkaz-male', 150, [35, 25, 30, 30, 30]],
  ['sarkaz-female', 150, [25, 35, 30, 30, 30]],
];

it('uses every canon racial row at creation and adds adulthood exactly once', () => {
  const ids = rows.flatMap(([keys]) => keys.split(' '));
  expect(Object.keys(skillsV2.character.racialArrays!).sort()).toEqual(ids.sort());
  for (const [keys, budget, vector] of rows) {
    for (const race of keys.split(' ')) {
      const f = k5({ race });
      const { array, budget: declared } = skillsV2.character.racialArrays![race]!;
      expect(Object.isFrozen(array)).toBe(true);
      const before = statKeys.map((stat) => f.state.stats[stat]);
      expect(before).toEqual(vector.map(BigInt));
      expect(before.reduce((a, b) => a + b, 0n)).toBe(BigInt(budget));
      expect(declared).toBe(BigInt(budget));
      const adult = {
        type: 'adulthood',
        allocation: { STR: '10', AGI: '0', END: '0', INT: '10', MND: '0' },
      } as const;
      expect(() => f.send({ ...adult, allocation: { ...adult.allocation, INT: '9' } })).toThrow(
        'invalid adulthood',
      );
      expect(() => f.send({ ...adult, allocation: { ...adult.allocation, STR: '11', INT: '9' } })).toThrow(
        'invalid adulthood',
      );
      f.send(adult);
      expect(statKeys.map((stat) => f.state.stats[stat])).toEqual(
        before.map((v, i) => v + (i === 0 || i === 3 ? 10n : 0n)),
      );
      expect(() => f.send(adult)).toThrow('invalid adulthood');
    }
  }
  expect(() => k5({ race: 'elven' })).toThrow('unknown racial baseline');
  expect(() =>
    k5({ race: 'human', allocation: { STR: '24', AGI: '26', END: '25', INT: '25', MND: '25' } }),
  ).toThrow('fixed racial baseline');
});

it.each(['nephilim', 'devil'] as const)('requires an immutable, exactly pinned %s variant', (raceId) => {
  const variants = new MemoryRacialVariantRegistry();
  const data = {
    raceId,
    variantId: 'line-a',
    name: 'A synthetic lineage',
    array: [0, 20, 40, 40, 50] as [number, number, number, number, number],
    basis: ['lk:ancestry-a', 'lk:person-a'],
  };
  const rulesDigest = skillsV2.digest;
  expect(() => variants.record({ ...data, array: [0, 20, 40, 40, 49] })).toThrow('invalid variant budget');
  expect(() => variants.record({ ...data, array: [0, 20, 40, 40.5, 49.5] })).toThrow();
  expect(() => variants.record({ ...data, basis: ['   '] })).toThrow();
  expect(() =>
    k5({ race: raceId, variants, allocation: { STR: '30', AGI: '30', END: '30', INT: '30', MND: '30' } }),
  ).toThrow('recorded racial variant required');
  expect(() => k5({ race: raceId, variants })).toThrow('recorded racial variant required');
  const { variantId, digest } = variants.record(data);
  const pin = { variantId, digest };
  const otherRace = raceId === 'devil' ? 'nephilim' : 'devil';
  expect(() => k5({ race: otherRace, variants, variant: pin })).toThrow('unknown racial variant');
  const other = variants.record({ ...data, raceId: otherRace });
  expect(other.digest).not.toBe(digest);
  expect(() => k5({ race: otherRace, variants, variant: pin })).toThrow('racial variant digest mismatch');
  expect(variants.record(data)).toBe(variants.get(raceId, variantId));
  expect(Object.isFrozen(variants.get(raceId, variantId)?.array)).toBe(true);
  expect(() => variants.record({ ...data, array: [1, 19, 40, 40, 50] })).toThrow('variant is immutable');
  expect(() => variants.record({ ...data, basis: ['lk:rewritten'] })).toThrow('variant is immutable');
  expect(variants.record({ ...data, variantId: 'line-b', array: [1, 19, 40, 40, 50] }).digest).not.toBe(
    digest,
  );
  expect(skillsV2.digest).toBe(rulesDigest);
  const first = k5({ race: raceId, variants, variant: pin });
  expect(k5({ race: raceId, variants, variant: pin }).state.stats).toEqual(first.state.stats);
  expect(() => k5({ race: raceId, variant: pin })).toThrow('unknown racial variant');
  expect(first.snap.events[0]?.body).toMatchObject({ race: raceId, variant: pin });
  first.send({ type: 'adulthood', allocation: { STR: '10', AGI: '10', END: '0', INT: '0', MND: '0' } });
  expect(first.state.stats).toEqual({ STR: 10n, AGI: 30n, END: 40n, INT: 40n, MND: 50n });
  expect(first.replay()).toEqual(first.snap);
  const replaced = new MemoryRacialVariantRegistry();
  replaced.record({ ...data, basis: ['lk:different'] });
  expect(() => replaySkills(first.snap.events, undefined, undefined, replaced)).toThrow(
    'racial variant digest mismatch',
  );
  first.send({ type: 'race.replace', race: 'human' });
  expect(first.state).not.toHaveProperty('variant');
  expect(first.state.stats.STR).toBe(35n);
  expect(first.replay()).toEqual(first.snap);
});
