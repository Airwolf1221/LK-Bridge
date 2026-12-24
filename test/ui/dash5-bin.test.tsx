// @vitest-environment jsdom
/**
 * DASH-5 (the December dashboard audit, agreed by the owner on 24 December 2026) in the reader (jsdom). The fake API
 * answers from the real bin functions over the imported fixture world (test/wiki/w5a-world.ts), so the payloads are
 * the server's own.
 *
 * - "Empty the bin" sends the images the Bin view listed, and says what went, what stayed and what was passed over.
 * - Putting several in the bin says each has its own Revert, and "Take all of these out" restores exactly those.
 * - The messages for one image and for several.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { galleryList } from '../../src/wiki/gallery-page.js';
import {
  binImages,
  binPreview,
  binView,
  emptyListed,
  takeAllOutOfBin,
  takeOutOfBin,
} from '../../src/wiki/images/bin.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiError } from '../../src/wiki/store.js';
import { OUTFITS, runUpgrades } from '../../src/wiki/upgrades.js';
import { binnedWords, dayOf, emptiedWords, takenOutWords } from '../../ui/src/reader/gallery';
import { imageWorld, WIKI, type ImageWorld } from '../wiki/w5a-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

let x: ImageWorld;
beforeEach(async () => {
  x = await imageWorld();
  runUpgrades(x.svc, [OUTFITS]);
});
afterEach(() => x.close());

const OWNER = { author: 'owner', agent: false } as const;
type Q = Record<string, string>;
const query = (c: Call): Q => Object.fromEntries(new URLSearchParams(c.query));
const answer =
  (f: (q: Q, c: Call) => unknown) =>
  (c: Call): unknown => {
    try {
      return f(query(c), c);
    } catch (e) {
      if (e instanceof WikiError)
        return { status: 400, body: { error: { code: e.code, message: e.message } } };
      throw e;
    }
  };

const routes = (o: { beforeEmpty?: () => void } = {}) => ({
  ...baseRoutes(),
  'GET /wiki/read/info': answer((q) => ({
    wiki: 'live',
    slug: WIKI,
    name: 'Arkona',
    date: readDate(x.svc, WIKI, q.asOf),
    documents: 1,
    writable: true,
  })),
  'GET /wiki/gallery/list': answer(() => ({
    wiki: 'live',
    writable: true,
    ...galleryList(x.svc, WIKI, { authority: 'all' }, { limit: 100 }, null),
  })),
  'GET /wiki/gallery/bin': answer(() => ({
    wiki: 'live',
    writable: true,
    ...binView(x.svc, WIKI),
    deleted: [],
    olderDriveFolders: [],
  })),
  'POST /wiki/gallery/bin/preview': answer((_q, c) =>
    binPreview(x.svc, WIKI, (c.body as { images: string[] }).images),
  ),
  'POST /wiki/gallery/bin': answer((_q, c) =>
    binImages(x.svc, WIKI, (c.body as { images: string[] }).images, OWNER),
  ),
  'POST /wiki/gallery/bin/restore': answer((_q, c) =>
    takeAllOutOfBin(x.svc, WIKI, (c.body as { bins: string[] }).bins, 'owner'),
  ),
  // The job is not run here: what "Empty the bin" makes due is what the job then deletes.
  'POST /wiki/gallery/bin/empty': answer((_q, c) => {
    o.beforeEmpty?.();
    const e = emptyListed(x.svc, WIKI, (c.body as { bins: string[] }).bins);
    return { deleted: e.due, returned: 0, failed: 0, passedOver: e.passedOver, addedSince: e.addedSince };
  }),
});

const binOf = (image: string) =>
  x.svc.db
    .prepare<[number], { uid: string }>(
      'SELECT uid FROM image_bin WHERE image_id = ? ORDER BY id DESC LIMIT 1',
    )
    .get(x.svc.store.entity(image).id)!.uid;
const nameOf = (image: string) => x.svc.store.entity(image).display_name;

describe('DASH-5: the Bin view and the delete dialog', () => {
  it('DASH-5 Empty the bin sends the images it listed, and says what stayed and what was passed over', async () => {
    const user = userEvent.setup();
    const [listed, takenOut, since] = ['as_art1', 'as_lib1', 'as_art2'].map((a) => x.imageOf(a)) as [
      string,
      string,
      string,
    ];
    binImages(x.svc, WIKI, [listed, takenOut], OWNER);
    const shown = [binOf(listed), binOf(takenOut)];
    // While the confirmation is open: one more put in the bin, and one of those listed taken out.
    const api = installApi(
      routes({
        beforeEmpty: () => {
          binImages(x.svc, WIKI, [since], OWNER);
          takeOutOfBin(x.svc, WIKI, binOf(takenOut), 'owner');
        },
      }),
    );
    renderApp('/ui/w/gallery?view=bin');
    const bin = await screen.findByTestId('bin-view');
    await waitFor(() =>
      expect(within(bin).getByRole('list', { name: 'Images in the bin' }).children).toHaveLength(2),
    );
    await user.click(within(bin).getByRole('button', { name: 'Empty the bin' }));
    await user.click(
      within(bin).getByRole('button', { name: 'Empty the bin: delete 2 images for good now' }),
    );
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/bin/empty')).toHaveLength(1));
    const body = api.find('POST', '/wiki/gallery/bin/empty')[0]!.body as { bins: string[]; confirm: boolean };
    expect(body).toEqual({ bins: shown, confirm: true });
    expect(await within(bin).findByTestId('bin-emptied')).toHaveTextContent(
      `One image was deleted for good. One image put in the bin since stays there. ${nameOf(takenOut)} was passed over: it was taken out of the bin meanwhile.`,
    );
    expect(
      x.svc.db.prepare('SELECT COUNT(*) AS n FROM image_bin WHERE due_at <= ?').get(x.svc.store.now()),
    ).toEqual({ n: 1 });
  });

  it('DASH-5 taking all of them out restores every image just binned', async () => {
    const user = userEvent.setup();
    const other = x.imageOf('as_couple');
    binImages(x.svc, WIKI, [other], OWNER);
    const several = [x.imageOf('as_art1'), x.imageOf('as_art2')];
    const api = installApi(routes());
    renderApp('/ui/w/gallery');
    const page = await screen.findByTestId('gallery-page');
    for (const i of several)
      await user.click(await within(page).findByRole('button', { name: `Select ${nameOf(i)}` }));
    await user.click(within(page).getByTestId('bulk-delete'));
    const dialog = await screen.findByTestId('delete-images-dialog');
    await user.click(await within(dialog).findByTestId('put-in-bin'));
    const done = await within(dialog).findByTestId('delete-images-done');
    expect(done.textContent).toMatch(
      /^2 images are in the bin until .+, each with its own Revert on Review\.$/,
    );
    expect(done.textContent).not.toMatch(/One revision/);
    for (const i of several) expect(x.svc.store.entity(i).deleted).toBe(1);

    await user.click(within(dialog).getByRole('button', { name: 'Take all of these out' }));
    await waitFor(() =>
      expect(within(dialog).getByTestId('delete-images-done')).toHaveTextContent(
        '2 images are out of the bin.',
      ),
    );
    expect(api.find('POST', '/wiki/gallery/bin/restore')).toHaveLength(1);
    for (const i of several) expect(x.svc.store.entity(i).deleted).toBe(0);
    // And no others: the image binned before stays in the bin.
    expect(x.svc.store.entity(other).deleted).toBe(1);
    expect(within(dialog).queryByRole('button', { name: 'Take all of these out' })).toBeNull();
  });
});

describe('DASH-5: the messages', () => {
  const goes = Date.parse('2026-12-31T12:00:00Z');
  it('DASH-5 the message for one image promises its Revert', () => {
    expect(binnedWords(1, 'Court dress', goes)).toBe(
      `Court dress is in the bin until ${dayOf(goes)}. One revision, on Review: Revert puts it back.`,
    );
  });
  it('DASH-5 the message for several says each has its own Revert', () => {
    expect(binnedWords(3, '3 images', goes)).toBe(
      `3 images are in the bin until ${dayOf(goes)}, each with its own Revert on Review.`,
    );
  });
  it('DASH-5 what Take all of these out and Empty the bin say', () => {
    expect(takenOutWords(3, [])).toBe('3 images are out of the bin.');
    expect(takenOutWords(2, [{ bin: 'b', name: 'Travelling', why: 'deleted already' }])).toBe(
      'One image is out of the bin. Travelling was passed over: it was deleted for good already.',
    );
    expect(emptiedWords({ deleted: 3, failed: 0, addedSince: 0, passedOver: [] })).toBe(
      '3 images were deleted for good.',
    );
    expect(
      emptiedWords({
        deleted: 1,
        failed: 0,
        addedSince: 2,
        passedOver: [
          { bin: 'a', name: 'Court dress', why: 'taken out' },
          { bin: 'b', name: 'Travelling', why: 'taken out' },
        ],
      }),
    ).toBe(
      'One image was deleted for good. 2 images put in the bin since stay there. Court dress and Travelling were passed over: they were taken out of the bin meanwhile.',
    );
  });
});
