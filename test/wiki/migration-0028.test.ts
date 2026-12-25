/**
 * W5b.3 fix (ADR 0144, amendment 1): migration 0028 on an imported wiki, as Arkona stands after the failed start: 0027,
 * 0030 and 0031 applied, 0028 not, and the first answers' pass (`w5b3-answers-carried-out`) recorded by hand as skipped.
 * 0028 adds three indexes and nothing else (every row comes through as it was); the queries the history walk makes use
 * them. Then the pass runs under its new name although the old one is recorded, marks the cited answer, logs its time,
 * and running it again does nothing more. Nothing needs a re-import; `findings` is not rebuilt.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { WikiService } from '../../src/wiki/service.js';
import {
  ANSWERS_CARRIED_OUT,
  ANSWERS_CARRIED_OUT_FIRST,
  runUpgrades,
  UPGRADES,
} from '../../src/wiki/upgrades.js';
import { frozenDb } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0028-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const INDEXES = ['revisions_reverts', 'points_created_rev', 'points_settled_rev'];

it('adds the history’s indexes to a wiki as Arkona holds it, and the renamed pass runs once', () => {
  // W7a.1 (ADR 0145): the fixture world as the import made it at this schema, frozen (before-0028).
  const db = frozenDb('before-0028', { path: join(dir, 'wiki.db') });
  // As the deployed bridge holds it: every migration up to 0031 but 0028.
  const applied = db.prepare<[], { version: string }>('SELECT version FROM schema_migrations').all();
  expect(applied.some((m) => m.version.startsWith('0031'))).toBe(true);
  expect(applied.some((m) => m.version.startsWith('0028'))).toBe(false);
  // W4h (ADR 0147): today's code reads question_withdrawals (0029, newer than the frozen world): applied first.
  const withdrawals = join(dir, 'w4h');
  mkdirSync(withdrawals);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => f.startsWith('0029_')))
    copyFileSync(join(wikiMigrationsDir(), f), join(withdrawals, f));
  runMigrations(db, withdrawals);
  const svc = new WikiService(db);
  const subject = db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE type_key = 'character' AND deleted = 0 ORDER BY id",
    )
    .get()!.uid;
  const agent = { author: 'mcp:Claude desktop/writer' };
  const made = svc.edit('arkona', agent, [
    { op: 'open_question', ref: '$q', text: 'Is the first character the eldest?', items: [subject] },
    { op: 'record_point', ref: '$p', entity: subject, text: 'Born in spring or autumn?' },
  ]).refs;
  const asked = made.$q!;
  svc.answerQuestion('arkona', asked, { answer: 'Yes, by two years.' });
  const cites = svc.edit('arkona', { ...agent, summary: `The eldest, as the owner answered (${asked})` }, [
    { op: 'set_fact', subject, property: 'name', value: { text: 'The Eldest' } },
  ]);
  svc.edit('arkona', agent, [{ op: 'settle_point', point: made.$p!, settlement: 'Spring.' }]);
  // The owner's workaround: the first pass recorded by hand, as skipped.
  const skipped = JSON.stringify({ skipped: 'blocked the start; recorded by hand' });
  db.prepare('INSERT INTO wiki_upgrades (name, applied_at, report) VALUES (?, ?, ?)').run(
    ANSWERS_CARRIED_OUT_FIRST,
    svc.store.now(),
    skipped,
  );

  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
  const tables = [
    'revisions',
    'points',
    'questions',
    'answer_outcomes',
    'findings',
    'facts',
    'wiki_upgrades',
  ];
  const kept = Object.fromEntries(tables.map((t) => [t, all(t)]));
  const findingsSql = () =>
    db.prepare<[], { sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'findings'").get()!.sql;
  const findingsBefore = findingsSql();

  const r = runMigrations(db, wikiMigrationsDir());
  expect(r.applied).toEqual([
    expect.stringMatching(/^0028/),
    expect.stringMatching(/^0035/),
    expect.stringMatching(/^0036/),
    expect.stringMatching(/^0037/),
    expect.stringMatching(/^0038/),
    expect.stringMatching(/^0039/),
    expect.stringMatching(/^0040/),
    expect.stringMatching(/^0041/),
    expect.stringMatching(/^0042/),
    expect.stringMatching(/^0043/),
    expect.stringMatching(/^0044/),
    expect.stringMatching(/^0045/),
    expect.stringMatching(/^0046/),
    expect.stringMatching(/^0047/),
    expect.stringMatching(/^0048/),
    expect.stringMatching(/^0049/),
    expect.stringMatching(/^0050/),
    expect.stringMatching(/^0051/),
    expect.stringMatching(/^0052/),
    expect.stringMatching(/^0053/),
    expect.stringMatching(/^0054/),
    expect.stringMatching(/^0055/),
    expect.stringMatching(/^0056/),
    expect.stringMatching(/^0057/),
  ]);
  // 0041 adds application order and answer identity without changing old columns.
  for (const row of kept.revisions!)
    Object.assign(row as object, {
      application_seq: ['applied', 'verified'].includes((row as { state: string }).state)
        ? (expect.any(Number) as unknown)
        : null,
      order_uncertain: expect.any(Number) as unknown,
      creator_principal: null,
      applying_principal: null,
      mixed_authorship: 0,
    });
  for (const row of kept.questions!)
    Object.assign(row as object, {
      answered_rev: (row as { answer: string | null }).answer ? (expect.any(Number) as unknown) : null,
    });
  // 0038 adds two nullable columns. No old name is classified and these points were never narrowed.
  for (const row of kept.facts!) Object.assign(row as Record<string, unknown>, { name_kind: null });
  for (const row of kept.points!) Object.assign(row as Record<string, unknown>, { narrowed_rev: null });
  for (const [t, rows] of Object.entries(kept)) expect(all(t), t).toEqual(rows);
  // 0036, 0037 and 0054 widen the finding kinds only.
  expect(findingsSql().replace(", 'sequence', 'name', 'loose_end'", '')).toBe(findingsBefore);
  expect(
    db
      .prepare<string[], { name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (${INDEXES.map(() => '?').join(', ')}) ORDER BY name`,
      )
      .all(...INDEXES)
      .map((x) => x.name),
  ).toEqual([...INDEXES].sort());
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

  // The lookups that had no index behind them now have one.
  const plan = (sql: string, ...p: unknown[]) =>
    db
      .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...p)
      .map((x) => x.detail)
      .join('; ');
  expect(plan("SELECT 1 FROM revisions WHERE reverts = ? AND state IN ('applied', 'verified')", 1)).toMatch(
    /INDEX revisions_reverts/,
  );
  expect(plan('SELECT 1 FROM points WHERE created_rev = ?', 1)).toMatch(/INDEX points_created_rev/);
  expect(plan('SELECT 1 FROM points WHERE settled_rev = ?', 1)).toMatch(/INDEX points_settled_rev/);
  expect(plan('SELECT 1 FROM points WHERE created_rev = ? OR settled_rev = ?', 1, 1)).toMatch(
    /points_created_rev.*points_settled_rev|points_settled_rev.*points_created_rev/,
  );

  const undone = svc.edit('arkona', agent, [
    { op: 'set_fact', subject, property: 'name', value: { text: 'The Eldest of All' } },
  ]);
  svc.revert('arkona', undone.revision, { author: 'owner' });
  // The pass, under its new name: it runs although the old name is recorded, and leaves that record as it was.
  expect(UPGRADES).toContain(ANSWERS_CARRIED_OUT);
  expect(UPGRADES.map((u) => u.name)).not.toContain(ANSWERS_CARRIED_OUT_FIRST);
  const reports = runUpgrades(svc, [ANSWERS_CARRIED_OUT]);
  expect(reports).toEqual([
    {
      name: 'w5b3-answers-carried-out-2',
      words: ANSWERS_CARRIED_OUT.words,
      counts: { wikis: 1, carriedOut: 1, revisions: 1, toDo: 0, ms: expect.any(Number) as unknown },
      ms: expect.any(Number) as unknown,
    },
  ]);
  expect(svc.questions('arkona', { state: 'all', uid: asked }).questions[0]!.carryOut).toEqual({
    state: 'carried_out',
    decisionVersion: expect.any(String) as unknown,
    revisions: [cites.revision],
    by: 'bridge (w5b3-answers-carried-out-2)',
    at: expect.any(Number) as unknown,
  });
  expect(
    db.prepare('SELECT report FROM wiki_upgrades WHERE name = ?').get(ANSWERS_CARRIED_OUT_FIRST),
  ).toEqual({ report: skipped });
  // Twice does nothing more: it is recorded, and its work finds nothing left to mark.
  expect(runUpgrades(svc, [ANSWERS_CARRIED_OUT])).toEqual([]);
  expect(svc.db.transaction(() => ANSWERS_CARRIED_OUT.run(svc, {}))()).toMatchObject({
    carriedOut: 0,
    revisions: 0,
    toDo: 0,
  });
  db.close();
});
