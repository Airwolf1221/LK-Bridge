import { expect, it } from 'vitest';
import { SCALE } from '../../../../src/progression/core/fixed.js';
import { effectsInput } from '../../../../src/progression/core/skill-resources.js';
import { loadGraph } from '../../../../src/progression/skills/definitions.js';
import {
  asc,
  definition,
  divine,
  domain,
  feat,
  fx,
  grant,
  improvement,
  node,
  race,
  stage,
  world,
} from './fixture.js';

it('uses one purchase, effect and replay contract in all four currencies', () => {
  const ordinary = loadGraph(definition()),
    god = divine('v', ['field-a']);
  const w = world([ordinary, race, asc, god]);
  w.level(50n);
  w.complete();
  w.qualify(stage);
  w.qualify(feat);
  w.qualify(domain('field-a'));
  for (const g of [ordinary, race, asc, god]) {
    const initial = w.s.currencies[g.currency].unspent;
    expect(w.view(g, 'a').eligible).toBe(true);
    w.buy(g, 'a');
    expect(w.view(g, 'a')).toMatchObject({
      owned: true,
      eligible: false,
      reachable: true,
      effects: [{ active: true }],
    });
    expect(w.s.currencies[g.currency].unspent).toBe(initial - g.node('a').price);
  }
  expect(w.replay()).toEqual(w.snap);
});
it('produces identical ability grants through ordinary and Ascendant paths', () => {
  const ordinary = loadGraph(definition()),
    a = world([ordinary]),
    b = world([asc]);
  a.buy(ordinary, 'a');
  b.level(50n);
  b.qualify(feat);
  b.buy(asc, 'a');
  expect(a.provider().abilities).toHaveLength(1);
  expect(a.provider().abilities).toEqual(b.provider().abilities);
});
it('adds active percentages by target and group, with K1 resource and stat contributions', () => {
  const g = loadGraph(
    definition({
      nodes: [
        node('a', {
          effects: [
            fx('END', '2'),
            fx('SKL_HP', '11'),
            fx('SKL_AP', '3'),
            fx('SKL_STA', '4'),
            fx('staRate', '0.1', { kind: 'percent' }),
            fx('staRate', '0.1', { kind: 'percent' }),
            fx('staRate', '0.1', { kind: 'percent', stackGroup: 'system' }),
            fx('apRate', '0.25', { kind: 'percent' }),
          ],
        }),
      ],
    }),
  );
  const w = world([g]),
    before = w.s.pools;
  w.buy(g, 'a');
  const fxState = effectsInput.parse(w.provider().effects());
  expect(fxState.staRate.percent).toEqual([SCALE / 5n, SCALE / 10n]);
  expect(w.s.pools.sta.multiplier).toBe((13n * SCALE) / 10n);
  expect(w.s.pools.ap.multiplier).toBe((5n * SCALE) / 4n);
  expect(w.s.pools.hp.max - before.hp.max).toBe(61n);
  expect(w.s.pools.ap.max - before.ap.max).toBe(3n);
  expect(w.s.pools.sta.max - before.sta.max).toBe(4n);
  expect(w.replay()).toEqual(w.snap);
});
it('matches only possessed members of an authored ability family across graphs', () => {
  const replace = fx({
    type: 'improvement',
    abilityIds: ['action-a'],
    change: 'revision',
    evolution: { outcome: 'replacement', abilityId: 'action-z' },
  });
  const g = loadGraph(definition({ nodes: [node('a', { effects: [improvement, replace] })] }));
  const w = world([g, asc]);
  w.buy(g, 'a');
  expect(w.provider().abilities).toEqual([]);
  w.level(50n);
  w.qualify(feat);
  w.buy(asc, 'a');
  expect(w.provider().abilities.map((a) => a.target)).toEqual([
    { ...(improvement.target as object), abilityIds: ['action-a'] },
    replace.target,
    grant.target,
  ]);
  expect(w.provider().abilities.every((a) => a.abilityId === 'action-a')).toBe(true);
});

it('adds two family and individual improvement percentages on the same possessed ability', () => {
  const single = fx({ type: 'improvement', abilityIds: ['action-a'], change: 'cost' }, '0.1', {
    kind: 'percent',
  });
  const family = fx({ type: 'improvement', abilityIds: ['action-a', 'action-b'], change: 'cost' }, '0.2', {
    kind: 'percent',
  });
  const g = loadGraph(definition({ nodes: [node('a', { effects: [single, family, grant] })] })),
    w = world([g]);
  w.buy(g, 'a');
  expect(w.provider().abilities.filter((a) => a.target.type === 'improvement')).toMatchObject([
    { abilityId: 'action-a', value: '0.3' },
  ]);
  expect(w.provider().modifiers).toHaveLength(3);
});
