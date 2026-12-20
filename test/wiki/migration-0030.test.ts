/**
 * W5c.1 (ADR 0142): migration 0030 on an imported wiki. The fixture world with Ranalore's map page is imported at the
 * schema before 0030 (as a deployed bridge holds it); then 0030 runs: every entity, fact, document and image comes
 * through as it was, and the `map` type arrives by its once-only pass, never by a re-import. (The maps themselves came
 * by the once-only map import from the kept snapshot; it ran on the owner's wiki and went in W7a.3, ADR 0145.)
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import { MAP_TYPE_DEFINED, runUpgrades } from '../../src/wiki/upgrades.js';
import { frozenDb, frozenImages } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0030-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('keeps an imported wiki as it was, and the map type arrives by its once-only pass', () => {
  // W7a.1 (ADR 0145): the map world as the import made it at schema 0028 (before 0030), frozen, with its images.
  const db = frozenDb('before-0030', { path: join(dir, 'wiki.db') });
  frozenImages('before-0030', join(dir, 'images'));

  const svc = new WikiService(db);
  // Compare all the original columns. Migration 0041 adds application order.
  const columns = db
    .prepare<[], { name: string }>('PRAGMA table_info(revisions)')
    .all()
    .map((c) => c.name)
    .join(',');
  const snapshot = (t: string) =>
    db.prepare(`SELECT ${t === 'revisions' ? columns : '*'} FROM ${t} ORDER BY 1`).all();
  const kept = ['entities', 'facts', 'documents', 'blocks', 'images', 'image_lk', 'revisions'].map((t) => [
    t,
    // 0038 leaves every imported name unclassified.
    t === 'facts'
      ? snapshot(t).map((row) => ({ ...(row as Record<string, unknown>), name_kind: null }))
      : snapshot(t),
  ]);

  runMigrations(db, wikiMigrationsDir());

  for (const [t, rows] of kept) expect(snapshot(t as string), t as string).toEqual(rows);
  for (const t of ['maps', 'map_features', 'map_changes', 'map_tiles', 'map_sources'])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });

  // The pass: the type (counts logged at start; here returned).
  const ran = runUpgrades(svc, [MAP_TYPE_DEFINED]);
  expect(ran[0]!.counts).toEqual({ wikis: 1, defined: 1 });
  expect(runUpgrades(svc, [MAP_TYPE_DEFINED])).toEqual([]);
  db.close();
});
