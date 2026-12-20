/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W5b.3 (ADR 0144): answers carried out. An answered question is to carry out until an agent records it carried out
 * (with the revisions that did it) or nothing to change (with the reason); the owner sets any back. The queue lists the
 * answers still to carry out, oldest first, optionally only those answered before a time. A once-only pass marks the
 * answers a later revision already cites. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { ANSWERS_CARRIED_OUT, runUpgrades } from '../../src/wiki/upgrades.js';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, call, toolsOf } from './w5a-tools.js';

function world() {
  const svc = checkedWiki(3);
  const r = svc.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tamsin of the Reeds' },
    { op: 'create_entity', ref: '$u', type: 'character', name: 'Ulrich Steinmann' },
    { op: 'open_question', ref: '$q1', text: 'Was Soraya born Rangawan or Khayali?', items: ['$s'] },
    { op: 'open_question', ref: '$q2', text: 'Is Tamsin a reed-witch?', items: ['$t'] },
    { op: 'open_question', ref: '$q3', text: 'Did Ulrich serve the Margrave?', items: ['$u'] },
  ]);
  const refs = r.refs as Record<string, string>;
  return {
    svc,
    tools: toolsOf(svc),
    soraya: refs.$s!,
    tamsin: refs.$t!,
    ulrich: refs.$u!,
    q1: refs.$q1!,
    q2: refs.$q2!,
    q3: refs.$q3!,
  };
}

const queue = (svc: WikiService, answeredBefore?: number) =>
  svc
    .questions(WIKI, { state: 'to_carry_out', ...(answeredBefore !== undefined ? { answeredBefore } : {}) })
    .questions.map((q) => q.question);
const one = (svc: WikiService, q: string) => svc.questions(WIKI, { state: 'all', uid: q }).questions[0]!;

describe('answers carried out', () => {
  it('the queue lists answers not yet carried out, oldest first, and only those before a time when asked', async () => {
    const { svc, tools, q1, q2, q3 } = world();
    // Answered out of order: q2, then q3, then q1.
    svc.answerQuestion(WIKI, q2, { answer: 'Yes, trained by her grandmother.' });
    svc.answerQuestion(WIKI, q3, { answer: 'No; he served the Duke.' });
    const cut = svc.store.now();
    svc.answerQuestion(WIKI, q1, { answer: 'Rangawan by birth.' });
    expect(queue(svc)).toEqual([q2, q3, q1]);
    expect(queue(svc, cut)).toEqual([q2, q3]);
    expect(one(svc, q2).carryOut).toEqual({ state: 'to_carry_out' });
    // Open questions are no answers: none of them is in the queue.
    expect(svc.questions(WIKI, { state: 'open' }).total).toBe(0);
    const r = await call(tools, 'wiki_open_questions', {
      state: 'to_carry_out',
      answeredBefore: new Date(cut).toISOString(),
    });
    expect(r.isError).toBe(false);
    expect((r.body.questions as { question: string }[]).map((q) => q.question)).toEqual([q2, q3]);
    expect(r.body.note).toMatch(/citing the question in each revision, then mark it/);
    const filtered = await call(tools, 'wiki_open_questions', {
      state: 'answered',
      text: 'grandmother',
      carryOut: 'to_carry_out',
      sort: 'asked',
      direction: 'asc',
    });
    expect(filtered.body).toMatchObject({ total: 1, questions: [{ question: q2 }] });
    const bad = await call(tools, 'wiki_open_questions', { state: 'to_carry_out', answeredBefore: 'soon' });
    expect(bad.isError).toBe(true);
  });

  it('carried out with the revisions that did it; nothing to change with a reason', async () => {
    const { svc, tools, q1, q2, q3, soraya } = world();
    svc.answerQuestion(WIKI, q1, { answer: 'Rangawan by birth.' });
    svc.answerQuestion(WIKI, q2, { answer: 'Yes.' });
    // q3 not answered: nothing to carry out.
    const notYet = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q3,
      answerVersion: 'missing',
      outcome: 'nothing_to_change',
      reason: 'x',
    });
    expect(notYet.isError).toBe(true);
    expect(notYet.text).toMatch(/not answered yet/);
    const fix = svc.edit(WIKI, { ...AGENT, summary: `Soraya born Rangawan (${q1})` }, [
      { op: 'set_fact', subject: soraya, property: 'name', value: { text: 'Soraya of the Rangawan' } },
    ]);
    // carried_out needs revisions; nothing_to_change needs a reason.
    expect(
      (
        await call(tools, 'wiki_open_questions', {
          action: 'mark',
          question: q1,
          answerVersion: one(svc, q1).answerVersion!,
          outcome: 'carried_out',
        })
      ).text,
    ).toMatch(/takes the applied revisions/);
    expect(
      (
        await call(tools, 'wiki_open_questions', {
          action: 'mark',
          question: q2,
          answerVersion: one(svc, q2).answerVersion!,
          outcome: 'nothing_to_change',
        })
      ).text,
    ).toMatch(/takes a reason/);
    const m = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q1,
      answerVersion: one(svc, q1).answerVersion!,
      outcome: 'carried_out',
      revisions: [fix.revision],
    });
    expect(m.isError).toBe(false);
    expect(m.body.question.carryOut).toMatchObject({
      state: 'carried_out',
      revisions: [fix.revision],
      by: AGENT.author,
    });
    const n = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q2,
      answerVersion: one(svc, q2).answerVersion!,
      outcome: 'nothing_to_change',
      reason: 'Her page already calls her a reed-witch.',
    });
    expect(n.body.question.carryOut).toMatchObject({
      state: 'nothing_to_change',
      reason: 'Her page already calls her a reed-witch.',
    });
    expect(queue(svc)).toEqual([]);
    // Marked once: marking again is refused until the owner sets it back.
    const again = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q2,
      answerVersion: one(svc, q2).answerVersion!,
      outcome: 'nothing_to_change',
      reason: 'again',
    });
    expect(again.text).toMatch(/already recorded/);
    // A reverted revision carries nothing out.
    const reset = svc.answerToCarryOut(
      WIKI,
      q1,
      'Check the source again.',
      one(svc, q1).carryOut?.decisionVersion ?? 'old',
    );
    expect(reset.history?.[0]?.previous.revisions).toContain(fix.revision);
    svc.revert(WIKI, fix.revision, { author: 'owner' });
    const reverted = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q1,
      answerVersion: one(svc, q1).answerVersion!,
      outcome: 'carried_out',
      revisions: [fix.revision],
    });
    expect(reverted.text).toMatch(/has been reverted/);
  });

  it('a revision applied before the answer is refused', () => {
    const { svc, q1, soraya } = world();
    const early = svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: soraya, property: 'name', value: { text: 'Soraya the Elder' } },
    ]);
    svc.answerQuestion(WIKI, q1, { answer: 'Rangawan by birth.' });
    expect(() =>
      svc.markAnswer(WIKI, q1, {
        answerVersion: one(svc, q1).answerVersion!,
        outcome: 'carried_out',
        revisions: [early.revision],
        author: 'mcp:a',
      }),
    ).toThrow(/applied before/);
  });

  it('the owner sets one back to carry out, and an answer given again is to carry out again', () => {
    const { svc, q1 } = world();
    const a = svc.answerQuestion(WIKI, q1, { answer: 'Rangawan by birth.' });
    svc.markAnswer(WIKI, q1, {
      answerVersion: one(svc, q1).answerVersion!,
      outcome: 'nothing_to_change',
      reason: 'Canon says so.',
      author: 'mcp:a',
    });
    expect(queue(svc)).toEqual([]);
    const back = svc.answerToCarryOut(
      WIKI,
      q1,
      'Check the source again.',
      one(svc, q1).carryOut?.decisionVersion ?? 'old',
    );
    expect(back.carryOut).toEqual({ state: 'to_carry_out' });
    expect(queue(svc)).toEqual([q1]);
    expect(() =>
      svc.answerToCarryOut(
        WIKI,
        q1,
        'Check the source again.',
        one(svc, q1).carryOut?.decisionVersion ?? 'old',
      ),
    ).toThrow(/nothing to set back/);
    // Marked, then the answer reverted and given again: the new answer is to carry out.
    svc.markAnswer(WIKI, q1, {
      answerVersion: one(svc, q1).answerVersion!,
      outcome: 'nothing_to_change',
      reason: 'Canon says so.',
      author: 'mcp:a',
    });
    svc.revert(WIKI, a.revision, { author: 'owner' });
    expect(one(svc, q1).state).toBe('open');
    svc.answerQuestion(WIKI, q1, { answer: 'Khayali, after all.' });
    expect(queue(svc)).toEqual([q1]);
  });

  it('the pass marks an answer a later revision cites, and leaves one that none cites', () => {
    const { svc, q1, q2, q3, soraya, tamsin, ulrich } = world();
    svc.answerQuestion(WIKI, q1, { answer: 'Rangawan by birth.' });
    svc.answerQuestion(WIKI, q2, { answer: 'Yes.' });
    svc.answerQuestion(WIKI, q3, { answer: 'No; the Duke.' });
    // q1: cited in the summary of a revision touching Soraya.
    const r1 = svc.edit(WIKI, { ...AGENT, summary: `Carry out ${q1}: born Rangawan` }, [
      { op: 'set_fact', subject: soraya, property: 'name', value: { text: 'Soraya Rangawan' } },
    ]);
    // q2: cited in a fact's note, on Tamsin.
    const r2 = svc.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        subject: tamsin,
        property: 'name',
        value: { text: 'Tamsin the Reed-witch' },
        note: `As the owner answered (${q2}).`,
      },
    ]);
    // q3: cited, but by a revision that touches only someone else; and a revision on Ulrich that cites nothing.
    svc.edit(WIKI, { ...AGENT, summary: `See ${q3}` }, [
      { op: 'set_fact', subject: soraya, property: 'name', value: { text: 'Soraya of the Reeds' } },
    ]);
    svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: ulrich, property: 'name', value: { text: 'Ulrich of Stein' } },
    ]);
    // As stored before W5b.3: nothing recorded yet.
    svc.db.prepare('DELETE FROM answer_outcome_revisions').run();
    svc.db.prepare('DELETE FROM answer_outcomes').run();
    const [r] = runUpgrades(svc, [ANSWERS_CARRIED_OUT]);
    expect(r).toMatchObject({
      name: 'w5b3-answers-carried-out-2',
      counts: { wikis: 1, carriedOut: 2, revisions: 2, toDo: 1, ms: expect.any(Number) as unknown },
    });
    expect(one(svc, q1).carryOut).toMatchObject({ state: 'carried_out', revisions: [r1.revision] });
    expect(one(svc, q2).carryOut).toMatchObject({ state: 'carried_out', revisions: [r2.revision] });
    expect(queue(svc)).toEqual([q3]);
    expect(runUpgrades(svc, [ANSWERS_CARRIED_OUT])).toEqual([]);
  });

  it('the guide tells the nightly sweep to work the answers first, and to look before asking', () => {
    const nightly = WIKI_GUIDE.nightly!;
    expect(nightly.length).toBeLessThan(1600);
    expect(nightly).toMatch(/to_carry_out/);
    expect(nightly).toMatch(/answeredBefore/);
    const findings = WIKI_GUIDE.findings!;
    expect(findings.length).toBeLessThan(1600);
    expect(findings).toMatch(/to_carry_out/);
    expect(findings).toMatch(/before (asking|you ask)/i);
  });
});
