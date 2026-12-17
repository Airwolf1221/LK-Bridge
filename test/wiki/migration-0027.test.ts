/**
 * W5b.3 (ADR 0144): migration 0027 on an imported wiki, and the two once-only passes. The fixture world is imported at
 * schema 0026 (as a deployed bridge holds it); a question is asked and answered, and a later revision cites it; then
 * 0027 runs. Every question comes through as it was, the tables of answers carried out are there, empty, and the
 * queue's index is back. Then the passes run over the imported wiki and log their counts: no occasion (the fixture's
 * two dated events are unalike), and the one cited answer marked carried out. Each runs once. Nothing needs a
 * re-import; `findings` is not rebuilt.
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
import { ANSWERS_CARRIED_OUT, runUpgrades, SAME_EVENT_OCCASIONS } from '../../src/wiki/upgrades.js';
import { buildFixture } from './import/fixture.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0027-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const upTo = (name: string, below: string) => {
  const to = join(dir, name);
  mkdirSync(to);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f < below))
    copyFileSync(join(wikiMigrationsDir(), f), join(to, f));
  return to;
};

it('adds the answers’ records to an imported wiki, and the passes log their counts', async () => {
  const db = openDatabase(join(dir, 'wiki.db'), { allowWiki: true });
  db.pragma(`application_id = ${WIKI_APPLICATION_ID}`);
  runMigrations(db, upTo('before', '0027'));
  // W4h (ADR 0147): today's code reads question_withdrawals (0029, applied out of order on a deployed wiki).
  const withdrawals = join(dir, 'w4h');
  mkdirSync(withdrawals);
  for (const f of readdirSync(wikiMigrationsDir()).filter((f) => f.startsWith('0029_')))
    copyFileSync(join(wikiMigrationsDir(), f), join(withdrawals, f));
  runMigrations(db, withdrawals);

  const svc = new WikiService(db);
  const f = buildFixture();
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
  const subject = db
    .prepare<[], { uid: string }>(
      "SELECT uid FROM entities WHERE type_key = 'character' AND deleted = 0 ORDER BY id",
    )
    .get()!.uid;
  const agent = { author: 'mcp:Claude desktop/writer' };
  const asked = svc.edit('arkona', agent, [
    { op: 'open_question', ref: '$q', text: 'Is the first character the eldest?', items: [subject] },
  ]).refs.$q!;
  svc.answerQuestion('arkona', asked, { answer: 'Yes, by two years.' });
  svc.edit('arkona', { ...agent, summary: `The eldest, as the owner answered (${asked})` }, [
    { op: 'set_fact', subject, property: 'name', value: { text: 'The Eldest' } },
  ]);

  const all = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();
  const kept = Object.fromEntries(
    ['questions', 'question_items', 'findings', 'revisions', 'entities', 'facts'].map((t) => [t, all(t)]),
  );

  const r = runMigrations(db, upTo('through', '0028'));
  expect(r.applied).toEqual([expect.stringMatching(/^0027/)]);
  for (const [t, rows] of Object.entries(kept)) expect(all(t), t).toEqual(rows);
  expect(db.prepare('SELECT COUNT(*) AS n FROM answer_outcomes').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT COUNT(*) AS n FROM answer_outcome_revisions').get()).toEqual({ n: 0 });
  expect(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'questions_answered'").get(),
  ).toEqual({ name: 'questions_answered' });
  expect(db.pragma('foreign_key_check')).toEqual([]);
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');

  // The fixture's import answers no question of its own: the one asked here is the only answer, and it is cited.
  const reports = runUpgrades(svc, [SAME_EVENT_OCCASIONS, ANSWERS_CARRIED_OUT]);
  expect(reports).toEqual([
    {
      name: 'w5b3-same-event-occasions',
      words: SAME_EVENT_OCCASIONS.words,
      counts: { wikis: 1, closed: 0, unmatched: 0, occasions: 0, raised: 0, largest: 0, sizes: [] },
    },
    {
      // W5b.3 fix (ADR 0144, amendment 1): the pass runs under its second name, and logs its time.
      name: 'w5b3-answers-carried-out-2',
      words: ANSWERS_CARRIED_OUT.words,
      counts: { wikis: 1, carriedOut: 1, revisions: 1, toDo: 0, ms: expect.any(Number) as unknown },
    },
  ]);
  expect(svc.questions('arkona', { state: 'all', uid: asked }).questions[0]!.carryOut).toMatchObject({
    state: 'carried_out',
    by: 'bridge (w5b3-answers-carried-out-2)',
  });
  expect(runUpgrades(svc, [SAME_EVENT_OCCASIONS, ANSWERS_CARRIED_OUT])).toEqual([]);
  db.close();
});
