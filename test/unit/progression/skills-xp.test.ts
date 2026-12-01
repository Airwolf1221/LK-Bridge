import { describe, expect, it } from 'vitest';
import { awardAmount, interval } from '../../../src/progression/core/skill-xp.js';
import { skillsV1 } from '../../../src/progression/core/skill-rules.js';
import { fixture } from './skills-fixture.js';

describe('A2', () => {
  it('uses exact interval costs and one half-up award rounding', () => {
    expect(interval(10n, 'mortal', skillsV1)).toBe(400n);
    expect([1n, 120n, 499n].map((l) => interval(l, 'divine', skillsV1))).toEqual([3075n, 58074n, 673488346n]);
    expect(awardAmount('25', '0.75', '0.1')).toBe(21n);
    expect(awardAmount('0.5', '1', '0')).toBe(1n);
    expect(awardAmount('0.499999999999999999999', '1', '0')).toBe(0n);
    for (const bad of ['-1', 'NaN', 'Infinity', '-Infinity']) {
      expect(() => awardAmount(bad, '1', '0')).toThrow();
      expect(() => awardAmount('1', bad, '0')).toThrow();
      expect(() => awardAmount('1', '1', bad)).toThrow();
    }
  });
  it('crosses all intervening intervals', () => {
    const f = fixture();
    f.level(10n);
    const before = f.state.currencies.ordinary.earned;
    f.xp(100000n);
    expect(f.state.xp).toEqual({ level: 57n, regime: 'mortal', p: { n: 4449n, d: 4489n } });
    expect(f.state.currencies.ordinary.earned - before).toBe(57n);
    expect(f.state.currencies.ordinary.history.slice(-47).map((h) => h.level)).toEqual(
      Array.from({ length: 47 }, (_, i) => BigInt(i + 11)),
    );
  });
  it('preserves normalised progress at ascension, including subsequent spending', () => {
    const f = fixture(true);
    f.level(120n);
    f.xp(10140n);
    const before = f.state;
    f.send({ type: 'ascension.begin' });
    expect(f.state.xp).toEqual({ level: 120n, regime: 'divine', p: { n: 3n, d: 5n } });
    expect(f.state.currencies).toEqual(before.currencies);
    expect(f.xp(23230n).xp).toEqual({ level: 121n, regime: 'divine', p: { n: 1n, d: 148815n } });
    expect(() => f.send({ type: 'ascension.reverse' })).toThrow('UNSUPPORTED');
  });
  it('clips at each current cap without a bank', () => {
    const f = fixture();
    f.level(99n);
    f.xp(100000n);
    expect(f.state.awards.at(-1)?.discarded).toEqual({ n: 88119n, d: 1n });
    f.xp(75n);
    expect(f.state.awards.at(-1)?.discarded.n).toBe(75n);
    f.send({ type: 'soul.manifest' });
    expect(f.state.xp).toEqual({ level: 100n, regime: 'mortal', p: { n: 0n, d: 1n } });
    f.level(250n);
    f.xp(8n);
    f.send({ type: 'ascension.begin' });
    expect(f.state.xp).toEqual({ level: 250n, regime: 'divine', p: { n: 0n, d: 1n } });
    f.level(500n);
    f.xp(9n);
    expect(f.state.awards.at(-1)?.discarded.n).toBe(9n);
    expect(f.state.xp.p.n).toBe(0n);
  });
  it.each([
    [420n, 100n],
    [500n, 150n],
  ])('reconciles tranches once at %s', (level, points) => {
    const f = fixture(true);
    f.send({ type: 'ascension.begin' });
    f.level(level);
    expect(f.state.currencies.divine.earned).toBe(0n);
    f.send({ type: 'ascension.complete' });
    expect(f.state.currencies.divine.earned).toBe(points);
    expect(() => f.send({ type: 'ascension.complete' })).toThrow();
    f.level(500n);
    expect(f.state.currencies.divine.earned).toBe(150n);
  });
});

describe('A3', () => {
  it('credits independent balances and choice eligibility at each boundary', () => {
    const f = fixture(true);
    f.send({ type: 'ascension.begin' });
    f.send({ type: 'ascension.complete' });
    for (const [level, ordinary, racial, ascendant, divine, choices] of [
      [1n, 3n, 1n, 0n, 50n, 0n],
      [10n, 12n, 2n, 0n, 50n, 0n],
      [25n, 32n, 3n, 0n, 50n, 0n],
      [50n, 62n, 6n, 4n, 50n, 1n],
      [100n, 122n, 11n, 8n, 50n, 1n],
      [200n, 242n, 21n, 16n, 50n, 2n],
      [250n, 302n, 26n, 24n, 50n, 2n],
      [400n, 482n, 41n, 24n, 100n, 2n],
      [500n, 602n, 51n, 24n, 150n, 2n],
    ] as const) {
      f.level(level);
      expect(Object.values(f.state.currencies).map((c) => c.unspent)).toEqual([
        ordinary,
        racial,
        ascendant,
        divine,
      ]);
      expect(Object.values(f.state.currencies).every((c) => c.spent === 0n && c.refunded === 0n)).toBe(true);
      expect(f.state.treeChoices).toBe(choices);
    }
  });
  it('audits spends and refunds without borrowing, over-refunding or divesting permanent points', () => {
    const f = fixture();
    const currency = 'ordinary';
    f.send({ type: 'currency.spend', currency, amount: '3' });
    expect(() => f.send({ type: 'currency.spend', currency, amount: '1' })).toThrow();
    f.send({ type: 'currency.refund', currency, amount: '2' });
    expect(() => f.send({ type: 'currency.refund', currency, amount: '2' })).toThrow();
    expect(() => f.send({ type: 'currency.spend', currency: 'racial', amount: '-1' })).toThrow();
    expect(() => f.send({ type: 'currency.refund', currency: 'divine', amount: '1' })).toThrow('UNSUPPORTED');
    const a = f.state.currencies.ordinary;
    expect([a.earned, a.spent, a.refunded, a.unspent]).toEqual([3n, 3n, 2n, 2n]);
    expect(a.history.map((h) => [h.kind, h.amount])).toEqual([
      ['earned', 3n],
      ['spent', 3n],
      ['refunded', 2n],
    ]);
  });
});
