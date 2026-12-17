/**
 * The wiki's own database (W1, ADR 0104 decision 2): a separate SQLite file with its own numbered migrations
 * (`src/wiki/migrations/`, copied to `dist/wiki/migrations/` by the build), run by the bridge's migration runner.
 *
 * The two databases never mix. The wiki's file is stamped with {@link WIKI_APPLICATION_ID} in SQLite's header
 * (`PRAGMA application_id`): the wiki refuses to open a file that is the bridge's (the same path, a foreign stamp, or
 * the bridge's tables), and the bridge's `openDatabase` refuses a file with the wiki's stamp.
 */
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations, type MigrationResult } from '../db/migrate.js';
import { openDatabase, type Db } from '../db/open.js';

/** `WKI1` in SQLite's application id: the stamp of a wiki database. */
export const WIKI_APPLICATION_ID = 0x574b4931;

export class WikiDatabaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WikiDatabaseError';
  }
}

export function wikiMigrationsDir(): string {
  // From the module's path, not `new URL(…, import.meta.url)`: the global URL may be a DOM's (the reader's jsdom tests).
  return join(dirname(fileURLToPath(import.meta.url)), 'migrations') + '/';
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

export interface OpenWikiOptions {
  /** The bridge's database path (DB_PATH): the wiki refuses to open the same file. */
  readonly bridgeDbPath?: string;
}

export interface OpenedWiki {
  readonly db: Db;
  readonly migrations: MigrationResult;
}

/**
 * Opens (creating if need be) the wiki database at `path`, stamps it, and applies its migrations. `:memory:` is
 * accepted for tests.
 */
export function openWikiDatabase(path: string, options: OpenWikiOptions = {}): OpenedWiki {
  if (path !== ':memory:' && options.bridgeDbPath && options.bridgeDbPath !== ':memory:') {
    if (real(path) === real(options.bridgeDbPath))
      throw new WikiDatabaseError(
        `WIKI_DB_PATH and DB_PATH name the same file (${path}): the wiki keeps its own database and never opens the bridge's.`,
      );
  }
  return prepareWikiDatabase(openDatabase(path, { allowWiki: true }), path);
}

/**
 * Checks and stamps an open database as the wiki's, sets the wiki's pragmas and applies its migrations (what
 * {@link openWikiDatabase} does once the file is open). W7a.1 (ADR 0145): the tests' frozen worlds, deserialised into
 * memory, are migrated forward through this too, as a live wiki is at the bridge's start. Closes `db` on failure.
 */
export function prepareWikiDatabase(db: Db, path = ':memory:'): OpenedWiki {
  try {
    const id = db.pragma('application_id', { simple: true }) as number;
    if (id !== 0 && id !== WIKI_APPLICATION_ID)
      throw new WikiDatabaseError(`${path} is not a wiki database (its application id is ${id}).`);
    if (id === 0) {
      const tables = db
        .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name);
      if (tables.some((t) => t !== 'schema_migrations'))
        throw new WikiDatabaseError(
          `${path} already holds tables that are not the wiki's (${tables.slice(0, 3).join(', ')}…): the wiki never opens another database.`,
        );
      db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
    }
    // The wiki's working set: a larger page cache than SQLite's 2 MB default (the steady-memory budget is 1 GB), and
    // temporary B-trees in memory.
    db.pragma('cache_size = -65536');
    db.pragma('temp_store = MEMORY');
    const migrations = runMigrations(db, wikiMigrationsDir());
    return { db, migrations };
  } catch (e) {
    db.close();
    throw e;
  }
}
