// @vitest-environment jsdom
/**
 * W4c.3 (ADR 0124): collections in the reader, in the browser's place (jsdom). The fake API answers from the real
 * functions (src/wiki/collections.ts and the reader's) over the reader world, so every payload is the server's own.
 *
 * - "Save as collection" on Browse keeps the filters shown as a saved search; its page lists the entities with their
 *   header facts, and the Collections section lists it.
 * - "Add to collection" on an entity's page adds it to a list, and says when it is already there.
 * - A list's page: reorder, a note, take out; each change one owner revision.
 * - A change on a collection someone else changed meanwhile is refused in words, and nothing is saved.
 * - Read only where the wiki is not writable.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addToCollection,
  changeCollection,
  collectionsOf,
  deleteCollection,
  listCollections,
  makeCollection,
  readCollection,
} from '../../src/wiki/collections.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { browse, entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
beforeEach(() => {
  let t = Date.UTC(2026, 11, 15);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(23), liveChecks: false });
  x = buildReaderWorld(svc, W);
  window.localStorage.clear();
});

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const answer = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    if (e instanceof WikiError)
      return {
        status: e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
        body: { error: { code: e.code, message: e.message } },
      };
    throw e;
  }
};
const date = (c: Call) => readDate(svc, W, query(c).asOf);

const routes = (writable = true) => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
    writable,
  }),
  'GET /wiki/read/entity': (c: Call) =>
    answer(() => ({ wiki: 'live', ...entityPage(svc, W, query(c).ref!, date(c)) })),
  'GET /wiki/read/document': (c: Call) => answer(() => renderDocument(svc, W, query(c).uid!)),
  'GET /wiki/read/browse': (c: Call) => {
    const q = query(c);
    return answer(() =>
      browse(svc, W, date(c), {
        ...(q.type ? { type: q.type } : {}),
        ...(q.text ? { text: q.text } : {}),
        hideStubs: q.hideStubs === '1',
        offset: Number(q.offset ?? 0),
        limit: Number(q.limit ?? 100),
      }),
    );
  },
  'GET /wiki/read/collections': () => answer(() => listCollections(svc, W)),
  'GET /wiki/read/collection': (c: Call) =>
    answer(() => readCollection(svc, W, query(c).uid!, date(c), { offset: Number(query(c).offset ?? 0) })),
  'GET /wiki/read/collections-of': (c: Call) => answer(() => collectionsOf(svc, W, query(c).entity!)),
  'POST /wiki/edit/collection': (c: Call) => answer(() => makeCollection(svc, W, c.body as never)),
  'POST /wiki/edit/collection/change': (c: Call) => answer(() => changeCollection(svc, W, c.body as never)),
  'POST /wiki/edit/collection/add': (c: Call) => answer(() => addToCollection(svc, W, c.body as never)),
  'POST /wiki/edit/collection/delete': (c: Call) => answer(() => deleteCollection(svc, W, c.body as never)),
});

const ownerRevisions = () =>
  svc.db
    .prepare<[], { n: number }>(
      "SELECT count(*) AS n FROM revisions WHERE author = 'owner' AND state = 'applied'",
    )
    .get()!.n;

describe('collections in the reader', () => {
  it('saves Browse’s filters as a collection, shows it with header facts, and lists it', async () => {
    const user = userEvent.setup();
    const before = ownerRevisions();
    installApi(routes());
    renderApp('/ui/w/browse?type=place');
    await screen.findByTestId('browse-list');
    await user.click(screen.getByRole('button', { name: 'Save as collection' }));
    const form = screen.getByRole('form', { name: 'New collection' });
    expect(within(form).getByTestId('query-said')).toHaveTextContent('places');
    await user.type(within(form).getByLabelText('Title'), 'Every place');
    await user.click(within(form).getByRole('button', { name: 'Save the search' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Every place' })).toBeInTheDocument();
    expect(screen.getByTestId('collection-words')).toHaveTextContent(/place/i);
    const members = within(screen.getByTestId('collection-members'));
    expect(members.getByRole('link', { name: 'Ashar City' })).toBeInTheDocument();
    expect(ownerRevisions()).toBe(before + 1);

    await user.click(
      within(screen.getByRole('navigation', { name: 'The wiki' })).getByRole('link', { name: 'Collections' }),
    );
    const list = within(await screen.findByTestId('collection-list'));
    expect(list.getByRole('link', { name: 'Every place' })).toBeInTheDocument();
    expect(list.getByText(/saved search/)).toBeInTheDocument();
  });

  it('adds an entity to a list from its page, and says when it is already there', async () => {
    const user = userEvent.setup();
    makeCollection(svc, W, { title: 'Rivals', list: [{ entity: x.tarek }] });
    installApi(routes());
    renderApp('/ui/w/Mehrana%20al-Khalid');
    await screen.findByTestId('entity-name');
    // R1.1 (ADR 0151): the sidebar's Add section starts folded (only the first two sections are open).
    await user.click(screen.getByRole('button', { name: 'Add', expanded: false }));
    await user.click(screen.getByRole('button', { name: 'Add to collection' }));
    const panel = within(await screen.findByTestId('add-to-collection'));
    await user.type(await panel.findByLabelText(/Note/), 'The other side');
    await user.click(panel.getByRole('button', { name: 'Add to Rivals' }));
    expect(await panel.findByRole('status')).toHaveTextContent(/Wiki review/);
    await waitFor(() => expect(panel.getByText(/already in it/)).toBeInTheDocument());
    const uid = listCollections(svc, W).collections[0]!.uid;
    const c = readCollection(svc, W, uid, readDate(svc, W, undefined));
    expect(c.items).toEqual([{ entity: x.tarek }, { entity: x.mehrana, note: 'The other side' }]);
  });

  it('reorders a list, notes an entry and takes one out, each one revision by the owner', async () => {
    const user = userEvent.setup();
    const made = makeCollection(svc, W, {
      title: 'The desert',
      list: [{ entity: x.desert }, { entity: x.city }, { entity: x.arka }],
    });
    const uid = made.collection!.uid;
    const before = ownerRevisions();
    installApi(routes());
    renderApp(`/ui/w/collection/${uid}`);
    const names = async () =>
      within(await screen.findByTestId('collection-members'))
        .getAllByRole('link')
        .map((a) => a.textContent);
    expect(await names()).toEqual(['Salahad Desert', 'Ashar City', 'Arka']);

    await user.click(screen.getByRole('button', { name: 'Move Arka up' }));
    await waitFor(async () => expect(await names()).toEqual(['Salahad Desert', 'Arka', 'Ashar City']));

    await user.click(screen.getByRole('button', { name: 'Note on Ashar City' }));
    await user.type(screen.getByLabelText('Note on Ashar City'), 'The capital');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The capital')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Take Salahad Desert out' }));
    await waitFor(async () => expect(await names()).toEqual(['Arka', 'Ashar City']));
    expect(ownerRevisions()).toBe(before + 3);
    expect(readCollection(svc, W, uid, readDate(svc, W, undefined)).items).toEqual([
      { entity: x.arka },
      { entity: x.city, note: 'The capital' },
    ]);
  });

  it('refuses a change to a collection someone else changed meanwhile, saving nothing', async () => {
    const user = userEvent.setup();
    const made = makeCollection(svc, W, {
      title: 'Two places',
      list: [{ entity: x.city }, { entity: x.arka }],
    });
    const uid = made.collection!.uid;
    installApi(routes());
    renderApp(`/ui/w/collection/${uid}`);
    await screen.findByTestId('collection-members');
    // Changed elsewhere (a chat the owner asked) while the page is open.
    changeCollection(svc, W, {
      collection: uid,
      version: made.collection!.version,
      title: 'Two places, renamed',
    });
    const before = ownerRevisions();
    await user.click(screen.getByRole('button', { name: 'Move Arka up' }));
    // Refused: the attempt is kept as an abandoned revision, as a fact's conflict is; nothing is applied.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/changed|since/i);
    expect(ownerRevisions()).toBe(before);
    await user.click(screen.getByRole('button', { name: 'Read it again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Two places, renamed' })).toBeInTheDocument();
  });

  it('is read only where the wiki is not writable', async () => {
    const made = makeCollection(svc, W, { title: 'Read only', list: [{ entity: x.city }] });
    installApi(routes(false));
    renderApp(`/ui/w/collection/${made.collection!.uid}`);
    await screen.findByTestId('collection-members');
    expect(screen.queryByRole('button', { name: /Move|Take|Delete|Edit/ })).toBeNull();
  });
});

it('updates the named list in place and ignores changes to another list', async () => {
  const made = makeCollection(svc, W, {
    title: 'Two places',
    list: [{ entity: x.city }, { entity: x.arka }],
  });
  const uid = made.collection!.uid;
  const api = installApi(routes());
  renderApp('/ui/w/collection/' + uid);
  await screen.findByTestId('collection-members');
  const stream = await openStream();
  const emit = (id: string) =>
    act(() => stream.emit('wiki', { wiki: W, change: 'applied', scope: { collections: [id] } }));
  emit('c_elsewhere');
  await act(() => new Promise<void>((r) => setTimeout(r, 160)));
  expect(api.find('GET', '/wiki/read/collection')).toHaveLength(1);
  changeCollection(svc, W, { collection: uid, version: made.collection!.version, title: 'Two harbours' });
  emit(uid);
  expect(await screen.findByRole('heading', { level: 1, name: 'Two harbours' })).toBeInTheDocument();
});
