// @vitest-environment jsdom
/**
 * R2.2 (ADR 0152, parts 6 and 7) in the reader. The fake API answers from the real functions over the reader world (and
 * Ahd al-Shuala added to it), so every payload is the server's own.
 *
 * - Ahd al-Shuala end to end: no stub notice, no empty tab, no tab bar; the owner sees “Add a description”, and Add
 *   carries “An image” and “A document”; a reader sees neither. Adding a description makes it once and opens it in the
 *   editor; once it has words, the page shows them at the top for everyone and the stub badge goes.
 * - A person's description with the open life's beneath it.
 * - One tab's worth is a headed section, with the document's ⋯ menu beside its heading.
 * - Browse and search show a description as a muted line.
 * - The link preview card: on a mouse's hover after a pause (name, type, span, description), never on touch, Escape
 *   closes it, a second hover is answered from what was kept.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { newDocument } from '../../src/wiki/owner-facts.js';
import { newDescription } from '../../src/wiki/owner-pages.js';
import { browse, entityPage, linkPreview, readDate, search } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { forgetPreviews, PREVIEW_DELAY } from '../../ui/src/reader/preview';
import { addAhdAlShuala, buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Api, Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
const OWNER = { author: 'owner' };
const t = (text: string): Inline => ({ type: 'text', text });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

let svc: WikiService;
let x: ReaderWorld;
let ahd: string;
beforeEach(() => {
  let now = Date.UTC(2026, 11, 18);
  svc = WikiService.open(':memory:', {
    now: () => (now += 1000),
    random: seededRandom(28),
    liveChecks: true,
  });
  x = buildReaderWorld(svc, W);
  ahd = addAhdAlShuala(svc, W);
  window.localStorage.clear();
  forgetPreviews();
});

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const answer = (f: () => unknown): unknown => {
  try {
    return f();
  } catch (e) {
    if (e instanceof WikiError)
      return {
        status: e.code === 'NOT_FOUND' ? 404 : 400,
        body: { error: { code: e.code, message: e.message } },
      };
    throw e;
  }
};
const date = () => readDate(svc, W, undefined);

const routes = (writable = true) => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: date(),
    documents: svc.wikiDocuments(W).length,
    writable,
    types: [{ key: 'character', label: 'Character' }],
  }),
  'GET /wiki/read/entity': (c: Call) =>
    answer(() => ({
      wiki: 'live',
      ...entityPage(svc, W, query(c).ref!, date(), { onPerson: true, life: query(c).life ?? null }),
    })),
  'GET /wiki/read/document': (c: Call) => answer(() => renderDocument(svc, W, query(c).uid!)),
  'GET /wiki/read/preview': (c: Call) => answer(() => linkPreview(svc, W, query(c).ref!, date())),
  'GET /wiki/read/browse': (c: Call) =>
    answer(() => browse(svc, W, date(), { ...(query(c).type ? { type: query(c).type } : {}) })),
  'GET /wiki/read/search': (c: Call) => answer(() => search(svc, W, query(c).q ?? '')),
  'POST /wiki/edit/description': (c: Call) => answer(() => newDescription(svc, W, c.body as never)),
  'POST /wiki/edit/document': (c: Call) => answer(() => newDocument(svc, W, c.body as never)),
});

const describeAs = (entity: string, text: string) =>
  svc.edit(W, OWNER, [
    { op: 'create_document', ref: '$d', entity, name: 'Description', description: true },
    { op: 'insert_block', document: '$d', content: p(t(text)) },
  ]);

describe('Ahd al-Shuala, end to end', () => {
  it('shows no stub notice and no empty tab; the owner can add a description, an image or a document', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp(`/ui/w/${ahd}`);
    expect(await screen.findByTestId('entity-name', {}, { timeout: 5000 })).toHaveTextContent(
      'Ahd al-Shuala',
    );
    expect(screen.queryByTestId('stub-note')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByTestId('new-document-button')).toBeNull();
    expect(screen.queryByTestId('single-section')).toBeNull();
    // Add carries what the tabs would have offered.
    const add = screen.getByTestId('sidebar-add');
    expect(within(add).getByTestId('add-image')).toHaveTextContent('An image');
    expect(within(add).getByTestId('add-document')).toHaveTextContent('A document');

    // Add a description: made once (a revision), then open in the editor where it stands.
    await user.click(screen.getByTestId('add-description'));
    await waitFor(() => expect(api.find('POST', '/wiki/edit/description')).toHaveLength(1));
    expect(api.find('POST', '/wiki/edit/description')[0]!.body).toEqual({ entity: ahd });
    expect(await screen.findByTestId('description', {}, { timeout: 5000 })).toBeInTheDocument();
    await waitFor(() => expect(api.find('GET', '/wiki/read/document')).not.toHaveLength(0));
    expect(svc.entity(W, ahd).description).toBeNull();
  });

  it('once described, shows it at the top for everyone, and is no longer a stub', async () => {
    describeAs(ahd, 'A covenant renewed each spring, its torches carried through Ashar City.');
    installApi(routes(false));
    renderApp(`/ui/w/${ahd}`);
    const d = await screen.findByTestId('description-text', {}, { timeout: 5000 });
    expect(d).toHaveTextContent('A covenant renewed each spring, its torches carried through Ashar City.');
    expect(screen.queryByText('stub')).toBeNull();
    expect(screen.queryByTestId('sidebar-add')).toBeNull();
    expect(screen.queryByTestId('add-description')).toBeNull();
  });

  it('a reader sees nothing where there is no description', async () => {
    installApi(routes(false));
    renderApp(`/ui/w/${ahd}`);
    expect(await screen.findByTestId('entity-name', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId('descriptions')).toBeNull();
    expect(screen.queryByTestId('add-description')).toBeNull();
  });

  it('“A document” in Add makes its first document, which then stands as a headed section', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${ahd}`);
    await user.click(await screen.findByTestId('add-document', {}, { timeout: 5000 }));
    const title = await screen.findByLabelText(/Title/i, {}, { timeout: 5000 });
    await user.type(title, 'Rites');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(svc.entity(W, ahd).documents.map((d) => d.name)).toEqual(['Rites']));
    expect(await screen.findByTestId('single-section', {}, { timeout: 5000 })).toHaveTextContent('Rites');
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

describe('descriptions on a person’s page', () => {
  it('the person’s, with the open life’s beneath it', async () => {
    const life = entityPage(svc, W, x.mehrana, date(), { onPerson: true }).openLife!.uid;
    describeAs(x.mehrana, 'A sovereign of Ashar who lived twice.');
    describeAs(life, 'Her second life, as a djinn.');
    installApi(routes(false));
    renderApp(`/ui/w/${x.mehrana}`);
    await waitFor(() => expect(screen.getAllByTestId('description-text')).toHaveLength(2), { timeout: 5000 });
    const all = screen.getAllByTestId('description');
    expect(all[0]).toHaveTextContent('A sovereign of Ashar who lived twice.');
    expect(all[1]).toHaveTextContent(/This life: .*Her second life, as a djinn\./);
    expect(all[1]).toHaveAttribute('aria-label', expect.stringMatching(/^Description of the life /));
  });
});

describe('lines in lists and search', () => {
  it('Browse and search show the description as a muted line', async () => {
    describeAs(x.tarek, 'A duellist of the Ashari court. He fought at Red Ford.');
    installApi(routes(false));
    renderApp('/ui/w/browse?type=character');
    const list = await screen.findByTestId('browse-list', {}, { timeout: 5000 });
    const row = within(list).getByRole('link', { name: 'Tarek Voss' }).closest('li')!;
    expect(within(row).getByTestId('description-line')).toHaveTextContent(
      'A duellist of the Ashari court. He fought at Red Ford.',
    );
    expect(within(row).getByTestId('description-line')).toHaveClass('muted');
  });
});

/** A pointer event from a mouse or a finger (jsdom has no PointerEvent). */
function pointer(type: 'pointerover' | 'pointerout', el: Element, pointerType: 'mouse' | 'touch') {
  const e = new MouseEvent(type, { bubbles: true });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  act(() => {
    el.dispatchEvent(e);
  });
}

describe('the link preview card', () => {
  async function linkToTarek() {
    describeAs(x.tarek, 'A duellist of the Ashari court.');
    const api: Api = installApi(routes(false));
    renderApp(`/ui/w/${x.mehrana}/${x.biography}`);
    const doc = await screen.findByTestId('wiki-document', {}, { timeout: 5000 });
    const link = await within(doc).findByRole('link', { name: 'Tarek' });
    return { api, link };
  }

  it('shows after a pause on a mouse’s hover, with name, type and description; Escape closes it', async () => {
    const { api, link } = await linkToTarek();
    pointer('pointerover', link, 'mouse');
    expect(screen.queryByTestId('link-preview')).toBeNull();
    const card = await screen.findByTestId('link-preview', {}, { timeout: PREVIEW_DELAY + 2000 });
    expect(card).toHaveTextContent('Tarek Voss');
    expect(card).toHaveTextContent('A duellist of the Ashari court.');
    expect(card).toHaveAttribute('role', 'tooltip');
    // It stands below the link's line (never over the words under the pointer).
    expect(card.className).not.toMatch(/above/);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('link-preview')).toBeNull();
    // A second hover is answered from what was kept.
    const reads = api.find('GET', '/wiki/read/preview').length;
    expect(reads).toBe(1);
    pointer('pointerout', link, 'mouse');
    pointer('pointerover', link, 'mouse');
    expect(
      await screen.findByTestId('link-preview', {}, { timeout: PREVIEW_DELAY + 2000 }),
    ).toBeInTheDocument();
    expect(api.find('GET', '/wiki/read/preview')).toHaveLength(reads);
    pointer('pointerout', link, 'mouse');
    expect(screen.queryByTestId('link-preview')).toBeNull();
  });

  it('never shows on touch', async () => {
    const { api, link } = await linkToTarek();
    pointer('pointerover', link, 'touch');
    await new Promise((r) => setTimeout(r, PREVIEW_DELAY + 200));
    expect(screen.queryByTestId('link-preview')).toBeNull();
    expect(api.find('GET', '/wiki/read/preview')).toHaveLength(0);
  });
});
