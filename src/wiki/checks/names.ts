/**
 * W3b (ADR 0114; W3 part 8): proper names in prose, for the names check ("every named thing is its own entity") and for
 * the prose check's references by name.
 *
 * A name is found three ways (the brief's rule):
 *
 * - a capitalised run of words that does not begin its sentence (a run that does begins its sentence only once its
 *   leading common words, “The”, “In”, “After” and the like, are set aside, so “In Mehrana” finds Mehrana);
 * - a name in the wiki's dictionary of every entity name and former name and alias, wherever it stands (the first word of
 *   a sentence, a heading);
 * - a run after a title or honorific (“Sultana Mehrana II”, wherever it stands).
 *
 * The setting's own particles are part of a name: al-, bint, ibn, ir, ar, von, -no- and the like (“Nahla Abd
 * al-Khalid”, “Raiko-no-Ichibane”, “Thuraiya al-Noor”), and a regnal number follows one (“Mehrana II”). The calendar's
 * month and weekday names, acronyms in capitals and the words of mentions and fact references are never names. Headings
 * are written in title case, so in a heading only the dictionary finds a name.
 *
 * W4d.2 (ADR 0129) keeps the false names down without losing real ones:
 *
 * - a possessive ends a name (“Alvina's sister”), but a name written with one inside it keeps its apostrophe (“Tarihm's
 *   Honour”) unless the words before the possessive are already a name in the dictionary (“Mehrana's Navy” finds
 *   Mehrana, then Navy);
 * - two names side by side (“told Alvina Su's name”) are two references when each is a known name, or part of one, of
 *   different entities and no entity's name holds them together;
 * - a rank or title alone (“the Lieutenant”) is no name, nor a document's label shared by several documents
 *   (“Biography”), nor a known culture's or polity's adjective (“a Tianluan frigate”), nor an Age (“the Third Age”);
 * - an ordinal is part of the term it opens (“the Third Age Collapse”), never cut off to leave a fragment (“Age
 *   Collapse”).
 */
import type { Db } from '../../db/open.js';
import { runsOf, type BlockContent, type Inline } from '../content.js';
import { isPlaceholderName } from '../placeholder-names.js';

/** A name normalised for comparison: case, diacritics, hyphens, apostrophes and spacing ignored (“al-” = “Al ”). */
/**
 * W4h (ADR 0147, FB-058): typographic variants written as one character: apostrophes (’ ‘ ʼ ′ ‛ and ') as ', dashes
 * (– — ‐ ‑ ‒ ― and -) as -, and non-breaking and other fixed-width spaces as a space. Every name lookup folds through
 * this (by way of `normName`), so “Ak’thar” finds “Ak'thar”; what is written in prose is never changed by it.
 */
export function foldTypography(s: string): string {
  return s.replace(APOSTROPHES, "'").replace(DASHES, '-').replace(SPACES, ' ');
}
const APOSTROPHES = /[’‘ʼ′‛]/gu;
const DASHES = /[–—‐‑‒―]/gu;
const SPACES = /[\u00A0\u2007\u202F\u2000-\u200A\u205F\u3000]/gu;
/** W4h: a regular-expression class for each folded character, for finding a name's words as written. */
export const TYPOGRAPHIC_CLASS: Readonly<Record<string, string>> = {
  "'": "['’‘ʼ′‛]",
  '-': '[-–—‐‑‒―]',
};

export function normName(s: string): string {
  return foldTypography(s)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['`ʿʾ]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Particles that join the words of a name (lower case, between two capitalised words). */
const PARTICLES = new Set(
  'al el ul bint ibn bin binti abu umm ir ar von van der den de del della di da du la le no of'.split(' '),
);
/** A particle written onto the next word (“al-Khalid”, “ibn-Rashid”, “ar-Rahim”). */
const PREFIXED = /^(?:al|el|ul|ar|as|ad|an|at|az|ash|ibn|bin|bint|abu)[-‐]\p{Lu}/u;
/** Lower-case particles a name can open with (written so: “ibn Rashid”, not “Ibn”). */
const LEADING = new Set(['ibn', 'bin', 'bint', 'binti', 'abu', 'umm', 'von', 'van', 'ir', 'ar']);
const ROMAN = /^(?:[IVX]{1,5}|L?X{0,3}[IVX]{0,4})$/u;

/**
 * Ordinals and numbers: part of the term they open (“the Third Age Collapse”, “the Fifth Fleet”), never set aside to
 * leave a fragment of it. At a sentence's start such a run is found only by the dictionary.
 */
const ORDINALS = new Set(
  'one two three four five six seven eight nine ten first second third fourth fifth sixth seventh eighth ninth tenth last next'.split(
    ' ',
  ),
);
/** An Age or era named by its ordinal (“the Third Age”): the calendar's, never an entity's name. */
const AGE = new RegExp(`^(?:${[...ORDINALS].join('|')}|\\d+(?:st|nd|rd|th)?) (?:age|era|epoch)$`, 'u');

/** Words that, opening a sentence, are not part of the name that follows them. */
const STARTERS = new Set(
  (
    'the a an in on at by for from with after before during under when while although though his her their its this ' +
    'that these those both each every many some most all no not but and or as if since until unlike like despite among ' +
    'between through throughout over into upon within without however meanwhile later eventually today here there ' +
    'then once only even also thus yet so such it he she they we i you our my your who whom whose what which where why ' +
    'how following according near beyond against toward towards around about above below beside besides across along ' +
    'behind inside outside onto per via whereas whether because unless than few several neither either another other ' +
    'any much more less instead perhaps indeed still already ' +
    'soon now never always often sometimes rarely nevertheless nonetheless furthermore moreover therefore hence ' +
    'together alongside amid amidst beneath ever'
  ).split(' '),
);
/** Titles and honorifics: what follows one is a name, wherever it stands. */
const TITLES = new Set(
  (
    'sultan sultana emir emira amir amira emperor empress king queen prince princess lord lady shah shahbanu shahzade ' +
    'khan khatun khagan hatun begum caliph sheikh sheikha vizier pasha bey satrap duke duchess count countess baron ' +
    'baroness sir dame saint st general admiral captain commander master mistress priest priestess grand high raja ' +
    'rani maharaja maharani shogun daimyo regent archon tsar tsarina kaiser chancellor magister abbot abbess bishop ' +
    'archbishop patriarch matriarch elder sayyid sharif mirza agha effendi hanim marquess marquis viscount consort ' +
    // W4d.2: ranks and offices (BR-002): “Lieutenant” alone is no name; “Lieutenant Harrow” finds Harrow.
    'lieutenant colonel major sergeant corporal commodore marshal brigadier ensign midshipman boatswain quartermaster ' +
    'governor ambassador envoy consul legate prefect tribune centurion warden magistrate chamberlain herald knight squire ' +
    'senator minister secretary steward lieutenant-commander rear-admiral vice-admiral field-marshal'
  ).split(' '),
);

/** TOOL-7 (issue #340): whether a word (lower case) is a title, rank or office (“regent”, “lieutenant”). */
export const isTitle = (word: string): boolean => TITLES.has(word);

export interface NameHit {
  /** The name as written. */
  readonly name: string;
  readonly norm: string;
  /** The sentence it stands in (for showing the author). */
  readonly sentence: string;
  /** How it was found. */
  readonly via: 'run' | 'dictionary' | 'title';
}

/** Is a name (normalised) in the wiki's dictionary? */
export type InDictionary = (norm: string, raw: string) => boolean;

/** What the recogniser may ask of the wiki (all but `inDictionary` optional: without them it judges by shape alone). */
export interface NameContext {
  readonly inDictionary: InDictionary;
  readonly calendarWords?: ReadonlySet<string>;
  /** W4d.2: the entities (ids) a name names exactly, or the people whose name holds this one word (“Alvina”). */
  readonly knownAs?: (raw: string) => ReadonlySet<number>;
  /** W4d.2: does some entity's name hold these words together (“Lin Su” in “Lin Su”)? */
  readonly withinName?: (raw: string) => boolean;
  /** W4d.2: a document's label that several documents share (“Biography”, “Vessel Profile”). */
  readonly isDocumentLabel?: (norm: string) => boolean;
  /** W4d.2: a known culture's or polity's word (“Tianluan”); `adjectival` when a lower-case word follows it. */
  readonly isAdjective?: (word: string, adjectival: boolean) => boolean;
  /**
   * FB-148: an artist recorded on an image (normalised): a person of our world, never an entity, so never a name to
   * link, stub or mark. A name the wiki also knows as an entity's stays a name.
   */
  readonly isArtist?: (norm: string) => boolean;
}

/** A name normalised with its possessives set aside (“Tarihm's Honour” = “Tarihm Honour”). */
export function bareName(s: string): string {
  return normName(foldTypography(s).replace(/(\p{L})'s(?![\p{L}\p{N}])/gu, '$1'));
}

interface Word {
  /** The word as a name is looked up: a possessive set aside. */
  readonly text: string;
  /** As written (a possessive kept): a name's inner words keep theirs (“Tarihm's Honour”). */
  readonly raw: string;
  /** It ends in a possessive (“Su's”, “the Sultans’”). */
  readonly poss: boolean;
  /** Its place in its sentence (0: the sentence's first word). */
  readonly index: number;
  /** A break before it that ends a run but not the sentence (a comma, a mention, a bracket). */
  readonly gapBefore: boolean;
}

interface Sentence {
  readonly words: Word[];
  readonly text: string;
}

const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’‐-]*/gu;

/** A run of inlines split into sentences of words; mentions and fact references are gaps, never words. */
function sentencesOf(run: readonly Inline[]): Sentence[] {
  const out: Sentence[] = [];
  let words: Word[] = [];
  let text = '';
  let gap = false;
  const end = () => {
    if (words.length || text.trim()) out.push({ words, text: text.trim() });
    words = [];
    text = '';
    gap = false;
  };
  for (const i of run) {
    if (i.type === 'mention' || i.type === 'fact') {
      text += i.type === 'mention' ? i.words : '…';
      gap = true;
      // A mention or fact reference stands in the sentence: the next word does not begin it.
      if (words.length === 0) words.push({ text: '', raw: '', poss: false, index: 0, gapBefore: true });
      continue;
    }
    if (i.type !== 'text') {
      end();
      continue;
    }
    const s = i.text;
    let last = 0;
    for (const m of s.matchAll(/([.!?…]+["'”’)\]]*)(?=\s|$)|\n/gu)) {
      const piece = s.slice(last, m.index + m[0].length);
      pushWords(piece);
      end();
      last = m.index + m[0].length;
    }
    pushWords(s.slice(last));
  }
  end();
  return out.map((x) => ({ ...x, words: x.words.filter((w) => w.text !== '') }));

  function pushWords(piece: string) {
    text += piece;
    let at = 0;
    for (const m of piece.matchAll(WORD)) {
      const between = piece.slice(at, m.index);
      if (/[,;:()[\]{}"“”«»—–/|]/u.test(between) || /(?:^|\s)['‘’]/u.test(between)) gap = true;
      const w = stripPossessive(m[0]);
      const raw = m[0].replace(/['’‐-]+$/u, '');
      const poss = w !== raw.replace(/['’‐-]+$/u, '') || /\p{L}s['’]$/u.test(m[0]);
      // The word right after a mention that opens the sentence stands where a sentence's first word does: capitalised
      // there, it may only be starting the sentence (“[[Soraya]] Was …” after a sentence ended before the mention).
      const afterOpening = words.length === 1 && words[0]!.text === '' && words[0]!.index === 0;
      words.push({ text: w, raw, poss, index: afterOpening ? 0 : words.length, gapBefore: gap });
      gap = false;
      at = m.index + m[0].length;
    }
    if (/[,;:()[\]{}"“”«»—–/|]/u.test(piece.slice(at))) gap = true;
  }
}

/**
 * W3b.2: a word as a name is looked up: trailing apostrophes and hyphens dropped, and a possessive (“Mehrana’s”,
 * “Scriptorium's”, “the Sultans’”) set aside.
 */
export function stripPossessive(word: string): string {
  return word.replace(/['’]s$/u, '').replace(/['’‐-]+$/u, '');
}

/** FB-139: a lower-case prefix joined to a capitalised word (“no-Hoshi”), not one of the particles {@link PREFIXED} reads. */
const JOINED = /^\p{Ll}+[-‐]\p{Lu}/u;

const isCap = (w: string) =>
  (/^\p{Lu}/u.test(w) && !(w.length >= 2 && /^[\p{Lu}\p{N}]+$/u.test(w) && !ROMAN.test(w))) ||
  PREFIXED.test(w);

/**
 * The proper names in a block's prose. `calendarWords` are the calendar's month and weekday names (lower case);
 * `inDictionary` says whether a name is an entity's name, former name or alias.
 */
export function namesIn(content: BlockContent, o: NameContext): NameHit[] {
  const heading = content.type === 'heading';
  const out: NameHit[] = [];
  for (const run of runsOf(content))
    for (const s of sentencesOf(run)) for (const h of namesInSentence(s, heading, o)) out.push(h);
  return out;
}

function namesInSentence(s: Sentence, heading: boolean, o: NameContext): NameHit[] {
  const out: NameHit[] = [];
  const ws = s.words;
  let i = 0;
  /** Where the last run ended: a name's leading particles never reach back into it. */
  let floor = 0;
  while (i < ws.length) {
    if (!isCap(ws[i]!.text)) {
      i++;
      continue;
    }
    // A run: capitalised words, joined by particles and followed by a regnal number. A name may open with a lower-case
    // particle (“ibn Rashid”, “von Arnsberg”): the particles just before it, unbroken, are its own.
    const run: Word[] = [ws[i]!];
    for (let b = i - 1; b >= floor && !ws[b + 1]!.gapBefore && LEADING.has(ws[b]!.text); b--)
      run.unshift(ws[b]!);
    let j = i + 1;
    while (j < ws.length && !ws[j]!.gapBefore) {
      const w = ws[j]!.text;
      if (isCap(w) || ROMAN.test(w)) {
        run.push(ws[j]!);
        j++;
        continue;
      }
      // FB-139: a lower-case prefix joined to a capital (“Tamae no-Hoshi”) carries the run on when the dictionary holds
      // the whole run, so the name is read whole and never as its first word alone.
      if (JOINED.test(w) && known([...run, ws[j]!], o)) {
        run.push(ws[j]!);
        j++;
        continue;
      }
      // Particles: kept only when a capitalised word follows them (“Nahla Abd al-Khalid”, “Lord of the Seas”).
      let k = j;
      while (
        k < ws.length &&
        !ws[k]!.gapBefore &&
        (PARTICLES.has(ws[k]!.text.toLowerCase()) ||
          (ws[k - 1]?.text.toLowerCase() === 'of' && ws[k]!.text === 'the'))
      )
        k++;
      if (k > j && k < ws.length && !ws[k]!.gapBefore && isCap(ws[k]!.text)) {
        for (let x = j; x <= k; x++) run.push(ws[x]!);
        j = k + 1;
        continue;
      }
      break;
    }
    i = j;
    floor = j;
    // Used as an adjective: a lower-case word follows, unbroken (“a Tianluan frigate”).
    const next = ws[j];
    const adjectival =
      !!next && !next.gapBefore && /^\p{Ll}/u.test(next.text) && !PARTICLES.has(next.text.toLowerCase());
    out.push(...judgeRun(run, s, heading, o, adjectival));
  }
  return out;
}

function judgeRun(
  run: Word[],
  s: Sentence,
  heading: boolean,
  o: NameContext,
  adjectival: boolean,
): NameHit[] {
  let words = run.slice();
  let atStart = words[0]!.index === 0;
  let titled = false;
  // Leading common words and titles are set aside (a title says what follows is a name). An ordinal is not: it is part
  // of the term it opens (“Third Age Collapse”).
  while (words.length) {
    const lw = words[0]!.text.toLowerCase();
    if (TITLES.has(lw)) {
      titled = true;
      words = words.slice(1);
      atStart = false;
      continue;
    }
    if (STARTERS.has(lw)) {
      words = words.slice(1);
      atStart = false;
      continue;
    }
    break;
  }
  // No particle or number begins or ends a name, but a lower-case one that names open with (“ibn Rashid”).
  while (
    words.length > 1 &&
    ((PARTICLES.has(words[0]!.text.toLowerCase()) && !LEADING.has(words[0]!.text)) ||
      ROMAN.test(words[0]!.text))
  )
    words = words.slice(1);
  if (words.length === 1 && (PARTICLES.has(words[0]!.text.toLowerCase()) || ROMAN.test(words[0]!.text)))
    return [];
  while (words.length && PARTICLES.has(words[words.length - 1]!.text.toLowerCase()))
    words = words.slice(0, -1);
  if (words.length === 0) return [];
  if (heading || atStart) return fromDictionary(words, s, o);
  const out: NameHit[] = [];
  const pieces = splitAtPossessives(words, o);
  pieces.forEach((piece, k) => {
    for (const part of splitAdjacent(piece, o)) {
      const h = judgePiece(part, s, o, titled && k === 0, adjectival && k === pieces.length - 1);
      if (h) out.push(h);
    }
  });
  return out;
}

/** A name's words as a name: inner words as written (“Tarihm's Honour”), the last with its possessive set aside. */
const nameText = (ws: readonly Word[]) => ws.map((w, k) => (k < ws.length - 1 ? w.raw : w.text)).join(' ');

const hitOf = (ws: readonly Word[], s: Sentence, via: NameHit['via']): NameHit => {
  const name = nameText(ws);
  return { name, norm: normName(name), sentence: s.text, via };
};

const known = (ws: readonly Word[], o: NameContext) => {
  const t = nameText(ws);
  return o.inDictionary(normName(t), t);
};

/**
 * W4d.2 (BR-017, BR-021): a possessive inside a run. The whole run, apostrophe kept, when the dictionary knows it
 * (“Tarihm's Honour”); split after the possessive when the words before it are a name it knows (“Mehrana's Navy”);
 * otherwise whole, apostrophe kept: a new name that carries one.
 */
function splitAtPossessives(words: Word[], o: NameContext): Word[][] {
  const at = words.findIndex((w, k) => w.poss && k < words.length - 1);
  if (at < 0) return [words];
  if (known(words, o)) return [words];
  const left = words.slice(0, at + 1);
  if (!known(left, o) && !o.knownAs?.(nameText(left)).size && !o.knownAs?.(words[at + 1]!.text).size)
    return [words];
  return [left, ...splitAtPossessives(words.slice(at + 1), o)];
}

/**
 * W4d.2 (BR-021): two names side by side. A run the dictionary does not know, of no particles or numbers, splits in two
 * when each side is a name, or a word of one, of entities the other side does not name, and no entity's name holds the
 * two together (“told Alvina Su's name”: Alvina of Alvina Keating, Su of Lin Su).
 */
function splitAdjacent(words: Word[], o: NameContext): Word[][] {
  if (words.length < 2 || !o.knownAs || known(words, o)) return [words];
  if (words.some((w) => PARTICLES.has(w.text.toLowerCase()) || PREFIXED.test(w.text) || ROMAN.test(w.text)))
    return [words];
  if (o.withinName?.(nameText(words))) return [words];
  for (let k = 1; k < words.length; k++) {
    const a = o.knownAs(nameText(words.slice(0, k)));
    const b = o.knownAs(nameText(words.slice(k)));
    if (!a.size || !b.size || [...a].some((id) => b.has(id))) continue;
    return [...splitAdjacent(words.slice(0, k), o), ...splitAdjacent(words.slice(k), o)];
  }
  return [words];
}

/** A run within a sentence, its titles set aside: a name, or nothing when it is only a label, a rank or an Age. */
function judgePiece(
  words: Word[],
  s: Sentence,
  o: NameContext,
  titled: boolean,
  adjectival: boolean,
): NameHit | null {
  if (!words.length) return null;
  if (o.calendarWords && words.every((w) => o.calendarWords!.has(w.text.toLowerCase()))) return null;
  const norm = normName(nameText(words));
  if (AGE.test(norm)) return null;
  if (titled) return hitOf(words, s, 'title');
  // A single capitalised word is a name unless it is only a capitalised common word: “I”, a letter.
  if (words.length === 1 && words[0]!.text.length < 2) return null;
  if (!known(words, o)) {
    if (o.isDocumentLabel?.(norm)) return null;
    if (o.isArtist?.(norm)) return null;
    if (words.length === 1 && o.isAdjective?.(words[0]!.text, adjectival)) return null;
  }
  return hitOf(words, s, 'run');
}

/** At a sentence's start, or in a heading: only the dictionary finds names (the longest run it knows, left to right). */
function fromDictionary(words: Word[], s: Sentence, o: NameContext): NameHit[] {
  if (o.calendarWords && words.every((w) => o.calendarWords!.has(w.text.toLowerCase()))) return [];
  const found: NameHit[] = [];
  let a = 0;
  while (a < words.length) {
    let matched = 0;
    for (let b = Math.min(words.length, a + 6); b > a; b--) {
      if (known(words.slice(a, b), o)) {
        matched = b - a;
        break;
      }
    }
    if (matched) {
      found.push(hitOf(words.slice(a, a + matched), s, 'dictionary'));
      a += matched;
    } else a++;
  }
  return found;
}

// ------------------------------------------------------------------------------------------------- the dictionary

export interface NamedEntity {
  readonly uid: string;
  readonly id: number;
  readonly type: string;
  readonly name: string;
}

/**
 * The wiki's dictionary of names: every name an entity has held and every alias, looked up through the facts' full-text
 * index (never loaded whole). A life's names count for its person. Results are cached for the dictionary's lifetime
 * (one revision's checks).
 */
export class NameDictionary {
  private readonly cache = new Map<string, NamedEntity[]>();
  private readonly words = new Map<string, NamedEntity[]>();
  private readonly within = new Map<string, boolean>();
  private readonly find;
  private readonly person;
  private readonly findPart;
  private readonly surnames;
  private readonly held = new Map<string, NamedEntity[]>();

  constructor(
    private readonly db: Db,
    private readonly wikiId: number,
  ) {
    this.find = db.prepare<
      [string, number],
      {
        value_text: string;
        property: string;
        id: number;
        uid: string;
        type_key: string;
        display_name: string;
        person_id: number | null;
      }
    >(
      `SELECT f.value_text, f.property, e.id, e.uid, e.type_key, e.display_name, e.person_id
         FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid JOIN entities e ON e.id = f.subject_id
        WHERE facts_fts MATCH ? AND f.wiki_id = ? AND f.deleted = 0 AND f.property IN ('name', 'alias')
          AND e.deleted = 0 LIMIT 200`,
    );
    this.person = db.prepare<
      [number],
      { id: number; uid: string; type_key: string; display_name: string; deleted: number }
    >('SELECT id, uid, type_key, display_name, deleted FROM entities WHERE id = ?');
    this.findPart = db.prepare<
      [string, number],
      {
        value_text: string;
        property: string;
        id: number;
        uid: string;
        type_key: string;
        display_name: string;
        person_id: number | null;
      }
    >(
      `SELECT f.value_text, f.property, e.id, e.uid, e.type_key, e.display_name, e.person_id
         FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid JOIN entities e ON e.id = f.subject_id
        WHERE facts_fts MATCH ? AND f.wiki_id = ? AND f.deleted = 0 AND f.property = 'given_name'
          AND e.deleted = 0 LIMIT 200`,
    );
    this.surnames = db.prepare<[number, number], { value_text: string }>(
      `SELECT f.value_text FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE (e.id = ? OR e.person_id = ?) AND e.deleted = 0 AND f.deleted = 0 AND f.property = 'surname'
          AND f.value_text IS NOT NULL`,
    );
  }

  /** Name facts whose words hold these, in order, a possessive's “s” allowed between them. */
  private rows(raw: string) {
    // W4h (ADR 0147, FB-058): the name as written and folded; the index reads a modifier apostrophe (ʼ) as a letter.
    const variants = new Map<string, string[]>();
    for (const v of [raw, foldTypography(raw)]) {
      const tokens = ftsTokens(v);
      if (tokens.length) variants.set(tokens.join(' '), tokens);
    }
    const rows: ReturnType<typeof this.find.all> = [];
    const seen = new Set<string>();
    const add = (q: string) => {
      for (const r of this.find.all(q, this.wikiId))
        if (!seen.has(`${r.id}:${r.value_text}`)) {
          seen.add(`${r.id}:${r.value_text}`);
          rows.push(r);
        }
    };
    for (const tokens of variants.values()) {
      add(`"${tokens.join(' ')}"`);
      // W4d.2 (BR-017): “Tarihm Honour” finds “Tarihm's Honour” (the index reads “Tarihm's” as two words).
      if (tokens.length > 1) add(`NEAR(${tokens.map((t) => `"${t}"`).join(' ')}, ${tokens.length - 1})`);
    }
    return rows;
  }

  /** A life's name counts for its person. */
  private entityOf(r: {
    id: number;
    uid: string;
    type_key: string;
    display_name: string;
    person_id: number | null;
  }) {
    let e: NamedEntity = { uid: r.uid, id: r.id, type: r.type_key, name: r.display_name };
    if (r.person_id !== null) {
      const p = this.person.get(r.person_id);
      if (p && p.deleted === 0) e = { uid: p.uid, id: p.id, type: p.type_key, name: p.display_name };
    }
    return e;
  }

  /**
   * The entities a name names (normalised equality, a possessive inside it or not: “Tarihm's Honour” and “Tarihm
   * Honour” are one name), persons for lives.
   */
  lookup(raw: string): NamedEntity[] {
    const norm = normName(raw);
    const hit = this.cache.get(norm);
    if (hit) return hit;
    const bare = bareName(raw);
    const seen = new Map<number, NamedEntity>();
    for (const r of this.rows(raw)) {
      if (normName(r.value_text) !== norm && bareName(r.value_text) !== bare) continue;
      // W3b.2: a placeholder alias (“None established”, from imports before w3b-3) is no name.
      if (r.property === 'alias' && isPlaceholderName(r.value_text)) continue;
      const e = this.entityOf(r);
      seen.set(e.id, e);
    }
    const out = [...seen.values()];
    this.cache.set(norm, out);
    return out;
  }

  has: InDictionary = (_norm, raw) => this.lookup(raw).length > 0;

  /**
   * W4d.2 (BR-001, BR-009, BR-021): the entities with a name holding these words, in order, as whole words (“Viceroy”
   * of HMS Viceroy, “Alvina” of Alvina Keating), persons for lives.
   */
  partOf(raw: string): NamedEntity[] {
    const bare = bareName(raw);
    const hit = this.words.get(bare);
    if (hit) return hit;
    const seen = new Map<number, NamedEntity>();
    if (bare)
      for (const r of this.rows(raw)) {
        if (!` ${bareName(r.value_text)} `.includes(` ${bare} `)) continue;
        if (r.property === 'alias' && isPlaceholderName(r.value_text)) continue;
        const e = this.entityOf(r);
        seen.set(e.id, e);
      }
    const out = [...seen.values()];
    this.words.set(bare, out);
    return out;
  }

  /**
   * W4d.2: the ids a name names exactly, or, for one word, the people whose name holds it (a given name or a surname:
   * “Alvina” of Alvina Keating). Only people's: “Sea” is a word of many places' names, never a reference by itself.
   */
  knownAs = (raw: string): ReadonlySet<number> => {
    const exact = this.lookup(raw);
    const ids = new Set(exact.map((e) => e.id));
    if (!ids.size && !/\s/u.test(raw.trim()))
      for (const e of this.partOf(raw)) if (PEOPLE.has(e.type)) ids.add(e.id);
    return ids;
  };

  /**
   * FB-137: the entities that hold a name, for whether a remembered “not an entity” still applies to it: those with it
   * as a name or an alias, those with it as a given name, and, for one word, the people with it as a word of their name
   * unless it is only their surname (a surname fact of the person or a life says so). Persons for lives.
   */
  holders = (raw: string): NamedEntity[] => {
    const bare = bareName(raw);
    const hit = this.held.get(bare);
    if (hit) return hit;
    const seen = new Map<number, NamedEntity>();
    for (const e of this.lookup(raw)) seen.set(e.id, e);
    const tokens = ftsTokens(foldTypography(raw));
    if (bare && tokens.length)
      for (const r of this.findPart.all(`"${tokens.join(' ')}"`, this.wikiId))
        if (bareName(r.value_text) === bare) {
          const e = this.entityOf(r);
          seen.set(e.id, e);
        }
    if (bare && !/\s/u.test(bare))
      for (const e of this.partOf(raw)) {
        if (!PEOPLE.has(e.type) || seen.has(e.id)) continue;
        const surname = this.surnames.all(e.id, e.id).some((s) => bareName(s.value_text) === bare);
        if (!surname) seen.set(e.id, e);
      }
    const out = [...seen.values()];
    this.held.set(bare, out);
    return out;
  };

  /** W4d.2: does some entity's name hold these words together, beyond being exactly them? */
  withinName = (raw: string): boolean => {
    const bare = bareName(raw);
    const hit = this.within.get(bare);
    if (hit !== undefined) return hit;
    const out = this.partOf(raw).length > 0;
    this.within.set(bare, out);
    return out;
  };
}

const PEOPLE = new Set(['character', 'incarnation']);

/** A name's words as the full-text index reads them (an apostrophe parts “Tarihm's” into two). */
function ftsTokens(raw: string): string[] {
  return raw
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((t) => t.replace(/"/g, ''));
}

/**
 * W4d.2 (ADR 0129): everything the recogniser asks of a wiki, for one pass of checks: its dictionary, its calendar's
 * words, the labels its documents share, and the words of its cultures and polities.
 */
export function nameContext(
  db: Db,
  wikiId: number,
  dict: NameDictionary,
  calendarWords: ReadonlySet<string>,
  inDictionary: InDictionary = dict.has,
): NameContext {
  let labels: Set<string> | null = null;
  let vocabulary: Set<string> | null = null;
  let artists: Set<string> | null = null;
  const stems = new Map<string, boolean>();
  const prefix = db.prepare<[string, number], { value_text: string }>(
    `SELECT f.value_text FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid JOIN entities e ON e.id = f.subject_id
      WHERE facts_fts MATCH ? AND f.wiki_id = ? AND f.deleted = 0 AND f.property IN ('name', 'alias') AND e.deleted = 0
        AND e.type_key NOT IN ('character', 'incarnation', 'image', 'relationship', 'event') LIMIT 50`,
  );
  return {
    inDictionary,
    calendarWords,
    knownAs: dict.knownAs,
    withinName: dict.withinName,
    isDocumentLabel: (norm) => {
      labels ??= new Set(
        db
          .prepare<[number], { name: string }>(
            'SELECT name FROM documents WHERE wiki_id = ? AND deleted = 0 GROUP BY lower(name) HAVING COUNT(*) >= 2',
          )
          .all(wikiId)
          .map((r) => normName(r.name)),
      );
      return labels.has(norm);
    },
    isArtist: (norm) => {
      // “Tam (pixiv12345678)” is found in prose as “Tam”: the name before a bracketed handle counts too.
      artists ??= new Set(
        db
          .prepare<[number], { t: string }>(
            `SELECT DISTINCT f.value_text AS t FROM facts f JOIN entities e ON e.id = f.subject_id
              WHERE f.wiki_id = ? AND f.property = 'artist' AND f.deleted = 0 AND e.deleted = 0 AND f.value_text IS NOT NULL`,
          )
          .all(wikiId)
          .flatMap((r) => [normName(r.t), normName(r.t.replace(/\s*\(.*\)\s*$/u, '').replace(/^@/u, ''))])
          .filter((n) => n.length > 0),
      );
      return artists.has(norm);
    },
    isAdjective: (word, adjectival) => {
      const w = normName(word);
      vocabulary ??= new Set(
        db
          .prepare<[number], { value_text: string }>(
            `SELECT DISTINCT COALESCE(f.value_text, v.display_name) AS value_text FROM facts f
               LEFT JOIN entities v ON v.id = f.value_entity
              WHERE f.wiki_id = ? AND f.deleted = 0 AND COALESCE(f.value_text, v.display_name) IS NOT NULL
               AND f.property IN ('culture', 'species')`,
          )
          .all(wikiId)
          .map((r) => normName(r.value_text)),
      );
      if (vocabulary.has(w)) return true;
      if (!adjectival) return false;
      // “Tianluan” of Tianluo, “Menkheti” of Menkhet: a polity's, place's or people's name with its ending changed.
      for (const end of ['ian', 'ean', 'an', 'ese', 'ish', 'ic', 'ite', 'i', 'n']) {
        if (!w.endsWith(end)) continue;
        const stem = w.slice(0, -end.length);
        if (stem.length < 4 || /\s/u.test(stem)) continue;
        let found = stems.get(stem);
        if (found === undefined) {
          found = prefix.all(`${stem}*`, wikiId).some((r) =>
            normName(r.value_text)
              .split(' ')
              .some((t) => t.startsWith(stem)),
          );
          stems.set(stem, found);
        }
        if (found) return true;
      }
      return false;
    },
  };
}

// ------------------------------------------------------------------------------------------------ near-duplicates

/** Levenshtein distance, stopping early once it passes `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/** How far apart two names of one type may be and still be near-duplicates: one edit, two for long names. */
export const nearLimit = (norm: string): number =>
  norm.replace(/ /g, '').length >= 10 ? 2 : norm.length >= 5 ? 1 : 0;
