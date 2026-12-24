/**
 * BACKUP-1 (issue #321): bridge.db records that this installation has a wiki (migration 5910, `wiki_installation`), so
 * that a missing wiki.db is never taken for a new installation.
 *
 * Until then, with WIKI_ENABLED=true and no wiki.db, the wiki's store created an empty file and the bridge started as if
 * all were well. After a restore of the bridge's database alone, the nightly backup then copied the empty wiki, and after
 * 14 nights the good local copies were gone. Now:
 *
 * - each start records the wiki that is open (its slug, and since when it has been primary), so the record travels with
 *   every copy of bridge.db;
 * - at the start, before anything creates the file, a recorded wiki whose wiki.db is missing, or holds no wiki, stops
 *   the bridge ({@link missingWikiRefusal}), creating and changing nothing; with no record all is as before, so a new
 *   installation still starts;
 * - `npm run wiki:start-empty` (the bridge stopped) clears the record, for the rare case of wanting an empty wiki on
 *   purpose ({@link main});
 * - deploy/backup.sh reads the record too: a recorded wiki whose file is missing is an ERROR there, after the bridge's
 *   own copy is written.
 */
import { existsSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import type { Db } from '../db/open.js';
import { openDatabase } from '../db/open.js';

/** The wiki's stamp in SQLite's header (`src/wiki/db.ts`, WIKI_APPLICATION_ID), repeated so this module opens nothing. */
const WIKI_APPLICATION_ID = 0x574b4931;

/** The command that clears the record, as the refusal names it. */
export const START_EMPTY_COMMAND =
  'sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run wiki:start-empty';

export interface WikiRecord {
  readonly slug: string;
  /** When the wiki became primary (ms), or null while it was in shadow when last recorded. */
  readonly primarySince: number | null;
  /** When this installation first recorded a wiki (ms). */
  readonly recordedAt: number;
}

interface Row {
  slug: string;
  primary_since: number | null;
  recorded_at: number;
}

/** The record in bridge.db, or null when there is none (or the table is not there yet: an older database). */
export function readWikiRecord(db: Pick<Db, 'prepare'>): WikiRecord | null {
  let row: Row | undefined;
  try {
    row = db.prepare('SELECT slug, primary_since, recorded_at FROM wiki_installation WHERE id = 1').get() as
      Row | undefined;
  } catch {
    return null;
  }
  return row ? { slug: row.slug, primarySince: row.primary_since, recordedAt: row.recorded_at } : null;
}

/**
 * Records the wiki that is open (the primary one first, else the first), keeping when the installation first recorded
 * one. A file that holds no wiki yet records nothing. Returns the record as it now stands.
 */
export function recordWiki(bridge: Db, wiki: Pick<Db, 'prepare'>, now: number): WikiRecord | null {
  const w = wiki
    .prepare(
      'SELECT slug, primary_since FROM wikis ORDER BY primary_since IS NULL, primary_since, id LIMIT 1',
    )
    .get() as { slug: string; primary_since: number | null } | undefined;
  if (!w) return readWikiRecord(bridge);
  bridge
    .prepare(
      `INSERT INTO wiki_installation (id, slug, primary_since, recorded_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET slug = excluded.slug, primary_since = excluded.primary_since`,
    )
    .run(w.slug, w.primary_since, now);
  return readWikiRecord(bridge);
}

/** Clears the record (the empty-wiki command). Returns what it cleared, or null when there was none. */
export function clearWikiRecord(db: Db): WikiRecord | null {
  const r = readWikiRecord(db);
  if (r) db.prepare('DELETE FROM wiki_installation WHERE id = 1').run();
  return r;
}

/**
 * What is wrong with the wiki's file, read without creating or changing it: `missing` (no file), `empty` (a file that
 * holds no wiki: no bytes, not the wiki's database, or no wiki in it), or null when it holds a wiki.
 */
export function wikiFileProblem(path: string): { kind: 'missing' | 'empty'; detail: string } | null {
  if (!existsSync(path)) return { kind: 'missing', detail: 'does not exist' };
  try {
    if (statSync(path).size === 0) return { kind: 'empty', detail: 'is an empty file' };
  } catch (e) {
    return { kind: 'missing', detail: `cannot be read (${(e as Error).message})` };
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    if (db.pragma('application_id', { simple: true }) !== WIKI_APPLICATION_ID)
      return { kind: 'empty', detail: 'is not the wiki’s database' };
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'wikis'").get();
    const n = hasTable ? (db.prepare('SELECT count(*) AS n FROM wikis').get() as { n: number }).n : 0;
    return n === 0 ? { kind: 'empty', detail: 'holds no wiki' } : null;
  } catch (e) {
    return { kind: 'empty', detail: `cannot be opened as a database (${(e as Error).message})` };
  } finally {
    db?.close();
  }
}

/**
 * The refusal at the start, in words, or null when the start may go on: a wiki is recorded and its file is missing or
 * holds no wiki. It says what is missing, that nothing was changed, where the restore steps are, and, last, the command
 * for an empty wiki on purpose.
 */
export function missingWikiRefusal(record: WikiRecord | null, wikiPath: string): string | null {
  if (!record) return null;
  const problem = wikiFileProblem(wikiPath);
  if (!problem) return null;
  const since =
    record.primarySince !== null
      ? `, primary since ${new Date(record.primarySince).toISOString().slice(0, 10)}`
      : '';
  return [
    `The wiki's database is ${problem.kind === 'missing' ? 'missing' : 'empty'}: bridge.db records that this installation has the wiki ${record.slug}${since}, but ${wikiPath} ${problem.detail}.`,
    'The bridge did not start, and nothing was created or changed.',
    'Restore the wiki from its backup: docs/runbook-deploy.md, "Backups and restore" (deploy/restore.sh --wiki <wiki copy>), or, from Google Drive, "Disaster recovery from Google Drive".',
    `Only if you want an empty wiki on purpose: stop the bridge, run ${START_EMPTY_COMMAND}, and start it again.`,
  ].join('\n');
}

// ================================================================================================ the command

/**
 * `npm run wiki:start-empty [-- --db <bridge.db>]`: with the bridge stopped, clears the record so the next start makes
 * an empty wiki. Exit codes: 0 done (or nothing to clear), 1 refused (the bridge is running), 2 usage.
 */
export function main(
  argv: readonly string[],
  o: { out?: (s: string) => void; err?: (s: string) => void; now?: () => number } = {},
): number {
  const out = o.out ?? ((s: string) => process.stdout.write(`${s}\n`));
  const err = o.err ?? ((s: string) => process.stderr.write(`${s}\n`));
  const i = argv.indexOf('--db');
  const path = i >= 0 ? argv[i + 1] : (process.env.DB_PATH ?? './data/bridge.db');
  if (!path) {
    err('usage: npm run wiki:start-empty -- [--db /var/lib/lk-bridge/bridge.db]');
    return 2;
  }
  if (!existsSync(path)) {
    err(`There is no bridge database at ${path}.`);
    return 2;
  }
  const db = openDatabase(path);
  try {
    // ADR 0023: a running bridge keeps its heartbeat fresh (every 15 s); this command is for a stopped one.
    const holder = (() => {
      try {
        return db.prepare('SELECT pid, hostname, heartbeat_at FROM bridge_instance WHERE slot = 1').get() as
          { pid: number; hostname: string; heartbeat_at: number } | undefined;
      } catch {
        return undefined;
      }
    })();
    const now = (o.now ?? Date.now)();
    if (holder && now - holder.heartbeat_at < 60_000) {
      err(
        `REFUSED: the bridge is running (pid ${holder.pid} on ${holder.hostname}). Stop it first (sudo systemctl stop lk-bridge), then run this again. Nothing was changed.`,
      );
      return 1;
    }
    const cleared = clearWikiRecord(db);
    if (!cleared) {
      out(
        'bridge.db records no wiki: nothing to clear. The next start opens (or creates) the wiki as it finds it.',
      );
      return 0;
    }
    out(
      `Cleared the record of the wiki ${cleared.slug} (recorded since ${new Date(cleared.recordedAt).toISOString().slice(0, 10)}) from ${path}.`,
    );
    out(
      'The next start no longer refuses a missing wiki: it creates an empty wiki.db, and records that wiki once it holds one. Nothing else was changed.',
    );
    return 0;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
