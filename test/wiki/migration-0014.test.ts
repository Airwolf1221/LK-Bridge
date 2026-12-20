/**
 * OPS (ADR 0123 amendment, 15 December): migration 0014 on an imported wiki. The fixture world is imported at schema
 * 0013 (as a deployed bridge holds it) and edited, with a person's life given a fact, a passage deleted and a fact
 * retracted; then 0014 runs. It only adds indexes: every row of the tables it indexes comes through as it was, the
 * sweep's "latest revision that changed an entity" gives the same answer for every entity as the old query did, the
 * sweep and the open findings are served by the new indexes rather than a scan or a sort, and nothing needs a re-import.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { frozenDb } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0014-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * The latest revision that changed an entity: itself, its lives, their facts, documents and blocks. Deleted rows count
 * (a retraction or a deleted passage is a change), so the partial indexes cannot serve it: each part is a seek on a
 * whole-table index ending in `updated_rev` (migration 0014), the entity's own facts and its lives' apart (an `OR` would
 * scan the table).
 */
const LAST_REV = `MAX(
  COALESCE(e.updated_rev, 0),
  COALESCE((SELECT MAX(x.updated_rev) FROM entities x WHERE x.person_id = e.id), 0),
  COALESCE((SELECT MAX(f.updated_rev) FROM facts f WHERE f.subject_id = e.id), 0),
  COALESCE((SELECT MAX(f.updated_rev) FROM entities x JOIN facts f ON f.subject_id = x.id WHERE x.person_id = e.id), 0),
  COALESCE((SELECT MAX(d.updated_rev) FROM documents d WHERE d.entity_id = e.id), 0),
  COALESCE((SELECT MAX(b.updated_rev) FROM documents d JOIN blocks b ON b.document_id = d.id WHERE d.entity_id = e.id), 0)
)`;

/** The query 0014 replaces, word for word: the facts `OR` scanned the whole table for every entity. */
const OLD_LAST_REV = `MAX(
  COALESCE(e.updated_rev, 0),
  COALESCE((SELECT MAX(x.updated_rev) FROM entities x WHERE x.person_id = e.id), 0),
  COALESCE((SELECT MAX(f.updated_rev) FROM facts f WHERE f.subject_id = e.id OR f.subject_id IN (SELECT id FROM entities WHERE person_id = e.id)), 0),
  COALESCE((SELECT MAX(d.updated_rev) FROM documents d WHERE d.entity_id = e.id), 0),
  COALESCE((SELECT MAX(b.updated_rev) FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.entity_id = e.id), 0)
)`;

const TABLES = ['entities', 'facts', 'documents', 'blocks', 'findings', 'revisions', 'changes'];

it('adds the sweep’s and the findings’ indexes to an imported wiki, changing no row and no answer', () => {
  // W7a.1 (ADR 0145): the fixture world as the import made it at this schema, frozen (before-0014).
  const db = frozenDb('before-0014', { path: join(dir, 'wiki.db') });
  const svc = new WikiService(db);
  const w = svc.wiki('arkona');

  // Changes after the import, of the kinds the old query had to find: a life's fact, a deleted passage, a retraction.
  const life = db
    .prepare<[], { id: number }>(
      'SELECT id FROM entities WHERE person_id IS NOT NULL AND deleted = 0 ORDER BY id LIMIT 1',
    )
    .get();
  expect(life, 'the fixture world has a person with a life').toBeDefined();
  const bump = (sql: string, id: number) => db.prepare(sql).run(id);
  const maxRev = db.prepare<[], { m: number }>('SELECT MAX(id) AS m FROM revisions').get()!.m;
  bump(
    `UPDATE facts SET updated_rev = ${maxRev} WHERE id = (SELECT MIN(id) FROM facts WHERE subject_id = ?)`,
    life!.id,
  );
  bump(
    `UPDATE blocks SET deleted = 1, updated_rev = ${maxRev} WHERE id = (SELECT MIN(b.id) FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.entity_id = ?)`,
    db
      .prepare<[], { id: number }>(
        'SELECT entity_id AS id FROM documents WHERE entity_id IS NOT NULL ORDER BY id LIMIT 1',
      )
      .get()!.id,
  );
  bump(
    `UPDATE facts SET deleted = 1, updated_rev = ${maxRev} WHERE id = ?`,
    db.prepare<[], { id: number }>('SELECT MAX(id) AS id FROM facts').get()!.id,
  );

  const lastRevs = (expr: string) =>
    db.prepare(`SELECT e.id, ${expr} AS last FROM entities e WHERE e.wiki_id = ? ORDER BY e.id`).all(w.id);
  const old = lastRevs(OLD_LAST_REV);
  expect(old.length).toBeGreaterThan(5);
  expect(old.filter((x) => (x as { last: number }).last === maxRev).length).toBeGreaterThanOrEqual(2);
  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
  const rows = Object.fromEntries(TABLES.map((t) => [t, all(t)]));

  // 0014 (and only it: later migrations have tests of their own).
  const through = join(dir, 'through');
  mkdirSync(through);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < '0015'))
    copyFileSync(join(wikiMigrationsDir(), f), join(through, f));
  const r = runMigrations(db, through);
  expect(r.applied).toEqual([expect.stringMatching(/^0014/)]);
  for (const t of TABLES) expect(all(t), t).toEqual(rows[t]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
  const indexes = db
    .prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
    .all()
    .map((x) => x.name);
  expect(indexes).toEqual(
    expect.arrayContaining([
      'facts_subject_rev',
      'documents_entity_rev',
      'blocks_document_rev',
      'findings_state_id',
    ]),
  );

  // The same answer for every entity, from the old query and the new.
  expect(lastRevs(LAST_REV)).toEqual(old);

  // Served by the new indexes: no part of it scans a table.
  const plan = (sql: string, ...p: unknown[]) =>
    db
      .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...p)
      .map((x) => x.detail);
  const sweepPlan = plan(`SELECT ${LAST_REV} FROM entities e WHERE e.id = ?`, 1);
  expect(sweepPlan.filter((x) => /^SCAN/.test(x))).toEqual([]);
  for (const ix of ['facts_subject_rev', 'documents_entity_rev', 'blocks_document_rev'])
    expect(
      sweepPlan.some((x) => x.includes(ix)),
      ix,
    ).toBe(true);
  const findingsPlan = plan(
    // As the listing asks it (src/wiki/checks/findings.ts): the state is bound, so the partial index cannot serve it.
    'SELECT f.* FROM findings f WHERE f.wiki_id = ? AND f.state = ? ORDER BY f.id DESC LIMIT ? OFFSET ?',
    w.id,
    'open',
    50,
    0,
  );
  expect(findingsPlan.join(' | ')).toContain('findings_state_id');
  expect(findingsPlan.join(' | ')).not.toContain('TEMP B-TREE');

  // And the sweep works on the migrated wiki.
  runMigrations(db, wikiMigrationsDir());
  const s = new Sweeps(new WikiService(db), 'arkona');
  const night = s.next({ limit: 3, cap: 100 });
  expect(night.entities).toHaveLength(3);
  db.close();
});
