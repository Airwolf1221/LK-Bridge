import { expect, it } from 'vitest';
import { ability, defs, toy, world, proof } from './world.js';
const parent = 'B',
  siblings = ['Ability F', 'Ability G'];
const hidden = proof('hidden mastery feat', 'System offer');
function fixture() {
  const d = {
    model: toy,
    abilities: [
      ...defs.abilities,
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
  w.send('toytree.allocate', { id: 'A' });
  w.send('toytree.allocate', { id: 'B' });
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
it('refuses the sibling after acceptance or removal of its parent', () => {
  const w = fixture();
  w.send('core.accept', { id: siblings[0]! }, hidden);
  expect(w.attempt('core.accept', { id: siblings[1]! }, hidden).event).toBeNull();
  const other = fixture();
  other.send('toytree.respec', {});
  expect(other.attempt('core.accept', { id: siblings[0]! }, hidden).event).toBeNull();
});
it('charges at initiation and recovers only under the stated circumstances', () => {
  const actions = [ability('A', 'Active'), ability('B', 'Active')].map((b) => ({
    ...b,
    costs: { stamina: b.id === parent ? '26' : '16', ap: '0' },
    ...(b.id === parent ? { sustained: true, useRequirements: ['physical initiation'] } : {}),
  }));
  const w = world({ model: toy, abilities: actions });
  w.send('toytree.allocate', { id: 'A' });
  w.send('toytree.allocate', { id: 'B' });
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
  w.send('core.spend', { id: 'A' });
  expect(w.s.stamina.current).toBe(0n);
  expect(w.attempt('core.spend', { id: 'A' }).event).toBeNull();
  expect(w.s.sustained).toHaveLength(4);
  const activation = w.s.sustained.at(-1)!.eventId;
  w.send('core.interrupt', { activation });
  expect(w.s.sustained.some((x) => x.eventId === activation)).toBe(false);
  expect(w.s.stamina.current).toBe(0n);
  expect(w.s.holdings).toHaveLength(2);
});
