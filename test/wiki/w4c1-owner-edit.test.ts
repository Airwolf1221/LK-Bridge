/**
 * W4c.1 (ADR 0122): the owner's editor, the store's side (src/wiki/owner-edit.ts). Fixtures only.
 *
 * - A save is one revision by the owner, built from the block operations: edits, inserts with the editor's own uids,
 *   deletes and moves; revertible.
 * - Concurrent edits (topic 5 C): an agent's change to a block the owner changed comes back as a conflict with both
 *   versions and nothing is applied; an agent's change to another block of the same document is kept.
 * - The owner's names are suggested, never blocked: a save with a new name left unlinked goes through and the name is
 *   an `unlinked_name` finding; the same words from an agent are refused by the names gate as before.
 * - The names offered while writing, with likely entities; a stub or "not an entity" chosen goes in the same revision.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { newUid } from '../../src/wiki/ids.js';
import {
  changesSince,
  EditConflictError,
  editorDocument,
  namesToOffer,
  saveDocument,
  type SaveInput,
} from '../../src/wiki/owner-edit.js';
import { checkedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const agent = { author: 'mcp:claude-desktop/writer' };
const importer = { author: 'importer' };

function world() {
  const w = checkedWiki();
  const r = w.edit(WIKI, importer, [
    { op: 'create_entity', ref: '$e', type: 'character', name: 'Nesrin Karahan' },
    { op: 'create_document', ref: '$d', entity: '$e', name: 'Biography' },
    { op: 'insert_block', ref: '$b1', document: '$d', content: p(t('She was born in the spring.')) },
    { op: 'insert_block', ref: '$b2', document: '$d', after: '$b1', content: p(t('She learnt the lute.')) },
    { op: 'insert_block', ref: '$b3', document: '$d', after: '$b2', content: p(t('She married late.')) },
  ]).refs;
  return { w, e: r.$e!, d: r.$d!, b1: r.$b1!, b2: r.$b2!, b3: r.$b3! };
}

/** The editor's save of a document it opened: `f` changes the blocks (uid → content, in order). */
function save(
  w: ReturnType<typeof world>['w'],
  doc: ReturnType<typeof editorDocument>,
  next: { uid: string; content: BlockContent }[],
  extra: Partial<SaveInput> = {},
) {
  const base = Object.fromEntries(doc.blocks.map((b) => [b.uid, b.version]));
  const was = new Map(doc.blocks.map((b) => [b.uid, JSON.stringify(b.content)]));
  return saveDocument(w, WIKI, {
    document: doc.document.uid,
    order: next.map((b) => b.uid),
    blocks: next.filter((b) => was.get(b.uid) !== JSON.stringify(b.content)),
    base,
    ...extra,
  });
}

const textOf = (w: ReturnType<typeof world>['w'], d: string) =>
  editorDocument(w, WIKI, d).blocks.map((b) =>
    (b.content as { content: Inline[] }).content.map((i) => (i.type === 'text' ? i.text : '')).join(''),
  );

describe('the owner saves an edit', () => {
  it('is one revision by the owner: edit, insert (the editor’s uid), delete and move, in the owner’s order', () => {
    const { w, d, b1, b2, b3 } = world();
    const doc = editorDocument(w, WIKI, d);
    expect(doc.blocks.map((b) => b.uid)).toEqual([b1, b2, b3]);
    const fresh = newUid('b');
    const r = save(w, doc, [
      { uid: b3, content: p(t('She married late, in the autumn.')) },
      { uid: fresh, content: p(t('A new passage.')) },
      { uid: b1, content: p(t('She was born in the spring.')) },
    ]);
    expect(r.revision).toMatch(/^r_/);
    expect(textOf(w, d)).toEqual([
      'She married late, in the autumn.',
      'A new passage.',
      'She was born in the spring.',
    ]);
    expect(editorDocument(w, WIKI, d).blocks.map((b) => b.uid)).toEqual([b3, fresh, b1]);
    const rev = w.revisionOf(WIKI, r.revision!);
    expect(rev.author).toBe('owner');
    expect((JSON.parse(rev.ops) as { op: string }[]).map((o) => o.op).sort()).toEqual(
      ['delete_block', 'edit_block', 'insert_block', 'move_block'].sort(),
    );
    expect(r.versions[fresh]).toBeGreaterThan(0);
    // Revertible like everything else.
    w.revert(WIKI, r.revision!, { author: 'owner' });
    expect(textOf(w, d)).toEqual([
      'She was born in the spring.',
      'She learnt the lute.',
      'She married late.',
    ]);
  });

  it('saves nothing when nothing changed, and refuses content the schema cannot hold, in words', () => {
    const { w, d } = world();
    const doc = editorDocument(w, WIKI, d);
    expect(
      save(
        w,
        doc,
        doc.blocks.map((b) => ({ uid: b.uid, content: b.content })),
      ).revision,
    ).toBeNull();
    expect(() =>
      saveDocument(w, WIKI, {
        document: d,
        order: doc.blocks.map((b) => b.uid),
        blocks: [{ uid: doc.blocks[0]!.uid, content: { type: 'marquee', content: [] } }],
        base: Object.fromEntries(doc.blocks.map((b) => [b.uid, b.version])),
      }),
    ).toThrow(/is not one the wiki can hold/);
  });
});

describe('concurrent edits (topic 5 C)', () => {
  it('an agent’s change to the block the owner is editing: both versions back, nothing applied', () => {
    const { w, d, b2 } = world();
    const doc = editorDocument(w, WIKI, d);
    // The nightly sweep lands while the owner has the block open.
    w.edit(WIKI, agent, [{ op: 'edit_block', block: b2, content: p(t('She learnt the lute and the oud.')) }]);
    const seen = changesSince(w, WIKI, d, Object.fromEntries(doc.blocks.map((b) => [b.uid, b.version])));
    expect(seen.changed.map((c) => c.uid)).toEqual([b2]);
    expect(seen.changed[0]!.author).toBe(agent.author);
    let err: unknown;
    try {
      save(
        w,
        doc,
        doc.blocks.map((b) => (b.uid === b2 ? { uid: b2, content: p(t('She learnt the harp.')) } : b)),
      );
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EditConflictError);
    const c = (err as EditConflictError).conflicts;
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ uid: b2, mine: 'edited', theirs: { author: agent.author } });
    expect(JSON.stringify(c[0]!.theirs.content)).toContain('the oud');
    // Never silently overwritten: the agent's words stand.
    expect(textOf(w, d)[1]).toBe('She learnt the lute and the oud.');
    // "Keep mine": the owner's base becomes theirs, and the save goes through.
    const r = saveDocument(w, WIKI, {
      document: d,
      order: doc.blocks.map((b) => b.uid),
      blocks: [{ uid: b2, content: p(t('She learnt the harp.')) }],
      base: { ...Object.fromEntries(doc.blocks.map((b) => [b.uid, b.version])), [b2]: c[0]!.theirs.version! },
    });
    expect(r.revision).toMatch(/^r_/);
    expect(textOf(w, d)[1]).toBe('She learnt the harp.');
  });

  it('an agent’s change to another block of the same document is kept, and the owner’s edit applies', () => {
    const { w, d, b1, b3 } = world();
    const doc = editorDocument(w, WIKI, d);
    w.edit(WIKI, agent, [{ op: 'edit_block', block: b3, content: p(t('She married late, in 5A 910.')) }]);
    const added = w.edit(WIKI, agent, [
      { op: 'insert_block', ref: '$n', document: d, after: b3, content: p(t('An agent’s passage.')) },
    ]).refs.$n!;
    const r = save(
      w,
      doc,
      doc.blocks.map((b) =>
        b.uid === b1 ? { uid: b1, content: p(t('She was born in the spring rains.')) } : b,
      ),
    );
    expect(r.revision).toMatch(/^r_/);
    expect(textOf(w, d)).toEqual([
      'She was born in the spring rains.',
      'She learnt the lute.',
      'She married late, in 5A 910.',
      'An agent’s passage.',
    ]);
    expect(r.versions[added]).toBeGreaterThan(0);
  });

  it('a block the owner deleted that an agent changed is a conflict too', () => {
    const { w, d, b2 } = world();
    const doc = editorDocument(w, WIKI, d);
    w.edit(WIKI, agent, [{ op: 'edit_block', block: b2, content: p(t('Changed by the sweep.')) }]);
    expect(() =>
      save(
        w,
        doc,
        doc.blocks.filter((b) => b.uid !== b2),
      ),
    ).toThrow(EditConflictError);
  });
});

describe('the owner’s names: suggested, never blocked', () => {
  it('offers the new names in unsaved words, with likely entities, and not names already there', () => {
    const { w, d, b1 } = world();
    w.edit(WIKI, importer, [{ op: 'create_entity', type: 'place', name: 'Salahad Desert' }]);
    const names = namesToOffer(w, WIKI, d, [
      { uid: b1, content: p(t('She was born in the spring near the Salahad Desert, beside Qasr Anbar.')) },
    ]);
    expect(names.map((n) => n.name).sort()).toEqual(['Qasr Anbar', 'Salahad Desert']);
    expect(names.find((n) => n.name === 'Salahad Desert')!.candidates).toEqual([
      expect.objectContaining({ name: 'Salahad Desert', type: 'place' }),
    ]);
  });

  it('a save with a name left unlinked goes through, and the name is an unlinked_name finding', () => {
    const { w, d, b1 } = world();
    const doc = editorDocument(w, WIKI, d);
    const r = save(
      w,
      doc,
      doc.blocks.map((b) => (b.uid === b1 ? { uid: b1, content: p(t('She was born in Qasr Anbar.')) } : b)),
    );
    expect(r.revision).toMatch(/^r_/);
    expect(r.unlinked).toEqual([{ name: 'Qasr Anbar', blocks: [b1] }]);
    const f = w.findings(WIKI, { kind: 'unlinked_name' });
    expect(f.findings.map((x) => x.text)).toEqual([
      expect.stringMatching(/^“Qasr Anbar” is not linked to an entity/),
    ]);
    // Linking it later resolves the finding.
    const q = w.edit(WIKI, importer, [{ op: 'create_entity', ref: '$q', type: 'place', name: 'Qasr Anbar' }])
      .refs.$q!;
    const later = editorDocument(w, WIKI, d);
    save(
      w,
      later,
      later.blocks.map((b) =>
        b.uid === b1
          ? {
              uid: b1,
              content: p(t('She was born in '), { type: 'mention', entity: q, words: 'Qasr Anbar' }, t('.')),
            }
          : b,
      ),
    );
    expect(w.findings(WIKI, { kind: 'unlinked_name' }).findings).toEqual([]);
  });

  it('the same words from an agent are still refused by the names gate', () => {
    const { w, b1 } = world();
    expect(() =>
      w.edit(WIKI, agent, [{ op: 'edit_block', block: b1, content: p(t('She was born in Qasr Anbar.')) }]),
    ).toThrow(expect.objectContaining({ code: 'NAMES_UNRESOLVED' }) as unknown);
  });

  it('a stub or “not an entity” chosen in the editor goes in the same revision', () => {
    const { w, d, b1, b2 } = world();
    const doc = editorDocument(w, WIKI, d);
    const r = save(
      w,
      doc,
      doc.blocks.map((b) =>
        b.uid === b1
          ? { uid: b1, content: p(t('She was born in Qasr Anbar.')) }
          : b.uid === b2
            ? { uid: b2, content: p(t('She sang the Morning Lament.')) }
            : b,
      ),
      {
        names: [
          { name: 'Qasr Anbar', stub: { type: 'place' } },
          { name: 'Morning Lament', notEntity: 'a song' },
        ],
      },
    );
    expect(r.unlinked).toEqual([]);
    const ops = (JSON.parse(w.revisionOf(WIKI, r.revision!).ops) as { op: string }[]).map((o) => o.op);
    expect(ops).toEqual(expect.arrayContaining(['create_entity', 'resolve_name', 'edit_block']));
    const first = editorDocument(w, WIKI, d).blocks[0]!.content as { content: Inline[] };
    expect(first.content.some((i) => i.type === 'mention' && i.words === 'Qasr Anbar')).toBe(true);
    expect(w.findings(WIKI, { kind: 'unlinked_name' }).findings).toEqual([]);
  });
});
