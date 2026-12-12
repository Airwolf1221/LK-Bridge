/**
 * I1 (ADR 0094, Part 1): retired descriptions. Pure functions: a sentence, the retired terms and the names the bridge
 * knows in; the mentions of a retired term that are about the subject out.
 *
 * - **A term** matches as whole words, case and accents ignored, a hyphen or a space between its words alike
 *   ("blue-violet", "blue violet"), and a hyphenated compound starting with it ("blonde-haired").
 * - **Attribution reuses arkona_consistency's rule A** (`resolveName`): the mention is the subject's only when the name
 *   governing it is one of the subject's names, never a pronoun and never a name in another clause. A predicative
 *   mention ("Mehrana is blonde", "Mehrana's hair is copper-auburn, not blonde", "Mehrana, with her blonde hair") is
 *   governed by the name before its linking verb (is, was, has, with …); an attributive one ("the blonde Mehrana") by the
 *   name right after it. Between the verb and the term only lower-case words may stand, never "of", "by", a relative
 *   pronoun or a name ("Mehrana is the daughter of a blonde woman" is nobody's).
 * - **Negated** mentions ("copper-auburn, not blonde", "never blonde") are still reported, marked; a sentence that says
 *   the term is retired ("her original blonde design was retired") is a **retirement statement**: skipped on the
 *   authority pages, marked elsewhere.
 */
import { nameKeyOf } from '../packs/naming/namesakes.js';
import {
  resolveName,
  subjectWords,
  type MatchedAs,
  type NameIndex,
  type SubjectWords,
} from '../consistency/extract.js';

/** How a mention reads: a plain statement, a negated one, or a statement that the term is retired. */
export type MentionKind = 'plain' | 'negated' | 'retirement';

export interface TermMatch {
  /** The term as declared. */
  readonly term: string;
  /** The text as written in the sentence. */
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface RetiredMention extends TermMatch {
  readonly kind: MentionKind;
  /** The name governing the mention, as resolved (its key and text). */
  readonly subjectKey: string;
  readonly subjectText: string;
  readonly matchedAs: MatchedAs;
}

/** The words a predicate's subject stands before (is, was, has, with …), lower case. */
export const LINKING_VERBS: readonly string[] = [
  'is',
  'was',
  'are',
  'were',
  'be',
  'been',
  'being',
  'remains',
  'remained',
  'became',
  'becomes',
  'has',
  'had',
  'have',
  'having',
  'with',
  'wears',
  'wore',
  'looks',
  'looked',
  'appears',
  'appeared',
  'seems',
  'seemed',
  'stays',
  'stayed',
  'grew',
  'grows',
];

/** Words passed over between a subject and its linking verb ("Mehrana is said to have …", "was originally drawn as"). */
const AUXILIARIES = new Set([
  ...LINKING_VERBS,
  'said',
  'says',
  'described',
  'depicted',
  'shown',
  'drawn',
  'portrayed',
  'rendered',
  'known',
  'believed',
  'thought',
  'to',
  'as',
  'often',
  'still',
  'also',
  'always',
  'originally',
  'once',
  'usually',
  'typically',
  'naturally',
  'then',
  'now',
  'later',
  'first',
  'not',
  'never',
  'no',
  'longer',
]);

/** Words that may not stand between a linking verb and the term: someone else's relation, or a new clause. */
const BARRIERS = new Set([
  'of',
  'by',
  'for',
  'to',
  'from',
  'like',
  'unlike',
  'who',
  'whose',
  'whom',
  'which',
  'that',
  'when',
  'after',
  'before',
  'while',
  'until',
  'because',
  'whereas',
  'than',
]);

/** Negation right before the term (within three words): "not", "never", "no longer", "rather than", "instead of", "n't". */
const NEGATION =
  /(?:\b(?:not|never|nor|neither|no\s+longer|rather\s+than|instead\s+of|without)\b|n['’]t\b)(?:\s+[\p{L}'’-]+){0,2}[\s,]*$/iu;

/** The words of a retirement statement ("retired", "replaced", "superseded", "no longer", "formerly", "original design"). */
export const RETIREMENT_WORDS =
  /\b(?:retired|retiring|retire|replaced|replaces|superseded|supersedes|obsolete|abandoned|discarded|deprecated|no\s+longer|formerly|previously|originally|earlier\s+design|original\s+design|old\s+design|first\s+design|former\s+design|was\s+changed|changed\s+to|redesign(?:ed)?)\b/iu;

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}+/gu, '');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** I1.1: the patterns made so far, by term (a sweep asks for the same few names thousands of times). */
const PATTERNS = new Map<string, RegExp | null>();
const PATTERNS_MAX = 5_000;

/** A term's pattern: its words, a hyphen or white space between them, standing whole (a hyphenated compound counts). */
export function termPattern(term: string): RegExp | null {
  const hit = PATTERNS.get(term);
  if (hit !== undefined) return hit;
  const words = fold(term)
    .split(/[\s\p{Pd}]+/u)
    .map((w) => w.trim())
    .filter((w) => w !== '');
  const re =
    words.length === 0
      ? null
      : new RegExp(
          `(?<![\\p{L}\\p{N}])${words.map(escapeRe).join('[\\s\\p{Pd}]+')}(?![\\p{L}\\p{N}])`,
          'giu',
        );
  if (PATTERNS.size >= PATTERNS_MAX) PATTERNS.clear();
  PATTERNS.set(term, re);
  return re;
}

/** I1.1: each non-ASCII character's folding, once (an ASCII character folds to itself). */
const FOLDS = new Map<string, string>();

/** A sentence folded (accents removed), with each folded code unit's offset in the sentence as written. */
export interface Folded {
  readonly flat: string;
  /** The source offset of each code unit of `flat`, and the sentence's length after the last. */
  readonly at: readonly number[];
}

/**
 * The sentence folded (accents removed), with each folded code unit's source offset: folding never moves a match's
 * place in the sentence as written.
 */
export function folded(sentence: string): Folded {
  // I1.1: plain ASCII (most of the prose) folds to itself, one code unit for one.
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(sentence)) {
    const at = new Array<number>(sentence.length + 1);
    for (let i = 0; i <= sentence.length; i++) at[i] = i;
    return { flat: sentence, at };
  }
  let flat = '';
  const at: number[] = [];
  let i = 0;
  for (const c of sentence) {
    let f: string;
    if (c.charCodeAt(0) < 0x80) f = c;
    else {
      let m = FOLDS.get(c);
      if (m === undefined) {
        m = fold(c) || c;
        if (FOLDS.size < 10_000) FOLDS.set(c, m);
      }
      f = m;
    }
    for (let k = 0; k < f.length; k++) at.push(i);
    flat += f;
    i += c.length;
  }
  at.push(i);
  return { flat, at };
}

/** I1.1: each term's first word, folded and in lower case, when it is plain ASCII (null: no quick test for it). */
const FIRST_WORDS = new Map<string, string | null>();

/**
 * I1.1: whether any of the terms may match a text, from the text folded and in lower case: false only when no term's
 * first word stands in it. Never false where {@link findTerms} would find one (a quick test before the patterns): a
 * plain-ASCII word matches, case ignored, only letters that fold to it, and the folded text holds those as ASCII.
 */
export function mayHoldTerms(lowerFlat: string, terms: readonly string[]): boolean {
  for (const term of terms) {
    let w = FIRST_WORDS.get(term);
    if (w === undefined) {
      const first =
        fold(term)
          .split(/[\s\p{Pd}]+/u)
          .find((x) => x.trim() !== '')
          ?.trim() ?? '';
      // eslint-disable-next-line no-control-regex
      w = first !== '' && /^[\x00-\x7f]+$/.test(first) ? first.toLowerCase() : null;
      if (FIRST_WORDS.size >= PATTERNS_MAX) FIRST_WORDS.clear();
      FIRST_WORDS.set(term, w);
    }
    if (w === null || lowerFlat.includes(w)) return true;
  }
  return false;
}

/** Every whole match of the terms in a sentence (in order; overlapping matches keep the longer). */
export function findTerms(
  sentence: string,
  terms: readonly string[],
  f: Folded = folded(sentence),
): TermMatch[] {
  const { flat, at } = f;
  const out: TermMatch[] = [];
  for (const term of terms) {
    const re = termPattern(term);
    if (!re) continue;
    for (const m of flat.matchAll(re)) {
      const start = at[m.index]!;
      const last = at[m.index + m[0].length - 1]!;
      const end = last + (sentence.codePointAt(last)! > 0xffff ? 2 : 1);
      out.push({ term, text: sentence.slice(start, end), start, end });
    }
  }
  if (out.length < 2) return out;
  out.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  return out.filter((m, k) => !out.slice(0, k).some((x) => x.start <= m.start && m.start < x.end));
}

/**
 * I1.4 (ADR 0103, part 3): the mentions of a subject's NAMES in a sentence. A retired term matches inside a hyphenated
 * compound ("blonde-haired"); a name never does: "Azar" is not a mention in "Azar-Shahr" or "Azar-Aman" (a place), nor
 * in "Qal-Azar" (a capitalised word joined to it), nor at the start of a longer proper name the world knows ("Azar
 * Kel", a page's name) unless that longer name is itself one of the names sought. A lower-case particle joined before
 * it stands ("al-Azraq"). `longer(word)` gives the known proper names that start with a name's words (folded, lower
 * case, words joined by a space).
 */
export function findNames(
  sentence: string,
  names: readonly string[],
  longer: (firstWord: string) => readonly string[] = () => [],
  own: readonly string[] = [],
  f: Folded = folded(sentence),
): TermMatch[] {
  // The subject's own longer names never count against it ("Azar al-Nafir" is hers, wherever "Azar" is sought).
  const sought = new Set([...names, ...own].map((n) => phraseKey(n)));
  const flatLower = f.flat.toLowerCase();
  return findTerms(sentence, names, f).filter((m) => {
    const after = sentence.slice(m.end);
    if (/^[\p{Pd}]\p{L}/u.test(after)) return false;
    const before = sentence.slice(0, m.start);
    if (/(?:^|[^\p{L}])\p{Lu}[\p{L}'’]*[\p{Pd}]$/u.test(before)) return false;
    const key = phraseKey(m.text);
    const first = key.split(' ')[0] ?? '';
    const startFlat = f.at.indexOf(m.start);
    if (startFlat < 0) return true;
    const rest = phraseKey(flatLower.slice(startFlat, startFlat + 120));
    for (const l of longer(first)) {
      if (l.length <= key.length || sought.has(l) || !l.startsWith(`${key} `)) continue;
      if (rest === l || rest.startsWith(`${l} `)) return false;
    }
    return true;
  });
}

/** A phrase's words folded, in lower case, joined by single spaces (a hyphen counts as a space). */
export function phraseKey(s: string): string {
  return fold(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'’]+/gu, ' ')
    .trim();
}

/** The words of a text, each with where it starts. */
function wordsWithin(text: string): { w: string; at: number }[] {
  return [...text.matchAll(/[\p{L}\p{N}'’-]+/gu)].map((m) => ({ w: m[0], at: m.index }));
}

const lower = (w: string) => w.toLocaleLowerCase('en-GB');
const isCapitalised = (w: string) => /^[\p{Lu}\p{Lt}]/u.test(w);

/**
 * A candidate subject text (what stands before a linking verb or the term) tidied for `resolveName`: the auxiliaries
 * before the verb dropped ("Mehrana is said to" → "Mehrana"), a possessive's noun dropped ("Mehrana's hair" →
 * "Mehrana"), and a relative clause's pronoun dropped ("… Mehrana, whose hair" → "… Mehrana").
 */
export function candidateForms(candidate: string): string[] {
  const forms: string[] = [];
  let c = candidate.replace(/\s+$/u, '');
  // Trailing auxiliaries (lower-case only: a capitalised word may be a name).
  for (;;) {
    const m = /(?:^|\s)([\p{Ll}'’-]+)$/u.exec(c);
    if (!m || !AUXILIARIES.has(lower(m[1]!))) break;
    c = c.slice(0, m.index).replace(/\s+$/u, '');
  }
  forms.push(c);
  // "<Name>'s hair", "<Name>’s eyes and hair".
  const poss = /^(.*?[\p{L}])['’]s?\s+[\p{Ll}\s,-]{1,60}$/u.exec(c);
  if (poss) forms.push(poss[1]!);
  // "<…Name>, whose hair", "<…Name> who".
  const rel = /^(.*?)[\s,]*\b(?:who|whose(?:\s+[\p{Ll}-]+){0,4})$/u.exec(c);
  if (rel && rel[1]!.trim() !== '') forms.push(rel[1]!.replace(/[\s,]+$/u, ''));
  return forms;
}

/**
 * The name governing a mention of a term at `start`–`end` in `sentence`, or null (a pronoun, another clause's name, a
 * name the bridge does not know). `names` is the whole name index (so another character's name is recognised as such).
 */
export function governingName(
  sentence: string,
  start: number,
  end: number,
  names: NameIndex,
  words: SubjectWords = DEFAULT_WORDS,
): { readonly key: string; readonly text: string; readonly as: MatchedAs } | null {
  // Attributive: "the blonde Mehrana", "blonde-haired Mehrana al-Khalid": a name right after the term.
  const after = sentence.slice(end);
  const att = /^(?:[\p{Pd}][\p{L}]+)?\s+((?:[\p{Lu}\p{Lt}][\p{L}'’-]*(?:\s+|$)){1,6})/u.exec(after);
  if (att) {
    const ws = att[1]!.trim().split(/\s+/u);
    for (let k = ws.length; k >= 1; k--) {
      const text = ws
        .slice(0, k)
        .join(' ')
        .replace(/['’]s$/u, '');
      const key = nameKeyOf(text);
      const as = key === '' ? null : names.lookup(key);
      if (as) return { key, text, as };
    }
  }
  const before = sentence.slice(0, start);
  // A possessive: "Mehrana’s blonde design", "Mehrana’s long, blonde hair".
  const poss = /(?<=[\p{L}])['’]s?\s+((?:[\p{Ll}\p{Pd}]+[\s,]+){0,3})$/u.exec(before);
  if (poss && !wordsWithin(poss[1] ?? '').some((x) => BARRIERS.has(lower(x.w)))) {
    const r = resolveName(before.slice(0, poss.index), names, words);
    if (r) return r;
  }
  // Predicative: the last linking verb before the term, with nothing but lower-case words (no barrier) between.
  const ws = wordsWithin(before);
  for (let k = ws.length - 1; k >= 0; k--) {
    const { w, at } = ws[k]!;
    const between = before.slice(at + w.length);
    if (/[;:!?]/u.test(between) || /\s[-–—]\s/u.test(between)) break;
    const inner = wordsWithin(between);
    if (inner.some((x) => BARRIERS.has(lower(x.w)) || isCapitalised(x.w))) break;
    if (!LINKING_VERBS.includes(lower(w)) || isCapitalised(w)) continue;
    for (const form of candidateForms(before.slice(0, at))) {
      const r = resolveName(form, names, words);
      if (r) return r;
    }
    break;
  }
  // An appositive: "Mehrana, blonde and fierce, rode out" (the text before the term ends at a comma after a name).
  if (/,\s*$/u.test(before)) {
    const r = resolveName(before, names, words);
    if (r) return r;
  }
  return null;
}

const DEFAULT_WORDS = subjectWords();

/** Whether the mention is negated ("not blonde", "never blonde", "copper-auburn rather than blonde"). */
export function isNegated(sentence: string, start: number): boolean {
  return NEGATION.test(sentence.slice(Math.max(0, start - 60), start));
}

/** Whether the sentence states that a term is retired. */
export function isRetirementStatement(sentence: string): boolean {
  return RETIREMENT_WORDS.test(sentence);
}

/**
 * Every mention of the terms in one sentence governed by a name the caller accepts (`accept(key, as)`), with how it
 * reads. A mention is attributed by a name only, never a pronoun, wherever it stands.
 */
export function retiredMentions(
  sentence: string,
  terms: readonly string[],
  names: NameIndex,
  accept: (key: string, as: MatchedAs) => boolean,
  words: SubjectWords = DEFAULT_WORDS,
): RetiredMention[] {
  const out: RetiredMention[] = [];
  const matches = findTerms(sentence, terms);
  if (matches.length === 0) return out;
  const retirement = isRetirementStatement(sentence);
  for (const m of matches) {
    const who = governingName(sentence, m.start, m.end, names, words);
    if (!who || !accept(who.key, who.as)) continue;
    out.push({
      ...m,
      kind: retirement ? 'retirement' : isNegated(sentence, m.start) ? 'negated' : 'plain',
      subjectKey: who.key,
      subjectText: who.text,
      matchedAs: who.as,
    });
  }
  return out;
}

const CLAUSE_NEGATION = /^\s*(?:(?:but|and)\s+)?(?:not|never|nor|no\s+longer|rather\s+than|instead\s+of)\b/iu;

/**
 * C1.1 (ADR 0098): what Remove takes out of a sentence holding a negated retired mention: the negated clause alone when
 * the rest stands as a sentence (", not blonde" from "Her hair is copper-auburn, not blonde."; " rather than blonde"
 * from "copper-auburn rather than blonde"; ", never blonde," from a parenthetical), else the whole sentence ("She was
 * never blonde."). The span `[start, end)` of the sentence.
 */
export function negatedClauseSpan(sentence: string, term: string): { start: number; end: number } {
  const whole = { start: 0, end: sentence.length };
  const at = term === '' ? -1 : sentence.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return whole;
  const end = at + term.length;
  // The clause's end: the next clause mark, or the sentence's closing punctuation.
  const rest = sentence.slice(end);
  const stop = rest.search(/[,;:—–(]|[.!?…]["'”’)]*\s*$/u);
  const clauseEnd = end + (stop < 0 ? rest.length : stop);
  const before = sentence.slice(0, at);
  // A clause opened by a mark: ", not blonde", "; never blonde".
  const mark = Math.max(
    before.lastIndexOf(','),
    before.lastIndexOf(';'),
    before.lastIndexOf('—'),
    before.lastIndexOf('–'),
  );
  if (mark > 0 && CLAUSE_NEGATION.test(before.slice(mark + 1)) && /\p{L}/u.test(before.slice(0, mark)))
    // A parenthetical (", never blonde,") takes its closing comma with it.
    return { start: mark, end: clauseEnd + (sentence[mark] === ',' && sentence[clauseEnd] === ',' ? 1 : 0) };
  // A clause with no mark: "copper-auburn rather than blonde".
  const inline =
    /\s+(?:rather\s+than|instead\s+of|and\s+not|but\s+not|not)(?:\s+[\p{L}'’-]+){0,2}\s*$/iu.exec(before);
  if (
    inline &&
    /\p{L}/u.test(before.slice(0, inline.index)) &&
    !/\b(?:is|was|were|are|be|been)\s*$/iu.test(before.slice(0, inline.index))
  )
    return { start: inline.index, end: clauseEnd };
  return whole;
}

/** The sentence as it reads once Remove took the negated clause out (empty when the whole sentence goes). */
export function withoutNegatedClause(sentence: string, term: string): string {
  const { start, end } = negatedClauseSpan(sentence, term);
  if (start === 0 && end === sentence.length) return '';
  return `${sentence.slice(0, start).replace(/\s+$/u, '')}${sentence.slice(end)}`
    .replace(/\s{2,}/gu, ' ')
    .trim();
}
