/**
 * W4f (ADR 0135; FB-028, the owner's decision of 15 December 2026): names put in order without dates. An agent or the
 * owner records that one name came after another (`order_names`); the later name fact carries `after:<the earlier
 * name fact's uid>` as its role, versioned with the fact (so Review shows it and Revert undoes it). No date is ever
 * invented: the facts' own dates are untouched.
 *
 * Once an entity's names have an order:
 * - A name is placed by its dates (a start or an end that is a date, not merely "unknown") and by the order. The order
 *   and the dates together make one sequence; an order that contradicts the dates is refused, naming both.
 * - The current name is the last placed name that has not ended. An end that is only "unknown" (the import ended every
 *   LegendKeeper former name so, at an unknown time) does not count against the order: the order is the better word.
 * - The other placed names read "formerly", in their order.
 * - A name with neither a date nor a place in the order reads "also known as", and never becomes current over a name
 *   that has either.
 * - As of a date, a name placed only by the order is never claimed for that date (the order gives no date).
 *
 * An entity with no order keeps the rules it had (src/wiki/service.ts, isFormerName).
 */
import type { Db } from '../db/open.js';
import { WikiError } from './store.js';

export const AFTER = 'after:';

export interface NameRow {
  readonly id: number;
  readonly uid: string;
  readonly value_text: string | null;
  readonly role: string | null;
  readonly start_date: string | null;
  readonly end_date: string | null;
  readonly start_lo: number;
  readonly start_hi: number;
  readonly end_lo: number;
  readonly end_hi: number;
  /** W4h (ADR 0147, FB-069): an entity-valued field's value, by uid (and a life's person's), to name it by. */
  readonly value_uid?: string | null;
  readonly value_person?: string | null;
}

/** The uid of the name fact a name came after, or null. */
export const afterOf = (role: string | null | undefined): string | null =>
  role?.startsWith(AFTER) ? role.slice(AFTER.length) : null;

const kindOf = (d: string | null): string | null => (d ? (JSON.parse(d) as { kind: string }).kind : null);
const startDated = (f: NameRow) => f.start_date !== null && kindOf(f.start_date) !== 'unknown';
/** It has an end that is a date (an end only "unknown" is not one). */
export const endedName = (f: NameRow): boolean => f.end_date !== null && kindOf(f.end_date) !== 'unknown';
/** It has a start or an end that is a date. */
export const datedName = (f: NameRow): boolean => startDated(f) || endedName(f);

/** Whether `b` surely began before `a` did (or ended before `a` began), by their dates. */
const surelyBefore = (b: NameRow, a: NameRow): boolean =>
  startDated(a) && ((startDated(b) && b.start_hi < a.start_lo) || (endedName(b) && b.end_hi < a.start_lo));

export type OrderStanding = 'current' | 'former' | 'aka';

export interface NameOrder {
  /** Whether any of its names has a place in an order. */
  readonly ordered: boolean;
  /** The lived names: placed ones earliest first, then the unplaced (an entity with no order: as stored). */
  readonly sequence: readonly NameRow[];
  /** Each lived name's standing (only when ordered), by fact id. */
  readonly standing: ReadonlyMap<number, OrderStanding>;
  /** The name it came after, by fact id (only those the order places). */
  readonly after: ReadonlyMap<number, NameRow>;
  /** Names placed only by the order (no date of their own), by fact id. */
  readonly orderOnly: ReadonlySet<number>;
  /** The current name by the order; null when there is no order or every placed name has ended. */
  readonly current: NameRow | null;
}

const ROWS =
  "SELECT id, uid, value_text, role, start_date, end_date, start_lo, start_hi, end_lo, end_hi FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 AND ifnull(role, '') NOT IN ('alias', 'retrospective') ORDER BY start_lo, id";

/** An entity's lived name facts (not aliases, not retrospective names). */
export function livedNameRows(db: Db, entityId: number): NameRow[] {
  return db.prepare<[number], NameRow>(ROWS).all(entityId);
}

/**
 * W4g (ADR 0138, the owner's decision 4): the facts of any one-at-a-time field, for an order without dates (a culture,
 * then another). `value_text` holds the value in words (an entity's name for an entity value).
 */
const FIELD_ROWS = `SELECT f.id, f.uid,
    COALESCE(f.value_text, (SELECT display_name FROM entities WHERE id = f.value_entity), CAST(f.value_number AS TEXT), f.value_date) AS value_text,
    f.role, f.start_date, f.end_date, f.start_lo, f.start_hi, f.end_lo, f.end_hi,
    (SELECT uid FROM entities WHERE id = f.value_entity) AS value_uid,
    (SELECT p.uid FROM entities v JOIN entities p ON p.id = v.person_id WHERE v.id = f.value_entity) AS value_person
  FROM facts f WHERE f.subject_id = ? AND f.property = ? AND f.deleted = 0 ORDER BY f.start_lo, f.id`;

/** The lived facts of a field: names as `livedNameRows`, any other field's every fact. */
export function fieldRows(db: Db, entityId: number, property: string): NameRow[] {
  return property === 'name'
    ? livedNameRows(db, entityId)
    : db.prepare<[number, string], NameRow>(FIELD_ROWS).all(entityId, property);
}

/** The order of some name facts (as stored, or as an operation would leave them). */
export function orderOf(rows: readonly NameRow[]): NameOrder {
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  const prev = new Map<number, NameRow>();
  for (const r of rows) {
    const a = afterOf(r.role);
    const p = a ? byUid.get(a) : undefined;
    if (p && p.id !== r.id) prev.set(r.id, p);
  }
  if (!prev.size)
    return {
      ordered: false,
      sequence: rows,
      standing: new Map(),
      after: prev,
      orderOnly: new Set(),
      current: null,
    };
  const inOrder = new Set<number>();
  for (const [id, p] of prev) inOrder.add(id).add(p.id);
  const placed = rows.filter((r) => inOrder.has(r.id) || datedName(r));
  // One sequence: the order's links, and the dates between dated names.
  const edges = new Map<number, Set<number>>(placed.map((r) => [r.id, new Set<number>()]));
  for (const [id, p] of prev) edges.get(p.id)!.add(id);
  for (const a of placed)
    for (const b of placed)
      if (a !== b && datedName(a) && datedName(b) && surelyBefore(a, b)) edges.get(a.id)!.add(b.id);
  const indegree = new Map(placed.map((r) => [r.id, 0]));
  for (const s of edges.values()) for (const t of s) indegree.set(t, indegree.get(t)! + 1);
  const seq: NameRow[] = [];
  const left = new Set(placed.map((r) => r.id));
  const byId = new Map(placed.map((r) => [r.id, r]));
  while (left.size) {
    const ready = [...left]
      .filter((id) => indegree.get(id) === 0)
      .map((id) => byId.get(id)!)
      .sort((a, b) => a.start_lo - b.start_lo || a.id - b.id);
    // A cycle (the operation refuses one; stored data never has one): the rest in stored order.
    const next =
      ready[0] ??
      [...left].map((id) => byId.get(id)!).sort((a, b) => a.start_lo - b.start_lo || a.id - b.id)[0]!;
    seq.push(next);
    left.delete(next.id);
    for (const t of edges.get(next.id)!) indegree.set(t, indegree.get(t)! - 1);
  }
  const open = seq.filter((r) => !endedName(r));
  const current = open.at(-1) ?? null;
  const standing = new Map<number, OrderStanding>();
  for (const r of rows)
    standing.set(r.id, !inOrder.has(r.id) && !datedName(r) ? 'aka' : r === current ? 'current' : 'former');
  return {
    ordered: true,
    sequence: [...seq, ...rows.filter((r) => standing.get(r.id) === 'aka')],
    standing,
    after: prev,
    orderOnly: new Set(placed.filter((r) => !datedName(r)).map((r) => r.id)),
    current,
  };
}

/** An entity's name order as stored. */
export function nameOrder(db: Db, entityId: number): NameOrder {
  return orderOf(livedNameRows(db, entityId));
}

/**
 * What an order would contradict: a link that goes round, or a name placed after one its dates put it before (naming
 * both, with their dates). Empty when it holds.
 */
export function orderProblems(rows: readonly NameRow[], date: (r: NameRow) => string): string[] {
  const byUid = new Map(rows.map((r) => [r.uid, r]));
  const prev = (r: NameRow) => {
    const a = afterOf(r.role);
    return a ? (byUid.get(a) ?? null) : null;
  };
  const out: string[] = [];
  const said = (r: NameRow) => `“${r.value_text ?? ''}” (${r.uid}${date(r) ? `, ${date(r)}` : ''})`;
  for (const r of rows) {
    const seen = new Set<number>([r.id]);
    for (let p = prev(r); p; p = prev(p)) {
      if (seen.has(p.id)) {
        out.push(`the order would go round: ${said(r)} would come after itself`);
        break;
      }
      seen.add(p.id);
      if (surelyBefore(r, p)) out.push(`${said(r)} would come after ${said(p)}, but its dates put it before`);
    }
  }
  return [...new Set(out)];
}

/** Matches the names an operation gives (a fact uid, or the name itself) to an entity's lived name facts. */
export function namesGiven(
  rows: readonly NameRow[],
  all: readonly { uid: string; value_text: string | null; role: string | null }[],
  given: readonly string[],
  who: string,
  field = 'name',
): NameRow[] {
  if (field !== 'name') return valuesGiven(rows, given, who, field);
  const norm = (s: string) =>
    s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const out = given.map((g) => {
    if (/^f_/.test(g)) {
      const r = rows.find((x) => x.uid === g);
      if (r) return r;
      const other = all.find((x) => x.uid === g);
      if (other?.role === 'retrospective')
        throw new WikiError(
          'INVALID',
          `${g} is a retrospective name of ${who}: never lived under, it has no place in the order.`,
        );
      throw new WikiError('INVALID', `${g} is not a name fact of ${who}.`);
    }
    const hits = rows.filter((x) => norm(x.value_text ?? '') === norm(g));
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1)
      throw new WikiError(
        'INVALID',
        `${who} has “${g}” more than once (${hits.map((h) => h.uid).join(', ')}): name it by its fact uid.`,
      );
    if (all.some((x) => x.role === 'retrospective' && norm(x.value_text ?? '') === norm(g)))
      throw new WikiError(
        'INVALID',
        `“${g}” is a retrospective name of ${who}: never lived under, it has no place in the order.`,
      );
    throw new WikiError(
      'INVALID',
      `“${g}” is not a name of ${who} (its names: ${rows.map((r) => r.value_text).join(', ')}).`,
    );
  });
  const dup = out.find((r, i) => out.indexOf(r) !== i);
  if (dup)
    throw new WikiError(
      'INVALID',
      `“${dup.value_text}” is given twice: each name has one place in the order.`,
    );
  return out;
}

/** W4g (ADR 0138): matches the values an operation gives (a fact uid, or the value in words) to a field's facts. */
function valuesGiven(
  rows: readonly NameRow[],
  given: readonly string[],
  who: string,
  field: string,
): NameRow[] {
  const norm = (s: string) =>
    s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const out = given.map((g) => {
    if (/^f_/.test(g)) {
      const r = rows.find((x) => x.uid === g);
      if (r) return r;
      throw new WikiError('INVALID', `${g} is not a ${field} fact of ${who}.`);
    }
    // W4h (ADR 0147, FB-069): a field that holds entities takes them by uid as well as by name (a person for its life).
    const hits = /^e_/.test(g)
      ? rows.filter((x) => x.value_uid === g || x.value_person === g)
      : rows.filter((x) => norm(x.value_text ?? '') === norm(g));
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1)
      throw new WikiError(
        'INVALID',
        `${who} has ${field} “${g}” more than once (${hits.map((h) => h.uid).join(', ')}): name it by its fact uid.`,
      );
    throw new WikiError(
      'INVALID',
      `“${g}” is not a ${field} of ${who} (its values: ${rows.map((r) => (r.value_uid ? `${r.value_text} ${r.value_uid}` : r.value_text)).join(', ') || 'none'}).`,
    );
  });
  const dup = out.find((r, i) => out.indexOf(r) !== i);
  if (dup)
    throw new WikiError(
      'INVALID',
      `“${dup.value_text}” is given twice: each value has one place in the order.`,
    );
  return out;
}
