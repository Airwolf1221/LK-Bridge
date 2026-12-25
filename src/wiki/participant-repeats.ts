/**
 * FB-152 (issue #310): a person is in an event once.
 *
 * Two participant entries of one event are the same person when they name the same record, or a person and one of that
 * person's lives. Two different lives of one person are not repeats, nor are entries on different sides or with
 * different dates of their own (someone who changed sides, or served in two spells). An unresolved entry and an
 * established one are still a repeat, but they are never joined automatically: keeping only the unresolved one would
 * turn a settled part in the event into an open question.
 *
 * Where one entry is the person and the other a life, the life's entry is the one to keep: it is the more exact, and
 * the lifespan check can judge it.
 *
 * Used by the write check ({@link Applier.checkParticipants} in revisions.ts), merges of events, the timelines and the
 * `overlap` finding (checks/overlaps.ts), so that all of them compare the person, never the record.
 */
import type { Db } from '../db/open.js';
import type { FactRow } from './store.js';
import type { Fold } from './event-facts.js';

/** A life's person, or null for anything that is not a life. */
export type PersonOf = (entityId: number) => number | null;

/** The person of each entity, read from the store once per entity. */
export function personOfIn(db: Db): PersonOf {
  const q = db.prepare<[number], { person_id: number | null }>('SELECT person_id FROM entities WHERE id = ?');
  const cache = new Map<number, number | null>();
  return (id) => {
    let p = cache.get(id);
    if (p === undefined) {
      p = q.get(id)?.person_id ?? null;
      cache.set(id, p);
    }
    return p;
  };
}

/** How two entries are the same person: the same record, or the person and one of the person's lives. */
export type RepeatHow = 'same' | 'life';

/** Whether two participant entries of one event are the same person ({@link RepeatHow}), or null. */
export function sameParticipant(a: FactRow, b: FactRow, personOf: PersonOf): RepeatHow | null {
  if (a.id === b.id || a.deleted || b.deleted) return null;
  if (a.property !== 'participant' || b.property !== 'participant' || a.subject_id !== b.subject_id)
    return null;
  if (a.value_entity === null || b.value_entity === null) return null;
  if ((a.side_text ?? null) !== (b.side_text ?? null) || (a.side_entity ?? null) !== (b.side_entity ?? null))
    return null;
  if ((a.start_date ?? null) !== (b.start_date ?? null) || (a.end_date ?? null) !== (b.end_date ?? null))
    return null;
  if (a.value_entity === b.value_entity) return 'same';
  if (personOf(a.value_entity) === b.value_entity || personOf(b.value_entity) === a.value_entity)
    return 'life';
  return null;
}

/** One person twice in an event. */
export interface Repeat {
  /** The entry to keep: the life's (person and life); for the same record, an established one before an unresolved. */
  readonly keep: FactRow;
  /** The entry whose role joins the kept one's, then goes. */
  readonly other: FactRow;
  readonly how: RepeatHow;
  /** The person (the person's own record, for a life). */
  readonly person: number;
  /** One of the two is unresolved and the other is not. */
  readonly unresolved: boolean;
}

/** The key of a pair of entries, by fact id, smaller first. */
export const pairKey = (a: number, b: number): string => `${Math.min(a, b)}:${Math.max(a, b)}`;

/** Every repeat among one event's participant entries (rows of other properties and retracted rows are passed over). */
export function participantRepeats(rows: readonly FactRow[], personOf: PersonOf): Repeat[] {
  const live = rows
    .filter((f) => f.property === 'participant' && !f.deleted && f.value_entity !== null)
    .sort((x, y) => x.id - y.id);
  const out: Repeat[] = [];
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i]!;
      const b = live[j]!;
      const how = sameParticipant(a, b, personOf);
      if (!how) continue;
      let keep = a;
      let other = b;
      if (how === 'life') {
        if (personOf(a.value_entity!) === null) [keep, other] = [b, a];
      } else if (a.status === 'unresolved' && b.status !== 'unresolved') [keep, other] = [b, a];
      const unresolved = (a.status === 'unresolved') !== (b.status === 'unresolved');
      out.push({
        keep,
        other,
        how,
        person: personOf(keep.value_entity!) ?? keep.value_entity!,
        unresolved,
      });
    }
  return out;
}

/**
 * On a merge of events: each person's entry folded into the one life's entry it repeats (the life's kept, both roles
 * joined by the caller). Left alone: a person's entry that could belong to either of two lives in the event, and a pair
 * whose canon differs (an unresolved entry and an established one, or two contested apart).
 */
export function personIntoLifeFolds(rows: readonly FactRow[], personOf: PersonOf): Fold[] {
  const folds: Fold[] = [];
  const dropped = new Set<number>();
  const byOther = new Map<number, Repeat[]>();
  for (const r of participantRepeats(rows, personOf)) {
    if (r.how !== 'life') continue;
    const list = byOther.get(r.other.id) ?? [];
    list.push(r);
    byOther.set(r.other.id, list);
  }
  for (const [other, list] of byOther) {
    const lives = new Set(list.map((r) => r.keep.value_entity));
    if (lives.size !== 1) continue;
    const r = list.find(
      (x) =>
        !dropped.has(x.keep.id) &&
        x.keep.status === x.other.status &&
        (x.keep.point_id ?? null) === (x.other.point_id ?? null) &&
        (x.keep.contest_id ?? null) === (x.other.contest_id ?? null),
    );
    if (!r) continue;
    folds.push({ drop: other, keep: r.keep.id });
    dropped.add(other);
  }
  return folds;
}

const roleWords = (f: FactRow) => (f.role ? `role “${f.role}”` : 'no role');

/** What the words need of the store: an entity's name, and a life's number. */
export interface Named {
  entity(id: number): { readonly display_name: string; readonly ordinal: number | null };
}

/** A life in words: “life 2, Mehrana”. */
const lifeWords = (store: Named, id: number) => {
  const e = store.entity(id);
  return e.ordinal !== null ? `life ${e.ordinal}, ${e.display_name}` : e.display_name;
};

/** The two entries of a repeat in words: as the person and as the life, or the same record twice. */
export function repeatParts(r: Repeat, store: Named): string {
  if (r.how === 'life')
    return `as the person (fact ${r.other.uid}, ${roleWords(r.other)}) and as ${lifeWords(store, r.keep.value_entity!)} (fact ${r.keep.uid}, ${roleWords(r.keep)})`;
  return `fact ${r.keep.uid} (${roleWords(r.keep)}) and fact ${r.other.uid} (${roleWords(r.other)})`;
}

/** Said when one of the two entries is unresolved and the other is not. */
export function unresolvedWords(r: Repeat): string {
  const u = r.keep.status === 'unresolved' ? r.keep : r.other;
  return `Fact ${u.uid} is unresolved and the other is not: keeping only it would turn a settled part in this event into an open question, so settle its point first or keep the established entry`;
}

/** The `overlap` finding's words for a repeat already stored. */
export function repeatFindingText(r: Repeat, store: Named, roles: string | null): string {
  const keep = r.how === 'life' ? `the life’s entry (fact ${r.keep.uid})` : `fact ${r.keep.uid}`;
  const withRoles = roles
    ? r.keep.role && r.other.role
      ? ` with both roles (“${roles}”)`
      : ` with the role “${roles}”`
    : '';
  return (
    `${store.entity(r.person).display_name} is in this event twice: ${repeatParts(r, store)}. Keep ${keep}${withRoles}, and retract the other (fact ${r.other.uid}).` +
    (r.unresolved ? ` ${unresolvedWords(r)}.` : '')
  );
}
