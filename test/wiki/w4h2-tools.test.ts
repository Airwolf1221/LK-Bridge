/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON */
/**
 * W4h.2 (ADR 0147, amendment 1): the tools after the third round of agents, beside the names (w4h2-names).
 *
 * - FB-062: reverting the revision that asked a question withdraws it while open; reverting that revert reopens it; an
 *   answered question is kept; the once-only pass for questions reverted before W4h; open lists leave withdrawn out.
 * - FB-063: a person none of whose lives holds at the date has the last life's pronouns, marked; a life's facts listed.
 * - FB-065: search leaves out a deleted or merged entity's facts.
 * - FB-068: an end “before X” on an existing fact is read against its stored start.
 * - FB-069: order_names takes entity uids for a field that holds entities.
 */
import { describe, expect, it } from 'vitest';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { checkProse } from '../../src/wiki/checks/live.js';
import { entityPage, questionsTab, readDate } from '../../src/wiki/reader.js';
import { QUESTIONS_WITHDRAWN, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { AGENT, call, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

function world() {
  const w = importTypedWiki();
  const d = (text: string) => {
    const r = cleanTextDate(w.calendar(WIKI), text);
    if (!r) throw new Error(`no date: ${text}`);
    return r;
  };
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$isamu', type: 'character', name: 'Miyazaki Isamu', firstLife: '$isamu1' },
    { op: 'set_fact', subject: '$isamu1', property: 'born', value: { date: d('2A 1') } },
    { op: 'set_fact', subject: '$isamu1', property: 'died', value: { date: d('2A 50') } },
    { op: 'set_fact', ref: '$he', subject: '$isamu1', property: 'pronouns', value: { enum: 'he/him' } },
    { op: 'create_entity', ref: '$quiet', type: 'character', name: 'Quiet Ren', firstLife: '$quiet1' },
    { op: 'set_fact', subject: '$quiet1', property: 'born', value: { date: d('2A 1') } },
    { op: 'set_fact', subject: '$quiet1', property: 'died', value: { date: d('2A 50') } },
    { op: 'create_entity', ref: '$titania', type: 'character', name: 'Queen Titania', firstLife: '$t1' },
    { op: 'create_entity', ref: '$throne', type: 'place', name: 'Heavenly Throne of Cantha' },
    { op: 'create_entity', ref: '$tian', type: 'character', name: 'Tianming', firstLife: '$tian1' },
    {
      op: 'set_fact',
      ref: '$held',
      subject: '$throne',
      property: 'controlled_by',
      value: { entity: '$tian' },
      start: d('Malakh 41st, 2A 63598'),
    },
    {
      op: 'set_fact',
      ref: '$undated',
      subject: '$throne',
      property: 'sovereign',
      value: { entity: '$tian' },
    },
    { op: 'create_entity', ref: '$kd', type: 'place', name: 'Kayanid Dominion' },
    { op: 'create_entity', ref: '$sb1', type: 'character', name: 'Shirin-Banu', firstLife: '$sb1l' },
    { op: 'create_entity', ref: '$sb2', type: 'character', name: 'Shirin-Banu II', firstLife: '$sb2l' },
    { op: 'set_fact', subject: '$kd', property: 'sovereign', value: { entity: '$sb2' } },
    { op: 'set_fact', subject: '$kd', property: 'sovereign', value: { entity: '$sb1' } },
  ]).refs as Record<string, string>;
  return { w, r, d, tools: toolsOf(w) };
}

const openUids = async (tools: ReturnType<typeof toolsOf>) =>
  ((await call(tools, 'wiki_open_questions', {})).body.questions as { question: string }[]).map(
    (q) => q.question,
  );

describe('FB-062: reverting the revision that asked a question withdraws it', () => {
  it('withdraws an open question, leaves the open lists, stays in history, and a revert of the revert reopens it', async () => {
    const { w, r, tools } = world();
    const asked = await call(tools, 'wiki_ask', {
      question: 'Was 1A 6,177 early or late in Queen Titania’s reign?',
      about: [r.$titania!],
    });
    expect(asked.isError, asked.text).toBe(false);
    // The result promises no more than a revert does.
    expect(asked.body.revert).toMatch(
      /withdraws the question while it is open; once the owner has answered/u,
    );
    const q = w.questions(WIKI).questions[0]!.question;
    expect(await openUids(tools)).toContain(q);

    const reverted = await call(tools, 'wiki_revert', { revision: asked.body.revision });
    expect(reverted.isError, reverted.text).toBe(false);
    expect(reverted.body.questionsWithdrawn).toEqual([q]);
    expect(reverted.text).toMatch(new RegExp(`withdrew the question it asked \\(${q}\\)`, 'u'));
    // Off every open list: wiki_open_questions, the Questions page's (state open), the entity's.
    expect(await openUids(tools)).not.toContain(q);
    expect(w.questions(WIKI, { state: 'open' }).questions.map((x) => x.question)).not.toContain(q);
    const entity = await call(tools, 'wiki_entity', { entity: r.$titania!, asOf: '2A 1' });
    expect(JSON.stringify(entity.body.questions ?? [])).not.toContain(q);
    expect(JSON.stringify(questionsTab(w, WIKI, r.$titania!))).not.toContain(q);
    // In history, with the revision that withdrew it.
    const all = w.questions(WIKI, { state: 'all' }).questions.find((x) => x.question === q)!;
    expect(all.withdrawn).toEqual({ revision: reverted.body.revision, at: expect.any(Number) });
    // A withdrawn question takes no answer.
    expect(() => w.answerQuestion(WIKI, q, { answer: 'Early.' })).toThrow(/withdrawn by r_/u);

    const back = await call(tools, 'wiki_revert', { revision: reverted.body.revision });
    expect(back.isError, back.text).toBe(false);
    expect(await openUids(tools)).toContain(q);
    expect(w.questions(WIKI, { state: 'all' }).questions.find((x) => x.question === q)).not.toHaveProperty(
      'withdrawn',
    );
  });

  it('keeps a question the owner has answered, and says so', async () => {
    const { w, r, tools } = world();
    const asked = await call(tools, 'wiki_ask', { question: 'Did Tianming abdicate?', about: [r.$tian!] });
    const q = w.questions(WIKI).questions[0]!.question;
    w.answerQuestion(WIKI, q, { answer: 'Yes, in his old age.' });
    const reverted = await call(tools, 'wiki_revert', { revision: asked.body.revision });
    expect(reverted.isError, reverted.text).toBe(false);
    expect(reverted.body.questionsKept).toEqual([
      `${q} is not withdrawn: the owner has answered it, and the answer stands. A new question can correct it.`,
    ]);
    expect(reverted.body).not.toHaveProperty('questionsWithdrawn');
    const view = w.questions(WIKI, { state: 'all' }).questions.find((x) => x.question === q)!;
    expect(view.state).toBe('answered');
    expect(view).not.toHaveProperty('withdrawn');
  });

  it('the once-only pass withdraws a question reverted before W4h, by that revert, and only while the revert stands', async () => {
    const { w, r, tools } = world();
    const ask = async (question: string) => {
      const a = await call(tools, 'wiki_ask', { question, about: [r.$titania!] });
      const q = w.questions(WIKI, { state: 'all' }).questions.find((x) => x.text === question)!.question;
      return { revision: a.body.revision as string, q };
    };
    const one = await ask('Was Titania crowned in spring?');
    const two = await ask('Was Titania crowned at Duma?');
    const kept = await ask('Was Titania crowned twice?');
    const rev1 = w.revert(WIKI, one.revision, AGENT);
    const rev2 = w.revert(WIKI, two.revision, AGENT);
    // The second's revert was itself reverted: its question stands.
    w.revert(WIKI, rev2.revision, OWNER);
    // As a revert left them before W4h: no withdrawal recorded.
    w.db.prepare('DELETE FROM question_withdrawals').run();
    w.db
      .prepare(
        "DELETE FROM side_effects WHERE do_stmt LIKE '%question_withdrawals%' OR undo_stmt LIKE '%question_withdrawals%'",
      )
      .run();
    expect(await openUids(tools)).toEqual(expect.arrayContaining([one.q, two.q, kept.q]));

    const [report] = runUpgrades(w, [QUESTIONS_WITHDRAWN]);
    expect(report!.counts).toMatchObject({ checked: 3, withdrawn: 1, questions: [one.q] });
    expect(await openUids(tools)).not.toContain(one.q);
    expect(await openUids(tools)).toEqual(expect.arrayContaining([two.q, kept.q]));
    expect(
      w.questions(WIKI, { state: 'all' }).questions.find((x) => x.question === one.q)!.withdrawn,
    ).toEqual({
      revision: rev1.revision,
      at: expect.any(Number),
    });
    // Reverting that revert opens it again, as for a revert made after W4h.
    w.revert(WIKI, rev1.revision, OWNER);
    expect(await openUids(tools)).toContain(one.q);
    // Once only.
    expect(runUpgrades(w, [QUESTIONS_WITHDRAWN])).toEqual([]);
  });
});

describe('FB-063: a person whose lives have all ended has the last life’s pronouns', () => {
  it('wiki_entity: he/him from the last life, marked, with every fact of the life listed', async () => {
    const { r, tools, w } = world();
    const after = await call(tools, 'wiki_entity', { entity: r.$isamu!, asOf: '3A 1' });
    expect(after.isError, after.text).toBe(false);
    expect(after.body.pronouns).toBe('he/him');
    expect(after.body.pronounsFrom).toBe('last life');
    expect(after.body.pronounsLife).toBe(w.store.entity(r.$isamu1!).uid);
    const life = (
      after.body.lives as { facts: { property: string; truth: string; reason?: string }[] }[]
    )[0]!;
    const pronouns = life.facts.find((f) => f.property === 'pronouns')!;
    expect(pronouns.truth).toBe('false');
    expect(pronouns.reason).toBeTruthy();
    expect(life.facts.map((f) => f.property)).toEqual(expect.arrayContaining(['born', 'died', 'pronouns']));

    // In the life: its own, unmarked.
    const during = await call(tools, 'wiki_entity', { entity: r.$isamu!, asOf: '2A 20' });
    expect(during.body.pronouns).toBe('he/him');
    expect(during.body).not.toHaveProperty('pronounsFrom');
    // None recorded: still null.
    const quiet = await call(tools, 'wiki_entity', { entity: r.$quiet!, asOf: '3A 1' });
    expect(quiet.body.pronouns).toBeNull();
    expect(quiet.body).not.toHaveProperty('pronounsFrom');
  });

  it('the reader’s page follows the same rule', () => {
    const { w, r } = world();
    const page = entityPage(w, WIKI, w.store.entity(r.$isamu!).uid, readDate(w, WIKI, '3A 1'));
    expect(page.pronouns).toMatchObject({ value: 'he/him', subject: 'he', possessive: 'his' });
    const quiet = entityPage(w, WIKI, w.store.entity(r.$quiet!).uid, readDate(w, WIKI, '3A 1'));
    expect(quiet.pronouns).toMatchObject({ value: null, subject: 'they' });
  });
});

describe('FB-065: search never lists a deleted or merged entity’s facts as live', () => {
  it('leaves out the facts of an event merged into another and of a deleted one', async () => {
    const { w, tools } = world();
    const e = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$a', type: 'event', name: 'Shiori Adopts the Name Emine Takamori' },
      {
        op: 'create_entity',
        ref: '$b',
        type: 'event',
        name: 'Takamori Shiori adopts the name Emine Takamori',
      },
      { op: 'create_entity', ref: '$c', type: 'event', name: 'Shiori Levitates at Binbir' },
    ]).refs;
    const names = async () =>
      (
        (await call(tools, 'wiki_search', { text: 'Shiori', limit: 50 })).body.facts as { entity: string }[]
      ).map((f) => f.entity);
    expect(await names()).toEqual(expect.arrayContaining([e.$a, e.$b, e.$c]));
    w.edit(WIKI, AGENT, [
      { op: 'delete_entity', entity: e.$a!, redirect: e.$b! },
      { op: 'delete_entity', entity: e.$c! },
    ]);
    const after = await names();
    expect(after).toContain(e.$b);
    expect(after).not.toContain(e.$a);
    expect(after).not.toContain(e.$c);
    expect(w.search(WIKI, 'Shiori').facts.map((f) => f.subject)).not.toContain(e.$a);
  });
});

describe('FB-065: the prose check’s vocabulary leaves out a deleted entity’s facts', () => {
  it('a word only a deleted entity’s field held is no longer compared', () => {
    const { w } = world();
    const e = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$h', type: 'character', name: 'Hinano', firstLife: '$h1' },
      { op: 'set_fact', subject: '$h1', property: 'species', value: { text: 'Therian' } },
      { op: 'create_entity', ref: '$o', type: 'character', name: 'Okiku', firstLife: '$o1' },
      { op: 'set_fact', subject: '$o1', property: 'species', value: { text: 'Elven' } },
      { op: 'create_document', ref: '$d', entity: '$h', name: 'Biography' },
    ]).refs;
    const check = () => {
      const b = w.edit(WIKI, IMPORT, [
        {
          op: 'insert_block',
          ref: '$b',
          document: e.$d!,
          content: {
            type: 'paragraph',
            content: [
              { type: 'mention', entity: e.$h!, words: 'Hinano' },
              { type: 'text', text: ' is her Elven daughter.' },
            ],
          },
        },
      ]).refs.$b!;
      return checkProse(w.store, w.wiki(WIKI).id, [w.store.block(b).id]).found.map((f) => f.text);
    };
    expect(check()).toEqual([expect.stringMatching(/calls Hinano Elven, but Hinano’s race is Therian/u)]);
    // Okiku and her life deleted (as a merge or a delete leaves them): Elven names no field any more.
    w.db
      .prepare('UPDATE entities SET deleted = 1 WHERE uid IN (?, ?)')
      .run(w.store.entity(e.$o!).uid, w.store.entity(e.$o1!).uid);
    expect(check()).toEqual([]);
  });
});

describe('FB-068: an end “before X” on an existing fact is read against its stored start', () => {
  it('is accepted without the start, and refused only when the fact has none', async () => {
    const { w, r, tools } = world();
    const fact = w.store.fact(r.$held!).uid;
    const ok = await call(tools, 'wiki_set_facts', {
      entity: r.$throne!,
      facts: [{ fact, end: 'before Camue 9th, 2A 65586' }],
    });
    expect(ok.isError, ok.text).toBe(false);
    const stored = w.store.fact(fact);
    expect(stored.start_date).not.toBeNull();
    expect(stored.end_lo).toBeGreaterThanOrEqual(stored.start_lo);
    // The end is somewhere between the start and the date: possibly at a date between.
    const mid = await call(tools, 'wiki_entity', { entity: r.$throne!, asOf: '2A 64000' });
    // WRITE-1 (ADR 0164): the read tools show a fact with the moment of the read.
    const shown = `${fact}@${w.readMark()}`;
    expect((mid.body.facts as { fact: string; truth: string }[]).find((f) => f.fact === shown)!.truth).toBe(
      'possibly',
    );

    const refused = await call(tools, 'wiki_set_facts', {
      entity: r.$throne!,
      facts: [{ fact: w.store.fact(r.$undated!).uid, end: 'before Camue 9th, 2A 65586' }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/needs the start, and f_\w+ has none/u);
  });
});

describe('FB-069: order_names takes entity uids for a field that holds entities', () => {
  it('orders the Kayanid sovereigns by uid as by name; a uid not among its values is refused, listing them', async () => {
    const { w, r, tools } = world();
    const uid = (x: string) => w.store.entity(x).uid;
    const opened = await call(tools, 'wiki_revision', {
      action: 'open',
      summary: 'Kayanid sovereigns in order',
    });
    const ordered = await call(tools, 'wiki_revision', {
      action: 'add',
      revision: opened.body.revision,
      operations: [
        { op: 'order_names', entity: uid(r.$kd!), field: 'sovereign', names: [uid(r.$sb1!), uid(r.$sb2!)] },
      ],
    });
    expect(ordered.isError, ordered.text).toBe(false);
    const applied = await call(tools, 'wiki_revision', { action: 'apply', revision: opened.body.revision });
    expect(applied.isError, applied.text).toBe(false);
    const roles = w.db
      .prepare<[number], { role: string | null; value_entity: number }>(
        "SELECT role, value_entity FROM facts WHERE subject_id = ? AND property = 'sovereign' AND deleted = 0",
      )
      .all(w.store.entity(r.$kd!).id);
    const second = roles.find((x) => x.value_entity === w.store.entity(r.$sb2!).id)!;
    expect(second.role).toMatch(/^after:f_/u);

    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'order_names', entity: uid(r.$kd!), field: 'sovereign', names: [uid(r.$tian!), uid(r.$sb1!)] },
      ]),
    ).toThrow(/is not a sovereign of Kayanid Dominion[^]*Shirin-Banu e_/u);
  });
});
