/**
 * W4c.1 (ADR 0122): migration 0013 on an imported wiki. The fixture world is imported at schema 0012 (as a deployed
 * bridge holds it), with findings of every kind there was and in every state, linked to revisions and to a sweep's
 * review; then 0013 runs. Every finding comes through as it was (row for row), the rows that refer to them still do,
 * the indexes are back, and the new kind `unlinked_name` can be stored. Nothing needs a re-import.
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
import { editorDocument, saveDocument } from '../../src/wiki/owner-edit.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0013-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('carries every finding of an imported wiki forward, and then takes the new kind', async () => {
  // Schema 0012: the migrations before this one.
  const before = join(dir, 'before');
  mkdirSync(before);
  // W4c.5 (ADR 0126): with 0016 too, whose revision columns today's code writes as it imports.
  for (const f of readdirSync(wikiMigrationsDir()).filter(
    // W4g (ADR 0136): not 0022, which widens the kinds again.
    (f) => /^\d{4}_.*\.sql$/.test(f) && (f < '0013' || (f >= '0016' && f < '0022')),
  ))
    copyFileSync(join(wikiMigrationsDir(), f), join(before, f));
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, before);
  // W4g.2 (ADR 0137): the side columns of 0023, which today's code writes as it imports.
  db.exec('ALTER TABLE facts ADD COLUMN side_text TEXT; ALTER TABLE facts ADD COLUMN side_entity INTEGER;');
  expect(
    db
      .prepare<[], { n: number }>("SELECT count(*) AS n FROM schema_migrations WHERE version LIKE '0013%'")
      .get()!.n,
  ).toBe(0);

  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  const w = svc.wiki('arkona');

  // Findings of every kind there was, in every state, with their revisions and a sweep review pointing at one.
  const rev = db.prepare<[], { id: number }>('SELECT id FROM revisions ORDER BY id LIMIT 1').get()!.id;
  const ent = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  const kinds = ['lifespan', 'prose', 'deduction', 'identity_copy', 'sweep'] as const;
  const states = ['open', 'resolved', 'dismissed'] as const;
  let n = 0;
  for (const kind of kinds)
    for (const state of states) {
      n++;
      db.prepare(
        `INSERT INTO findings (uid, wiki_id, kind, key, entity_id, item_kind, item_id, text, details, state, revision_id,
           closed_rev, reason, created_at, closed_at)
         VALUES (?, ?, ?, ?, ?, 'entity', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `i_${String(n).padStart(16, '0')}`,
        w.id,
        kind,
        `${kind}:${state}:${n}`,
        ent,
        ent,
        `A ${kind} finding, ${state}.`,
        JSON.stringify({ n, words: 'kept “as is”' }),
        state,
        rev,
        state === 'open' ? null : rev,
        state === 'dismissed' ? 'The owner said so.' : null,
        1_700_000_000_000 + n,
        state === 'open' ? null : 1_700_000_100_000 + n,
      );
      db.prepare(
        'INSERT INTO finding_revisions (finding_id, revision_id) VALUES (last_insert_rowid(), ?)',
      ).run(rev);
    }
  const sweepFinding = db
    .prepare<[], { id: number }>("SELECT id FROM findings WHERE kind = 'sweep' LIMIT 1")
    .get()!.id;
  db.prepare(
    "INSERT INTO sweep_reviews (wiki_id, entity_id, revision_id, outcome, finding_id, reviewed_at) VALUES (?, ?, ?, 'left', ?, 1)",
  ).run(w.id, ent, rev, sweepFinding);
  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();
  const findings = all('findings');
  const links = all('finding_revisions');
  const reviews = all('sweep_reviews');
  expect(findings.length).toBeGreaterThanOrEqual(15);
  // The new kind is refused before the migration.
  expect(() =>
    db.prepare("UPDATE findings SET kind = 'unlinked_name' WHERE id = (SELECT min(id) FROM findings)").run(),
  ).toThrow(/CHECK/);

  // 0013 (and only it: later migrations have tests of their own).
  const through = join(dir, 'through');
  mkdirSync(through);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0014'))
    copyFileSync(join(wikiMigrationsDir(), f), join(through, f));
  const r = runMigrations(db, through);
  expect(r.applied).toEqual([expect.stringMatching(/^0013/)]);
  expect(all('findings')).toEqual(findings);
  expect(all('finding_revisions')).toEqual(links);
  expect(all('sweep_reviews')).toEqual(reviews);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  const indexes = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'findings'",
    )
    .all()
    .map((x) => x.name)
    .filter((x) => !x.startsWith('sqlite_'))
    .sort();
  expect(indexes).toEqual([
    'findings_entity',
    'findings_item',
    'findings_kind',
    'findings_open_key',
    'findings_revision',
  ]);
  // The open key is still unique among open findings.
  expect(() =>
    db
      .prepare(
        "INSERT INTO findings (uid, wiki_id, kind, key, text, created_at) SELECT 'i_zzzzzzzzzzzzzzzz', wiki_id, kind, key, 'dup', 1 FROM findings WHERE state = 'open' LIMIT 1",
      )
      .run(),
  ).toThrow(/UNIQUE/);

  // The owner's editor on the migrated wiki: a name left unlinked is stored as the new kind.
  const doc = db
    .prepare<[], { uid: string }>(
      'SELECT d.uid FROM documents d WHERE d.deleted = 0 AND EXISTS (SELECT 1 FROM blocks b WHERE b.document_id = d.id AND b.deleted = 0) ORDER BY d.id LIMIT 1',
    )
    .get()!.uid;
  const fresh = new WikiService(db, { liveChecks: true });
  const blocks = editorDocument(fresh, 'arkona', doc).blocks;
  const saved = saveDocument(fresh, 'arkona', {
    document: doc,
    order: [...blocks.map((b) => b.uid), 'b_0000000000000013'],
    blocks: [
      {
        uid: 'b_0000000000000013',
        content: {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Later she wrote to Ysolde Varn, often.' }],
        },
      },
    ],
    base: Object.fromEntries(blocks.map((b) => [b.uid, b.version])),
  });
  expect(saved.revision).toMatch(/^r_/);
  const unlinked = fresh.findings('arkona', { kind: 'unlinked_name' }).findings;
  expect(unlinked.map((x) => x.text)).toEqual([
    expect.stringMatching(/^“Ysolde Varn” is not linked to an entity/),
  ]);
  db.close();
});
