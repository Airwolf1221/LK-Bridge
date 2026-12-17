/**
 * W5b.1 (ADR 0140): migration 0025 on an imported wiki. The fixture world is imported at schema 0024 (as a deployed
 * bridge holds it); then 0025 runs. It only adds: the saved timelines' tables, empty, and an index on dated values.
 * Every entity, fact and block comes through as it was, the timeline of an imported entity is drawn from its stored
 * facts, and a timeline can be saved over it, then reverted exactly. Nothing needs a re-import.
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
import { readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { timelineView } from '../../src/wiki/timeline.js';
import { listTimelines, makeTimeline } from '../../src/wiki/timelines.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0025-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('keeps an imported wiki as it was, adds the timelines’ tables, and draws and saves a timeline over it', async () => {
  const before = join(dir, 'before');
  mkdirSync(before);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0025'))
    copyFileSync(join(wikiMigrationsDir(), f), join(before, f));
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, before);

  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  const snapshot = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
  const kept = Object.fromEntries(
    ['entities', 'facts', 'blocks', 'documents', 'revisions'].map((t) => [t, snapshot(t)]),
  );
  expect((kept.facts as unknown[]).length).toBeGreaterThan(0);

  runMigrations(db, wikiMigrationsDir());

  for (const [t, rows] of Object.entries(kept)) expect(snapshot(t), t).toEqual(rows);
  expect(db.prepare('SELECT COUNT(*) AS n FROM timelines').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM timeline_changes').get()).toEqual({ n: 0 });
  // The as-of index for dated values (a number field's value at its date, an event's date) is there and used.
  const plan = db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT id FROM facts WHERE wiki_id = 1 AND property = 'date' AND deleted = 0
         AND value_lo IS NOT NULL AND value_lo < 100 AND value_hi > 0`,
    )
    .all() as { detail: string }[];
  expect(plan.map((p) => p.detail).join(' ')).toMatch(/facts_value_when/);

  // The imported entity with the most dated events: its lane is drawn from what was stored.
  const busiest = db
    .prepare<[], { uid: string; name: string }>(
      `SELECT e.uid, e.display_name AS name FROM facts p
         JOIN entities e ON e.id = p.value_entity
         JOIN facts d ON d.subject_id = p.subject_id AND d.property = 'date' AND d.deleted = 0 AND d.value_lo IS NOT NULL
        WHERE p.property = 'participant' AND p.deleted = 0 AND e.deleted = 0
        GROUP BY e.id ORDER BY COUNT(*) DESC, e.id LIMIT 1`,
    )
    .get();
  expect(busiest).toBeTruthy();
  const asOf = readDate(svc, 'arkona', null);
  const v = timelineView(svc, 'arkona', { lanes: [{ kind: 'entity', entity: busiest!.uid }], asOf });
  const events = v.lanes[0]!.rows.find((r) => r.key === 'events');
  expect(events?.marks.length ?? 0).toBeGreaterThan(0);
  const all = timelineView(svc, 'arkona', { lanes: [{ kind: 'all' }], asOf });
  expect(all.lanes[0]!.rows.reduce((n, r) => n + r.total, 0)).toBeGreaterThan(0);

  // A timeline saved over the imported world, then reverted exactly.
  const made = makeTimeline(svc, 'arkona', {
    title: 'Imported',
    lanes: [{ kind: 'entity', entity: busiest!.name }],
  });
  expect(listTimelines(svc, 'arkona').timelines.map((t) => t.title)).toEqual(['Imported']);
  svc.revert('arkona', made.revision, { author: 'owner' });
  expect(listTimelines(svc, 'arkona').timelines).toEqual([]);
  for (const [t, rows] of Object.entries(kept))
    if (t !== 'revisions') expect(snapshot(t), `${t} after the revert`).toEqual(rows);
  db.close();
});
