/**
 * W5c.2 (ADR 0143): migration 0031 on an imported wiki. The fixture world is imported at schema 0030 (as a deployed
 * bridge holds it after W5b.2 and W5c.1), with findings of every kind there was (W5b.2's `same_event` among them) and in
 * every state, linked to revisions, to a sweep's review and to a pair found different (`same_event_distinct`); then
 * 0031 runs. Every finding comes through as it was (row for row, under its own id), the rows that refer to them still
 * do, every index is back, and the new kind `map` on a `feature` can be stored. Nothing needs a re-import.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenDb } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0031-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('carries every finding of an imported wiki forward, and then takes the new kinds', () => {
  // W7a.1 (ADR 0145): the fixture world as the import made it at this schema, frozen (before-0031).
  const db = frozenDb('before-0031', { path: join(dir, 'wiki.db') });
  const svc = new WikiService(db);
  const w = svc.wiki('arkona');

  const rev = db.prepare<[], { id: number }>('SELECT id FROM revisions ORDER BY id LIMIT 1').get()!.id;
  const ent = db.prepare<[], { id: number }>('SELECT id FROM entities ORDER BY id LIMIT 1').get()!.id;
  const kinds = [
    'lifespan',
    'prose',
    'deduction',
    'identity_copy',
    'sweep',
    'unlinked_name',
    'mention',
    'overlap',
    'same_event',
  ] as const;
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
  // A pair an agent found to be different events refers to its finding (W5b.2's table): it must survive the rebuild.
  const sameEvent = db
    .prepare<[], { id: number }>(
      "SELECT id FROM findings WHERE kind = 'same_event' AND state = 'resolved' LIMIT 1",
    )
    .get()!.id;
  db.prepare(
    "INSERT INTO same_event_distinct (wiki_id, key, finding_id, reason, author, decided_at) VALUES (?, 'same_event:x', ?, 'different events: two battles', 'mcp:test', 1)",
  ).run(w.id, sameEvent);
  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();
  const findings = all('findings');
  const links = all('finding_revisions');
  const reviews = all('sweep_reviews');
  const distinct = all('same_event_distinct');
  expect(distinct).toHaveLength(1);
  expect(findings.length).toBeGreaterThanOrEqual(27);
  expect(() =>
    db.prepare(`UPDATE findings SET kind = 'map' WHERE id = (SELECT min(id) FROM findings)`).run(),
  ).toThrow(/CHECK/);
  expect(() =>
    db.prepare(`UPDATE findings SET item_kind = 'feature' WHERE id = (SELECT min(id) FROM findings)`).run(),
  ).toThrow(/CHECK/);

  const through = join(dir, 'through');
  mkdirSync(through);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0032'))
    copyFileSync(join(wikiMigrationsDir(), f), join(through, f));
  const r = runMigrations(db, through);
  // W4h (ADR 0147): and 0029, newer than the frozen world (a table of its own, empty).
  expect(r.applied).toEqual([expect.stringMatching(/^0029/), expect.stringMatching(/^0031/)]);
  expect(all('findings')).toEqual(findings);
  expect(all('finding_revisions')).toEqual(links);
  expect(all('sweep_reviews')).toEqual(reviews);
  expect(all('same_event_distinct')).toEqual(distinct);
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
  // The new kind can be stored, on a feature.
  db.prepare(
    `INSERT INTO findings (uid, wiki_id, kind, key, item_kind, item_id, text, created_at)
     VALUES ('i_mapzzzzzzzzzzzzz', ?, 'map', 'map:a:mf_new', 'feature', 1, 'new', 1)`,
  ).run(w.id);
  expect(
    db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM findings WHERE kind = 'map'").get()!.n,
  ).toBe(1);
  // F1.1 widens the same table again. Upgrade the populated file with all
  // the foreign keys above still pointing at their original rows.
  const beforeSequence = all('findings');
  expect(runMigrations(db, wikiMigrationsDir()).applied).toContainEqual(expect.stringMatching(/^0036/));
  expect(all('findings')).toEqual(beforeSequence);
  expect(all('finding_revisions')).toEqual(links);
  expect(all('sweep_reviews')).toEqual(reviews);
  expect(all('same_event_distinct')).toEqual(distinct);
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  db.close();
});
