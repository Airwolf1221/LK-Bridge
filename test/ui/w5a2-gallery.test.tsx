// @vitest-environment jsdom
/**
 * W5a.2 (ADR 0134): the gallery in the reader, in the browser's place (jsdom). The fake API answers from the real
 * gallery functions over the imported fixture world (test/wiki/w5a-world.ts), so the payloads are the server's own.
 *
 * - An entity's Gallery tab: the sections and their counts; unreviewed collapsed with a count; a tile opens the
 *   lightbox, whose arrow keys move through the group and Escape closes.
 * - An image opens on its own page: its notes listed, a note's words changed in place (one change sent), its authority
 *   set with a button.
 * - The Gallery page opens on the Unreviewed queue with its count; click selects, shift-click selects a range, select
 *   all; key 1 makes the selection approved references in one change.
 * - The note editor's geometry: a region moved stays within the image; a rectangle from two corners.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bulkChange,
  entityGallery,
  galleryList,
  imagePage,
  saveImageNote,
} from '../../src/wiki/gallery-page.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiError } from '../../src/wiki/store.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { movedRegion, rectOf } from '../../ui/src/reader/gallery';
import { imageWorld, WIKI, type ImageWorld } from '../wiki/w5a-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

let x: ImageWorld;
beforeAll(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
});
afterAll(() => x.close());

type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const answer =
  (f: (q: Q, c: Call) => unknown) =>
  (c: Call): unknown => {
    try {
      return f(query(c), c);
    } catch (e) {
      if (e instanceof WikiError)
        return {
          status: e.code === 'NOT_FOUND' ? 404 : 400,
          body: { error: { code: e.code, message: e.message } },
        };
      throw e;
    }
  };
const moment = (q: Q) => (q.asOf ? x.svc.asOfRange(WIKI, readDate(x.svc, WIKI, q.asOf).spec) : null);

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': answer((q) => ({
    wiki: 'live',
    slug: WIKI,
    name: 'Arkona',
    date: readDate(x.svc, WIKI, q.asOf),
    documents: 1,
    writable: true,
  })),
  'GET /wiki/read/entity': answer((q) => ({
    wiki: 'live',
    ...entityPage(x.svc, WIKI, q.ref!, readDate(x.svc, WIKI, q.asOf)),
  })),
  'GET /wiki/read/document': answer((q) => ({ ...renderDocument(x.svc, WIKI, q.uid!), entityName: null })),
  'GET /wiki/gallery/entity': answer((q) => ({
    wiki: 'live',
    writable: true,
    ...entityGallery(x.svc, WIKI, q.ref!, moment(q), { retired: q.retired === '1' }),
  })),
  'GET /wiki/gallery/image': answer((q) => ({
    wiki: 'live',
    writable: true,
    ...imagePage(x.svc, WIKI, q.ref!, moment(q)),
  })),
  'GET /wiki/gallery/list': answer((q) => ({
    wiki: 'live',
    writable: true,
    ...galleryList(
      x.svc,
      WIKI,
      {
        ...(q.authority ? { authority: q.authority as 'all' } : {}),
        ...(q.depicts ? { depicts: q.depicts } : {}),
      },
      { limit: 100 },
      moment(q),
    ),
  })),
  'POST /wiki/gallery/bulk': answer((_q, c) => bulkChange(x.svc, WIKI, c.body as never)),
  'POST /wiki/gallery/note': answer((_q, c) => saveImageNote(x.svc, WIKI, c.body as never)),
});

describe('an entity’s Gallery tab', () => {
  it('shows the sections, unreviewed collapsed with its count, and a lightbox the arrow keys move through', async () => {
    const user = userEvent.setup();
    bulkChange(x.svc, WIKI, {
      images: [x.imageOf('as_art1'), x.imageOf('as_art2')],
      authority: 'approved_reference',
    });
    installApi(routes());
    renderApp(`/ui/w/${x.uidOf('Mehrana al-Khalid')}/gallery?asOf=${encodeURIComponent('4A 300')}`);
    const tab = await screen.findByTestId('gallery-tab');
    const approved = within(await within(tab).findByTestId('gallery-approved_reference'));
    expect(approved.getByRole('heading', { level: 3 })).toHaveTextContent('Approved references (2)');
    expect(within(tab).getByTestId('gallery-unreviewed')).toHaveTextContent('Unreviewed (1)');
    expect(within(tab).getByTestId('gallery-unreviewed')).not.toHaveAttribute('open');

    // R2.1 (ADR 0152): a tile is a link to the full-size file; a modified click is the browser's (a new tab).
    const court = approved.getByRole('link', { name: 'View Court dress' });
    expect(court.getAttribute('href')).toMatch(/^\/wiki-images\/.+\.webp$/);
    fireEvent.click(court, { ctrlKey: true });
    expect(screen.queryByTestId('lightbox')).toBeNull();
    await user.click(court);
    const box = await screen.findByTestId('lightbox');
    expect(within(box).getByTestId('lightbox-full-size').getAttribute('href')).toBe(
      court.getAttribute('href'),
    );
    expect(box).toHaveAccessibleName('Court dress, 1 of 2');
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.getByTestId('lightbox')).toHaveAccessibleName('Travelling, 2 of 2'));
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(screen.getByTestId('lightbox')).toHaveAccessibleName('Court dress, 1 of 2'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('lightbox')).toBeNull());
    bulkChange(x.svc, WIKI, {
      images: [x.imageOf('as_art1'), x.imageOf('as_art2')],
      authority: 'unreviewed',
    });
  });
});

describe('an image’s page', () => {
  it('opens on the image, its notes listed and changed in place, its authority set with a button', async () => {
    const user = userEvent.setup();
    const art1 = x.imageOf('as_art1');
    saveImageNote(x.svc, WIKI, {
      image: art1,
      region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      text: 'A jade clasp',
    });
    const api = installApi(routes());
    renderApp(`/ui/w/${art1}`);
    const page = await screen.findByTestId('image-tab');
    // R2.2 (ADR 0152, part 7): its only view is a headed section, with no tab bar.
    expect(screen.getByTestId('single-section')).toHaveTextContent('Image');
    expect(within(page).getByTestId('image-documents')).toHaveTextContent('Character Art');
    await user.click(
      within(within(page).getByTestId('note-list')).getByRole('button', { name: 'A jade clasp' }),
    );
    const words = within(page).getByLabelText('Note');
    await user.clear(words);
    await user.type(words, 'A jade clasp, gold-set');
    await user.click(within(page).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/note')).toHaveLength(1));
    expect(api.find('POST', '/wiki/gallery/note')[0]!.body).toMatchObject({
      image: art1,
      text: 'A jade clasp, gold-set',
    });

    await user.click(within(within(page).getByTestId('image-facts')).getByRole('button', { name: 'Mood' }));
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bulk')).toHaveLength(1));
    expect(api.find('POST', '/wiki/gallery/bulk')[0]!.body).toEqual({ images: [art1], authority: 'mood' });
    bulkChange(x.svc, WIKI, { images: [art1], authority: 'unreviewed' });
  });
});

describe('the Gallery page', () => {
  it('opens on the Unreviewed queue; click, shift-click and select all; key 1 approves the selection in one change', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp('/ui/w/gallery');
    const page = await screen.findByTestId('gallery-page');
    expect(await within(page).findByTestId('unreviewed-count')).toHaveTextContent('Unreviewed: 5');
    const tiles = within(page)
      .getAllByRole('button', { name: /^Select (?!all)/ })
      .slice(0, 5);
    await user.click(tiles[0]!);
    fireEvent.click(tiles[2]!, { shiftKey: true });
    expect(await within(page).findByTestId('bulk-bar')).toHaveTextContent('3 selected');
    expect(tiles.slice(0, 3).every((t) => t.getAttribute('aria-pressed') === 'true')).toBe(true);
    await user.click(tiles[1]!);
    expect(within(page).getByTestId('bulk-bar')).toHaveTextContent('2 selected');
    await user.click(within(page).getByRole('button', { name: 'Select all 5' }));
    expect(within(page).getByTestId('bulk-bar')).toHaveTextContent('5 selected');
    tiles[0]!.blur();
    await user.keyboard('1');
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bulk')).toHaveLength(1));
    const body = api.find('POST', '/wiki/gallery/bulk')[0]!.body as { images: string[]; authority: string };
    expect(body.authority).toBe('approved_reference');
    expect(body.images).toHaveLength(5);
  });
});

describe('the note editor’s geometry', () => {
  it('keeps a moved region within the image, and makes a rectangle from two corners', () => {
    expect(movedRegion({ kind: 'rect', x: 0.7, y: 0.1, w: 0.2, h: 0.2 }, 0.5, -0.5)).toEqual({
      kind: 'rect',
      x: 0.8,
      y: 0,
      w: 0.2,
      h: 0.2,
    });
    expect(
      movedRegion(
        {
          kind: 'polygon',
          points: [
            [0.1, 0.1],
            [0.3, 0.1],
            [0.2, 0.3],
          ],
        },
        -0.5,
        0.1,
      ),
    ).toEqual({
      kind: 'polygon',
      points: [
        [0, 0.2],
        [0.2, 0.2],
        [0.1, 0.4],
      ],
    });
    expect(rectOf([0.6, 0.6], [0.2, 0.1])).toEqual({ kind: 'rect', x: 0.2, y: 0.1, w: 0.4, h: 0.5 });
    expect(rectOf([0.2, 0.2], [0.201, 0.5])).toBeNull();
  });
});

it('refreshes a note on the open image without fetching it for another image', async () => {
  const image = x.imageOf('as_art1');
  const api = installApi(routes());
  renderApp('/ui/w/' + image);
  await screen.findByTestId('image-tab');
  const stream = await openStream();
  const emit = (id: string) =>
    act(() => stream.emit('wiki', { wiki: WIKI, change: 'images', scope: { images: [id] } }));
  const reads = api.find('GET', '/wiki/gallery/image').length;
  emit(x.imageOf('as_art2'));
  await act(() => new Promise<void>((r) => setTimeout(r, 160)));
  expect(api.find('GET', '/wiki/gallery/image')).toHaveLength(reads);
  saveImageNote(x.svc, WIKI, {
    image,
    region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
    text: 'A bird in flight',
  });
  emit(image);
  expect(await screen.findByRole('button', { name: 'A bird in flight' })).toBeInTheDocument();
});
