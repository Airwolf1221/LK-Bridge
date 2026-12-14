/**
 * W2b.2 (ADR 0110), rebuilt by W3b (ADR 0114) and again by W3b.1 (ADR 0116) on positive evidence: a relationship page's
 * copy of its participants' identity (Naming Culture, Family / Surname, Personal / Given Name), read against each
 * participant's own values. The copy was dropped at import as a duplicate; it makes a finding only where it says
 * something definite and wrong.
 *
 * - **Vocabulary.** A finding needs a term from the field's own vocabulary (the naming cultures, surnames or given names
 *   the wiki's facts use, with their aliases), attributed to the participant, that is neither their current value nor
 *   one they held once. A copy that only lacks a participant's value is not a finding.
 * - **Attribution.** “Name: value”, “value (Name)”, “value for Name”, “Name value”, by any of the participant's names or
 *   their given name; “both”, “both participants”, “both spouses”, “(both)” for every participant. A part naming
 *   nobody speaks of every participant only as agreement (it supports a finding made elsewhere, never makes one),
 *   except that in a copy whose other parts name some participants, a part naming nobody with a single term speaks of
 *   the ones they leave out (“Menkheti historical marriage; later Canthan name Wen Xiuya”).
 * - **Earlier values.** A term marked earlier (“formerly”, “born”, “by birth”, “original”, “historical”, “native”,
 *   “upbringing”, or an unmarked term before an adopted or later one: “Volkbirner, adopted Shahravi”; “X then Y”) that
 *   the participant's facts do not record is an enrichment note, not a finding; it is a finding only against a value
 *   their facts record as their original one (Nahla's “Menkheti (original)”). A term marked adopted that is not theirs
 *   is a note when the copy also gives their current value (“Orzheni by birth, with adopted Velaran”), else a finding.
 * - **Placeholders and deferrals.** A placeholder lead-in (“Not applicable …”, “Joint relationship …”, “Multiple …”)
 *   makes the copy a placeholder unless a later part attributes a vocabulary term to a participant. A part that only
 *   describes or defers (“retain individual … naming histories”, “separately owned”, “separately established”, “not
 *   parsed as”, “unestablished”, “not assigned by this source”, “is the divine mantle”, “divine person”, “mononym”)
 *   agrees with anything.
 * - **Not compared is not disagreement.** A copy on a relationship with no resolved participant, or none with a value
 *   of their own, is listed apart.
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const norm = (s: string) =>
  s.normalize('NFC').replace(/[‐-―]/gu, '-').replace(/[’]/gu, "'").replace(/\s+/gu, ' ').trim().toLowerCase();
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** A placeholder lead-in: the copy is a placeholder unless a later part attributes a vocabulary term to a participant. */
const LEAD_IN =
  /^\s*(?:not applicable(?:\s+to\s+[^;:()[\]{}—–-]*)?|n\/a|multiple|joint(?:ly)?(?:\s+(?:relationship|owned|held|shared))?|shared(?:\s+(?:relationship|between\s+(?:both|the participants|them)|by both))?)\b/iu;
/** A part that only describes or defers: it agrees with anything. */
const DESCRIBE =
  /\b(?:separately (?:owned|established)|owned separately|not assigned(?: by this source)?|unassigned|unestablished|not established|not yet established|unknown|undetermined|unspecified|unrecorded|not recorded|to be determined|tbd|not parsed as|retains? (?:their |her |his )?(?:individual|own|separate)\b[^;]*?\bnaming\b|individual naming (?:cultures?|histor(?:y|ies))|governed by (?:her|his|their|its) own identity(?: owner)?|own identity owner|see (?:her|his|their|its|each|both)? ?(?:own )?(?:page|identity|record|participants?)|(?:is )?the divine mantle|divine person|mononym)\b/iu;
/** A note on heritage, not a value (“with Akashan Wishmaker heritage”, “has historical Vitran cultural inheritance”). */
const HERITAGE =
  /(?:\b(?:with|of|has|have|also has|retains?|keeps?|keeping)\s+)?(?:[\p{L}\p{N}'’-]+\s+){0,3}(?:heritage|descent|ancestry|roots|origins?|bloodline|blood|inheritance)\b/giu;
const BOTH = /\bboth\b/iu;

/** Words that, beside a placeholder or a deferral, carry no name of their own (“None established”, “none yet”). */
const NAME_FILLER =
  /\b(?:established|yet|so far|currently|at present|given|known|recorded|assigned|specified|determined|confirmed|noted|listed|applicable|this|source|none|no|nil|not|n\/a|na)\b/giu;
/** A placeholder written as punctuation alone (“?”, “—”, “…”). */
const NO_NAME = /^[\s?\-–—…./]*$/u;

/**
 * W3b.2 (ADR 0117), on W3b.1's recognisers (ADR 0116): whether a name field's value (an alias, a former name, a
 * surname, a given name) is a placeholder, not a name. It is one when nothing is left once the identity copies' own
 * placeholder lead-in (`LEAD_IN`: “Not applicable”, “n/a” …) and describe-or-defer phrases (`DESCRIBE`: “Unestablished”,
 * “Unknown”, “not assigned by this source”, “see her own page” …) are set aside, with the filler words a name field
 * adds to them (“None established”, “None yet”, “None recorded”), brackets and punctuation. A name that only contains
 * such a word (“Unknown Soldier”, “Nonesuch”, “Established One”) is a name.
 */
export function isPlaceholderName(value: string): boolean {
  const v = value.trim();
  if (barePlaceholder(v)) return true;
  // W4a (ADR 0119, L1): a placeholder followed only by a scope or time qualifier (“None established for the
  // relationship as a whole”, “Unknown in this source”, “None at present”) is still a placeholder.
  const q = QUALIFIER.exec(v);
  return q !== null && q.index > 0 && barePlaceholder(v.slice(0, q.index));
}

function barePlaceholder(v: string): boolean {
  if (NO_NAME.test(v)) return true;
  NAME_FILLER.lastIndex = 0;
  const rest = v
    .replace(LEAD_IN, ' ')
    .replace(new RegExp(DESCRIBE.source, 'giu'), ' ')
    .replace(NAME_FILLER, ' ');
  NAME_FILLER.lastIndex = 0;
  return !hasWords(rest);
}

/**
 * W4a (ADR 0119, L1): where a scope or time qualifier begins (“for …”, “in this source”, “at present”, “as a whole”,
 * “until …”), after a word and a space, so that what comes before it can be read on its own.
 */
const QUALIFIER =
  /\s[([]?(?:for|in (?:this|the|that|each|either|both|any)|at (?:present|this|the)|as (?:a whole|yet|of)|until|during|so far|currently|presently|to date|yet)\b/iu;

/**
 * W4a (ADR 0119, L2): the surname of a person whose name is a mononym. It is a settled absence (an established fact:
 * they have no surname), never “not known”; any further words the source gave are the fact's note.
 */
export const MONONYM_SURNAME = 'no surname (mononym)';

/**
 * W4a (ADR 0119, L2): whether a surname value says the person has none because their name is a mononym (“None
 * established (mononym)”, “None — mononym”, “None - Old Shenxian adopted mononym”, “Mononym”), and the words beyond
 * “none … mononym” to keep as the fact's note (“Old Shenxian adopted mononym”). Null when it does not say so.
 */
export function mononymOf(value: string): { note: string | null; settled: boolean } | null {
  const v = value.trim();
  if (norm(v) === MONONYM_SURNAME) return { note: null, settled: true };
  if (!/\bmononym(?:ous)?\b/iu.test(v)) return null;
  // W4b.1 (ADR 0120; the owner's ruling of 14 December 2026): wording that says the surname is NOT ESTABLISHED (“None
  // established (mononym)”, “Not established (mononym)”, “None yet recorded — mononym”) leaves it unresolved, for
  // enrichment to settle; wording that settles it (“None — mononym”, “None - Old Shenxian adopted mononym”) is an
  // established absence. The unresolved surname's note is the words as written.
  if (UNSETTLED.test(v)) return { note: v, settled: false };
  const lead = /^\s*(?:none|no (?:surname|family name|family)|not applicable|n\/a|mononym(?:ous)?)\b/iu;
  if (!lead.test(v)) return null;
  const rest = v
    .replace(lead, ' ')
    .replace(/^[\s()[\]{}:;,.\-–—]+|[\s()[\]{}:;,.\-–—]+$/gu, '')
    .trim();
  return { note: !hasWords(rest) || /^mononym(?:ous)?$/iu.test(rest) ? null : rest, settled: true };
}

/** W4b.1: words saying a surname has not been established (yet), rather than that there is none. */
const UNSETTLED =
  /^\s*(?:(?:none|no (?:surname|family name))\s+(?:yet\s+)?(?:established|recorded|given|known|determined|assigned)\b|(?:not|un)\s*(?:yet\s+)?(?:established|recorded|known|determined|assigned)\b|unknown\b|undetermined\b|unrecorded\b)/iu;

/**
 * W4b.1 (ADR 0120): the value an unresolved surname holds (its status says it is unresolved; its note keeps the words
 * the source wrote; its open question asks the owner, and enrichment settles it).
 */
export const UNRESOLVED_SURNAME = 'not established';

export type Mark = 'earlier' | 'adopted' | 'later';
/** Marker words before a term (“formerly Rangawan”, “adopted Shahravi”). */
const PRE: Record<string, Mark> = {
  formerly: 'earlier',
  former: 'earlier',
  previously: 'earlier',
  born: 'earlier',
  birth: 'earlier',
  original: 'earlier',
  originally: 'earlier',
  historical: 'earlier',
  historically: 'earlier',
  earlier: 'earlier',
  once: 'earlier',
  native: 'earlier',
  upbringing: 'earlier',
  adopted: 'adopted',
  adoptive: 'adopted',
  acquired: 'adopted',
  later: 'later',
  now: 'later',
};
/**
 * Marker words after a term (“Orzheni by birth”, “Menkheti upbringing”, “Draconic original identities”). “historical”
 * after a term describes what follows it (“Menkheti historical marriage”), so it marks only the term after it.
 */
const POST: Record<string, Mark> = {
  original: 'earlier',
  originally: 'earlier',
  birth: 'earlier',
  upbringing: 'earlier',
  native: 'earlier',
};
/** Capitalised words that never begin a value. */
const STOP = new Set([
  'both',
  'participants',
  'participant',
  'multiple',
  'not',
  'joint',
  'jointly',
  'shared',
  'the',
  'a',
  'an',
  'and',
  'each',
  'neither',
  'none',
  'no',
  'name',
  'names',
  'naming',
  'family',
  'surname',
  'given',
  'personal',
  'culture',
  'house',
  'clan',
  'n/a',
]);
/** Name particles: a word of a value when it stands between capitalised words (“Reuna al-Awal”, “ir Osmanoglu”). */
const PARTICLE = /^(?:al|el|ar|ir|as|ad|an|ash|bint|bin|ibn|abd|von|van|de|der|du|da|di|la|le|no|zu|ul)$/u;
const capWord = (w: string) => /^\p{Lu}/u.test(w) || /^\p{Ll}{1,4}-\p{Lu}/u.test(w);

/** The field's vocabulary: every term (normalised) to its alias group's key. */
export interface Vocabulary {
  readonly terms: ReadonlyMap<string, string>;
}

/** A value's items that look like terms: one to four capitalised words (particles allowed), qualifiers dropped. */
function termsOfValue(value: string): string[] {
  const out: string[] = [];
  const pieces = value
    .replace(/[([{]([^()[\]{}]*)[)\]}]/gu, ';$1;')
    .split(/\s*(?:;|,|\/|\bor\b|\band\b|\bthen\b)\s*/iu);
  for (const raw of pieces) {
    if (!hasWords(raw) || DESCRIBE.test(raw)) continue;
    const words = raw
      .replace(/['’]s\b/gu, '')
      .split(/\s+/u)
      .filter((w) => w && !(norm(w) in PRE) && !/^(?:by|surname|name|given|naming|culture)$/iu.test(w));
    if (!words.length || words.length > 4) continue;
    if (STOP.has(norm(words[0]!))) continue;
    if (!capWord(words[0]!) || !capWord(words[words.length - 1]!)) continue;
    if (!words.every((w) => capWord(w) || PARTICLE.test(w) || /^[IVX]+$/u.test(w))) continue;
    out.push(words.join(' ').replace(/[.:]+$/u, ''));
  }
  return out;
}

/** The vocabulary of a field: the values the wiki's facts give it, and alias groups (an entity's names) that join terms. */
export function vocabulary(
  values: Iterable<string>,
  aliasGroups: Iterable<readonly string[]> = [],
): Vocabulary {
  const terms = new Map<string, string>();
  for (const v of values)
    for (const t of termsOfValue(v)) if (!terms.has(norm(t))) terms.set(norm(t), norm(t));
  for (const group of aliasGroups) {
    const known = group.map(norm).filter((g) => terms.has(g));
    if (!known.length) continue;
    const key = terms.get(known[0]!)!;
    for (const g of group.map(norm)) terms.set(g, key);
  }
  return { terms };
}

export interface CopyParticipant {
  readonly participant: string;
  /** Every name the participant goes by (display name, aliases) and their given name. */
  readonly names: readonly string[];
  /** The participant's current values of the property (their lives' included). */
  readonly values: readonly string[];
  /** Values the participant held once (a fact whose end is written). */
  readonly former?: readonly string[];
}

export interface CopyClaim {
  /** As the copy writes it. */
  readonly term: string;
  /** Its alias group's key (normalised). */
  readonly canon: string;
  /** In the field's vocabulary (only such a term can make a finding). */
  readonly vocab: boolean;
  readonly mark: Mark | null;
}

export type CopyReading =
  | { readonly kind: 'placeholder' }
  | { readonly kind: 'deferral' }
  | { readonly kind: 'not_compared'; readonly why: string }
  | {
      readonly kind: 'read';
      /** Participants given a vocabulary term that is not theirs, with the terms. */
      readonly disagree: { readonly participant: string; readonly claims: CopyClaim[] }[];
      /** Earlier or adopted values the participant's facts do not record: enrichment, not findings. */
      readonly notes: { readonly participant: string; readonly claim: CopyClaim }[];
      /** Terms said of nobody in particular (agreement only; they support a finding made elsewhere). */
      readonly support: string[];
    };

export type CopyVerdict =
  | { readonly kind: 'placeholder' }
  | { readonly kind: 'deferral' }
  | { readonly kind: 'not_compared'; readonly why: string }
  | { readonly kind: 'agree' }
  | { readonly kind: 'disagree'; readonly who: string[] };

/** Splits on a separator outside brackets. */
function splitTop(s: string, sep: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth = Math.max(0, depth - 1);
    if (depth === 0) {
      sep.lastIndex = 0;
      const m = sep.exec(s.slice(i));
      if (m && m.index === 0) {
        out.push(cur);
        cur = '';
        i += m[0].length - 1;
        continue;
      }
    }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(hasWords);
}

interface Ctx {
  readonly participants: readonly CopyParticipant[];
  readonly names: ReadonlyMap<CopyParticipant, readonly string[]>;
  /** Every participant name, normalised, longest first. */
  readonly allNames: string[];
  /** Vocabulary terms (normalised), longest first, and their keys. */
  readonly vocabList: string[];
  readonly vocab: ReadonlyMap<string, string>;
}

interface MutClaim {
  term: string;
  canon: string;
  vocab: boolean;
  mark: Mark | null;
}

interface PartClaims {
  /** null: the part names nobody. */
  who: CopyParticipant[] | null;
  claims: MutClaim[];
  /** Claims of bracketed pieces that name their own participant (“Rei was born Mizuno”). */
  sub: { who: CopyParticipant[]; claims: MutClaim[] }[];
  /** The part names someone (or both): for the complement rule. */
  names: Set<CopyParticipant>;
  describe: boolean;
}

const wordRe = (n: string) => new RegExp(`(^|[^\\p{L}\\p{N}])(${escape(n)})(?=$|[^\\p{L}\\p{N}])`, 'giu');

/** Who a text names (by any of their names), and “both” for everyone. */
function namedIn(ctx: Ctx, text: string): CopyParticipant[] {
  const t = norm(text);
  const out = ctx.participants.filter((p) => ctx.names.get(p)!.some((n) => wordRe(n).test(t)));
  return BOTH.test(text) ? [...ctx.participants] : out;
}

type Item =
  | { k: 'term'; claim: MutClaim; possessive?: boolean }
  | { k: 'mark'; w: string }
  | { k: 'word'; w: string }
  | { k: 'sep' }
  | { k: 'name' };

/** The terms of a stretch of text with no brackets, marked by the words around them. */
function claimsOf(ctx: Ctx, text: string): MutClaim[] {
  const t = text.normalize('NFC').replace(/[’]/gu, "'");
  const lower = t.toLowerCase();
  // Spans: participant names, then vocabulary terms outside them (longest first, never overlapping).
  const taken: { from: number; to: number; kind: 'name' | 'term'; canon?: string }[] = [];
  const free = (from: number, to: number) => taken.every((s) => to <= s.from || from >= s.to);
  const spans = (list: string[], kind: 'name' | 'term') => {
    for (const n of list) {
      const re = wordRe(n);
      let m: RegExpExecArray | null;
      while ((m = re.exec(lower))) {
        const from = m.index + m[1]!.length;
        const to = from + m[2]!.length;
        if (!free(from, to)) continue;
        // A vocabulary term is capitalised as written (or a particle's, “al-Khalid”).
        if (kind === 'term' && !capWord(t.slice(from, to)) && !/^\p{Ll}{1,4}-/u.test(n)) continue;
        taken.push({ from, to, kind, ...(kind === 'term' ? { canon: ctx.vocab.get(n)! } : {}) });
      }
    }
  };
  spans(ctx.allNames, 'name');
  spans(ctx.vocabList, 'term');
  const items: Item[] = [];
  const tok = /[\p{L}\p{N}][\p{L}\p{N}'-]*|[,;:.]/gu;
  let m: RegExpExecArray | null;
  let run: string[] = [];
  let runPossessive = false;
  const flush = () => {
    if (run.length) {
      while (run.length && PARTICLE.test(run[run.length - 1]!)) run.pop();
      if (run.length && !STOP.has(norm(run[0]!))) {
        const term = run.join(' ');
        items.push({
          k: 'term',
          claim: {
            term,
            canon: ctx.vocab.get(norm(term)) ?? norm(term),
            vocab: ctx.vocab.has(norm(term)),
            mark: null,
          },
          possessive: runPossessive,
        });
      }
    }
    run = [];
    runPossessive = false;
  };
  const emitted = new Set<number>();
  while ((m = tok.exec(t))) {
    const at = m.index;
    const span = taken.find((s) => at >= s.from && at < s.to);
    if (span) {
      flush();
      const idx = taken.indexOf(span);
      if (!emitted.has(idx)) {
        emitted.add(idx);
        if (span.kind === 'name') items.push({ k: 'name' });
        else
          items.push({
            k: 'term',
            claim: { term: t.slice(span.from, span.to), canon: span.canon!, vocab: true, mark: null },
          });
      }
      continue;
    }
    const w = m[0];
    if (/^[,;:.]$/u.test(w)) {
      flush();
      items.push({ k: 'sep' });
      continue;
    }
    const possessive = /'s$/u.test(w);
    const bare = possessive ? w.slice(0, -2) : w;
    const lw = norm(bare);
    if (lw in PRE) {
      flush();
      items.push({ k: 'mark', w: lw });
      continue;
    }
    if (capWord(bare) && !STOP.has(lw)) {
      run.push(bare);
      if (possessive) {
        runPossessive = true;
        flush();
      }
      continue;
    }
    if (run.length && PARTICLE.test(lw)) {
      run.push(bare);
      continue;
    }
    flush();
    items.push({ k: 'word', w: lw });
  }
  flush();
  // A capitalised run just before a vocabulary term is the term's own lead (“House Takamori Rangawan”); possessives own,
  // they are not values (“Lazzissath's native culture”).
  const kept: Item[] = [];
  for (let i = 0; i < items.length; i++) {
    const x = items[i]!;
    if (x.k === 'term' && x.possessive) continue;
    const next = items[i + 1];
    if (x.k === 'term' && !x.claim.vocab && next?.k === 'term' && next.claim.vocab) continue;
    kept.push(x);
  }
  // Marks.
  const claims: MutClaim[] = [];
  let pending: Mark | null = null;
  let last: MutClaim | null = null;
  for (let i = 0; i < kept.length; i++) {
    const x = kept[i]!;
    if (x.k === 'sep') {
      pending = null;
      last = null;
      continue;
    }
    if (x.k === 'term') {
      if (pending) x.claim.mark = pending;
      pending = null;
      claims.push(x.claim);
      last = x.claim;
      continue;
    }
    if (x.k === 'mark') {
      const prev = kept[i - 1];
      const prev2 = kept[i - 2];
      const after =
        (prev?.k === 'term' && x.w in POST) ||
        (x.w === 'birth' && prev?.k === 'word' && prev.w === 'by' && prev2?.k === 'term');
      if (after && last && !last.mark) last.mark = POST[x.w]!;
      else pending = PRE[x.w]!;
      continue;
    }
    if (x.k === 'word' && x.w === 'then') {
      if (last && !last.mark) last.mark = 'earlier';
    }
  }
  return claims;
}

/** An unmarked term before an adopted or later one is the earlier value (“Volkbirner, adopted Shahravi”). */
function order(claims: MutClaim[]): MutClaim[] {
  const lastNew = claims.findLastIndex((c) => c.mark === 'adopted' || c.mark === 'later');
  claims.forEach((c, i) => {
    if (i < lastNew && c.mark === null) c.mark = 'earlier';
  });
  return claims;
}

/** One part (or piece): its brackets read as markers, attributions or claims of their own. */
function readPiece(ctx: Ctx, text: string): PartClaims {
  const out: PartClaims = { who: null, claims: [], sub: [], names: new Set(), describe: false };
  const plain = text.replace(HERITAGE, ' ');
  if (DESCRIBE.test(plain.replace(/[([{][^()[\]{}]*[)\]}]/gu, ' '))) {
    out.describe = true;
    for (const p of namedIn(ctx, plain)) out.names.add(p);
    return out;
  }
  const attributed = new Set<CopyParticipant>();
  let main = '';
  const re = /[([{]([^()[\]{}]*)[)\]}]/gu;
  let at = 0;
  let m: RegExpExecArray | null;
  const segs: { main?: string; bracket?: string }[] = [];
  while ((m = re.exec(plain))) {
    segs.push({ main: plain.slice(at, m.index) });
    segs.push({ bracket: m[1]! });
    at = m.index + m[0].length;
  }
  segs.push({ main: plain.slice(at) });
  const claims: MutClaim[] = [];
  const inherit: MutClaim[] = [];
  for (const s of segs) {
    if (s.main !== undefined) {
      main += ` ${s.main}`;
      claims.push(...claimsOf(ctx, s.main));
      continue;
    }
    for (const piece of s.bracket!.split(/\s*[;,]\s*/u)) {
      if (!hasWords(piece) || DESCRIBE.test(piece)) continue;
      const who = namedIn(ctx, piece);
      const own = claimsOf(ctx, piece);
      if (own.length) {
        if (who.length) {
          out.sub.push({ who, claims: order(own) });
          for (const p of who) out.names.add(p);
        } else inherit.push(...own);
        continue;
      }
      for (const p of who) attributed.add(p);
      const words = norm(piece).split(/[^\p{L}\p{N}]+/u);
      const mark = words.map((w) => PRE[w]).find(Boolean) ?? null;
      const last = claims[claims.length - 1];
      if (mark && last && !last.mark) last.mark = mark;
    }
  }
  claims.push(...inherit);
  out.claims = order(claims);
  for (const p of namedIn(ctx, main)) attributed.add(p);
  if (attributed.size) out.who = [...attributed];
  for (const p of attributed) out.names.add(p);
  return out;
}

/** A part; one naming several participants splits on its commas and “and” where each piece names one with a value. */
function readPart(ctx: Ctx, text: string): PartClaims[] {
  const whole = readPiece(ctx, text);
  if (whole.describe || (whole.who?.length ?? 0) < 2) return [whole];
  const pieces = splitTop(text, /,|\band\b/iu).map((x) => readPiece(ctx, x));
  if (pieces.length > 1 && pieces.every((x) => x.who?.length === 1 && x.claims.length > 0)) return pieces;
  return [whole];
}

interface Own {
  now: Set<string>;
  ever: Set<string>;
  original: Set<string>;
  adopted: Set<string>;
}

/** A participant's own terms; null when none (a deferral, or no value). */
function ownOf(ctx: Ctx, p: CopyParticipant): Own | null {
  const read = (values: readonly string[], into: Own, current: boolean) => {
    for (const v of values)
      for (const part of v.split(';')) {
        if (!hasWords(part)) continue;
        const bare = part.replace(/[([{][^()[\]{}]*[)\]}]/gu, ' ');
        if (DESCRIBE.test(bare) && !termsOfValue(bare).length) continue;
        const bracket = [...part.matchAll(/[([{]([^()[\]{}]*)[)\]}]/gu)].map((x) => norm(x[1]!)).join(' ');
        const found = new Set<string>();
        for (const n of ctx.vocabList)
          if (wordRe(n).test(norm(bare)) && ![...found].some((f) => wordRe(n).test(f))) found.add(n);
        for (const n of found) {
          const key = ctx.vocab.get(n)!;
          into.ever.add(key);
          if (current) into.now.add(key);
          if (/\b(?:original|birth|born)\b/u.test(bracket)) into.original.add(key);
          if (/\b(?:adopted|adoptive)\b/u.test(bracket)) into.adopted.add(key);
        }
      }
  };
  const own: Own = { now: new Set(), ever: new Set(), original: new Set(), adopted: new Set() };
  read(p.values, own, true);
  read(p.former ?? [], own, false);
  // W4a (ADR 0119, L2): a mononym has no surname, and that is settled: any surname a copy gives them is not theirs.
  return own.ever.size || p.values.includes(MONONYM_SURNAME) ? own : null;
}

/** Reads a copy against its participants. */
export function readIdentityCopy(
  value: string,
  participants: readonly CopyParticipant[],
  vocab: Vocabulary = { terms: new Map() },
): CopyReading {
  // The effective vocabulary: the field's, and the participants' own values.
  const terms = new Map(vocab.terms);
  for (const p of participants)
    for (const v of [...p.values, ...(p.former ?? [])])
      // W4a (ADR 0119, L2): a mononym's “no surname” is a settled absence, never a term of the vocabulary.
      if (v !== MONONYM_SURNAME)
        for (const t of termsOfValue(v)) if (!terms.has(norm(t))) terms.set(norm(t), norm(t));
  const names = new Map(
    participants.map((p) => [p, [...new Set(p.names.map(norm).filter((n) => n.length >= 2))]] as const),
  );
  const ctx: Ctx = {
    participants,
    names,
    allNames: [...new Set([...names.values()].flat())].sort((a, b) => b.length - a.length),
    vocabList: [...terms.keys()].sort((a, b) => b.length - a.length),
    vocab: terms,
  };

  const leadIn = LEAD_IN.test(value);
  const content = leadIn ? value.replace(LEAD_IN, ' ').replace(/^[\s\-–—:;,.]+/u, '') : value;
  let parts = splitTop(content, /;/u).flatMap((x) => readPart(ctx, x));
  const attributedTerm = (x: PartClaims) =>
    (x.who !== null && x.claims.some((c) => c.vocab)) || x.sub.some((s) => s.claims.some((c) => c.vocab));
  if (leadIn) {
    if (!parts.some(attributedTerm)) return { kind: 'placeholder' };
    parts = parts.filter((x) => x.who !== null || x.sub.length > 0);
  }
  const anyClaim = parts.some((x) => x.claims.length || x.sub.length);
  if (!anyClaim) {
    if (parts.some((x) => x.describe)) return { kind: 'deferral' };
    if (!parts.length) return { kind: 'placeholder' };
    // Nothing definite is said of anyone: it agrees.
    return { kind: 'read', disagree: [], notes: [], support: [] };
  }
  if (participants.length === 0)
    return { kind: 'not_compared', why: 'the relationship has no resolved participant' };
  const own = new Map(participants.map((p) => [p, ownOf(ctx, p)] as const));
  if (participants.every((p) => own.get(p) === null))
    return { kind: 'not_compared', why: 'no participant has a value of their own' };

  // Claims by participant: their parts, their bracketed pieces, and the complement's single-term parts.
  const named = new Set(parts.flatMap((x) => [...x.names]));
  const complement = named.size ? participants.filter((p) => !named.has(p)) : [];
  const byWho = new Map<CopyParticipant, MutClaim[][]>(participants.map((p) => [p, []]));
  const support = new Set<string>();
  for (const x of parts) {
    for (const s of x.sub) for (const p of s.who) byWho.get(p)!.push(s.claims);
    if (!x.claims.length) continue;
    if (x.who) for (const p of x.who) byWho.get(p)!.push(x.claims);
    else if (complement.length && x.claims.length === 1 && !leadIn)
      for (const p of complement) byWho.get(p)!.push(x.claims);
    else for (const c of x.claims) if (c.vocab) support.add(c.canon);
  }

  const disagree: { participant: string; claims: CopyClaim[] }[] = [];
  const notes: { participant: string; claim: CopyClaim }[] = [];
  for (const p of participants) {
    const mine = own.get(p);
    if (!mine) continue;
    const all = byWho.get(p)!.flat();
    const attests = all.some((c) => mine.now.has(c.canon));
    const wrong: CopyClaim[] = [];
    for (const c of all) {
      if (c.mark === null || c.mark === 'later') {
        if (!mine.now.has(c.canon) && c.vocab) wrong.push(c);
      } else if (c.mark === 'earlier') {
        if (mine.ever.has(c.canon)) continue;
        if (mine.original.size && c.vocab) wrong.push(c);
        else notes.push({ participant: p.participant, claim: c });
      } else {
        if (mine.now.has(c.canon)) continue;
        if (mine.adopted.size && c.vocab) wrong.push(c);
        else if (attests || !c.vocab) notes.push({ participant: p.participant, claim: c });
        else wrong.push(c);
      }
    }
    if (wrong.length) disagree.push({ participant: p.participant, claims: wrong });
  }
  return { kind: 'read', disagree, notes, support: [...support] };
}

/** The verdict alone (a finding for whom, or why not). */
export function compareIdentityCopy(
  value: string,
  participants: readonly CopyParticipant[],
  vocab?: Vocabulary,
): CopyVerdict {
  const r = readIdentityCopy(value, participants, vocab);
  if (r.kind !== 'read') return r;
  return r.disagree.length
    ? { kind: 'disagree', who: r.disagree.map((d) => d.participant) }
    : { kind: 'agree' };
}

// ------------------------------------------------------------------------------------- grouped (W3b.1, ADR 0116)

export interface CopyInput {
  /** The relationship page. */
  readonly page: string;
  /** The sidebar key as written (“Naming Culture”). */
  readonly key: string;
  readonly property: string;
  readonly value: string;
  readonly participants: readonly (CopyParticipant & { readonly id: string })[];
}

export interface GroupedFinding {
  /** The participant's id (an entity uid at import). */
  readonly id: string;
  readonly participant: string;
  readonly property: string;
  readonly key: string;
  /** The terms the pages give them that are not theirs. */
  readonly terms: CopyClaim[];
  /** Every page behind it; `support`: a page that says the term of nobody in particular. */
  readonly pages: { readonly page: string; readonly copy: string; readonly support?: true }[];
  readonly values: readonly string[];
  readonly former: readonly string[];
  readonly text: string;
}

export interface EnrichmentNote {
  readonly id: string;
  readonly participant: string;
  readonly property: string;
  readonly key: string;
  readonly value: string;
  readonly mark: 'earlier' | 'adopted';
  readonly pages: string[];
  readonly text: string;
}

const NOUN: Record<string, string> = {
  culture: 'naming culture',
  surname: 'surname',
  given_name: 'given name',
};
const quoted = (xs: readonly string[]) => xs.map((x) => `“${x}”`);
const listed = (xs: readonly string[]) =>
  xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
const markWord = (m: Mark | null) =>
  m === 'earlier' ? ' (as an earlier value)' : m === 'adopted' ? ' (as adopted)' : '';

/**
 * Reads every copy and groups what it finds: one finding per participant and field, listing every page behind it (a page
 * that says the same term of nobody in particular supports it), and the enrichment notes, one per participant, field
 * and value.
 */
export function readIdentityCopies(
  copies: readonly CopyInput[],
  vocabOf: (property: string) => Vocabulary,
): {
  readings: { copy: CopyInput; reading: CopyReading }[];
  findings: GroupedFinding[];
  notes: EnrichmentNote[];
} {
  const readings = copies.map((copy) => ({
    copy,
    reading: readIdentityCopy(copy.value, copy.participants, vocabOf(copy.property)),
  }));
  type F = {
    id: string;
    participant: string;
    property: string;
    key: string;
    terms: Map<string, CopyClaim>;
    pages: Map<string, { page: string; copy: string; support?: true }>;
    values: readonly string[];
    former: readonly string[];
  };
  const found = new Map<string, F>();
  const notes = new Map<
    string,
    {
      id: string;
      participant: string;
      property: string;
      key: string;
      value: string;
      mark: 'earlier' | 'adopted';
      pages: Set<string>;
    }
  >();
  for (const { copy, reading } of readings) {
    if (reading.kind !== 'read') continue;
    for (const d of reading.disagree) {
      const p = copy.participants.find((x) => x.participant === d.participant)!;
      const k = `${p.id}|${copy.property}`;
      const f = found.get(k) ?? {
        id: p.id,
        participant: p.participant,
        property: copy.property,
        key: copy.key,
        terms: new Map(),
        pages: new Map(),
        values: p.values,
        former: p.former ?? [],
      };
      for (const c of d.claims) if (!f.terms.has(c.canon)) f.terms.set(c.canon, c);
      f.pages.set(copy.page, { page: copy.page, copy: copy.value });
      found.set(k, f);
    }
    for (const n of reading.notes) {
      const p = copy.participants.find((x) => x.participant === n.participant)!;
      const mark = n.claim.mark === 'adopted' ? 'adopted' : 'earlier';
      const k = `${p.id}|${copy.property}|${n.claim.canon}|${mark}`;
      const e = notes.get(k) ?? {
        id: p.id,
        participant: p.participant,
        property: copy.property,
        key: copy.key,
        value: n.claim.term,
        mark,
        pages: new Set<string>(),
      };
      e.pages.add(copy.page);
      notes.set(k, e);
    }
  }
  // Pages that say a finding's term of nobody in particular support it.
  for (const { copy, reading } of readings) {
    if (reading.kind !== 'read' || !reading.support.length) continue;
    for (const p of copy.participants) {
      const f = found.get(`${p.id}|${copy.property}`);
      if (!f || f.pages.has(copy.page)) continue;
      if ([...f.terms.values()].some((c) => reading.support.includes(c.canon)))
        f.pages.set(copy.page, { page: copy.page, copy: copy.value, support: true });
    }
  }
  const findings: GroupedFinding[] = [...found.values()]
    .map((f) => {
      const pages = [...f.pages.values()].sort((a, b) => a.page.localeCompare(b.page));
      const terms = [...f.terms.values()];
      const own = [...quoted(f.values), ...quoted(f.former).map((x) => `${x} (former)`)];
      const text = `${pages.length === 1 ? 'The relationship page' : `${pages.length} relationship pages`} ${listed(quoted(pages.map((x) => x.page)))} ${pages.length === 1 ? 'gives' : 'give'} ${f.participant}’s ${f.key} as ${listed(terms.map((c) => `“${c.term}”${markWord(c.mark)}`))}, but ${f.participant}’s own is ${own.length ? listed(own) : 'not set'}.`;
      return {
        id: f.id,
        participant: f.participant,
        property: f.property,
        key: f.key,
        terms,
        pages,
        values: f.values,
        former: f.former,
        text,
      };
    })
    .sort((a, b) => a.participant.localeCompare(b.participant) || a.key.localeCompare(b.key));
  const out: EnrichmentNote[] = [...notes.values()]
    .map((n) => {
      const pages = [...n.pages].sort((a, b) => a.localeCompare(b));
      const text = `${pages.length === 1 ? 'The relationship page' : 'The relationship pages'} ${listed(quoted(pages))} ${pages.length === 1 ? 'names' : 'name'} ${n.mark === 'earlier' ? 'an earlier' : 'an adopted'} ${NOUN[n.property] ?? n.key}, ${n.value}, that ${n.participant}’s facts don’t record.`;
      return { ...n, pages, text };
    })
    .sort(
      (a, b) =>
        a.participant.localeCompare(b.participant) ||
        a.key.localeCompare(b.key) ||
        a.value.localeCompare(b.value),
    );
  return { readings, findings, notes: out };
}
