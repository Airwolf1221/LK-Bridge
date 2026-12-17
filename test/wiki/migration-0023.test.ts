/**
 * W4g.2 (ADR 0138): migration 0023 on an imported wiki. The fixture world is imported at schema 0022 (as a deployed
 * bridge holds it), with what knows of its facts (knowledge rows) and a deleted fact among them; then 0023 rebuilds
 * `facts` to widen its value kinds and add the side columns. Every fact row comes through identical (the side columns
 * empty), the full-text index still finds a fact by its words with no entry twice, `knowledge` is untouched, and the
 * database's foreign keys and integrity hold. Nothing needs a re-import.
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

const dir = mkdtempSync(join(tmpdir(), 'wiki-0023-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const migrationsBefore = (into: string, before: string) => {
  mkdirSync(into);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < before))
    copyFileSync(join(wikiMigrationsDir(), f), join(into, f));
  return into;
};

it('carries every fact of an imported wiki forward, its words still found once, knowledge untouched', async () => {
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, migrationsBefore(join(dir, 'before'), '0023'));
  // Today's import writes the side columns of 0023: they are added for it, then taken away, so the wiki is at 0022.
  db.exec('ALTER TABLE facts ADD COLUMN side_text TEXT; ALTER TABLE facts ADD COLUMN side_entity INTEGER;');
  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  db.exec('ALTER TABLE facts DROP COLUMN side_text; ALTER TABLE facts DROP COLUMN side_entity;');
  const columns = () =>
    db
      .prepare<[string], { name: string }>('SELECT name FROM pragma_table_info(?)')
      .all('facts')
      .map((c) => c.name);
  expect(columns()).not.toContain('side_text');

  // What knows of the facts, and a deleted fact (its words leave the index).
  const w = svc.wiki('arkona');
  const textFacts = db
    .prepare<[], { id: number; subject_id: number; value_text: string }>(
      'SELECT id, subject_id, value_text FROM facts WHERE deleted = 0 AND value_text IS NOT NULL AND length(value_text) > 3 ORDER BY id',
    )
    .all();
  expect(textFacts.length).toBeGreaterThan(10);
  const rev = db.prepare<[], { id: number }>('SELECT id FROM revisions ORDER BY id LIMIT 1').get()!.id;
  const states = ['knows', 'believes', 'believes_false', 'unaware'] as const;
  textFacts.slice(0, 4).forEach((fact, i) =>
    db
      .prepare(
        `INSERT INTO knowledge (uid, wiki_id, holder_id, fact_id, state, believed, start_lo, start_hi, end_lo, end_hi,
           created_rev, updated_rev)
         VALUES (?, ?, ?, ?, ?, ?, -9e15, -9e15, 9e15, 9e15, ?, ?)`,
      )
      .run(
        `k_${String(i).padStart(16, '0')}`,
        w.id,
        textFacts[textFacts.length - 1 - i]!.subject_id,
        fact.id,
        states[i]!,
        states[i] === 'believes_false' ? 'something else' : null,
        rev,
        rev,
      ),
  );
  const gone = textFacts[5]!;
  db.prepare('UPDATE facts SET deleted = 1 WHERE id = ?').run(gone.id);

  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  const facts = all('facts');
  const knowledge = all('knowledge');
  expect(knowledge).toHaveLength(4);
  const found = (words: string) =>
    db
      .prepare<[string], { rowid: number }>(
        'SELECT rowid FROM facts_fts WHERE facts_fts MATCH ? ORDER BY rowid',
      )
      .all(`"${words.replace(/"/g, '""')}"`)
      .map((r) => r.rowid);
  const sample = textFacts.filter((x) => x.id !== gone.id).slice(0, 25);
  const foundBefore = sample.map((x) => found(x.value_text));
  // A row indexed twice is hidden from a match (FTS5 keeps the newest entry for a rowid) but not from its row count,
  // which every bm25 score depends on: the scores are the same only if no row went in again.
  const scores = () =>
    sample.map((x) =>
      db
        .prepare<[string], { rowid: number; s: number }>(
          'SELECT rowid, bm25(facts_fts) AS s FROM facts_fts WHERE facts_fts MATCH ? ORDER BY rowid',
        )
        .all(`"${x.value_text.replace(/"/g, '""')}"`),
    );
  const scoresBefore = scores();
  // FTS5's own view of its index: every term of every row, at each position.
  db.exec("CREATE VIRTUAL TABLE temp.fts_rows USING fts5vocab(main, 'facts_fts', 'instance')");
  const indexNow = () =>
    db
      .prepare<[], { term: string; doc: number; col: string; offset: number }>(
        'SELECT term, doc, col, "offset" FROM temp.fts_rows ORDER BY doc, "offset", term',
      )
      .all();
  const indexBefore = indexNow();
  expect(indexBefore.length).toBeGreaterThan(20);

  const r = runMigrations(db, migrationsBefore(join(dir, 'through'), '0024'));
  expect(r.applied).toEqual([expect.stringMatching(/^0023/)]);

  // Every fact row identical, apart from the new side columns, which are empty.
  const after = all('facts') as Record<string, unknown>[];
  expect(after.map(({ side_text: _t, side_entity: _e, ...rest }) => rest)).toEqual(facts);
  expect(after.every((x) => x.side_text === null && x.side_entity === null)).toBe(true);
  expect(columns().slice(-2)).toEqual(['side_text', 'side_entity']);

  // The full-text index still finds each fact by its words, once; never the deleted one; nothing in it twice.
  sample.forEach((x, i) => {
    const ids = found(x.value_text);
    expect(ids, x.value_text).toContain(x.id);
    expect(new Set(ids).size, x.value_text).toBe(ids.length);
    expect(ids, x.value_text).toEqual(foundBefore[i]);
  });
  expect(found(gone.value_text)).not.toContain(gone.id);
  expect(scores()).toEqual(scoresBefore);
  // The index itself, entry for entry: the same before and after, and nothing in it twice.
  const index = indexNow();
  expect(index).toEqual(indexBefore);
  expect(new Set(index.map((x) => JSON.stringify(x))).size).toBe(index.length);
  const docs = new Set(index.map((x) => x.doc));
  expect(docs.has(gone.id)).toBe(false);
  const live = db
    .prepare<[], { id: number }>('SELECT id FROM facts WHERE deleted = 0 AND value_text IS NOT NULL')
    .all()
    .map((x) => x.id);
  expect([...docs].every((d) => live.includes(d))).toBe(true);
  expect(docs.size).toBeGreaterThan(live.length * 0.9);

  expect(all('knowledge')).toEqual(knowledge);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  const indexes = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'facts'",
    )
    .all()
    .map((x) => x.name)
    .filter((x) => !x.startsWith('sqlite_'))
    .sort();
  expect(indexes).toEqual([
    'facts_contest',
    'facts_point',
    'facts_side_entity',
    'facts_subject',
    'facts_subject_rev',
    'facts_value_entity',
    'facts_when',
  ]);
  // The rebuilt triggers: a new fact's words are indexed, and a change of words follows.
  const id = Number(
    db
      .prepare(
        `INSERT INTO facts (uid, wiki_id, subject_id, property, value_kind, value_text, start_lo, start_hi, end_lo, end_hi)
         SELECT 'f_0023newfact0000', wiki_id, subject_id, 'title', 'text', 'Ammonzar', start_lo, start_hi, end_lo, end_hi
         FROM facts WHERE id = ?`,
      )
      .run(sample[1]!.id).lastInsertRowid,
  );
  expect(found('Ammonzar')).toEqual([id]);
  db.prepare("UPDATE facts SET value_text = 'Quetzalwyrm' WHERE id = ?").run(sample[0]!.id);
  expect(found('Quetzalwyrm')).toEqual([sample[0]!.id]);
  expect(found(sample[0]!.value_text)).not.toContain(sample[0]!.id);
  db.close();
});
