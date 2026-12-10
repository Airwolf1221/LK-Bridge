/**
 * R1 (ADR 0098): the System's rows are archived, read back and counted immediately before migration 5740 drops their
 * tables; any failure stops before the drop.
 */
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, expect, it } from 'vitest';
import { defaultMigrationsDir, MigrationError, runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import {
  SYSTEM_TABLES,
  type SystemArchive,
  SystemArchiveError,
  verifySystemArchive,
} from '../../src/db/system-archive.js';

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A database as main left it before R1: every migration up to 5730 applied. */
function beforeRetirement(path = ':memory:'): Db {
  const dir = tmp('pre-r1-migrations-');
  const source = defaultMigrationsDir();
  for (const file of readdirSync(source))
    if (file.endsWith('.sql') && file.slice(0, 4) < '5740') cpSync(join(source, file), join(dir, file));
  const db = openDatabase(path);
  runMigrations(db, dir);
  return db;
}

const BLOB = gzipSync(Buffer.from('{"tree":"st_1"}'));

function fill(db: Db): void {
  db.exec(`
    INSERT INTO skills_operations VALUES ('p', 'page', 'ev1', 'h1', 'commit', '{}', NULL);
    INSERT INTO skills_operations VALUES ('p', 'page2', 'ev2', 'h2', 'commit', '{}', 'job_1');
    INSERT INTO skills_ap_items VALUES ('p', 'page', 'prop', 'item', 0);
    INSERT INTO skill_trees (id, project_id, graph_id, version, kind, currency, created_at, updated_at, updated_by)
      VALUES ('st_1', 'p', 'g', '1', 'combat', 'ordinary', 1, 1, 'owner');
    INSERT INTO skill_tree_regions (tree_id, region_id, label, colour, position) VALUES ('st_1', 'r', 'R', '#fff', 0);
    INSERT INTO skill_tree_roots VALUES ('st_1', 'root', '{}', 'continuing', NULL);
    INSERT INTO skill_tree_nodes (tree_id, node_id, category, transit, status)
      VALUES ('st_1', 'a', 'minor', 0, 'blank'), ('st_1', 'b', 'ability', 0, 'approved');
    INSERT INTO skill_tree_edges VALUES ('st_1', 'a', 'b');
    INSERT INTO skill_tree_layout (tree_id, element_id, x, y) VALUES ('st_1', 'a', 0, 0);
    INSERT INTO skill_tree_suggestions (id, tree_id, node_id, kind, status, principal_id, principal_label, category,
      base_status, created_at) VALUES ('sg_1', 'st_1', 'a', 'question', 'open', 'pr', 'Claude', 'minor', 'blank', 1);
    INSERT INTO progression_meter_styles VALUES ('p', 'res', 'prop', 'item', '{"name":"HP","icon":"heart"}');
    INSERT INTO runtime_settings (key, value, updated_at, updated_by)
      VALUES ('dash.cfg.SKILL_TREE_HISTORY_MAX', '300', 1, 'owner'), ('dash.cfg.WRITERS_MAX', '2', 1, 'owner');
  `);
  db.prepare(
    "INSERT INTO skill_tree_revisions (tree_id, revision, reason, at, by, node_count, edge_count, body) VALUES ('st_1', 1, 'created', 1, 'owner', 2, 1, ?)",
  ).run(BLOB);
}

const tableExists = (db: Db, name: string) =>
  (
    db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as {
      n: number;
    }
  ).n === 1;

it('archives every System row, reads it back, records it, then drops the tables and keeps meter styles', () => {
  const db = beforeRetirement();
  fill(db);
  const archiveDir = join(tmp('archives-'), 'archives');
  const result = runMigrations(db, defaultMigrationsDir(), { archiveDir });
  // The migrations after it (5750 on: C1.1, ADR 0099) apply in the same run.
  expect(result.applied[0]).toBe('5740_retire_system.sql');
  const a = result.systemArchive!;
  expect(a.path).toMatch(/archives\/system-v1-\d{8}T\d{6}Z\.json\.gz$/);
  expect(a.counts).toEqual({
    skills_operations: 2,
    skills_ap_items: 1,
    skill_trees: 1,
    skill_tree_regions: 1,
    skill_tree_roots: 1,
    skill_tree_nodes: 2,
    skill_tree_edges: 1,
    skill_tree_layout: 1,
    skill_tree_revisions: 1,
    skill_tree_suggestions: 1,
  });
  const bytes = readFileSync(a.path!);
  expect(a.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  expect(a.bytes).toBe(bytes.length);
  const archive = JSON.parse(gunzipSync(bytes).toString('utf8')) as SystemArchive;
  expect(archive.lastCommit).toBe('d82e812');
  expect(archive.manifest.map((m) => m.table)).toEqual([...SYSTEM_TABLES]);
  const trees = archive.manifest.find((m) => m.table === 'skill_trees')!;
  expect(trees.schema[0]).toMatch(/^CREATE TABLE skill_trees/);
  expect(trees.schema.some((s) => s.includes('skill_trees_project'))).toBe(true);
  const revision = archive.tables.skill_tree_revisions![0] as { body: { $base64: string } };
  expect(Buffer.from(revision.body.$base64, 'base64').equals(BLOB)).toBe(true);
  expect(archive.tables.skills_operations).toContainEqual(expect.objectContaining({ pending_job: 'job_1' }));
  // The audit log names the file, the counts and the checksum.
  const audit = db.prepare("SELECT * FROM audit_log WHERE action = 'system_mechanics.archive'").all() as {
    actor: string;
    target: string;
    after: string;
  }[];
  expect(audit).toHaveLength(1);
  expect(audit[0]!.target).toBe(a.path);
  expect(JSON.parse(audit[0]!.after)).toMatchObject({ path: a.path, sha256: a.sha256, counts: a.counts });
  // Gone: the tables and their indexes. Kept: set_meter's style memory, under its own name.
  for (const t of SYSTEM_TABLES) expect(tableExists(db, t)).toBe(false);
  expect(
    db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'skill%'").get() as { n: number },
  ).toEqual({ n: 0 });
  expect(tableExists(db, 'progression_meter_styles')).toBe(false);
  expect(db.prepare('SELECT style FROM meter_styles').get()).toEqual({
    style: '{"name":"HP","icon":"heart"}',
  });
  // The removed settings' dashboard values go; every other setting stays.
  expect(db.prepare("SELECT key FROM runtime_settings WHERE key LIKE 'dash.cfg.%'").all()).toEqual([
    { key: 'dash.cfg.WRITERS_MAX' },
  ]);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  // Once applied, never again.
  expect(runMigrations(db, defaultMigrationsDir(), { archiveDir }).applied).toEqual([]);
  db.close();
});

it('writes the archive next to an on-disk database by default', () => {
  const dir = tmp('bridge-data-');
  const db = beforeRetirement(join(dir, 'bridge.db'));
  fill(db);
  const result = runMigrations(db);
  expect(result.systemArchive!.path!.startsWith(join(dir, 'archives', 'system-v1-'))).toBe(true);
  expect(readdirSync(join(dir, 'archives'))).toHaveLength(1);
  db.close();
});

it('a fresh database (no System rows) starts cleanly: no file, no audit row', () => {
  const db = openDatabase(':memory:');
  const result = runMigrations(db);
  expect(result.applied).toContain('5740_retire_system.sql');
  expect(result.systemArchive).toEqual({
    path: null,
    counts: Object.fromEntries(SYSTEM_TABLES.map((t) => [t, 0])),
    sha256: null,
    bytes: 0,
  });
  for (const t of SYSTEM_TABLES) expect(tableExists(db, t)).toBe(false);
  expect(tableExists(db, 'meter_styles')).toBe(true);
  expect(
    db.prepare("SELECT count(*) AS n FROM audit_log WHERE action LIKE 'system_mechanics%'").get(),
  ).toEqual({
    n: 0,
  });
  db.close();
});

it('stops before the drop when the archive cannot be written, leaving every row and no partial file', () => {
  const db = beforeRetirement();
  fill(db);
  const parent = tmp('archives-blocked-');
  const archiveDir = join(parent, 'archives');
  writeFileSync(archiveDir, 'not a directory');
  expect(() => runMigrations(db, defaultMigrationsDir(), { archiveDir })).toThrow(MigrationError);
  expect(() => runMigrations(db, defaultMigrationsDir(), { archiveDir })).toThrow(
    /Stopped before migration 5740_retire_system\.sql: the System archive failed .*Nothing was dropped/,
  );
  expect(db.prepare("SELECT count(*) AS n FROM schema_migrations WHERE version = '5740'").get()).toEqual({
    n: 0,
  });
  expect(db.prepare('SELECT count(*) AS n FROM skill_tree_nodes').get()).toEqual({ n: 2 });
  expect(db.prepare('SELECT count(*) AS n FROM skills_operations').get()).toEqual({ n: 2 });
  expect(tableExists(db, 'progression_meter_styles')).toBe(true);
  expect(readdirSync(parent)).toEqual(['archives']);
  db.close();
});

it('stops before the drop when System rows exist but the database has nowhere to archive them', () => {
  const db = beforeRetirement();
  fill(db);
  expect(() => runMigrations(db)).toThrow(/no directory to archive them in.*Nothing was dropped/);
  expect(tableExists(db, 'skill_trees')).toBe(true);
  db.close();
});

it('refuses an archive whose counts do not match the tables', () => {
  const db = beforeRetirement();
  fill(db);
  const archiveDir = tmp('archives-check-');
  const a = runMigrations(db, defaultMigrationsDir(), { archiveDir }).systemArchive!;
  expect(verifySystemArchive(a.path!, a.counts).manifest).toHaveLength(SYSTEM_TABLES.length);
  expect(() => verifySystemArchive(a.path!, { ...a.counts, skill_tree_nodes: 3 })).toThrow(
    SystemArchiveError,
  );
  const archive = JSON.parse(gunzipSync(readFileSync(a.path!)).toString('utf8')) as {
    tables: Record<string, unknown[]>;
  };
  archive.tables.skill_tree_edges = [];
  const tampered = join(archiveDir, 'tampered.json.gz');
  writeFileSync(tampered, gzipSync(JSON.stringify(archive)));
  expect(() => verifySystemArchive(tampered, a.counts)).toThrow(/skill_tree_edges: the database holds 1 row/);
  expect(existsSync(`${a.path!}.partial`)).toBe(false);
  db.close();
});
