/**
 * W5a (ADR 0133): migration 0020 on an imported wiki with images. The fixture world is imported with its images and a
 * note on one, then taken back to schema 0019 exactly (the gallery's tables dropped, the notes' rulings column dropped,
 * 0020 unrecorded). Then 0020 runs: every record of every table comes through unchanged, each note cites no ruling,
 * and every image the wiki holds is in one "LegendKeeper import" batch. No re-import.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { OWNER } from './w5a-tools.js';
import { imageWorld, WIKI, type ImageWorld } from './w5a-world.js';

let x: ImageWorld;
beforeAll(async () => {
  x = await imageWorld();
});
afterAll(() => x.close());

it('adds the gallery records, carrying every record forward, with every image in the LegendKeeper batch', () => {
  const db = x.svc.db;
  x.svc.edit(WIKI, OWNER, [
    {
      op: 'add_image_note',
      image: x.imageOf('as_art1'),
      region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      text: 'The clasp is jade.',
    },
  ]);
  const images = db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM images').get()!.n;
  expect(images).toBeGreaterThan(3);
  // The import (on a schema with 0020) put each image it brought in the LegendKeeper batch.
  expect(db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM image_batch_items').get()!.n).toBe(images);

  // Back to schema 0019, exactly.
  db.exec(
    'DROP TABLE image_batch_items; DROP TABLE image_batches; DROP TABLE image_changes; ALTER TABLE image_notes DROP COLUMN rulings;',
  );
  db.prepare("DELETE FROM schema_migrations WHERE version = '0020'").run();
  const tables = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
    )
    .all()
    .map((t) => t.name);
  const snapshot = () =>
    Object.fromEntries(
      tables.map((t) => [
        t,
        db
          .prepare(`SELECT * FROM "${t}" ORDER BY 1`)
          .all()
          .map((r) => {
            const { rulings: _, ...rest } = r as Record<string, unknown>;
            return t === 'image_notes' ? rest : r;
          }),
      ]),
    );
  const was = snapshot();

  const r = runMigrations(db, wikiMigrationsDir());
  expect(r.applied).toEqual([expect.stringMatching(/^0020/)]);
  expect(snapshot()).toEqual(was);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.prepare('SELECT rulings FROM image_notes').all()).toEqual([{ rulings: '[]' }]);
  expect(db.prepare('SELECT name, source, state FROM image_batches').all()).toEqual([
    { name: 'LegendKeeper import', source: 'legendkeeper', state: 'done' },
  ]);
  expect(db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM image_batch_items').get()!.n).toBe(images);
  expect(db.prepare<[], { uid: string }>('SELECT uid FROM image_batches').get()!.uid).toMatch(
    /^ib_[0-9a-f]{16}$/,
  );
  expect(db.prepare('SELECT COUNT(*) AS n FROM image_changes').get()).toEqual({ n: 0 });
});
