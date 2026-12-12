/**
 * W2a (ADR 0105): migration 0002 on a wiki made by W1. Its documents keep their rows (now of kind `entity`), and W1's
 * list items (bare runs of inlines) become content v2's items ({content}), so W1's blocks still read.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/open.js';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { blockContentSchema } from '../../src/wiki/content.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0002-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('upgrades a W1 wiki: documents kept, list items converted', () => {
  copyFileSync(join(wikiMigrationsDir(), '0001_wiki_init.sql'), join(dir, '0001_wiki_init.sql'));
  const db = openDatabase(':memory:');
  runMigrations(db, dir);
  db.exec(`
    INSERT INTO wikis (id, slug, name, created_at) VALUES (1, 'w', 'W', 0);
    INSERT INTO entities (id, uid, wiki_id, type_key, slug, display_name) VALUES (1, 'e_0000000000000001', 1, 'place', 'p', 'P');
    INSERT INTO documents (id, uid, wiki_id, entity_id, name) VALUES (1, 'd_0000000000000001', 1, 1, 'Main');
  `);
  const list = {
    type: 'list',
    ordered: false,
    items: [[{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two' }]],
  };
  db.prepare(
    "INSERT INTO blocks (uid, document_id, position, content, text) VALUES ('b_0000000000000001', 1, 'a', ?, 'one two')",
  ).run(JSON.stringify(list));
  runMigrations(db, wikiMigrationsDir());
  const doc = db.prepare('SELECT entity_id, kind, name FROM documents WHERE id = 1').get();
  expect(doc).toEqual({ entity_id: 1, kind: 'entity', name: 'Main' });
  const content = JSON.parse(
    (db.prepare('SELECT content FROM blocks').get() as { content: string }).content,
  ) as unknown;
  expect(content).toEqual({
    type: 'list',
    ordered: false,
    items: [{ content: [{ type: 'text', text: 'one' }] }, { content: [{ type: 'text', text: 'two' }] }],
  });
  expect(blockContentSchema.parse(content)).toEqual(content);
  // A wiki-level document needs no entity; an entity document must have one.
  expect(() =>
    db
      .prepare(
        "INSERT INTO documents (uid, wiki_id, entity_id, kind, name) VALUES ('d_0000000000000002', 1, NULL, 'entity', 'x')",
      )
      .run(),
  ).toThrow(/CHECK/);
  db.prepare(
    "INSERT INTO documents (uid, wiki_id, entity_id, kind, name) VALUES ('d_0000000000000003', 1, NULL, 'governance', 'G')",
  ).run();
  db.close();
});
