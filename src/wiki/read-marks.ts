/**
 * WRITE-1 (ADR 0164): what an agent read, and when. Every anchor `wiki_read` writes, and every fact and unresolved
 * point the read tools show, carries the wiki's application sequence at the moment of the read (`<!-- b_… @48213 -->`,
 * `f_…@48213`): its mark. A write is compared with what its author read, taken from the history at that mark (every
 * version is kept in `changes`), so an agent's edit never puts older words back over newer ones.
 *
 * Agents never handle versions (design 5C): they send uids back as they read them, marks included. The write tools
 * take a uid with or without its mark; the marks of one call are held here (in async-local storage, for the call's
 * duration) while its operations are added to a revision.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { BlockState, ItemKind } from './store.js';

/** A uid with its mark (`f_…@48213`, `b_… @48213`): the uid, and the moment it was read. */
const MARKED = /^([a-z]{1,3}_[0-9a-z]{16})[ \t]*@(\d{1,15})$/;

/** How long text read before marks existed (or sent without one) may still change what it touches, unread. */
export const UNMARKED_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The moment a read is taken at: the wiki file's latest application sequence (0 before any revision applied). */
export function currentMark(db: Database): number {
  return (
    db.prepare<[], { n: number | null }>('SELECT max(application_seq) AS n FROM revisions').get()?.n ?? 0
  );
}

/** A uid as the read tools show it (with the read's mark). */
export const marked = (uid: string, mark: number) => `${uid}@${mark}`;

/** A uid without its mark, and the mark (undefined: none). */
export function splitMark(s: string): { uid: string; mark?: number } {
  const m = MARKED.exec(s);
  return m ? { uid: m[1]!, mark: Number(m[2]) } : { uid: s };
}

/**
 * Takes the marks off every uid in a tool's arguments (in place: the handlers read the same object), returning each
 * uid's mark. A uid sent twice with different marks keeps the earliest (what the oldest read saw).
 */
export function stripMarks(args: unknown): Map<string, number> {
  const marks = new Map<string, number>();
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') {
      const s = splitMark(x);
      if (s.mark === undefined) return x;
      const had = marks.get(s.uid);
      if (had === undefined || s.mark < had) marks.set(s.uid, s.mark);
      return s.uid;
    }
    if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) x[i] = walk(x[i]);
      return x;
    }
    if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      for (const k of Object.keys(o)) o[k] = walk(o[k]);
      return o;
    }
    return x;
  };
  walk(args);
  return marks;
}

const calls = new AsyncLocalStorage<Map<string, number>>();

/** Runs a tool call's work with the marks its arguments carried. */
export function withReadMarks<T>(marks: ReadonlyMap<string, number>, fn: () => T): T {
  return calls.run(new Map(marks), fn);
}

/** The mark the running call gave a uid (undefined: none, or no call). */
export function readMarkOf(uid: string): number | undefined {
  return calls.getStore()?.get(uid);
}

/**
 * The mark a one-block Markdown edit's block came with, taken for the edit planner: the passage is compared with what
 * was read there, so the operations planned from it are based on the block as it stands (the planner has checked it).
 */
export function takeReadMark(uid: string): number | undefined {
  const store = calls.getStore();
  const m = store?.get(uid);
  store?.delete(uid);
  return m;
}

/** A short number for a state no version column follows (an unresolved point; what a document or entity holds). */
export function fingerprint(x: unknown): number {
  return parseInt(createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12), 16);
}

const TABLE: Record<ItemKind, string> = {
  entity: 'entities',
  fact: 'facts',
  document: 'documents',
  block: 'blocks',
};

/** The history of the wiki's versioned records and points, at a mark. */
export class ReadHistory {
  constructor(
    private readonly db: Database,
    private readonly now: () => number,
  ) {}

  private firstAfter(kind: ItemKind, id: number, mark: number) {
    return this.db
      .prepare<[string, number, number], { before: string | null; before_version: number | null }>(
        `SELECT c.before, c.before_version FROM changes c JOIN revisions r ON r.id = c.revision_id
          WHERE c.item_kind = ? AND c.item_id = ? AND r.application_seq > ? ORDER BY c.id LIMIT 1`,
      )
      .get(kind, id, mark);
  }

  private rowId(kind: ItemKind, uid: string): { id: number; version: number } | undefined {
    return this.db
      .prepare<[string], { id: number; version: number }>(
        `SELECT id, version FROM ${TABLE[kind]} WHERE uid = ?`,
      )
      .get(uid);
  }

  /**
   * A record's version as it stood at the mark: its version now when nothing has changed it since, else the version
   * the first later change started from (-1 when it did not exist then: a conflict whatever it is now).
   */
  versionAt(kind: ItemKind, uid: string, mark: number): number | null {
    const row = this.rowId(kind, uid);
    if (!row) return null;
    const first = this.firstAfter(kind, row.id, mark);
    if (!first) return row.version;
    return first.before_version ?? -1;
  }

  /**
   * A block as it stood at the mark: `unchanged` when nothing has changed it since (it is as it is now), null when it
   * did not exist then, undefined when there is no such block.
   */
  blockAt(uid: string, mark: number): BlockState | null | 'unchanged' | undefined {
    const row = this.rowId('block', uid);
    if (!row) return undefined;
    const first = this.firstAfter('block', row.id, mark);
    if (!first) return 'unchanged';
    return first.before === null ? null : (JSON.parse(first.before) as BlockState);
  }

  /** Whether a record has changed since the mark (any change: its words, its place, deleted or restored). */
  changedSince(kind: ItemKind, uid: string, mark: number): boolean {
    const row = this.rowId(kind, uid);
    return row ? this.firstAfter(kind, row.id, mark) !== undefined : false;
  }

  /** What changed a record in the last 24 hours: whether it was added then, or changed then. */
  recent(kind: ItemKind, uid: string): { added: boolean; changed: boolean } {
    const row = this.rowId(kind, uid);
    if (!row) return { added: false, changed: false };
    const since = this.now() - UNMARKED_WINDOW_MS;
    const first = this.db
      .prepare<[string, number, number], { before: string | null }>(
        `SELECT c.before FROM changes c JOIN revisions r ON r.id = c.revision_id
          WHERE c.item_kind = ? AND c.item_id = ? AND r.applied_at > ? ORDER BY c.id LIMIT 1`,
      )
      .get(kind, row.id, since);
    return { added: first !== undefined && first.before === null, changed: first !== undefined };
  }

  /** Whether an unresolved point has been changed (edited, narrowed, settled, withdrawn, opened) since the mark. */
  pointChangedSince(id: number, mark: number): boolean {
    return (
      this.db
        .prepare<[number, number, number], { x: number }>(
          `SELECT 1 AS x FROM revisions r JOIN side_effects s ON s.revision_id = r.id
            WHERE r.application_seq > ?
              AND ((json_extract(s.do_stmt, '$.sql') LIKE 'UPDATE points %'
                    AND json_extract(s.do_stmt, '$.params[#-1]') = ?)
                OR (json_extract(s.do_stmt, '$.sql') LIKE '%point_items%'
                    AND json_extract(s.do_stmt, CASE WHEN json_extract(s.do_stmt, '$.sql') LIKE 'UPDATE%'
                      THEN '$.params[1]' ELSE '$.params[0]' END) = ?))
            LIMIT 1`,
        )
        .get(mark, id, id) !== undefined
    );
  }
}

const SHOWN = /^[fu]_[0-9a-z]{16}$/;

/**
 * A read tool's answer with each fact and unresolved point it shows by uid (its `fact` and `point` fields) carrying the
 * read's mark (`f_…@48213`), in place. Nothing else changes.
 */
export function markUids<T>(result: T, mark: number): T {
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) {
      for (const y of x) walk(y);
      return;
    }
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      const v = o[k];
      if ((k === 'fact' || k === 'point') && typeof v === 'string' && SHOWN.test(v)) o[k] = marked(v, mark);
      else walk(v);
    }
  };
  walk(result);
  return result;
}
