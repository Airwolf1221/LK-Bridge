/**
 * I1.4 (ADR 0103): the limits the inconsistency tools and the dashboard share, and the text shapes they check. One
 * place, so the tool and the pane can never disagree again (a 400-character replacement the tool took and the pane,
 * validating 300, could never edit or disable).
 */

/** A retired term (as the agents' tool and the dashboard both take it). */
export const RETIRED_TERM_MAX_CHARS = 120;
/** A drop-in replacement term: a name-like phrase that can stand where the retired term stood. */
export const REPLACEMENT_TERM_MAX_CHARS = 80;
/** At most this many words in a replacement term (a longer phrase is an explanation). */
export const REPLACEMENT_TERM_MAX_WORDS = 4;
/** What replaced the terms, for people and agents. */
export const EXPLANATION_MAX_CHARS = 1000;
/** I1.4 (part 11): a question for the owner is one sentence of at most this many characters. */
export const QUESTION_MAX_CHARS = 200;
/** I1.4 (part 11): a question's or a proposal's background, shown in small text. */
export const CONTEXT_MAX_CHARS = 300;
/** I1.4 (part 11): a side's label (unchanged since I1.3). */
export const SIDE_LABEL_MAX_CHARS = 80;
/** I1.4 (part 11): a clean-up proposal's one-sentence summary. */
export const SUMMARY_MAX_CHARS = 200;

const words = (s: string) =>
  s
    .trim()
    .split(/\s+/u)
    .filter((w) => w !== '').length;

/** Sentence punctuation: a full stop, comma, semicolon, colon, ! ? or …, or a bracket. */
const SENTENCE_MARKS = /[.,;:!?…()]/u;

/**
 * Whether a value is a short name-like phrase that can stand where a term stood: at most four words, no sentence
 * punctuation, at most 80 characters ("Mehrana al-Azraq", "Qishen", "copper-auburn"). Migration 5770 applies the same rule.
 */
export function isDropIn(v: string): boolean {
  const t = v.trim();
  return (
    t !== '' &&
    t.length <= REPLACEMENT_TERM_MAX_CHARS &&
    words(t) <= REPLACEMENT_TERM_MAX_WORDS &&
    !SENTENCE_MARKS.test(t) &&
    !/\n/u.test(t)
  );
}

/**
 * I1.4 (part 3): whether a name or alias value reads as a sentence: more than six words, or sentence punctuation (a full
 * stop ending a word of four letters or more, a semicolon, a colon, ! or ?, or a spaced dash between clauses). "Not
 * applicable – Kulu Menkhet is an indivisible sacred divine name" is no name; "Mehrana al-Khalid II" and "St. Ives" are.
 */
export function readsAsSentence(v: string): boolean {
  const t = v.trim();
  if (words(t) > 6) return true;
  if (/[;:!?]/u.test(t)) return true;
  if (/\s[–—-]\s/u.test(t)) return true;
  // A full stop after a word of four letters or more ("…divine name."), never an initial or "St.", "Jr.".
  return /\p{L}{4,}\.(?:\s|$)/u.test(t);
}

/** I1.4 (part 3): "Not applicable", "Not applicable – …", "not applicable." and the like: never a name. */
export const NOT_APPLICABLE = /^not\s+applicable\b/iu;

/** The number of sentences a text holds (a question must be one). */
export function sentenceCount(s: string): number {
  const t = s.trim();
  if (t === '') return 0;
  return t.split(/(?<=[.!?])\s+(?=[\p{Lu}\p{N}“"'‘(])/u).filter((x) => x.trim() !== '').length;
}
