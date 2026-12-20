import { expect, it } from 'vitest';
import { revertPreview } from '../../src/wiki/review.js';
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
