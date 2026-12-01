import { describe, it, expect } from 'vitest';
import { fixture } from './skills-fixture.js';
import { captureEffects } from '../../../src/progression/core/skill-events.js';
import { emptyEffects, curveB, project } from '../../../src/progression/core/skill-resources.js';
import { skillsV1 } from '../../../src/progression/core/skill-rules.js';
import { SCALE as Q, div, mul, root, smooth, threeFifths } from '../../../src/progression/core/fixed.js';

describe('A4', () => {
  it('uses integer baselines, a supplied distribution and one adulthood award', () => {
    const f = fixture(false, 'elven');
    expect([f.state.pools.hp.max, f.state.pools.ap.max, f.state.pools.sta.max]).toEqual([900n, 0n, 360n]);
    expect(f.state.pools.ap.value).toBe(0n);
    f.send({ type: 'soul.manifest' });
    expect(f.state.pools.ap.value).toBe(180n * Q);
    f.send({ type: 'resource.spend', pool: 'ap', amount: '20' });
    expect(() => f.send({ type: 'soul.manifest' })).toThrow();
    expect(f.state.pools.ap.value).toBe(160n * Q);
    const a = { STR: '10', AGI: '10', END: '0', INT: '0', MND: '0' };
    expect(() => f.send({ type: 'adulthood', allocation: { ...a, STR: '11', AGI: '9' } })).toThrow();
    f.send({ type: 'adulthood', allocation: a });
    f.send({ type: 'race.replace', race: 'human' });
    expect(f.state.stats.STR).toBe(35n);
    expect(() => f.send({ type: 'adulthood', allocation: a })).toThrow();
    expect(() => f.send({ type: 'race.replace', race: 'fixture-b' })).toThrow();
    const b = { STR: '10', AGI: '15', END: '25', INT: '35', MND: '40' };
    expect(() =>
      f.send({ type: 'race.replace', race: 'fixture-b', allocation: { ...b, STR: '9' } }),
    ).toThrow();
    f.send({ type: 'race.replace', race: 'fixture-b', allocation: b });
    expect(f.state.stats.STR).toBe(20n);
  });
  it('reconciles deficits and clamps both ways', () => {
    const f = fixture(),
      fx = emptyEffects();
    f.send({ type: 'resource.spend', pool: 'sta', amount: '100' });
    f.send(captureEffects({ effects: () => ({ ...fx, sta: '50' }) }));
    expect(f.state.pools.sta).toMatchObject({ value: 250n * Q, max: 350n });
    f.send(captureEffects({ effects: () => fx }));
    expect(f.state.pools.sta).toMatchObject({ value: 200n * Q, max: 300n });
    f.send(captureEffects({ effects: () => ({ ...fx, sta: '-250', ap: '200' }) }));
    expect(f.state.pools.sta).toMatchObject({ value: 0n, max: 50n });
    expect(f.state.pools.ap).toMatchObject({ value: 0n, max: 0n });
  });
  it('adds same-target recovery percentages before applying flat rates', () => {
    const f = fixture(true, 'elven'),
      fx = emptyEffects();
    f.send({ type: 'resource.spend', pool: 'sta', amount: '100' });
    for (const [percent, rate] of [
      [['0.1'], 55n],
      [['0.1', '0.1', '0.1'], 65n],
    ] as const) {
      f.send(
        captureEffects({
          effects: () => ({ ...fx, sta: '50', staRate: { percent: [...percent], flat: '0' } }),
        }),
      );
      const a = f.state.pools.sta;
      expect(a.max).toBe(410n);
      expect(project('sta', a, 1000n).value - a.value).toBe((rate * Q) / 10n);
    }
    f.send(captureEffects({ effects: () => ({ ...fx, staRate: { percent: ['-2'], flat: '0.25' } }) }));
    expect(project('sta', f.state.pools.sta, 1000n).value - f.state.pools.sta.value).toBe(Q / 4n);
    f.send({ type: 'activity.set', strenuous: true, casting: false }, 1000n);
    expect(project('sta', f.state.pools.sta, 2000n).value).toBe(f.state.pools.sta.value);
  });
  it('retains the linear division remainder across real re-anchors', () => {
    const f = fixture();
    f.send({ type: 'resource.spend', pool: 'sta', amount: '300' });
    f.send({
      type: 'effects.set',
      effects: { ...emptyEffects(), staRate: { percent: ['-1'], flat: '0.000000000001' } },
    });
    f.send({ type: 'activity.set', casting: false, strenuous: true }, 499n);
    expect(f.state.pools.sta).toMatchObject({ value: 0n, remainder: 499n });
    f.send({ type: 'activity.set', casting: false, strenuous: false }, 500n);
    expect(project('sta', f.state.pools.sta, 1001n)).toMatchObject({ value: 1n, remainder: 0n });
  });
  it.each([
    ['0', 0n],
    ['0.5', Q / 2n],
    ['-0.5', 0n],
  ] as const)('applies flat AP rate %s at E=0 across uneven time slices', (flat, expectedGain) => {
    const run = (times: bigint[]) => {
      const f = fixture(true, 'elven');
      f.send({ type: 'environment.set', environment: { factor: '0', source: 'fixture-zero' } });
      f.send({ type: 'resource.spend', pool: 'ap', amount: '100' });
      f.send({ type: 'effects.set', effects: { ...emptyEffects(), apRate: { percent: ['0.1'], flat } } });
      for (const time of times) {
        f.send({ type: 'time.elapse' }, time);
        expect(project('ap', f.state.pools.ap, time).value).toBe(80n * Q + (expectedGain * time) / 1000n);
      }
      return f.state;
    };
    expect(run([37n, 245n, 809n, 1000n])).toEqual(run([1000n]));
  });
  it('requires interval evidence, labels synthetic E and separates divine recovery', () => {
    const f = fixture(true, 'elven');
    f.send({ type: 'resource.spend', pool: 'ap', amount: '180' });
    expect(() => project('ap', f.state.pools.ap, 1000n)).toThrow('UNKNOWN_ENVIRONMENT');
    expect(project('ap', f.state.pools.ap, 1000n, undefined, { synthetic: true })).toMatchObject({
      value: Q / 10n,
      synthetic: true,
    });
    f.send({ type: 'environment.set', environment: { factor: '0', source: 'fixture-zero' } });
    f.send({ type: 'effects.set', effects: { ...emptyEffects(), apRate: { percent: ['0.1'], flat: '1' } } });
    expect(project('ap', f.state.pools.ap, 1000n).value).toBe(Q);
    f.send({ type: 'environment.set', environment: { synthetic: true } }, 1000n);
    expect(project('ap', f.state.pools.ap, 2000n)).toMatchObject({
      value: (211n * Q) / 100n,
      synthetic: true,
    });
    f.send({ type: 'ascension.begin' }, 2000n);
    f.send({ type: 'ascension.complete' }, 2000n);
    expect(() => project('ap', f.state.pools.ap, 2001n)).toThrow('DIVINE_RECOVERY_UNAVAILABLE');
    expect(project('sta', f.state.pools.sta, 2001n).value).toBe(360n * Q);
  });
  it('pins curve landmarks and fixed-point arithmetic', () => {
    expect([0n, 5n, 25n, 90n, 100n].map((x) => curveB((x * Q) / 100n, skillsV1))).toEqual([
      Q / 10n,
      Q / 10n,
      5n * Q,
      Q / 2n,
      Q / 5n,
    ]);
    expect(smooth(Q / 2n)).toBe(Q / 2n);
    expect(threeFifths(Q / 32n)).toBe(Q / 8n);
    expect(root(3124n, 5n)).toBe(4n);
    expect(div(-1n, 2n * Q)).toBe(-1n);
    expect(mul(Q / 2n, 1n)).toBe(1n);
  });
});
describe('A5', () => {
  const cast = { pool: 'ap', cost: '40', castMs: '1000', cooldown: { ms: '3000' } } as const;
  it('validates before payment, pauses until interruption, keeps the cost', () => {
    const f = fixture(true, 'elven');
    f.send({ type: 'environment.set', environment: { synthetic: true } });
    const start = { type: 'action.initiate', id: 'fixture-a', definition: cast, qualified: true } as const;
    expect(() => f.send({ ...start, qualified: false })).toThrow();
    expect(f.state.pools.ap.value).toBe(180n * Q);
    f.send(start);
    expect(project('ap', f.state.pools.ap, 750n).value).toBe(140n * Q);
    expect(() => f.send({ type: 'action.complete', id: start.id }, 750n)).toThrow();
    f.send({ type: 'action.interrupt', id: start.id }, 750n);
    expect(f.state.actions.cooldowns).toEqual([]);
    expect(f.state.pools.ap.value).toBe(140n * Q);
    expect(project('ap', f.state.pools.ap, 1000n).value).toBeGreaterThan(140n * Q);
    f.send(start, 1000n);
    f.send({ type: 'action.complete', id: start.id }, 2000n);
    expect(f.state.actions.cooldowns).toEqual([{ id: start.id, until: 5000n }]);
    expect(() => f.send(start, 4999n)).toThrow('on cooldown');
    f.send(start, 5000n);
  });
  it.each(['initiation', 'failure'] as const)('honours a %s cooldown', (trigger) => {
    const f = fixture(true);
    const id = 'fixture-b';
    f.send({
      type: 'action.initiate',
      id,
      qualified: true,
      definition: { ...cast, cooldown: { ms: '3000', trigger } },
    });
    f.send({ type: 'action.interrupt', id }, 500n);
    expect(f.state.actions.cooldowns).toEqual([{ id, until: trigger === 'initiation' ? 3000n : 3500n }]);
  });
  it('pays upkeep at its due time and terminates without debt', () => {
    const f = fixture(),
      id = 'fixture-c';
    f.send({
      type: 'action.initiate',
      id,
      qualified: true,
      definition: {
        pool: 'sta',
        cost: '298',
        castMs: '0',
        strenuous: true,
        upkeep: { amount: '1', everyMs: '1000' },
      },
    });
    f.send({ type: 'action.complete', id });
    expect(() => f.send({ type: 'upkeep.due', id }, 999n)).toThrow('upkeep not due');
    expect(() => f.send({ type: 'time.elapse' }, 1001n)).toThrow('outstanding upkeep');
    for (const t of [1000n, 2000n]) f.send({ type: 'upkeep.due', id }, t);
    expect(f.state.pools.sta.value).toBe(0n);
    f.send({ type: 'upkeep.due', id }, 3000n);
    expect(f.state.actions.active).toEqual([]);
    expect(f.state.pools.sta.value).toBe(0n);
    expect(project('sta', f.state.pools.sta, 4000n).value).toBe(5n * Q);
  });
});
