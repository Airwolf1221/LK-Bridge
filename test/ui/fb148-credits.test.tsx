// @vitest-environment jsdom
/**
 * FB-148 (the owner's decision of 22 December 2026): an image's credits in the reader (jsdom). The fake API answers from
 * the real gallery functions over the imported fixture world (test/wiki/w5a-world.ts), so the payloads are the server's
 * own. Artists are invented.
 *
 * - The image's page: a Credits section, edited in place, “No artist recorded” until one is, “Artist unknown” a quick
 *   choice; an https source a link opening in a new tab with no referrer.
 * - The viewer and the Gallery's tiles: “Art by …”, muted.
 * - The Gallery page: the filter by artist and “No artist recorded”; the bulk change sets an artist for a selection.
 * - The owner's retitle: a title holding the artist is refused, and “Move it to the credits” does both.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bulkChange, entityGallery, galleryList, imagePage } from '../../src/wiki/gallery-page.js';
import { IMAGE_ARTISTS_FROM_TITLES } from '../../src/wiki/images/artists-pass.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { renameEntity } from '../../src/wiki/owner-facts.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiError } from '../../src/wiki/store.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { artLine } from '../../ui/src/reader/gallery';
import { imageWorld, WIKI, type ImageWorld } from '../wiki/w5a-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

let x: ImageWorld;
beforeAll(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS, IMAGE_ARTISTS_FROM_TITLES]);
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
          body: { error: { code: e.code, message: e.message, details: e.details } },
        };
      throw e;
    }
  };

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
    ...entityGallery(x.svc, WIKI, q.ref!, null, {}),
  })),
  'GET /wiki/gallery/image': answer((q) => ({
    wiki: 'live',
    writable: true,
    ...imagePage(x.svc, WIKI, q.ref!, null),
  })),
  'GET /wiki/gallery/list': answer((q) => ({
    wiki: 'live',
    writable: true,
    ...galleryList(
      x.svc,
      WIKI,
      {
        ...(q.authority ? { authority: q.authority as 'all' } : {}),
        ...(q.artist ? { artist: q.artist } : {}),
        ...(q.noArtist === '1' ? { noArtist: true } : {}),
      },
      { limit: 100 },
      null,
    ),
  })),
  'POST /wiki/gallery/bulk': answer((_q, c) => bulkChange(x.svc, WIKI, c.body as never)),
  'POST /wiki/edit/rename': answer((_q, c) => renameEntity(x.svc, WIKI, c.body as never)),
});

describe('FB-148 credits in the reader', () => {
  it('the image’s page has a Credits section, edited in place, and an https source as a link with no referrer', async () => {
    const user = userEvent.setup();
    const art1 = x.imageOf('as_art1');
    bulkChange(x.svc, WIKI, { images: [art1], source: 'https://www.pixiv.net/artworks/12345678' });
    const api = installApi(routes());
    renderApp(`/ui/w/${art1}`);
    const credits = await screen.findByTestId('image-credits');
    expect(credits).toHaveTextContent('No artist recorded');
    const link = within(credits).getByRole('link', { name: 'https://www.pixiv.net/artworks/12345678' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
    await user.type(within(credits).getByLabelText('Add an artist'), 'Tam (pixiv12345678)');
    await user.click(within(credits).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bulk')).toHaveLength(1));
    expect(api.find('POST', '/wiki/gallery/bulk')[0]!.body).toEqual({
      images: [art1],
      artist: { add: ['Tam (pixiv12345678)'] },
    });
    expect(
      x.svc.db.prepare("SELECT COUNT(*) AS n FROM facts WHERE property = 'artist' AND deleted = 0").get(),
    ).toEqual({
      n: 1,
    });
  });

  it('“Artist unknown” is a quick choice, and the line reads so', async () => {
    const user = userEvent.setup();
    const art2 = x.imageOf('as_art2');
    const api = installApi(routes());
    renderApp(`/ui/w/${art2}`);
    const credits = await screen.findByTestId('image-credits');
    await user.click(within(credits).getByRole('button', { name: 'Artist unknown' }));
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bulk')).toHaveLength(1));
    expect(api.find('POST', '/wiki/gallery/bulk')[0]!.body).toEqual({
      images: [art2],
      artist: { add: ['Unknown'] },
    });
    expect(artLine(['Unknown'])).toBe('Artist unknown');
    expect(artLine(['Tam', 'Orrin'])).toBe('Art by Tam and Orrin');
    expect(artLine([])).toBeNull();
  });

  it('the Gallery page shows “Art by …” on tiles, filters by artist, and the bulk change sets an artist', async () => {
    const user = userEvent.setup();
    const couple = x.imageOf('as_couple');
    bulkChange(x.svc, WIKI, { images: [couple], artist: { add: ['Orrin'] } });
    const api = installApi(routes());
    renderApp('/ui/w/gallery?authority=all');
    const page = await screen.findByTestId('gallery-page');
    await waitFor(() => expect(within(page).getAllByTestId('art-credit').length).toBeGreaterThan(0));
    expect(
      within(page)
        .getAllByTestId('art-credit')
        .map((n) => n.textContent),
    ).toContain('Art by Orrin');
    const filter = within(page).getByTestId('artist-filter');
    await user.selectOptions(filter, 'Orrin');
    await waitFor(() =>
      expect(api.find('GET', '/wiki/gallery/list').some((c) => c.query.includes('artist=Orrin'))).toBe(true),
    );
    await user.selectOptions(within(page).getByTestId('artist-filter'), 'No artist recorded');
    await waitFor(() =>
      expect(api.find('GET', '/wiki/gallery/list').some((c) => c.query.includes('noArtist=1'))).toBe(true),
    );

    const tiles = await within(page).findAllByRole('button', { name: /^Select (?!all)/ });
    await user.click(tiles[0]!);
    const bar = await within(page).findByTestId('bulk-bar');
    await user.type(within(bar).getByLabelText('Their credit'), 'Nadi');
    await user.click(within(bar).getByRole('button', { name: 'Set' }));
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bulk')).toHaveLength(1));
    expect(api.find('POST', '/wiki/gallery/bulk')[0]!.body).toMatchObject({ artist: { add: ['Nadi'] } });
  });

  it('the viewer says who made the image', async () => {
    const user = userEvent.setup();
    const art1 = x.imageOf('as_art1');
    installApi(routes());
    renderApp('/ui/w/gallery?authority=all');
    const page = await screen.findByTestId('gallery-page');
    const tile = (await within(page).findAllByRole('figure')).find(
      (f) => f.querySelector(`a[href*="${art1}"]`) ?? f.textContent?.includes('Court dress'),
    );
    await user.click(within(tile!).getByRole('button', { name: 'View' }));
    const box = await screen.findByTestId('lightbox');
    await waitFor(() => expect(within(box).getByTestId('art-credit')).toHaveTextContent(/^Art by /));
  });
});

describe('DASH-2 a failed save keeps the text (the Gallery’s credits)', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    renderApp('/ui/w/gallery?authority=all');
    const page = await screen.findByTestId('gallery-page');
    const tiles = await within(page).findAllByRole('button', { name: /^Select (?!all)/ });
    await user.click(tiles[0]!);
    return within(page).findByTestId('bulk-bar');
  };

  it('DASH-2 a failed save keeps the credit typed for the selection', async () => {
    const user = userEvent.setup();
    installApi({
      ...routes(),
      'POST /wiki/gallery/bulk': { status: 400, body: { error: { code: 'INVALID', message: 'Not today.' } } },
    });
    const bar = await open(user);
    await user.type(within(bar).getByLabelText('Their credit'), 'Nadi');
    await user.click(within(bar).getByRole('button', { name: 'Set' }));
    expect(await screen.findByText('Not today.')).toBeInTheDocument();
    expect(within(screen.getByTestId('bulk-bar')).getByLabelText('Their credit')).toHaveValue('Nadi');
  });

  it('DASH-2 pressing Approved keeps the credit typed and not yet set', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    const bar = await open(user);
    await user.type(within(bar).getByLabelText('Their credit'), 'Nadi');
    await user.click(within(bar).getByRole('button', { name: /^Approved/ }));
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bulk')).toHaveLength(1));
    expect(within(await screen.findByTestId('bulk-bar')).getByLabelText('Their credit')).toHaveValue('Nadi');
  });
});
