import { expect, it } from 'vitest';
import { faculties, classprof } from '../../../src/progression/index.js';
import type { Character, Json } from '../../../src/progression/index.js';
import { catalogue, abilities, stats, proof, training, world } from './world.js';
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
it('requires separately learned skills, compatible biology, actual conduction, Soul and eligibility', () => {
  const model = classprof([
    {
      ...catalogue[0]!,
      requirements: ['learned Buyu Dansi', 'compatible biology', 'predicate.conduction'],
      soulRequired: true,
    },
  ]);
  const predicates = new Map([
    ['predicate.conduction', (s: Character<ReturnType<typeof model.initial>>) => faculties(s).conduction],
  ]);
  const w = world({
    model,
    predicates,
    abilities: abilities.map((b) => ({
      ...b,
      useRequirements: ['predicate.conduction', 'learned Buyu Dansi'],
    })),
  });
  const eligibility = proof('genuine training', 'learned Buyu Dansi', 'compatible biology');
  const choose = () => w.attempt('classprof.entry', { id: 'Option A0' }, eligibility);
  expect(choose().event).toBeNull();
  w.send('core.awaken', {}, proof('Soul awakening'));
  expect(choose().event).toBeNull();
  const observe = (value: boolean) =>
    w.send(
      'core.observe',
      { key: 'functioning mana conduction', value },
      proof('observed functioning mana conduction'),
    );
  observe(true);
  for (const missing of eligibility)
    expect(
      w.attempt(
        'classprof.entry',
        { id: 'Option A0' },
        eligibility.filter((a) => a !== missing),
      ).event,
    ).toBeNull();
  w.send('classprof.entry', { id: 'Option A0' }, eligibility);
  const history = w.snap.events.length;
  observe(false);
  expect(w.s.holdings).toHaveLength(2);
  expect(w.attempt('core.spend', { id: 'Ability A0-1' }, proof('learned Buyu Dansi')).event).toBeNull();
  expect(w.snap.events).toHaveLength(history + 1);
  expect(w.s.model.primary!.level).toBe(1n);
});
it('preserves an earned Soul across a change of race and requires evidence for intrinsic observations', () => {
  const w = world({ model: classprof(catalogue), abilities });
  w.send('core.awaken', {}, proof('Soul awakening'));
  expect(w.attempt('core.observe', { key: 'provenance', value: true }).event).toBeNull();
  w.send('core.raceChange', { race: 'race A', spread: stats(5, 5, 5, 5, 5) }, proof('genuine race change'));
  expect(w.s.soul).toBe(true);
  expect(w.s.holdings).toHaveLength(0);
  expect(w.attempt('classprof.entry', { id: 'Option A0' }, training).event).not.toBeNull();
});
