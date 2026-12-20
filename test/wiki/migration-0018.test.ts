/**
 * W4d.1 (ADR 0128): migration 0018 on an imported wiki. The fixture world is imported, given a sweep run with a review
 * (as the live wiki has after nightly sweeps), its timeline range stored as the import before W4d.1 stored it (a bounded
 * date), and the changes from 0042 and 0018 undone. When both migrations run again, every record of every
 * table comes through, each run's last activity is its latest review
 * (or its start), and the start-up passes turn the timeline range into a span as one import revision. No re-import.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import { startupPasses } from '../../src/wiki/startup.js';
import { frozenDb } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0018-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('adds the upgrades record and each sweep run’s last activity, carrying every record forward', () => {
  // W7a.1 (ADR 0145): the fixture world as the import made it, frozen, migrated forward.
  const db = frozenDb('fixture', { path: join(dir, 'wiki.db') });
  runMigrations(db, wikiMigrationsDir());
  const svc = new WikiService(db);
  const wikiId = svc.wiki('arkona').id;

  // Two sweep runs: one with a review an hour after it started, one never touched since it started.
  const entity = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  const ins = db.prepare('INSERT INTO sweep_runs (uid, wiki_id, cap, started_at) VALUES (?, ?, 10, ?)');
  const reviewed = Number(ins.run('sw_aaaaaaaaaaaaaaaa', wikiId, 1_000).lastInsertRowid);
  ins.run('sw_bbbbbbbbbbbbbbbb', wikiId, 5_000);
  db.prepare('INSERT INTO sweep_handed (run_id, entity_id) VALUES (?, ?)').run(reviewed, entity);
  db.prepare(
    "INSERT INTO sweep_reviews (wiki_id, run_id, entity_id, outcome, revisions, reviewed_at) VALUES (?, ?, ?, 'clean', '[]', ?)",
  ).run(wikiId, reviewed, entity, 3_601_000);

  // The Red Ford's range as the import stored it before W4d.1: a bounded date over the same moments.
  const ford = db
    .prepare<[], { id: number; value_date: string }>(
      "SELECT f.id, f.value_date FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.display_name = 'The Red Ford' AND f.property = 'date'",
    )
    .get()!;
  const asBounded = (s: string) => JSON.stringify({ ...(JSON.parse(s) as object), kind: 'bounded' });
  db.prepare('UPDATE facts SET value_date = ? WHERE id = ?').run(asBounded(ford.value_date), ford.id);
  for (const c of db
    .prepare<[number], { id: number; after: string }>(
      "SELECT id, after FROM changes WHERE item_kind = 'fact' AND item_id = ?",
    )
    .all(ford.id)) {
    const after = JSON.parse(c.after) as { value: { date: object } };
    after.value.date = JSON.parse(asBounded(JSON.stringify(after.value.date))) as object;
    db.prepare('UPDATE changes SET after = ? WHERE id = ?').run(JSON.stringify(after), c.id);
  }

  // Undo 0042 first: its partial index depends on the activity column added by 0018.
  db.exec('DROP INDEX active_run');
  db.exec('ALTER TABLE sweep_handed DROP COLUMN handed_seq');
  db.exec('ALTER TABLE sweep_handed DROP COLUMN unread');
  db.exec('DROP TABLE wiki_upgrades');
  db.exec('ALTER TABLE sweep_runs DROP COLUMN active_at');
  db.prepare("DELETE FROM schema_migrations WHERE version IN ('0018', '0042')").run();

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
          .map((row) =>
            Object.fromEntries(
              Object.entries(row as object).filter(([k]) => !(t === 'sweep_runs' && k === 'active_at')),
            ),
          ),
      ]),
    );
  const was = snapshot();
  expect(was.facts!.length).toBeGreaterThan(5);

  // 0018 restores activity. 0042 must not invent a baseline for the old reservation.
  const r = runMigrations(db, wikiMigrationsDir());
  expect(r.applied).toEqual([expect.stringMatching(/^0018/), expect.stringMatching(/^0042/)]);
  expect(was.sweep_handed).toHaveLength(1);
  Object.assign(was.sweep_handed![0]!, { handed_seq: null, unread: '[]' });
  expect(snapshot()).toEqual(was);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(
    db
      .prepare<[], { uid: string; active_at: number }>('SELECT uid, active_at FROM sweep_runs ORDER BY id')
      .all(),
  ).toEqual([
    { uid: 'sw_aaaaaaaaaaaaaaaa', active_at: 3_601_000 },
    { uid: 'sw_bbbbbbbbbbbbbbbb', active_at: 5_000 },
  ]);
  expect(db.prepare('SELECT COUNT(*) AS n FROM wiki_upgrades').get()).toEqual({ n: 0 });

  // At start: the upgrades run once, with their counts; the range is a span again, by an import revision.
  const fresh = new WikiService(db, { liveChecks: true });
  const report = startupPasses(fresh);
  // (The upgrades later parts add run too; W4d.1's three come first.)
  expect(report.upgrades.slice(0, 3).map((u) => [u.name, u.counts])).toEqual([
    [
      'w4d1-spans-from-timeline-ranges',
      { wikis: 1, examined: 1, converted: 1, ageYears: 0, notImports: 0, unreadable: 0 },
    ],
    ['w4d1-contests-recalculated', { checked: 0, settled: 0 }],
    ['w4d1-findings-follow-facts', expect.objectContaining({ resolved: 0, duplicatesResolved: 0 })],
  ]);
  const kind = db
    .prepare<[number], { k: string }>(
      "SELECT json_extract(value_date, '$.kind') AS k FROM facts WHERE id = ?",
    )
    .get(ford.id)!.k;
  expect(kind).toBe('span');
  expect(startupPasses(fresh).upgrades).toEqual([]);
  db.close();
});
