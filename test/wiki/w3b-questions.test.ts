/**
 * W3b (ADR 0114; W3 part 9): the wiki's questions answered by the owner, an answer made a ruling in the owner's words
 * when they say so, and reverting an answer opening the question again.
 */
import { describe, expect, it } from 'vitest';
import { checkedWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:Claude desktop/writer' };

function world() {
  const w = checkedWiki();
  const r = w.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor' },
    {
      op: 'open_question',
      ref: '$q',
      text: 'Was Soraya born Rangawan or Khayali?',
      sides: ['Rangawan', 'Khayali'],
      context: 'Her biography says Rangawan; the relationship page says Khayali.',
      items: ['$s'],
    },
  ]);
  return { w, s: r.refs.$s!, q: r.refs.$q! };
}

describe('questions answered by the owner', () => {
  it('P-01 lists every open question with its sides, context, items and who asked', () => {
    const { w, s, q } = world();
    expect(w.questions(WIKI)).toEqual({
      total: 1,
      questions: [
        expect.objectContaining({
          question: q,
          kind: 'open',
          sides: ['Rangawan', 'Khayali'],
          context: 'Her biography says Rangawan; the relationship page says Khayali.',
          items: [s],
          records: [{ uid: s, name: 'Soraya bint al-Noor', document: 0, deleted: 0 }],
          state: 'open',
          askedBy: 'mcp:Claude desktop/writer',
        }),
      ],
    });
  });

  it('answers in the owner’s words; the answer can become a ruling scoped to the question’s records', () => {
    const { w, s, q } = world();
    const a = w.answerQuestion(WIKI, q, {
      answer: 'Rangawan by birth; she took the Khayali name at her adoption.',
      ruling: { summary: 'Soraya was born Rangawan' },
      today: '2026-12-14',
    });
    expect(a.ruling).toMatch(/^ru_/);
    expect(w.questions(WIKI).total).toBe(0);
    expect(w.questions(WIKI, { state: 'answered' }).questions[0]).toMatchObject({
      question: q,
      state: 'answered',
      answer: 'Rangawan by birth; she took the Khayali name at her adoption.',
      ruling: a.ruling,
    });
    const ruling = w.db
      .prepare<[string], { summary: string; words: string; decided_on: string }>(
        'SELECT summary, words, decided_on FROM rulings WHERE uid = ?',
      )
      .get(a.ruling!);
    expect(ruling).toEqual({
      summary: 'Soraya was born Rangawan',
      words: 'Rangawan by birth; she took the Khayali name at her adoption.',
      decided_on: '2026-12-14',
    });
    const scope = w.db
      .prepare<[string], { item_id: number }>(
        'SELECT item_id FROM ruling_scope WHERE ruling_id = (SELECT id FROM rulings WHERE uid = ?)',
      )
      .all(a.ruling!);
    expect(scope).toEqual([{ item_id: w.store.entity(s).id }]);
    expect(() => w.answerQuestion(WIKI, q, { answer: 'Again' })).toThrow(/already answered/);
  });

  it('an answer that is not a ruling is only an answer; reverting it opens the question again', () => {
    const { w, q } = world();
    const a = w.answerQuestion(WIKI, q, { answer: 'Rangawan' });
    expect(a.ruling).toBeUndefined();
    expect(w.questions(WIKI, { state: 'answered' }).questions[0]!.ruling).toBeUndefined();
    w.revert(WIKI, a.revision, { author: 'owner' });
    expect(w.questions(WIKI).questions[0]).toMatchObject({ question: q, state: 'open' });
    expect(w.questions(WIKI).questions[0]!.answer).toBeUndefined();
  });

  it('refuses an empty answer and an unknown question', () => {
    const { w, q } = world();
    expect(() => w.answerQuestion(WIKI, q, { answer: '  ' })).toThrow(/needs words/);
    expect(() => w.answerQuestion(WIKI, 'q_0000000000000000', { answer: 'x' })).toThrow(/No question/);
  });
});

it('E-23 matches a single question and its page with a point and a deleted record', () => {
  const { w, s, q } = world();
  const { refs } = w.edit(WIKI, AGENT, [
    { op: 'record_point', ref: '$p', entity: s, text: 'Who was present?' },
    { op: 'open_question', ref: '$q', point: '$p', text: 'Was she present?' },
  ]);
  w.db.prepare('UPDATE entities SET deleted=1 WHERE uid=?').run(s);
  const page = w.questions(WIKI).questions;
  expect(page).toHaveLength(2);
  for (const uid of [q, refs.$q!]) {
    const one = w.questions(WIKI, { uid }).questions[0]!;
    expect(page.find((x) => x.question === uid)).toEqual(one);
    expect(one.records).toMatchObject([{ uid: s, deleted: 1 }]);
  }
  expect(page.find((x) => x.question === refs.$q)?.point?.uid).toBe(refs.$p);
});
