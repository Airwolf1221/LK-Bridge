/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers */
/**
 * W4c.6 (ADR 0127): migration 0017 on an imported wiki. Unresolved points are not questions.
 *
 * The fixture world is imported with a page's "Unresolved Material" section (three items) and a mononym's surname
 * ("None established (mononym)"), then given what the live wiki has besides: the owner's answer to one of the import's
 * questions, an agent's question cited by an unresolved fact, and an agent's plain question. Today's import records
 * points, so the wiki is then taken back to schema 0016 exactly as the code before W4c.6 stored it: every point a
 * question again with the uid the old import derived, the facts citing questions, their recorded states naming the
 * question, the answer a question's answer, and the 0017 tables and columns gone. Then 0017 runs.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { wikiMigrationsDir } from '../../src/wiki/db.js';
import { derivedUid } from '../../src/wiki/ids.js';
import { WikiService } from '../../src/wiki/service.js';
import { canonical } from '../../src/wiki/store.js';
import { frozenDb, importReportOf } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-0017-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** The uids the import derives for an "Unresolved Material" item (its point now; its question before W4c.6). */
const derived = (kind: 'point' | 'question', doc: string, text: string) =>
  derivedUid('w', `arkona|${kind}:${doc}:${sha(text)}`).replace(/^w_/, kind === 'point' ? 'u_' : 'q_');

const ITEMS = [
  'Whether she kept the seal of Ashar after the crossing.',
  'Who taught her the old Khalidi script.',
  'The year her first tutor died.',
];

type Row = Record<string, unknown>;
type Stmt = { sql: string; params: unknown[] };

it('makes the import’s unresolved material points and keeps the questions for the owner, carrying every record forward', () => {
  // W7a.1 (ADR 0145): the fixture world with a mononym's surname and the bio's "Unresolved Material" (ITEMS), as the
  // import made it, frozen, migrated forward; and the import's report as it returned it.
  const db = frozenDb('unresolved', { path: join(dir, 'wiki.db') });
  runMigrations(db, wikiMigrationsDir());
  const svc = new WikiService(db);
  const r = importReportOf<{ points: { created: number }; questions: { created: number } }>('unresolved');
  expect(r.points.created).toBe(4);
  expect(r.questions.created).toBe(1);
  const pointOf = (text: string) =>
    db.prepare<[string], Row>('SELECT * FROM points WHERE text = ?').get(text)!;
  // The doc id the import derives the uids from is the page's document's.
  expect(pointOf(ITEMS[0]!).uid).toBe(derived('point', 'd-bio', ITEMS[0]!));

  // What the live wiki has besides: the owner's answer, an agent's question a fact cites, an agent's plain question.
  const m = svc.entity('arkona', 'Mehrana al-Khalid');
  const settled = svc.edit('arkona', { author: 'owner' }, [
    {
      op: 'settle_point',
      point: pointOf(ITEMS[0]!).uid as string,
      settlement: 'She kept it; it is in Ashar.',
    },
  ]).revision;
  const agent = { author: 'mcp:Claude desktop/writer' };
  const asked = svc.edit('arkona', agent, [
    { op: 'open_question', ref: '$q', text: 'Which court did she favour?', items: [m.uid] },
    {
      op: 'set_fact',
      subject: m.incarnations[0]!.uid,
      property: 'culture',
      value: { text: 'not established' },
      status: 'unresolved',
      question: '$q',
    },
  ]);
  const plain = svc.edit('arkona', agent, [
    { op: 'open_question', ref: '$q', text: 'Is Tarek her cousin?', items: [m.uid] },
  ]).refs.$q!;

  // ---- Back to schema 0016, as the code before W4c.6 stored it.
  db.exec('ALTER TABLE facts ADD COLUMN question_id INTEGER REFERENCES questions (id)');
  db.exec('CREATE INDEX facts_question ON facts (question_id) WHERE question_id IS NOT NULL');
  const toQuestion = new Map<string, string>();
  const sides = db.prepare<[], { revision_id: number; seq: number; do_stmt: string }>(
    'SELECT revision_id, seq, do_stmt FROM side_effects',
  );
  const dropSide = db.prepare('DELETE FROM side_effects WHERE revision_id = ? AND seq = ?');
  for (const p of db.prepare<[], Row>('SELECT * FROM points ORDER BY id').all()) {
    const about = db.prepare<[unknown], Row>('SELECT id, uid FROM questions WHERE point_id = ?').get(p.id);
    let qid: number;
    let quid: string;
    if (about) {
      // The mononym's question, and the agent's: the fact cited the question itself.
      qid = about.id as number;
      quid = about.uid as string;
    } else {
      // An "Unresolved Material" item: the old import's question, with the uid it derived.
      quid = derived('question', 'd-bio', p.text as string);
      qid = Number(
        db
          .prepare(
            `INSERT INTO questions (uid, wiki_id, kind, text, details, state, answer, ruling_id, created_rev, created_at, answered_at)
             VALUES (?, ?, 'open', ?, '{}', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            quid,
            p.wiki_id,
            p.text,
            p.state === 'settled' ? 'answered' : 'open',
            p.settlement,
            p.ruling_id,
            p.created_rev,
            p.created_at,
            p.settled_at,
          ).lastInsertRowid,
      );
      db.prepare("INSERT INTO question_items (question_id, item_kind, item_id) VALUES (?, 'entity', ?)").run(
        qid,
        p.entity_id,
      );
    }
    toQuestion.set(p.uid as string, quid);
    db.prepare('UPDATE facts SET question_id = ? WHERE point_id = ?').run(qid, p.id);
    for (const s of sides.all()) {
      const st = JSON.parse(s.do_stmt) as Stmt;
      if (st.sql.startsWith('UPDATE points SET state = ') && st.params.at(-1) === p.id) {
        if (st.sql.startsWith("UPDATE points SET state = 'settled'"))
          // The owner's answer, as answer_question recorded it.
          db.prepare(
            'UPDATE side_effects SET do_stmt = ?, undo_stmt = ? WHERE revision_id = ? AND seq = ?',
          ).run(
            JSON.stringify({
              sql: "UPDATE questions SET state = 'answered', answer = ?, answered_at = ?, ruling_id = ? WHERE id = ?",
              params: [st.params[0], st.params[3], st.params[1], qid],
            }),
            JSON.stringify({
              sql: "UPDATE questions SET state = 'open', answer = NULL, answered_at = NULL, ruling_id = NULL WHERE id = ?",
              params: [qid],
            }),
            s.revision_id,
            s.seq,
          );
        else dropSide.run(s.revision_id, s.seq);
      }
      if (st.sql.startsWith('UPDATE questions SET point_id')) dropSide.run(s.revision_id, s.seq);
    }
  }
  const factChanges = db.prepare<[], { id: number; before: string | null; after: string }>(
    "SELECT id, before, after FROM changes WHERE item_kind = 'fact'",
  );
  const back = (json: string | null) => {
    if (json === null) return null;
    const { point, ...rest } = JSON.parse(json) as { point: string | null };
    return JSON.stringify({ ...rest, question: point === null ? null : toQuestion.get(point)! });
  };
  for (const c of factChanges.all())
    db.prepare('UPDATE changes SET before = ?, after = ? WHERE id = ?').run(
      back(c.before),
      back(c.after),
      c.id,
    );
  // The 0040 view reads both point_id columns. Replay it with the points schema.
  db.exec('DROP VIEW question_entities');
  db.exec('DROP TABLE answer_resets');
  db.exec('DROP INDEX facts_point');
  db.exec('ALTER TABLE facts DROP COLUMN point_id');
  db.exec('DROP INDEX questions_point');
  db.exec('ALTER TABLE questions DROP COLUMN point_id');
  db.exec('ALTER TABLE questions DROP COLUMN became_point');
  db.exec('DROP TABLE point_items');
  // 0055 (FB-149) indexes open points' words over the points table: replayed after it too.
  for (const t of ['insert', 'update', 'delete']) db.exec(`DROP TRIGGER facts_extra_fts_${t}`);
  db.exec('DROP TABLE points_fts');
  db.exec('DROP TABLE facts_extra_fts');
  db.exec('DROP TABLE points');
  // Rebuilding points also removes its 0038 column, so replay that migration too.
  db.exec('DROP INDEX point_withdrawals');
  db.exec('ALTER TABLE facts DROP COLUMN name_kind');
  db.prepare("DELETE FROM schema_migrations WHERE version IN ('0017','0038','0040','0055')").run();

  // ---- Before: the import's unresolved material counted among the open questions.
  const openBefore = db
    .prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM questions WHERE state = 'open'")
    .get()!.n;
  expect(openBefore).toBe(5); // two material items, the mononym's, the agent's cited one and its plain one
  expect(
    db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM questions WHERE state = 'answered'").get()!.n,
  ).toBe(1);
  const tables = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
    )
    .all()
    .map((x) => x.name);
  const snapshot = () =>
    Object.fromEntries(tables.map((x) => [x, db.prepare(`SELECT * FROM "${x}" ORDER BY 1`).all() as Row[]]));
  const before = snapshot();

  // ---- 0017.
  runMigrations(db, wikiMigrationsDir());
  const after = snapshot();

  // The culture fact update triggers one vocabulary version bump under migration 0048.
  expect(before.vocabulary_versions).toEqual([{ wiki_id: 1, version: 2 }]);
  expect(after.vocabulary_versions).toEqual([{ wiki_id: 1, version: 3 }]);
  // Every other table comes through untouched.
  for (const x of tables.filter(
    (x) => !['changes', 'facts', 'questions', 'side_effects', 'vocabulary_versions'].includes(x),
  ))
    expect(after[x], x).toEqual(before[x]);
  const without = (rows: Row[], cols: string[]) =>
    rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.includes(k))));
  expect(without(after.facts!, ['point_id', 'name_kind'])).toEqual(without(before.facts!, ['question_id']));
  expect(without(after.questions!, ['point_id', 'became_point'])).toEqual(before.questions);
  // The answers' undoing is kept; one statement is added to the answering revision, so reverting it opens the point.
  const same = (a: Row, b: Row) => a.revision_id === b.revision_id && a.seq === b.seq;
  for (const s of before.side_effects!) expect(after.side_effects!.find((x) => same(x, s))).toEqual(s);
  const added = after.side_effects!.filter((s) => !before.side_effects!.some((b) => same(s, b)));
  expect(added).toHaveLength(1);
  expect(added[0]!.revision_id).toBe(svc.revisionOf('arkona', settled).id);

  // After: the questions are the owner's, the points what is not established.
  expect(svc.questions('arkona').total).toBe(3);
  expect(
    svc
      .questions('arkona')
      .questions.map((q) => q.text)
      .sort(),
  ).toEqual(
    ['Is Tarek her cousin?', 'Which court did she favour?', expect.stringContaining('surname')].sort(),
  );
  expect(svc.questions('arkona', { state: 'answered' }).total).toBe(0);
  const points = svc.points('arkona').points;
  expect(points).toHaveLength(5);
  expect(points.filter((p) => p.state === 'open')).toHaveLength(4);
  // The import's items: the same words, on Mehrana, recorded by the import's revision.
  for (const text of ITEMS) {
    const p = points.find((x) => x.text === text)!;
    expect(p).toMatchObject({ entity: { uid: m.uid }, recordedBy: 'importer' });
    expect(
      db.prepare('SELECT became_point FROM questions WHERE uid = ?').get(derived('question', 'd-bio', text)),
    ).toEqual({
      became_point: expect.any(Number),
    });
  }
  // The answered one is settled by the owner's revision, with the owner's words.
  const kept = points.find((p) => p.text === ITEMS[0])!;
  expect(kept).toMatchObject({
    state: 'settled',
    settlement: 'She kept it; it is in Ashar.',
    settledIn: settled,
  });
  // The mononym's surname and the agent's fact cite a point; their questions are about it.
  const unresolved = db
    .prepare<[], { uid: string; point: string | null }>(
      "SELECT f.uid, p.uid AS point FROM facts f LEFT JOIN points p ON p.id = f.point_id WHERE f.status = 'unresolved' AND f.deleted = 0",
    )
    .all();
  expect(unresolved).toHaveLength(2);
  for (const u of unresolved) {
    expect(u.point).toMatch(/^u_/);
    const p = points.find((x) => x.point === u.point)!;
    expect(p.items).toContain(u.uid);
    expect(p.questions).toHaveLength(1);
  }
  expect(
    db
      .prepare<[], { name: string }>('PRAGMA table_info(facts)')
      .all()
      .map((c) => c.name),
  ).not.toContain('question_id');
  // The facts' recorded states name the point where they named the question.
  expect(
    db
      .prepare<[], { n: number }>(
        "SELECT COUNT(*) AS n FROM changes WHERE item_kind = 'fact' AND (json_type(after, '$.question') IS NOT NULL OR json_type(before, '$.question') IS NOT NULL)",
      )
      .get()!.n,
  ).toBe(0);
  const pointUid = (q: string) =>
    db
      .prepare<[string], { uid: string }>(
        'SELECT p.uid FROM questions q JOIN points p ON p.id = COALESCE(q.became_point, q.point_id) WHERE q.uid = ?',
      )
      .get(q)?.uid ?? null;
  const beforeChanges = new Map(before.changes!.map((c) => [c.id, c]));
  for (const c of after.changes!.filter((c) => c.item_kind === 'fact')) {
    const was = beforeChanges.get(c.id)!;
    const rename = (json: unknown) => {
      if (json === null) return null;
      const { question, ...rest } = JSON.parse(json as string) as { question: string | null };
      return canonical({ ...rest, point: question === null ? null : pointUid(question) });
    };
    expect(canonical(JSON.parse(c.after as string))).toBe(rename(was.after));
    expect(c.before === null ? null : canonical(JSON.parse(c.before as string))).toBe(rename(was.before));
  }
  // As of the present, the surname is unresolved on its point.
  const as = svc.asOf('arkona', 'Mehrana al-Khalid', svc.present('arkona')!.date);
  const surname = as.facts
    .concat(as.incarnations.flatMap((l) => l.facts))
    .find((x) => x.property === 'surname')!;
  expect(surname).toMatchObject({ truth: 'unresolved', point: expect.stringMatching(/^u_/) });
  expect(surname.reason).toContain('unresolved point');

  // Reverting the owner's answer opens the point again; reverting that revert settles it again.
  const undo = svc.revert('arkona', settled, { author: 'owner' }).revision;
  expect(svc.points('arkona', { state: 'open' }).points.map((p) => p.text)).toContain(ITEMS[0]);
  svc.revert('arkona', undo, { author: 'owner' });
  expect(svc.store.point(kept.point).state).toBe('settled');
  // The agent's revision reverts: its fact goes, and (W4h, ADR 0147, FB-062) the open question it asked is withdrawn,
  // kept in history with the revert; the other question stays for the owner.
  const withdrew = svc.revert('arkona', asked.revision, { author: 'owner' }).revision;
  expect(svc.questions('arkona').questions.map((q) => q.question)).not.toContain(asked.refs.$q);
  expect(
    svc.questions('arkona', { state: 'all' }).questions.find((q) => q.question === asked.refs.$q)?.withdrawn,
  ).toMatchObject({ revision: withdrew });
  expect(svc.questions('arkona').questions.map((q) => q.question)).toContain(plain);

  // Nothing needs a re-import (W7a.3, ADR 0145: the import, and its re-run over the snapshot, have gone).
  expect(svc.points('arkona').points).toHaveLength(5);
  db.close();
});
