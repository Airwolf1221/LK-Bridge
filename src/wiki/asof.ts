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
import {
  describeDate,
  POS_MAX,
  POS_MIN,
  rangeOf,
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
  if (d.kind === 'span') {
    try {
      const a = rangeOf(cal, d.from, () => null);
      const b = rangeOf(cal, d.to, () => null);
      return judgeInterval({ start_lo: a.lo, start_hi: a.hi, end_lo: b.lo, end_hi: b.hi }, q);
    } catch {
      return 'possibly';
    }
  }
  return judgeInterval({ start_lo: whole.lo, start_hi: whole.hi, end_lo: whole.lo, end_hi: whole.hi }, q);
}

export interface Describer {
  date(d: DateSpec): string;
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
    entityName: (id) => store.entity(id).display_name,
  };
}

/** Judges one fact at `q`, its status and any contest included. */
export function judge(store: WikiStore, f: FactRow, q: Range, say: Describer): Judgement {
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
