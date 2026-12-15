/**
 * W4c.4 (ADR 0125): a section's save, the store's side (src/wiki/owner-edit.ts). Fixtures only.
 *
 * The document: an introduction before the first heading, then “Youth” (h2) with two passages and a subsection
 * “The lute” (h3) of one, then “Marriage” (h2) with one. The owner edits one section; meanwhile an agent changes
 * passages outside it and adds one. A section's save covers only the section: passages outside it are never moved,
 * deleted or sent, and the rest of the document is exactly as it was, the agent's changes included. New passages are
 * placed against the section's own passages, else its neighbours.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { newUid } from '../../src/wiki/ids.js';
import {
  changesSince,
  EditConflictError,
  editorDocument,
  saveDocument,
  type SectionPlace,
} from '../../src/wiki/owner-edit.js';
import { WikiError } from '../../src/wiki/store.js';
import { checkedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const p = (text: string): BlockContent => ({ type: 'paragraph', content: [t(text)] });
const h = (level: number, text: string): BlockContent => ({ type: 'heading', level, content: [t(text)] });
const agent = { author: 'mcp:claude-desktop/writer' };
const importer = { author: 'importer' };

function world() {
  const w = checkedWiki();
  const r = w.edit(WIKI, importer, [
    { op: 'create_entity', ref: '$e', type: 'character', name: 'Nesrin Karahan' },
    { op: 'create_document', ref: '$d', entity: '$e', name: 'Biography' },
    { op: 'insert_block', ref: '$intro', document: '$d', content: p('Nesrin was a singer.') },
    { op: 'insert_block', ref: '$youth', document: '$d', after: '$intro', content: h(2, 'Youth') },
    {
      op: 'insert_block',
      ref: '$y1',
      document: '$d',
      after: '$youth',
      content: p('She was born in the spring.'),
    },
    { op: 'insert_block', ref: '$y2', document: '$d', after: '$y1', content: p('She grew up by the river.') },
    { op: 'insert_block', ref: '$lute', document: '$d', after: '$y2', content: h(3, 'The lute') },
    { op: 'insert_block', ref: '$l1', document: '$d', after: '$lute', content: p('She learnt the lute.') },
    { op: 'insert_block', ref: '$marriage', document: '$d', after: '$l1', content: h(2, 'Marriage') },
    { op: 'insert_block', ref: '$m1', document: '$d', after: '$marriage', content: p('She married late.') },
  ]).refs;
  const k = (ref: string) => r[ref]!;
  return {
    w,
    d: k('$d'),
    intro: k('$intro'),
    youth: k('$youth'),
    y1: k('$y1'),
    y2: k('$y2'),
    lute: k('$lute'),
    l1: k('$l1'),
    marriage: k('$marriage'),
    m1: k('$m1'),
  };
}

type W = ReturnType<typeof world>['w'];
const blocks = (w: W, d: string) => editorDocument(w, WIKI, d).blocks;
const textOf = (c: BlockContent) =>
  (c as { content: Inline[] }).content.map((i) => (i.type === 'text' ? i.text : '')).join('');
const texts = (w: W, d: string) => blocks(w, d).map((b) => textOf(b.content));
/** Everything about the passages outside a section: uid, version and content, in order. */
const outside = (w: W, d: string, section: readonly string[]) =>
  blocks(w, d)
    .filter((b) => !section.includes(b.uid))
    .map((b) => ({ uid: b.uid, version: b.version, content: b.content }));

/** The editor's save of a section it opened (`uids`, with its neighbours), now holding `next`. */
function saveSection(
  w: W,
  d: string,
  opened: { uid: string; version: number; content: BlockContent }[],
  place: SectionPlace,
  next: { uid: string; content: BlockContent }[],
) {
  const was = new Map(opened.map((b) => [b.uid, JSON.stringify(b.content)]));
  return saveDocument(w, WIKI, {
    document: d,
    order: next.map((b) => b.uid),
    blocks: next.filter((b) => was.get(b.uid) !== JSON.stringify(b.content)),
    base: Object.fromEntries(opened.map((b) => [b.uid, b.version])),
    section: place,
  });
}

/** The section of “Youth” as the editor opens it: the heading to the next h2, its subsection included. */
function openYouth(w: W, x: ReturnType<typeof world>) {
  const all = blocks(w, x.d);
  const uids = [x.youth, x.y1, x.y2, x.lute, x.l1];
  return {
    opened: all.filter((b) => uids.includes(b.uid)),
    uids,
    place: { after: x.intro, before: x.marriage },
  };
}

describe('a section’s save', () => {
  it('changes only the section, leaving the rest exactly as it is, the agent’s changes meanwhile included', () => {
    const x = world();
    const { w, d } = x;
    const { opened, uids, place } = openYouth(w, x);

    // Meanwhile an agent edits the introduction and Marriage's passage, and adds a passage at the end.
    w.edit(WIKI, agent, [
      { op: 'edit_block', block: x.intro, content: p('Nesrin was a singer of the coast.') },
      { op: 'edit_block', block: x.m1, content: p('She married late, in the autumn.') },
      { op: 'insert_block', ref: '$late', document: d, after: x.m1, content: p('She died old.') },
    ]);
    const before = outside(w, d, uids);

    // The owner: a new first passage of the section (before its heading), y2 first, y1 edited, the lute's passage
    // deleted, and a new last passage.
    const first = newUid('b');
    const last = newUid('b');
    const r = saveSection(w, d, opened, place, [
      { uid: first, content: p('A note before the heading.') },
      { uid: x.youth, content: h(2, 'Youth') },
      { uid: x.y2, content: p('She grew up by the river.') },
      { uid: x.y1, content: p('She was born in the spring of 5A 880.') },
      { uid: x.lute, content: h(3, 'The lute') },
      { uid: last, content: p('She played until she married.') },
    ]);
    expect(r.revision).toMatch(/^r_/);

    expect(outside(w, d, [...uids, first, last])).toEqual(before);
    expect(texts(w, d)).toEqual([
      'Nesrin was a singer of the coast.',
      'A note before the heading.',
      'Youth',
      'She grew up by the river.',
      'She was born in the spring of 5A 880.',
      'The lute',
      'She played until she married.',
      'Marriage',
      'She married late, in the autumn.',
      'She died old.',
    ]);
    // No operation names a passage outside the section.
    const ops = JSON.parse(w.revisionOf(WIKI, r.revision!).ops) as { block?: string; after?: string }[];
    const named = ops.flatMap((o) => [o.block].filter((u): u is string => !!u));
    expect(named.every((u) => uids.includes(u))).toBe(true);
  });

  it('moves the section’s first passage to its end without moving it out of the section', () => {
    const x = world();
    const { w, d } = x;
    const all = blocks(w, d);
    const uids = [x.marriage, x.m1];
    const opened = all.filter((b) => uids.includes(b.uid));
    saveSection(w, d, opened, { after: x.l1, before: null }, [
      { uid: x.m1, content: p('She married late.') },
      { uid: x.marriage, content: h(2, 'Marriage') },
    ]);
    expect(texts(w, d).slice(0, 2)).toEqual(['Nesrin was a singer.', 'Youth']);
    expect(texts(w, d).slice(-2)).toEqual(['She married late.', 'Marriage']);
  });

  it('edits a passage before the first heading alone, and adds passages after it', () => {
    const x = world();
    const { w, d } = x;
    const opened = blocks(w, d).filter((b) => b.uid === x.intro);
    const rest = outside(w, d, [x.intro]);
    const a = newUid('b');
    const b = newUid('b');
    saveSection(w, d, opened, { after: null, before: x.youth }, [
      { uid: x.intro, content: p('Nesrin was a singer.') },
      { uid: a, content: p('Her voice carried.') },
      { uid: b, content: p('Her songs are still sung.') },
    ]);
    expect(texts(w, d).slice(0, 4)).toEqual([
      'Nesrin was a singer.',
      'Her voice carried.',
      'Her songs are still sung.',
      'Youth',
    ]);
    expect(outside(w, d, [x.intro, a, b])).toEqual(rest);
  });

  it('puts new passages where the section was when every passage of it is replaced', () => {
    const x = world();
    const { w, d } = x;
    const uids = [x.lute, x.l1];
    const opened = blocks(w, d).filter((b) => uids.includes(b.uid));
    const n1 = newUid('b');
    const n2 = newUid('b');
    saveSection(w, d, opened, { after: x.y2, before: x.marriage }, [
      { uid: n1, content: h(3, 'Music') },
      { uid: n2, content: p('She sang and played.') },
    ]);
    expect(texts(w, d)).toEqual([
      'Nesrin was a singer.',
      'Youth',
      'She was born in the spring.',
      'She grew up by the river.',
      'Music',
      'She sang and played.',
      'Marriage',
      'She married late.',
    ]);
  });

  it('places them before the neighbour after it when the one before has gone meanwhile', () => {
    const x = world();
    const { w, d } = x;
    const uids = [x.lute, x.l1];
    const opened = blocks(w, d).filter((b) => uids.includes(b.uid));
    w.edit(WIKI, agent, [{ op: 'delete_block', block: x.y2 }]);
    const n1 = newUid('b');
    saveSection(w, d, opened, { after: x.y2, before: x.marriage }, [
      { uid: n1, content: p('Only this now.') },
    ]);
    expect(texts(w, d)).toEqual([
      'Nesrin was a singer.',
      'Youth',
      'She was born in the spring.',
      'Only this now.',
      'Marriage',
      'She married late.',
    ]);
  });

  it('never sends a passage outside the section: one named in its order is refused', () => {
    const x = world();
    const { w, d } = x;
    const { opened, place } = openYouth(w, x);
    expect(() =>
      saveSection(w, d, opened, place, [
        ...opened.map((b) => ({ uid: b.uid, content: b.content })),
        { uid: x.m1, content: p('She married late.') },
      ]),
    ).toThrow(WikiError);
    expect(() =>
      saveSection(w, d, opened, place, [
        ...opened.map((b) => ({ uid: b.uid, content: b.content })),
        { uid: x.m1, content: p('She married late.') },
      ]),
    ).toThrow(/outside the section/);
  });

  it('keeps a passage an agent added inside the section meanwhile, and brings it to the editor as news', () => {
    const x = world();
    const { w, d } = x;
    const { opened, uids, place } = openYouth(w, x);
    const base = Object.fromEntries(opened.map((b) => [b.uid, b.version]));
    const added = w.edit(WIKI, agent, [
      { op: 'insert_block', ref: '$n', document: d, after: x.y1, content: p('Her father kept boats.') },
      { op: 'insert_block', ref: '$o', document: d, after: x.m1, content: p('Outside the section.') },
    ]).refs;
    const news = changesSince(w, WIKI, d, base, { section: true });
    expect(news.added.map((a) => a.uid)).toEqual([added.$n]);
    // Without the section, everything not held is news, as for the whole document.
    expect(changesSince(w, WIKI, d, base).added.map((a) => a.uid)).toEqual(
      expect.arrayContaining([added.$n, added.$o, x.intro, x.marriage, x.m1]),
    );
    // A save that never saw it leaves it where the agent put it.
    saveSection(w, d, opened, place, [
      ...opened.map((b) => ({
        uid: b.uid,
        content: b.uid === x.y2 ? p('She grew up by the sea.') : b.content,
      })),
    ]);
    expect(texts(w, d)).toContain('Her father kept boats.');
    expect(texts(w, d).indexOf('Her father kept boats.')).toBe(
      texts(w, d).indexOf('She was born in the spring.') + 1,
    );
    void uids;
  });

  it('is a conflict when an agent changed a passage of the section the owner changed, nothing saved', () => {
    const x = world();
    const { w, d } = x;
    const { opened, place } = openYouth(w, x);
    w.edit(WIKI, agent, [{ op: 'edit_block', block: x.y1, content: p('Born in a storm.') }]);
    const was = texts(w, d);
    let err: unknown;
    try {
      saveSection(
        w,
        d,
        opened,
        place,
        opened.map((b) => ({ uid: b.uid, content: b.uid === x.y1 ? p('Born at dawn.') : b.content })),
      );
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(EditConflictError);
    expect((err as EditConflictError).conflicts.map((c) => c.uid)).toEqual([x.y1]);
    expect(texts(w, d)).toEqual(was);
  });
});
