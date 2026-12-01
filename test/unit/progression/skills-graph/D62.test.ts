import { expect, it } from 'vitest';
import { loadGraph, type Effect } from '../../../../src/progression/skills/definitions.js';
import { definition, fx, node, world } from './fixture.js';

const percent = (value: string, stackGroup: Effect['stackGroup'] = 'skill') =>
  fx('STR', value, { kind: 'percent', stackGroup });
it.each([
  [[percent('0.1')], 28n],
  [[percent('0.1'), percent('0.1')], 30n],
  [[percent('-0.1')], 23n],
  [[percent('0.02'), percent('0.02', 'mastery')], 26n],
  [[fx('STR', '5'), percent('0.1')], 33n],
  [[percent('0.019999999999')], 25n],
] as const)('rounds the effective attribute once and feeds its maxima', (effects, expected) => {
  const graph = loadGraph(definition({ nodes: [node('a', { effects: [...effects] })] }));
  const w = world([graph]);
  w.buy(graph, 'a');
  expect(w.s.stats.STR).toBe(25n);
  expect(w.provider().stats.STR + w.s.stats.STR).toBe(expected);
  expect(w.s.pools.hp.max).toBe(625n + 5n * expected);
  expect(w.replay()).toEqual(w.snap);
});
it.each(['SKL_HP', 'SKL_AP', 'SKL_STA'] as const)('refuses percentage on %s at definition load', (target) => {
  expect(() =>
    loadGraph(definition({ nodes: [node('a', { effects: [fx(target, '0.1', { kind: 'percent' })] })] })),
  ).toThrow('no approved rounding rule');
});
