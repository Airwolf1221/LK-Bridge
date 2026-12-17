/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers */
/**
 * W4h.2 (ADR 0147, amendment 1; FB-062): migration 0029 on an imported wiki, as a deployed wiki holds it before W4h
 * (0030 and 0031 applied, 0029 not). The wiki is built with today's code, then taken back exactly as a revert left it
 * before W4h: no withdrawal recorded, and 0029's table gone. 0029 adds `question_withdrawals` and nothing else (every row
 * comes through as it was). Then the once-only pass `w4h-questions-withdrawn` withdraws the question whose asking
 * revision was reverted (the filed case: a revert that put nothing back), by that revert, logs its counts, and a second
 * run does nothing.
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
import { WikiService } from '../../src/wiki/service.js';
import { QUESTIONS_WITHDRAWN, runUpgrades, UPGRADES } from '../../src/wiki/upgrades.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0029-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('adds question withdrawals to a wiki as deployed, and the pass withdraws a question reverted before W4h', async () => {
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, wikiMigrationsDir());
  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  // Every pass but this one has run, as on a deployed wiki.
  runUpgrades(
    svc,
    UPGRADES.filter((u) => u.name !== QUESTIONS_WITHDRAWN.name),
  );
  const subject = db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE type_key = 'character' AND deleted = 0 ORDER BY id",
    )
    .get()!.uid;
  const agent = { author: 'mcp:Claude desktop/writer' };
  const ask = (text: string) =>
    svc.edit('arkona', { ...agent, summary: `Question: ${text}` }, [
      { op: 'open_question', ref: '$q', text, items: [subject] },
    ]);
  const wrong = ask('Was 1A 6,177 early or late in the reign?');
  const kept = ask('Is the first character the eldest?');
  const reverted = svc.revert('arkona', wrong.revision, agent);
  expect(svc.revertInWords(reverted)).toMatch(/withdrew the question it asked/u);

  // Taken back to before W4h: the revert left the question open, and 0029 is not applied.
  db.prepare(
    "DELETE FROM side_effects WHERE do_stmt LIKE '%question_withdrawals%' OR undo_stmt LIKE '%question_withdrawals%'",
  ).run();
  db.exec('DROP TABLE question_withdrawals');
  db.prepare("DELETE FROM schema_migrations WHERE version = '0029'").run();

  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
  const tables = ['questions', 'question_items', 'revisions', 'side_effects', 'answer_outcomes', 'findings'];
  const before = Object.fromEntries(tables.map((t) => [t, all(t)]));
  expect(
    db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM questions WHERE state = 'open'").get()!.n,
  ).toBeGreaterThanOrEqual(2);

  const r = runMigrations(db, wikiMigrationsDir());
  expect(r.applied).toEqual([expect.stringMatching(/^0029/)]);
  for (const [t, rows] of Object.entries(before)) expect(all(t), t).toEqual(rows);
  expect(db.prepare('SELECT COUNT(*) AS n FROM question_withdrawals').get()).toEqual({ n: 0 });
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

  // The once-only pass: the wrongly worded question goes, by the revert that undid its asking.
  const open = () => svc.openQuestions('arkona').map((q) => q.question);
  expect(open()).toEqual(expect.arrayContaining([wrong.refs.$q, kept.refs.$q]));
  const [report] = runUpgrades(svc, UPGRADES);
  expect(report).toMatchObject({
    name: 'w4h-questions-withdrawn',
    counts: { withdrawn: 1, questions: [wrong.refs.$q], ms: expect.any(Number) },
  });
  expect(open()).not.toContain(wrong.refs.$q);
  expect(open()).toContain(kept.refs.$q);
  expect(
    svc.questions('arkona', { state: 'all' }).questions.find((q) => q.question === wrong.refs.$q)!.withdrawn,
  ).toMatchObject({ revision: reverted.revision });
  expect(runUpgrades(svc, UPGRADES)).toEqual([]);
});
