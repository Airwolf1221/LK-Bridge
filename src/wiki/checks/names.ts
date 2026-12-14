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
 */
import type { Db } from '../../db/open.js';
import { runsOf, type BlockContent, type Inline } from '../content.js';
import { isPlaceholderName } from '../import/identity-copies.js';

/** A name normalised for comparison: case, diacritics, hyphens, apostrophes and spacing ignored (“al-” = “Al ”). */
export function normName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’`ʿʾ]/gu, '')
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

/** Words that, opening a sentence, are not part of the name that follows them. */
const STARTERS = new Set(
  (
    'the a an in on at by for from with after before during under when while although though his her their its this ' +
    'that these those both each every many some most all no not but and or as if since until unlike like despite among ' +
    'between through throughout over into upon within without however meanwhile later eventually today here there ' +
    'then once only even also thus yet so such it he she they we i you our my your who whom whose what which where why ' +
    'how following according near beyond against toward towards around about above below beside besides across along ' +
    'behind inside outside onto per via whereas whether because unless than few several neither either another other ' +
    'one two three four five first second third last next any much more less instead perhaps indeed still already ' +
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
    'archbishop patriarch matriarch elder sayyid sharif mirza agha effendi hanim marquess marquis viscount consort'
  ).split(' '),
);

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

interface Word {
  readonly text: string;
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
      if (words.length === 0) words.push({ text: '', index: 0, gapBefore: true });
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
      // The word right after a mention that opens the sentence stands where a sentence's first word does: capitalised
      // there, it may only be starting the sentence (“[[Soraya]] Was …” after a sentence ended before the mention).
      const afterOpening = words.length === 1 && words[0]!.text === '' && words[0]!.index === 0;
      words.push({ text: w, index: afterOpening ? 0 : words.length, gapBefore: gap });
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

const isCap = (w: string) =>
  (/^\p{Lu}/u.test(w) && !(w.length >= 2 && /^[\p{Lu}\p{N}]+$/u.test(w) && !ROMAN.test(w))) ||
  PREFIXED.test(w);

/**
 * The proper names in a block's prose. `calendarWords` are the calendar's month and weekday names (lower case);
 * `inDictionary` says whether a name is an entity's name, former name or alias.
 */
export function namesIn(
  content: BlockContent,
  o: { inDictionary: InDictionary; calendarWords?: ReadonlySet<string> },
): NameHit[] {
  const heading = content.type === 'heading';
  const out: NameHit[] = [];
  for (const run of runsOf(content))
    for (const s of sentencesOf(run)) for (const h of namesInSentence(s, heading, o)) out.push(h);
  return out;
}

function namesInSentence(
  s: Sentence,
  heading: boolean,
  o: { inDictionary: InDictionary; calendarWords?: ReadonlySet<string> },
): NameHit[] {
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
    out.push(...judgeRun(run, s, heading, o));
  }
  return out;
}

function judgeRun(
  run: Word[],
  s: Sentence,
  heading: boolean,
  o: { inDictionary: InDictionary; calendarWords?: ReadonlySet<string> },
): NameHit[] {
  let words = run.slice();
  let atStart = words[0]!.index === 0;
  let titled = false;
  // Leading common words and titles are set aside (a title says what follows is a name).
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
  if (o.calendarWords && words.every((w) => o.calendarWords!.has(w.text.toLowerCase()))) return [];
  const text = (ws: Word[]) => ws.map((w) => w.text).join(' ');
  const hit = (ws: Word[], via: NameHit['via']): NameHit => ({
    name: text(ws),
    norm: normName(text(ws)),
    sentence: s.text,
    via,
  });
  if (titled && !heading) return [hit(words, 'title')];
  if (!atStart && !heading) {
    // A single capitalised word is a name unless it is only a capitalised common word: “I”, a letter.
    if (words.length === 1 && words[0]!.text.length < 2) return [];
    return [hit(words, 'run')];
  }
  // At a sentence's start, or in a heading: only the dictionary finds names (the longest run it knows, left to right).
  const found: NameHit[] = [];
  let a = 0;
  while (a < words.length) {
    let matched = 0;
    for (let b = Math.min(words.length, a + 6); b > a; b--) {
      const t = text(words.slice(a, b));
      if (o.inDictionary(normName(t), t)) {
        matched = b - a;
        break;
      }
    }
    if (matched) {
      found.push(hit(words.slice(a, a + matched), 'dictionary'));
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
  private readonly find;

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
  }

  /** The entities a name names (normalised equality), persons for lives. */
  lookup(raw: string): NamedEntity[] {
    const norm = normName(raw);
    const hit = this.cache.get(norm);
    if (hit) return hit;
    const tokens = norm.split(' ').filter(Boolean);
    let out: NamedEntity[] = [];
    if (tokens.length) {
      const seen = new Map<number, NamedEntity>();
      for (const r of this.find.all(`"${tokens.join(' ')}"`, this.wikiId)) {
        if (normName(r.value_text) !== norm) continue;
        // W3b.2: a placeholder alias (“None established”, from imports before w3b-3) is no name.
        if (r.property === 'alias' && isPlaceholderName(r.value_text)) continue;
        let e = { uid: r.uid, id: r.id, type: r.type_key, name: r.display_name };
        if (r.person_id !== null) {
          const p = this.db
            .prepare<
              [number],
              { id: number; uid: string; type_key: string; display_name: string; deleted: number }
            >('SELECT id, uid, type_key, display_name, deleted FROM entities WHERE id = ?')
            .get(r.person_id);
          if (p && p.deleted === 0) e = { uid: p.uid, id: p.id, type: p.type_key, name: p.display_name };
        }
        seen.set(e.id, e);
      }
      out = [...seen.values()];
    }
    this.cache.set(norm, out);
    return out;
  }

  has: InDictionary = (_norm, raw) => this.lookup(raw).length > 0;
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
