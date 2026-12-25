/**
 * W4c.3 (ADR 0124): migration 0015 on an imported wiki. The fixture world is imported at schema 0014 (as a deployed
 * bridge holds it), with revisions on it; then 0015 runs. It only adds the collection tables: every table the wiki had
 * comes through row for row, the database checks clean, and collections can then be made, read and reverted on the
 * imported world. Nothing needs a re-import.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { listCollections, makeCollection, readCollection } from '../../src/wiki/collections.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenDb } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0015-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('adds collections to an imported wiki, carrying every record forward', () => {
  // W7a.1 (ADR 0145): the fixture world as the import made it at this schema, frozen (before-0015).
  const db = frozenDb('before-0015', { path: join(dir, 'wiki.db') });
  const svc = new WikiService(db);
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
  // W4h (ADR 0147): and 0029, newer than the frozen world (a table of its own, empty).
  expect(r.applied).toEqual([
    expect.stringMatching(/^0015/),
    expect.stringMatching(/^0029/),
    expect.stringMatching(/^0035/),
    expect.stringMatching(/^0036/),
    expect.stringMatching(/^0037/),
    expect.stringMatching(/^0038/),
    expect.stringMatching(/^0039/),
    expect.stringMatching(/^0040/),
    expect.stringMatching(/^0041/),
    expect.stringMatching(/^0042/),
    expect.stringMatching(/^0043/),
    expect.stringMatching(/^0044/),
    expect.stringMatching(/^0045/),
    expect.stringMatching(/^0046/),
    expect.stringMatching(/^0047/),
    expect.stringMatching(/^0048/),
    expect.stringMatching(/^0049/),
    expect.stringMatching(/^0050/),
    expect.stringMatching(/^0051/),
    expect.stringMatching(/^0052/),
    expect.stringMatching(/^0053/),
    expect.stringMatching(/^0054/),
    expect.stringMatching(/^0055/),
    expect.stringMatching(/^0056/),
    expect.stringMatching(/^0057/),
  ]);
  // 0041 adds application order and answer identity without changing old columns.
  for (const row of was.revisions!)
    Object.assign(row as object, {
      application_seq: ['applied', 'verified'].includes((row as { state: string }).state)
        ? (expect.any(Number) as unknown)
        : null,
      order_uncertain: expect.any(Number) as unknown,
      creator_principal: null,
      applying_principal: null,
      mixed_authorship: 0,
    });
  for (const row of was.questions!)
    Object.assign(row as object, {
      answered_rev: (row as { answer: string | null }).answer ? (expect.any(Number) as unknown) : null,
    });
  // 0038 adds two nullable columns. No old name is classified and these points were never narrowed.
  for (const row of was.facts!) Object.assign(row as Record<string, unknown>, { name_kind: null });
  for (const row of was.points!) Object.assign(row as Record<string, unknown>, { narrowed_rev: null });
  for (const row of was.workstreams!) Object.assign(row as Record<string, unknown>, { opened_by: null });
  for (const row of was.feedback!) Object.assign(row as Record<string, unknown>, { workstream_id: null });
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
