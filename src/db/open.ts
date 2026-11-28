import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

/**
 * Opens the bridge database with the pragmas every chunk relies on: WAL journalling, foreign keys
 * enforced, and a busy timeout so a short write lock never surfaces as an error.
 * `:memory:` is accepted for tests.
 */
export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

/** What `optimizeDatabase` did. */
export interface OptimizeResult {
  readonly ok: boolean;
  /** How long it took, in milliseconds. */
  readonly ms: number;
  readonly error?: string;
}

/**
 * R4 B13: SQLite's statistics upkeep, `PRAGMA optimize`. It runs ANALYZE only on the tables whose statistics have gone
 * stale, with a bounded analysis (SQLite 3.46 and later), so it takes milliseconds, and it keeps the query planner
 * choosing the right indexes as the tables grow. The bridge runs it on a schedule (the `sqlite-optimise` maintenance
 * job), at shutdown (SQLite's advice: just before a connection closes), and after a full snapshot's big writes. Never
 * throws: a failure is returned for the caller to log.
 */
export function optimizeDatabase(db: Db): OptimizeResult {
  const t0 = performance.now();
  try {
    db.pragma('optimize');
    return { ok: true, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    return {
      ok: false,
      ms: Math.round(performance.now() - t0),
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * The absolute path of the file a database was actually opened from, or null for an in-memory or temporary one. Read from
 * SQLite itself (`PRAGMA database_list`), so it is the database the handle really is, whatever configuration said.
 */
export function databaseFile(db: Db): string | null {
  const rows = db.pragma('database_list') as { name: string; file: string }[];
  const main = rows.find((r) => r.name === 'main');
  return main && main.file !== '' ? main.file : null;
}
