/**
 * W5b.2 (ADR 0141): likely duplicate events, as findings of kind `same_event`, never merged automatically.
 *
 * Two events are a likely pair when their dates can coincide (their positions overlap) and
 * - their names are similar (at least two words of substance in common, and most of them: Dice ≥ 0.6; or the same
 *   name), or
 * - they share a participant (a life counts as its person) and have the same date, as written.
 *
 * A span is paired with a point event only when the point lies within the span's first or last date and their names
 * are similar: the point is likely the span's start or end (“The Siege of Red Ford begins” and “The Siege of Red
 * Ford”). A point inside a span otherwise is a thing that happened during it, never a duplicate.
 *
 * Calibrated on the owner's three examples and their near misses (test/wiki/w5b2-same-event.test.ts): a participant
 * alone with dates that merely overlap would pair everything a person did in a year written “1A 25”, so the participant
 * alone needs the same date.
 *
 * A finding is keyed by the pair (`same_event:<uid>:<uid>`, in uid order) and stands on the older event. It closes when
 * the pair is no longer likely (an event redated or renamed, a participant changed) or one is merged into the other
 * (wiki_merge). An agent that finds them different resolves it with the reason “different events: …”: the pair is
 * remembered (`same_event_distinct`, migration 0026) and never raised again, until the owner reopens it on Review.
 */
import { describer } from '../asof.js';
import { spanBounds, isSpan, type DateSpec, type Range } from '../dates.js';
import type { WikiStore } from '../store.js';
import { Findings, type Found, type Reconciled } from './findings.js';
import type { Changed } from './live.js';

/** The reason an agent resolves a `same_event` finding with, when the two are different events. */
export const DIFFERENT_EVENTS = /^different events\s*:\s*\S/i;

/** One of an event's dates (an event may hold more than one: contested, or not yet put right). */
interface When {
  readonly lo: number;
  readonly hi: number;
  readonly date: DateSpec;
  readonly span: boolean;
}

interface Ev {
  readonly id: number;
  readonly uid: string;
  readonly name: string;
  /** Every live date it holds, in the order written. */
  readonly dates: readonly When[];
  /** From the earliest of them to the latest. */
  readonly lo: number;
  readonly hi: number;
  readonly words: ReadonlySet<string>;
  readonly plain: string;
  readonly people: ReadonlySet<number>;
}

const STOP = new Set([
  'a',
  'an',
  'the',
  'of',
  'and',
  'as',
  'at',
  'in',
  'on',
  'to',
  'for',
  'by',
  'with',
  'from',
  'into',
  'its',
  'his',
  'her',
  'their',
  'is',
  'was',
  'be',
]);

const plainOf = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** A word's plain stem: plurals and a possessive taken off (“divinities”, “divinity”). */
const stem = (w: string) =>
  w.length > 4 && w.endsWith('ies')
    ? `${w.slice(0, -3)}y`
    : w.length > 3 && w.endsWith('s')
      ? w.slice(0, -1)
      : w;

/** The words of substance in a name. */
export function nameWords(name: string): Set<string> {
  return new Set(
    plainOf(name)
      .split(' ')
      .filter((w) => w !== '' && !STOP.has(w))
      .map(stem),
  );
}

/**
 * TOOL-7 (issue #340, rule 9): the words that number an event among others of its name: ordinals (“First”, “2nd”),
 * Roman numerals (“II”) and numbers. Read from the plain words, so “Second Siege” is `second`.
 */
const ORDINAL =
  /^(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|last|final|\d+(?:st|nd|rd|th)?|[ivx]+)$/u;
const ORDINAL_VALUE = new Map(
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth'
    .split(' ')
    .map((w, i) => [w, i + 1]),
);
function roman(s: string): number | null {
  if (s === '' || !/^x{0,3}(?:ix|iv|v?i{0,3})$/u.test(s)) return null;
  const v: Record<string, number> = { i: 1, v: 5, x: 10 };
  let n = 0;
  for (let k = 0; k < s.length; k++) {
    const a = v[s[k]!]!;
    const b = v[s[k + 1] ?? ''] ?? 0;
    n += a < b ? -a : a;
  }
  return n;
}
/** A name's ordinals, each as its number (“Second” and “II” are both 2), or as its word (“last”). */
export function ordinalsOf(words: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const w of words) {
    if (!ORDINAL.test(w)) continue;
    const n =
      ORDINAL_VALUE.get(w) ?? (/^\d/u.test(w) ? parseInt(w, 10) : /^[ivx]+$/u.test(w) ? roman(w) : null);
    if (n === null && /^[ivx]+$/u.test(w)) continue;
    out.add(n === null ? w : String(n));
  }
  return out;
}

/** Whether two names are similar enough to be one event's (the same name; or two words in common, most of them). */
export function similarNames(a: ReadonlySet<string>, b: ReadonlySet<string>, pa = '', pb = ''): boolean {
  if (pa !== '' && pa === pb) return true;
  // TOOL-7 (rule 9): names that number their events differently (“First Siege”, “Second Siege”; “I”, “II”) are not
  // similar for that reason; the same ordinal, or none, is judged as before.
  // PERF-5: the words in common first, so most names (with too few) are never read for ordinals.
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  if (shared < 2 || (2 * shared) / (a.size + b.size) < 0.6) return false;
  const oa = ordinalsOf(a);
  const ob = ordinalsOf(b);
  return !(oa.size && ob.size && ![...oa].some((x) => ob.has(x)));
}

interface Pair {
  readonly why: 'names' | 'date and participant';
  readonly edge?: 'start' | 'end';
  readonly span?: Ev;
  /** The dates of the first event and the second that coincide. */
  readonly at: readonly [When, When];
}

const overlaps = (a: Range, b: Range) => a.lo < b.hi && b.lo < a.hi;
const within = (p: Range, r: Range) => p.lo >= r.lo && p.hi <= r.hi;

/** A pair's key: `same_event:<uid>:<uid>`, in uid order (a pair finding's, and a pair found different). */
const pairKey = (a: { uid: string }, b: { uid: string }) =>
  a.uid < b.uid ? `same_event:${a.uid}:${b.uid}` : `same_event:${b.uid}:${a.uid}`;

/** W5b.3 (ADR 0144): a stored occasion, as matched to the groups found now. */
interface OccasionRow {
  readonly id: number;
  readonly key: string;
  readonly state: 'open' | 'dismissed';
  readonly details: string;
}

/**
 * W5b.3 (ADR 0144): the participant-only links among events (`adj`, each with the date of its event that matched),
 * and the participant-only pairs already decided (found different, or dismissed).
 */
interface Graph {
  readonly adj: Map<number, Map<number, When>>;
  /** Each linked event's date that matched (the first link's), as its occasion tells it. */
  readonly at: Map<number, When>;
  readonly decided: [number, number][];
}

const newGraph = (): Graph => ({
  adj: new Map<number, Map<number, When>>(),
  at: new Map<number, When>(),
  decided: [],
});

function link(g: Graph, a: Ev, b: Ev, p: Pair): void {
  const side = (x: Ev, y: Ev, w: When) => {
    let m = g.adj.get(x.id);
    if (!m) g.adj.set(x.id, (m = new Map<number, When>()));
    m.set(y.id, w);
    if (!g.at.has(x.id)) g.at.set(x.id, w);
  };
  side(a, b, p.at[0]);
  side(b, a, p.at[1]);
}

/** The connected groups of a graph's links, each in event order, the groups in the order of their first event. */
function components(g: Graph): number[][] {
  const seen = new Set<number>();
  const out: number[][] = [];
  for (const start of [...g.adj.keys()].sort((x, y) => x - y)) {
    if (seen.has(start)) continue;
    const group: number[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const id = stack.pop()!;
      group.push(id);
      for (const o of g.adj.get(id)?.keys() ?? [])
        if (!seen.has(o)) {
          seen.add(o);
          stack.push(o);
        }
    }
    out.push(group.sort((x, y) => x - y));
  }
  return out;
}

const uniquePairs = (xs: readonly [number, number][]): [number, number][] => {
  const m = new Map<string, [number, number]>();
  for (const [x, y] of xs) {
    const p: [number, number] = x < y ? [x, y] : [y, x];
    m.set(`${p[0]}:${p[1]}`, p);
  }
  return [...m.values()];
};

/** PERF-5: how many events one check asks the date index for, each, before it reads the wiki's event dates once. */
export const DATES_ASKED = 4;

/**
 * PERF-5: the words of event names, by name, kept between checks (a name's words depend on the name alone). Reading the
 * wiki's event dates once works out the words of every event's name; kept, a later revision's check does not again.
 * Emptied when it holds {@link NAME_WORDS_KEPT} names.
 */
const NAME_WORDS = new Map<string, { readonly words: Set<string>; readonly plain: string }>();
const NAME_WORDS_KEPT = 50_000;

interface DateRow {
  readonly id: number;
  readonly name: string;
  readonly lo: number;
  readonly hi: number;
}

export class SameEvents {
  private readonly cache = new Map<number, Ev | null>();
  private raw: { a: Ev; b: Ev; p: Pair }[] | null = null;
  /** Pair keys never raised again: found different (same_event_distinct) or dismissed by the owner. */
  private excluded: Set<string> | null = null;
  private readonly excludedOne = new Map<string, boolean>();
  private readonly say;
  constructor(
    private readonly store: WikiStore,
    private readonly wikiId: number,
  ) {
    this.say = describer(store, wikiId);
  }

  private get db() {
    return this.store.db;
  }

  /** An event as the check reads it; null when it is not a live, dated event of this wiki. */
  event(id: number): Ev | null {
    if (this.cache.has(id)) return this.cache.get(id)!;
    const e = this.db
      .prepare<
        [number],
        { id: number; uid: string; wiki_id: number; type_key: string; deleted: number; display_name: string }
      >('SELECT id, uid, wiki_id, type_key, deleted, display_name FROM entities WHERE id = ?')
      .get(id);
    let out: Ev | null = null;
    if (e && e.wiki_id === this.wikiId && e.type_key === 'event' && !e.deleted) {
      const dates = this.db
        .prepare<[number], { value_date: string; value_lo: number; value_hi: number }>(
          `SELECT value_date, value_lo, value_hi FROM facts
            WHERE subject_id = ? AND property = 'date' AND deleted = 0 AND value_lo IS NOT NULL
              AND value_hi IS NOT NULL AND date_problem IS NULL
            ORDER BY id`,
        )
        .all(id)
        .map((d): When => {
          const date = JSON.parse(d.value_date) as DateSpec;
          return { lo: d.value_lo, hi: d.value_hi, date, span: isSpan(date) };
        });
      if (dates.length) {
        const people = new Set(
          this.db
            .prepare<[number], { p: number }>(
              `SELECT COALESCE(pe.person_id, pe.id) AS p FROM facts f JOIN entities pe ON pe.id = f.value_entity
                WHERE f.subject_id = ? AND f.property = 'participant' AND f.deleted = 0 AND pe.deleted = 0`,
            )
            .all(id)
            .map((r) => r.p),
        );
        out = {
          id,
          uid: e.uid,
          name: e.display_name,
          dates,
          lo: Math.min(...dates.map((d) => d.lo)),
          hi: Math.max(...dates.map((d) => d.hi)),
          words: nameWords(e.display_name),
          plain: plainOf(e.display_name),
          people,
        };
      }
    }
    this.cache.set(id, out);
    return out;
  }

  /**
   * The events that could pair with one, by the date index: dated events whose dates overlap its own, and whose name is
   * similar or whose date is the same as one of its own (the only ways a pair is made), so only those are read whole.
   */
  private candidates(a: Ev): number[] {
    const rows = this.overlapping(a);
    const out = new Set<number>();
    const names = new Map<string, boolean>();
    for (const r of rows) {
      if (out.has(r.id)) continue;
      let similar = names.get(r.name);
      if (similar === undefined) {
        const w = this.wordsOf(r.name);
        similar = similarNames(a.words, w.words, a.plain, w.plain);
        names.set(r.name, similar);
      }
      if (similar || a.dates.some((d) => d.lo === r.lo && d.hi === r.hi)) out.add(r.id);
    }
    return [...out];
  }

  /** Each name's words (PERF-5: worked out once, and kept between checks; see {@link NAME_WORDS}). */
  private wordsOf(name: string) {
    let w = NAME_WORDS.get(name);
    if (!w) {
      if (NAME_WORDS.size >= NAME_WORDS_KEPT) NAME_WORDS.clear();
      NAME_WORDS.set(name, (w = { words: nameWords(name), plain: plainOf(name) }));
    }
    return w;
  }

  /**
   * PERF-5 (issue #398): the live event dates (other events') overlapping an event's own that could make a pair with it.
   * The first few events a check reads ask the date index each, and get every overlapping date. Past
   * {@link DATES_ASKED} (a revision retitling or re-dating many events), the wiki's event dates are read once, and
   * indexed by each word of their event's name, by the plain name and by the exact date: a pair needs similar names
   * (the same plain name, or two words in common) or the same date, so only those dates are looked at, in the order the
   * date index gives them. Asking the index each time read thousands of rows per event on a wiki of 9,000 dated events,
   * since a wide date overlaps most of them. The check writes nothing, so the list stays true while it runs.
   */
  private asked = 0;
  private dates: {
    readonly list: readonly DateRow[];
    readonly byWord: Map<string, number[]>;
    readonly byPlain: Map<string, number[]>;
    readonly byDate: Map<string, number[]>;
  } | null = null;
  private overlapping(a: Ev): DateRow[] {
    if (!this.dates && ++this.asked <= DATES_ASKED)
      return this.db
        .prepare<[number, number, number, number], DateRow>(
          `SELECT f.subject_id AS id, e.display_name AS name, f.value_lo AS lo, f.value_hi AS hi
             FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE f.wiki_id = ? AND f.property = 'date' AND f.deleted = 0 AND f.value_lo IS NOT NULL
              AND f.value_lo < ? AND f.value_hi > ? AND e.type_key = 'event' AND e.deleted = 0 AND e.id <> ?`,
        )
        .all(this.wikiId, a.hi, a.lo, a.id);
    const d = (this.dates ??= this.indexDates());
    // Similar names share two words at least: a date sharing only one is never similar (nor the same name).
    // A date in two of the name's word lists is in one besides the longest: the longest is only asked of the others.
    const lists = [...a.words].map((w) => d.byWord.get(w) ?? []).sort((x, y) => x.length - y.length);
    const longest = lists.pop();
    const shared = new Map<number, number>();
    for (const xs of lists) for (const i of xs) shared.set(i, (shared.get(i) ?? 0) + 1);
    const inLongest = longest?.length ? this.asSet(longest) : null;
    const at = new Set<number>();
    for (const [i, n] of shared) if (n + (inLongest?.has(i) ? 1 : 0) >= 2) at.add(i);
    const add = (xs: readonly number[] | undefined) => {
      for (const i of xs ?? []) at.add(i);
    };
    if (a.plain !== '') add(d.byPlain.get(a.plain));
    for (const x of a.dates) add(d.byDate.get(`${x.lo}:${x.hi}`));
    const out: DateRow[] = [];
    for (const i of [...at].sort((x, y) => x - y)) {
      const r = d.list[i]!;
      if (r.lo < a.hi && r.hi > a.lo && r.id !== a.id) out.push(r);
    }
    return out;
  }

  private readonly sets = new WeakMap<readonly number[], Set<number>>();
  private asSet(xs: readonly number[]): Set<number> {
    let set = this.sets.get(xs);
    if (!set) this.sets.set(xs, (set = new Set(xs)));
    return set;
  }

  private indexDates() {
    const list = this.db
      .prepare<[number], DateRow>(
        `SELECT f.subject_id AS id, e.display_name AS name, f.value_lo AS lo, f.value_hi AS hi
           FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.wiki_id = ? AND f.property = 'date' AND f.deleted = 0 AND f.value_lo IS NOT NULL
            AND f.value_hi IS NOT NULL AND e.type_key = 'event' AND e.deleted = 0
          ORDER BY f.value_lo, f.value_hi, f.id`,
      )
      .all(this.wikiId);
    const byWord = new Map<string, number[]>();
    const byPlain = new Map<string, number[]>();
    const byDate = new Map<string, number[]>();
    const put = (m: Map<string, number[]>, k: string, i: number) => {
      const xs = m.get(k);
      if (xs) xs.push(i);
      else m.set(k, [i]);
    };
    list.forEach((r, i) => {
      const w = this.wordsOf(r.name);
      for (const x of w.words) put(byWord, x, i);
      if (w.plain !== '') put(byPlain, w.plain, i);
      put(byDate, `${r.lo}:${r.hi}`, i);
    });
    return { list, byWord, byPlain, byDate };
  }

  /** A span's first and last dates as positions (null: an end the calendar cannot place). */
  private edges(s: When): { start: Range | null; end: Range | null } {
    const d = s.date;
    if (!isSpan(d)) return { start: null, end: null };
    const cal = this.store.calendar(this.wikiId);
    try {
      const bounds = spanBounds(cal, d);
      return { start: bounds.start, end: d.kind === 'span' ? bounds.through : null };
    } catch {
      return { start: null, end: null };
    }
  }

  /** Why two events are a likely pair, or null: the first of their dates that makes them one. */
  pairOf(a: Ev, b: Ev): Pair | null {
    if (a.id === b.id || !overlaps(a, b)) return null;
    const similar = similarNames(a.words, b.words, a.plain, b.plain);
    const shared = [...a.people].some((p) => b.people.has(p));
    for (const x of a.dates)
      for (const y of b.dates) {
        const p = this.datesPair(a, x, b, y, similar, shared);
        if (p) return p;
      }
    return null;
  }

  private datesPair(a: Ev, x: When, b: Ev, y: When, similar: boolean, shared: boolean): Pair | null {
    if (!overlaps(x, y)) return null;
    if (x.span !== y.span) {
      if (!similar) return null;
      const [s, sw, pw] = x.span ? [a, x, y] : [b, y, x];
      const e = this.edges(sw);
      if (e.start && within(pw, e.start)) return { why: 'names', edge: 'start', span: s, at: [x, y] };
      if (e.end && within(pw, e.end)) return { why: 'names', edge: 'end', span: s, at: [x, y] };
      return null;
    }
    if (similar) return { why: 'names', at: [x, y] };
    // A participant alone needs the same day: a person's year (or month) holds many events of their own.
    if (shared && x.lo === y.lo && x.hi === y.hi && x.date.kind === 'exact' && y.date.kind === 'exact')
      return { why: 'date and participant', at: [x, y] };
    return null;
  }

  /**
   * Every likely pair among the wiki's dated events (the once-only pass): every event read at once, and the pairs
   * looked for only where one can be: names with two words in common (or the same name), and days shared exactly.
   */
  allPairs(): Found[] {
    return this.allRaw().map((r) => this.found(r.a, r.b, r.p));
  }

  /** The pairs of allPairs, unwritten: both events and why. */
  private allRaw(): { a: Ev; b: Ev; p: Pair }[] {
    if (this.raw) return this.raw;
    const db = this.db;
    const evs = new Map<number, { uid: string; name: string; dates: When[]; people: Set<number> }>();
    for (const e of db
      .prepare<[number], { id: number; uid: string; name: string }>(
        "SELECT id, uid, display_name AS name FROM entities WHERE wiki_id = ? AND type_key = 'event' AND deleted = 0",
      )
      .all(this.wikiId))
      evs.set(e.id, { uid: e.uid, name: e.name, dates: [], people: new Set() });
    for (const d of db
      .prepare<[number], { id: number; value_date: string; value_lo: number; value_hi: number }>(
        `SELECT subject_id AS id, value_date, value_lo, value_hi FROM facts
          WHERE wiki_id = ? AND property = 'date' AND deleted = 0 AND value_lo IS NOT NULL AND value_hi IS NOT NULL
            AND date_problem IS NULL ORDER BY id`,
      )
      .all(this.wikiId)) {
      const e = evs.get(d.id);
      if (!e) continue;
      const date = JSON.parse(d.value_date) as DateSpec;
      e.dates.push({ lo: d.value_lo, hi: d.value_hi, date, span: isSpan(date) });
    }
    for (const r of db
      .prepare<[number], { id: number; p: number }>(
        `SELECT f.subject_id AS id, COALESCE(pe.person_id, pe.id) AS p FROM facts f
           JOIN entities pe ON pe.id = f.value_entity
          WHERE f.wiki_id = ? AND f.property = 'participant' AND f.deleted = 0 AND pe.deleted = 0`,
      )
      .all(this.wikiId))
      evs.get(r.id)?.people.add(r.p);
    const all: Ev[] = [];
    for (const [id, e] of evs) {
      if (!e.dates.length) {
        this.cache.set(id, null);
        continue;
      }
      const ev: Ev = {
        id,
        uid: e.uid,
        name: e.name,
        dates: e.dates,
        lo: Math.min(...e.dates.map((d) => d.lo)),
        hi: Math.max(...e.dates.map((d) => d.hi)),
        words: nameWords(e.name),
        plain: plainOf(e.name),
        people: e.people,
      };
      this.cache.set(id, ev);
      all.push(ev);
    }
    const byWord = new Map<string, Ev[]>();
    const byPlain = new Map<string, Ev[]>();
    const byDay = new Map<string, Ev[]>();
    const add = <K>(m: Map<K, Ev[]>, k: K, e: Ev) => {
      const xs = m.get(k);
      if (xs) xs.push(e);
      else m.set(k, [e]);
    };
    for (const e of all) {
      for (const w of e.words) add(byWord, w, e);
      if (e.plain !== '') add(byPlain, e.plain, e);
      if (e.people.size)
        for (const k of new Set(e.dates.filter((d) => d.date.kind === 'exact').map((d) => `${d.lo}:${d.hi}`)))
          add(byDay, k, e);
    }
    const out = new Map<string, { a: Ev; b: Ev; p: Pair }>();
    const consider = (a: Ev, b: Ev) => {
      const key = pairKey(a, b);
      if (out.has(key)) return;
      const p = this.pairOf(a, b);
      if (p) out.set(key, { a, b, p });
    };
    for (const a of all) {
      const shared = new Map<number, number>();
      for (const w of a.words)
        for (const b of byWord.get(w) ?? []) if (b.id > a.id) shared.set(b.id, (shared.get(b.id) ?? 0) + 1);
      for (const [id, n] of shared) if (n >= 2) consider(a, this.cache.get(id)!);
    }
    for (const xs of [...byPlain.values(), ...byDay.values()])
      for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) consider(xs[i]!, xs[j]!);
    this.raw = [...out.values()];
    return this.raw;
  }

  /**
   * W5b.3 (ADR 0144): every finding the live check would raise over the whole wiki, read at once (the once-only
   * passes): the pairs by name (and a span's likely start or end) as pairs, and the participant-only matches as
   * occasions, each keeping the key of the stored occasion it continues.
   */
  allFindings(): { pairs: Found[]; occasions: Found[]; joined: Map<string, string> } {
    const raw = this.allRaw();
    this.loadExcluded();
    const g = newGraph();
    const pairs: Found[] = [];
    for (const { a, b, p } of raw) {
      if (p.why !== 'date and participant') {
        pairs.push(this.found(a, b, p));
        continue;
      }
      if (this.isExcluded(pairKey(a, b))) g.decided.push([a.id, b.id]);
      else link(g, a, b, p);
    }
    const existing = this.db
      .prepare<[number], OccasionRow>(
        `SELECT id, key, state, details FROM findings WHERE wiki_id = ? AND kind = 'same_event'
            AND state IN ('open', 'dismissed') AND json_extract(details, '$.occasion') = 1`,
      )
      .all(this.wikiId);
    return { pairs, ...this.occasionsOf(g, existing) };
  }

  /** The dated events read so far (after allPairs: every dated event of the wiki). */
  dated(): number {
    let n = 0;
    for (const e of this.cache.values()) if (e) n++;
    return n;
  }

  /**
   * W5b.3 (ADR 0144): what one event matches: its pairs by name (or a span's likely start or end), raised as pairs, and
   * its participant-only matches (the same day, a participant in common, names unalike), the links of an occasion.
   * A participant-only match found different or dismissed is no link: it only counts as decided.
   */
  matchesOf(id: number): { pairs: Found[]; links: { a: Ev; b: Ev; p: Pair }[]; decided: { a: Ev; b: Ev }[] } {
    const a = this.event(id);
    const out = {
      pairs: [] as Found[],
      links: [] as { a: Ev; b: Ev; p: Pair }[],
      decided: [] as { a: Ev; b: Ev }[],
    };
    if (!a) return out;
    for (const other of this.candidates(a)) {
      const b = this.event(other);
      if (!b) continue;
      const p = this.pairOf(a, b);
      if (!p) continue;
      if (p.why !== 'date and participant') out.pairs.push(this.found(a, b, p));
      else if (this.isExcluded(pairKey(a, b))) out.decided.push({ a, b });
      else out.links.push({ a, b, p });
    }
    return out;
  }

  /** Every pair key found different or dismissed, read at once (the passes). */
  loadExcluded(): void {
    if (this.excluded) return;
    this.excluded = new Set(
      this.db
        .prepare<[number, number], { key: string }>(
          `SELECT key FROM same_event_distinct WHERE wiki_id = ?
           UNION SELECT key FROM finding_dismissals WHERE wiki_id = ? AND key LIKE 'same_event:%'`,
        )
        .all(this.wikiId, this.wikiId)
        .map((r) => r.key),
    );
  }

  isExcluded(key: string): boolean {
    if (this.excluded) return this.excluded.has(key);
    let x = this.excludedOne.get(key);
    if (x === undefined) {
      x =
        this.db
          .prepare<[number, string, number, string], { n: number }>(
            `SELECT 1 AS n FROM same_event_distinct WHERE wiki_id = ? AND key = ?
             UNION ALL SELECT 1 AS n FROM finding_dismissals WHERE wiki_id = ? AND key = ? LIMIT 1`,
          )
          .get(this.wikiId, key, this.wikiId, key) !== undefined;
      this.excludedOne.set(key, x);
    }
    return x;
  }

  /** The stored occasions (open, or dismissed by the owner) that hold any of these events. */
  occasionsHolding(uids: Iterable<string>): OccasionRow[] {
    const q = this.db.prepare<[number, string], OccasionRow>(
      `SELECT id, key, state, details FROM findings WHERE wiki_id = ? AND kind = 'same_event'
          AND state IN ('open', 'dismissed') AND instr(details, ?) > 0`,
    );
    const out = new Map<number, OccasionRow>();
    for (const u of uids)
      for (const r of q.all(this.wikiId, `"${u}"`))
        if ((JSON.parse(r.details) as { occasion?: boolean }).occasion) out.set(r.id, r);
    return [...out.values()];
  }

  /**
   * The occasions a graph of participant-only links forms (its connected groups), each keyed as the stored occasion
   * it continues: an occasion keeps its key while it lasts, through events joining, merged or taken out. Two stored
   * occasions now one group: the older keeps its key, and the other is `joined` into it (closed, saying so). A group
   * split in two: the part holding most of the occasion keeps the key; the other is a new occasion.
   */
  occasionsOf(
    g: Graph,
    existing: readonly OccasionRow[],
  ): { occasions: Found[]; joined: Map<string, string> } {
    const groups = components(g);
    const uidsOf = groups.map((c) => new Set(c.map((id) => this.cache.get(id)!.uid)));
    const keys: (string | undefined)[] = groups.map(() => undefined);
    const joined = new Map<string, string>();
    const later: [number, string][] = [];
    const order = [...existing].sort((x, y) =>
      x.state === y.state ? x.id - y.id : x.state === 'open' ? -1 : 1,
    );
    for (const f of order) {
      const events = (JSON.parse(f.details) as { events?: string[] }).events ?? [];
      let best = -1;
      let bestN = 0;
      let taken = -1;
      uidsOf.forEach((u, i) => {
        const n = events.filter((e) => u.has(e)).length;
        if (!n) return;
        if (keys[i] === undefined) {
          if (n > bestN) {
            best = i;
            bestN = n;
          }
        } else if (taken < 0) taken = i;
      });
      if (best >= 0) keys[best] = f.key;
      else if (taken >= 0 && f.state === 'open') later.push([taken, f.key]);
    }
    for (const [i, key] of later) joined.set(key, keys[i]!);
    const occasions = groups.map((c, i) =>
      this.occasion(c, g, (keys[i] ??= `same_event:occasion:${this.store.uid('fi')}`)),
    );
    return { occasions, joined };
  }

  /** One occasion's finding: every event with its date and participants, the pairs to decide, and those by name. */
  private occasion(ids: readonly number[], g: Graph, key: string): Found {
    const members = [...ids].sort((x, y) => x - y).map((id) => this.cache.get(id)!);
    const inside = new Set(ids);
    const owner = members[0]!;
    const person = this.db.prepare<[number], { display_name: string }>(
      'SELECT display_name FROM entities WHERE id = ?',
    );
    const peopleNames = new Map<number, string>();
    const nameOf = (p: number) => {
      let n = peopleNames.get(p);
      if (n === undefined) {
        n = person.get(p)?.display_name ?? String(p);
        peopleNames.set(p, n);
      }
      return n;
    };
    const pairs: [string, string][] = [];
    const shared = new Map<number, Set<number>>();
    for (const e of members)
      for (const [o] of g.adj.get(e.id) ?? []) {
        if (o <= e.id) continue;
        const other = this.cache.get(o)!;
        pairs.push(e.uid < other.uid ? [e.uid, other.uid] : [other.uid, e.uid]);
        for (const p of e.people)
          if (other.people.has(p))
            for (const x of [e.id, o]) (shared.get(x) ?? shared.set(x, new Set()).get(x)!).add(p);
      }
    pairs.sort((x, y) => (x[0] === y[0] ? (x[1] < y[1] ? -1 : 1) : x[0] < y[0] ? -1 : 1));
    const dates = members.map((e) => this.say.date(g.at.get(e.id)!.date));
    const participants = members.map((e) =>
      [...(shared.get(e.id) ?? []), ...[...e.people].filter((p) => !shared.get(e.id)?.has(p))].map(nameOf),
    );
    // The pairs within it raised for similar names (its events share a day, so names alone make a pair).
    const similar: [Ev, Ev][] = [];
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) {
        const [x, y] = [members[i]!, members[j]!];
        if (!similarNames(x.words, y.words, x.plain, y.plain) || this.isExcluded(pairKey(x, y))) continue;
        if (this.pairOf(x, y)?.why === 'names') similar.push(x.uid < y.uid ? [x, y] : [y, x]);
      }
    const decided = uniquePairs(g.decided.filter(([x, y]) => inside.has(x) && inside.has(y))).length;
    const oneDay = new Set(dates).size === 1;
    const list = members
      .map((e, i) => {
        const who = participants[i]!.length ? `with ${participants[i]!.join(', ')}` : '';
        const inner = [oneDay ? '' : dates[i]!, who].filter((x) => x !== '').join('; ');
        return `“${e.name}”${inner ? ` (${inner})` : ''}`;
      })
      .join('; ');
    const text = [
      `An occasion: ${members.length} events ${oneDay ? `on ${dates[0]} ` : 'on the same day '}that share a participant, where an event may be told twice: ${list}.`,
      similar.length
        ? `Also raised as pairs, for similar names: ${similar.map(([x, y]) => `“${x.name}” and “${y.name}”`).join('; ')}.`
        : '',
      decided
        ? `${decided} other pair${decided === 1 ? '' : 's'} among them ${decided === 1 ? 'was' : 'were'} already found to be different events.`
        : '',
      'Read them together; merge any that are one event (wiki_merge); resolve the rest at once with the reason “different events: …”, saying what the occasion was.',
    ]
      .filter((x) => x !== '')
      .join(' ');
    return {
      kind: 'same_event',
      key,
      entity: owner.id,
      item: null,
      text,
      details: {
        occasion: true,
        events: members.map((e) => e.uid),
        names: members.map((e) => e.name),
        dates,
        participants,
        pairs,
        similar: similar.map(([x, y]) => [x.uid, y.uid]),
        ...(decided ? { decided } : {}),
      },
    };
  }

  private found(a: Ev, b: Ev, p: Pair): Found {
    const [x, y] = a.uid < b.uid ? [a, b] : [b, a];
    const owner = x.id < y.id ? x : y;
    const dateOf = (e: Ev) => (e.id === a.id ? p.at[0] : p.at[1]).date;
    const when = (e: Ev) => `“${e.name}” (${this.say.date(dateOf(e))})`;
    let text: string;
    if (p.edge && p.span) {
      const point = p.span.id === a.id ? b : a;
      text = `${when(point)} is likely the ${p.edge} of ${when(p.span)}: the same event told twice. If it is, merge it in (wiki_merge) or keep it as the span's ${p.edge}; if not, resolve this with the reason “different events: …”.`;
    } else
      text = `${when(x)} and ${when(y)} may be one event (${p.why === 'names' ? 'similar names, and dates that can coincide' : 'the same date, and a participant in common'}). If they are, merge them (wiki_merge); if not, resolve this with the reason “different events: …”.`;
    return {
      kind: 'same_event',
      key: pairKey(x, y),
      entity: owner.id,
      item: null,
      text,
      details: {
        events: [x.uid, y.uid],
        names: [x.name, y.name],
        why: p.why,
        ...(p.edge && p.span ? { edge: p.edge, span: p.span.uid } : {}),
      },
    };
  }

  /**
   * The events of open `same_event` findings that name any of these events (so a change to one examines the pair):
   * `full`, a pair's two and an occasion's own event (the one it stands on), whose findings are all checked again;
   * `members`, an occasion's other events, followed only for its links (W5b.3, ADR 0144).
   */
  partnersOf(ids: Iterable<number>): { full: Set<number>; members: Set<number> } {
    const full = new Set<number>();
    const members = new Set<number>();
    const q = this.db.prepare<[number, string], { details: string; entity_id: number | null }>(
      `SELECT details, entity_id FROM findings WHERE wiki_id = ? AND kind = 'same_event' AND state = 'open'
          AND instr(details, ?) > 0`,
    );
    const uidOf = this.db.prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE id = ?');
    const idOf = this.db.prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid = ?');
    for (const id of ids) {
      const u = uidOf.get(id)?.uid;
      if (!u) continue;
      for (const r of q.all(this.wikiId, `"${u}"`)) {
        if (r.entity_id !== null) full.add(r.entity_id);
        const d = JSON.parse(r.details) as { events?: string[]; occasion?: boolean };
        for (const x of d.events ?? []) {
          const e = idOf.get(x);
          if (e) (d.occasion ? members : full).add(e.id);
        }
      }
    }
    for (const id of full) members.delete(id);
    return { full, members };
  }

  /**
   * W5b.3 (ADR 0144): one event's participant-only matches alone, read by its days (the events dated to exactly the
   * same day): an occasion's other events are followed this way, without reading every event its dates overlap.
   */
  linksOf(id: number): { links: { a: Ev; b: Ev; p: Pair }[]; decided: { a: Ev; b: Ev }[] } {
    const out = { links: [] as { a: Ev; b: Ev; p: Pair }[], decided: [] as { a: Ev; b: Ev }[] };
    const a = this.event(id);
    if (!a || !a.people.size) return out;
    const q = this.db.prepare<[number, number, number, number], { id: number }>(
      `SELECT DISTINCT subject_id AS id FROM facts WHERE wiki_id = ? AND property = 'date' AND deleted = 0
          AND value_lo = ? AND value_hi = ? AND subject_id <> ?`,
    );
    const seen = new Set<number>();
    for (const d of a.dates) {
      if (d.date.kind !== 'exact') continue;
      for (const r of q.all(this.wikiId, d.lo, d.hi, id)) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const b = this.event(r.id);
        if (!b) continue;
        const p = this.pairOf(a, b);
        if (!p || p.why !== 'date and participant') continue;
        if (this.isExcluded(pairKey(a, b))) out.decided.push({ a, b });
        else out.links.push({ a, b, p });
      }
    }
    return out;
  }
}

/**
 * The events a revision changed in a way that can make or unmake a pair: a date, a name or a participant of an event
 * (a fact on it, made, changed or retracted), or the event itself (renamed, deleted, merged, retyped).
 */
export function eventsChanged(store: WikiStore, changed: readonly Changed[]): Set<number> {
  const out = new Set<number>();
  const fact = store.db.prepare<[number], { subject_id: number; property: string }>(
    'SELECT subject_id, property FROM facts WHERE id = ?',
  );
  const type = store.db.prepare<[number], { type_key: string }>('SELECT type_key FROM entities WHERE id = ?');
  for (const c of changed) {
    if (c.kind === 'fact') {
      const f = fact.get(c.id);
      if (
        f &&
        ['date', 'participant', 'name'].includes(f.property) &&
        type.get(f.subject_id)?.type_key === 'event'
      )
        out.add(f.subject_id);
    } else if (c.kind === 'entity') {
      const was = c.before?.type;
      if (type.get(c.id)?.type_key === 'event' || was === 'event') out.add(c.id);
    }
  }
  return out;
}

/**
 * The `same_event` findings of the events given, and of the events their open findings name (a pair's two, an
 * occasion's every event): what reconcile stores, and the scope it resolves in (every event examined, whole).
 *
 * W5b.3 (ADR 0144): the participant-only matches are followed from event to event until the whole occasion is read
 * (every event linked to it, by any chain), and each occasion is one finding; the pairs by name stay pairs. `joined`
 * names each stored occasion now part of another (its key, and the key it joined).
 */
export function sameEventFindings(
  store: WikiStore,
  wikiId: number,
  events: Iterable<number>,
): { found: Found[]; examined: Set<string>; joined: Map<string, string> } {
  const s = new SameEvents(store, wikiId);
  const changed = new Set(events);
  const partners = s.partnersOf(changed);
  const found: Found[] = [];
  const examined = new Set<string>();
  const g = newGraph();
  // Read whole (every pair it is in, and its scope resolved): the events changed, a pair's partners and the event each
  // occasion stands on. Followed by their links alone: an occasion's other events, and the events a link reaches.
  const whole = new Set<number>();
  const followed = new Set<number>();
  const queue: [number, boolean][] = [
    ...[...changed, ...partners.full].map((id): [number, boolean] => [id, true]),
    ...[...partners.members].map((id): [number, boolean] => [id, false]),
  ];
  const take = (id: number, full: boolean) => {
    const m = full ? s.matchesOf(id) : s.linksOf(id);
    if (full) {
      whole.add(id);
      examined.add(`entity:${id}`);
      found.push(...(m as ReturnType<SameEvents['matchesOf']>).pairs);
    }
    if (followed.has(id)) return;
    followed.add(id);
    for (const { a, b } of m.decided) g.decided.push([a.id, b.id]);
    for (const { a, b, p } of m.links) {
      link(g, a, b, p);
      if (!followed.has(b.id)) queue.push([b.id, false]);
    }
  };
  let existing: ReturnType<SameEvents['occasionsHolding']>;
  for (;;) {
    while (queue.length) {
      const [id, full] = queue.pop()!;
      if (full ? whole.has(id) : followed.has(id)) continue;
      take(id, full);
    }
    // The stored occasions the groups continue: each one's own event is read whole, so the occasion is resolved there
    // when it is found no more (and a new link it brings is followed).
    existing = s.occasionsHolding([...g.adj.keys()].map((id) => s.event(id)!.uid));
    const owners = store.db.prepare<[number], { entity_id: number | null }>(
      'SELECT entity_id FROM findings WHERE id = ?',
    );
    for (const o of existing) {
      const e = owners.get(o.id)?.entity_id;
      if (e != null && !whole.has(e)) queue.push([e, true]);
    }
    if (!queue.length) break;
  }
  const o = s.occasionsOf(g, existing);
  found.push(...o.occasions);
  return { found, examined, joined: o.joined };
}

/**
 * W5b.3 (ADR 0144): checks the events given for likely duplicates and stores what it finds (`same_event` alone, over
 * the events examined), for revision `rev` (null: the owner's reopen). A stored occasion now part of another is closed
 * saying which (“joined into fi_…”).
 */
export function reconcileSameEvents(
  store: WikiStore,
  wikiId: number,
  rev: number | null,
  events: Iterable<number>,
): Reconciled {
  const same = sameEventFindings(store, wikiId, events);
  const findings = new Findings(store);
  const r = findings.reconcile(wikiId, rev, { kinds: ['same_event'], items: same.examined }, same.found);
  if (same.joined.size) {
    const uidOf = store.db.prepare<[number, string], { uid: string }>(
      "SELECT uid FROM findings WHERE wiki_id = ? AND key = ? AND state = 'open'",
    );
    const say = store.db.prepare<[string, number]>('UPDATE findings SET reason = ? WHERE id = ?');
    for (const f of r.resolved) {
      const into = same.joined.get(f.key);
      const u = into ? uidOf.get(wikiId, into)?.uid : undefined;
      if (u) say.run(`joined into ${u}`, f.id);
    }
  }
  return r;
}
