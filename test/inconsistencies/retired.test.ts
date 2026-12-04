/**
 * I1 (ADR 0094, Part 1): the retired-description scanner's attribution (arkona_consistency's rule A), negation and
 * retirement statements, as pure functions.
 */
import { describe, expect, it } from 'vitest';
import { nameKeyOf } from '../../src/packs/naming/namesakes.js';
import type { MatchedAs, NameIndex } from '../../src/consistency/extract.js';
import {
  findTerms,
  governingName,
  isNegated,
  isRetirementStatement,
  retiredMentions,
} from '../../src/inconsistencies/retired.js';

const index = (names: Record<string, MatchedAs>): NameIndex => {
  const m = new Map(Object.entries(names).map(([k, v]) => [nameKeyOf(k), v]));
  return { lookup: (k) => m.get(k) ?? null };
};
const NAMES = index({
  'Mehrana al-Khalid': 'name',
  Mehrana: 'given',
  'Ayla Varesh': 'name',
  Ayla: 'given',
  'Rashad al-Khalid': 'name',
});
const TERMS = ['blonde', 'blue-violet'];
const who = (s: string, term = 'blonde') => {
  const m = findTerms(s, [term])[0];
  if (!m) throw new Error(`no ${term} in ${s}`);
  return governingName(s, m.start, m.end, NAMES)?.text ?? null;
};

describe('findTerms', () => {
  it('matches whole words, case and accents ignored, a hyphen or a space alike, and a hyphenated compound', () => {
    expect(findTerms('Her eyes were Blue Violet.', TERMS).map((m) => m.text)).toEqual(['Blue Violet']);
    expect(findTerms('blue-violet and BLONDE', TERMS).map((m) => m.text)).toEqual(['blue-violet', 'BLONDE']);
    expect(findTerms('a blonde-haired girl', TERMS).map((m) => m.text)).toEqual(['blonde']);
    expect(findTerms('blondes and blonded', TERMS)).toEqual([]);
    expect(findTerms('Hélène is blondé', ['blonde']).map((m) => m.text)).toEqual(['blondé']);
  });
});

describe('governingName (rule A on a description)', () => {
  it('predicative: the name before the linking verb', () => {
    expect(who('Mehrana is blonde.')).toBe('Mehrana');
    expect(who('Mehrana al-Khalid has long blonde hair.')).toBe('Mehrana al-Khalid');
    expect(who('Mehrana is said to have blonde hair.')).toBe('Mehrana');
    expect(who('Mehrana was originally drawn as blonde.')).toBe('Mehrana');
    expect(who('Mehrana’s hair is copper-auburn, not blonde.')).toBe('Mehrana');
    expect(who('Mehrana, with her blonde hair, rode north.')).toBe('Mehrana');
    expect(who('The Ulkun revere Mehrana, whose hair is blonde.')).toBe('Mehrana');
    expect(who('Arslan said that Mehrana is blonde.')).toBe('Mehrana');
  });

  it('attributive: the name right after the term', () => {
    expect(who('The blonde Mehrana rode north.')).toBe('Mehrana');
    expect(who('Blonde-haired Ayla Varesh laughed.')).toBe('Ayla Varesh');
  });

  it('an appositive', () => {
    expect(who('Mehrana, blonde and fierce, rode out.')).toBe('Mehrana');
  });

  it('never a pronoun, another clause’s name, or someone else’s relation', () => {
    expect(who('Her hair is blonde.')).toBeNull();
    expect(who('She is blonde.')).toBeNull();
    expect(who('Mehrana is the daughter of a blonde woman.')).toBeNull();
    expect(who('Mehrana met a blonde girl.')).toBeNull();
    expect(who('Mehrana met Ayla, who is blonde.')).toBe('Ayla');
    expect(who('Ayla, who rode with Mehrana, is blonde.')).toBe('Ayla');
    expect(who('Mehrana is like Ayla, blonde and tall.')).toBeNull();
    expect(who('When Mehrana arrived; the blonde guard bowed.')).toBeNull();
  });
});

describe('negation and retirement statements', () => {
  it('marks a negated mention', () => {
    const s = 'Mehrana’s hair is copper-auburn, not blonde.';
    expect(isNegated(s, s.indexOf('blonde'))).toBe(true);
    expect(isNegated('Mehrana is never blonde.', 'Mehrana is never blonde.'.indexOf('blonde'))).toBe(true);
    expect(isNegated('Mehrana is blonde.', 11)).toBe(false);
  });

  it('recognises a statement that the term is retired', () => {
    expect(isRetirementStatement('Mehrana’s original blonde design is retired.')).toBe(true);
    expect(isRetirementStatement('Mehrana was formerly blonde.')).toBe(true);
    expect(isRetirementStatement('Mehrana is blonde.')).toBe(false);
  });

  it('retiredMentions: only the subject’s, each with how it reads', () => {
    const mine = (k: string) => k === nameKeyOf('Mehrana') || k === nameKeyOf('Mehrana al-Khalid');
    expect(retiredMentions('Mehrana is blonde.', TERMS, NAMES, mine)).toMatchObject([
      { term: 'blonde', kind: 'plain', subjectText: 'Mehrana' },
    ]);
    expect(
      retiredMentions('Mehrana’s eyes are amber, never blue-violet.', TERMS, NAMES, mine),
    ).toMatchObject([{ term: 'blue-violet', kind: 'negated' }]);
    expect(retiredMentions('Mehrana’s blonde design was retired.', TERMS, NAMES, mine)).toMatchObject([
      { kind: 'retirement' },
    ]);
    expect(retiredMentions('Ayla is blonde.', TERMS, NAMES, mine)).toEqual([]);
  });
});
