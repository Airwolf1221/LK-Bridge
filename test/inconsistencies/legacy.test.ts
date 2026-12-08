/**
 * I1.2 (ADR 0097, part 6): legacy era dates converted through the calendar engine, on the brief's own figures (the
 * scaled oracle: 3A 1 = KCY 124,999), with the canon checks the brief lists.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LEGACY_ERA_MAP, parseEraMap } from '../../src/config/canon-defaults.js';
import {
  canonCheck,
  classifyLegacy,
  convertLegacy,
  findLegacyDates,
  rewriteWith,
} from '../../src/inconsistencies/legacy.js';
import { SCALED } from './scaled-calendar.js';

const MAP = parseEraMap(DEFAULT_LEGACY_ERA_MAP);
const one = (text: string) => {
  const xs = findLegacyDates(text, MAP);
  expect(xs).toHaveLength(1);
  return xs[0]!;
};
const conv = (text: string) => {
  const c = convertLegacy(SCALED, MAP, one(text));
  if (!c.ok || c.ambiguous) throw new Error(JSON.stringify(c));
  return c.converted;
};

describe('legacy era dates: conversion', () => {
  it('3A 1 is KCY 124,999 in the scaled calendar', () => {
    const a3 = SCALED.engine.eras.find((e) => e.abbr === '3A')!;
    expect(SCALED.engine.eraKcyRange(a3)[0]).toBe(124_999);
  });

  it('1E counts backwards from 3A: 1E 300 → 2A 74,700; 1E 160 → 2A 74,840', () => {
    expect(conv('born in 1E 300').text).toBe('2A 74,700');
    expect(conv('in 1E 160').text).toBe('2A 74,840');
  });

  it('keeps a day as written: Highsun 3rd, 1E 160 → Highsun 3rd, 2A 74,840', () => {
    const x = one('He fell on Highsun 3rd, 1E 160, at dusk.');
    expect(x.day).toBe('Highsun 3rd');
    const c = convertLegacy(SCALED, MAP, x);
    expect(c.ok && !c.ambiguous && c.converted.text).toBe('Highsun 3rd, 2A 74,840');
    expect(
      rewriteWith(
        'He fell on Highsun 3rd, 1E 160, at dusk.',
        x,
        (c as unknown as { converted: never }).converted,
      ),
    ).toBe('He fell on Highsun 3rd, 2A 74,840, at dusk.');
  });

  it('2E, 3E and 4E relabel to 3A, 4A and 5A; a range keeps its two ends', () => {
    expect(conv('in 3E 588').text).toBe('4A 588');
    expect(conv('in 3E 48–49').text).toBe('4A 48–49');
    expect(conv('in 4E 231–252').text).toBe('5A 231–252');
    expect(conv('c. 2E 12').text).toBe('c. 3A 12');
  });

  it('a year beyond its age’s length is ambiguous, with the overflow as a candidate (never chosen)', () => {
    const c = convertLegacy(SCALED, MAP, one('in 3E 1,000'));
    expect(c.ok && c.ambiguous).toBe(true);
    if (!c.ok || !c.ambiguous) return;
    expect(c.candidates[0]).toMatchObject({ text: '4A 1,000', beyondAge: true });
    expect(c.overflow?.era).toBe('5A');
    expect(c.why).toMatch(/does not exist/);
  });

  it('finds no legacy date in current notation, and leaves a date after the calendar begins alone', () => {
    expect(findLegacyDates('Born Camue 44th, 4A 360; the 3rd Legion; 1E', MAP)).toEqual([]);
  });
});

describe('legacy era dates: the canon checks', () => {
  const check = (legacy: string, canon: string) => canonCheck(SCALED, conv(legacy), canon).result;
  it('Shuelat: 1E 13,519 → 2A 61,481, against 2A 68,111: mismatch', () => {
    expect(conv('in 1E 13,519').text).toBe('2A 61,481');
    expect(check('in 1E 13,519', '2A 68,111')).toBe('mismatch');
  });
  it('3E 588 against 4A 424: mismatch', () => expect(check('in 3E 588', '4A 424')).toBe('mismatch'));
  it('3E 48–49 against 4A 94–98: mismatch', () => expect(check('in 3E 48–49', '4A 94–98')).toBe('mismatch'));
  it('4E 231–252 against 4A 90: mismatch', () => expect(check('in 4E 231–252', '4A 90')).toBe('mismatch'));
  it('1E 160 → 2A 74,840 matches the bound Highsun 3rd, 2A 74,840', () =>
    expect(check('in 1E 160', 'Highsun 3rd, 2A 74,840')).toBe('match'));
});

describe('legacy era dates: provenance or claim', () => {
  const kind = (s: string) => classifyLegacy(s, one(s));
  it('a claim says when something happened', () => {
    expect(kind('Shuelat was founded in 1E 13,519 by the river clans.')).toBe('claim');
  });
  it('provenance says where a text came from', () => {
    expect(kind('The archive dated the siege 3E 588, a legacy date not converted.')).toBe('provenance');
    expect(kind('The treaty was signed in 4A 424 (3E 588).')).toBe('provenance');
    expect(kind('It was formerly dated 3E 48–49.')).toBe('provenance');
  });
});
