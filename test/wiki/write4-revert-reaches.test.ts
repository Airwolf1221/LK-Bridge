/**
 * WRITE-4 (issue #302, ADR 0169): Revert puts back everything it can, and says in plain words what it couldn't.
 *
 * 1. Rulings and contests: settling and opening a contest go through the journal; reverting an answer withdraws the
 *    ruling it became (kept, never cited again, shown as withdrawn, holding nothing up), and reverting that revert
 *    restores it.
 * 2. An old value that no longer fits today's rules leaves that fact, asking, and the rest goes back.
 * 3. Putting an earlier passage back from a revert's question shows the passage as it is now, and refuses if it has
 *    changed since the question was shown.
 * 4. A revert of a revert is not refused for a problem the state it restores already had.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { checkedWiki, freshWiki, importTypedWiki, WIKI } from './helpers.js';

/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers */

const OWNER = { author: 'owner' };
const AGENT = { author: 'mcp:Claude desktop/writer' };
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

const contestState = (w: WikiService, uid: string) =>
  w.db.prepare<[string], { state: string }>('SELECT state FROM contests WHERE uid = ?').get(uid)!.state;

/** A character with two competing dates of birth, in a contest the agent opened. */
function contested(w: WikiService) {
  const r = w.edit(WIKI, OWNER, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana', firstLife: '$l' },
    { op: 'set_fact', ref: '$a', subject: '$l', property: 'species', value: { text: 'Human' } },
    { op: 'set_fact', ref: '$b', subject: '$l', property: 'species', value: { text: 'Faerie' } },
  ]).refs as Record<'$m' | '$l' | '$a' | '$b', string>;
  const opened = w.edit(WIKI, AGENT, [
    { op: 'open_contest', ref: '$c', subject: r.$l, property: 'species', facts: [r.$a, r.$b] },
  ]);
  return { ...r, $c: (opened.refs as { $c: string }).$c, opened: opened.revision };
}

describe('WRITE-4 1. contests go through the journal', () => {
  it('WRITE-4 reverting a settlement opens the contest again, and says so', () => {
    const w = freshWiki(11);
    const r = contested(w);
    const settled = w.edit(WIKI, OWNER, [{ op: 'settle_contest', contest: r.$c }]);
    expect(contestState(w, r.$c)).toBe('settled');
    const back = w.revert(WIKI, settled.revision, OWNER);
    expect(contestState(w, r.$c)).toBe('open');
    expect(back.revert!.contests).toEqual([{ contest: r.$c, state: 'open' }]);
    const words = w.revertInWords(back)!;
    expect(words).not.toMatch(/nothing needed putting back/);
    expect(words).toContain(`opened the contest ${r.$c} again`);
  });

  it('WRITE-4 reverting the opening of a contest settles it, with its facts taken out, and says so', () => {
    const w = freshWiki(12);
    const r = contested(w);
    const back = w.revert(WIKI, r.opened, OWNER);
    expect(contestState(w, r.$c)).toBe('settled');
    for (const f of [r.$a, r.$b]) expect(w.store.factState(w.store.fact(f)).contest).toBeNull();
    expect(back.revert!.contests).toEqual([{ contest: r.$c, state: 'settled' }]);
    expect(w.revertInWords(back)).toContain(`settled the contest ${r.$c}, which it opened`);
    // Reverting the revert opens it again, with its facts.
    const again = w.revert(WIKI, back.revision, OWNER);
    expect(contestState(w, r.$c)).toBe('open');
    expect(again.revert!.contests).toEqual([{ contest: r.$c, state: 'open' }]);
  });
});

/** A question about Mehrana, answered by the owner as a ruling. */
function answered(w: WikiService, answer = 'Blue', type = 'character') {
  const r = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$m', type, name: 'Mehrana' }]).refs as {
    $m: string;
  };
  const asked = w.edit(WIKI, AGENT, [
    { op: 'open_question', ref: '$q', text: 'What colour were Mehrana’s eyes?', items: [r.$m] },
  ]).refs as { $q: string };
  const a = w.answerQuestion(WIKI, asked.$q, { answer, ruling: { summary: `Her eyes were ${answer}` } });
  return { m: r.$m, q: asked.$q, answer: a.revision, ruling: a.ruling! };
}

describe('WRITE-4 1. reverting an answer withdraws its ruling', () => {
  it('WRITE-4 the ruling is withdrawn and kept, with when and by which revision, and the question reopens', () => {
    const w = freshWiki(13);
    const x = answered(w);
    const back = w.revert(WIKI, x.answer, OWNER);
    expect(w.store.question(x.q).state).toBe('open');
    expect(w.store.rulingWithdrawal(x.ruling)).toEqual({ revision: back.revision, at: expect.any(Number) });
    expect(back.revert!.rulings).toEqual([
      { ruling: x.ruling, summary: 'Her eyes were Blue', restingOnIt: [] },
    ]);
    expect(w.revertInWords(back)).toContain(`withdrew the ruling ${x.ruling} (“Her eyes were Blue”)`);
    // Kept: still there, with its words.
    expect(w.db.prepare('SELECT words FROM rulings WHERE uid = ?').get(x.ruling)).toEqual({ words: 'Blue' });
  });

  it('WRITE-4 a withdrawn ruling is refused as a citation', () => {
    const w = freshWiki(14);
    const x = answered(w);
    w.revert(WIKI, x.answer, OWNER);
    expect(() =>
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          subject: x.m,
          property: 'divinity',
          value: { text: 'Blue-eyed' },
          rulings: [x.ruling],
        },
      ]),
    ).toThrow(new RegExp(`Ruling ${x.ruling} was withdrawn by r_\\w+ .*it can't be cited`));
  });

  it('WRITE-4 what already rests on it stays, and is listed', () => {
    const w = freshWiki(15);
    const x = answered(w);
    const f = (
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          ref: '$f',
          subject: x.m,
          property: 'divinity',
          value: { text: 'Blue-eyed' },
          rulings: [x.ruling],
        },
      ]).refs as { $f: string }
    ).$f;
    const back = w.revert(WIKI, x.answer, OWNER);
    expect(back.revert!.rulings![0]!.restingOnIt).toEqual([f]);
    expect(w.revertInWords(back)).toContain(`${f} still cites it, and stays for you to look at`);
    // It still cites the ruling, and an edit of its other parts is not refused for it.
    expect(w.store.factState(w.store.fact(f)).rulings).toEqual([x.ruling]);
    w.edit(WIKI, OWNER, [{ op: 'set_fact', fact: f, note: 'As the owner first said.' }]);
    // Why it stands says the ruling was withdrawn.
    expect(w.why(f).rulings[0]).toMatchObject({
      uid: x.ruling,
      withdrawn: { by: back.revision, note: expect.stringMatching(/never cited again/) },
    });
  });

  it('WRITE-4 a withdrawn ruling is refused when settling an unresolved point', () => {
    const w = freshWiki(19);
    const x = answered(w);
    w.revert(WIKI, x.answer, OWNER);
    const p = (
      w.edit(WIKI, OWNER, [
        { op: 'record_point', ref: '$p', entity: x.m, text: 'What colour were her eyes?' },
      ]).refs as { $p: string }
    ).$p;
    expect(() =>
      w.edit(WIKI, OWNER, [{ op: 'settle_point', point: p, settlement: 'Blue.', ruling: x.ruling }]),
    ).toThrow(new RegExp(`Ruling ${x.ruling} was withdrawn by r_\\w+ .*it can't be cited`));
  });

  it('WRITE-4 a withdrawn ruling is refused when answering a question', () => {
    const w = freshWiki(20);
    const x = answered(w);
    w.revert(WIKI, x.answer, OWNER);
    expect(() =>
      w.edit(WIKI, OWNER, [{ op: 'answer_question', question: x.q, answer: 'Blue.', ruling: x.ruling }]),
    ).toThrow(new RegExp(`Ruling ${x.ruling} was withdrawn by r_\\w+ .*it can't be cited`));
  });

  it('WRITE-4 is shown as withdrawn, and no longer holds up deleting a page in its scope', () => {
    const w = freshWiki(16);
    const x = answered(w, 'Blue', 'place');
    expect(() => w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: x.m }])).toThrow(/1 ruling/);
    const back = w.revert(WIKI, x.answer, OWNER);
    expect(w.rulingsAbout(WIKI, [x.m]).rulings).toEqual([
      expect.objectContaining({
        ruling: x.ruling,
        withdrawn: expect.objectContaining({ by: back.revision }),
      }),
    ]);
    // Answered again, in words only: nothing but the withdrawn ruling names the page now.
    w.answerQuestion(WIKI, x.q, { answer: 'Nobody knows.' });
    w.edit(WIKI, OWNER, [{ op: 'delete_entity', entity: x.m }]);
    expect(w.store.entity(x.m).deleted).toBe(1);
  });

  it('WRITE-4 reverting the revert restores it', () => {
    const w = freshWiki(17);
    const x = answered(w);
    const back = w.revert(WIKI, x.answer, OWNER);
    w.revert(WIKI, back.revision, OWNER);
    expect(w.store.rulingWithdrawal(x.ruling)).toBeNull();
    expect(w.store.question(x.q).state).toBe('answered');
    expect(w.rulingsAbout(WIKI, [x.m]).rulings[0]).not.toHaveProperty('withdrawn');
    w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        subject: x.m,
        property: 'divinity',
        value: { text: 'Blue-eyed' },
        rulings: [x.ruling],
      },
    ]);
  });

  it('WRITE-4 answering “blue”, reverting, then answering “green” leaves the second ruling standing alone', () => {
    const w = freshWiki(18);
    const x = answered(w, 'Blue');
    w.revert(WIKI, x.answer, OWNER);
    const green = w.answerQuestion(WIKI, x.q, {
      answer: 'Green',
      ruling: { summary: 'Her eyes were Green' },
    });
    const listed = w.rulingsAbout(WIKI, [x.m]).rulings;
    expect(listed.filter((r) => !r.withdrawn).map((r) => r.ruling)).toEqual([green.ruling]);
    expect(listed.find((r) => r.ruling === x.ruling)?.withdrawn).toBeDefined();
    expect(() =>
      w.edit(WIKI, AGENT, [
        {
          op: 'set_fact',
          subject: x.m,
          property: 'divinity',
          value: { text: 'Blue-eyed' },
          rulings: [x.ruling],
        },
      ]),
    ).toThrow(/withdrawn/);
    w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        subject: x.m,
        property: 'divinity',
        value: { text: 'Green-eyed' },
        rulings: [green.ruling!],
      },
    ]);
  });
});

describe('WRITE-4 2. an old value that no longer fits leaves that fact and restores the rest', () => {
  /** Two lives' species in words; an agent's revision retracts one and edits a passage; then the field is converted. */
  function converted(w: WikiService, before?: (r: Record<string, string>) => void) {
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$fae', type: 'species', name: 'Faeries' },
      { op: 'create_entity', ref: '$mira', type: 'character', name: 'Mira', firstLife: '$mira1' },
      { op: 'set_fact', ref: '$f', subject: '$mira1', property: 'species', value: { text: 'Dragonkin' } },
      { op: 'set_fact', ref: '$g', subject: '$mira1', property: 'culture', value: { text: 'Menkheti' } },
      { op: 'create_document', ref: '$d', entity: '$mira', name: 'History' },
      { op: 'insert_block', ref: '$b', document: '$d', content: para('Mira was born by the sea.') },
    ]).refs as Record<string, string>;
    const agent = w.edit(WIKI, AGENT, [
      { op: 'retract_fact', fact: r.$f! },
      { op: 'set_fact', fact: r.$g!, value: { text: 'Kemi' } },
      { op: 'edit_block', block: r.$b!, content: para('Mira was born by the grey sea.') },
    ]);
    before?.(r);
    w.edit(WIKI, OWNER, [
      { op: 'set_fact', subject: r.$mira1!, property: 'species', value: { text: 'Faerie' } },
    ]);
    w.edit(WIKI, OWNER, [
      {
        op: 'convert_field',
        type: 'character',
        field: 'species',
        types: ['species'],
        map: [{ value: 'Faerie', entity: r.$fae! }],
      },
    ]);
    return { r, agent: agent.revision };
  }

  it('WRITE-4 a field converted to pages since: the fact stays, a question quotes the old value, the rest goes back', () => {
    const w = importTypedWiki(21, { liveChecks: false });
    const { r, agent } = converted(w);
    const back = w.revert(WIKI, agent, OWNER);
    const rep = back.revert!;
    // The fact stays retracted; the passage and the other fact went back.
    expect(w.store.fact(r.$f!).deleted).toBe(1);
    expect(w.store.factState(w.store.fact(r.$g!)).value).toEqual({ kind: 'text', text: 'Menkheti' });
    expect(w.store.blockState(w.store.block(r.$b!)).content).toEqual(para('Mira was born by the sea.'));
    expect(rep.notRestored).toEqual([
      {
        kind: 'fact',
        uid: r.$f,
        question: expect.stringMatching(/^q_/),
        why: expect.stringMatching(/entity/),
      },
    ]);
    const q = w.store.question(rep.notRestored![0]!.question);
    expect(q.text).toContain('“Dragonkin”');
    expect(q.text).toMatch(/no longer fits: .*holds an entity value, not a text/);
    expect(w.revertInWords(back)).toMatch(/^Reverting r_\w+ \(partly: not everything could go back\): /);
    expect(w.revertInWords(back)).toContain(
      `could not put back fact ${r.$f}, whose old value no longer fits`,
    );
  });

  it('WRITE-4 a merge made before the conversion still goes back, but for the fact that no longer fits', () => {
    const w = importTypedWiki(22, { liveChecks: false });
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$fae', type: 'species', name: 'Faeries' },
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Yue', firstLife: '$a1' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Yue the Younger', firstLife: '$b1' },
      { op: 'set_fact', ref: '$fa', subject: '$a1', property: 'species', value: { text: 'Faerie' } },
      { op: 'set_fact', ref: '$fb', subject: '$b1', property: 'species', value: { text: 'Fae' } },
    ]).refs as Record<string, string>;
    const merged = w.edit(WIKI, OWNER, [
      { op: 'retract_fact', fact: r.$fb! },
      { op: 'merge_entities', from: r.$b!, into: r.$a! },
    ]);
    w.edit(WIKI, OWNER, [
      {
        op: 'convert_field',
        type: 'character',
        field: 'species',
        types: ['species'],
        map: [{ value: 'Faerie', entity: r.$fae! }],
      },
    ]);
    const back = w.revert(WIKI, merged.revision, OWNER);
    expect(w.store.entity(r.$b!).deleted).toBe(0);
    expect(back.revert!.notRestored?.map((x) => x.uid)).toEqual([r.$fb]);
    expect(w.store.question(back.revert!.notRestored![0]!.question).text).toContain('“Fae”');
  });

  it('WRITE-4 a rule tightened since: the fact stays, asking, and the rest goes back', () => {
    const w = importTypedWiki(23, { liveChecks: false });
    const r = w.edit(WIKI, OWNER, [
      {
        op: 'add_field',
        type: 'character',
        field: {
          key: 'eyes',
          label: 'Eyes',
          about: 'The colour of their eyes.',
          level: 'person',
          value: 'vocabulary',
          values: ['blue', 'green'],
        },
      },
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
      { op: 'set_fact', ref: '$e', subject: '$m', property: 'eyes', value: { enum: 'blue' } },
      { op: 'set_fact', ref: '$al', subject: '$m', property: 'alias', value: { text: 'Mehri' } },
    ]).refs as Record<string, string>;
    const agent = w.edit(WIKI, AGENT, [
      { op: 'retract_fact', fact: r.$e! },
      { op: 'set_fact', fact: r.$al!, value: { text: 'Mehra' } },
    ]);
    w.edit(WIKI, OWNER, [{ op: 'change_field', type: 'character', field: 'eyes', removeValues: ['blue'] }]);
    const back = w.revert(WIKI, agent.revision, OWNER);
    expect(w.store.fact(r.$e!).deleted).toBe(1);
    expect(w.store.factState(w.store.fact(r.$al!)).value).toEqual({ kind: 'text', text: 'Mehri' });
    expect(back.revert!.notRestored?.map((x) => x.uid)).toEqual([r.$e]);
    expect(w.store.question(back.revert!.notRestored![0]!.question).text).toContain('“blue”');
  });
});

describe('WRITE-4 3. putting an earlier passage back shows it as it is now', () => {
  function overlap(w: WikiService) {
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qasr al-Bahr' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'History' },
      { op: 'insert_block', ref: '$b', document: '$d', content: para('The palace stood by the sea.') },
    ]).refs as Record<string, string>;
    const agent = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b!, content: para('The palace stood by the old sea.') },
    ]);
    w.edit(WIKI, OWNER, [
      { op: 'edit_block', block: r.$b!, content: para('The castle stood by the grey water.') },
    ]);
    const back = w.revert(WIKI, agent.revision, OWNER);
    const q = back.revert!.questions.find((x) => x.uid === r.$b)!.question;
    return { b: r.$b!, q };
  }

  it('WRITE-4 the question shows the passage as it is now, not as it was when the revert ran', () => {
    const w = freshWiki(31);
    const x = overlap(w);
    w.edit(WIKI, OWNER, [{ op: 'edit_block', block: x.b, content: para('The fort stood by the bay.') }]);
    const shown = w.overlapQuestions(WIKI).find((q) => q.question === x.q)!;
    expect(shown.now).toContain('The fort stood by the bay.');
    expect(shown.nowVersion).toMatch(/^[0-9a-f]{16}$/);
  });

  it('WRITE-4 put back is refused if the passage changed while the question was open, showing the new text', () => {
    const w = freshWiki(32);
    const x = overlap(w);
    const shown = w.overlapQuestions(WIKI).find((q) => q.question === x.q)!;
    w.edit(WIKI, OWNER, [{ op: 'edit_block', block: x.b, content: para('The fort stood by the bay.') }]);
    expect(() => w.settleOverlap(WIKI, x.q, 'put_back', 'owner', shown.nowVersion)).toThrow(
      /has changed since it was shown.*The fort stood by the bay\./,
    );
    expect(w.store.blockState(w.store.block(x.b)).content).toEqual(para('The fort stood by the bay.'));
    expect(w.store.question(x.q).state).toBe('open');
    // Without a version, the passage as the revert left it is what was shown.
    expect(() => w.settleOverlap(WIKI, x.q, 'put_back')).toThrow(/has changed since it was shown/);
    // Shown again, it goes back.
    const again = w.overlapQuestions(WIKI).find((q) => q.question === x.q)!;
    w.settleOverlap(WIKI, x.q, 'put_back', 'owner', again.nowVersion);
    expect(w.store.blockState(w.store.block(x.b)).content).toEqual(para('The palace stood by the sea.'));
  });
});

describe('WRITE-4 4. a revert of a revert is not refused for a problem the restored state already had', () => {
  it('WRITE-4 make a page, fold it into another, revert both together, then undo that', () => {
    const w = checkedWiki(41);
    const into = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$c', type: 'polity', name: 'Canthan' }])
      .refs as { $c: string };
    const made = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$x', type: 'polity', name: 'Canthan Culture' },
    ]);
    const x = (made.refs as { $x: string }).$x;
    const fold = w.edit(WIKI, OWNER, [{ op: 'fold_entity', from: x, into: into.$c }]);
    const both = w.revertTogether(WIKI, [fold.revision, made.revision], OWNER);
    expect(w.store.entity(x).deleted).toBe(1);
    w.revert(WIKI, both.revision, OWNER);
    expect(w.store.follow(w.store.entity(x)).uid).toBe(into.$c);
  });

  it('WRITE-4 a deduction citing a source retracted before the reverted revision goes back with it', () => {
    const w = checkedWiki(42);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana' },
      { op: 'set_fact', ref: '$s', subject: '$m', property: 'divinity', value: { text: 'Mehri' } },
      {
        op: 'set_fact',
        ref: '$d',
        subject: '$m',
        property: 'soul',
        value: { text: 'Mehra' },
        status: 'deduction',
        sources: ['$s'],
      },
    ]).refs as Record<string, string>;
    w.edit(WIKI, OWNER, [{ op: 'retract_fact', fact: r.$s! }]);
    const gone = w.edit(WIKI, OWNER, [{ op: 'retract_fact', fact: r.$d! }]);
    const back = w.revert(WIKI, gone.revision, OWNER);
    expect(w.store.fact(r.$d!).deleted).toBe(0);
    // And the revert of that revert.
    w.revert(WIKI, back.revision, OWNER);
    expect(w.store.fact(r.$d!).deleted).toBe(1);
  });
});
