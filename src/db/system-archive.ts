/**
 * The System mechanics' data, archived before migration 5740 drops their tables (ADR 0098).
 *
 * The bridge's System mechanics (the progression ledgers' operations, the Skill Tree Builder's drafts and the agents'
 * suggestions for them) were retired; their code is in git history (last commit d82e812). Their rows are kept as one
 * gzipped JSON file in the bridge's data directory, `archives/system-v1-<UTC timestamp>.json.gz` next to the database,
 * written and read back before the drop. `runMigrations` calls `archiveSystemTables` immediately before it applies
 * 5740; if the file cannot be written, or a table's count in the file differs from the table's, it throws and the
 * migration is not applied, so nothing is dropped.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db } from './open.js';

/** The migration that drops the tables below; the archive runs immediately before it. */
export const SYSTEM_DROP_MIGRATION = '5740_retire_system.sql';

/** The commit that last held the System mechanics (the archive of the code). */
export const SYSTEM_LAST_COMMIT = 'd82e812';

/** Every table only the System mechanics used, in the order they are archived. */
export const SYSTEM_TABLES = [
  'skills_operations',
  'skills_ap_items',
  'skill_trees',
  'skill_tree_regions',
  'skill_tree_roots',
  'skill_tree_nodes',
  'skill_tree_edges',
  'skill_tree_layout',
  'skill_tree_revisions',
  'skill_tree_suggestions',
] as const;

export const ARCHIVE_FORMAT = 'lk-bridge-system-archive';

export interface ManifestEntry {
  readonly table: string;
  readonly rows: number;
  /** The table's CREATE statement, then its indexes' and triggers', as SQLite holds them. */
  readonly schema: readonly string[];
}

export interface SystemArchive {
  readonly format: typeof ARCHIVE_FORMAT;
  readonly version: 1;
  readonly createdAt: string;
  readonly lastCommit: string;
  readonly manifest: readonly ManifestEntry[];
  /** Each table's rows; a BLOB value is `{ "$base64": "…" }`. */
  readonly tables: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}

export interface ArchiveOutcome {
  /** Null when no System table held a row: nothing to keep, no file written. */
  readonly path: string | null;
  readonly counts: Readonly<Record<string, number>>;
  readonly sha256: string | null;
  readonly bytes: number;
}

export class SystemArchiveError extends Error {
  override readonly name = 'SystemArchiveError';
}

/** `archives/` next to the database file, or null for an in-memory database. */
export function defaultArchiveDir(db: Db): string | null {
  const file = db.name;
  if (!file || file === ':memory:') return null;
  return join(dirname(resolve(file)), 'archives');
}

function present(db: Db): string[] {
  const names = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (r) => r.name,
    ),
  );
  return SYSTEM_TABLES.filter((t) => names.has(t));
}

function count(db: Db, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;
}

function encode(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row))
    out[k] = Buffer.isBuffer(v) ? { $base64: v.toString('base64') } : typeof v === 'bigint' ? String(v) : v;
  return out;
}

function schemaOf(db: Db, table: string): string[] {
  const own = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
    sql: string;
  };
  const rest = (
    db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = ? AND sql IS NOT NULL ORDER BY type, name",
      )
      .all(table) as { sql: string }[]
  ).map((r) => r.sql);
  return [own.sql, ...rest];
}

/** The archive's content, read from the database as it stands (every row of every System table that exists). */
export function readSystemTables(db: Db, now: Date): SystemArchive {
  const manifest: ManifestEntry[] = [];
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const table of present(db)) {
    const rows = (
      db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all() as Record<string, unknown>[]
    ).map(encode);
    tables[table] = rows;
    manifest.push({ table, rows: rows.length, schema: schemaOf(db, table) });
  }
  return {
    format: ARCHIVE_FORMAT,
    version: 1,
    createdAt: now.toISOString(),
    lastCommit: SYSTEM_LAST_COMMIT,
    manifest,
    tables,
  };
}

/**
 * Reads an archive file back and checks it against the counts it must hold: every table named, the manifest's count
 * and the rows in the file both equal to `expected`. Throws on any difference.
 */
export function verifySystemArchive(path: string, expected: Readonly<Record<string, number>>): SystemArchive {
  let archive: SystemArchive;
  try {
    archive = JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as SystemArchive;
  } catch (e) {
    throw new SystemArchiveError(`the archive ${path} could not be read back: ${(e as Error).message}`);
  }
  if (archive.format !== ARCHIVE_FORMAT || archive.version !== 1)
    throw new SystemArchiveError(
      `the archive ${path} is not a System archive (format ${String(archive.format)})`,
    );
  const tables = Object.keys(expected);
  const listed = archive.manifest.map((m) => m.table);
  if (listed.length !== tables.length || tables.some((t) => !listed.includes(t)))
    throw new SystemArchiveError(
      `the archive's manifest lists ${listed.join(', ') || 'no table'}, expected ${tables.join(', ')}`,
    );
  for (const m of archive.manifest) {
    const rows = archive.tables[m.table]?.length ?? -1;
    if (m.rows !== expected[m.table] || rows !== expected[m.table])
      throw new SystemArchiveError(
        `${m.table}: the database holds ${expected[m.table]} row(s), the archive's manifest ${m.rows} and its rows ${rows}`,
      );
  }
  return archive;
}

function stamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
}

/**
 * Writes every row of every System table to `<dir>/system-v1-<UTC timestamp>.json.gz` (a temporary file, synced, then
 * renamed), reads it back, and compares each table's count in the file with the table's own. Records the export in the
 * audit log. Writes nothing when no System table holds a row. Throws `SystemArchiveError` on any failure, leaving no
 * partial file behind.
 */
export function archiveSystemTables(
  db: Db,
  o: { readonly dir: string | null; readonly now?: Date },
): ArchiveOutcome {
  const now = o.now ?? new Date();
  const tables = present(db);
  const counts: Record<string, number> = {};
  for (const t of tables) counts[t] = count(db, t);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return { path: null, counts, sha256: null, bytes: 0 };
  if (!o.dir)
    throw new SystemArchiveError(
      `the System tables hold ${total} row(s) but the database has no directory to archive them in`,
    );
  const archive = readSystemTables(db, now);
  for (const m of archive.manifest)
    if (m.rows !== counts[m.table])
      throw new SystemArchiveError(`${m.table}: counted ${counts[m.table]} row(s) but read ${m.rows}`);
  const body = gzipSync(Buffer.from(JSON.stringify(archive), 'utf8'), { level: 9 });
  const path = join(o.dir, `system-v1-${stamp(now)}.json.gz`);
  const tmp = `${path}.partial`;
  try {
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, body);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new SystemArchiveError(`the archive ${path} could not be written: ${(e as Error).message}`);
  }
  try {
    verifySystemArchive(path, counts);
  } catch (e) {
    rmSync(path, { force: true });
    throw e;
  }
  const sha256 = createHash('sha256').update(body).digest('hex');
  db.prepare(
    'INSERT INTO audit_log (at, actor, action, target, before, after) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    now.getTime(),
    'system',
    'system_mechanics.archive',
    path,
    null,
    JSON.stringify({ path, counts, sha256, bytes: body.length, lastCommit: SYSTEM_LAST_COMMIT }),
  );
  return { path, counts, sha256, bytes: body.length };
}
