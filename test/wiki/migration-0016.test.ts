/**
 * W4c.5 (ADR 0126): migration 0016 on an imported wiki. Today's code writes the new revision columns as it imports, so
 * the wiki is imported at the full schema, given revisions as the live wiki has them (agents' edits, the owner's own, a
 * revert, a revert of several together, a nightly sweep's fix), and then taken back to schema 0015 exactly (the new
 * index and columns dropped, 0016 unrecorded). Then 0016 runs: every record of every table comes through, the revisions
 * gain their tool, sweep and reviewed state as the ADR says, and Review lists the agents' revisions not reverted as
 * unreviewed. Nothing needs a re-import.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { WIKI_APPLICATION_ID, wikiMigrationsDir } from '../../src/wiki/db.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { markReviewed, reviewList } from '../../src/wiki/review.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0016-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NEW = ['tool', 'sweep', 'reviewed_at', 'reviewed_via'];

it('adds the reviewed state to an imported wiki’s revisions, carrying every record forward', async () => {
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, wikiMigrationsDir());
  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });

  const agent = { author: 'mcp:Claude desktop/writer' };
  const place = (name: string, who = agent) =>
    svc.edit('arkona', who, [{ op: 'create_entity', type: 'place', name, distinct: true }]).revision;
  const kept = place('Kept Harbour');
  const mine = place('Owner’s Harbour', { author: 'owner' });
  const undone = place('Undone Harbour');
  const revert = svc.revert('arkona', undone, { author: 'owner' }).revision;
  const t1 = place('Together One');
  const t2 = place('Together Two');
  const together = svc.revertTogether('arkona', [t2, t1], { author: 'owner' }).revision;
  const swept = place('Swept Harbour', { author: 'mcp:Claude Code/nightly' });
  const wikiId = svc.wiki('arkona').id;
  const entity = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  db.prepare(
    "INSERT INTO sweep_reviews (wiki_id, entity_id, outcome, revisions, reviewed_at) VALUES (?, ?, 'fixed', ?, ?)",
  ).run(wikiId, entity, JSON.stringify([swept]), Date.now());

  // Back to schema 0015, exactly.
  db.exec('DROP INDEX revisions_review');
  for (const c of NEW) db.exec(`ALTER TABLE revisions DROP COLUMN ${c}`);
  db.prepare("DELETE FROM schema_migrations WHERE version = '0016'").run();
  expect(
    db
      .prepare<[], { name: string }>('PRAGMA table_info(revisions)')
      .all()
      .map((c) => c.name),
  ).not.toContain('tool');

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
              Object.entries(row as object).filter(([k]) => !(t === 'revisions' && NEW.includes(k))),
            ),
          ),
      ]),
    );
  const was = snapshot();
  expect(was.revisions!.length).toBeGreaterThan(8);

  // 0016.
  const r = runMigrations(db, wikiMigrationsDir());
  expect(r.applied).toEqual([expect.stringMatching(/^0016/)]);
  expect(snapshot()).toEqual(was);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

  // What each revision became.
  const row = (uid: string) =>
    db
      .prepare<
        [string],
        {
          author: string;
          tool: string | null;
          sweep: number;
          reviewed_via: string | null;
          reviewed_at: number | null;
          applied_at: number | null;
        }
      >('SELECT author, tool, sweep, reviewed_via, reviewed_at, applied_at FROM revisions WHERE uid = ?')
      .get(uid)!;
  const imported = db
    .prepare<[], { n: number; reviewed: number; tools: number }>(
      "SELECT COUNT(*) AS n, SUM(reviewed_via = 'import') AS reviewed, SUM(tool = 'import') AS tools FROM revisions WHERE author = 'importer'",
    )
    .get()!;
  expect(imported.n).toBeGreaterThan(0);
  expect(imported).toEqual({ n: imported.n, reviewed: imported.n, tools: imported.n });
  expect(row(mine)).toMatchObject({ tool: 'reader', reviewed_via: 'own' });
  expect(row(revert)).toMatchObject({ tool: 'reader', reviewed_via: 'own' });
  expect(row(together)).toMatchObject({ reviewed_via: 'own' });
  expect(row(kept)).toMatchObject({ tool: null, sweep: 0, reviewed_via: null, reviewed_at: null });
  expect(row(undone)).toMatchObject({ reviewed_via: 'revert', reviewed_at: row(revert).applied_at });
  expect(row(t1)).toMatchObject({ reviewed_via: 'revert', reviewed_at: row(together).applied_at });
  expect(row(t2)).toMatchObject({ reviewed_via: 'revert' });
  expect(row(swept)).toMatchObject({ sweep: 1, reviewed_via: null });

  // Review on the migrated, imported world: the agents' revisions not reverted, the sweep's its own.
  const fresh = new WikiService(db, { liveChecks: true });
  const list = reviewList(fresh, 'arkona');
  expect(list.items.map((i) => i.revision)).toEqual([swept, kept]);
  expect(list.items[0]!.who.key).toBe('sweep');
  expect(list.counts.unreviewed).toBe(2);
  expect(reviewList(fresh, 'arkona', { state: 'reviewed' }).items.map((i) => i.revision)).toEqual(
    expect.arrayContaining([mine, undone, t1, t2, revert, together]),
  );
  expect(markReviewed(fresh, 'arkona', [kept])).toBe(1);
  expect(reviewList(fresh, 'arkona').items.map((i) => i.revision)).toEqual([swept]);
  db.close();
});
