import { expect, it } from 'vitest';
import { asc, condition, feat, main, pillar, race, ref, stage, world } from './fixture.js';

it('uses one mortal reset per attested life, changes class and releases chosen trees', () => {
  const w = world();
  w.level(50n);
  w.qualify(feat);
  w.buy(asc, 'a');
  w.buy(main, 'a');
  w.qualify(stage);
  w.buy(race, 'a');
  for (const [nodeId, basis] of [
    ['s', 'independent'],
    ['t', 'skill-dependent'],
  ] as const)
    w.send({ type: 'system.grant', graph: ref(main), nodeId, basis });
  expect(w.view(main, 's')).toMatchObject({ owned: true, reachable: false });
  expect(w.s.currencies.ordinary.spent).toBe(2n);
  w.send({ type: 'reset.mortal', classId: 'track-c' });
  expect(w.s.investment!.choices).toEqual([]);
  expect(w.view(main, 'c').eligible).toBe(true);
  expect(w.view(main, 'a').eligible).toBe(false);
  expect(w.s.investment!.purchases.map((p) => p.nodeId)).toEqual(['s']);
  expect([
    w.s.currencies.ordinary.refunded,
    w.s.currencies.racial.refunded,
    w.s.currencies.ascendant.refunded,
  ]).toEqual([2n, 1n, 1n]);
  expect(() => w.send({ type: 'reset.mortal', classId: 'track-a' })).toThrow('MORTAL_RESET_UNAVAILABLE');
  expect(() => w.send({ type: 'life.begin', lifeId: 'life-a' })).toThrow();
  w.send({ type: 'life.begin', lifeId: 'life-b' });
  w.send({ type: 'reset.mortal', classId: 'track-a' });
  expect(w.replay()).toEqual(w.snap);
});
it('consumes the racial-only reset once per new qualifying condition gain', () => {
  const w = world();
  w.level(10n);
  w.qualify(stage);
  w.buy(race, 'a');
  w.buy(main, 'a');
  const reset = { type: 'reset.racial', graph: ref(condition), gainEventId: 'missing' } as const;
  expect(() => w.send(reset)).toThrow('RACIAL_RESET_UNAVAILABLE');
  const gain = w.send({ type: 'condition.gain', conditionId: 'state-a' });
  w.buy(condition, 'a');
  const authorised = { ...reset, gainEventId: gain.eventId };
  expect(() => w.send({ ...authorised, graph: ref(race) })).toThrow('RACIAL_RESET_UNAVAILABLE');
  w.send(authorised);
  expect(w.s.currencies.racial.refunded).toBe(2n);
  expect(w.view(main, 'a').owned).toBe(true);
  expect(() => w.send(authorised)).toThrow('RACIAL_RESET_UNAVAILABLE');
  expect(w.view(condition, 'a').eligible).toBe(true);
});
it('preserves purchases already dormant before a separate authorised cut', () => {
  const w = world();
  w.level(10n);
  w.qualify(pillar);
  w.buy(main, 'c');
  w.qualify(pillar, 'absent');
  w.buy(main, 'a');
  expect(() => w.cut(main, 'a')).toThrow('APOTHEOSIS_REQUIRED');
  w.complete();
  w.cut(main, 'a');
  expect(w.view(main, 'c')).toMatchObject({ owned: true, reachable: false });
  expect(w.s.currencies.ordinary.refunded).toBe(2n);
});
