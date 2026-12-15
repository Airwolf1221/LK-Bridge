// @vitest-environment jsdom
/**
 * W4c.1 (ADR 0122): editing keeps what matters.
 *
 * - Mentions and fact references survive typing on either side of them, splitting and joining their block, deleting
 *   their neighbours, and undo and redo (each step back gives exactly the document before it).
 * - Every block has its permanent uid from the moment it is made: a split keeps the uid on the first half and gives the
 *   second a new one; a new block gets one at once; a block moved up or down, or changed to another kind, keeps its own.
 */
import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { blocksToDoc, docToBlocks } from '../../src/wiki/schema.js';
import { createWikiEditor, setKind } from '../../ui/src/editor/behaviour.js';

const E1 = 'e_0000000000000001';
const F1 = 'f_0000000000000001';
const B1 = 'b_000000000000000a';
const B2 = 'b_000000000000000b';
const B3 = 'b_000000000000000c';
const UID = /^b_[0-9a-hjkmnp-tv-z]{16}$/;

const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
});

const para = (...content: BlockContent extends infer _ ? unknown[] : never) =>
  ({ type: 'paragraph', content }) as unknown as BlockContent;

function open(blocks: { uid: string; content: BlockContent }[]): Editor {
  const e = createWikiEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: blocksToDoc(blocks).toJSON() as Record<string, unknown>,
    hooks: {
      save: () => undefined,
      notice: () => undefined,
      images: () => new Set(),
      entity: () => ({ name: 'Mehrana al-Azraq', typeLabel: 'Person' }),
      fact: () => ({ value: '5A 931', status: '', title: '' }),
    },
  });
  editors.push(e);
  return e;
}

const blocks = (e: Editor) => docToBlocks(e.state.doc);
/** The position just before the first node of a type (a mention, a fact reference). */
function before(e: Editor, type: string): number {
  let at = -1;
  e.state.doc.descendants((n, pos) => {
    if (at < 0 && n.type.name === type) at = pos;
    return at < 0;
  });
  return at;
}
const caret = (e: Editor, pos: number) =>
  e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, pos)));
/** Typing, as the browser's input gives it to the editor. */
const type = (e: Editor, text: string) => {
  const { from, to } = e.state.selection;
  const handled = e.view.someProp('handleTextInput', (f) =>
    f(e.view, from, to, text, () => e.state.tr.insertText(text, from, to)),
  );
  if (!handled) e.view.dispatch(e.state.tr.insertText(text, from, to));
};
function press(e: Editor, key: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) {
  const ev = new KeyboardEvent('keydown', {
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false,
    bubbles: true,
    cancelable: true,
  });
  return e.view.someProp('handleKeyDown', (f) => f(e.view, ev)) ?? false;
}

const MENTION = { type: 'mention', entity: E1, words: 'Mehrana' };
const FACT = { type: 'fact', fact: F1 };
const start = () => [
  {
    uid: B1,
    content: para({ type: 'text', text: 'Born to ' }, MENTION, { type: 'text', text: ' in ' }, FACT, {
      type: 'text',
      text: '.',
    }),
  },
  { uid: B2, content: para({ type: 'text', text: 'A second paragraph.' }) },
];

describe('mentions and fact references', () => {
  it('survive typing either side of them', () => {
    const e = open(start());
    caret(e, before(e, 'mention'));
    type(e, 'x');
    caret(e, before(e, 'mention') + 1);
    type(e, 'y');
    caret(e, before(e, 'fact'));
    type(e, 'p');
    caret(e, before(e, 'fact') + 1);
    type(e, 'q');
    expect(blocks(e)[0]).toEqual({
      uid: B1,
      content: para({ type: 'text', text: 'Born to x' }, MENTION, { type: 'text', text: 'y in p' }, FACT, {
        type: 'text',
        text: 'q.',
      }),
    });
  });

  it('survive splitting and joining their block; the first half keeps the uid, the second gets a new one', () => {
    const e = open(start());
    caret(e, before(e, 'mention') + 1); // just after the mention
    expect(press(e, 'Enter')).toBe(true);
    const split = blocks(e);
    expect(split).toHaveLength(3);
    expect(split[0]).toEqual({ uid: B1, content: para({ type: 'text', text: 'Born to ' }, MENTION) });
    expect(split[1]!.uid).toMatch(UID);
    expect(split[1]!.uid).not.toBe(B1);
    expect(split[1]!.content).toEqual(
      para({ type: 'text', text: ' in ' }, FACT, { type: 'text', text: '.' }),
    );
    // Joined again (Backspace at the start of the second half).
    caret(e, before(e, 'fact') - 4);
    expect(press(e, 'Backspace')).toBe(true);
    expect(blocks(e)).toEqual(start());
  });

  it('survive deleting their neighbours: the words beside them and the block before', () => {
    const e = open([{ uid: B3, content: para({ type: 'text', text: 'Before.' }) }, ...start()]);
    const m = before(e, 'mention');
    e.view.dispatch(e.state.tr.delete(m - 'Born to '.length, m));
    const f = before(e, 'fact');
    e.view.dispatch(e.state.tr.delete(f + 1, f + 2));
    e.view.dispatch(e.state.tr.delete(0, e.state.doc.child(0).nodeSize));
    expect(blocks(e)[0]).toEqual({ uid: B1, content: para(MENTION, { type: 'text', text: ' in ' }, FACT) });
  });

  it('survive undo and redo: each step back gives exactly the document before it', () => {
    const e = open(start());
    const states = [JSON.stringify(blocks(e))];
    const step = (f: () => void) => {
      e.view.dispatch(closeHistory(e.state.tr)); // each step its own undo group
      f();
      states.push(JSON.stringify(blocks(e)));
    };
    step(() => {
      caret(e, before(e, 'mention') + 1);
      press(e, 'Enter'); // split after the mention
    });
    step(() => {
      caret(e, before(e, 'fact') + 1);
      type(e, ' then');
    });
    step(() => {
      const m = before(e, 'mention');
      e.view.dispatch(e.state.tr.delete(m - 3, m)); // words beside the mention
    });
    expect(new Set(states).size).toBe(4);
    for (let i = states.length - 2; i >= 0; i--) {
      expect(press(e, 'z', { ctrl: true })).toBe(true);
      expect(JSON.stringify(blocks(e))).toBe(states[i]);
    }
    for (let i = 1; i < states.length; i++) {
      expect(press(e, 'y', { ctrl: true })).toBe(true);
      // The uid the split made comes back with redo, not a new one.
      expect(JSON.stringify(blocks(e))).toBe(states[i]);
    }
    expect(press(e, 'y', { ctrl: true })).toBe(false); // nothing left to redo
  });
});

describe('block uids and block commands', () => {
  it('a new block gets its permanent uid at once', () => {
    const e = open(start());
    caret(e, e.state.doc.content.size - 1); // end of the last paragraph
    press(e, 'Enter');
    type(e, 'New words');
    const b = blocks(e);
    expect(b).toHaveLength(3);
    expect(b[2]!.uid).toMatch(UID);
    expect(new Set(b.map((x) => x.uid)).size).toBe(3);
  });

  it('a pasted copy of a block gets a new uid; the original keeps its own', () => {
    const e = open(start());
    const first = e.state.doc.child(0);
    e.view.dispatch(e.state.tr.insert(e.state.doc.content.size, first));
    const b = blocks(e);
    expect(b[0]!.uid).toBe(B1);
    expect(b[2]!.uid).toMatch(UID);
    expect(b[2]!.uid).not.toBe(B1);
    expect(b[2]!.content).toEqual(b[0]!.content);
  });

  it('moving a block up or down keeps every uid; changing its kind keeps its uid and words', () => {
    const e = open(start());
    caret(e, e.state.doc.content.size - 3); // in the second paragraph
    expect(press(e, 'ArrowUp', { alt: true, shift: true })).toBe(true);
    expect(blocks(e).map((b) => b.uid)).toEqual([B2, B1]);
    expect(press(e, 'ArrowDown', { alt: true, shift: true })).toBe(true);
    expect(blocks(e).map((b) => b.uid)).toEqual([B1, B2]);
    caret(e, 3);
    expect(setKind('h2')(e.state, e.view.dispatch)).toBe(true);
    expect(blocks(e)[0]).toEqual({
      uid: B1,
      content: { type: 'heading', level: 2, content: (start()[0]!.content as { content: unknown }).content },
    });
    expect(setKind('bullets')(e.state, e.view.dispatch)).toBe(true);
    expect(blocks(e)[0]!.uid).toBe(B1);
    expect(blocks(e)[0]!.content.type).toBe('list');
  });

  it('Enter in a list makes a new item; on an empty last item it leaves the list', () => {
    const e = open([
      {
        uid: B1,
        content: {
          type: 'list',
          ordered: false,
          items: [{ content: [{ type: 'text', text: 'One' }] }],
        },
      },
    ]);
    caret(e, 6); // end of "One"
    press(e, 'Enter');
    type(e, 'Two');
    press(e, 'Enter');
    press(e, 'Enter');
    type(e, 'After');
    const b = blocks(e);
    expect(b[0]).toEqual({
      uid: B1,
      content: {
        type: 'list',
        ordered: false,
        items: [{ content: [{ type: 'text', text: 'One' }] }, { content: [{ type: 'text', text: 'Two' }] }],
      },
    });
    expect(b[1]!.content).toEqual(para({ type: 'text', text: 'After' }));
    expect(b[1]!.uid).toMatch(UID);
  });

  it('bold, italic and the rest from the keyboard', () => {
    const e = open([{ uid: B1, content: para({ type: 'text', text: 'word' }) }]);
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, 1, 5)));
    press(e, 'b', { ctrl: true });
    press(e, 'i', { ctrl: true });
    expect(blocks(e)[0]!.content).toEqual(para({ type: 'text', text: 'word', marks: ['bold', 'italic'] }));
  });
});
