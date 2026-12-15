// @vitest-environment jsdom
/**
 * W4c.2 fix: Browse's pages. Choosing a page set the offset and then reset it in the same step, so Next did nothing.
 * The fake API answers from the real `browse` on a world with 250 places more than the reader world's three: Next shows
 * 101–200 and then 201–253, Previous from the third page shows the second, and a filter change starts at page 1 again.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { browse, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
beforeAll(() => {
  let t = Date.UTC(2026, 11, 15);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(17), liveChecks: false });
  buildReaderWorld(svc, W);
  svc.edit(
    W,
    { author: 'importer' },
    Array.from({ length: 250 }, (_, i) => ({
      op: 'create_entity' as const,
      ref: `$p${i}`,
      type: 'place',
      name: `Waystation ${String(i + 1).padStart(3, '0')}`,
    })),
  );
});

const q = (c: Call) => Object.fromEntries(new URLSearchParams(c.query));
const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': () => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, undefined),
    trial: true,
    documents: svc.wikiDocuments(W).length,
  }),
  'GET /wiki/read/browse': (c: Call) => {
    const x = q(c);
    return browse(svc, W, readDate(svc, W, x.asOf), {
      ...(x.type ? { type: x.type } : {}),
      hideStubs: x.hideStubs === '1',
      offset: Number(x.offset ?? 0),
      limit: Number(x.limit ?? 100),
    });
  },
});

const pages = () => within(screen.getByRole('navigation', { name: 'Pages' }));
const shown = async (range: string) =>
  waitFor(() => expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent(range));

describe('Browse’s pages', () => {
  it('Next shows the next hundred, Previous the page before, and a filter starts again at the first', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w/browse?type=place');
    await shown('1–100 of 253');

    await user.click(pages().getByRole('button', { name: 'Next' }));
    await shown('101–200 of 253');
    expect(new URLSearchParams(window.location.search).get('offset')).toBe('100');
    expect(new URLSearchParams(window.location.search).get('type')).toBe('place');

    await user.click(pages().getByRole('button', { name: 'Next' }));
    await shown('201–253 of 253');
    expect(pages().getByRole('button', { name: 'Next' })).toBeDisabled();

    await user.click(pages().getByRole('button', { name: 'Previous' }));
    await shown('101–200 of 253');
    expect(new URLSearchParams(window.location.search).get('offset')).toBe('100');

    // A filter change starts at page 1.
    await user.click(screen.getByLabelText(/Hide stubs/));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('hideStubs')).toBe('1'));
    expect(new URLSearchParams(window.location.search).get('offset')).toBeNull();
  });
});
