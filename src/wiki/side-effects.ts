/** ADR 0113. Read and write the journal in the enclosing apply transaction. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { WikiStore } from './store.js';
import { Findings } from './checks/findings.js';

type Value = string | number | null;
interface Query {
  readonly sql: string;
  readonly params: readonly Value[];
}
export interface Stmt extends Query {
  readonly tagChange?: string;
  readonly finding?: { id: number; reopening: boolean };
  readonly withdrawnPoint?: { uid: string; text: string };
}

type Row = Record<string, Value>;
interface Guard {
  query: Query;
  before: Row[];
  after: Row[];
}
/**
 * Performance review, finding 4: a guard slimmed to its query and a hash of its rows. Within one
 * revision only the first statement of a record carries the full guard rows (its after-image kept
 * current as later statements of the same record land); every further statement of that record
 * stores this form instead. The overlap check in {@link SideEffects.revert} reads only the kept
 * rows - the record's state before the revision and after its last statement - so nothing it or a
 * revert needs is lost.
 */
export interface SlimGuard {
  query: Query;
  hash: string;
}
export type StoredGuard = Guard | SlimGuard;
export const guardHasRows = (g: StoredGuard): g is Guard => Array.isArray((g as Guard).before);
/** The hash a slimmed guard keeps of the rows it no longer stores. */
export const guardHash = (before: readonly Row[], after: readonly Row[]): string =>
  createHash('sha256').update(JSON.stringify({ before, after })).digest('hex');
type Recorded = Stmt & { guard?: StoredGuard };
type Overlap = (kind: 'point' | 'question' | 'record', uid: string, why: string) => void;

/**
 * WRITE-3 (ADR 0157 amendment): today's rows cut down to the columns a journal entry recorded. A column added to a table
 * after the entry was written is not part of what the entry changed, so it never makes the record look edited since.
 */
function recordedColumns(current: readonly Row[], recorded: readonly (readonly Row[])[]): Row[] {
  const sample = recorded.flat()[0];
  if (!sample) return [...current];
  const cols = Object.keys(sample);
  return current.map((row) => Object.fromEntries(cols.map((c) => [c, c in row ? row[c]! : null])));
}

// A point and its scope are one edit. In particular, undoing an old narrowing
// must not restore half its items after somebody has narrowed it again.
function selection(change: Stmt, inverse: Stmt): Query {
  const { sql, params } = change;
  if (sql.startsWith('UPDATE points ') || sql.includes('point_items'))
    return {
      sql: `SELECT p.*, i.item_kind, i.item_id FROM points p LEFT JOIN point_items i ON i.point_id=p.id
      WHERE p.id=? ORDER BY i.item_kind,i.item_id`,
      params: [sql.startsWith('UPDATE points ') ? params.at(-1)! : params[sql.startsWith('UPDATE') ? 1 : 0]!],
    };
  if (sql.startsWith('UPDATE questions ') || sql.includes('question_withdrawals'))
    return {
      sql: `SELECT q.*, w.revision_id AS withdrawal FROM questions q
      LEFT JOIN question_withdrawals w ON w.question_id=q.id WHERE q.id=?`,
      params: [sql.startsWith('UPDATE questions ') ? params.at(-1)! : params[0]!],
    };
  if (sql.includes(' findings '))
    return {
      sql: 'SELECT * FROM findings WHERE id=?',
      params: [change.finding?.id ?? (sql.includes('OR IGNORE') ? params[0]! : params.at(-1)!)],
    };
  if (sql.startsWith('INSERT INTO contests '))
    return { sql: 'SELECT * FROM contests WHERE uid=?', params: [params[0]!] };

  // Set membership is identified by the deletion predicate (including all
  // natural key fields). SQLite can reuse a link's surrogate id.
  const del = [change, inverse].find((s) => s.sql.startsWith('DELETE FROM '));
  if (del) {
    const cols = del.sql.startsWith('DELETE FROM links ')
      ? 'wiki_id,from_entity,rel,to_entity,to_document,to_view'
      : '*';
    return { sql: del.sql.replace('DELETE FROM', 'SELECT ' + cols + ' FROM'), params: del.params };
  }

  // Plain re-points and contest state changes. Read both keys when a
  // composite primary key moves, so a new occupant also counts as an overlap.
  const match = /^UPDATE (\w+) SET .+ WHERE (.+)$/.exec(sql);
  if (!match) throw new Error('Missing journal selection for ' + sql);
  const [, table, where] = match;
  const count = where!.split('?').length - 1;
  const old = params.slice(-count);
  const next = inverse.params.slice(-count);
  return isDeepStrictEqual(old, next)
    ? { sql: `SELECT * FROM ${table} WHERE ${where}`, params: old }
    : { sql: `SELECT * FROM ${table} WHERE (${where}) OR (${where})`, params: [...old, ...next] };
}

export class SideEffects {
  private seq = 0;
  /** The entry keeping each record's guard rows in this revision, by guard query (finding 4). */
  private readonly kept = new Map<string, { seq: number; stored: Recorded }>();
  constructor(
    private readonly store: WikiStore,
    private readonly rev: number,
  ) {}

  private read(query: Query) {
    return this.store.db.prepare<Value[], Row>(query.sql).all(...query.params);
  }

  apply(change: Stmt, inverse: Stmt, reverse?: StoredGuard): void {
    const query = reverse?.query ?? selection(change, inverse);
    const before = this.read(query);
    const db = this.store.db;
    const applied = db.prepare(change.sql).run(...change.params);
    const after = this.read(query);
    // Two synthetic inverses retain a row instead of deleting it.
    if (change.sql.startsWith('INSERT INTO contests ') && !before.length)
      before.push({ ...after[0]!, state: 'settled' });
    if (!reverse && change.sql.startsWith('UPDATE OR IGNORE findings ') && !change.finding)
      Object.assign(before[0]!, {
        state: 'resolved',
        closed_at: inverse.params[0],
        reason: inverse.params[1],
      });
    if (isDeepStrictEqual(before, after)) return;
    if (applied.changes && change.finding)
      new Findings(this.store).refreshRevisions(change.finding.id, change.finding.reopening);
    // Tag edits have no changes row to trigger subject capture. Record the life
    // and person at application time, including when replaying an inverse.
    if (change.tagChange) {
      const entity = Number(change.params[1]);
      db.prepare(
        `INSERT OR IGNORE INTO revision_entities(revision_id,entity_id,person_id)
         SELECT ?,id,COALESCE(person_id,id) FROM entities WHERE id=?`,
      ).run(this.rev, entity);
      this.store.scope?.page(this.store.uidOf('entity', entity));
    }
    const scope = this.store.scope;
    if (scope) {
      if (/^(?:INSERT INTO|DELETE FROM) links /i.test(change.sql))
        scope.tryRead(() => {
          for (const id of [change.params[1], change.params[3]])
            if (typeof id === 'number') scope.page(this.store.uidOf('entity', id));
          const doc = change.params[4];
          if (typeof doc === 'number') scope.add('tabs', this.store.uidOf('document', doc));
        });
      if (query.sql.includes('FROM points ')) scope.point(Number(query.params[0]));
      if (query.sql.includes('FROM questions ')) scope.question(Number(query.params[0]));
    }
    if (!this.seq)
      this.seq = db
        .prepare<[number], { n: number }>(
          'SELECT COALESCE(MAX(seq),0) AS n FROM side_effects WHERE revision_id=?',
        )
        .get(this.rev)!.n;
    // Finding 4: the first statement of a record in this revision keeps the guard rows; a later
    // statement of the same record moves that entry's after-image forward and stores only a hash
    // of its own rows, so a set-valued record's snapshots are stored once per revision, not once
    // per statement.
    const key = JSON.stringify(query);
    const prior = this.kept.get(key);
    let guard: StoredGuard = { query, before, after };
    if (prior) {
      (prior.stored.guard as Guard).after = after;
      db.prepare('UPDATE side_effects SET do_stmt = ? WHERE revision_id = ? AND seq = ?').run(
        JSON.stringify(prior.stored),
        this.rev,
        prior.seq,
      );
      guard = { query, hash: guardHash(before, after) };
    }
    const recorded: Recorded = { ...change, guard };
    db.prepare('INSERT INTO side_effects (revision_id,seq,do_stmt,undo_stmt) VALUES (?,?,?,?)').run(
      this.rev,
      ++this.seq,
      JSON.stringify(recorded),
      JSON.stringify(inverse),
    );
    if (!prior) this.kept.set(key, { seq: this.seq, stored: recorded });
  }

  /** Only recognise old formats whose complete written fields and identity
   * can be checked. Never reconstruct a missing post-image from today's data. */
  private legacy(target: number, change: Stmt, inverse: Stmt): boolean {
    if (
      change.sql ===
        "UPDATE questions SET state = 'answered', answer = ?, answered_at = ?, ruling_id = ? WHERE id = ?" &&
      inverse.sql ===
        "UPDATE questions SET state = 'open', answer = NULL, answered_at = NULL, ruling_id = NULL WHERE id = ?" &&
      change.params[3] === inverse.params[0]
    ) {
      const row = this.read(selection(change, inverse))[0];
      if (!row || row.withdrawal !== null) return false;
      const fields = [row.answer, row.answered_at, row.ruling_id, row.answered_rev];
      if (row.state === 'open' && fields.every((v) => v === null)) return true;
      // Only the original answering revision, uniquely attributed by 0041.
      // Preserve that identity in both directions of the new journal.
      if (row.state !== 'answered' || !isDeepStrictEqual(fields, [...change.params.slice(0, 3), target]))
        return false;
      this.apply(
        { sql: inverse.sql.replace(' WHERE', ', answered_rev = NULL WHERE'), params: inverse.params },
        {
          sql: change.sql.replace(' WHERE', ', answered_rev = ? WHERE'),
          params: [...change.params.slice(0, 3), target, inverse.params[0]!],
        },
      );
      return true;
    }
    // Migration 0017's converted settlement includes every field cleared
    // by the inverse and the id of the original settling revision.
    if (
      change.sql ===
        "UPDATE points SET state = 'settled', settlement = ?, ruling_id = ?, settled_rev = ?, settled_at = ? WHERE id = ?" &&
      inverse.sql ===
        "UPDATE points SET state = 'open', settlement = NULL, ruling_id = NULL, settled_rev = NULL, settled_at = NULL WHERE id = ?" &&
      change.params[4] === inverse.params[0] &&
      change.params[2] === target
    ) {
      const row = this.read(selection(change, inverse))[0];
      const fields = [row?.settlement, row?.ruling_id, row?.settled_rev, row?.settled_at];
      if (row?.state === 'open' && fields.every((v) => v === null)) return true;
      if (row?.state === 'settled' && isDeepStrictEqual(fields, change.params.slice(0, 4))) {
        this.apply(inverse, change);
        return true;
      }
    }
    return false;
  }

  revert(target: number, overlap: Overlap): void {
    const entries = this.store.db
      .prepare<[number], { do_stmt: string; undo_stmt: string }>(
        'SELECT do_stmt,undo_stmt FROM side_effects WHERE revision_id=? ORDER BY seq DESC',
      )
      .all(target)
      .map((row) => {
        const { guard, ...change } = JSON.parse(row.do_stmt) as Recorded;
        return { guard, change, inverse: JSON.parse(row.undo_stmt) as Stmt };
      });
    // Compare the last write and first pre-image once per record. Never let
    // an intermediate value in a multi-edit revision match a later edit.
    // Finding 4: the rows live on one entry per record (the first, its after-image kept current),
    // and the pass in upgrades.ts puts them there for journals written before the slimming; an
    // entry whose guard is only a hash takes its record's verdict from that entry, exactly as it
    // did when every entry carried its own copy of the rows.
    const goals = new Map<string, Row[]>();
    for (const { guard } of entries)
      if (guard && guardHasRows(guard)) goals.set(JSON.stringify(guard.query), guard.before);
    const kept = new Map<string, Guard>();
    for (const { guard } of entries)
      if (guard && guardHasRows(guard)) {
        const key = JSON.stringify(guard.query);
        if (!kept.has(key)) kept.set(key, guard);
      }
    const allowed = new Map<string, boolean>();
    for (const { guard, change, inverse } of entries) {
      if (!guard) {
        if (this.legacy(target, change, inverse)) continue;
        overlap('record', String(target), 'the old journal does not establish the state after this edit');
        continue;
      }
      const key = JSON.stringify(guard.query);
      const rows = kept.get(key);
      if (!rows) {
        // A hashed guard whose record's rows are nowhere in this journal: nothing establishes the
        // state after this edit, as with a guard-less old entry.
        if (this.legacy(target, change, inverse)) continue;
        overlap('record', String(target), 'the old journal does not establish the state after this edit');
        continue;
      }
      if (!allowed.has(key)) {
        const current = recordedColumns(this.read(guard.query), [rows.before, rows.after]);
        const restored = isDeepStrictEqual(current, goals.get(key));
        const matches = isDeepStrictEqual(current, rows.after);
        allowed.set(key, !restored && matches);
        if (!restored && !matches) {
          const kind = guard.query.sql.includes('FROM points ')
            ? 'point'
            : guard.query.sql.includes('FROM questions ')
              ? 'question'
              : 'record';
          overlap(
            kind,
            String(rows.after[0]?.uid ?? rows.before[0]?.uid ?? guard.query.params[0]),
            'a later edit changed this record',
          );
        }
      }
      if (allowed.get(key)) this.apply(inverse, change, guard);
    }
  }
}
