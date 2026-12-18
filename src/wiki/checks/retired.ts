/**
 * W7a.4 (ADR 0145, decision 5, gap 1): retired descriptions. The owner declared some descriptions retired (“blonde” for
 * a subject who is not); the declarations came into the wiki's `retired_descriptions` table with the import, and this is
 * the check that reads them, in `checkProse` (finding kind `prose`).
 *
 * Ported from the old inconsistencies engine (`src/inconsistencies/retired.ts`, I1, ADR 0094), on the wiki's own tokens:
 *
 * - **A term** matches as whole words, case and accents ignored, a hyphen or a space between its words alike
 *   (“blue-violet”, “blue violet”), and a hyphenated compound starting with it (“blonde-haired”).
 * - **Attribution** is by a reference to the subject (a mention, or a name the dictionary resolves), never a pronoun:
 *   attributive (“the blonde Mehrana”), possessive (“Mehrana’s long, blonde hair”), appositive (“Mehrana, blonde and
 *   fierce”) or predicative (“Mehrana is blonde”, “Mehrana’s hair is copper-auburn, not blonde”): the reference before a
 *   linking verb, with no other reference, no barrier word (“of”, “by”, a relative pronoun …) and no clause mark between.
 * - **Negated** mentions (“not blonde”) are still reported, marked; a sentence that says the term is retired (“her
 *   original blonde design was retired”) is a **retirement statement**: skipped on the subject's own pages, marked
 *   elsewhere.
 */
import type { WikiStore } from '../store.js';
import { NameDictionary, normName } from './names.js';

/** The tokens this check reads (the prose check's own, before vocabulary values are put in). */
export type RetiredTok =
  | { readonly t: 'word'; readonly text: string; readonly norm: string; readonly poss?: boolean }
  | { readonly t: 'ref'; readonly entity: number; readonly words: string; readonly poss?: boolean }
  | { readonly t: 'gap'; readonly p: string }
  | { readonly t: 'date' | 'vocab' };

/** One active declaration, resolved to its subject's entities (the person and each of its lives). */
export interface Declaration {
  readonly id: string;
  readonly subject: number;
  readonly selves: ReadonlySet<number>;
  /** Each term with its words normalised (`normName`). */
  readonly terms: readonly { readonly term: string; readonly norm: string }[];
  readonly replacement: string | null;
  readonly explanation: string | null;
}

/** A retired term found in a sentence, said of the declaration's subject. */
export interface RetiredMention {
  readonly declaration: Declaration;
  readonly term: string;
  /** The words as written. */
  readonly written: string;
  readonly kind: 'plain' | 'negated' | 'retirement';
}

/** The words that link a subject to a description (is, was, has, with, wears …). */
const LINKING = new Set(
  'is was are were be been being remains remained became becomes has had have having with wears wore looks looked appears appeared seems seemed stays stayed grew grows'.split(
    ' ',
  ),
);
/** Words passed over between a subject and its linking verb (“Mehrana is said to have …”, “was originally drawn as”). */
const AUXILIARIES = new Set([
  ...LINKING,
  ...'said says described depicted shown drawn portrayed rendered known believed thought to as often still also always originally once usually typically naturally then now later first not never no longer'.split(
    ' ',
  ),
]);
/** Words that may not stand between a linking verb and the term: someone else's relation, or a new clause. */
const BARRIERS = new Set(
  'of by for to from like unlike who whose whom which that when after before while until because whereas than'.split(
    ' ',
  ),
);
/** Punctuation that ends the stretch a predicate is read over (a comma does not: “copper-auburn, not blonde”). */
const STOPS = new Set([';', ':', '(', ')', '[', ']', '—', '–', '"', '“', '”', '«', '»', '']);
/** Words that deny the term right after them (“not blonde”, “never blonde”, “rather than blonde”, “no longer”). */
const DENIALS = new Set(
  'not never nor neither without rather instead isnt wasnt werent arent hasnt hadnt havent didnt doesnt dont cannot'.split(
    ' ',
  ),
);

/** The words of a retirement statement (“retired”, “replaced”, “superseded”, “no longer”, “formerly”, “original design”). */
export const RETIREMENT_WORDS =
  /\b(?:retired|retiring|retire|replaced|replaces|superseded|supersedes|obsolete|abandoned|discarded|deprecated|no\s+longer|formerly|previously|originally|earlier\s+design|original\s+design|old\s+design|first\s+design|former\s+design|was\s+changed|changed\s+to|redesign(?:ed)?)\b/iu;

/**
 * The wiki's active declarations, each resolved to its subject: the entity the import recorded, else the one entity its
 * subject's name (or one of its aliases) resolves to. One that resolves to none, or to several, is not checked.
 */
export function declarationsOf(store: WikiStore, wikiId: number, dict?: NameDictionary): Declaration[] {
  const rows = store.db
    .prepare<
      [number],
      {
        source_id: string;
        subject: string;
        entity_id: number | null;
        terms: string;
        aliases: string;
        replacement_term: string | null;
        explanation: string | null;
      }
    >(
      `SELECT source_id, subject, entity_id, terms, aliases, replacement_term, explanation
         FROM retired_descriptions WHERE wiki_id = ? AND active = 1 ORDER BY id`,
    )
    .all(wikiId);
  if (!rows.length) return [];
  const names = dict ?? new NameDictionary(store.db, wikiId);
  const out: Declaration[] = [];
  for (const r of rows) {
    let subject: number | null = null;
    if (r.entity_id !== null) {
      const e = store.db
        .prepare<[number], { id: number; deleted: number }>('SELECT id, deleted FROM entities WHERE id = ?')
        .get(r.entity_id);
      subject = e && !e.deleted ? e.id : null;
    }
    if (subject === null)
      for (const n of [r.subject, ...parse(r.aliases)]) {
        const ids = [...new Set(names.lookup(n).map((h) => h.id))];
        if (ids.length === 1) {
          subject = ids[0]!;
          break;
        }
      }
    if (subject === null) continue;
    const terms = parse(r.terms)
      .map((term) => ({ term, norm: normName(term) }))
      .filter((t) => t.norm !== '');
    if (!terms.length) continue;
    out.push({
      id: r.source_id,
      subject,
      selves: new Set(selvesOf(store, subject)),
      terms,
      replacement: r.replacement_term || null,
      explanation: r.explanation || null,
    });
  }
  return out;
}

/** The retired terms said of their subjects in one sentence's tokens. `own`: the entity whose page holds the sentence. */
export function retiredIn(
  toks: readonly RetiredTok[],
  sentence: string,
  declarations: readonly Declaration[],
  own: ReadonlySet<number>,
): RetiredMention[] {
  const out: RetiredMention[] = [];
  if (!declarations.length || !toks.some((x) => x.t === 'ref')) return out;
  const retirement = RETIREMENT_WORDS.test(sentence);
  for (const d of declarations)
    for (const { term, norm } of d.terms)
      for (const [at, end] of spansOf(toks, norm)) {
        const who = governing(toks, at, end);
        if (who === null || !d.selves.has(who)) continue;
        // The subject's own pages saying a term is retired are what the declaration rests on.
        if (retirement && [...d.selves].some((s) => own.has(s))) continue;
        const written = toks
          .slice(at, end)
          .map((x) => (x.t === 'word' ? x.text : ''))
          .join(' ');
        out.push({
          declaration: d,
          term,
          written,
          kind: retirement ? 'retirement' : denied(toks, at) ? 'negated' : 'plain',
        });
      }
  return out;
}

/** Where the term's words stand: [first token, after the last). A hyphenated compound starting with it counts. */
function spansOf(toks: readonly RetiredTok[], norm: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.t !== 'word') continue;
    if (t.norm === norm || (/[-‐]/u.test(t.text) && t.norm.startsWith(`${norm} `))) {
      out.push([i, i + 1]);
      continue;
    }
    if (!norm.startsWith(`${t.norm} `)) continue;
    let joined = t.norm;
    for (let j = i + 1; j < toks.length; j++) {
      const u = toks[j]!;
      if (u.t !== 'word') break;
      joined = `${joined} ${u.norm}`;
      if (joined === norm) {
        out.push([i, j + 1]);
        break;
      }
      if (!norm.startsWith(`${joined} `)) break;
    }
  }
  return out;
}

const isRef = (x: RetiredTok | undefined): x is Extract<RetiredTok, { t: 'ref' }> => x?.t === 'ref';
const plainWord = (x: RetiredTok | undefined): x is Extract<RetiredTok, { t: 'word' }> =>
  x?.t === 'word' && !/^[\p{Lu}\p{Lt}]/u.test(x.text);

/** The entity a description at tokens [at, end) is said of, or null. */
function governing(toks: readonly RetiredTok[], at: number, end: number): number | null {
  // Attributive: “the blonde Mehrana”.
  const next = toks[end];
  if (isRef(next)) return next.entity;
  // Possessive: “Mehrana’s blonde hair”, “Mehrana’s long, blonde hair” (a few plain words between, no barrier).
  for (let k = at - 1, words = 0; k >= 0 && words <= 3; k--) {
    const t = toks[k]!;
    if (isRef(t)) {
      if (t.poss) return t.entity;
      break;
    }
    if (t.t === 'gap' && t.p === ',') continue;
    if (!plainWord(t) || BARRIERS.has(t.norm) || LINKING.has(t.norm)) break;
    words++;
  }
  // Appositive: “Mehrana, blonde and fierce, rode out”.
  if (toks[at - 1]?.t === 'gap' && (toks[at - 1] as { p: string }).p === ',' && isRef(toks[at - 2]))
    return (toks[at - 2] as { entity: number }).entity;
  // Predicative: the last linking verb before the term, with nothing but plain words (no barrier) between.
  for (let k = at - 1; k >= 0; k--) {
    const t = toks[k]!;
    if (t.t === 'gap') {
      if (STOPS.has(t.p)) return null;
      continue;
    }
    if (t.t !== 'word' || !plainWord(t) || BARRIERS.has(t.norm)) return null;
    if (!LINKING.has(t.norm)) continue;
    // The subject: auxiliaries passed over (“is said to have”), then a reference, or a possessive and its noun
    // (“Mehrana’s hair is”), or a reference and a relative pronoun (“Mehrana, whose hair”).
    let j = k - 1;
    while (j >= 0 && plainWord(toks[j]) && AUXILIARIES.has((toks[j] as { norm: string }).norm)) j--;
    const s = toks[j];
    if (isRef(s)) return s.poss ? null : s.entity;
    for (let m = j, words = 0; m >= 0 && words <= 4; m--) {
      const u = toks[m]!;
      if (isRef(u)) {
        if (u.poss) return u.entity;
        // “Mehrana, whose hair is blonde”: the relative pronoun right after the reference.
        const after = toks.slice(m + 1, j + 1).filter((x) => !(x.t === 'gap' && x.p === ','));
        const first = after[0];
        return first?.t === 'word' && (first.norm === 'whose' || first.norm === 'who') ? u.entity : null;
      }
      if (u.t === 'gap' && u.p === ',') continue;
      if (!plainWord(u)) break;
      words++;
    }
    return null;
  }
  return null;
}

/** Whether a denial stands within the three words before the term. */
function denied(toks: readonly RetiredTok[], at: number): boolean {
  for (let k = at - 1, n = 0; k >= 0 && n < 3; k--) {
    const t = toks[k]!;
    if (t.t === 'gap') {
      if (t.p === ',') continue;
      break;
    }
    if (t.t !== 'word') break;
    if (DENIALS.has(t.norm) || (t.norm === 'longer' && (toks[k - 1] as { norm?: string })?.norm === 'no'))
      return true;
    n++;
  }
  return false;
}

function parse(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  } catch {
    return [];
  }
}

/** A person and its lives. */
function selvesOf(store: WikiStore, id: number): number[] {
  const e = store.entity(id);
  const person = e.person_id ?? id;
  return [
    person,
    ...store.db
      .prepare<[number], { id: number }>('SELECT id FROM entities WHERE person_id = ? AND deleted = 0')
      .all(person)
      .map((r) => r.id),
  ];
}
