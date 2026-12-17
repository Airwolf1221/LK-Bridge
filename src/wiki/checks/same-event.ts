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
import { rangeOf, type DateSpec, type Range } from '../dates.js';
import type { WikiStore } from '../store.js';
import type { Found } from './findings.js';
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

/** Whether two names are similar enough to be one event's (the same name; or two words in common, most of them). */
export function similarNames(a: ReadonlySet<string>, b: ReadonlySet<string>, pa = '', pb = ''): boolean {
  if (pa !== '' && pa === pb) return true;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared >= 2 && (2 * shared) / (a.size + b.size) >= 0.6;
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

export class SameEvents {
  private readonly cache = new Map<number, Ev | null>();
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
          return { lo: d.value_lo, hi: d.value_hi, date, span: date.kind === 'span' };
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
    const rows = this.db
      .prepare<[number, number, number, number], { id: number; name: string; lo: number; hi: number }>(
        `SELECT f.subject_id AS id, e.display_name AS name, f.value_lo AS lo, f.value_hi AS hi
           FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.wiki_id = ? AND f.property = 'date' AND f.deleted = 0 AND f.value_lo IS NOT NULL
            AND f.value_lo < ? AND f.value_hi > ? AND e.type_key = 'event' AND e.deleted = 0 AND e.id <> ?`,
      )
      .all(this.wikiId, a.hi, a.lo, a.id);
    const out = new Set<number>();
    const names = new Map<string, boolean>();
    for (const r of rows) {
      if (out.has(r.id)) continue;
      let similar = names.get(r.name);
      if (similar === undefined) {
        similar = similarNames(a.words, nameWords(r.name), a.plain, plainOf(r.name));
        names.set(r.name, similar);
      }
      if (similar || a.dates.some((d) => d.lo === r.lo && d.hi === r.hi)) out.add(r.id);
    }
    return [...out];
  }

  /** A span's first and last dates as positions (null: an end the calendar cannot place). */
  private edges(s: When): { start: Range | null; end: Range | null } {
    const d = s.date as Extract<DateSpec, { kind: 'span' }>;
    const cal = this.store.calendar(this.wikiId);
    const at = (p: DateSpec) => {
      try {
        return rangeOf(cal, p, () => null);
      } catch {
        return null;
      }
    };
    return { start: at(d.from), end: at(d.to) };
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
      e.dates.push({ lo: d.value_lo, hi: d.value_hi, date, span: date.kind === 'span' });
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
    const out = new Map<string, Found>();
    const consider = (a: Ev, b: Ev) => {
      const key = a.uid < b.uid ? `${a.uid}:${b.uid}` : `${b.uid}:${a.uid}`;
      if (out.has(key)) return;
      const p = this.pairOf(a, b);
      if (p) out.set(key, this.found(a, b, p));
    };
    for (const a of all) {
      const shared = new Map<number, number>();
      for (const w of a.words)
        for (const b of byWord.get(w) ?? []) if (b.id > a.id) shared.set(b.id, (shared.get(b.id) ?? 0) + 1);
      for (const [id, n] of shared) if (n >= 2) consider(a, this.cache.get(id)!);
    }
    for (const xs of [...byPlain.values(), ...byDay.values()])
      for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) consider(xs[i]!, xs[j]!);
    return [...out.values()];
  }

  /** The dated events read so far (after allPairs: every dated event of the wiki). */
  dated(): number {
    let n = 0;
    for (const e of this.cache.values()) if (e) n++;
    return n;
  }

  /** Every likely pair one event is in. */
  pairsOf(id: number): Found[] {
    const a = this.event(id);
    if (!a) return [];
    const out: Found[] = [];
    for (const other of this.candidates(a)) {
      const b = this.event(other);
      if (!b) continue;
      const p = this.pairOf(a, b);
      if (p) out.push(this.found(a, b, p));
    }
    return out;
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
      key: `same_event:${x.uid}:${y.uid}`,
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

  /** The events of open `same_event` findings that name any of these events (so a change to one examines the pair). */
  partnersOf(ids: Iterable<number>): Set<number> {
    const out = new Set<number>();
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
        if (r.entity_id !== null) out.add(r.entity_id);
        for (const x of (JSON.parse(r.details) as { events?: string[] }).events ?? []) {
          const e = idOf.get(x);
          if (e) out.add(e.id);
        }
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
 * The `same_event` findings of the events given, and of the events their open findings pair them with: what reconcile
 * stores, and the scope it resolves in (every event examined, whole).
 */
export function sameEventFindings(
  store: WikiStore,
  wikiId: number,
  events: Iterable<number>,
): { found: Found[]; examined: Set<string> } {
  const s = new SameEvents(store, wikiId);
  const ids = new Set(events);
  for (const p of s.partnersOf(ids)) ids.add(p);
  const found: Found[] = [];
  const examined = new Set<string>();
  for (const id of ids) {
    examined.add(`entity:${id}`);
    found.push(...s.pairsOf(id));
  }
  return { found, examined };
}
