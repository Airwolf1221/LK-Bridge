/**
 * I1.2 (ADR 0096): the text helpers the inconsistencies and the clean-up share.
 *
 * - `normHash`: a passage's text, normalised (case, accents, punctuation and white space folded), hashed. A decision
 *   keyed by it survives the passage moving or being re-ided, and lapses only when the words change.
 * - `matchKey`: the keys a decision is matched by (`rd:<declaration>:<term>:h:<hash>`, `ir:<subject>:<aspect>:h:<hash>`).
 * - `wordsOf`: how many words a text has (the clean-up's small-edit limit).
 */
import { createHash } from 'node:crypto';
import { textKey } from '../packs/engine/text.js';

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');

/** A text folded for comparison: case, accents, punctuation and white space. */
export function normText(s: string): string {
  return textKey(s)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/['’ʻ`]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The normalised text's hash (16 hex digits). */
export const normHash = (s: string): string => sha1(normText(s)).slice(0, 16);

/** The key a decision on a retired-description finding is matched by, whatever the passage's id. */
export const retiredMatchKey = (declarationId: string, term: string, text: string): string =>
  `rd:${declarationId}:${textKey(term)}:h:${normHash(text)}`;

/** The key a decision on an agent's report is matched by, per losing passage. */
export const reportMatchKey = (subjectKey: string, aspect: string, text: string): string =>
  `ir:${subjectKey}:${textKey(aspect)}:h:${normHash(text)}`;

/** How many words a text has. */
export const wordsOf = (s: string): number => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

export const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim();
export const clip = (s: string, n = 400): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
