// @vitest-environment jsdom
/**
 * R2.1 (ADR 0152): the owner's controls in the reader. The fake API answers from the real functions over the reader
 * world, so every payload is the server's own.
 *
 * - Full-size art: the portrait is a link to the full-size file, a plain click opens the viewer instead, and the viewer
 *   has a “Full size” link opening a new tab; the notes layer catches no right-click (its stylesheet rules).
 * - The open tab's ⋯ menu, by keyboard: Rename (inline, Enter saves; a name taken refused, saying so), Move right
 *   (the order becomes the owner's, “Arranged by hand.” and Sort A–Z shown), Sort A–Z (back to automatic, the button
 *   gone), Delete… (the name and size, then retired with the version read).
 * - The entity's ⋯ menu: Delete… lists what refers to it; plain text deletes it as one owner revision.
 * - None of it on a page that is not writable.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { retireDocument } from '../../src/wiki/owner-facts.js';
import {
  deleteEntityOwner,
  entityDeletePreview,
  orderDocuments,
  passageLinksTo,
  renameDocument,
} from '../../src/wiki/owner-pages.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { buildReaderWorld, type ReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
let posted: { path: string; body: unknown }[];
beforeEach(async () => {
  let t = Date.UTC(2026, 11, 18);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(18), liveChecks: true });
  x = buildReaderWorld(svc, W);
  await dueIndex(svc).rebuild();
  posted = [];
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
const post = (path: string, f: (b: never) => unknown) => (c: Call) =>
  answer(() => {
    posted.push({ path, body: c.body });
    return f(c.body as never);
  });

const routes = (writable = true) => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    documents: svc.wikiDocuments(W).length,
    writable,
    types: [{ key: 'character', label: 'Character' }],
  }),
  'GET /wiki/enrichment': (c: Call) => answer(() => new Enrichment(svc, W).detail(query(c).entity!)),
  'GET /wiki/read/entity': (c: Call) =>
    answer(() => ({ wiki: 'live', ...entityPage(svc, W, query(c).ref!, readDate(svc, W, undefined)) })),
  'GET /wiki/read/document': (c: Call) => answer(() => renderDocument(svc, W, query(c).uid!)),
  'POST /wiki/edit/document/rename': post('rename', (b) => renameDocument(svc, W, b)),
  'POST /wiki/edit/documents/order': post('order', (b) => orderDocuments(svc, W, b)),
  'GET /wiki/edit/retire': (c: Call) =>
    answer(() => ({
      ...svc.retirePreview(W, { document: query(c).document! }),
      passageLinks: passageLinksTo(svc, W, query(c).document!),
    })),
  'POST /wiki/edit/retire': post('retire', (b) => retireDocument(svc, W, b)),
  'GET /wiki/edit/entity/delete': (c: Call) =>
    answer(() => entityDeletePreview(svc, W, query(c).entity!, query(c).to || undefined)),
  'POST /wiki/edit/entity/delete': post('delete', (b) => deleteEntityOwner(svc, W, b)),
});

const tabNames = async () => {
  const tabs = await screen.findByRole('tablist', {}, { timeout: 5000 });
  return within(tabs)
    .getAllByRole('tab')
    .map((t) => t.textContent?.trim() ?? '');
};

describe('full-size art', () => {
  it('makes the portrait a link to the full-size file; a plain click opens the viewer, with a Full size link', async () => {
    installApi(routes());
    renderApp(`/ui/w/${x.mehrana}`);
    const link = await screen.findByTestId('portrait-link', {}, { timeout: 5000 });
    expect(link.getAttribute('href')).toMatch(/^\/wiki-images\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp/);
    // A modified click is left to the browser (a new tab): the viewer does not open.
    fireEvent.click(link, { ctrlKey: true });
    expect(screen.queryByTestId('lightbox-full-size')).toBeNull();
    fireEvent.click(link);
    const full = await screen.findByTestId('lightbox-full-size', {}, { timeout: 5000 });
    expect(full.getAttribute('href')).toBe(link.getAttribute('href'));
    expect(full.getAttribute('target')).toBe('_blank');
  });

  it('lets a right-click through the notes layer except on a note, and over the picture only while drawing', () => {
    const css = readFileSync(join(process.cwd(), 'ui/src/styles.css'), 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.image-notes \{[^}]*pointer-events: none/);
    expect(css).toMatch(/\.image-notes \.image-note[^{]*\{[^}]*pointer-events: auto/);
    expect(css).toMatch(/\.image-drawing \.image-notes[^{]*\{[^}]*pointer-events: auto/);
  });
});

describe('the open tab’s menu', () => {
  it('opens by keyboard, returns focus on Escape, and renames in place (a name taken refused)', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${x.mehrana}/${x.biography}`);
    const button = await screen.findByTestId('document-tab-menu', {}, { timeout: 5000 });
    button.focus();
    await user.keyboard('{ArrowDown}');
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByTestId('document-rename')).toHaveFocus();
    expect(within(menu).getByTestId('document-move-left')).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();

    await user.click(button);
    await user.click(screen.getByTestId('document-rename'));
    const input = await screen.findByTestId('rename-document-input');
    await user.clear(input);
    await user.type(input, 'Personality{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/already has a document called “Personality”/);
    await user.clear(input);
    await user.type(input, 'Life Story{Enter}');
    await waitFor(() => expect(posted.map((p) => p.path)).toContain('rename'));
    await waitFor(async () => expect(await tabNames()).toContain('Life Story'));
    expect(svc.entity(W, x.mehrana).documents.map((d) => d.name)).toContain('Life Story');
  });

  it('moves a tab right (arranged by hand, with Sort A–Z), then Sort A–Z returns it to automatic', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${x.mehrana}/${x.biography}`);
    expect((await tabNames()).slice(0, 2)).toEqual(['Biography', 'Personality']);
    expect(screen.queryByTestId('sort-az')).toBeNull();
    await user.click(await screen.findByTestId('document-tab-menu'));
    await user.click(screen.getByTestId('document-move-right'));
    await waitFor(async () => expect((await tabNames()).slice(0, 2)).toEqual(['Personality', 'Biography']));
    expect(await screen.findByTestId('tab-order-line')).toHaveTextContent('Arranged by hand.');
    expect(svc.entity(W, x.mehrana).documentOrder).toBe('manual');
    await user.click(screen.getByTestId('sort-az'));
    await waitFor(async () => expect((await tabNames()).slice(0, 2)).toEqual(['Biography', 'Personality']));
    await waitFor(() => expect(screen.queryByTestId('sort-az')).toBeNull());
    expect(svc.entity(W, x.mehrana).documentOrder).toBe('automatic');
  });

  it('deletes a document after saying its name and size, with the version read', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${x.mehrana}/${x.personality}`);
    await user.click(await screen.findByTestId('document-tab-menu', {}, { timeout: 5000 }));
    await user.click(screen.getByTestId('document-delete'));
    const dialog = await screen.findByTestId('delete-document-dialog');
    expect(
      await within(dialog).findByText(/Delete “Personality”\?/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(await within(dialog).findByTestId('delete-document-size')).toHaveTextContent(/characters?/);
    await user.click(await within(dialog).findByRole('button', { name: 'Delete it' }));
    await waitFor(() => expect(posted.map((p) => p.path)).toContain('retire'));
    expect(posted.find((p) => p.path === 'retire')!.body).toMatchObject({
      document: x.personality,
      version: expect.any(Number) as number,
    });
    await waitFor(async () => expect(await tabNames()).not.toContain('Personality'));
  });
});

describe('deleting an entity', () => {
  it('lists what refers to it, and keeps the words as plain text in one owner revision', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${x.tarek}`);
    await user.click(await screen.findByTestId('entity-menu', {}, { timeout: 5000 }));
    await user.click(screen.getByTestId('entity-delete'));
    const dialog = await screen.findByTestId('delete-entity-dialog', {}, { timeout: 5000 });
    expect(await within(dialog).findByTestId('delete-refers')).toHaveTextContent(/Biography/);
    const confirm = within(dialog).getByTestId('delete-confirm');
    expect(confirm).toBeDisabled();
    await user.click(within(dialog).getByTestId('delete-plain'));
    expect(within(dialog).getByTestId('delete-words')).toHaveTextContent(/^Deletes Tarek Voss.*plain text/);
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(posted.map((p) => p.path)).toContain('delete'));
    expect(posted.find((p) => p.path === 'delete')!.body).toMatchObject({
      entity: x.tarek,
      references: 'plain',
    });
    expect(svc.store.entity(x.tarek).deleted).toBe(1);
    const rev = svc.db
      .prepare<[], { author: string }>('SELECT author FROM revisions ORDER BY id DESC LIMIT 1')
      .get()!;
    expect(rev.author).toBe('owner');
  });
});

describe('a page that is not writable', () => {
  it('shows none of the owner’s controls', async () => {
    installApi(routes(false));
    renderApp(`/ui/w/${x.mehrana}/${x.biography}`);
    await screen.findByTestId('wiki-document', {}, { timeout: 5000 });
    expect(screen.queryByTestId('document-tab-menu')).toBeNull();
    expect(screen.queryByTestId('entity-menu')).toBeNull();
    expect(screen.queryByTestId('sort-az')).toBeNull();
    // The art is still a link to the full size.
    expect(screen.getByTestId('portrait-link').getAttribute('href')).toMatch(/\.webp$/);
  });
});

it('FB-103 adds and removes a tag from the entity sidebar', async () => {
  installApi({
    ...routes(),
    'POST /wiki/edit/tag': (c: Call) => {
      const { entity, tag, remove } = c.body as { entity: string; tag: string; remove: boolean };
      const r = svc.edit(W, { author: 'owner' }, [{ op: remove ? 'remove_tag' : 'add_tag', entity, tag }]);
      return { revision: r.revision, message: 'Saved', findings: [] };
    },
  });
  renderApp(`/ui/w/${x.mehrana}`);
  const toggle = await screen.findByRole('button', { name: /^Tags/ });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: 'Continent' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
  const remove = await screen.findByRole('button', { name: 'Remove tag Continent' });
  fireEvent.click(remove);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove tag Continent' })).toBeNull());
});
