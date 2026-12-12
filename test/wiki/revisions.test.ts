/**
 * W1 (ADR 0104 decision 9; design 3C, 3D, 5C): revisions. Operations are applied in one transaction (all or none);
 * applying fails only when another change touched a record the revision read, and says which; history is kept for every
 * record; the indexes follow every write; a revert is a three-way merge and itself a revision.
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { at, day, freshWiki, WIKI } from './helpers.js';

const para = (text: string) => ({ type: 'paragraph' as const, content: [{ type: 'text' as const, text }] });
const author = { author: 'claude' };

/** A character with a Biography of two blocks, and a polity. */
function seeded(): { w: WikiService; refs: Record<string, string> } {
  const w = freshWiki();
  const r = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_entity', ref: '$p', type: 'polity', name: 'Ayullid Caliphate' },
    { op: 'set_fact', ref: '$title', subject: '$m1', property: 'title', value: { text: 'Sultana' } },
    { op: 'create_document', ref: '$bio', entity: '$m', name: 'Biography' },
    {
      op: 'insert_block',
      ref: '$b1',
      document: '$bio',
      content: para('Mehrana was born in Al-Qudah in the spring.'),
    },
    { op: 'insert_block', ref: '$b2', document: '$bio', content: para('She rode north with Leyla.') },
  ]);
  return { w, refs: { ...r.refs } };
}

describe('applying a revision', () => {
  it('records the base of everything it touches when operations are added: agents never pass versions', () => {
    const { w, refs } = seeded();
    const rev = w.openRevision(WIKI, author);
    w.addOperations(rev, [{ op: 'edit_block', block: refs.$b1, content: para('Born in Al-Qudah.') }]);
    const bases = JSON.parse(w.revisions.revision(rev).bases) as Record<string, number>;
    expect(bases).toEqual({ [`block:${refs.$b1}`]: 1 });
  });

  it('fails only when another change touched what it read, naming that block or fact', () => {
    const { w, refs } = seeded();
    const rev = w.openRevision(WIKI, author);
    w.addOperations(rev, [
      { op: 'edit_block', block: refs.$b1, content: para('Born in Al-Qudah.') },
      { op: 'set_fact', fact: refs.$title, value: { text: 'Sultana of Al-Qudah' } },
    ]);
    // Meanwhile the owner edits the other block (not read by the revision) and the title (read by it).
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: refs.$b2, content: para('She rode north alone.') },
    ]);
    expect(w.apply(rev).changes).toBe(2); // untouched records: applies
    const rev2 = w.openRevision(WIKI, author);
    w.addOperations(rev2, [{ op: 'set_fact', fact: refs.$title, value: { text: 'Queen' } }]);
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', fact: refs.$title, value: { text: 'Sultana Regnant' } },
    ]);
    expect(() => w.apply(rev2)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => w.apply(rev2)).toThrow(`fact ${refs.$title}`);
  });

  it('is all or nothing: a failing operation leaves no trace of the others', () => {
    const { w, refs } = seeded();
    const before = w.document(refs.$bio!).blocks.length;
    expect(() =>
      w.edit(WIKI, author, [
        { op: 'insert_block', document: refs.$bio, content: para('A third paragraph.') },
        { op: 'set_fact', subject: refs.$m1, property: 'no_such_field', value: { text: 'x' } },
      ]),
    ).toThrow(expect.objectContaining({ code: 'NOT_A_FIELD' }));
    expect(w.document(refs.$bio!).blocks.length).toBe(before);
    expect(w.search(WIKI, 'third paragraph').blocks).toEqual([]);
  });

  it('a preview shows the changes and keeps none of them', () => {
    const { w, refs } = seeded();
    const rev = w.openRevision(WIKI, author);
    w.addOperations(rev, [{ op: 'edit_block', block: refs.$b2, content: para('She rode south.') }]);
    const p = w.preview(rev);
    expect(p.changes).toHaveLength(1);
    expect(p.changes[0]).toMatchObject({ kind: 'block', uid: refs.$b2 });
    expect(w.document(refs.$bio!).blocks[1]!.text).toBe('She rode north with Leyla.');
    expect(w.revisions.revision(rev).state).toBe('draft');
    expect(w.apply(rev).changes).toBe(1);
  });

  it('a housekeeping revision changes prose only and is marked so', () => {
    const { w, refs } = seeded();
    const hk = w.edit(WIKI, { author: 'claude', housekeeping: true }, [
      { op: 'edit_block', block: refs.$b2, content: para('She rode north with Leyla!') },
    ]);
    expect(w.revisions.revision(hk.revision).housekeeping).toBe(1);
    expect(() =>
      w.edit(WIKI, { author: 'claude', housekeeping: true }, [
        { op: 'set_fact', fact: refs.$title, value: { text: 'Queen' } },
      ]),
    ).toThrow(expect.objectContaining({ code: 'NOT_HOUSEKEEPING' }));
  });

  it('keeps history for every fact and block, and blocks keep their identity from creation', () => {
    const { w, refs } = seeded();
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: refs.$b1, content: para('Born in Al-Qudah.') },
    ]);
    const h = w.history(refs.$b1!);
    expect(h).toHaveLength(2);
    expect(h[0]!.before).toBeNull();
    expect(h[1]).toMatchObject({ author: 'owner' });
    expect(w.document(refs.$bio!).blocks.map((b) => b.uid)).toEqual([refs.$b1, refs.$b2]);
  });

  it('inserts a block between two others without renumbering them', () => {
    const { w, refs } = seeded();
    const positions = () =>
      w.db
        .prepare<[], { uid: string; position: string }>('SELECT uid, position FROM blocks ORDER BY position')
        .all();
    const was = positions();
    const r = w.edit(WIKI, author, [
      { op: 'insert_block', ref: '$mid', document: refs.$bio, after: refs.$b1, content: para('Between.') },
    ]);
    const now = positions();
    expect(now.map((b) => b.uid)).toEqual([refs.$b1, r.refs.$mid, refs.$b2]);
    for (const b of was) expect(now.find((x) => x.uid === b.uid)?.position).toBe(b.position);
  });

  it('keeps full-text search current as each block is saved', () => {
    const { w, refs } = seeded();
    expect(w.search(WIKI, 'Leyla').blocks.map((b) => b.block)).toEqual([refs.$b2]);
    w.edit(WIKI, author, [
      { op: 'edit_block', block: refs.$b2, content: para('She rode north with Nahla.') },
    ]);
    expect(w.search(WIKI, 'Leyla').blocks).toEqual([]);
    expect(w.search(WIKI, 'Nahla').blocks.map((b) => b.block)).toEqual([refs.$b2]);
    w.edit(WIKI, author, [{ op: 'delete_block', block: refs.$b2 }]);
    expect(w.search(WIKI, 'Nahla').blocks).toEqual([]);
  });

  it('refuses a fact that does not fit its subject’s type, and an incarnation-level fact on the person', () => {
    const { w, refs } = seeded();
    expect(() =>
      w.edit(WIKI, author, [{ op: 'set_fact', subject: refs.$p, property: 'title', value: { text: 'x' } }]),
    ).toThrow(expect.objectContaining({ code: 'NOT_A_FIELD' }));
    expect(() =>
      w.edit(WIKI, author, [{ op: 'set_fact', subject: refs.$m, property: 'title', value: { text: 'x' } }]),
    ).toThrow(/belongs to one incarnation/);
    expect(() =>
      w.edit(WIKI, author, [{ op: 'set_fact', subject: refs.$m1, property: 'title', value: { number: 3 } }]),
    ).toThrow(/holds a text value/);
  });

  it('a new type field is an edit, not a release', () => {
    const { w, refs } = seeded();
    w.defineType(WIKI, 'polity', {
      label: 'Polity',
      fields: [{ key: 'motto', label: 'Motto', value: 'text' }],
    });
    expect(
      w.edit(WIKI, author, [
        { op: 'set_fact', subject: refs.$p, property: 'motto', value: { text: 'By the river' } },
      ]).changes,
    ).toBe(1);
  });

  it('flags a deduction when a fact it follows from changes (design 3A)', () => {
    const { w, refs } = seeded();
    const q = w.edit(WIKI, author, [{ op: 'open_question', ref: '$q', text: 'Is she of the old line?' }]).refs
      .$q!;
    const d = w.edit(WIKI, author, [
      {
        op: 'set_fact',
        ref: '$d',
        subject: refs.$m1,
        property: 'culture',
        value: { text: 'Ayullid' },
        status: 'deduction',
        sources: [refs.$title],
      },
    ]).refs.$d!;
    expect(() =>
      w.edit(WIKI, author, [
        { op: 'set_fact', subject: refs.$m1, property: 'culture', value: { text: 'x' }, status: 'deduction' },
      ]),
    ).toThrow(/cites the facts it follows from/);
    expect(() =>
      w.edit(WIKI, author, [
        {
          op: 'set_fact',
          subject: refs.$m1,
          property: 'culture',
          value: { text: 'x' },
          status: 'unresolved',
        },
      ]),
    ).toThrow(/attached to its open question/);
    expect(
      w.edit(WIKI, author, [{ op: 'set_fact', fact: refs.$title, value: { text: 'Queen' } }]).stale,
    ).toBe(1);
    expect(w.why(d)).toMatchObject({
      fact: { canon: 'deduction', stale: true },
      sources: [{ fact: refs.$title }],
    });
    expect(q).toMatch(/^q_/);
  });
});

describe('reverting', () => {
  it('puts back what nothing has touched since, as a revision of its own', () => {
    const { w, refs } = seeded();
    const r = w.edit(WIKI, author, [
      { op: 'set_fact', fact: refs.$title, value: { text: 'Queen' } },
      { op: 'edit_block', block: refs.$b2, content: para('She rode south.') },
      { op: 'insert_block', ref: '$new', document: refs.$bio, content: para('An added paragraph.') },
    ]);
    const back = w.revert(WIKI, r.revision, { author: 'owner' });
    expect(back.revert?.restored.map((x) => x.uid).sort()).toEqual(
      [refs.$title, refs.$b2, r.refs.$new].sort(),
    );
    expect(back.revert?.questions).toEqual([]);
    expect(w.why(refs.$title!).fact.value).toBe('Sultana');
    expect(w.document(refs.$bio!).blocks.map((b) => b.text)).toEqual([
      'Mehrana was born in Al-Qudah in the spring.',
      'She rode north with Leyla.',
    ]);
    // A revert is a revision: it can be reverted in turn.
    w.revert(WIKI, back.revision, { author: 'owner' });
    expect(w.why(refs.$title!).fact.value).toBe('Queen');
    expect(w.document(refs.$bio!).blocks.map((b) => b.text)).toContain('An added paragraph.');
  });

  it('merges prose word by word over a later edit of other words', () => {
    const { w, refs } = seeded();
    const r = w.edit(WIKI, author, [
      { op: 'edit_block', block: refs.$b1, content: para('Mehrana was born in Damascus in the spring.') },
    ]);
    w.edit(WIKI, { author: 'owner' }, [
      {
        op: 'edit_block',
        block: refs.$b1,
        content: para('Mehrana was born in Damascus in the late spring.'),
      },
    ]);
    const back = w.revert(WIKI, r.revision, { author: 'owner' });
    expect(back.revert?.restored).toEqual([{ kind: 'block', uid: refs.$b1, merged: true }]);
    expect(w.document(refs.$bio!).blocks[0]!.text).toBe('Mehrana was born in Al-Qudah in the late spring.');
  });

  it('turns an overlap into a question for the owner and overwrites nothing', () => {
    const { w, refs } = seeded();
    const r = w.edit(WIKI, author, [
      { op: 'set_fact', fact: refs.$title, value: { text: 'Queen' } },
      { op: 'edit_block', block: refs.$b1, content: para('Mehrana was born in Damascus in the spring.') },
      { op: 'edit_block', block: refs.$b2, content: para('She rode south with Leyla.') },
    ]);
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', fact: refs.$title, value: { text: 'Queen Regnant' } },
      { op: 'edit_block', block: refs.$b1, content: para('Mehrana was born in Baghdad in the spring.') },
    ]);
    const back = w.revert(WIKI, r.revision, { author: 'owner' });
    expect(back.revert?.restored).toEqual([{ kind: 'block', uid: refs.$b2 }]);
    expect(back.revert?.questions.map((q) => q.uid).sort()).toEqual([refs.$title, refs.$b1].sort());
    expect(w.why(refs.$title!).fact.value).toBe('Queen Regnant');
    expect(w.document(refs.$bio!).blocks[0]!.text).toBe('Mehrana was born in Baghdad in the spring.');
    expect(w.openQuestions(WIKI).filter((q) => q.kind === 'revert_overlap')).toHaveLength(2);
  });

  it('lists later work that depends on the reverted change, and keeps an entity later records use', () => {
    const { w, refs } = seeded();
    const r = w.edit(WIKI, author, [
      { op: 'create_entity', ref: '$wed', type: 'event', name: 'The wedding' },
      {
        op: 'set_fact',
        ref: '$date',
        subject: '$wed',
        property: 'date',
        value: { date: day(1250918, 'feb', 3) },
      },
    ]);
    const later = w.edit(WIKI, { author: 'owner' }, [
      {
        op: 'set_fact',
        ref: '$t',
        subject: refs.$m1,
        property: 'title',
        value: { text: 'Betrothed' },
        end: at(r.refs.$wed!),
      },
    ]);
    const back = w.revert(WIKI, r.revision, { author: 'owner' });
    expect(back.revert?.dependents).toEqual([
      expect.objectContaining({ kind: 'fact', uid: later.refs.$t, rel: 'anchor', on: r.refs.$wed }),
    ]);
    // The wedding is still used by the later title: it stays, as a question; its date had no later user and goes.
    expect(back.revert?.questions.map((q) => q.uid)).toContain(r.refs.$wed);
    expect(w.entity(WIKI, r.refs.$wed!).name).toBe('The wedding');
  });
});
