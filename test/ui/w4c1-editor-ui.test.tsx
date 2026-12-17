// @vitest-environment jsdom
/**
 * W4c.1 (ADR 0122): the owner's editor in the reader, in the browser's place (jsdom). The fake API answers from the
 * real functions (the reader's, and the editor's own in src/wiki/owner-edit.ts) over the reader world, so every
 * payload is the server's own.
 *
 * - No edit mode: clicking a passage opens the document for editing where it stands; saving (Ctrl/⌘+S) makes one
 *   revision by the owner, and closing shows the saved words.
 * - An unsaved edit survives a reload as a local draft, said so, and is brought back.
 * - Someone else's change to the same passage, made while the owner edits it: shown beside the owner's version at
 *   save, nothing saved until the owner chooses (take theirs here); never overwritten silently.
 * - Someone else's change to another passage of the document: brought in, and the owner's save keeps it.
 * - Leaving with unsaved changes asks first.
 * - W4h.2 (FB-064): a mention made in the editor, by linking a suggested name or by typing @, keeps the marks of its
 *   words (link and code aside), and the saved block carries them.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
import { buildReaderWorld } from '../wiki/reader-world.js';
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
beforeEach(() => {
  let t = Date.UTC(2026, 11, 14);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: false });
  buildReaderWorld(svc, W);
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
      const b = c.body as { document: string; base: Record<string, number> };
      return changesSince(svc, W, b.document, b.base);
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

const bio = () =>
  svc.db
    .prepare<[], { uid: string }>("SELECT uid FROM documents WHERE name = 'Biography' AND deleted = 0")
    .get()!.uid;
const blocksOf = (doc: string) => svc.document(doc).blocks;

async function openEditorOn(text: string | RegExp) {
  const doc = await screen.findByTestId('wiki-document');
  await waitFor(() => expect(doc).toHaveTextContent(text));
  const passage = within(doc).getByText(text);
  fireEvent.click(passage);
  await screen.findByTestId('doc-editor', {}, { timeout: 5000 });
  const box = await screen.findByRole('textbox', { name: 'Document text' });
  const editor = editorOf(box)!;
  expect(editor).toBeDefined();
  return editor;
}

/** The keys of the drafts kept in the browser. */
function draftKeys(): string[] {
  return Object.keys(window.localStorage).filter((k) => k.startsWith('lkb.wiki.draft:'));
}

/** Types words at the start of the block holding `text`, as input would. */
function typeAt(editor: NonNullable<ReturnType<typeof editorOf>>, text: string, words: string) {
  let at = -1;
  editor.state.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text?.includes(text)) at = pos;
    return at < 0;
  });
  expect(at).toBeGreaterThan(-1);
  editor.view.dispatch(editor.state.tr.insertText(words, at));
}

describe('the editor in the reader', () => {
  it('opens where the owner clicks; Ctrl+S saves one revision by the owner; Done shows the saved words', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    // The caret is in the passage clicked.
    expect(editor.state.selection.$from.parent.textContent).toBe('Early life');
    typeAt(editor, 'Early life', 'Her ');
    expect(await screen.findByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    const saves = api.find('POST', '/wiki/edit/save');
    expect(saves).toHaveLength(1);
    expect((saves[0]!.body as { blocks: unknown[] }).blocks).toHaveLength(1);
    const heading = blocksOf(bio()).find((b) => b.content.type === 'heading')!;
    expect(heading.content).toMatchObject({ content: [{ type: 'text', text: 'Her Early life' }] });
    const rev = svc.db
      .prepare<[], { author: string }>('SELECT author FROM revisions ORDER BY id DESC LIMIT 1')
      .get()!;
    expect(rev.author).toBe('owner');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByTestId('doc-editor')).toBeNull());
    expect(await screen.findByTestId('wiki-document')).toHaveTextContent('Her Early life');
  });

  it('keeps an unsaved edit as a draft through a reload, says so, and brings it back', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Draft: ');
    // W4c.4: the draft is the section's, kept under the document's key and the section's first passage.
    await waitFor(() => expect(draftKeys()).toHaveLength(1));
    expect(draftKeys()[0]).toMatch(new RegExp(`^lkb\\.wiki\\.draft:live:${bio()}#b_`));
    // The page goes (a reload); nothing was saved.
    cleanup();
    expect(blocksOf(bio())[0]!.content).toMatchObject({ content: [{ text: 'Early life' }] });
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const note = await screen.findByText(/You have an unsaved edit of a section of this document/);
    fireEvent.click(within(note).getByRole('button', { name: 'Go back to it' }));
    expect(await screen.findByText(/Your unsaved edit from .* is back/)).toBeInTheDocument();
    const again = editorOf(await screen.findByRole('textbox', { name: 'Document text' }))!;
    expect(again.state.doc.textContent).toContain('Draft: Early life');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    expect(blocksOf(bio())[0]!.content).toMatchObject({ content: [{ text: 'Draft: Early life' }] });
    expect(draftKeys()).toEqual([]);
  });

  it('shows an agent’s change to the same passage beside the owner’s; nothing is saved until the owner chooses', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Mine: ');
    // Meanwhile an agent (the nightly sweep, say) changes the same passage.
    const heading = blocksOf(bio()).find((b) => b.content.type === 'heading')!;
    svc.edit(W, AGENT, [
      {
        op: 'edit_block',
        block: heading.uid,
        content: { type: 'heading', level: 2, content: [{ type: 'text', text: 'Theirs: Early years' }] },
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const clash = await screen.findByRole('region', { name: 'A passage changed by someone else' });
    expect(clash).toHaveTextContent('This passage was changed by an agent');
    expect(within(clash).getByRole('heading', { name: 'Yours' }).parentElement).toHaveTextContent(
      'Mine: Early life',
    );
    expect(within(clash).getByRole('heading', { name: 'Theirs' }).parentElement).toHaveTextContent(
      'Theirs: Early years',
    );
    // Nothing saved: the agent's words stand.
    expect(blocksOf(bio()).find((b) => b.uid === heading.uid)!.content).toMatchObject({
      content: [{ text: 'Theirs: Early years' }],
    });
    // Saving again before choosing is refused, in words.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Choose what to keep for each passage/)).toBeInTheDocument();
    fireEvent.click(within(clash).getByRole('button', { name: 'Take theirs' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /changed by someone else/ })).toBeNull());
    expect(editor.state.doc.textContent).toContain('Theirs: Early years');
    expect(editor.state.doc.textContent).not.toContain('Mine:');
  });

  it('“keep mine” saves the owner’s version over the agent’s, knowingly', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Mine: ');
    const heading = blocksOf(bio()).find((b) => b.content.type === 'heading')!;
    svc.edit(W, AGENT, [
      {
        op: 'edit_block',
        block: heading.uid,
        content: { type: 'heading', level: 2, content: [{ type: 'text', text: 'Theirs' }] },
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const clash = await screen.findByRole('region', { name: 'A passage changed by someone else' });
    fireEvent.click(within(clash).getByRole('button', { name: 'Keep mine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    expect(blocksOf(bio()).find((b) => b.uid === heading.uid)!.content).toMatchObject({
      content: [{ text: 'Mine: Early life' }],
    });
  });

  it('brings in an agent’s change to another passage; the owner’s save keeps it', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Mine: ');
    const other = blocksOf(bio()).find((b) => JSON.stringify(b.content).includes('by most accounts'))!;
    svc.edit(W, AGENT, [
      {
        op: 'edit_block',
        block: other.uid,
        content: { type: 'paragraph', content: [{ type: 'text', text: 'An agent rewrote this passage.' }] },
      },
    ]);
    fireEvent.focus(window);
    expect(
      await screen.findByText(/A passage was changed by an agent while you were editing/),
    ).toBeInTheDocument();
    await waitFor(() => expect(editor.state.doc.textContent).toContain('An agent rewrote this passage.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    const now = blocksOf(bio());
    expect(now.find((b) => b.uid === other.uid)!.content).toMatchObject({
      content: [{ text: 'An agent rewrote this passage.' }],
    });
    expect(now.find((b) => b.content.type === 'heading')!.content).toMatchObject({
      content: [{ text: 'Mine: Early life' }],
    });
  });

  it('asks before leaving with unsaved changes', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'x');
    await screen.findByText('Unsaved changes');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(screen.getByRole('link', { name: 'Browse' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/unsaved changes/));
    expect(window.location.pathname).toBe('/ui/w/Mehrana%20al-Khalid');
    expect(screen.getByTestId('doc-editor')).toBeInTheDocument();
    confirm.mockRestore();
  });
});

describe('mentions and new names in the editor', () => {
  it('@ offers entities by every name, an earlier one labelled “formerly”, with their types; choosing one links it', async () => {
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'With @Mehrana al-K');
    // The caret after the typed words.
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1 + 'With @Mehrana al-K'.length)),
    );
    const list = await screen.findByRole('listbox', { name: 'Entities to mention' });
    const option = await within(list).findByRole('option', { name: /Mehrana the Twice-Born/ });
    expect(option).toHaveTextContent('formerly Mehrana al-Khalid');
    expect(option).toHaveTextContent('Character');
    // The arrows move through the list; choosing the person by an earlier name writes those words.
    fireEvent.keyDown(editor.view.dom, { key: 'ArrowDown' });
    fireEvent.mouseDown(option);
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    const mentions: Record<string, unknown>[] = [];
    editor.state.doc.child(0).descendants((n) => {
      if (n.type.name === 'mention') mentions.push(n.attrs);
    });
    const person = svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE display_name = 'Mehrana the Twice-Born'")
      .get()!.uid;
    expect(mentions).toEqual([{ entity: person, words: 'Mehrana al-Khalid', follow: false }]);
    expect(
      (editor.state.doc.child(0).toJSON() as { content: { type: string; text?: string }[] }).content,
    ).toMatchObject([
      { type: 'text', text: 'With ' },
      { type: 'mention' },
      { type: 'text', text: ' Early life' },
    ]);
  });

  it('offers a new name for linking, a stub or “not an entity”, none required; the choice goes with the save', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'by most accounts', ' and a friend of Ysolde Varn');
    // W4c.4: the toolbar counts the new names; the count opens the list.
    fireEvent.click(await screen.findByRole('button', { name: '1 new name' }, { timeout: 5000 }));
    const panel = await screen.findByRole('dialog', { name: 'New names' });
    expect(panel).toHaveTextContent('“Ysolde Varn”');
    fireEvent.change(within(panel).getByLabelText('Type of the stub for Ysolde Varn'), {
      target: { value: 'character' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Make a stub' }));
    expect(
      await within(panel).findByText(/Will be a new stub \(character\) when you save/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    expect((api.find('POST', '/wiki/edit/save')[0]!.body as { names: unknown }).names).toEqual([
      { name: 'Ysolde Varn', stub: { type: 'character' } },
    ]);
    const stub = svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE display_name = 'Ysolde Varn'")
      .get();
    expect(stub).toBeDefined();
  });
});

describe('W4h.2 (ADR 0147, FB-064): a mention made in the editor keeps the marks of its words', () => {
  type Inline = { type: string; text?: string; entity?: string; marks?: string[] };
  /** The person (not an incarnation of the same name). */
  const uidOf = (name: string) =>
    svc.db
      .prepare<[string], { uid: string }>(
        "SELECT uid FROM entities WHERE display_name = ? AND type_key = 'character'",
      )
      .get(name)!.uid;
  /** The position of the start of the text node holding `text`. */
  function textAt(editor: NonNullable<ReturnType<typeof editorOf>>, text: string): number {
    let at = -1;
    editor.state.doc.descendants((n, pos) => {
      if (at < 0 && n.isText && n.text?.includes(text)) at = pos;
      return at < 0;
    });
    expect(at).toBeGreaterThan(-1);
    return at;
  }
  /** The inline content of the saved block (as the save sent it, and as the wiki now holds it) with these words. */
  function savedWith(api: ReturnType<typeof installApi>, words: string) {
    const holds = (c: { content?: Inline[] }) => (c.content ?? []).some((i) => i.text === words);
    const sent = (
      api.find('POST', '/wiki/edit/save')[0]!.body as { blocks: { content: { content?: Inline[] } }[] }
    ).blocks
      .map((b) => b.content)
      .find(holds);
    const stored = blocksOf(bio())
      .map((b) => b.content as unknown as { content?: Inline[] })
      .find(holds);
    return { sent: sent?.content, stored: stored?.content };
  }

  it('a bold name linked from the suggestions stays bold, in the editor and in the saved block', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    const S = editor.schema;
    const at = textAt(editor, 'by most accounts');
    editor.view.dispatch(
      editor.state.tr.insert(at, [
        S.text('A friend of '),
        S.text('Tarek Voss', [S.marks.bold!.create()]),
        S.text('; '),
      ]),
    );
    fireEvent.click(await screen.findByRole('button', { name: /^\d+ new names?$/ }, { timeout: 5000 }));
    const panel = await screen.findByRole('dialog', { name: 'New names' });
    fireEvent.click(within(panel).getByRole('button', { name: /^Link to Tarek Voss/ }));
    const tarek = uidOf('Tarek Voss');
    const mentions: { entity: unknown; marks: string[] }[] = [];
    editor.state.doc.descendants((n) => {
      if (n.type.name === 'mention')
        mentions.push({ entity: n.attrs.entity, marks: n.marks.map((m) => m.type.name) });
    });
    expect(mentions).toContainEqual({ entity: tarek, marks: ['bold'] });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    const { sent, stored } = savedWith(api, 'A friend of ');
    for (const content of [sent, stored])
      expect(content).toEqual(
        expect.arrayContaining([
          { type: 'text', text: 'A friend of ' },
          expect.objectContaining({ type: 'mention', entity: tarek, marks: ['bold'] }),
        ]),
      );
  });

  it('a mention typed with @ inside italics is italic, and so is the space after it; the saved block says so', async () => {
    const api = installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    const S = editor.schema;
    const at = textAt(editor, 'by most accounts');
    const typed = 'Sworn to @Tarek V';
    editor.view.dispatch(editor.state.tr.insert(at, S.text(typed, [S.marks.italic!.create()])));
    // The caret after the typed words, inside the italic run.
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at + typed.length)),
    );
    const list = await screen.findByRole('listbox', { name: 'Entities to mention' });
    fireEvent.mouseDown(await within(list).findByRole('option', { name: /Tarek Voss.*Character/ }));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    const tarek = uidOf('Tarek Voss');
    const block = editor.state.doc.resolve(at).parent;
    const inline = (
      block.toJSON() as { content: { type: string; text?: string; marks?: { type: string }[] }[] }
    ).content.map((c) => ({
      type: c.type,
      ...(c.text ? { text: c.text } : {}),
      marks: (c.marks ?? []).map((m) => m.type),
    }));
    const from = inline.findIndex((c) => c.text === 'Sworn to ');
    expect(inline.slice(from, from + 3)).toEqual([
      { type: 'text', text: 'Sworn to ', marks: ['italic'] },
      { type: 'mention', marks: ['italic'] },
      { type: 'text', text: ' ', marks: ['italic'] },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as r_/)).toBeInTheDocument();
    const { sent, stored } = savedWith(api, 'Sworn to ');
    for (const content of [sent!, stored!]) {
      const i = content.findIndex((c) => c.text === 'Sworn to ');
      expect(content.slice(i, i + 3)).toEqual([
        { type: 'text', text: 'Sworn to ', marks: ['italic'] },
        expect.objectContaining({ type: 'mention', entity: tarek, words: 'Tarek Voss', marks: ['italic'] }),
        { type: 'text', text: ' ', marks: ['italic'] },
      ]);
    }
  });
});
