import { expect, it } from 'vitest';
import { plan, replay, diff, project } from '../../../src/progression/index.js';
import { award, awardInput } from '../../../src/progression/core/values.js';
import { baseWorld, defs, proof, stats } from './world.js';
it.each([
  ['0.01', '1', '1'],
  ['3.1', '1', '1'],
  ['1', '0.4', '1'],
  ['1', '5.1', '1'],
  ['1', '1', '1.1'],
  ['1e0', '1', '1'],
])('rejects invalid XP factors', (C, S, P) => {
  expect(() => award(awardInput.parse({ B: '100', C, S, P }))).toThrow();
});
it('checks racial bounds and refuses an unauthorised adult allocation', () => {
  const none = replay([], defs);
  const act = {
    eventId: 'a',
    type: 'core.create',
    kumikanDate: 'fixture',
    inputs: { race: 'race A', spread: stats(1, 6, 6, 6, 6) },
  };
  expect(plan(none, act, [], defs).event).toBeNull();
  const s = plan(
    none,
    { ...act, inputs: { race: 'race A', spread: stats(5, 5, 5, 5, 5) } },
    [],
    defs,
  ).newState;
  const adult = { ...act, eventId: 'b', type: 'core.adulthood', inputs: stats(3, 2, 2) };
  expect(plan(s, adult, [], defs).event).toBeNull();
  expect(plan(s, { ...adult, inputs: stats(4, 1, 2) }, proof('biological adulthood'), defs).event).toBeNull();
  expect(
    plan(s, adult, [{ requirement: 'biological adulthood', decidedBy: 'owner', evidence: [] }], defs).event,
  ).toBeNull();
});
it('detects broken projection stamps', () => {
  const a = project(baseWorld().snap, defs);
  expect(diff({ ...a, seq: 'unknown' }, a)).toBe('drift');
  expect(diff(null, a)).toBe('drift');
  expect(diff({ seq: '1', hash: 'x' }, a)).toBe('drift');
});
