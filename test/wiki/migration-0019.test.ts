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
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { Feedback } from '../../src/wiki/feedback.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenDb } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0019-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('adds the feedback log, empty, carrying every record forward', () => {
  // W7a.1 (ADR 0145): the fixture world as the import made it, frozen, migrated forward.
  const db = frozenDb('fixture', { path: join(dir, 'wiki.db') });
  runMigrations(db, wikiMigrationsDir());
  const svc = new WikiService(db);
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

  // Rewind the feedback schema to 0018. Undo 0039 first so its view never
  // points at missing tables while 0021 rebuilds the log.
  db.exec(`
    DROP VIEW workstream_feedback;
    DROP INDEX questions_workstream;
    ALTER TABLE workstreams DROP COLUMN opened_by;
    DROP TABLE feedback_changes;
    DROP TABLE type_changes;
    DROP TABLE feedback_notes;
    DROP TABLE feedback_items;
    DROP TABLE feedback;
    DELETE FROM schema_migrations WHERE version IN ('0019', '0021', '0039');
  `);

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
  expect(r.applied).toEqual([
    expect.stringMatching(/^0019/),
    expect.stringMatching(/^0021/),
    expect.stringMatching(/^0039/),
  ]);
  for (const row of was.workstreams!) Object.assign(row as Record<string, unknown>, { opened_by: null });
  expect(snapshot()).toEqual(was);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  for (const t of ['feedback', 'feedback_items', 'feedback_notes', 'feedback_changes', 'type_changes'])
    expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });

  // The log works on the migrated wiki, linking an imported entity.
  const uid = db.prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE id = ?').get(entity)!.uid;
  const migrated = new WikiService(db);
  const workstream = migrated.workstream('arkona', 'Feedback after migration');
  const log = new Feedback(migrated, 'arkona');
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
        workstream,
      },
      { author: 'mcp:test' },
    ),
  ).toEqual({ filed: true, entry: 'FB-001', status: 'observed' });
  expect(log.read('FB-001').items[0]!.uid).toBe(uid);
  expect(migrated.workstreamView('arkona', workstream).feedback).toMatchObject([{ entry: 'FB-001' }]);
  // The status check takes the stored spelling of “won’t fix”.
  expect(log.note('FB-001', { text: 'No.', status: 'won’t fix' }, { author: 'owner' }, 'owner').status).toBe(
    'won’t fix',
  );
  expect(db.prepare('SELECT status FROM feedback WHERE number = 1').get()).toEqual({ status: "won't fix" });
  db.close();
});
