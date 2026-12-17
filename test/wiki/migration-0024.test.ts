/**
 * W5a.3 (ADR 0139): migration 0024 on an imported wiki. The fixture world is imported at schema 0023 (as a deployed
 * bridge holds it), with an owner's import batch beside it; then 0024 runs. Every batch and item comes through as it
 * was, with the new provenance columns empty (the owner's and the LegendKeeper import's batches have no agent, host or
 * credit), and an agent's batch can then record them. Nothing needs a re-import.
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
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0024-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('keeps every image batch and item of an imported wiki, then records an agent’s provenance', async () => {
  const before = join(dir, 'before');
  mkdirSync(before);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0024'))
    copyFileSync(join(wikiMigrationsDir(), f), join(before, f));
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, before);

  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  const w = svc.wiki('arkona');
  const ent = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  db.prepare(
    `INSERT INTO image_batches (uid, wiki_id, name, source, choices, state, created_at, finished_at)
     VALUES ('ib_00000000000000aa', ?, 'Owner upload', 'upload', '{}', 'done', 1, 2)`,
  ).run(w.id);
  db.prepare(
    `INSERT INTO image_batch_items (batch_id, image_id, file_name, held)
     VALUES ((SELECT id FROM image_batches WHERE uid = 'ib_00000000000000aa'), ?, 'portrait.png', 0)`,
  ).run(ent);
  const batches = db.prepare('SELECT * FROM image_batches ORDER BY id').all();
  const items = db.prepare('SELECT * FROM image_batch_items ORDER BY batch_id, image_id').all();
  expect(items.length).toBeGreaterThan(0);

  runMigrations(db, wikiMigrationsDir());

  // Row for row as they were, the new columns empty.
  expect(db.prepare('SELECT * FROM image_batches ORDER BY id').all()).toEqual(
    batches.map((b) => ({ ...(b as object), author: null })),
  );
  expect(db.prepare('SELECT * FROM image_batch_items ORDER BY batch_id, image_id').all()).toEqual(
    items.map((i) => ({ ...(i as object), source_host: null, credit: null })),
  );
  // An agent's batch records who brought it and, per image, the host and credit.
  db.prepare(
    `INSERT INTO image_batches (uid, wiki_id, name, source, created_at, author)
     VALUES ('ib_00000000000000bb', ?, 'From an agent', 'upload', 3, 'mcp:Claude desktop/writer')`,
  ).run(w.id);
  db.prepare(
    `INSERT INTO image_batch_items (batch_id, image_id, file_name, source_host, credit)
     VALUES ((SELECT id FROM image_batches WHERE uid = 'ib_00000000000000bb'), ?, 'a.png', 'assets.test', 'By Ilse')`,
  ).run(ent);
  expect(
    db
      .prepare(
        `SELECT b.author, i.source_host, i.credit FROM image_batch_items i JOIN image_batches b ON b.id = i.batch_id
          WHERE b.uid = 'ib_00000000000000bb'`,
      )
      .get(),
  ).toEqual({ author: 'mcp:Claude desktop/writer', source_host: 'assets.test', credit: 'By Ilse' });
  db.close();
});
