/**
 * W2b.2 (ADR 0110): a relationship page's copy of its participants' identity (Naming Culture, Family / Surname, Personal
 * / Given Name), compared with each participant's own value. Refined from W2b.1 by the 20 lines of the scratch import of
 * 13 December 2026:
 *
 * - **Placeholders.** A copy is a placeholder only when it carries nothing else: “Not applicable”, “shared relationship”
 *   and the like are dropped, and whatever is left (“Joint relationship — Nadira is Akashan Wishmaker; …”, “Not
 *   applicable - shared relationship (Murad: Menkheti)”) is compared.
 * - **Attribution.** The copy is split on “;”. A part naming a participant (by any of their names, or their given name)
 *   counts only for that participant; a part naming nobody counts for every participant.
 * - **Wording.** A participant's value and a part agree when either contains the other (whole words, case ignored) once
 *   bracketed notes are dropped. No stemming: “Moon Elf” against “Moon Elven” stays listed.
 * - **Not compared is not disagreement.** A copy on a relationship with no resolved participant, or none with a value of
 *   their own, is listed apart.
 */

/** Phrases that say nothing about a participant (a copy made only of these is a placeholder). */
const PLACEHOLDER_PHRASES =
  /\b(?:not applicable|not established|n\/a|none|shared(?: relationship| between(?: (?:both|the participants|them))?| by both)?|joint(?:ly)?(?: relationship| owned| held| shared)?|see (?:each|the|both)?\s*participants?|varies|various|per participant)\b/giu;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase();
/** Bracketed notes dropped (“Nakai (historical)” → “Nakai”). */
const dropNotes = (s: string) => norm(s.replace(/\s*[([{][^()[\]{}]*[)\]}]/gu, ' '));
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);
/** `needle` appears in `hay` as whole words. */
const within = (hay: string, needle: string) =>
  needle !== '' && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(needle)}($|[^\\p{L}\\p{N}])`, 'u').test(hay);

export interface CopyParticipant {
  readonly participant: string;
  /** Every name the participant goes by (display name, aliases) and their given name. */
  readonly names: readonly string[];
  /** The participant's own values of the property (their lives' included). */
  readonly values: readonly string[];
}

export type CopyVerdict =
  | { readonly kind: 'placeholder' }
  | { readonly kind: 'not_compared'; readonly why: string }
  | { readonly kind: 'agree' }
  | { readonly kind: 'disagree'; readonly who: string[] };

/** The copy with its placeholder phrases dropped, or null when nothing else is left (a placeholder). */
/** Words that, beside a placeholder phrase, carry no value of their own (“shared relationship page”). */
const FILLER = /\b(?:page|pages|estate|record|entry|field|document|relationship)\b/giu;

export function copyContent(value: string): string | null {
  if (!PLACEHOLDER_PHRASES.test(value)) return value.trim();
  PLACEHOLDER_PHRASES.lastIndex = 0;
  let rest = value.replace(PLACEHOLDER_PHRASES, ' ');
  if (!hasWords(rest.replace(FILLER, ' '))) return null;
  // What is left stands in brackets alone (“(Murad: Menkheti)”): the bracket is the value.
  if (!hasWords(rest.replace(/[([{][^()[\]{}]*[)\]}]/gu, ' '))) rest = rest.replace(/[()[\]{}]/gu, ' ');
  rest = rest.replace(/^[\s\-–—:;,.]+/u, '').trim();
  return hasWords(rest) ? rest : null;
}

export function compareIdentityCopy(value: string, participants: readonly CopyParticipant[]): CopyVerdict {
  const content = copyContent(value);
  if (content === null) return { kind: 'placeholder' };
  const known = participants.filter((p) => p.values.length > 0);
  if (participants.length === 0)
    return { kind: 'not_compared', why: 'the relationship has no resolved participant' };
  if (known.length === 0) return { kind: 'not_compared', why: 'no participant has a value of their own' };
  const parts = content
    .split(';')
    .map((x) => x.trim())
    .filter((x) => hasWords(x));
  const names = new Map(
    participants.map((p) => [p, p.names.map(norm).filter((n) => n.length >= 2)] as const),
  );
  const naming = parts.map((part) => {
    const t = norm(part);
    return { part, who: participants.filter((p) => names.get(p)!.some((n) => within(t, n))) };
  });
  const who: string[] = [];
  let compared = 0;
  for (const p of known) {
    const mine = naming.filter((x) => x.who.length === 0 || x.who.includes(p)).map((x) => dropNotes(x.part));
    if (mine.length === 0) continue;
    compared++;
    const agrees = p.values.some((v) => {
      const own = dropNotes(v);
      return mine.some((part) => within(part, own) || within(own, part));
    });
    if (!agrees) who.push(p.participant);
  }
  if (compared === 0)
    return { kind: 'not_compared', why: 'no part of it speaks of a participant with a value' };
  return who.length ? { kind: 'disagree', who } : { kind: 'agree' };
}
