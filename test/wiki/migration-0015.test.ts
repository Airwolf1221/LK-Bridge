/**
 * W4c.3 (ADR 0124): migration 0015 on an imported wiki. The fixture world is imported at schema 0014 (as a deployed
 * bridge holds it), with revisions on it; then 0015 runs. It only adds the collection tables: every table the wiki had
 * comes through row for row, the database checks clean, and collections can then be made, read and reverted on the
 * imported world. Nothing needs a re-import.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { listCollections, makeCollection, readCollection } from '../../src/wiki/collections.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from '../../src/wiki/db.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0015-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('adds collections to an imported wiki, carrying every record forward', async () => {
  // Schema 0014: the migrations before this one.
  const before = join(dir, 'before');
  mkdirSync(before);
  // W4c.5 (ADR 0126): with 0016 too, whose revision columns today's code writes as it imports.
  for (const f of readdirSync(wikiMigrationsDir()).filter(
    (f) => /^\d{4}_.*\.sql$/.test(f) && (f < '0015' || f.startsWith('0016')),
  ))
    copyFileSync(join(wikiMigrationsDir(), f), join(before, f));
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, before);

  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  // A revision after the import, as the live wiki has.
  const ent = db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE deleted = 0 AND person_id IS NULL AND type_key = 'character' ORDER BY id LIMIT 1",
    )
    .get()!.uid;
  svc.edit('arkona', { author: 'owner' }, [{ op: 'create_entity', type: 'place', name: 'Made Before 0015' }]);

  const tables = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
    )
    .all()
    .map((t) => t.name);
  expect(tables).not.toContain('collections');
  const snapshot = () =>
    Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY 1`).all()]));
  const was = snapshot();
  expect(was.entities!.length).toBeGreaterThan(10);

  // 0015.
  const r = runMigrations(db, wikiMigrationsDir());
  expect(r.applied).toEqual([expect.stringMatching(/^0015/)]);
  expect(snapshot()).toEqual(was);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

  // Collections on the migrated, imported world.
  const fresh = new WikiService(db, { liveChecks: true });
  expect(listCollections(fresh, 'arkona').collections).toEqual([]);
  const made = makeCollection(fresh, 'arkona', {
    title: 'Characters',
    query: { type: 'character' },
  });
  const c = readCollection(fresh, 'arkona', made.collection!.uid, readDate(fresh, 'arkona', undefined));
  expect(c.total).toBeGreaterThan(0);
  expect(c.members.map((m) => m.uid)).toContain(ent);
  fresh.revert('arkona', made.revision, { author: 'owner' });
  expect(listCollections(fresh, 'arkona').collections).toEqual([]);
  db.close();
});
