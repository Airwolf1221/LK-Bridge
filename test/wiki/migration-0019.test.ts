/**
 * W4d.4 (ADR 0131): migration 0019 on an imported wiki. The fixture world is imported, given a sweep run and a review (as
 * the live wiki has after nightly sweeps), and taken back to schema 0018 exactly (the feedback tables dropped, 0019
 * unrecorded). Then 0019 runs: every record of every table comes through unchanged, the log is empty, and a first entry
 * can be filed and read. No re-import.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from '../../src/wiki/db.js';
import { Feedback } from '../../src/wiki/feedback.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0019-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('adds the feedback log, empty, carrying every record forward', async () => {
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, wikiMigrationsDir());
  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  const wikiId = svc.wiki('arkona').id;
  const entity = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  const run = Number(
    db
      .prepare(
        'INSERT INTO sweep_runs (uid, wiki_id, cap, started_at, active_at) VALUES (?, ?, 10, 1000, 1000)',
      )
      .run('sw_aaaaaaaaaaaaaaaa', wikiId).lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO sweep_reviews (wiki_id, run_id, entity_id, outcome, revisions, reviewed_at) VALUES (?, ?, ?, 'clean', '[]', 2000)",
  ).run(wikiId, run, entity);

  // Back to schema 0018, exactly (W4f: and without 0021, which rebuilds the log and adds the type changes).
  db.exec(
    'DROP TABLE feedback_changes; DROP TABLE type_changes; DROP TABLE feedback_notes; DROP TABLE feedback_items; DROP TABLE feedback;',
  );
  db.prepare("DELETE FROM schema_migrations WHERE version IN ('0019', '0021')").run();

  const tables = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
    )
    .all()
    .map((t) => t.name);
  const snapshot = () =>
    Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY 1`).all()]));
  const was = snapshot();
  expect(was.facts!.length).toBeGreaterThan(5);
  expect(was.sweep_reviews).toHaveLength(1);

  // 0019.
  const r = runMigrations(db, wikiMigrationsDir());
  // W4f: 0021 follows, so today's log works on it.
  expect(r.applied).toEqual([expect.stringMatching(/^0019/), expect.stringMatching(/^0021/)]);
  expect(snapshot()).toEqual(was);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  for (const t of ['feedback', 'feedback_items', 'feedback_notes', 'feedback_changes', 'type_changes'])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });

  // The log works on the migrated wiki, linking an imported entity.
  const uid = db.prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE id = ?').get(entity)!.uid;
  const log = new Feedback(new WikiService(db), 'arkona');
  expect(
    log.report(
      {
        title: 'A first entry',
        kind: 'defect',
        severity: 'friction',
        report: {
          did: { tool: 'wiki_entity', args: { entity: uid } },
          happened: 'It happened.',
          expected: 'It should not.',
          canon: { effect: 'none' },
          confidence: 'unsure',
        },
        items: [uid],
      },
      { author: 'mcp:test' },
    ),
  ).toEqual({ filed: true, entry: 'FB-001', status: 'observed' });
  expect(log.read('FB-001').items[0]!.uid).toBe(uid);
  // The status check takes the stored spelling of “won’t fix”.
  expect(log.note('FB-001', { text: 'No.', status: 'won’t fix' }, { author: 'owner' }, 'owner').status).toBe(
    'won’t fix',
  );
  expect(db.prepare('SELECT status FROM feedback WHERE number = 1').get()).toEqual({ status: "won't fix" });
  db.close();
});
