import { expect, it } from 'vitest';
import { z } from 'zod';
import { appendCheck, diff, plan, project, replay } from '../../../src/progression/index.js';
import type { AdvancementModel } from '../../../src/progression/index.js';
import { offerAbility } from '../../../src/progression/core/abilities.js';
import { contribute } from '../../../src/progression/core/mechanics.js';
import { award, awardInput, flat } from '../../../src/progression/core/values.js';
import { ability, defs, ordinary, proof, stats, training, world, level } from './world.js';

it.each([
  ['10', '0.7', '1', '1', 7n],
  ['90071992547409930000', '0.333', '0.5', '0.9', 13497288083229378010n],
  ['1', '3', '5', '0', 0n],
] as const)('floors one exact product', (B, C, S, P, expected) => {
  expect(award(awardInput.parse({ B, C, S, P }))).toBe(expected);
});
it('detects stale writes, conflicting ids, bad digests and duplicate delivery', () => {
  const w = ordinary(),
    tail = w.snap.events.at(-1)!;
  const a = w.attempt('classprof.entry', { id: 'Option A0' }, training).event!;
  const b = { ...w.attempt('classprof.entry', { id: 'Option B0' }, training).event!, eventId: 'other' };
  expect(appendCheck(tail, a)).toBe('append');
  expect(() => appendCheck(a, b)).toThrow('sequence');
  expect(() => appendCheck(tail, { ...a, prevHash: null })).toThrow('hash');
  expect(appendCheck(a, a)).toBe('duplicate');
  const before = w.snap.events;
  const stream = [...before, a];
  expect(appendCheck({ events: stream }, before[0]!)).toBe('duplicate');
  expect(replay([...stream, before[0]!, a], defs)).toEqual(replay(stream, defs));
  expect(() => replay([...stream, { ...a, inputs: {} }], defs)).toThrow('collision');
  expect(() => replay([...before, { ...a, stateDigest: 'wrong' }], defs)).toThrow('digest');
});
it('replaces the effective event in sequence, preserves physical history and rejects invalid dependants', () => {
  const w = ordinary();
  const original = w.snap.events[1]!;
  w.send('classprof.entry', { id: 'Option A0' }, training);
  const corrected = w.send(
    'core.adulthood',
    stats(0, 2, 3, 2),
    proof('biological adulthood'),
    original.eventId,
  );
  expect(w.s.stats.STR).toBe(6n);
  expect(w.snap.events[1]).toEqual(original);
  w.send('core.adulthood', stats(2, 3, 2), proof('biological adulthood'), corrected.eventId);
  expect(w.s.stats.AGI).toBe(9n);
  expect(replay(w.snap.events, defs)).toEqual(w.snap);
  expect(
    w.attempt('core.recover', { circumstances: 'rest', seconds: '2' }, [], corrected.eventId).event,
  ).toBeNull();
  expect(
    w.attempt('core.recover', { circumstances: 'rest', seconds: '2' }, [], w.snap.events.at(-1)!.eventId)
      .event,
  ).toBeNull();
});
it('distinguishes projections and omits the absent AP meter', () => {
  const w = ordinary(),
    before = project(w.snap, defs);
  expect(before.values.pools.map((p) => p.key)).toEqual(['HP', 'Stamina']);
  w.send('core.awaken', {}, proof('Soul awakening'));
  const after = project(w.snap, defs);
  expect(after.values.pools[1]).toEqual({ key: 'AP', current: '50', max: '50' });
  expect(diff(after, after)).toBe('inSync');
  expect(diff(before, after)).toBe('behind');
  expect(diff({ ...before, values: {} }, after)).toBe('drift');
});
it('requires a supplied baseline for every unassigned race', () => {
  for (const race of ['human', 'elven', 'race C']) {
    const action = { type: 'core.create', eventId: 'start', kumikanDate: 'fixture', inputs: { race } };
    const a = plan(replay([], defs), action, [], defs);
    expect(Boolean(a.event)).toBe(race !== 'race C');
    if (race === 'elven') expect(a.newState.state.soul).toBe(true);
  }
});
it('preserves an HP deficit on a counted level with unchanged physical stats', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option B0' }, training);
  w.send('core.damage', { amount: '155' });
  level(w, 'primary', 2);
  expect(w.s.hp).toEqual({ max: 385n, current: 230n });
});
it('reproduces the level-three sidebar and selected collections', () => {
  const w = ordinary();
  w.send('classprof.entry', { id: 'Option A0' }, training);
  level(w, 'primary', 3);
  w.send('classprof.secondary', { id: 'Option B0' }, training);
  expect(w.s.hp.max).toBe(545n);
  expect(project(w.snap, defs).values.collections).toEqual({
    selectedPrimary: ['Option A0'],
    selectedSecondary: ['Option B0'],
    knownAbilities: ['Ability A0-0', 'Ability A0-1', 'Ability B0-0', 'Ability B0-1'],
  });
});

interface Tree {
  points: bigint;
  owned: string[];
  reset: boolean;
}
const toy: AdvancementModel<Tree> = {
  id: 'toytree',
  actions: ['toytree.allocate', 'toytree.respec'],
  initial: () => ({ points: 2n, owned: [], reset: false }),
  levelTerm: () => 0n,
  cap: () => 2n,
  slots: () => ({ Passive: 2n, Active: 2n, exempt: 0n }),
  xpCost: () => 1n,
  gate: () => 'open',
  collections: (s) => ({ purchased: s.model.owned }),
  fields: (s) => ({ purchases: s.model.owned }),
  apply(ctx) {
    const { state: s, action: a, check } = ctx,
      t = s.model;
    if (a.type === 'toytree.respec') {
      check(!t.reset, 'already reset');
      s.contributions = s.contributions.filter((c) => c.source !== 'toytree');
      s.holdings = s.holdings.filter((h) => h.source !== 'toytree');
      s.model = { points: 2n, owned: [], reset: true };
      return;
    }
    const id = z.object({ id: z.enum(['A', 'B']) }).parse(a.inputs).id;
    check(t.points >= 1n && !t.owned.includes(id), 'insufficient points or duplicate');
    check(id === 'A' || t.owned.includes('A'), 'missing prerequisite');
    t.points--;
    t.owned.push(id);
    contribute(ctx, 'toytree', flat(1n));
    offerAbility(ctx, id, 'toytree', false);
  },
};
it('runs a points tree with an edge and one respec on the same core', () => {
  const d = { model: toy, abilities: [ability('A'), ability('B', 'Active')] };
  const w = world(d);
  expect(w.attempt('toytree.allocate', { id: 'B' }).event).toBeNull();
  w.send('toytree.allocate', { id: 'A' });
  w.send('toytree.allocate', { id: 'B' });
  expect(w.s.model.points).toBe(0n);
  expect(w.s.stats.STR).toBe(10n);
  expect(w.s.holdings).toHaveLength(2);
  expect(project(w.snap, d).values.infobox.purchases).toEqual(['A', 'B']);
  w.send('toytree.respec', {});
  expect(w.s.stats.STR).toBe(8n);
  expect(w.s.holdings).toHaveLength(0);
  expect(w.attempt('toytree.respec', {}).event).toBeNull();
  expect(replay(w.snap.events, d)).toEqual(w.snap);
});
it('recognises a retried plan and rejects a changed payload, stale snapshot or missing event date', () => {
  const w = ordinary();
  const e = w.send('classprof.entry', { id: 'Option A0' }, training);
  expect(plan(w.snap, e, training, defs).newState).toBe(w.snap);
  expect(plan(w.snap, { ...e, inputs: { id: 'Option B0' } }, training, defs).event).toBeNull();
  const modified = structuredClone(w.snap);
  modified.state.hp.current = 0n;
  expect(plan(modified, e, training, defs).event).toBeNull();
  expect(plan(w.snap, { ...e, eventId: 'missing-date', kumikanDate: '' }, training, defs).event).toBeNull();
});
it('identifies a divergent earlier writer and detects changes to a stamped meter', () => {
  const a = ordinary(),
    b = ordinary();
  a.send('core.damage', { amount: '5' });
  b.send('core.damage', { amount: '6' });
  b.send('core.awaken', {}, proof('Soul awakening'));
  const other = project(a.snap, defs),
    expected = project(b.snap, defs);
  expect(diff(other, expected)).toBe('drift');
  const altered = structuredClone(expected);
  altered.values.pools[0]!.current = '0';
  expect(diff(altered, expected)).toBe('drift');
});
