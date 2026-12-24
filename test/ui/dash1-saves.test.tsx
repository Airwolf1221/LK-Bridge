// @vitest-environment jsdom
/**
 * DASH-1 (brief #323): saving never drops what the owner types meanwhile, and never says “not saved” of something that
 * was. The fake API answers from the real editor and question functions over the reader world; a save's reply can be
 * held back (the owner types meanwhile) or lost (after the change was made, or before).
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
import { ApiError, api as bridge, DROPPED_CHANGE } from '../../ui/src/api.js';
import { editorOf } from '../../ui/src/editor/behaviour.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
if (!('getClientRects' in Range.prototype)) Object.assign(Range.prototype, { getClientRects: noRects });
if (!('getBoundingClientRect' in Range.prototype))
  Object.assign(Range.prototype, { getBoundingClientRect: () => new DOMRect() });

const W = 'arkona';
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
  'GET /wiki/read/info': () => ({
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
    writable: true,
    types: [],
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

/**
 * The fake bridge with the reply to one kind of request in the tester's hands: `hold` keeps the reply until released
 * (the change is made at once); `lose` makes the change then drops the reply; `refuse` drops it before the change.
 */
function withReplies(pathOf: string) {
  const inner = globalThis.fetch;
  let mode: 'hold' | 'lose' | 'refuse' | null = null;
  let release: () => void = () => undefined;
  const seen: number[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const hit = (init?.method ?? 'GET') === 'POST' && url.includes(pathOf);
    if (!hit || mode === null) return inner(input, init);
    const now = mode;
    mode = null;
    seen.push(1);
    if (now === 'refuse') return Promise.reject(new TypeError('Failed to fetch'));
    const res = inner(input, init);
    if (now === 'lose') return res.then(() => Promise.reject(new TypeError('Failed to fetch')));
    return new Promise<Response>((resolve) => {
      release = () => void res.then(resolve);
    });
  });
  return {
    hold: () => (mode = 'hold'),
    lose: () => (mode = 'lose'),
    refuse: () => (mode = 'refuse'),
    sent: () => seen.length,
    release: () => act(() => release()),
  };
}

const bio = () =>
  svc.db
    .prepare<[], { uid: string }>("SELECT uid FROM documents WHERE name = 'Biography' AND deleted = 0")
    .get()!.uid;
const blocksOf = (doc: string) => svc.document(doc).blocks;
const texts = () => blocksOf(bio()).map((b) => JSON.stringify(b.content));
const draftKeys = () => Object.keys(window.localStorage).filter((k) => k.startsWith('lkb.wiki.draft:'));

async function openEditorOn(text: string) {
  const doc = await screen.findByTestId('wiki-document');
  await waitFor(() => expect(doc).toHaveTextContent(text));
  fireEvent.click(within(doc).getByText(text));
  await screen.findByTestId('doc-editor', {}, { timeout: 5000 });
  return editorOf(await screen.findByRole('textbox', { name: 'Document text' }))!;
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

const addPassage = (editor: NonNullable<ReturnType<typeof editorOf>>, words: string) =>
  editor.view.dispatch(
    editor.state.tr.insert(
      editor.state.doc.content.size,
      editor.schema.nodes.paragraph!.create(null, editor.schema.text(words)),
    ),
  );

const saveButton = () => screen.getByRole('button', { name: 'Save' });

describe('DASH-1 the editor', () => {
  it('DASH-1 words typed during a save stay unsaved, and their draft is kept', async () => {
    installApi(routes());
    const replies = withReplies('/wiki/edit/save');
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Her ');
    await screen.findByText('Unsaved changes');
    replies.hold();
    fireEvent.click(saveButton());
    await waitFor(() => expect(replies.sent()).toBe(1));
    // Typed while the save is on its way.
    typeAt(editor, 'Her Early life', 'Young ');
    replies.release();
    expect(
      await screen.findByText(/^Saved as r_\w+\. What you've typed since isn't saved yet\.$/),
    ).toBeVisible();
    expect(texts().some((t) => t.includes('"Her Early life"'))).toBe(true);
    expect(texts().some((t) => t.includes('Young'))).toBe(false);
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await waitFor(() => expect(draftKeys()).toHaveLength(1));
    // The next save sends them, and only that passage.
    fireEvent.click(saveButton());
    expect(await screen.findByText(/^Saved as r_\w+\.$|^Saved as r_\w+;/)).toBeVisible();
    expect(texts().some((t) => t.includes('"Young Her Early life"'))).toBe(true);
    await waitFor(() => expect(draftKeys()).toEqual([]));
  });

  it('DASH-1 a passage added, and one deleted, during a save stay unsaved; the next save sends them once', async () => {
    const api = installApi(routes());
    const replies = withReplies('/wiki/edit/save');
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Her ');
    await screen.findByText('Unsaved changes');
    const before = editor.state.doc.childCount;
    expect(before).toBeGreaterThan(1);
    const doomed = editor.state.doc.child(before - 1);
    const doomedUid = doomed.attrs.uid as string;
    replies.hold();
    fireEvent.click(saveButton());
    await waitFor(() => expect(replies.sent()).toBe(1));
    // Meanwhile: the last passage deleted, a new one added.
    let pos = 0;
    for (let i = 0; i < before - 1; i++) pos += editor.state.doc.child(i).nodeSize;
    editor.view.dispatch(editor.state.tr.delete(pos, pos + doomed.nodeSize));
    addPassage(editor, 'A passage written during the save.');
    replies.release();
    expect(await screen.findByText(/What you've typed since isn't saved yet/)).toBeVisible();
    expect(blocksOf(bio()).some((b) => b.uid === doomedUid)).toBe(true);
    expect(texts().some((t) => t.includes('written during the save'))).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.find('POST', '/wiki/edit/save')).toHaveLength(2));
    await waitFor(() => expect(texts().filter((t) => t.includes('written during the save'))).toHaveLength(1));
    expect(blocksOf(bio()).some((b) => b.uid === doomedUid)).toBe(false);
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
  });

  it('DASH-1 a reply lost after the change was made: a changed passage counts as saved', async () => {
    const api = installApi(routes());
    const replies = withReplies('/wiki/edit/save');
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Her ');
    await screen.findByText('Unsaved changes');
    replies.lose();
    fireEvent.click(saveButton());
    expect(await screen.findByText(/^Saved\.$/)).toBeVisible();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    await waitFor(() => expect(draftKeys()).toEqual([]));
    // Saving again is "nothing to save", never a conflict or an error.
    fireEvent.click(saveButton());
    expect(await screen.findByText(/Nothing to save/)).toBeVisible();
    expect(screen.queryByRole('region', { name: /changed by someone else/ })).toBeNull();
    expect(api.find('POST', '/wiki/edit/save')).toHaveLength(1);
  });

  it('DASH-1 a reply lost after the change was made: a new passage is not added twice', async () => {
    installApi(routes());
    const replies = withReplies('/wiki/edit/save');
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    addPassage(editor, 'A brand new passage.');
    await screen.findByText('Unsaved changes');
    replies.lose();
    fireEvent.click(saveButton());
    expect(await screen.findByText(/^Saved\.$/)).toBeVisible();
    // More words, then saved: the new passage is changed, not added a second time.
    typeAt(editor, 'A brand new passage.', 'Still ');
    await screen.findByText('Unsaved changes');
    fireEvent.click(saveButton());
    expect(await screen.findByText(/^Saved as r_/)).toBeVisible();
    expect(texts().filter((t) => t.includes('brand new passage'))).toEqual([
      expect.stringContaining('Still A brand new passage.'),
    ]);
  });

  it('DASH-1 a reply lost before the change was made leaves everything unsaved and can be saved again', async () => {
    installApi(routes());
    const replies = withReplies('/wiki/edit/save');
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Her ');
    await screen.findByText('Unsaved changes');
    replies.refuse();
    fireEvent.click(saveButton());
    expect(
      await screen.findByText(/^Not saved: the connection dropped before the change was made/),
    ).toBeVisible();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(draftKeys()).toHaveLength(1);
    fireEvent.click(saveButton());
    expect(await screen.findByText(/^Saved as r_/)).toBeVisible();
    expect(texts().some((t) => t.includes('"Her Early life"'))).toBe(true);
  });

  it('DASH-1 the live update of your own save raises no conflict', async () => {
    installApi(routes());
    const replies = withReplies('/wiki/edit/save');
    renderApp('/ui/w/Mehrana%20al-Khalid');
    const stream = await openStream();
    const editor = await openEditorOn('Early life');
    typeAt(editor, 'Early life', 'Her ');
    await screen.findByText('Unsaved changes');
    replies.hold();
    fireEvent.click(saveButton());
    await waitFor(() => expect(replies.sent()).toBe(1));
    // The save is made; its live update, and a look for others' changes, arrive before its reply.
    const revision = svc.db
      .prepare<[], { uid: string }>(
        "SELECT uid FROM revisions WHERE author = 'owner' ORDER BY id DESC LIMIT 1",
      )
      .get()!.uid;
    act(() => stream.emit('wiki', { change: 'applied', revision, scope: { documents: [bio()] } }));
    fireEvent.focus(window);
    await new Promise((r) => setTimeout(r, 400));
    replies.release();
    expect(await screen.findByText(/^Saved as r_/)).toBeVisible();
    await new Promise((r) => setTimeout(r, 1200));
    expect(screen.queryByText('This passage changed while you were editing')).toBeNull();
    expect(screen.queryByRole('region', { name: /changed by someone else/ })).toBeNull();
    expect(screen.queryByText(/changed by you, elsewhere/)).toBeNull();
  });
});

describe('DASH-1 a lost reply to a change', () => {
  it('says the change may have been saved, and carries a flag', async () => {
    installApi(routes());
    const replies = withReplies('/wiki/questions/');
    replies.refuse();
    const e = await bridge.post('/wiki/questions/q_x/answer', { answer: 'x' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).maybeSaved).toBe(true);
    expect((e as ApiError).message).toContain(DROPPED_CHANGE);
    expect((e as ApiError).message).not.toMatch(/could not be reached/);
  });

  const question = (over: Record<string, unknown> = {}) => ({
    question: 'q_1',
    kind: 'open',
    text: 'Is the tower older than the wall?',
    items: [],
    state: 'open',
    askedBy: 'mcp:Claude desktop/writer',
    createdAt: Date.now() - 60_000,
    ...over,
  });
  const questionRoutes = (stored: { answer: string | null }, answers: () => unknown) => ({
    ...baseRoutes(),
    'GET /wiki/questions': (c: Call) => {
      const q = new URLSearchParams(c.query);
      const now = stored.answer
        ? question({ state: 'answered', answer: stored.answer, answeredAt: Date.now() })
        : question();
      const fits = q.get('state') === 'all' || q.get('state') === now.state;
      return { slug: W, writable: true, total: fits ? 1 : 0, questions: fits ? [now] : [] };
    },
    'POST /wiki/questions/q_1/answer': answers,
  });

  for (const made of [true, false])
    it(`DASH-1 a reply lost ${made ? 'after' : 'before'} the answer was made: the question is read again`, async () => {
      const stored: { answer: string | null } = { answer: null };
      installApi(questionRoutes(stored, () => ({ revision: 'r_q', message: 'Answered q_1 (r_q).' })));
      const replies = withReplies('/wiki/questions/q_1/answer');
      renderApp('/ui/wiki-questions');
      await screen.findByText('Is the tower older than the wall?');
      const card = within(document.querySelector<HTMLElement>('article[data-question="q_1"]')!);
      fireEvent.change(card.getByLabelText('Your answer'), { target: { value: 'Yes, by a century.' } });
      if (made) {
        replies.lose();
        stored.answer = 'Yes, by a century.';
      } else replies.refuse();
      fireEvent.click(card.getByRole('button', { name: 'Answer q_1' }));
      const status = screen.getByTestId('questions-status');
      if (made) {
        await waitFor(() =>
          expect(status).toHaveTextContent('the connection dropped, but your answer was saved'),
        );
        expect(status).not.toHaveTextContent(/not saved/);
      } else await waitFor(() => expect(status).toHaveTextContent('The answer was not saved'));
    });
});
