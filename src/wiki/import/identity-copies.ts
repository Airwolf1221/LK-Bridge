/**
 * W2b.2 (ADR 0110), rebuilt by W3b (ADR 0114; W3 part 7e): a relationship page's copy of its participants' identity
 * (Naming Culture, Family / Surname, Personal / Given Name), compared with each participant's own values. The copy was
 * dropped at import as a duplicate; a genuine disagreement becomes an open finding on the participant.
 *
 * - **Placeholder lead-in.** A copy that opens with “Not applicable”, “Not applicable to …”, “Joint relationship” or
 *   “Shared relationship” stays a placeholder whatever follows it: only a part that names a participant and gives a
 *   value is compared (“Not applicable - shared relationship (Murad: Menkheti)” compares Murad's).
 * - **Deferrals agree with anything.** “separately owned”, “not assigned by this source”, “unestablished”, “unknown”,
 *   “retain individual naming cultures”, “governed by her own identity owner” and the like say where the value lives,
 *   not what it is. A participant whose own value is a deferral is not compared either.
 * - **Time qualifiers.** A value marked “original”, “formerly”, “later”, “adopted”, “historical” (or a bracket saying so)
 *   is compared with every value the participant has held; an unmarked one with their current values only.
 * - **Attribution by part.** The copy is split on “;” (and a part naming two participants on “,”). A part naming a
 *   participant counts only for them; a part naming nobody counts for every participant, unless the copy opened with a
 *   placeholder lead-in.
 * - **Wording.** Values are compared item by item (split on “,”, “/” and “or”), once bracketed notes and the words that
 *   carry no value (“naming culture”, “surname”, “is”, the participant's own name) are dropped. Equal items agree;
 *   containment does not: “Menkheti” and “Ancient Menkheti” are different cultures. No stemming: “Moon Elf” against “Moon
 *   Elven” disagrees.
 * - **Not compared is not disagreement.** A copy on a relationship with no resolved participant, or none with a value of
 *   their own, is listed apart.
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) =>
  s.normalize('NFC').replace(/[‐-―]/gu, '-').replace(/\s+/gu, ' ').trim().toLowerCase();
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);
/** `needle` appears in `hay` as whole words. */
const within = (hay: string, needle: string) =>
  needle !== '' && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(needle)}($|[^\\p{L}\\p{N}])`, 'u').test(hay);

/** A placeholder lead-in: the copy is a placeholder whatever follows, except parts naming a participant with a value. */
const LEAD_IN =
  /^\s*(?:not applicable(?:\s+to\s+[^;:()[\]{}—–-]*)?|n\/a|joint(?:ly)?(?:\s+(?:relationship|owned|held|shared))?|shared(?:\s+(?:relationship|between\s+(?:both|the participants|them)|by both))?)\b/iu;
/** Phrases that say nothing about a participant (what is left after a lead-in, or a copy made only of these). */
const PLACEHOLDER_PHRASES =
  /\b(?:not applicable|n\/a|none|shared(?: relationship| between(?: (?:both|the participants|them))?| by both)?|joint(?:ly)?(?: relationship| owned| held| shared)?|see (?:each|the|both)?\s*participants?|varies|various|per participant)\b/giu;
/** Words that, beside a placeholder phrase, carry no value of their own (“shared relationship page”). */
const FILLER = /\b(?:page|pages|estate|record|entry|field|document|relationship)\b/giu;
/** A deferral: the value is somewhere else, or not known. It agrees with anything. */
const DEFERRAL =
  /\b(?:separately owned|owned separately|not assigned(?: by this source)?|unassigned|unestablished|not established|not yet established|unknown|undetermined|unspecified|unrecorded|not recorded|to be determined|tbd|retains? (?:their |her |his )?(?:individual|own|separate) naming(?: cultures?)?|individual naming cultures|governed by (?:her|his|their|its) own identity(?: owner)?|own identity owner|see (?:her|his|their|its) own (?:page|identity|record))\b/iu;
/** A time qualifier: the value is compared with every value the participant has held. */
const TIME =
  /\b(?:original|originally|formerly|former|previously|previous|later|adopted|adoptive|historical|historically|by birth|birth|born|earlier|once)\b/giu;
/** Words that carry no value of their own in a copy or a participant's value. */
const NO_VALUE =
  /\b(?:naming|culture|cultures|cultural|tradition|traditions|convention|conventions|affiliation|surname|surnames|family|given|personal|name|names|the|a|an|is|was|are|were|uses|used|follows|followed|bears|bore|has|had|holds|held|keeps|kept|now|both|also|her|his|their|its|by|as|from|for|and|with)\b/giu;
/** A note on heritage, not a value (“with Akashan Wishmaker heritage”, “has Rangawan origins”): dropped like a bracket. */
const HERITAGE =
  /(?:\b(?:with|of|has|have|retains?|keeps?|keeping)\s+)?(?:[\p{L}\p{N}'’-]+\s+){0,3}(?:heritage|descent|ancestry|roots|origins?|bloodline|blood)\b/giu;

const BRACKET = /[([{]([^()[\]{}]*)[)\]}]/gu;
/** A part that defers (outside its bracketed notes). */
const deferral = (part: string) => DEFERRAL.test(part.replace(BRACKET, ' '));

export interface CopyParticipant {
  readonly participant: string;
  /** Every name the participant goes by (display name, aliases) and their given name. */
  readonly names: readonly string[];
  /** The participant's current values of the property (their lives' included). */
  readonly values: readonly string[];
  /** Values the participant held once (a fact whose end is written). */
  readonly former?: readonly string[];
}

export type CopyVerdict =
  | { readonly kind: 'placeholder' }
  | { readonly kind: 'deferral' }
  | { readonly kind: 'not_compared'; readonly why: string }
  | { readonly kind: 'agree' }
  | { readonly kind: 'disagree'; readonly who: string[] };

/** Words that, beside a placeholder or a deferral, carry no name of their own (“None established”, “none yet”). */
const NAME_FILLER =
  /\b(?:established|yet|so far|currently|at present|given|known|recorded|assigned|specified|determined|confirmed|noted|listed|applicable|this|source|none|no|nil|not|n\/a|na)\b/giu;
/** A placeholder written as punctuation alone (“?”, “—”, “…”). */
const NO_NAME = /^[\s?\-–—…./]*$/u;

/**
 * W3b.2 (ADR 0115): whether a name field's value (an alias, a former name, a surname, a given name) is a placeholder,
 * not a name: “None established”, “Unestablished”, “None”, “Not applicable”, “Unknown”, “n/a”, “—”, or the placeholder
 * and deferral phrases the identity copies recognise, with nothing else left once they and their filler are set aside.
 * A name that only contains such a word (“Unknown Soldier”, “Nonesuch”) is a name.
 */
export function isPlaceholderName(value: string): boolean {
  const v = value.replace(BRACKET, ' ').trim();
  if (NO_NAME.test(v)) return true;
  PLACEHOLDER_PHRASES.lastIndex = 0;
  NAME_FILLER.lastIndex = 0;
  const rest = v
    .replace(new RegExp(DEFERRAL.source, 'giu'), ' ')
    .replace(PLACEHOLDER_PHRASES, ' ')
    .replace(NAME_FILLER, ' ')
    .replace(FILLER, ' ');
  PLACEHOLDER_PHRASES.lastIndex = 0;
  NAME_FILLER.lastIndex = 0;
  FILLER.lastIndex = 0;
  return !hasWords(rest);
}

/** The copy with its placeholder phrases dropped, or null when nothing else is left (a placeholder). */
export function copyContent(value: string): string | null {
  PLACEHOLDER_PHRASES.lastIndex = 0;
  if (!PLACEHOLDER_PHRASES.test(value)) return value.trim();
  PLACEHOLDER_PHRASES.lastIndex = 0;
  let rest = value.replace(PLACEHOLDER_PHRASES, ' ');
  if (!hasWords(rest.replace(FILLER, ' '))) return null;
  // What is left stands in brackets alone (“(Murad: Menkheti)”): the bracket is the value.
  if (!hasWords(rest.replace(BRACKET, ' '))) rest = rest.replace(/[()[\]{}]/gu, ' ');
  rest = rest.replace(/^[\s\-–—:;,.]+/u, '').trim();
  return hasWords(rest) ? rest : null;
}

/** A value's words that carry it: qualifiers, connectors and punctuation dropped. */
function clean(s: string): string {
  return norm(
    s
      .replace(/['’]s\b/gu, ' ')
      .replace(TIME, ' ')
      .replace(NO_VALUE, ' ')
      .replace(/[^\p{L}\p{N}'’-]+/gu, ' ')
      .replace(/(^|\s)-+|-+(\s|$)/gu, ' '),
  );
}

const splitItems = (s: string) => s.split(/\s*(?:,|\/|\bor\b)\s*/iu);
const timed = (s: string) => {
  TIME.lastIndex = 0;
  return TIME.test(s);
};

/** A participant's own values, item by item; null when they are all deferrals (nothing to compare with). */
function ownItems(values: readonly string[]): Set<string> | null {
  const out = new Set<string>();
  for (const v of values)
    for (const part of v.split(';'))
      for (const item of splitItems(part.replace(BRACKET, ' '))) {
        if (DEFERRAL.test(item)) continue;
        const c = clean(item);
        if (c) out.add(c);
      }
  return out.size ? out : null;
}

interface Item {
  readonly text: string;
  readonly timed: boolean;
}

/** A part's items: brackets that only qualify the value in time mark it; a bracket naming a timed value is an item. */
function partItems(part: string, names: readonly string[], soleName: boolean): Item[] {
  let qualifiedByBracket = false;
  const extra: Item[] = [];
  const main = part.replace(HERITAGE, ' ').replace(BRACKET, (_all, inner: string) => {
    if (timed(inner)) {
      if (!clean(inner)) qualifiedByBracket = true;
      else extra.push({ text: inner, timed: true });
    }
    return ' ';
  });
  let rest = norm(main);
  for (const n of [...names].sort((a, b) => b.length - a.length))
    rest = rest.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escape(n)}(?=$|[^\\p{L}\\p{N}])`, 'gu'), '$1 ');
  // A part that is only its one participant's name (a given-name or surname copy) gives the name itself as its value.
  if (!clean(rest) && soleName) rest = norm(main);
  const items = splitItems(rest)
    .filter((i) => clean(i))
    .map((i) => ({ text: i, timed: timed(i) }));
  if (qualifiedByBracket && items.length)
    items[items.length - 1] = { ...items[items.length - 1]!, timed: true };
  return [...items, ...extra];
}

export function compareIdentityCopy(value: string, participants: readonly CopyParticipant[]): CopyVerdict {
  const leadIn = LEAD_IN.test(value);
  const content = copyContent(leadIn ? value.replace(LEAD_IN, ' ') : value);
  if (content === null) return { kind: 'placeholder' };
  const names = new Map(
    participants.map((p) => [p, p.names.map(norm).filter((n) => n.length >= 2)] as const),
  );
  const named = (s: string) => participants.filter((p) => names.get(p)!.some((n) => within(norm(s), n)));
  // Parts, each attributed to the participants it names; a part naming two is split on its commas where that separates them.
  const parts: { text: string; who: CopyParticipant[] }[] = [];
  for (const raw of content.split(';')) {
    const part = raw.trim();
    if (!hasWords(part)) continue;
    const who = named(part);
    const pieces = who.length > 1 ? part.split(/\s*,\s*/u) : [part];
    const split = pieces.map((x) => ({ text: x, who: named(x) }));
    if (pieces.length > 1 && split.every((x) => x.who.length <= 1)) {
      // A piece naming nobody continues the piece before it (“Soraya: Khayali, formerly Rangawan”).
      for (const x of split)
        if (x.who.length || !parts.length) parts.push(x);
        else
          parts[parts.length - 1] = {
            ...parts[parts.length - 1]!,
            text: `${parts[parts.length - 1]!.text}, ${x.text}`,
          };
    } else parts.push({ text: part, who });
  }
  const considered = leadIn ? parts.filter((x) => x.who.length > 0) : parts;
  if (considered.length === 0) return { kind: 'placeholder' };
  if (considered.every((x) => deferral(x.text))) return { kind: 'deferral' };
  if (participants.length === 0)
    return { kind: 'not_compared', why: 'the relationship has no resolved participant' };
  const own = new Map(
    participants.map(
      (p) => [p, { now: ownItems(p.values), ever: ownItems([...p.values, ...(p.former ?? [])]) }] as const,
    ),
  );
  if (participants.every((p) => own.get(p)!.now === null && own.get(p)!.ever === null))
    return { kind: 'not_compared', why: 'no participant has a value of their own' };

  const who: string[] = [];
  let compared = 0;
  for (const p of participants) {
    const mine = own.get(p)!;
    // Their own value is a deferral (or they have none): nothing to compare with.
    if (!mine.ever || (p.values.length > 0 && mine.now === null)) continue;
    const matches = (i: Item) => {
      const c = clean(i.text);
      return (i.timed ? mine.ever : mine.now)?.has(c) === true;
    };
    const itemsOf = (pool: typeof considered) =>
      pool.flatMap((x) =>
        deferral(x.text)
          ? []
          : partItems(
              x.text,
              x.who.flatMap((q) => names.get(q)!),
              x.who.length === 1,
            ),
      );
    // The parts naming them, when one of those gives a value (or defers); else the parts naming nobody.
    let pool = considered.filter((x) => x.who.includes(p));
    let items = itemsOf(pool);
    const byName = items.length > 0 || pool.some((x) => deferral(x.text));
    if (!byName) {
      pool = considered.filter((x) => x.who.length === 0);
      items = itemsOf(pool);
    }
    if (pool.some((x) => deferral(x.text))) {
      compared++;
      continue;
    }
    if (!items.length) continue;
    compared++;
    // Every value said of the participant must be theirs; values said of nobody in particular need only one of theirs.
    const agrees = byName ? items.every(matches) : items.some(matches);
    if (!agrees) who.push(p.participant);
  }
  if (compared === 0)
    return { kind: 'not_compared', why: 'no part of it speaks of a participant with a value' };
  return who.length ? { kind: 'disagree', who } : { kind: 'agree' };
}
