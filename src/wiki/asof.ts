/**
 * As-of queries (W1, ADR 0104 decision 8; design 2D). For a date, each fact is judged true, false, possibly (the dates
 * are not precise enough to decide; the reason is given), unresolved (the fact cites an open unresolved point) or contested
 * (competing claims; each shown, none taken as the truth). Uncertainty is never rounded into a definite statement.
 *
 * The rule, at the query date's own precision. A fact holds from a start moment somewhere in [start_lo, start_hi) until
 * an end moment somewhere in [end_lo, end_hi), the end moment included (a life that ends on a day was lived on that
 * day). Against a query interval Q = [q_lo, q_hi):
 *
 * - false when it certainly does not hold at any moment of Q: its earliest start is at or after Q ends, or its latest
 *   end is before Q begins;
 * - true when it certainly holds at some moment of Q: its latest start is before Q ends and its earliest end is not
 *   before Q begins;
 * - possibly otherwise, naming the imprecise side.
 */
import type { LifeSpans } from './checks/live.js';
import { fieldRows, orderOf, type NameOrder } from './name-order.js';
import { recurringWords, type RecurringSpec } from './recurring.js';
import {
  rangeOf,
  spanBounds,
  isSpan,
  describeDate,
  POS_MAX,
  POS_MIN,
  type DateSpec,
  type Range,
  type WikiCalendar,
} from './dates.js';
import type { FactRow, WikiStore } from './store.js';

export type Truth = 'true' | 'false' | 'possibly' | 'unresolved' | 'contested';

export interface Judgement {
  readonly truth: Truth;
  readonly reason?: string;
}

/** The interval rule alone (no status): see the module comment. */
export function judgeInterval(
  f: Pick<FactRow, 'start_lo' | 'start_hi' | 'end_lo' | 'end_hi'>,
  q: Range,
): 'true' | 'false' | 'possibly' {
  if (f.start_lo >= q.hi || f.end_hi <= q.lo) return 'false';
  if (f.start_hi <= q.hi && f.end_lo >= q.lo) return 'true';
  return 'possibly';
}

/**
 * W4d.1 (ADR 0128): an event's date judged at `q`. A span lasted from its first moment to its last, each end at its own
 * precision, and is judged as a fact holding over that time is (true throughout, possibly at an imprecise end). Every
 * other date names one moment somewhere in its range: true only when that whole range lies inside `q`.
 */
export function judgeEventDate(
  cal: WikiCalendar,
  d: DateSpec,
  whole: Range,
  q: Range,
): 'true' | 'false' | 'possibly' {
  if (isSpan(d)) {
    try {
      const { start: a, through: b } = spanBounds(cal, d);
      return judgeInterval({ start_lo: a.lo, start_hi: a.hi, end_lo: b.lo, end_hi: b.hi }, q);
    } catch {
      return 'possibly';
    }
  }
  return judgeInterval({ start_lo: whole.lo, start_hi: whole.hi, end_lo: whole.lo, end_hi: whole.hi }, q);
}

/** W4g.2 (ADR 0138 §10): how strongly a name holds at a date, strongest first (a copy of it keeps the strongest). */
export const NAME_TRUTH_RANK: Readonly<Record<string, number>> = {
  true: 0,
  contested: 1,
  unresolved: 2,
  possibly: 3,
};

/**
 * W5b.1 (ADR 0140, FB-057): a list of names as of a date, each distinct name once (case ignored), in the order each
 * first appears. A name several facts hold (the person's and a life's, an alias) keeps the strongest truth, with that
 * one's reason (ADR 0138 §10's rule, for every list of names as of a date).
 */
export function distinctNames<T extends { readonly name: string; readonly truth: string }>(
  names: readonly T[],
): T[] {
  const key = (s: string) => s.normalize('NFC').trim().toLocaleLowerCase();
  const out = new Map<string, T>();
  for (const n of names) {
    const k = key(n.name);
    if (!k) continue;
    const had = out.get(k);
    if (had && (NAME_TRUTH_RANK[had.truth] ?? 9) <= (NAME_TRUTH_RANK[n.truth] ?? 9)) continue;
    out.set(k, n);
  }
  return [...out.values()];
}

export interface Describer {
  date(d: DateSpec): string;
  /** W4g.2 (ADR 0138): a recurring date in words, “every year on Azah 16th”. */
  recurring(r: RecurringSpec): string;
  entityName(id: number): string;
}

export function describer(store: WikiStore, wikiId: number): Describer {
  const cal = store.calendar(wikiId);
  const eventName = (uid: string) => {
    try {
      return store.entity(uid).display_name;
    } catch {
      return uid;
    }
  };
  return {
    date: (d) => describeDate(cal, d, eventName),
    recurring: (r) => recurringWords(cal, r),
    entityName: (id) => store.entity(id).display_name,
  };
}

/**
 * W4g (ADR 0138, the owner's decision 3 of 16 December 2026): what the judge needs for a fact with no start date. The
 * service builds it once per answer.
 */
export interface UndatedContext {
  /** Whether the fact's field holds for its subject's whole life (`lifelong` on the type). */
  lifelong(f: FactRow): boolean;
  /** When the subject exists: a life's birth and death, a lifecycle type's founding and dissolution; null if unknown. */
  life(
    subjectId: number,
  ): { begin: Range | null; end: Range | null; words: { begin: string; end: string } } | null;
  /** The world's present, as a range (null: none set). */
  readonly present: Range | null;
  /**
   * W4g (ADR 0138, the owner's decision 4): a fact placed only by an order (no date of its own): whether it is the
   * current value or a former one, and its place in words (“after Faerie”, “before Menkheti”). Null otherwise.
   */
  order?(f: FactRow): { standing: 'current' | 'former'; words: string } | null;
}

/** The shared date, order and life bounds used to judge undated facts within one read. */
export function undatedContext(store: WikiStore, wikiId: number, spans: LifeSpans): UndatedContext {
  const w = store.db
    .prepare<[number], { present: string | null }>('SELECT present FROM wikis WHERE id = ?')
    .get(wikiId);
  let present: Range | null;
  try {
    present = w?.present
      ? rangeOf(store.calendar(wikiId), JSON.parse(w.present) as DateSpec, () => null)
      : null;
  } catch {
    present = null;
  }
  const typeOfSubject = new Map<number, string>();
  const lifelong = new Map<string, boolean>();
  const lives = store.db.prepare<[number], { id: number }>(
    'SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
  );
  const lifeOf = new Map<number, ReturnType<UndatedContext['life']>>();
  const orders = new Map<string, NameOrder>();
  return {
    present,
    order: (f) => {
      const k = `${f.subject_id}|${f.property}`;
      let o = orders.get(k);
      if (!o) {
        o = orderOf(fieldRows(store.db, f.subject_id, f.property));
        orders.set(k, o);
      }
      if (!o.ordered || !o.orderOnly.has(f.id)) return null;
      const i = o.sequence.findIndex((r) => r.id === f.id);
      const before = o.sequence[i - 1];
      const after = o.sequence[i + 1];
      const words = [
        before ? `after ${before.value_text ?? ''}` : '',
        after ? `before ${after.value_text ?? ''}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      return {
        standing: o.standing.get(f.id) === 'current' ? 'current' : 'former',
        words: words || 'in order',
      };
    },
    lifelong: (f) => {
      let type = typeOfSubject.get(f.subject_id);
      if (type === undefined) {
        type = store.entity(f.subject_id).type_key;
        typeOfSubject.set(f.subject_id, type);
      }
      const k = `${type}|${f.property}`;
      let v = lifelong.get(k);
      if (v === undefined) {
        v = store.typeDef(wikiId, type)?.fields.find((x) => x.key === f.property)?.lifelong === true;
        lifelong.set(k, v);
      }
      return v;
    },
    life: (id) => {
      if (lifeOf.has(id)) return lifeOf.get(id)!;
      const range = (b: { range: Range } | null) => b?.range ?? null;
      const own = spans.existence(id);
      let out: ReturnType<UndatedContext['life']> = own
        ? { begin: range(own.begin), end: range(own.end), words: own.words }
        : null;
      if (!out) {
        // A person: from its first life's beginning to its last life's end.
        const ls = lives.all(id).map((l) => spans.existence(l.id));
        if (ls.length && ls.every((x) => x !== null)) {
          const first = ls[0]!;
          const last = ls[ls.length - 1]!;
          out = { begin: range(first.begin), end: range(last.end), words: first.words };
        }
      }
      lifeOf.set(id, out);
      return out;
    },
  };
}

/** Facts whose start is never a period's: names (their own rules), moments, and the parties to a thing. */
const NOT_PERIODS: ReadonlySet<string> = new Set(['name', 'alias', 'born', 'died', 'date', 'participant']);

/** The reason an undated fact reads “possibly” before the present. */
export const UNDATED_REASON = 'not dated: known only by the present';

/**
 * W4g (ADR 0138): a fact with no start date, or one only “unknown (by X)”. Never true before its subject's life begins
 * or after it ends. With no start at all, a lifelong field's holds across the life, and any other reads “possibly”
 * before the present, known only by then. Null when the interval rule stands.
 */
function undated(
  ctx: UndatedContext,
  f: FactRow,
  q: Range,
  base: 'true' | 'possibly',
  noStart: boolean,
): Judgement | null {
  const life = ctx.life(f.subject_id);
  // W4h (ADR 0147, FB-063): why an undated fact no longer (or not yet) holds, so a list of a life's facts can say it.
  if (life?.begin && q.hi <= life.begin.lo)
    return { truth: 'false', reason: `not dated: it holds from the ${life.words.begin}, after this date` };
  if (life?.end && q.lo >= life.end.hi)
    return { truth: 'false', reason: `not dated: it held until the ${life.words.end}, before this date` };
  // “unknown (by X)”: true from X, possibly before (the interval rule says so).
  if (!noStart) return null;
  // W4g (decision 4): placed only by an order: the last not ended is current, at the present; any past date is possible.
  const o = ctx.order?.(f);
  if (o) {
    const now = ctx.present !== null && q.lo >= ctx.present.lo;
    if (o.standing === 'former' && now) return { truth: 'false' };
    if (!now) return { truth: 'possibly', reason: `not dated: placed only by its order (${o.words})` };
    return null;
  }
  if (ctx.lifelong(f)) {
    if (life?.begin && life.begin.hi > q.hi)
      return {
        truth: 'possibly',
        reason: `lifelong, it holds from the ${life.words.begin}, which may fall after this date`,
      };
    return null;
  }
  if (base === 'true' && ctx.present && q.hi <= ctx.present.lo)
    return { truth: 'possibly', reason: UNDATED_REASON };
  return null;
}

/** Judges one fact at `q`, its status and any contest included. */
export function judge(
  store: WikiStore,
  f: FactRow,
  q: Range,
  say: Describer,
  ctx?: UndatedContext,
): Judgement {
  const base = judgeInterval(f, q);
  if (base === 'false') return { truth: 'false' };
  // W4c.6 (ADR 0127): an explicitly unresolved fact cites its unresolved point; settled, the fact is judged as written.
  if (f.status === 'unresolved' && f.point_id !== null) {
    const p = store.point(f.point_id);
    if (p.state === 'open') return { truth: 'unresolved', reason: `unresolved point ${p.uid}: ${p.text}` };
  }
  if (f.contest_id !== null) {
    const c = store.db
      .prepare<[number], { uid: string; state: string; description: string }>(
        'SELECT uid, state, description FROM contests WHERE id = ?',
      )
      .get(f.contest_id)!;
    if (c.state === 'open')
      return {
        truth: 'contested',
        reason: `competing claims (${c.uid})${c.description ? `: ${c.description}` : ''}`,
      };
  }
  if (f.date_problem !== null) {
    const qn = store.question(f.date_problem);
    return {
      truth: 'possibly',
      reason: `one of its dates does not exist in the current calendar (question ${qn.uid})`,
    };
  }
  // An event whose only known date is a lower bound may have happened
  // afterwards. Its undated fact alone cannot make that occurrence certain.
  if (f.property === 'date' && f.value_date && f.value_lo !== null && f.value_hi === POS_MAX) {
    const d = JSON.parse(f.value_date) as DateSpec;
    if (d.kind === 'unknown' && d.after)
      return { truth: q.hi <= f.value_lo ? 'false' : 'possibly', reason: say.date(d) };
  }
  const startKind = f.start_date ? (JSON.parse(f.start_date) as DateSpec).kind : null;
  if (ctx && (startKind === null || startKind === 'unknown') && !NOT_PERIODS.has(f.property)) {
    const u = undated(ctx, f, q, base, startKind === null);
    if (u) return u;
  }
  if (base === 'true') return { truth: 'true' };
  const reasons: string[] = [];
  if (!(f.start_hi <= q.hi)) {
    const s = f.start_date ? say.date(JSON.parse(f.start_date) as DateSpec) : 'unknown';
    // W4a.1: an unknown start is said as it is ("its start is unknown (by 5A 931)"), never as a date in brackets.
    reasons.push(
      s.startsWith('unknown') || (f.start_lo === POS_MIN && f.start_hi === POS_MAX)
        ? `its start is ${s.startsWith('unknown') ? s : `unknown (${s})`}`
        : `it may begin after this date (it begins ${s})`,
    );
  }
  if (!(f.end_lo >= q.lo)) {
    const e = f.end_date ? say.date(JSON.parse(f.end_date) as DateSpec) : 'unknown';
    reasons.push(
      e.startsWith('unknown') || (f.end_lo === POS_MIN && f.end_hi === POS_MAX)
        ? `its end is ${e.startsWith('unknown') ? e : `unknown (${e})`}`
        : `it may have ended before this date (it ends ${e})`,
    );
  }
  // W2a (ADR 0105): a fact's note says why its dates are as they are ("imported without dates").
  if (f.note) reasons.push(f.note);
  return { truth: 'possibly', reason: reasons.join('; ') || 'the dates are not precise enough to decide' };
}
