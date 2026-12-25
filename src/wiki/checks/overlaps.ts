/**
 * W4d.1 (ADR 0128, item 5): two facts of a one-at-a-time property (a sovereign, a culture, a home port…) for the same
 * subject whose times overlap. A period includes its end day, so a reign that ends on Isar 1st and the next that
 * begins on Isar 1st share that day. This is a warning in the preview and the apply result, never a refusal: an
 * overlap can be right (a day of two claimants), and the author decides.
 */
import { ONE_DATE_ADVICE, SINGLE_VALUED } from '../revisions.js';
import { describeDate, POS_MAX, POS_MIN, type DateSpec, type WikiCalendar } from '../dates.js';
import { recurringWords, type RecurringSpec } from '../recurring.js';
import type { FactRow, WikiStore } from '../store.js';
import type { Found } from './findings.js';
import { combinedRole } from '../event-facts.js';
import { participantRepeats, personOfIn, repeatFindingText } from '../participant-repeats.js';

export interface Overlap {
  readonly subject: string;
  readonly property: string;
  /** The two facts, the one this revision wrote first. */
  readonly facts: readonly [string, string];
  /** The days both may hold, in the calendar's words. */
  readonly days: string;
  /** W4g (ADR 0136, FB-048): the same value twice over the same time: a duplicate, not two at once. */
  readonly duplicate?: true;
  readonly text: string;
}

/**
 * W4i (ADR 0150): roles of a name that never hold one at a time: an alias (used alongside the name) and a retrospective
 * name (given later, never lived under). Values put in an order (`order_names`) carry `after:<uid>` and are compared
 * only with facts of the same role, so two values of one order never raise an overlap between them.
 */
export const NOT_ONE_AT_A_TIME_ROLES: ReadonlySet<string> = new Set(['alias', 'retrospective']);

const valueKey = (f: FactRow): string =>
  `${f.value_kind}|${f.value_text ?? ''}|${f.value_entity ?? ''}|${f.value_number ?? ''}|${f.value_date ?? ''}`;

/** The wiki's calendar, or null when it has none to read with. */
function calendarOf(store: WikiStore, wikiId: number): WikiCalendar | null {
  try {
    return store.calendar(wikiId);
  } catch {
    return null;
  }
}

/**
 * A fact's value in words. FB-143: a date or a recurring date in the calendar's words (“Jehet 24th, 4A 435”), as every
 * other message has it, never its stored JSON.
 */
function valueWords(store: WikiStore, f: FactRow, cal = calendarOf(store, f.wiki_id)): string {
  switch (f.value_kind) {
    case 'entity':
      return f.value_entity === null ? '(nothing)' : store.entity(f.value_entity).display_name;
    case 'number':
      return String(f.value_number);
    case 'date':
    case 'recurring': {
      if (f.value_date === null) return '(no date)';
      if (!cal) return f.value_kind === 'date' ? 'a date' : 'a recurring date';
      try {
        const v = JSON.parse(f.value_date) as unknown;
        if (f.value_kind === 'recurring') return recurringWords(cal, v as RecurringSpec);
        return describeDate(cal, v as DateSpec, (uid) => {
          try {
            return store.entity(uid).display_name;
          } catch {
            return uid;
          }
        });
      } catch {
        return f.value_kind === 'date' ? 'a date' : 'a recurring date';
      }
    }
    default:
      return f.value_text ?? '';
  }
}

/** The overlaps the facts with these keys now have with other live facts of the same subject and property. */
export function overlapsOf(store: WikiStore, wikiId: number, factIds: Iterable<number>): Overlap[] {
  const db = store.db;
  const cal = calendarOf(store, wikiId);
  const seen = new Set<string>();
  const out: Overlap[] = [];
  const one = db.prepare<[number], FactRow>('SELECT * FROM facts WHERE id = ? AND deleted = 0');
  const others = db.prepare<[number, string, number, number, number], FactRow>(
    `SELECT * FROM facts WHERE subject_id = ? AND property = ? AND deleted = 0 AND id <> ?
       AND start_lo < ? AND end_hi > ? ORDER BY id`,
  );
  for (const id of factIds) {
    const f = one.get(id);
    if (!f || f.date_problem !== null) continue;
    const subject = store.entity(f.subject_id);
    const def = store.typeDef(wikiId, subject.type_key);
    const field = def?.fields.find((x) => x.key === f.property);
    if (!(field?.single ?? SINGLE_VALUED.has(f.property))) continue;
    // W4d.3 (ADR 0130): deaths are moments, several of them episodes with an end: never two values held at once.
    if (f.property === 'died' || f.property === 'born') continue;
    // W4i (ADR 0150): an alias runs alongside a name, and a retrospective name was never lived under: neither overlaps.
    if (NOT_ONE_AT_A_TIME_ROLES.has(f.role ?? '')) continue;
    for (const g of others.all(f.subject_id, f.property, f.id, f.end_hi, f.start_lo)) {
      if (g.date_problem !== null || (g.role ?? '') !== (f.role ?? '')) continue;
      // A contest already says these two disagree; the same value twice is a repeat, not two at once.
      if (f.contest_id !== null && f.contest_id === g.contest_id) continue;
      // W4g (ADR 0136, FB-048): the same value twice is named a duplicate.
      const duplicate = valueKey(f) === valueKey(g);
      // Fewer, surer warnings: only when both certainly hold on some day (the as-of rule's "true" for both), not when
      // a year-only end merely may reach into the other's first day.
      const day = cal?.perDay ?? 30 * 60 * 60;
      if (Math.max(f.start_hi, g.start_hi) > Math.min(f.end_lo, g.end_lo) + day) continue;
      const pair = [Math.min(f.id, g.id), Math.max(f.id, g.id)].join(':');
      if (seen.has(pair)) continue;
      seen.add(pair);
      const lo = Math.max(f.start_lo, g.start_lo);
      const hi = Math.min(f.end_hi, g.end_hi);
      const days =
        lo === POS_MIN && hi === POS_MAX
          ? 'at all times (neither has dates)'
          : !cal
            ? 'over some days'
            : lo === POS_MIN
              ? `until ${cal.format(hi - 1, 3)}`
              : hi === POS_MAX
                ? `from ${cal.format(lo, 3)}`
                : hi - lo <= cal.perDay
                  ? `on ${cal.format(lo, 3)}`
                  : `from ${cal.format(lo, 3)} to ${cal.format(hi - 1, 3)}`;
      const prop = f.property.replace(/_/g, ' ');
      const undated = !f.start_date && !f.end_date && !g.start_date && !g.end_date;
      out.push({
        subject: subject.uid,
        property: f.property,
        facts: [f.uid, g.uid],
        days,
        ...(duplicate ? { duplicate: true as const } : {}),
        text: duplicate
          ? `${subject.display_name}’s ${prop} is one at a time, and facts ${f.uid} and ${g.uid} are duplicates: both ` +
            `say ${valueWords(store, f, cal)} ${days}. Retract one (keep the one with the better date or source), or ` +
            `give each the period it holds.`
          : undated
            ? undatedOverlapText(subject.display_name, prop, f.property, [f, g], store)
            : `${subject.display_name}’s ${prop} is one at a time, but fact ${f.uid} (${valueWords(store, f, cal)}) and fact ` +
              `${g.uid} (${valueWords(store, g, cal)}) both hold ${days}. A period includes its end day: if one ends as the ` +
              `other begins, end the first the day before. This is a warning: apply it as it is if both are right.`,
      });
    }
  }
  return out;
}

/**
 * W4g.2 (ADR 0138, 2h): two undated values of a one-at-a-time field both hold by the present, so both at once. Usually
 * one came first: the cure is their order (2b), or each its period when the dates are known.
 */
export function undatedOverlapText(
  subjectName: string,
  prop: string,
  property: string,
  [f, g]: readonly [FactRow, FactRow],
  store: WikiStore,
): string {
  // TOOL-2: an event's two dates are never put in an order, nor given periods: it has one.
  if (property === 'date' && store.entity(f.subject_id).type_key === 'event')
    return (
      `${subjectName} has two dates: fact ${f.uid} (${valueWords(store, f)}) and fact ${g.uid} ` +
      `(${valueWords(store, g)}). ${ONE_DATE_ADVICE}`
    );
  return (
    `${subjectName}’s ${prop} is one at a time, but fact ${f.uid} (${valueWords(store, f)}) and fact ${g.uid} ` +
    `(${valueWords(store, g)}) are both undated, so both hold by the present, at once. If one came before the other, ` +
    `put them in order (order_names, field ${property}: earliest first; no date is written); if their dates are ` +
    `known, give each its period.`
  );
}

/**
 * W4g (ADR 0136, FB-048): the overlaps as findings of kind `overlap`, raised at apply by the live checks. The facts
 * examined are those given (a revision's facts) and the partners of open overlap findings on their subjects, so a
 * revision that ends, moves or retracts either fact resolves the finding. Each finding is on the older fact, keyed by
 * the pair, so a dismissal is remembered for the pair.
 */
export function overlapFindings(
  store: WikiStore,
  wikiId: number,
  factIds: Iterable<number>,
): { found: Found[]; examined: Set<string> } {
  const db = store.db;
  const ids = new Set(factIds);
  const examined = new Set<string>();
  const subjectOf = db.prepare<[number], { subject_id: number }>('SELECT subject_id FROM facts WHERE id = ?');
  const openOn = db.prepare<[number, number], { item_id: number | null; details: string }>(
    "SELECT item_id, details FROM findings WHERE wiki_id = ? AND entity_id = ? AND kind = 'overlap' AND state = 'open'",
  );
  const subjects = new Set<number>();
  for (const id of ids) {
    const s = subjectOf.get(id);
    if (s) subjects.add(s.subject_id);
  }
  for (const s of subjects)
    for (const r of openOn.all(wikiId, s)) {
      const facts = (JSON.parse(r.details) as { facts?: string[] }).facts ?? [];
      const mine = facts.map((u) => {
        try {
          return store.fact(u).id;
        } catch {
          return null;
        }
      });
      if (!mine.some((x) => x !== null && ids.has(x))) continue;
      for (const x of mine) if (x !== null) ids.add(x);
      if (r.item_id !== null) ids.add(r.item_id);
    }
  for (const id of ids) examined.add(`fact:${id}`);
  const found: Found[] = [];
  for (const o of overlapsOf(store, wikiId, ids)) {
    const [a, b] = o.facts.map((u) => store.fact(u)).sort((x, y) => x.id - y.id) as [FactRow, FactRow];
    found.push({
      kind: 'overlap',
      key: `overlap:${a.uid}:${b.uid}`,
      entity: a.subject_id,
      item: { kind: 'fact', id: a.id },
      text: o.text,
      details: {
        subject: o.subject,
        property: o.property,
        facts: [a.uid, b.uid],
        days: o.days,
        ...(o.duplicate ? { duplicate: true } : {}),
      },
    });
  }
  const repeats = participantRepeatFindings(store, ids);
  for (const x of repeats.examined) examined.add(x);
  found.push(...repeats.found);
  return { found, examined };
}

/**
 * FB-152 (issue #310): a person in an event twice (the same record, or the person and one of the person's lives, on the
 * same side and with the same dates of their own), as a finding of kind `overlap` on the older entry, keyed by the
 * pair. Every participant entry of each event one of the facts given is (or was) a participant of is examined, so a
 * revision that retracts or changes either entry resolves it.
 */
export function participantRepeatFindings(
  store: WikiStore,
  factIds: Iterable<number>,
): { found: Found[]; examined: Set<string> } {
  const db = store.db;
  const examined = new Set<string>();
  const found: Found[] = [];
  const factQ = db.prepare<[number], { subject_id: number; property: string }>(
    'SELECT subject_id, property FROM facts WHERE id = ?',
  );
  const events = new Set<number>();
  for (const id of factIds) {
    const f = factQ.get(id);
    if (f?.property === 'participant') events.add(f.subject_id);
  }
  if (!events.size) return { found, examined };
  const rowsOf = db.prepare<[number], FactRow>(
    "SELECT * FROM facts WHERE subject_id = ? AND property = 'participant' AND deleted = 0 ORDER BY id",
  );
  const personOf = personOfIn(db);
  for (const id of events) {
    const e = store.entity(id);
    if (e.deleted || e.type_key !== 'event') continue;
    const rows = rowsOf.all(id);
    for (const r of rows) examined.add(`fact:${r.id}`);
    for (const r of participantRepeats(rows, personOf)) {
      const [a, b] = [r.keep, r.other].sort((x, y) => x.id - y.id) as [FactRow, FactRow];
      const roles = combinedRole(r.keep.role, r.other.role);
      found.push({
        kind: 'overlap',
        key: `overlap:${a.uid}:${b.uid}`,
        entity: id,
        item: { kind: 'fact', id: a.id },
        text: repeatFindingText(r, store, roles),
        details: {
          subject: e.uid,
          property: 'participant',
          facts: [a.uid, b.uid],
          person: store.uidOf('entity', r.person),
          repeat: r.how,
          keep: r.keep.uid,
          retract: r.other.uid,
          ...(roles ? { role: roles } : {}),
          ...(r.unresolved ? { unresolved: true } : {}),
        },
      });
    }
  }
  return { found, examined };
}

/**
 * W4g (ADR 0136, FB-048): the facts of one-at-a-time fields in a wiki (every live fact of a field the subject's type
 * marks single, or of the standing one-at-a-time properties), for the once-only pass over what is already stored.
 */
export function singleFieldFacts(
  store: WikiStore,
  wikiId: number,
  /** W4i (ADR 0150): only these properties (absent: every one). */
  properties?: readonly string[],
): number[] {
  const only = properties?.length ? `AND f.property IN (${properties.map(() => '?').join(', ')})` : '';
  const rows = store.db
    .prepare<(number | string)[], { id: number; property: string; type_key: string }>(
      `SELECT f.id, f.property, e.type_key FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.wiki_id = ? AND e.deleted = 0 AND f.deleted = 0 AND f.date_problem IS NULL
          AND f.property NOT IN ('born', 'died') ${only}
        ORDER BY f.id`,
    )
    .all(wikiId, ...(properties ?? []));
  const single = new Map<string, boolean>();
  const isSingle = (type: string, property: string) => {
    const k = `${type}|${property}`;
    let v = single.get(k);
    if (v === undefined) {
      const field = store.typeDef(wikiId, type)?.fields.find((x) => x.key === property);
      v = field?.single ?? SINGLE_VALUED.has(property);
      single.set(k, v);
    }
    return v;
  };
  return rows.filter((r) => isSingle(r.type_key, r.property)).map((r) => r.id);
}
