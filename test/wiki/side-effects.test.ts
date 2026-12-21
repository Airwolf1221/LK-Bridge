import { expect, it } from 'vitest';
import { revertPreview } from '../../src/wiki/review.js';
import { SIDE_EFFECTS_SLIMMED } from '../../src/wiki/side-effects-slim.js';
import { runUpgrades } from '../../src/wiki/upgrades.js';
import { checkedWiki, WIKI } from './helpers.js';

const owner = { author: 'owner' };
function world() {
  const svc = checkedWiki();
  const { refs } = svc.edit(WIKI, owner, [
    { op: 'create_entity', ref: '$e', type: 'character', name: 'Magda' },
    { op: 'record_point', ref: '$p', entity: '$e', text: 'base' },
    { op: 'open_question', ref: '$q', items: ['$e'], text: 'Red?' },
  ]);
  const point = refs.$p!;
  const edit = (text: string) => svc.edit(WIKI, owner, [{ op: 'edit_point', point, text }]).revision;
  const revert = (r: string) => svc.revert(WIKI, r, owner);
  return { svc, point, edit, revert, q: refs.$q! };
}

it('E-01 leaves a later point edit in place and raises an overlap', () => {
  const { svc, point, edit, revert } = world();
  const first = edit('first');
  const second = edit('second');
  expect(revertPreview(svc, WIKI, [first]).overlaps[0]?.what).toContain(point);
  expect(svc.overlapQuestions(WIKI)).toEqual([]);
  expect(revert(first).revert?.questions).toMatchObject([{ kind: 'point', uid: point }]);
  expect(svc.store.point(point).text).toBe('second');
  const undo = revert(second);
  expect(svc.store.point(point).text).toBe('first');
  expect(revert(second).revert?.questions).toEqual([]);
  revert(undo.revision);
  expect(svc.store.point(point).text).toBe('second');
});

it('E-01 undoing the undo restores an answer, but repeating an old undo preserves a replacement', () => {
  const { svc, q, revert } = world();
  const answer = svc.answerQuestion(WIKI, q, { answer: 'yes' }).revision;
  const undo = revert(answer);
  expect(svc.store.question(q).answer).toBeNull();
  revert(undo.revision);
  expect(svc.store.question(q).answer).toBe('yes');
  revert(answer);
  svc.answerQuestion(WIKI, q, { answer: 'no' });
  expect(revert(answer).revert?.questions).toMatchObject([{ kind: 'question', uid: q }]);
  expect(svc.store.question(q).answer).toBe('no');
});

it('E-01 an old statement without a post-image cannot overwrite a later edit', () => {
  const { svc, point, edit, revert } = world();
  const a = edit('first');
  svc.db
    .prepare("UPDATE side_effects SET do_stmt=json_remove(do_stmt,'$.guard') WHERE revision_id=?")
    .run(svc.revisionOf(WIKI, a).id);
  edit('second');
  expect(revert(a).revert?.questions).toHaveLength(1);
  expect(svc.store.point(point).text).toBe('second');
});

it('E-01 a later value matching an intermediate edit is still an overlap', () => {
  const { svc, point, edit, revert } = world();
  const a = svc.edit(
    WIKI,
    owner,
    ['first', 'second'].map((text) => ({ op: 'edit_point', point, text })),
  );
  edit('first');
  expect(revert(a.revision).revert?.questions).toHaveLength(1);
  expect(svc.store.point(point).text).toBe('first');
});

/** The journal entries of one revision that guard the point (finding 4's shape checks). */
function pointJournal(svc: ReturnType<typeof checkedWiki>, revision: string) {
  return svc.db
    .prepare<[number], { seq: number; do_stmt: string }>(
      'SELECT seq, do_stmt FROM side_effects WHERE revision_id = ? ORDER BY seq',
    )
    .all(svc.revisionOf(WIKI, revision).id)
    .filter((r) => r.do_stmt.includes('FROM points'));
}

it('E-01 a multi-statement revision stores one full guard per record and reverts cleanly', () => {
  const { svc, point, revert } = world();
  const a = svc.edit(
    WIKI,
    owner,
    ['first', 'second', 'third'].map((text) => ({ op: 'edit_point', point, text })),
  );
  const journal = pointJournal(svc, a.revision);
  expect(journal.length).toBeGreaterThan(1);
  // One entry keeps the rows; the rest keep only the query and a hash of theirs.
  expect(journal.filter((r) => r.do_stmt.includes('"before"'))).toHaveLength(1);
  expect(journal.filter((r) => r.do_stmt.includes('"hash"'))).toHaveLength(journal.length - 1);
  const undone = revert(a.revision);
  expect(undone.revert?.questions).toEqual([]);
  expect(svc.store.point(point).text).toBe('base');
  // The revert's own journal is slimmed the same way, and undoing it redoes the edits.
  revert(undone.revision);
  expect(svc.store.point(point).text).toBe('third');
});

/** Puts a slimmed journal back into the pre-slimming shape: every entry carrying full rows. */
function unslim(svc: ReturnType<typeof checkedWiki>, revision: string) {
  const rows = pointJournal(svc, revision);
  const kept = rows
    .map((r) => JSON.parse(r.do_stmt) as { guard?: { query: unknown; before?: unknown; after?: unknown } })
    .find((p) => p.guard && Array.isArray(p.guard.before))!;
  for (const row of rows) {
    const parsed = JSON.parse(row.do_stmt) as { guard?: object };
    parsed.guard = { query: kept.guard!.query, before: kept.guard!.before, after: kept.guard!.after };
    svc.db
      .prepare('UPDATE side_effects SET do_stmt = ? WHERE revision_id = ? AND seq = ?')
      .run(JSON.stringify(parsed), svc.revisionOf(WIKI, revision).id, row.seq);
  }
}

it('E-01 the slimming pass rewrites an old journal without changing what its revert does', () => {
  const { svc, point, edit, revert } = world();
  const a = svc.edit(
    WIKI,
    owner,
    ['first', 'second'].map((text) => ({ op: 'edit_point', point, text })),
  );
  unslim(svc, a.revision);
  expect(pointJournal(svc, a.revision).filter((r) => r.do_stmt.includes('"hash"'))).toHaveLength(0);

  const reports = runUpgrades(svc, [SIDE_EFFECTS_SLIMMED]);
  expect(reports).toHaveLength(1);
  expect(reports[0]!.counts.slimmed as number).toBeGreaterThan(0);
  const journal = pointJournal(svc, a.revision);
  expect(journal.filter((r) => r.do_stmt.includes('"before"'))).toHaveLength(1);
  expect(journal.filter((r) => r.do_stmt.includes('"hash"'))).toHaveLength(journal.length - 1);
  // Recorded once: a second run does nothing.
  expect(runUpgrades(svc, [SIDE_EFFECTS_SLIMMED])).toEqual([]);

  // The slimmed old journal still reverts cleanly...
  const undone = revert(a.revision);
  expect(undone.revert?.questions).toEqual([]);
  expect(svc.store.point(point).text).toBe('base');
  revert(undone.revision);
  expect(svc.store.point(point).text).toBe('second');

  // ...and still refuses to overwrite a later edit, raising the same overlap.
  edit('third');
  edit('fourth');
  expect(revert(a.revision).revert?.questions).toMatchObject([{ kind: 'point', uid: point }]);
  expect(svc.store.point(point).text).toBe('fourth');
});

it('rewrites interleaved legacy guards atomically and keeps both records reversible', () => {
  const svc = checkedWiki();
  const { refs } = svc.edit(WIKI, owner, [
    { op: 'create_entity', ref: '$e', type: 'character', name: 'Magda' },
    { op: 'record_point', ref: '$a', entity: '$e', text: 'A' },
    { op: 'record_point', ref: '$x', entity: '$e', text: 'X' },
  ]);
  const a = refs.$a!;
  const x = refs.$x!;
  const { revision } = svc.edit(WIKI, owner, [
    { op: 'edit_point', point: a, text: 'B' },
    { op: 'edit_point', point: x, text: 'Y' },
    { op: 'edit_point', point: a, text: 'C' },
    { op: 'edit_point', point: x, text: 'Z' },
  ]);
  const id = svc.revisionOf(WIKI, revision).id;
  const journal = pointJournal(svc, revision);
  expect(journal).toHaveLength(4);
  // Restore each statement's own pre-slimming images, including the intermediate B and Y.
  const transitions = [
    ['A', 'B'],
    ['X', 'Y'],
    ['B', 'C'],
    ['Y', 'Z'],
  ] as const;
  const rewrite = svc.db.prepare('UPDATE side_effects SET do_stmt = ? WHERE revision_id = ? AND seq = ?');
  for (const [i, row] of journal.entries()) {
    const statement = JSON.parse(row.do_stmt) as {
      guard: { query: unknown; before?: object[]; after?: object[] };
    };
    const first = JSON.parse(journal[i % 2]!.do_stmt) as { guard: { before: object[]; after: object[] } };
    const [before, after] = transitions[i]!;
    statement.guard.before = first.guard.before.map((r) => ({ ...r, text: before }));
    statement.guard.after = first.guard.after.map((r) => ({ ...r, text: after }));
    rewrite.run(JSON.stringify(statement), id, row.seq);
  }
  const snapshot = () => svc.db.prepare('SELECT * FROM side_effects ORDER BY revision_id, seq').all();
  const legacy = snapshot();
  const run = () => runUpgrades(svc, [SIDE_EFFECTS_SLIMMED]);
  svc.db.exec(`CREATE TEMP TRIGGER interrupt_slim BEFORE UPDATE OF do_stmt ON side_effects
    WHEN OLD.revision_id = ${id} AND OLD.seq = ${journal[3]!.seq}
    BEGIN SELECT RAISE(ABORT, 'interrupted rewrite'); END`);
  expect(run).toThrow('interrupted rewrite');
  expect(snapshot()).toEqual(legacy);
  const marker = svc.db.prepare('SELECT name FROM wiki_upgrades WHERE name = ?');
  expect(marker.get(SIDE_EFFECTS_SLIMMED.name)).toBeUndefined();
  svc.db.exec('DROP TRIGGER interrupt_slim');
  expect(run()).toMatchObject([{ counts: { revisions: 1, groups: 2, slimmed: 2, unreadable: 0 } }]);
  expect(marker.get(SIDE_EFFECTS_SLIMMED.name)).toEqual({ name: SIDE_EFFECTS_SLIMMED.name });
  const guards = pointJournal(svc, revision).map(
    (row) => (JSON.parse(row.do_stmt) as { guard: unknown }).guard,
  );
  expect(guards.slice(0, 2)).toMatchObject([
    { before: [{ text: 'A' }], after: [{ text: 'C' }] },
    { before: [{ text: 'X' }], after: [{ text: 'Z' }] },
  ]);
  for (const guard of guards.slice(2)) expect(Object.keys(guard as object).sort()).toEqual(['hash', 'query']);
  const slimmed = snapshot();
  expect(run()).toEqual([]);
  expect(snapshot()).toEqual(slimmed);

  const texts = () => [svc.store.point(a).text, svc.store.point(x).text];
  const undo = svc.revert(WIKI, revision, owner);
  expect(undo.revert?.questions).toEqual([]);
  expect(texts()).toEqual(['A', 'X']);
  expect(svc.revert(WIKI, undo.revision, owner).revert?.questions).toEqual([]);
  expect(texts()).toEqual(['C', 'Z']);
  svc.edit(WIKI, owner, [{ op: 'edit_point', point: a, text: 'B' }]);
  expect(svc.revert(WIKI, revision, owner).revert?.questions).toMatchObject([{ kind: 'point', uid: a }]);
  expect(texts()).toEqual(['B', 'X']);
  svc.close();
});
