import { expect, it, vi } from 'vitest';
import { Answers } from '../../src/wiki/answers.js';
import { reviewList, touchedEntities } from '../../src/wiki/review.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { freshWiki, WIKI } from './helpers.js';
import { OWNER, call, toolsOf } from './w5a-tools.js';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
function world() {
  const svc = freshWiki();
  const made = svc.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana', firstLife: '$life' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek' },
    { op: 'create_document', ref: '$d', entity: '$m', name: 'Notes' },
    { op: 'insert_block', ref: '$b', document: '$d', content: para('Mehrana’s pages.') },
    { op: 'open_question', ref: '$q', items: ['$m'], text: 'Which colour?' },
  ]);
  const { $m: m, $t: t, $d: doc, $b: block, $q: q, $life: life } = made.refs as Record<string, string>;
  const op = (text: string) => ({ op: 'edit_block', block, content: para(text) });
  const edit = (text: string) => svc.edit(WIKI, { ...OWNER, summary: 'For ' + q }, [op(text)]).revision;
  const current = () => svc.questions(WIKI, { state: 'answered', uid: q! }).questions[0]!;
  return { svc, m: m!, t: t!, doc: doc!, q: q!, op, edit, current, life: life!, creation: made.revision };
}

it('E-06 a draft spanning another commit reverts first, even at the same millisecond', () => {
  const { svc, doc, op, edit, m } = world();
  vi.spyOn(svc.store, 'now').mockReturnValue(1900000000000);
  const a = svc.openRevision(WIKI, OWNER);
  expect(svc.revisionOf(WIKI, a).application_seq).toBeNull();
  const b = edit('one');
  const sweep = new Sweeps(svc, WIKI);
  const night = sweep.next({ cap: 2 });
  expect(sweep.record({ run: night.run, entity: m, outcome: 'clean' }).reviewedAt).toBe(b);
  sweep.summary(night.run);
  svc.addOperations(a, [op('two')]);
  svc.apply(a);
  expect(svc.revisionOf(WIKI, a).application_seq).toBeGreaterThan(svc.revisionOf(WIKI, b).application_seq!);
  expect(sweep.next({ cap: 1 }).entities[0]).toMatchObject({
    entity: m,
    revision: a,
    why: expect.stringMatching(/changed since/) as unknown,
  });
  expect(
    reviewList(svc, WIKI, { state: 'all' })
      .items.slice(0, 2)
      .map((r) => r.revision),
  ).toEqual([a, b]);
  const undo = svc.revertTogether(WIKI, [a, b], OWNER);
  expect(undo.revert).toMatchObject({ together: [a, b], questions: [] });
  expect(svc.document(doc).blocks[0]!.text).toBe('Mehrana’s pages.');
  svc.revert(WIKI, undo.revision, OWNER);
  expect(svc.document(doc).blocks[0]!.text).toBe('two');
});

it('E-21 the creation and passage stay with Mehrana, the rehome belongs to both', () => {
  const { svc, m, t, doc, edit, life } = world();
  const original = svc.edit(WIKI, OWNER, [{ op: 'create_document', ref: '$new', entity: m, name: 'More' }]);
  const passage = edit('one');
  const moved = svc.edit(WIKI, OWNER, [
    { op: 'rehome_document', document: doc, to: t },
    { op: 'rehome_document', document: original.refs.$new, to: t },
  ]);
  const touched = (r: string) => touchedEntities(svc, svc.revisionOf(WIKI, r).id).entities.map((e) => e.uid);
  expect(touched(original.revision)).toEqual([m]);
  expect(touched(passage)).toEqual([m]);
  expect(touched(moved.revision)).toEqual([m, t]);
  const title = svc.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: life, property: 'title', value: { text: 'Queen' } },
  ]);
  expect(touched(title.revision)).toEqual([m]);
  const list = (entity: string) =>
    reviewList(svc, WIKI, { state: 'all', entity }).items.map((r) => r.revision);
  expect(list(m)).toContain(passage);
  expect(list(t)).not.toContain(passage);
  expect(list(t)).toContain(moved.revision);
});

it('E-04 the answer cannot implement itself, but a subsequent edit in the same millisecond can', () => {
  const { svc, q, edit, current } = world();
  vi.spyOn(svc.store, 'now').mockReturnValue(1900000000000);
  const answer = svc.answerQuestion(WIKI, q, { answer: 'red' });
  const mark = (revision: string) =>
    svc.markAnswer(WIKI, q, {
      answerVersion: current().answerVersion!,
      outcome: 'carried_out',
      revisions: [revision],
    });
  expect(() => mark(answer.revision)).toThrow(/subsequent edit/);
  expect(mark(edit('red')).carryOut?.state).toBe('carried_out');
});

it('E-05 stale marks return the replacement answer, stale resets leave a new decision alone', async () => {
  const { svc, q, current } = world();
  const first = svc.answerQuestion(WIKI, q, { answer: 'red' });
  const version = current().answerVersion;
  svc.revert(WIKI, first.revision, OWNER);
  const blue = svc.answerQuestion(WIKI, q, { answer: 'blue' });
  const args = { action: 'mark', question: q, outcome: 'nothing_to_change', reason: 'already red' };
  const tools = toolsOf(svc);
  expect((await call(tools, 'wiki_open_questions', args)).isError).toBe(true);
  const conflict = await call(tools, 'wiki_open_questions', { ...args, answerVersion: version });
  expect(conflict.body).toMatchObject({
    error: { code: 'CONFLICT', current: { answer: 'blue', answerVersion: blue.revision } },
  });
  expect(current().carryOut?.state).toBe('to_carry_out');
  const mark = () =>
    svc.markAnswer(WIKI, q, {
      answerVersion: blue.revision,
      outcome: 'nothing_to_change',
      reason: 'already blue',
    });
  const decision = mark().carryOut!.decisionVersion!;
  svc.answerToCarryOut(WIKI, q, 'Check', decision);
  mark();
  expect(() => svc.answerToCarryOut(WIKI, q, 'Old request', decision)).toThrow(/changed/);
  expect(current().carryOut?.state).toBe('nothing_to_change');
});

it('E-19 a secondary target is rejected for marks, the citation pass and sweep resolutions even after undoing the revert', () => {
  const { svc, q, edit, m } = world();
  const answer = svc.answerQuestion(WIKI, q, { answer: 'red' });
  const u = edit('one'),
    v = edit('two');
  const group = svc.revertTogether(WIKI, [u, v], OWNER);
  const mark = () =>
    svc.markAnswer(WIKI, q, { answerVersion: answer.revision, outcome: 'carried_out', revisions: [u] });
  expect(() => mark()).toThrow(/reverted/);
  expect(new Answers(svc.store).cited(svc.wiki(WIKI).id)).toEqual([]);
  const sweep = new Sweeps(svc, WIKI);
  const finding = sweep.record({
    run: sweep.next({ cap: 2 }).run,
    entity: m,
    outcome: 'left',
    left: 'Check this',
  }).finding!;
  expect(() => svc.resolveFinding(WIKI, finding, 'Fixed', [u])).toThrow(/reverted/);
  svc.revert(WIKI, group.revision, OWNER);
  expect(() => mark()).toThrow(/reverted/);
});

it('E-23 / P-11 grouped evidence shows the revert and its overlap until reset, never on a replacement answer', async () => {
  const { svc, q, edit, current } = world();
  vi.spyOn(svc.store, 'now').mockReturnValue(1900000000000);
  const answer = svc.answerQuestion(WIKI, q, { answer: 'red' });
  const u = edit('one'),
    v = edit('two');
  const other = svc.edit(WIKI, OWNER, [{ op: 'create_entity', type: 'place', name: 'Ashar' }]).revision;
  const decision = svc.markAnswer(WIKI, q, {
    answerVersion: answer.revision,
    outcome: 'carried_out',
    revisions: [u, other],
  }).carryOut!.decisionVersion!;
  const group = svc.revertTogether(
    WIKI,
    [u, svc.edit(WIKI, OWNER, [{ op: 'create_entity', type: 'place', name: 'River' }]).revision],
    OWNER,
  );
  expect(group.revert?.questions).toHaveLength(1);
  const expected = {
    state: 'carried_out',
    warning: '1 of 2 cited revisions later reverted',
    reverted: [
      {
        revision: u,
        reverts: [{ revision: group.revision, questions: [group.revert!.questions[0]!.question] }],
      },
    ],
  };
  expect(current().carryOut).toMatchObject(expected);
  const history = await call(toolsOf(svc), 'wiki_open_questions', { state: 'answered' });
  expect(history.body).toMatchObject({ questions: [{ carryOut: expected }] });
  svc.answerToCarryOut(WIKI, q, 'Check the overlap', decision);
  expect(current().carryOut).toEqual({ state: 'to_carry_out' });
  expect(current().history?.[0]?.previous).toMatchObject(expected);
  expect(
    svc.questions(WIKI, { state: 'answered', limit: 50 }).questions.find((x) => x.question === q),
  ).toEqual(current());
  svc.markAnswer(WIKI, q, { answerVersion: answer.revision, outcome: 'carried_out', revisions: [v] });
  svc.revert(WIKI, v, OWNER);
  expect(current().carryOut?.warning).toBeDefined();
  svc.revert(WIKI, answer.revision, OWNER);
  svc.answerQuestion(WIKI, q, { answer: 'blue' });
  expect(current().carryOut).toEqual({ state: 'to_carry_out' });
  expect(current().history).toBeUndefined();
});
