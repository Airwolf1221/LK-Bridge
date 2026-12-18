/**
 * W7a.1 (ADR 0145): the frozen fixture worlds. Until W7a the tests built "the imported fixture world" by running the
 * one-off importer over an in-memory LegendKeeper snapshot (the importer's test fixture), and the map tests the same
 * with the map import. Both are finished for good, and went in W7a.3; so each world was generated once (by
 * test/wiki/frozen/freeze.ts, while the importer existed; it went with it) and is stored in test/fixtures/wiki-worlds/.
 *
 * A test opens a world and migrates it forward, as a live wiki is migrated at the bridge's start (`frozenWiki`), so
 * every later migration runs on realistic data too. The migration tests open their world as stored, at the older
 * schema it was imported at (`frozenDb`), and migrate it themselves.
 *
 * Keeping them current (ADR 0145): nothing can regenerate a world once the importer has gone. A new migration needs
 * nothing: it runs on every world each test opens, and on every `before-*` world in worlds.test.ts. When a change wants
 * the worlds stored as it leaves them (a migration that rewrites rows, or a once-only pass the tests should see as
 * done), `npx tsx test/wiki/frozen/refreeze.ts [--pass <name>]` migrates each current world forward, runs the named
 * passes and stores it again, printing what changed; the `before-*` worlds stay as they are (they are the schemas the
 * migration tests start from).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import type { Db } from '../../../src/db/open.js';
import { prepareWikiDatabase } from '../../../src/wiki/db.js';
import { WikiService } from '../../../src/wiki/service.js';
import type { StoreOptions } from '../../../src/wiki/store.js';

export const WORLDS_DIR = join(import.meta.dirname, '../../fixtures/wiki-worlds');

/**
 * Every stored world, and what it is: as stored with it (its `about`), so the paths name the importer's test fixtures as
 * they were when it was generated (they went with the importer in W7a.3).
 */
export const WORLDS = {
  fixture: 'the fixture world (test/wiki/import/fixture.ts) imported, as most wiki tests used it',
  'fixture-test': 'the same, as the wiki of the admin stack’s project (`test`)',
  'real-shaped': 'the real-shaped world (test/wiki/import/realshape.ts) imported, for the round trips',
  w2a2: 'the W2a.2 world (test/wiki/import/w2a2world.ts: containers, layouts, tables, collections) imported',
  'big-ledger': 'a page with a table of 2,000 rows and a block of 25,000 characters (tools.test.ts)',
  unresolved:
    'the fixture with a mononym’s surname and an “Unresolved Material” section (migration-0017.test.ts)',
  images:
    'W5a’s image world (test/wiki/w5a-world.ts) imported with its image files, before its pre-W5a types',
  maps: 'W5c’s map world (test/wiki/maps/map-world.ts) imported with its images, and its maps imported',
  'maps-test': 'the same, as the wiki of the admin stack’s project (`test`)',
  'before-0013':
    'the fixture imported at schema 0012 with 0016 to 0021 and 0023’s side columns (migration-0013)',
  'before-0014':
    'the fixture imported at schema 0013 with 0016 to 0021 and 0023’s side columns (migration-0014)',
  'before-0015': 'the fixture imported at every schema but 0015 (migration-0015)',
  'before-0021': 'the fixture imported at schema 0020 with 0023’s side columns (w4f-feedback.test.ts)',
  'before-0022': 'the fixture imported at schema 0021 with 0023’s side columns (migration-0022)',
  'before-0023': 'the fixture imported at schema 0022 with 0023’s side columns (migration-0023)',
  'before-0024': 'the fixture imported at schema 0023 (migration-0024)',
  'before-0025': 'the fixture imported at schema 0024 (migration-0025)',
  'before-0026': 'the fixture imported at schema 0025 (migration-0026)',
  'before-0027': 'the fixture imported at schema 0026 (migration-0027)',
  'before-0028': 'the fixture imported at every schema of W5c.2 but 0028 (migration-0028)',
  'before-0030': 'the map world imported at schema 0028 with its images, before maps (migration-0030)',
  'before-0031': 'the fixture imported at schema 0030 (migration-0031)',
} as const;

export type WorldName = keyof typeof WORLDS;

/** What `<name>.json` holds beside the database. */
export interface WorldMeta {
  readonly name: WorldName;
  readonly about: string;
  /** The wiki's slug in the world. */
  readonly slug: string;
  /** The migrations applied when it was stored. */
  readonly schema: string[];
  /** The import's report (the importer's own return value), for the tests that read it. */
  readonly report: unknown;
  /** The image files stored beside it (`<name>.images.json.gz`), by their path under the image directory. */
  readonly images: string[];
}

const dbFile = (name: WorldName) => join(WORLDS_DIR, `${name}.sqlite.gz`);
const metaFile = (name: WorldName) => join(WORLDS_DIR, `${name}.json`);
const imagesFile = (name: WorldName) => join(WORLDS_DIR, `${name}.images.json.gz`);

const bytesCache = new Map<WorldName, Buffer>();
function bytesOf(name: WorldName): Buffer {
  let b = bytesCache.get(name);
  if (!b) {
    b = gunzipSync(readFileSync(dbFile(name)));
    bytesCache.set(name, b);
  }
  return b;
}

export function worldMeta(name: WorldName): WorldMeta {
  return JSON.parse(readFileSync(metaFile(name), 'utf8')) as WorldMeta;
}

/** The import's report the world was made with (as `runImport` returned it). */
export function importReportOf<T = unknown>(name: WorldName): T {
  return worldMeta(name).report as T;
}

/**
 * A world's database exactly as stored, not migrated: in memory, or written to `path` and opened there. For the
 * migration tests, which start from the schema the world was imported at.
 */
export function frozenDb(name: WorldName, o: { path?: string } = {}): Db {
  if (o.path) {
    mkdirSync(dirname(o.path), { recursive: true });
    writeFileSync(o.path, bytesOf(name));
    const db = new Database(o.path);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.pragma('synchronous = NORMAL');
    return db;
  }
  const db = new Database(bytesOf(name));
  db.pragma('foreign_keys = ON');
  return db;
}

/** Writes a world's image files under `dir` (the wiki's image directory). */
export function frozenImages(name: WorldName, dir: string): number {
  const files = worldMeta(name).images;
  if (!files.length) return 0;
  const all = JSON.parse(gunzipSync(readFileSync(imagesFile(name))).toString('utf8')) as Record<
    string,
    string
  >;
  for (const [rel, b64] of Object.entries(all)) {
    const to = join(dir, rel);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, Buffer.from(b64, 'base64'));
  }
  return files.length;
}

/**
 * A world opened as the bridge opens its wiki: checked, stamped and migrated forward to today's schema, with the
 * service over it. In memory unless `path` is given; its image files are written to `imageDir` if given.
 */
export function frozenWiki(
  name: WorldName,
  o: { path?: string; imageDir?: string; options?: StoreOptions } = {},
): WikiService {
  if (o.imageDir) frozenImages(name, o.imageDir);
  if (o.path) {
    mkdirSync(dirname(o.path), { recursive: true });
    writeFileSync(o.path, bytesOf(name));
    return WikiService.open(o.path, o.options ?? {});
  }
  const { db } = prepareWikiDatabase(frozenDb(name));
  return new WikiService(db, o.options ?? {});
}

/** Stores a world (the generator's and refreeze's side). */
export function storeWorld(
  name: WorldName,
  db: Db,
  report: unknown,
  imageDir?: string,
): { bytes: number; gzipped: number; images: number } {
  mkdirSync(WORLDS_DIR, { recursive: true });
  // A file opened in WAL mode is stored as a rollback-journal file: SQLite reads a WAL header back only from disk.
  if (db.name !== ':memory:' && db.name !== '') db.pragma('journal_mode = DELETE');
  const bytes = db.serialize();
  const gz = gzipSync(bytes, { level: 9 });
  writeFileSync(dbFile(name), gz);
  const images: Record<string, string> = {};
  if (imageDir) {
    for (const rel of listFiles(imageDir)) images[rel] = readFileSync(join(imageDir, rel)).toString('base64');
    writeFileSync(imagesFile(name), gzipSync(JSON.stringify(images), { level: 9 }));
  }
  const schema = (
    db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: string }[]
  ).map((r) => r.version);
  const slug = (db.prepare('SELECT slug FROM wikis ORDER BY id LIMIT 1').get() as { slug: string }).slug;
  const meta: WorldMeta = {
    name,
    about: WORLDS[name],
    slug,
    schema,
    report,
    images: Object.keys(images).sort(),
  };
  writeFileSync(metaFile(name), `${JSON.stringify(meta, null, 1)}\n`);
  bytesCache.delete(name);
  return { bytes: bytes.length, gzipped: gz.length, images: Object.keys(images).length };
}

function listFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

/** The world of the fixture (or the map world) imported as the wiki `slug`: `arkona`, or the admin stack's `test`. */
export function worldFor(kind: 'fixture' | 'maps', slug: string): WorldName {
  if (slug === 'arkona') return kind;
  if (slug === 'test') return `${kind}-test`;
  throw new Error(`no frozen ${kind} world is the wiki ${slug}: the stored ones are arkona and test`);
}

/** The LegendKeeper project id the fixture's worlds were imported from (the tests' project selector names it). */
export const PROJECT = 'prj_arkona';
