/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
import { expect, it } from 'vitest';
import { entityDeletePreview } from '../../src/wiki/owner-pages.js';
import { reviewDetail } from '../../src/wiki/review.js';
import { freshWiki, WIKI } from './helpers.js';
import { call, OWNER, toolsOf } from './w5a-tools.js';

async function setup() {
  const w = freshWiki();
  const entity = w.edit(WIKI, OWNER, [{ op: 'create_entity', type: 'place', name: 'Harbour', ref: '$e' }])
    .refs.$e!;
  const tools = toolsOf(w);
  const ask = async (question: string) => {
    const a = await call(tools, 'wiki_ask', { question, about: [entity] });
    expect(a.isError, a.text).toBe(false);
    return { id: w.questions(WIKI).questions[0]!.question, revision: String(a.body.revision) };
  };
  const old = await ask('Is the harbour deep?');
  const back = w.revert(WIKI, old.revision, OWNER);
  return { w, entity, tools, ask, old, back };
}
it('a withdrawal leaves no blocker, impact, open count or queue entry', async () => {
  const { w, entity, tools, old } = await setup();
  expect(entityDeletePreview(w, WIKI, entity).held.questions).toBe(0);
  expect((await call(tools, 'wiki_impact', { item: entity })).body.openQuestions).toEqual([]);
  expect((await call(tools, 'wiki_entity', { entity, asOf: '3A 91' })).body.openQuestions).toEqual([]);
  expect((await call(tools, 'wiki_open_questions', { state: 'open' })).body.total).toBe(0);
  expect(w.questions(WIKI, { state: 'to_carry_out' }).total).toBe(0);
  const deleted = await call(tools, 'wiki_delete', { entity, summary: 'Remove harbour' });
  expect(deleted.isError, deleted.text).toBe(false);
  expect(w.questions(WIKI, { state: 'all' }).questions[0]).toMatchObject({
    question: old.id,
    items: [entity],
    deletedItems: [entity],
  });
});
it('plain text withdraws only the open question in the deletion revision and Revert reopens it', async () => {
  const { w, entity, tools, ask, old, back } = await setup();
  const answered = await ask('Is there a quay?');
  w.answerQuestion(WIKI, answered.id, { answer: 'Yes.' });
  const open = await ask('How many boats fit?');
  expect(w.entityImpact(entity).openQuestions).toEqual([open.id]);
  expect(entityDeletePreview(w, WIKI, entity).held.questions).toBe(1);
  const refused = await call(tools, 'wiki_delete', { entity, summary: 'Remove harbour' });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain(open.id);
  expect(refused.text).not.toContain(old.id);
  expect(refused.text).not.toContain(answered.id);
  const deleted = await call(tools, 'wiki_delete', { entity, plainText: true, summary: 'Remove harbour' });
  expect(deleted.isError, deleted.text).toBe(false);
  const revision = String(deleted.body.revision);
  const history = w.questions(WIKI, { state: 'all' }).questions;
  expect(history).toHaveLength(3);
  for (const q of history) expect(q).toMatchObject({ items: [entity], deletedItems: [entity] });
  expect(history.find((q) => q.question === answered.id)).toMatchObject({
    text: 'Is there a quay?',
    answer: 'Yes.',
  });
  expect(history.find((q) => q.question === old.id)).toMatchObject({
    text: 'Is the harbour deep?',
    withdrawn: { revision: back.revision },
  });
  expect(history.find((q) => q.question === open.id)).toMatchObject({
    withdrawn: { revision, reason: 'the entity was deleted' },
  });
  expect(w.questions(WIKI).total).toBe(0);
  const review = reviewDetail(w, WIKI, revision).other.join(' ');
  expect(review).toContain(open.id);
  expect(review).toContain('the entity was deleted');
  w.revert(WIKI, revision, OWNER);
  expect(reviewDetail(w, WIKI, revision).other.join(' ')).toContain(open.id);
  expect(w.store.entity(entity).deleted).toBe(0);
  expect(w.questions(WIKI).questions.map((q) => q.question)).toEqual([open.id]);
  expect(w.questions(WIKI).questions[0]).not.toHaveProperty('withdrawn');
});

it.each([false, true])(
  'FB-093 (20 December) Sahab’s own points go with the entity, with a line each and Revert (plain %s)',
  async (plain) => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', type: 'place', name: 'Sahab', ref: '$e' },
      { op: 'record_point', entity: '$e', text: 'When was it founded?', ref: '$a' },
      { op: 'record_point', entity: '$e', text: 'Where was the market?', ref: '$b' },
      { op: 'settle_point', point: '$b', settlement: 'By the gate.' },
    ]).refs;
    const entity = r.$e!;
    const ids = [r.$a!, r.$b!];
    const draft = w.openRevision(WIKI, OWNER);
    w.addOperations(draft, [{ op: 'delete_entity', entity, ...(plain ? { plain: true } : {}) }]);
    const preview = w.previewInWords(draft);
    expect(ids.map((id) => w.store.point(id).state)).toEqual(['open', 'settled']);
    w.abandon(WIKI, draft);
    const removed = await call(toolsOf(w), 'wiki_delete', {
      entity,
      ...(plain ? { plainText: true } : {}),
      summary: 'Remove Sahab',
    });
    expect(removed.isError, removed.text).toBe(false);
    const rev = String(removed.body.revision);
    expect(ids.map((id) => w.store.point(id).state)).toEqual(['withdrawn', 'withdrawn']);
    for (const list of [
      preview.changes,
      removed.body.changes as string[],
      w.revisionInWords(rev).changes,
      reviewDetail(w, WIKI, rev).other,
    ]) {
      for (const uid of ids)
        expect(list.filter((line) => line.includes('Withdrew point ' + uid))).toHaveLength(1);
    }
    w.revert(WIKI, rev, OWNER);
    expect(ids.map((id) => w.store.point(id).state)).toEqual(['open', 'settled']);
    w.edit(WIKI, OWNER, [{ op: 'edit_point', point: ids[0], text: 'Updated wording' }]);
    expect(reviewDetail(w, WIKI, rev).other.join(' ')).toContain('When was it founded?');
    w.close();
  },
);

it('FB-093 an open point of another entity citing a fact blocks deletion, and a withdrawn one does not', () => {
  const w = freshWiki();
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', type: 'place', name: 'Sahab', ref: '$e' },
    { op: 'create_entity', type: 'place', name: 'Another town', ref: '$other' },
    { op: 'record_point', entity: '$e', text: 'How old?', ref: '$own' },
  ]).refs;
  const entity = r.$e!;
  const fact = w.entity(WIKI, entity).names[0]!.fact;
  const other = w.edit(WIKI, OWNER, [
    { op: 'record_point', entity: r.$other, text: 'Is the spelling shared?', items: [fact], ref: '$foreign' },
  ]);
  const point = other.refs.$foreign!;
  expect(w.entityImpact(entity).externalPoints).toEqual([point]);
  expect(entityDeletePreview(w, WIKI, entity).held.externalPoints).toEqual([point]);
  for (const plain of [false, true])
    expect(() =>
      w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity, ...(plain ? { plain: true } : {}) }]),
    ).toThrow(point);
  expect(w.store.point(r.$own!).state).toBe('open');
  w.revert(WIKI, other.revision, OWNER);
  w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity }]);
  expect(w.store.point(r.$own!).state).toBe('withdrawn');
  w.close();
});
