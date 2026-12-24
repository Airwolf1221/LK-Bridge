/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * TOOL-6 (brief #339, audit findings T-7 and T-21): an answer is carried out only by a revision that has something to
 * do with what the question asks about, or with the agent's reason, shown to the owner; and the same question isn't
 * asked twice. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, call, toolsOf } from './w5a-tools.js';
import { IMAGE_BEFORE_W5A } from './w5a-world.js';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

function world() {
  const svc = checkedWiki(3);
  svc.store.defineType(svc.wiki(WIKI).id, 'image', IMAGE_BEFORE_W5A, true);
  const refs = svc.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$s', type: 'character', name: 'Soraya bint al-Noor', firstLife: '$sl' },
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tamsin of the Reeds' },
    { op: 'create_entity', ref: '$u', type: 'character', name: 'Ulrich Steinmann' },
    { op: 'create_entity', ref: '$i', type: 'image', name: 'Soraya at the Well', distinct: true },
    { op: 'set_fact', subject: '$i', property: 'authority', value: { enum: 'unreviewed' } },
    { op: 'set_fact', subject: '$i', property: 'depicts', value: { entity: '$s' } },
    { op: 'create_entity', ref: '$e', type: 'event', name: 'Crossing of the Ford' },
    { op: 'set_fact', subject: '$e', property: 'participant', value: { entity: '$s' } },
    { op: 'create_document', ref: '$d', entity: '$t', name: 'Notes' },
    { op: 'insert_block', ref: '$b', document: '$d', content: para('the reeds stand high in spring.') },
  ]).refs as Record<string, string>;
  let n = 0;
  /** Opens a question (with fresh words each time) about the items, and has the owner answer it. */
  const answered = (items: string[], o: { point?: string } = {}) => {
    const q = svc.edit(WIKI, AGENT, [
      {
        op: 'open_question',
        ref: '$q',
        text: `Is this account right, number ${++n}?`,
        ...(items.length ? { items } : {}),
        ...(o.point ? { point: o.point } : {}),
      },
    ]).refs.$q!;
    svc.answerQuestion(WIKI, q, { answer: 'Yes.' });
    return q;
  };
  return { svc, tools: toolsOf(svc), refs, answered };
}

const versionOf = (svc: WikiService, q: string) =>
  svc.questions(WIKI, { state: 'all', uid: q }).questions[0]!.answerVersion!;
const mark = (svc: WikiService, q: string, revisions: string[], reason?: string) =>
  svc.markAnswer(WIKI, q, {
    answerVersion: versionOf(svc, q),
    outcome: 'carried_out',
    revisions,
    ...(reason ? { reason } : {}),
  }).carryOut!;
const refusal = (f: () => unknown): WikiError => {
  try {
    f();
  } catch (e) {
    if (e instanceof WikiError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('TOOL-6 carrying out an answer', () => {
  it('TOOL-6 an unrelated edit can’t carry out an answer', async () => {
    const { svc, tools, refs, answered } = world();
    const q = answered([refs.$s!]);
    const place = svc.edit(WIKI, AGENT, [{ op: 'create_entity', type: 'place', name: 'Reedwater' }]).revision;
    const e = refusal(() => mark(svc, q, [place]));
    expect(e.code).toBe('INVALID');
    expect(e.message).toContain('Soraya bint al-Noor');
    expect(e.message).toMatch(/send the same call again with a reason/);
    expect(e.details).toMatchObject({ question: q, about: ['Soraya bint al-Noor'], revisions: [place] });
    // Nothing was recorded: the answer is still in the queue.
    expect(svc.questions(WIKI, { state: 'to_carry_out' }).questions.map((x) => x.question)).toContain(q);
    // Through the tool too.
    const t = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q,
      answerVersion: versionOf(svc, q),
      outcome: 'carried_out',
      revisions: [place],
    });
    expect(t.isError).toBe(true);
    expect(t.text).toContain('Soraya bint al-Noor');
  });

  it('TOOL-6 with a reason an unrelated edit carries out an answer, visibly', async () => {
    const { svc, tools, refs, answered } = world();
    const q = answered([refs.$s!]);
    const place = svc.edit(WIKI, AGENT, [{ op: 'create_entity', type: 'place', name: 'Reedwater' }]).revision;
    const reason = 'Her birthplace was the thing to record, and it is a new place.';
    const t = await call(tools, 'wiki_open_questions', {
      action: 'mark',
      question: q,
      answerVersion: versionOf(svc, q),
      outcome: 'carried_out',
      revisions: [place],
      reason,
    });
    expect(t.isError, t.text).toBe(false);
    expect(t.body.question.carryOut).toMatchObject({
      state: 'carried_out',
      revisions: [place],
      elsewhere: true,
      reason,
    });
    // The owner sees it on the Questions page's list, and can set it back.
    const shown = svc.questions(WIKI, { state: 'answered', uid: q }).questions[0]!.carryOut!;
    expect(shown).toMatchObject({ elsewhere: true, reason });
    svc.answerToCarryOut(WIKI, q, 'Not the right place.', shown.decisionVersion!);
    expect(svc.questions(WIKI, { state: 'answered', uid: q }).questions[0]!.carryOut).toEqual({
      state: 'to_carry_out',
    });
    // A related revision is recorded with no “elsewhere”, whatever reason comes with it.
    const fix = svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: refs.$s!, property: 'name', value: { text: 'Soraya of Reedwater' } },
    ]).revision;
    const related = mark(svc, q, [place, fix], 'Not needed.');
    expect(related).toMatchObject({ state: 'carried_out', revisions: [place, fix] });
    expect(related.elsewhere).toBeUndefined();
    expect(related.reason).toBeUndefined();
  });

  it('TOOL-6 a question that lists nothing needs no relation', () => {
    const { svc, answered } = world();
    const q = answered([]);
    const place = svc.edit(WIKI, AGENT, [{ op: 'create_entity', type: 'place', name: 'Reedwater' }]).revision;
    expect(mark(svc, q, [place])).toMatchObject({ state: 'carried_out', revisions: [place] });
  });

  it('TOOL-6 each way of carrying out an answer is accepted', () => {
    const { svc, refs, answered } = world();
    const ok = (name: string, q: string, revision: string) => {
      const o = mark(svc, q, [revision]);
      expect(o.state, name).toBe('carried_out');
      expect(o.elsewhere, name).toBeUndefined();
    };
    const soraya = refs.$s!;
    const tamsin = refs.$t!;
    const ulrich = refs.$u!;

    // It changed a listed page.
    let q = answered([soraya]);
    ok(
      'a listed page',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: soraya, property: 'name', value: { text: 'Soraya' } },
      ]).revision,
    );
    // One of its lives.
    q = answered([soraya]);
    ok(
      'one of its lives',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'create_entity', type: 'incarnation', name: 'Soraya Reborn', person: soraya },
      ]).revision,
    );
    // Its person.
    q = answered([refs.$sl!]);
    ok(
      'its person',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: soraya, property: 'name', value: { text: 'Soraya the Elder' } },
      ]).revision,
    );
    // A fact it lists, on a page it doesn't list.
    const fact = svc.db
      .prepare<[string], { uid: string }>(
        `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE e.uid = ? AND f.property = 'depicts' AND f.deleted = 0`,
      )
      .get(refs.$i!)!.uid;
    q = answered([fact]);
    ok(
      'a listed fact',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'retract_fact', fact },
        { op: 'set_fact', subject: refs.$i!, property: 'depicts', value: { entity: soraya } },
      ]).revision,
    );
    // A passage it lists, on a page it doesn't list.
    q = answered([refs.$b!]);
    ok(
      'a listed passage',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'edit_block', block: refs.$b!, content: para('the reeds stand high in summer.') },
      ]).revision,
    );
    // A document belonging to a listed page.
    q = answered([tamsin]);
    ok(
      'a document of a listed page',
      q,
      svc.edit(WIKI, AGENT, [{ op: 'create_document', entity: tamsin, name: 'Songs' }]).revision,
    );
    // A point belonging to one: made, then narrowed, then settled.
    q = answered([ulrich]);
    const pointMade = svc.edit(WIKI, AGENT, [
      { op: 'record_point', ref: '$p', entity: ulrich, text: 'Whom did Ulrich serve?' },
    ]);
    ok('a point made on a listed page', q, pointMade.revision);
    const point = pointMade.refs.$p!;
    q = answered([], { point });
    ok(
      'a point narrowed',
      q,
      svc.edit(WIKI, AGENT, [{ op: 'narrow_point', point, items: [], text: 'Did Ulrich serve the Duke?' }])
        .revision,
    );
    q = answered([], { point });
    ok(
      'a point settled',
      q,
      svc.edit(WIKI, AGENT, [{ op: 'settle_point', point, settlement: 'He served the Duke.' }]).revision,
    );

    // It wrote a fact whose value is a listed page: an event between the pages it lists.
    q = answered([soraya, tamsin]);
    ok(
      'an event between listed pages',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$m', type: 'event', name: 'Meeting at the Reeds' },
        { op: 'set_fact', subject: '$m', property: 'participant', value: { entity: soraya } },
        { op: 'set_fact', subject: '$m', property: 'participant', value: { entity: tamsin } },
      ]).revision,
    );
    // A fact elsewhere whose value is a listed page.
    q = answered([ulrich]);
    ok(
      'a fact whose value is a listed page',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$h', type: 'place', name: 'Steinmark' },
        { op: 'set_fact', subject: '$h', property: 'controlled_by', value: { entity: ulrich } },
      ]).revision,
    );
    // A record that depicts one: retitling an image of a listed person.
    q = answered([soraya]);
    ok(
      'retitling an image that depicts one',
      q,
      svc.edit(WIKI, AGENT, [{ op: 'rename_entity', entity: refs.$i!, name: 'Soraya by the Well' }]).revision,
    );
    // A record that takes part with one: an event she takes part in.
    q = answered([soraya]);
    ok(
      'an event a listed page takes part in',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'rename_entity', entity: refs.$e!, name: 'Crossing of the Old Ford', correction: true },
      ]).revision,
    );
    // It wrote prose that mentions one: a new page that names a listed one.
    q = answered([tamsin]);
    ok(
      'a new page that names one',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$w', type: 'place', name: 'Reedwater' },
        { op: 'create_document', ref: '$wd', entity: '$w', name: 'Overview' },
        {
          op: 'insert_block',
          document: '$wd',
          content: {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'the village where ' },
              { type: 'mention', entity: tamsin, words: 'Tamsin of the Reeds' },
              { type: 'text', text: ' was raised.' },
            ],
          },
        },
      ]).revision,
    );
    // A listed page merged into something it changed (and the merge itself), redirects followed both ways.
    const dup = svc.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$x', type: 'character', name: 'Tamsin Reedborn' },
    ]).refs.$x!;
    q = answered([dup]);
    const merged = svc.edit(WIKI, AGENT, [{ op: 'merge_entities', from: dup, into: tamsin }]).revision;
    ok('the merge of a listed page', q, merged);
    q = answered([tamsin]);
    const dup2 = svc.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$x', type: 'character', name: 'Tamsin of Reedwater' },
    ]).refs.$x!;
    ok(
      'a page merged into a listed one',
      q,
      svc.edit(WIKI, AGENT, [{ op: 'merge_entities', from: dup2, into: tamsin }]).revision,
    );

    // It names the question's uid: in its summary, a fact's note, or a point.
    q = answered([soraya]);
    ok(
      'the uid in its summary',
      q,
      svc.edit(WIKI, { ...AGENT, summary: `As the owner said (${q})` }, [
        { op: 'create_entity', type: 'place', name: 'Khayal' },
      ]).revision,
    );
    q = answered([soraya]);
    ok(
      'the uid in a fact’s note',
      q,
      svc.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$k', type: 'place', name: 'Rangawa' },
        { op: 'set_fact', subject: '$k', property: 'name', value: { text: 'Rangawa' }, note: `See ${q}.` },
      ]).revision,
    );
    q = answered([soraya]);
    ok(
      'the uid in a point',
      q,
      svc.edit(WIKI, AGENT, [{ op: 'record_point', entity: ulrich, text: `Was it the Margrave (${q})?` }])
        .revision,
    );
  });
});

describe('TOOL-6 asking', () => {
  it('TOOL-6 the same question isn’t asked twice', async () => {
    const { svc, tools, refs } = world();
    const soraya = refs.$s!;
    const ask = (question: string, about: string[], context?: string) =>
      call(tools, 'wiki_ask', { question, about, ...(context ? { context } : {}) });
    const first = await ask('Was Soraya born Rangawan or Khayali?', [soraya], 'Her page gives both.');
    expect(first.isError, first.text).toBe(false);
    const q = first.body.created.$q as string;
    // Open: the same words, whatever their case, spacing and punctuation, about the same pages.
    const again = await ask('  was soraya born   Rangawan, or Khayali ', [soraya]);
    expect(again.isError).toBe(true);
    expect(again.text).toContain(q);
    expect(again.text).toMatch(/already open/);
    // About her first life rather than her page: another page.
    expect((await ask('Was Soraya born Rangawan or Khayali?', [refs.$sl!])).isError).toBe(false);
    expect(svc.questions(WIKI, { state: 'open' }).total).toBe(2);
    // Different pages: a different question.
    expect((await ask('Was Soraya born Rangawan or Khayali?', [soraya, refs.$t!])).isError).toBe(false);
    // Through a revision as well.
    expect(
      refusal(() =>
        svc.edit(WIKI, AGENT, [
          { op: 'open_question', text: 'Was Soraya born Rangawan or Khayali?', items: [soraya] },
        ]),
      ).details,
    ).toMatchObject({ question: q, state: 'open' });

    // Answered: refused with the answer, unless the context says what has changed since.
    svc.answerQuestion(WIKI, q, { answer: 'Rangawan by birth.' });
    const answered = await ask('Was Soraya born Rangawan or Khayali?', [soraya], 'her page gives both');
    expect(answered.isError, answered.text).toBe(true);
    const asked = await ask('Was Soraya born Rangawan or Khayali?', [soraya]);
    expect(asked.isError).toBe(true);
    expect(asked.text).toContain('Rangawan by birth.');
    expect(asked.text).toContain(q);
    const changed = await ask(
      'Was Soraya born Rangawan or Khayali?',
      [soraya],
      'Her mother’s page now says she was Khayali.',
    );
    expect(changed.isError, changed.text).toBe(false);
  });
});
