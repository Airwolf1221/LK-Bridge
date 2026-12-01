import { expect, it } from 'vitest';
import { faculties } from '../../../src/progression/index.js';
import type { Json } from '../../../src/progression/index.js';
import { baseWorld, stats, proof } from './world.js';
const traits = (race: string, soul: boolean, facts: Record<string, Json> = {}) =>
  faculties({ race, soul, facts });
it.each([
  ['foxian', false, '3', 0n, false, false, false],
  ['foxian', true, '3', 3n, true, false, false],
  ['foxian', true, '6', 6n, true, true, false],
  ['foxian', true, '9', 9n, true, true, true],
  ['foxian', true, '2', 2n, false, false, false],
  ['human', true, '9', 0n, false, false, false],
] as const)(
  'uses actual biology and Soul for ocular capacity',
  (race, soul, trueTails, eyes, mana, movement, full) => {
    const f = traits(race, soul, { trueTails, visibleTails: '0' });
    expect([f.eyes, f.sensesMana, f.sensesMovement, f.fullPerception]).toEqual([eyes, mana, movement, full]);
  },
);
it.each([
  ['vitra', false, false],
  ['vitra', true, true],
  ['moon elf', true, true],
  ['high elf', true, false],
  ['sky elf', true, false],
] as const)('keeps personal faculties within their racial scope', (race, provenance, expected) => {
  const f = traits(race, true, { provenance, 'mutable form': true });
  expect(f.personalMagic).toBe(expected);
  expect(f.magicalMutableForm).toBe(race === 'moon elf' && provenance);
  expect(f.nonmagicalMutableForm).toBe(race === 'vitra');
});
it.each([
  ['wishmaker genie', false, true],
  ['elemental genie', false, false],
  ['elemental genie', true, true],
] as const)('checks the vessel condition', (race, vessel, wish) =>
  expect(traits(race, true, { 'appropriate vessel': vessel }).canWish).toBe(wish),
);
it.each([
  ['8', true, false, false],
  ['9', false, true, false],
  ['9', true, true, true],
] as const)('separates maturation from actual use', (trueTails, asleep, active, canUse) => {
  const f = traits('foxian', true, { trueTails, asleep, 'congenital dreamweaving': true });
  expect([f.dreaming, f.canDreamweave]).toEqual([active, canUse]);
});
it('preserves an earned Soul across a change of race and requires evidence for intrinsic observations', () => {
  const w = baseWorld();
  w.send('core.awaken', {}, proof('Soul awakening'));
  expect(w.attempt('core.observe', { key: 'provenance', value: true }).event).toBeNull();
  w.send('core.raceChange', { race: 'race A', spread: stats(5, 5, 5, 5, 5) }, proof('genuine race change'));
  expect(w.s.soul).toBe(true);
  expect(w.s.holdings).toHaveLength(0);
});
