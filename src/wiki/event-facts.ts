import {
  isSpan,
  pointDetail,
  spanBounds,
  supportedPointRange,
  type DatePoint,
  type DateSpec,
  type WikiCalendar,
} from './dates.js';
import type { FactRow } from './store.js';

export interface Fold {
  drop: number;
  keep: number;
}

// A span says the event lasted. An anchored date also carries a dependency
// which must survive even if today's calculated bounds happen to match.
function contains(a: FactRow, b: FactRow) {
  if (a.value_date === b.value_date) return true;
  const comparable = (f: FactRow) =>
    f.value_date &&
    !f.date_problem &&
    ['year', 'month', 'exact', 'bounded', 'approximate', 'unknown'].includes(
      (JSON.parse(f.value_date) as DateSpec).kind,
    );
  return (
    comparable(a) &&
    comparable(b) &&
    a.value_lo !== null &&
    a.value_hi !== null &&
    b.value_lo !== null &&
    b.value_hi !== null &&
    a.value_lo <= b.value_lo &&
    a.value_hi >= b.value_hi
  );
}

// Overlapping bounds can agree without either containing the other. Keep
// both in that case. A duration, unlike a moment, claims the entire span.
export function datesDisagree(a: FactRow, b: FactRow) {
  if (a.value_date === b.value_date) return false;
  if (!a.value_date || !b.value_date || a.date_problem || b.date_problem) return false;
  if ([a, b].some((f) => isSpan(JSON.parse(f.value_date!) as DateSpec))) return true;
  return (
    (a.value_hi !== null && b.value_lo !== null && a.value_hi <= b.value_lo) ||
    (b.value_hi !== null && a.value_lo !== null && b.value_hi <= a.value_lo)
  );
}

/** Keep the narrower claim, in either merge direction. Separate sides, periods
 * of service and unresolved claims must not be silently combined. */
export function eventFolds(rows: FactRow[], pass?: 'roles' | 'dates'): Fold[] {
  const groups = new Map<string, FactRow[]>();
  const folds: Fold[] = [];
  for (const f of rows) {
    const date = f.property === 'date' && f.value_kind === 'date';
    if (
      date
        ? pass === 'roles'
        : pass === 'dates' || !['place', 'participant'].includes(f.property) || f.value_entity === null
    )
      continue;
    const key = JSON.stringify([
      f.subject_id,
      f.property,
      f.value_entity,
      f.side_text,
      f.side_entity,
      f.start_date,
      f.end_date,
      f.status,
      f.point_id,
      date ? f.role : null,
      pass ? f.contest_id : null,
    ]);
    const group = groups.get(key) ?? [];
    group.push(f);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const kept: FactRow[] = [];
    // Narrowest first so a year never bridges two different days.
    const width = (f: FactRow) => (f.value_hi ?? 0) - (f.value_lo ?? 0);
    for (const f of group.sort((a, b) => width(a) - width(b))) {
      const match = kept.find((k) => f.property !== 'date' || contains(f, k));
      if (match) folds.push({ drop: f.id, keep: match.id });
      else kept.push(f);
    }
  }
  return folds;
}

/** MERGE-1: a lone date folded into the span it begins or ends; `end` says which. */
export interface SpanEndFold extends Fold {
  end: 'first' | 'last';
}

/**
 * MERGE-1: on a merge of events, a lone date that is exactly a span's first or last date (the same date at the same
 * precision as that end, by the calendar) says what the span says: the lone date folds into the span, which is kept.
 * Unlike {@link eventFolds}, this keeps the wider claim, so it is its own step (the EVENT_DATES start-up pass never runs
 * it). Only facts with the same role, status, point, side and validity fold, neither in a contest; a date in a span's
 * middle or outside it, a more or less precise one, two spans, and two lone dates are left for the contest.
 */
export function spanEndFolds(cal: WikiCalendar, rows: FactRow[]): SpanEndFold[] {
  const spec = (f: FactRow) =>
    f.property === 'date' &&
    f.value_kind === 'date' &&
    f.value_date &&
    !f.date_problem &&
    f.contest_id === null
      ? (JSON.parse(f.value_date) as DateSpec)
      : null;
  const key = (f: FactRow) =>
    JSON.stringify([
      f.subject_id,
      f.side_text,
      f.side_entity,
      f.start_date,
      f.end_date,
      f.status,
      f.point_id,
      f.role,
    ]);
  const range = (p: DatePoint) => {
    try {
      return supportedPointRange(cal, p);
    } catch {
      return null;
    }
  };
  const same = (p: DatePoint, end: DatePoint, r: { lo: number; hi: number }) => {
    const q = range(p);
    return !!q && pointDetail(p) === pointDetail(end) && q.lo === r.lo && q.hi === r.hi;
  };
  const spans: {
    f: FactRow;
    from: DatePoint;
    to: DatePoint | null;
    start: { lo: number; hi: number };
    through: { lo: number; hi: number } | null;
  }[] = [];
  const lone: { f: FactRow; p: DatePoint }[] = [];
  for (const f of rows) {
    const d = spec(f);
    if (!d) continue;
    if (d.kind === 'span' || d.kind === 'ongoing') {
      try {
        const b = spanBounds(cal, d);
        // An ongoing span's confirmation is only the last date known, never its end.
        spans.push(
          d.kind === 'span'
            ? { f, from: d.from, to: d.to, start: b.start, through: b.through }
            : { f, from: d.from, to: null, start: b.start, through: null },
        );
      } catch {
        // A span the calendar cannot read is left as it is.
      }
    } else if (d.kind === 'exact' || d.kind === 'month' || d.kind === 'year') lone.push({ f, p: d });
  }
  const folds: SpanEndFold[] = [];
  for (const { f, p } of lone) {
    for (const s of spans) {
      if (key(s.f) !== key(f)) continue;
      const end = same(p, s.from, s.start)
        ? 'first'
        : s.to && s.through && same(p, s.to, s.through)
          ? 'last'
          : null;
      if (end) {
        folds.push({ drop: f.id, keep: s.f.id, end });
        break;
      }
    }
  }
  return folds;
}

export function combinedRole(a: string | null, b: string | null) {
  if (!a || !b) return a ?? b;
  const roles = [...new Set([...a.split(' / '), ...b.split(' / ')])];
  return roles
    .filter((r) => !roles.some((s) => s !== r && s.toLowerCase().startsWith(r.toLowerCase() + ' ')))
    .join(' / ');
}

/** WRITE-5: two facts' notes as one, each line once and in order (the kept fact's first). */
export function joinNotes(a: string | null | undefined, b: string | null | undefined): string | undefined {
  const lines = [...new Set([a, b].flatMap((n) => (n ? n.split('\n') : [])).filter((l) => l.trim()))];
  return lines.length ? lines.join('\n') : undefined;
}
