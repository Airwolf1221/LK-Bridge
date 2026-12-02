import { expect, it } from 'vitest';
import type { SkillEvent } from '../../../src/progression/core/skill-events.js';
import { SCALE } from '../../../src/progression/core/fixed.js';
import { emptyEffects, ordinaryApRate, project } from '../../../src/progression/core/skill-resources.js';
import { skillsV1, skillsV2 } from '../../../src/progression/core/skill-rules.js';
import { loadGraph, type Fact } from '../../../src/progression/skills/definitions.js';
import { definition, fx, node } from './skills-graph/fixture.js';
import { k5 } from './k5-fixture.js';

type Start = Extract<SkillEvent['body'], { type: 'action.initiate' }>;
const start = (id: string, cost: string, overrides: Partial<Start['definition']> = {}): Start => ({
  type: 'action.initiate',
  id,
  qualified: true,
  definition: { pool: 'ap', cost, castMs: '1000', cooldown: { ms: '3000' }, ...overrides },
});
const neutral = { type: 'environment.set', environment: { synthetic: true } } as const;

it('pays each initiation once and pauses AP across overlapping casts, even after one is interrupted', () => {
  const f = k5({ race: 'high-elf' });
  f.send(neutral);
  f.send(start('one', '40'));
  f.send(start('two', '50'), 200n);
  expect(f.native().AP).toEqual({ current: 90, max: 180 });

  f.send({ type: 'action.interrupt', id: 'one' }, 500n);
  expect(f.state.actions.cooldowns).toEqual([]);
  expect(f.state.actions.active.map((a) => a.id)).toEqual(['two']);
  expect(f.native().AP).toEqual({ current: 90, max: 180 });

  f.send({ type: 'time.elapse' }, 1100n);
  expect(f.native().AP).toEqual({ current: 90, max: 180 });
  expect(() => f.send({ type: 'action.complete', id: 'two' })).toThrow('activation incomplete');
  f.send({ type: 'action.complete', id: 'two' }, 1200n);
  expect(f.state.actions.active).toEqual([]);
  expect(f.state.actions.cooldowns).toEqual([{ id: 'two', until: 4200n }]);
  expect(f.native().AP).toEqual({ current: 90, max: 180 });
  expect(project('ap', f.state.pools.ap, 2200n).value).toBeGreaterThan(90n * SCALE);
  expect(f.replay()).toEqual(f.snap);
});

it('refuses an unaffordable second initiation without a debit and honours causal order', () => {
  for (const [first, second, left] of [
    ['120', '100', 60],
    ['100', '120', 80],
  ] as const) {
    const f = k5({ race: 'high-elf' });
    f.send(start('first', first));
    const before = f.snap;
    expect(() => f.send(start('second', second))).toThrow('insufficient resources');
    expect(f.snap).toBe(before);
    expect(f.native().AP).toEqual({ current: left, max: 180 });
    expect(f.state.actions.active.map((a) => a.id)).toEqual(['first']);
  }
});

it('pays two explicitly ordered upkeeps from 30 AP and never charges an unpaid upkeep later', () => {
  const f = k5({ race: 'high-elf' });
  f.send({ type: 'environment.set', environment: { factor: '0', source: 'fixture-zero' } });
  f.send({ type: 'resource.spend', pool: 'ap', amount: '150' });
  for (const [id, amount] of [
    ['one', '10'],
    ['two', '15'],
  ] as const) {
    f.send(start(id, '0', { castMs: '0', upkeep: { amount, everyMs: '1000' } }));
    f.send({ type: 'action.complete', id });
  }
  f.send({ type: 'upkeep.due', id: 'one' }, 1000n);
  f.send({ type: 'upkeep.due', id: 'two' }, 1000n);
  expect(f.native().AP).toEqual({ current: 5, max: 180 });

  // Leave only one obligation outstanding, so the later non-payment has a determinate cause.
  f.send({ type: 'action.interrupt', id: 'two' });
  f.send({ type: 'upkeep.due', id: 'one' }, 2000n);
  expect(f.state.actions.active).toEqual([]);
  expect(f.native().AP).toEqual({ current: 5, max: 180 });
  f.send(neutral);
  f.send({ type: 'time.elapse' }, 12000n);
  expect(f.native().AP).toEqual({ current: 6, max: 180 });
  expect(() => f.send({ type: 'upkeep.due', id: 'one' })).toThrow('inactive action');
  expect(f.replay()).toEqual(f.snap);
});

it('charges strenuous activations from STA, then recovers five after one second of rest', () => {
  const f = k5();
  f.send({ type: 'resource.spend', pool: 'sta', amount: '200' });
  f.send(start('one', '10', { pool: 'sta', strenuous: true }));
  f.send(start('two', '20', { pool: 'sta', strenuous: true }), 400n);
  f.send({ type: 'action.complete', id: 'one' }, 1000n);
  f.send({ type: 'action.complete', id: 'two' }, 1400n);
  expect(f.native().STA).toEqual({ current: 70, max: 300 });
  f.send({ type: 'time.elapse' }, 2400n);
  expect(f.native().STA).toEqual({ current: 75, max: 300 });
});

it.each([skillsV1, skillsV2])(
  'accrues 13 STA over two seconds with three ten-percent effects under $version',
  (rules) => {
    const f = k5({ rules });
    f.send({ type: 'resource.spend', pool: 'sta', amount: '300' });
    f.send({
      type: 'effects.set',
      effects: {
        ...emptyEffects(),
        staRate: { flat: '0', percent: ['0.1', '0.1', '0.1'] },
      },
    });
    f.send({ type: 'time.elapse' }, 1000n);
    expect(project('sta', f.state.pools.sta, f.state.now).value).toBe((65n * SCALE) / 10n);
    expect(f.native().STA).toEqual({ current: rules === skillsV1 ? 6.5 : 6, max: 300 });
    f.send({ type: 'time.elapse' }, 2000n);
    expect(f.native().STA).toEqual({ current: 13, max: 300 });
  },
);

it.each([skillsV1, skillsV2])(
  'resizes AP for two active INT bonuses and restores the deficit under $version',
  (rules) => {
    const one: Fact = { kind: 'discipline', id: 'first-effect' };
    const two: Fact = { kind: 'discipline', id: 'second-effect' };
    const g = loadGraph(
      definition({
        nodes: [
          node('a', {
            effects: [one, two].map((fact) => fx('INT', '0.1', { kind: 'percent', applicability: [fact] })),
          }),
        ],
      }),
      rules,
    );
    const f = k5({ rules, graphs: [g] });
    f.send({ type: 'environment.set', environment: { factor: '0', source: 'fixture-zero' } });
    f.send({ type: 'resource.spend', pool: 'ap', amount: '70' });
    f.buy(g, 'a');
    expect(f.native()).toMatchObject({ INT: '25', MND: '25', AP: { current: 80, max: 150 } });
    f.send({ type: 'qualification.set', fact: one, status: 'present' });
    expect(f.native().AP).toEqual(rules === skillsV1 ? { current: 92, max: 162 } : { current: 88, max: 158 });
    f.send({ type: 'qualification.set', fact: two, status: 'present' });
    expect(f.native()).toMatchObject({ INT: '30', AP: { current: 100, max: 170 } });
    f.send({ type: 'qualification.set', fact: one, status: 'absent' });
    f.send({ type: 'qualification.set', fact: two, status: 'absent' });
    expect(f.native()).toMatchObject({ INT: '25', AP: { current: 80, max: 150 } });
  },
);

it('has a 6.5 AP/s instantaneous rate at 25% reserve with E=1 and +10% +20%', () => {
  const f = k5({ race: 'high-elf' });
  f.send(neutral);
  f.send({ type: 'resource.spend', pool: 'ap', amount: '135' });
  f.send({
    type: 'effects.set',
    effects: {
      ...emptyEffects(),
      apRate: { flat: '0', percent: ['0.1', '0.2'] },
    },
  });
  const a = f.state.pools.ap;
  expect(a.value / a.max).toBe(SCALE / 4n);
  const initial = ordinaryApRate(a.value / a.max, skillsV2, a.environment!.factor, a);
  expect(initial).toBe((65n * SCALE) / 10n);
  const after = project('ap', a, 1000n).value;
  expect(after - a.value).toBeGreaterThan(6n * SCALE);
  expect(after - a.value).toBeLessThan(initial);
  expect(ordinaryApRate(after / a.max, skillsV2, a.environment!.factor, a)).toBeLessThan(initial);
});
