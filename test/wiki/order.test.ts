/**
 * W1 (ADR 0104 decision 6): block order by fractional keys. A key can always be made between two others, without
 * changing either, and long runs stay short.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { between, isOrderKey, OrderKeyError, spread } from '../../src/wiki/order.js';

describe('fractional order keys', () => {
  it('makes a key strictly between any two, and at either end', () => {
    const a = between(null, null);
    const b = between(a, null);
    const c = between(null, a);
    expect(c < a && a < b).toBe(true);
    const m = between(a, b);
    expect(a < m && m < b).toBe(true);
    for (const k of [a, b, c, m]) expect(isOrderKey(k)).toBe(true);
  });

  it('inserting again and again between the same two keys never runs out (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 200 }), (sides) => {
        let lo: string | null = null;
        let hi: string | null = null;
        for (const left of sides) {
          const k = between(lo, hi);
          expect(isOrderKey(k)).toBe(true);
          if (lo !== null) expect(k > lo).toBe(true);
          if (hi !== null) expect(k < hi).toBe(true);
          if (left) hi = k;
          else lo = k;
        }
      }),
    );
  });

  it('spreads a long run with short keys, in order', () => {
    const keys = spread(null, null, 10_000);
    expect(keys).toHaveLength(10_000);
    for (let i = 1; i < keys.length; i++) expect(keys[i - 1]! < keys[i]!).toBe(true);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(5);
    const inside = spread(keys[10]!, keys[11]!, 500);
    expect(inside[0]! > keys[10]! && inside[499]! < keys[11]!).toBe(true);
  });

  it('refuses keys out of order or malformed', () => {
    expect(() => between('b', 'a')).toThrow(OrderKeyError);
    expect(() => between('a0', null)).toThrow(OrderKeyError);
  });
});
