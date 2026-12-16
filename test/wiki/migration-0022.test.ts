/**
 * W4g (ADR 0136): migration 0022 on an imported wiki. The fixture world is imported at schema 0021 (as a deployed bridge
 * holds it), with findings of every kind there was and in every state, linked to revisions and to a sweep's review;
 * then 0022 runs. Every finding comes through as it was (row for row), the rows that refer to them still do, the indexes
 * are back, and the new kinds `mention` and `overlap` can be stored. Nothing needs a re-import.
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

const dir = mkdtempSync(join(tmpdir(), 'wiki-0022-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('carries every finding of an imported wiki forward, and then takes the new kinds', async () => {
  const before = join(dir, 'before');
  mkdirSync(before);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0022'))
    copyFileSync(join(wikiMigrationsDir(), f), join(before, f));
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, before);
  // W4g.2 (ADR 0137): the side columns of 0023, which today's code writes as it imports.
  db.exec('ALTER TABLE facts ADD COLUMN side_text TEXT; ALTER TABLE facts ADD COLUMN side_entity INTEGER;');

  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  const w = svc.wiki('arkona');

  const rev = db.prepare<[], { id: number }>('SELECT id FROM revisions ORDER BY id LIMIT 1').get()!.id;
  const ent = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  const kinds = ['lifespan', 'prose', 'deduction', 'identity_copy', 'sweep', 'unlinked_name'] as const;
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
  expect(findings.length).toBeGreaterThanOrEqual(18);
  for (const kind of ['mention', 'overlap'])
    expect(() =>
      db.prepare(`UPDATE findings SET kind = '${kind}' WHERE id = (SELECT min(id) FROM findings)`).run(),
    ).toThrow(/CHECK/);

  const through = join(dir, 'through');
  mkdirSync(through);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0023'))
    copyFileSync(join(wikiMigrationsDir(), f), join(through, f));
  const r = runMigrations(db, through);
  expect(r.applied).toEqual([expect.stringMatching(/^0022/)]);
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
    'findings_state_id',
  ]);
  // The new kinds can be stored.
  for (const kind of ['mention', 'overlap'])
    db.prepare(
      `INSERT INTO findings (uid, wiki_id, kind, key, text, created_at) VALUES (?, ?, ?, ?, 'new', 1)`,
    ).run(`i_${kind.padEnd(16, 'z')}`, w.id, kind, `${kind}:new`);
  expect(
    db
      .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM findings WHERE kind IN ('mention', 'overlap')")
      .get()!.n,
  ).toBe(2);
  db.close();
});
