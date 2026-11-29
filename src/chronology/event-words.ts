/**
 * v3 F14.2 (ADR 0084 amendment 2, A1): settling "it could be either" from the EVENT'S WORDS. When an old row and a
 * current row share a mention's date at its precision but describe different events, the mention's own words say which
 * one it means: "Mehrana departed Binbir on Selyros 40th, 4A 605" is about the departure (the current row), "the
 * household was told of the return on Selyros 40th, 4A 605" about the old row now on Frostmoot 2nd, 4A 604.
 *
 * Content words are the words left once stop words, numbers, the calendar's month, weekday and era words and the
 * calendar words (day, week, year, age…) are taken out, each reduced to a short stem (departed, departs and departure
 * are one word). A candidate row's words are its event text (the Historical Event cell, before and after the migration);
 * the mention's are its sentence (or table cell, or sidebar field), widened to the whole block when the sentence is
 * short. Each candidate scores the rarity-weighted overlap (IDF over the in-scope units of the run). One side wins
 * CLEARLY only when its best score is at least {@link EVENT_WORDS_MARGIN} times the other side's. Pure: no request.
 */
import type { Calendar } from '../calendar/index.js';

/**
 * How clearly one side must win: its best score at least this many times the other side's (and above nothing). Two:
 * a sentence about an event shares most of its rare words with that event's row, while a coincidental shared word is
 * rarely worth half of that; with IDF weights a single common word ("city") cannot outweigh one rare name ("Mehrana").
 * Tested on each side (test/f14/event-words.test.ts). Not a setting (the brief: a constant of the module).
 */
export const EVENT_WORDS_MARGIN = 2;

/** A sentence with fewer content words than this is widened to its whole block (or row, or field). */
export const MIN_CONTEXT_WORDS = 4;

const STOP = new Set(
  `a about above after again against all also am an and any are as at be because been before being below between both
  but by can could did do does doing done down during each either else ever every few for from further had has have
  having he her here hers herself him himself his how however i if in into is it its itself just least less let like
  made make many may me might more most much must my myself near neither no nor not now of off often on once one only
  onto or other others our ours ourselves out over own per perhaps rather same she should since so some still such
  than that the their theirs them themselves then there these they this those though through thus till to too toward
  towards under until up upon us very via was we were what whatever when whenever where whereas wherever whether which
  while who whom whose why will with within without would yet you your yours yourself yourselves
  c ca circa approx approximately around roughly nearly almost late early mid later earlier
  first second third fourth fifth last next former latter new old`
    .split(/\s+/u)
    .filter((w) => w !== ''),
);

/** Words of the calendar itself: they say when, never what. */
const CALENDAR_WORDS = new Set(
  `day days daily week weeks weekly month months monthly year years yearly decade decades century centuries
  millennium millennia age ages era eras epoch epochs epochal calendar calendars date dates dated kcy reckoning
  morning evening night noon midday midnight dawn dusk spring summer autumn winter season seasons`
    .split(/\s+/u)
    .filter((w) => w !== ''),
);

const SUFFIXES: readonly (readonly [string, string])[] = [
  ['ations', ''],
  ['ation', ''],
  ['ments', ''],
  ['ment', ''],
  ['ings', ''],
  ['ing', ''],
  ['edly', ''],
  ['ies', 'y'],
  ['ied', 'y'],
  ['ed', ''],
  ['es', ''],
  ['ure', ''],
  ['ion', ''],
  ['al', ''],
  ['ly', ''],
  ['s', ''],
];

/** A word's stem: a light suffix taken off (leaving at least four letters), then its first six letters. */
export function stem(word: string): string {
  let w = word;
  for (const [suffix, put] of SUFFIXES) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 4) {
      w = `${w.slice(0, -suffix.length)}${put}`;
      break;
    }
  }
  return w.slice(0, 6);
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

const CALENDAR_STEMS = new WeakMap<Calendar, ReadonlySet<string>>();

/** The calendar's own words (its months, weekdays and eras' abbreviations), folded. */
function calendarWords(cal: Calendar | null): ReadonlySet<string> {
  if (!cal) return new Set();
  let s = CALENDAR_STEMS.get(cal);
  if (!s) {
    const def = cal.engine.definition;
    s = new Set(
      [
        ...def.months.map((m) => m.name),
        ...(def.weekdays ?? []).map((w) => w.name),
        ...cal.engine.eras.map((e) => e.abbr),
      ]
        .flatMap((x) => fold(x).split(/[^\p{L}\p{N}]+/u))
        .filter((x) => x !== ''),
    );
    CALENDAR_STEMS.set(cal, s);
  }
  return s;
}

/** A text's content words, as stems (each once). */
export function contentWords(text: string, cal: Calendar | null): Set<string> {
  const out = new Set<string>();
  const own = calendarWords(cal);
  for (const raw of fold(text).split(/[^\p{L}\p{N}'’]+/u)) {
    const w = raw.replace(/^['’]+|['’]+$/gu, '').replace(/['’]s$/u, '');
    if (w.length < 3 || /\p{N}/u.test(w)) continue;
    if (STOP.has(w) || CALENDAR_WORDS.has(w) || own.has(w)) continue;
    out.add(stem(w));
  }
  return out;
}

/** Document frequencies over a run's in-scope units: each word's rarity (IDF). */
export class WordWeights {
  private readonly df = new Map<string, number>();
  private n = 0;

  /** One unit's words. */
  add(words: ReadonlySet<string>): void {
    this.n++;
    for (const w of words) this.df.set(w, (this.df.get(w) ?? 0) + 1);
  }

  get units(): number {
    return this.n;
  }

  /** A smoothed IDF: a word in no unit weighs most, a word in every unit least (never nothing). */
  idf(word: string): number {
    return Math.log((this.n + 1) / ((this.df.get(word) ?? 0) + 1)) + 1;
  }
}

/** A candidate's score: the rarity-weighted words it shares with the mention's context. */
export function eventScore(context: ReadonlySet<string>, row: ReadonlySet<string>, w: WordWeights): number {
  let s = 0;
  for (const x of context) if (row.has(x)) s += w.idf(x);
  return s;
}

export type EventVerdict = 'old' | 'current' | 'tie';

/** Which side wins clearly (its best score at least {@link EVENT_WORDS_MARGIN} times the other's), or a tie. */
export function eventVerdict(oldScore: number, currentScore: number): EventVerdict {
  if (currentScore > 0 && currentScore >= EVENT_WORDS_MARGIN * oldScore) return 'current';
  if (oldScore > 0 && oldScore >= EVENT_WORDS_MARGIN * currentScore) return 'old';
  return 'tie';
}

/** An event text shortened to about `n` characters for a message: its end, after a word boundary, with "…" before. */
export function shortEvent(text: string, n = 60): string {
  const t = text
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:…|\.\.\.)\s*/u, '')
    .replace(/[.;:,\s]+$/u, '');
  if (t.length <= n) return t;
  const tail = t.slice(t.length - n);
  const cut = tail.indexOf(' ');
  return `… ${cut >= 0 && cut < tail.length - 1 ? tail.slice(cut + 1) : tail}`;
}
