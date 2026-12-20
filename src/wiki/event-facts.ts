import type { DateSpec } from './dates.js';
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
  if ([a, b].some((f) => (JSON.parse(f.value_date!) as DateSpec).kind === 'span')) return true;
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

export function combinedRole(a: string | null, b: string | null) {
  if (!a || !b) return a ?? b;
  const roles = [...new Set([...a.split(' / '), ...b.split(' / ')])];
  return roles
    .filter((r) => !roles.some((s) => s !== r && s.toLowerCase().startsWith(r.toLowerCase() + ' ')))
    .join(' / ');
}
