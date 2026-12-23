// @vitest-environment jsdom
/**
 * W4c.4 (ADR 0125): a section edited where it stands, in the browser's place (jsdom), over the reader world's largest
 * document ("A history of Arka": eight eras, each a heading, six passages, a subheading and six more). The fake API
 * answers from the real functions, so every payload is the server's own.
 *
 * - The section rule (`sectionOf`), the page's passages (`passagesInPage`) and where a floating panel goes (`placeAt`).
 * - Clicking a passage opens its section, and only it, where it stands: the reading text before and after it stays,
 *   the section's own passages make way for the editor, and the save sends the section alone with its neighbours.
 * - A draft is the section's: kept under its own key, and brought back to the same section.
 * - A conflict is shown at the passage in conflict, inside the editor.
 * - The new names: a count on the toolbar opens the list; choosing one highlights its words in the text.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { TextSelection } from '@tiptap/pm/state';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import {
  changesSince,
  EditConflictError,
  editorDocument,
  editorRefs,
  mentionChoices,
  namesToOffer,
  saveDocument,
} from '../../src/wiki/owner-edit.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { editorOf } from '../../ui/src/editor/behaviour.js';
import { anchorOf, placeAt } from '../../ui/src/editor/floating.js';
import { passagesInPage, sectionOf, type Passage } from '../../ui/src/editor/sections.js';
import { addLongDocument, buildReaderWorld, type LongDocument } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

// jsdom has no layout: ProseMirror's scrolling into view asks a range for its rectangles.
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
if (!('getClientRects' in Range.prototype)) Object.assign(Range.prototype, { getClientRects: noRects });
if (!('getBoundingClientRect' in Range.prototype))
  Object.assign(Range.prototype, { getBoundingClientRect: () => new DOMRect() });

const W = 'arkona';
const AGENT = { author: 'mcp:chat/writer' };
let svc: WikiService;
let long: LongDocument;
beforeEach(() => {
  let t = Date.UTC(2026, 11, 14);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: false });
  long = addLongDocument(svc, W, buildReaderWorld(svc, W));
  window.localStorage.clear();
});

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const answer = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    if (e instanceof EditConflictError)
      return {
        status: 409,
        body: { error: { code: 'EDIT_CONFLICT', message: e.message, conflicts: e.conflicts, refs: e.refs } },
      };
    if (e instanceof WikiError)
      return {
        status: e.code === 'NOT_FOUND' ? 404 : 400,
        body: { error: { code: e.code, message: e.message } },
      };
    throw e;
  }
};

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': (_c: Call) => ({
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
    writable: true,
    // As the route gives them: the wiki's own types.
    types: svc.db
      .prepare<[], { key: string }>('SELECT DISTINCT key FROM types ORDER BY key')
      .all()
      .map((r) => ({ key: r.key, label: r.key })),
  }),
  'GET /wiki/read/entity': (c: Call) =>
    answer(() => ({ wiki: 'live', ...entityPage(svc, W, query(c).ref!, readDate(svc, W, undefined)) })),
  'GET /wiki/read/document': (c: Call) => answer(() => renderDocument(svc, W, query(c).uid!)),
  'GET /wiki/edit/document': (c: Call) =>
    answer(() => ({ ...editorDocument(svc, W, query(c).uid!), which: 'live', writable: true })),
  'POST /wiki/edit/changes': (c: Call) =>
    answer(() => {
      const b = c.body as { document: string; base: Record<string, number>; section?: boolean };
      return changesSince(svc, W, b.document, b.base, b.section ? { section: true } : {});
    }),
  'POST /wiki/edit/save': (c: Call) => answer(() => saveDocument(svc, W, c.body as never)),
  'POST /wiki/edit/names': (c: Call) =>
    answer(() => {
      const b = c.body as { document: string; blocks: { uid: string; content: unknown }[] };
      return { names: namesToOffer(svc, W, b.document, b.blocks) };
    }),
  'POST /wiki/edit/refs': (c: Call) =>
    answer(() => editorRefs(svc, svc.wiki(W).id, c.body as { entities: string[]; facts: string[] })),
  'GET /wiki/edit/mentions': (c: Call) =>
    answer(() => ({ choices: mentionChoices(svc, W, query(c).q ?? '') })),
});

const blocksOf = (doc: string) => svc.document(doc).blocks;
const textOf = (b: { content: unknown }) => JSON.stringify(b.content);
/** The blocks of era `i` (0-based): its heading, six passages, its subheading and six more. */
const era = (i: number) => long.blocks.slice(i * 14, i * 14 + 14);
const draftKeys = () => Object.keys(window.localStorage).filter((k) => k.startsWith('lkb.wiki.draft:'));

/** Opens Arka's history and clicks the passage holding `text`. */
async function openSectionAt(text: RegExp) {
  renderApp('/ui/w/Arka');
  // R2.2 (ADR 0152): Arka's one document opens first. FB-135: the Salahad Desert lies within Arka, so a Holders and
  // members tab stands beside it.
  expect(await screen.findByRole('tab', { name: /A history of Arka/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const doc = await screen.findByTestId('wiki-document');
  await waitFor(() => expect(doc).toHaveTextContent('Arka in the present'));
  fireEvent.click(within(doc).getByText(text));
  const box = await screen.findByRole('textbox', { name: 'Document text' }, { timeout: 5000 });
  const editor = editorOf(box)!;
  expect(editor).toBeDefined();
  return { doc, editor };
}

function typeAt(editor: NonNullable<ReturnType<typeof editorOf>>, text: string, words: string) {
  let at = -1;
  editor.state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text?.includes(text)) at = pos;
    return at < 0;
  });
  expect(at).toBeGreaterThan(-1);
  editor.view.dispatch(editor.state.tr.insertText(words, at));
}

describe('the section rule', () => {
  const h = (uid: string, level: number): Passage => ({ uid, level });
  const p = (uid: string): Passage => ({ uid, level: null });
  // intro · Youth (h2) · y1 · Lute (h3) · l1 · Marriage (h2) · m1
  const doc = [p('intro'), h('youth', 2), p('y1'), h('lute', 3), p('l1'), h('marriage', 2), p('m1')];

  it('is the deepest heading section the passage sits in, to the next heading of the same or a higher level', () => {
    expect(sectionOf(doc, 'l1')).toEqual({
      start: 'lute',
      uids: ['lute', 'l1'],
      after: 'y1',
      before: 'marriage',
    });
    expect(sectionOf(doc, 'y1')).toEqual({
      start: 'youth',
      uids: ['youth', 'y1', 'lute', 'l1'],
      after: 'intro',
      before: 'marriage',
    });
  });

  it('opens a heading’s own section when the heading is clicked; the last runs to the end', () => {
    expect(sectionOf(doc, 'youth')!.uids).toEqual(['youth', 'y1', 'lute', 'l1']);
    expect(sectionOf(doc, 'marriage')).toEqual({
      start: 'marriage',
      uids: ['marriage', 'm1'],
      after: 'l1',
      before: null,
    });
  });

  it('is the passage alone before the first heading, and in a document without headings', () => {
    expect(sectionOf(doc, 'intro')).toEqual({
      start: 'intro',
      uids: ['intro'],
      after: null,
      before: 'youth',
    });
    expect(sectionOf([p('a'), p('b'), p('c')], 'b')).toEqual({
      start: 'b',
      uids: ['b'],
      after: 'a',
      before: 'c',
    });
    expect(sectionOf(doc, 'gone')).toBeNull();
  });

  it('reads the passages of the page as the reader draws them', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<p id="b_1">a</p><h2 id="b_2">b</h2><div class="frame"><p id="b_3">c</p></div><h3 id="b_4">d</h3><figure>x</figure>';
    expect(passagesInPage(root)).toEqual([
      { uid: 'b_1', level: null },
      { uid: 'b_2', level: 2 },
      { uid: 'b_3', level: null },
      { uid: 'b_4', level: 3 },
    ]);
  });
});

describe('where a floating panel goes', () => {
  const view = { width: 400, height: 800 };
  it('goes below its anchor when there is room', () => {
    expect(placeAt({ left: 50, top: 100, bottom: 120 }, { width: 200, height: 300 }, view)).toEqual({
      left: 50,
      top: 126,
      above: false,
    });
  });
  it('flips above near the bottom of the viewport, and keeps inside it at the right', () => {
    const at = placeAt({ left: 380, top: 700, bottom: 720 }, { width: 200, height: 300 }, view);
    expect(at.above).toBe(true);
    expect(at.top + 300).toBeLessThanOrEqual(700);
    expect(at.left + 200).toBeLessThanOrEqual(view.width - 8);
  });
  it('scrolls inside, never past an edge, when taller than either side', () => {
    const at = placeAt({ left: 10, top: 390, bottom: 410 }, { width: 600, height: 2000 }, view);
    expect(at.maxHeight).toBeDefined();
    expect(at.top).toBeGreaterThanOrEqual(8);
    expect(at.top + at.maxHeight!).toBeLessThanOrEqual(view.height - 8);
    expect(at.left).toBe(8);
  });
  it('keeps a panel inside the window when its anchor has scrolled out of view', () => {
    const below = placeAt({ left: 10, top: 1350, bottom: 1370 }, { width: 200, height: 90 }, view);
    expect(below.top).toBe(view.height - 8 - 90);
    const above = placeAt({ left: 10, top: -400, bottom: -380 }, { width: 200, height: 90 }, view);
    expect(above.top).toBe(8);
  });
  it('has nothing to place by without a layout', () => {
    expect(anchorOf({ left: 0, top: 0, bottom: 0, right: 0 })).toBeNull();
    expect(anchorOf(null)).toBeNull();
    expect(anchorOf({ left: 3, top: 4, bottom: 20 })).toEqual({ left: 3, top: 4, bottom: 20 });
  });
});

describe('a section edited where it stands', () => {
  it('opens only the clicked passage’s section, where it stands; the save sends the section alone', async () => {
    const api = installApi(routes());
    const { doc, editor } = await openSectionAt(/^The coming of the desert, passage 2\./);
    const third = era(2);
    // The editor holds the era: its heading, its passages, its subsection.
    const held = [...editor.view.dom.querySelectorAll('[id^="b_"]')].map((e) => e.id);
    expect(held.filter((u) => long.blocks.includes(u))).toEqual(third);
    // It stands where the era stood: after the second era's last passage, before the fourth era's heading.
    const mount = screen.getByTestId('section-editor');
    expect(doc.contains(mount)).toBe(true);
    const shown = (uid: string) => {
      const el = doc.querySelector<HTMLElement>(`[id="${uid}"]`)!;
      return el.style.display !== 'none' && !mount.contains(el);
    };
    let before = mount.previousElementSibling as HTMLElement;
    while (before && before.style.display === 'none') before = before.previousElementSibling as HTMLElement;
    expect(before.id).toBe(era(1)[13]);
    for (const u of third) expect(shown(u)).toBe(false);
    for (const u of [...era(1), ...era(3)]) expect(shown(u)).toBe(true);
    expect(
      screen.getByText(/Editing a section: the rest of the document reads as it was/),
    ).toBeInTheDocument();

    // Meanwhile an agent changes a passage of the first era; the owner saves the third.
    const firstPassage = era(0)[1]!;
    svc.edit(W, AGENT, [
      {
        op: 'edit_block',
        block: firstPassage,
        content: { type: 'paragraph', content: [{ type: 'text', text: 'An agent’s words.' }] },
      },
    ]);
    const untouched = blocksOf(long.document).filter((b) => !third.includes(b.uid));
    typeAt(editor, 'The coming of the desert, passage 2.', 'Mine: ');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    const sent = api.find('POST', '/wiki/edit/save')[0]!.body as {
      order: string[];
      blocks: { uid: string }[];
      base: Record<string, number>;
      section: { after: string | null; before: string | null };
    };
    expect(sent.order).toEqual(third);
    expect(Object.keys(sent.base).sort()).toEqual([...third].sort());
    expect(sent.blocks.map((b) => b.uid)).toEqual([third[2]]);
    expect(sent.section).toEqual({ after: era(1)[13], before: era(3)[0] });
    // Outside the section, every passage is as it was, the agent's change included; inside, the owner's words.
    const now = blocksOf(long.document);
    expect(now.filter((b) => !third.includes(b.uid))).toEqual(untouched);
    expect(textOf(now.find((b) => b.uid === firstPassage)!)).toContain('An agent’s words.');
    expect(textOf(now.find((b) => b.uid === third[2])!)).toContain(
      'Mine: The coming of the desert, passage 2.',
    );
    expect(now.map((b) => b.uid)).toEqual(long.blocks);
  });

  it('keeps an unsaved section as its own draft, and brings it back to the same section', async () => {
    installApi(routes());
    const { editor } = await openSectionAt(/^The founding of Ashar, passage 4\./);
    typeAt(editor, 'The founding of Ashar, passage 4.', 'Draft: ');
    await waitFor(() => expect(draftKeys()).toEqual([`lkb.wiki.draft:live:${long.document}#${era(3)[0]}`]));
    cleanup();
    installApi(routes());
    renderApp('/ui/w/Arka');
    expect(await screen.findByRole('tab', { name: /A history of Arka/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const note = await screen.findByText(/You have an unsaved edit of a section of this document/);
    fireEvent.click(within(note).getByRole('button', { name: 'Go back to it' }));
    const again = editorOf(await screen.findByRole('textbox', { name: 'Document text' }, { timeout: 5000 }))!;
    expect(again.state.doc.textContent).toContain('Draft: The founding of Ashar, passage 4.');
    expect(again.state.doc.textContent).not.toContain('The coming of the desert');
    expect(screen.getByTestId('section-editor')).toBeInTheDocument();
  });

  it('“Edit the whole document” opens the whole of it', async () => {
    installApi(routes());
    const { editor } = await openSectionAt(/^Arka in the present, passage 1\./);
    expect(editor.state.doc.textContent).not.toContain('The first settlements');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Edit the whole document' }));
    await waitFor(() => expect(screen.queryByTestId('section-editor')).toBeNull());
    const whole = editorOf(await screen.findByRole('textbox', { name: 'Document text' }, { timeout: 5000 }))!;
    await waitFor(() => expect(whole.state.doc.textContent).toContain('The first settlements'));
  });

  it('shows a conflict at the passage in conflict', async () => {
    installApi(routes());
    const { editor } = await openSectionAt(/^The years of rivalry, passage 3\./);
    const target = era(4)[3]!;
    typeAt(editor, 'The years of rivalry, passage 3.', 'Mine: ');
    svc.edit(W, AGENT, [
      {
        op: 'edit_block',
        block: target,
        content: { type: 'paragraph', content: [{ type: 'text', text: 'Theirs.' }] },
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const clash = await screen.findByRole('region', { name: 'A passage changed by someone else' });
    const at = clash.closest('.editor-at-passage')!;
    expect(at).not.toBeNull();
    expect(editor.view.dom.contains(at)).toBe(true);
    expect(at.previousElementSibling?.id).toBe(target);
  });

  it('counts the new names on the toolbar; the list opens from it, and a name chosen is highlighted in the text', async () => {
    installApi(routes());
    const { editor } = await openSectionAt(/^The Battle of Red Ford, passage 1\./);
    typeAt(
      editor,
      'The Battle of Red Ford, passage 1.',
      'In that year a friend of Ysolde Varn fought there. ',
    );
    const count = await screen.findByRole('button', { name: '1 new name' }, { timeout: 5000 });
    expect(count).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(count);
    const list = await screen.findByRole('dialog', { name: 'New names' });
    fireEvent.click(within(list).getByRole('button', { name: 'Show “Ysolde Varn” in the text' }));
    await waitFor(() => expect(editor.view.dom.querySelector('.name-highlight')).not.toBeNull());
    expect(editor.view.dom.querySelector('.name-highlight')!.textContent).toBe('Ysolde Varn');
    fireEvent.click(within(list).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(editor.view.dom.querySelector('.name-highlight')).toBeNull());
  });
  it('Enter on the suggestions picks the entity, and does not split the passage (the keys reach the list)', async () => {
    installApi(routes());
    const { editor } = await openSectionAt(/^Arka in the present, passage 2\./);
    const words = 'Near @Ashar C';
    typeAt(editor, 'Arka in the present, passage 2.', words);
    let at = -1;
    editor.state.doc.descendants((n, pos) => {
      if (at < 0 && n.isText && n.text?.startsWith(words)) at = pos;
      return at < 0;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at + words.length)),
    );
    const list = await screen.findByRole('listbox', { name: 'Entities to mention' });
    await within(list).findByRole('option', { name: /Ashar City/ });
    const passages = editor.state.doc.childCount;
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(editor.state.doc.childCount).toBe(passages);
    const mentions: string[] = [];
    editor.state.doc.descendants((n) => {
      if (n.type.name === 'mention') mentions.push(String(n.attrs.words));
      return true;
    });
    expect(mentions).toEqual(['Ashar City']);
  });
});
