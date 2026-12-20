/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON */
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
