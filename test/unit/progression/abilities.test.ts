import { expect, it } from 'vitest';
import { classprof } from '../../../src/progression/index.js';
import { abilities, ability, catalogue, world, proof, training, level, ordinary } from './world.js';
const parent = 'Ability A0-1',
  siblings = ['Ability F', 'Ability G'];
const hidden = proof('hidden mastery feat', 'System offer');
function fixture() {
  const d = {
    model: classprof(catalogue),
    abilities: [
      ...abilities,
      ...siblings.map((id) =>
        ability(id, 'Active', {
          hidden: true,
          from: [parent],
          exclusiveWith: siblings.filter((k) => k !== id),
        }),
      ),
    ],
  };
  const w = world(d);
  w.send('classprof.entry', { id: 'Option A0' }, training);
  return w;
}
it('closes the declined offer and preserves the other sibling until accepted', () => {
  const w = fixture();
  for (const missing of hidden)
    expect(
      w
        .attempt(
          'core.accept',
          { id: siblings[0]! },
          hidden.filter((a) => a !== missing),
        )
        .refusals.join(),
    ).toContain(missing.requirement);
  w.send('core.decline', { id: siblings[0]! }, hidden);
  expect(w.s.holdings.find((h) => h.type === 'Active')!.id).toBe(parent);
  expect(w.attempt('core.accept', { id: siblings[0]! }, hidden).event).toBeNull();
  w.send('core.accept', { id: siblings[1]! }, hidden);
  expect(w.s.holdings.find((h) => h.type === 'Active')!.lineage).toEqual([parent, siblings[1]]);
});
it('refuses the sibling after acceptance or ordinary replacement of its parent', () => {
  const w = fixture();
  w.send('core.accept', { id: siblings[0]! }, hidden);
  expect(w.attempt('core.accept', { id: siblings[1]! }, hidden).event).toBeNull();
  const other = fixture();
  level(other, 'primary', 100);
  expect(other.attempt('core.accept', { id: siblings[0]! }, hidden).event).toBeNull();
});
it('charges at initiation and recovers only under the stated circumstances', () => {
  const defs = abilities.map((b) => ({
    ...b,
    costs: { stamina: b.id === parent ? '26' : '16', ap: '0' },
    ...(b.id === parent ? { sustained: true, useRequirements: ['physical initiation'] } : {}),
  }));
  const w = world({ model: classprof(catalogue), abilities: defs });
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 20);
  const att = proof('physical initiation');
  expect(w.attempt('core.spend', { id: parent }).event).toBeNull();
  expect(w.s.stamina.current).toBe(100n);
  for (let i = 0; i < 3; i++) w.send('core.spend', { id: parent }, att);
  w.send('core.recover', { circumstances: 'rest', seconds: '8' });
  expect(w.s.stamina.current).toBe(30n);
  w.send('core.spend', { id: parent }, att);
  expect(w.s.stamina.current).toBe(4n);
  w.send('core.recover', { circumstances: 'strenuous', seconds: '100' });
  expect(w.s.stamina.current).toBe(4n);
  w.send('core.recover', { circumstances: 'non-strenuous', seconds: '12' });
  w.send('core.spend', { id: 'Ability A0-3' });
  expect(w.s.stamina.current).toBe(0n);
  expect(w.attempt('core.spend', { id: 'Ability A0-3' }).event).toBeNull();
  expect(w.s.sustained).toHaveLength(4);
  const activation = w.s.sustained.at(-1)!.eventId;
  w.send('core.interrupt', { activation });
  expect(w.s.sustained.some((x) => x.eventId === activation)).toBe(false);
  expect(w.s.stamina.current).toBe(0n);
  expect(w.s.holdings).toHaveLength(4);
});
it('preserves secondary exemptions at the counted cap', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 100);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  level(w, 'secondary', 20);
  for (const o of w.s.pending.filter((p) => p.exempt)) w.send('core.grant', { id: o.id });
  expect(w.s.holdings.filter((h) => h.exempt)).toHaveLength(4);
  expect(w.s.hp.max).toBe(7115n);
  expect(w.attempt('classprof.level', { account: 'primary' }).event).toBeNull();
});
