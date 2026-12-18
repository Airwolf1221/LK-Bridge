/**
 * W7a.1 (ADR 0145): the frozen fixture worlds. Each is stored whole and as described, opens migrated forward to
 * today's schema (the `before-*` worlds too: every later migration runs on realistic data) and keeps its image files.
 * Until W7a.3 (ADR 0145) each was also checked against what the import made of the same input; the importer has gone,
 * and nothing can make them again (refreeze.ts migrates them forward).
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Db } from '../../../src/db/open.js';
import { prepareWikiDatabase, wikiMigrationsDir } from '../../../src/wiki/db.js';
import { relativePathOf } from '../../../src/wiki/images/store.js';
import { CURRENT_WORLDS } from './refreeze.js';
import {
  frozenDb,
  frozenImages,
  frozenWiki,
  worldMeta,
  WORLDS,
  WORLDS_DIR,
  type WorldName,
} from './worlds.js';

const NAMES = Object.keys(WORLDS) as WorldName[];
const migrations = readdirSync(wikiMigrationsDir())
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .map((f) => f.slice(0, 4));
const schemaOf = (db: Db) =>
  db
    .prepare<[], { version: string }>('SELECT version FROM schema_migrations ORDER BY version')
    .all()
    .map((r) => r.version.slice(0, 4));
const clean = (db: Db) => {
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
};
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('every frozen world', () => {
  it.each(NAMES)('%s is stored whole and as its description says', (name) => {
    expect(existsSync(join(WORLDS_DIR, `${name}.sqlite.gz`))).toBe(true);
    const meta = worldMeta(name);
    expect(meta).toMatchObject({ name, about: WORLDS[name] });
    const db = frozenDb(name);
    clean(db);
    expect(schemaOf(db)).toEqual(meta.schema.map((v) => v.slice(0, 4)));
    expect(db.prepare<[], { slug: string }>('SELECT slug FROM wikis').all()).toEqual([{ slug: meta.slug }]);
    // The world as the import made it: its revisions are the import's.
    expect(db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE author = 'importer'").get()).not.toEqual({
      n: 0,
    });
    db.close();
  });

  it.each(NAMES)('%s opens migrated forward to today’s schema, clean', (name) => {
    const db = frozenDb(name);
    const { migrations: r } = prepareWikiDatabase(db);
    expect(schemaOf(db)).toEqual(migrations);
    expect(r.applied.map((v) => v.slice(0, 4))).toEqual(
      migrations.filter((m) => !worldMeta(name).schema.some((s) => s.startsWith(m))),
    );
    clean(db);
    db.close();
  });

  it('the migration tests’ worlds stay at their schemas; every other is refrozen when a change asks for it', () => {
    expect(CURRENT_WORLDS).toEqual(NAMES.filter((n) => !n.startsWith('before-')));
    for (const n of NAMES.filter((n) => n.startsWith('before-'))) {
      const m = n.slice('before-'.length);
      expect(
        worldMeta(n).schema.some((s) => s.startsWith(m)),
        n,
      ).toBe(false);
    }
  });

  it.each(NAMES.filter((n) => worldMeta(n).images.length > 0))(
    '%s writes the file of every image it holds',
    (name) => {
      const dir = mkdtempSync(join(tmpdir(), 'wiki-frozen-images-'));
      dirs.push(dir);
      expect(frozenImages(name, dir)).toBe(worldMeta(name).images.length);
      const db = frozenDb(name);
      const files = db.prepare<[], { sha256: string }>('SELECT sha256 FROM image_files').all();
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) expect(existsSync(join(dir, relativePathOf(f.sha256))), f.sha256).toBe(true);
      db.close();
    },
  );

  it('opens as a service, in memory or at a path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wiki-frozen-path-'));
    dirs.push(dir);
    for (const svc of [frozenWiki('fixture'), frozenWiki('fixture', { path: join(dir, 'wiki.db') })]) {
      expect(svc.entity('arkona', 'Mehrana al-Khalid').uid).toMatch(/^e_/);
      svc.close();
    }
  });
});
