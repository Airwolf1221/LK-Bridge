/**
 * WRITE-3 (brief #301, part 2; ADR 0157 amendment): the journal keeps whole rows of the records it guards, and Revert
 * compares them with today's rows. A column added to one of those tables later must not make every earlier revert of
 * it refuse ("a later edit changed this record"): only the columns the entry recorded are compared.
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { SideEffects } from '../../src/wiki/side-effects.js';
import { checkedWiki, WIKI } from './helpers.js';

const owner = { author: 'owner' };

/** Every table the journal of a revision reads its guard rows from. */
function guardedTables(svc: WikiService, revision: string): Set<string> {
  const tables = new Set<string>();
  for (const { do_stmt } of svc.db
    .prepare<[number], { do_stmt: string }>('SELECT do_stmt FROM side_effects WHERE revision_id = ?')
    .all(svc.revisionOf(WIKI, revision).id)) {
    const sql = (JSON.parse(do_stmt) as { guard?: { query: { sql: string } } }).guard?.query.sql ?? '';
    for (const m of sql.matchAll(/\b(?:FROM|JOIN) (\w+)/g)) tables.add(m[1]!);
  }
  return tables;
}

/** Adds an unused column to every table the revision's journal keeps rows of, as a later migration might. */
function addColumns(svc: WikiService, revision: string): Set<string> {
  const tables = guardedTables(svc, revision);
  for (const t of tables) svc.db.exec(`ALTER TABLE ${t} ADD COLUMN write3_unused TEXT`);
  return tables;
}

function world() {
  const svc = checkedWiki();
  const { refs } = svc.edit(WIKI, owner, [
    { op: 'create_entity', ref: '$a', type: 'character', name: 'Magda' },
    { op: 'create_entity', ref: '$b', type: 'character', name: 'Bran' },
    { op: 'create_entity', ref: '$c', type: 'character', name: 'Corin' },
    { op: 'record_point', ref: '$p', entity: '$a', text: 'base' },
    { op: 'open_question', ref: '$q', items: ['$a'], text: 'Red?' },
  ]);
  return { svc, a: refs.$a!, b: refs.$b!, c: refs.$c!, point: refs.$p!, q: refs.$q! };
}

const revert = (svc: WikiService, revision: string) => svc.revert(WIKI, revision, owner).revert!;

describe('WRITE-3 a new column doesn’t stop a revert', () => {
  it('WRITE-3 a new column doesn’t stop a revert: points', () => {
    const { svc, point } = world();
    const r = svc.edit(WIKI, owner, [{ op: 'edit_point', point, text: 'changed' }]).revision;
    expect(addColumns(svc, r)).toContain('points');
    expect(revert(svc, r).questions).toEqual([]);
    expect(svc.store.point(point).text).toBe('base');
  });

  it('WRITE-3 a new column doesn’t stop a revert: questions and their withdrawals', () => {
    const { svc, q } = world();
    const r = svc.answerQuestion(WIKI, q, { answer: 'yes' }).revision;
    expect(addColumns(svc, r)).toContain('questions');
    expect(revert(svc, r).questions).toEqual([]);
    expect(svc.store.question(q).answer).toBeNull();
  });

  it('WRITE-3 a new column doesn’t stop a revert: tags', () => {
    const { svc, a } = world();
    const r = svc.edit(WIKI, owner, [{ op: 'add_tag', entity: a, tag: 'Ruins' }]).revision;
    expect(addColumns(svc, r)).toContain('tags');
    expect(revert(svc, r).questions).toEqual([]);
    expect(svc.db.prepare("SELECT COUNT(*) AS n FROM tags WHERE tag = 'Ruins'").get()).toEqual({ n: 0 });
  });

  it('WRITE-3 a new column doesn’t stop a revert: links', () => {
    const { svc, a, b } = world();
    const r = svc.edit(WIKI, owner, [{ op: 'set_link', from: a, rel: 'related', to: b }]).revision;
    expect(addColumns(svc, r)).toContain('links');
    expect(revert(svc, r).questions).toEqual([]);
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM links').get()).toEqual({ n: 0 });
  });

  it('WRITE-3 a new column doesn’t stop a revert: name decisions', () => {
    const { svc } = world();
    const r = svc.edit(WIKI, owner, [
      { op: 'resolve_name', name: 'Oren Vast', notEntity: 'a wind' },
    ]).revision;
    expect(addColumns(svc, r)).toContain('name_decisions');
    expect(revert(svc, r).questions).toEqual([]);
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM name_decisions').get()).toEqual({ n: 0 });
  });

  it('WRITE-3 a new column doesn’t stop a revert: a merge (tags, links, points and question subjects re-pointed)', () => {
    const { svc, a, b, c, point } = world();
    svc.edit(WIKI, owner, [
      { op: 'add_tag', entity: a, tag: 'Ruins' },
      { op: 'set_link', from: a, rel: 'related', to: c },
    ]);
    const r = svc.edit(WIKI, owner, [{ op: 'merge_entities', from: a, into: b }]).revision;
    const tables = addColumns(svc, r);
    for (const t of ['tags', 'links', 'points', 'question_items']) expect(tables).toContain(t);
    expect(revert(svc, r).questions).toEqual([]);
    const id = svc.store.entity(a).id;
    expect(svc.db.prepare('SELECT entity_id FROM tags').all()).toEqual([{ entity_id: id }]);
    expect(svc.db.prepare('SELECT from_entity FROM links').all()).toEqual([{ from_entity: id }]);
    expect(svc.db.prepare('SELECT entity_id FROM points WHERE uid = ?').get(point)).toEqual({
      entity_id: id,
    });
  });

  it('WRITE-3 a new column doesn’t stop a revert: findings and contests', () => {
    const { svc, a } = world();
    const r = svc.edit(WIKI, owner, [{ op: 'add_tag', entity: a, tag: 'Ports' }]).revision;
    const rev = svc.revisionOf(WIKI, r).id;
    const wiki = svc.wiki(WIKI).id;
    const entity = svc.store.entity(a).id;
    const finding = Number(
      svc.db
        .prepare(
          "INSERT INTO findings (uid, wiki_id, kind, key, entity_id, text, state, created_at) VALUES ('f-w3', ?, 'prose', 'w3', ?, 'A finding', 'open', 1)",
        )
        .run(wiki, entity).lastInsertRowid,
    );
    const contest = Number(
      svc.db
        .prepare(
          "INSERT INTO contests (uid, wiki_id, subject_id, property, state, created_at) VALUES ('c-w3', ?, ?, 'date', 'open', 1)",
        )
        .run(wiki, entity).lastInsertRowid,
    );
    // Journalled as the repair passes and contest recalculation write them.
    svc.db.transaction(() => {
      const journal = new SideEffects(svc.store, rev);
      journal.apply(
        {
          finding: { id: finding, reopening: false },
          sql: "UPDATE findings SET state='resolved',closed_rev=?,closed_at=?,reason=? WHERE id=? AND state='open'",
          params: [rev, 5, 'fixed', finding],
        },
        {
          finding: { id: finding, reopening: true },
          sql: "UPDATE OR IGNORE findings SET state='open',closed_rev=NULL,closed_at=NULL,reason=NULL WHERE id=? AND state='resolved' AND closed_rev=?",
          params: [finding, rev],
        },
      );
      journal.apply(
        { sql: "UPDATE contests SET state = 'settled' WHERE id = ?", params: [contest] },
        { sql: "UPDATE contests SET state = 'open' WHERE id = ?", params: [contest] },
      );
    })();
    const tables = addColumns(svc, r);
    for (const t of ['findings', 'contests', 'tags']) expect(tables).toContain(t);
    expect(revert(svc, r).questions).toEqual([]);
    expect(svc.db.prepare('SELECT state FROM findings WHERE id = ?').get(finding)).toEqual({ state: 'open' });
    expect(svc.db.prepare('SELECT state FROM contests WHERE id = ?').get(contest)).toEqual({ state: 'open' });
  });

  it('WRITE-3 a later edit is still an overlap after a new column', () => {
    const { svc, point } = world();
    const r = svc.edit(WIKI, owner, [{ op: 'edit_point', point, text: 'changed' }]).revision;
    addColumns(svc, r);
    svc.edit(WIKI, owner, [{ op: 'edit_point', point, text: 'later' }]);
    expect(revert(svc, r).questions).toMatchObject([{ kind: 'point', uid: point }]);
    expect(svc.store.point(point).text).toBe('later');
  });
});
