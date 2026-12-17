/**
 * W5c.1 (ADR 0142): migration 0030 on an imported wiki. The fixture world with Ranalore's map page is imported at the
 * schema before 0030 (as a deployed bridge holds it); then 0030 runs: every entity, fact, document and image comes
 * through as it was, and the maps arrive by the once-only passes (the `map` type, then the map import from the kept
 * snapshot), never by a re-import.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from '../../src/wiki/db.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { importLkMaps } from '../../src/wiki/maps/lk-import.js';
import { WikiService } from '../../src/wiki/service.js';
import { MAP_TYPE_DEFINED, runUpgrades } from '../../src/wiki/upgrades.js';
import { buildFixture, entryOf, PROJECT } from './import/fixture.js';
import { mapSpecs, png } from './maps/map-world.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0030-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('keeps an imported wiki as it was, and the maps arrive by the once-only passes', async () => {
  const before = join(dir, 'before');
  mkdirSync(before);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0030'))
    copyFileSync(join(wikiMigrationsDir(), f), join(before, f));
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, before);

  const svc = new WikiService(db);
  const bytes = { a: await png(1000, 500, 10), b: await png(2000, 1000, 200), c: await png(600, 600, 120) };
  const f = buildFixture({ specs: mapSpecs(bytes) });
  f.world.snapshots.length = 0;
  f.world.manifests.clear();
  f.world.addSnapshot(
    'full',
    Date.UTC(2026, 11, 12),
    mapSpecs(bytes).map((s) => entryOf(f.world, s)),
  );
  await runImport(svc, new BridgeReader(f.db), f.world, {
    wiki: 'arkona',
    guard: false,
    imageDir: join(dir, 'images'),
  });
  const snapshot = (t: string) => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all();
  const kept = ['entities', 'facts', 'documents', 'blocks', 'images', 'image_lk', 'revisions'].map((t) => [
    t,
    snapshot(t),
  ]);

  runMigrations(db, wikiMigrationsDir());

  for (const [t, rows] of kept) expect(snapshot(t as string), t as string).toEqual(rows);
  for (const t of ['maps', 'map_features', 'map_changes', 'map_tiles', 'map_sources'])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });

  // The passes: the type, then the maps from the kept snapshot (counts logged at start; here returned).
  const ran = runUpgrades(svc, [MAP_TYPE_DEFINED]);
  expect(ran[0]!.counts).toEqual({ wikis: 1, defined: 1 });
  const r = await importLkMaps(svc, 'arkona', f.world, PROJECT);
  expect(r).toMatchObject({ maps: 2, features: { total: 11 }, moments: { read: 2, questions: 1 } });
  expect(db.prepare('SELECT COUNT(*) AS n FROM map_features WHERE deleted = 0').get()).toEqual({ n: 11 });
  db.close();
});
