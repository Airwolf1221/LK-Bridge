// @vitest-environment jsdom
/**
 * FB-147 (the owner's decision of 22 December 2026): the reader's Life tab, in the browser's place (jsdom). The fake
 * API answers from the real reading functions over the reader world and the Life tab's own (test/wiki/life-tab-world.ts).
 *
 * - Aria Vell's page has a Life tab, first of the generated tabs, but opens on another tab.
 * - The tab tells the open life in chapters, marks the one at the reader's date, links each line's entity and joins the
 *   event of the same day; the rest are counted and open in place; the other life is folded.
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { lifeTab } from '../../src/wiki/life-tab.js';
import { entityPage, readDate, timelineTab } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { addLifeTabWorld } from '../wiki/life-tab-world.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let x: ReturnType<typeof addLifeTabWorld>;
beforeAll(() => {
  let t = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(147),
    liveChecks: false,
  });
  buildReaderWorld(svc, W);
  x = addLifeTabWorld(svc, W);
});

const query = (c: Call): Record<string, string> => Object.fromEntries(new URLSearchParams(c.query));
const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': (c: Call) => ({
    slug: W,
    name: 'Arkona',
    date: readDate(svc, W, query(c).asOf),
    documents: svc.wikiDocuments(W).length,
  }),
  'GET /wiki/read/entity': (c: Call) => {
    const q = query(c);
    return entityPage(svc, W, q.ref!, readDate(svc, W, q.asOf), { onPerson: true, life: q.life ?? null });
  },
  'GET /wiki/read/document': (c: Call) => {
    const d = renderDocument(svc, W, query(c).uid!);
    const owner = d.entity ? svc.store.entity(d.entity) : null;
    return { ...d, entityName: owner?.display_name ?? null, entityAddress: owner?.slug ?? null };
  },
  'GET /wiki/read/life': (c: Call) => {
    const q = query(c);
    return lifeTab(svc, W, q.ref!, readDate(svc, W, q.asOf));
  },
  'GET /wiki/read/timeline': (c: Call) => timelineTab(svc, W, query(c).ref!),
});

describe('FB-147: the Life tab', () => {
  it('FB-147 is the first generated tab, and not the one the page opens on', async () => {
    installApi(routes());
    renderApp(`/ui/w/${svc.store.entity(x.aria).slug}`);
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Life', 'Lived timeline']);
    expect(screen.getByRole('tab', { name: 'Life' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Lived timeline' })).toHaveAttribute('aria-selected', 'true');
  });

  it('FB-147 tells the life in chapters at an old date, with links, the joined event and the rest counted', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/${svc.store.entity(x.aria).slug}/life?asOf=${encodeURIComponent('5A 850')}`);
    const life = within(await screen.findByTestId('life-tab'));
    // Two lives: the one at the date open, the other folded to one line.
    const stories = (await screen.findByTestId('life-tab')).querySelectorAll('details');
    expect([...stories].map((d) => d.open)).toEqual([true, false]);
    expect(stories[0]!.querySelector('summary')).toHaveTextContent('First lifeKira Tal, 5A 800 to 5A 860');
    expect(
      life.getAllByRole('heading', { level: 3 }).map((h) => h.textContent?.replace(/\s*Edit$/, '')),
    ).toEqual(['Aria Vell', 'Aria Solenne', 'Kira Solenne', 'Kira Tal', 'Seren']);
    const tal = within(life.getByRole('region', { name: 'Kira Tal' }));
    expect(tal.getByText('At 5A 850')).toBeInTheDocument();
    expect(tal.getByText(/^Still/).closest('p')).toHaveTextContent('Still Empress of Tianluo');
    expect(life.getByRole('region', { name: 'Kira Solenne' })).not.toHaveTextContent('At 5A 850');
    const solenne = within(life.getByRole('region', { name: 'Aria Solenne' }));
    expect(solenne.getByRole('link', { name: 'Lantern Harbour' }).closest('li')).toHaveTextContent(
      'Settled in Lantern Harbour5A 816',
    );
    expect(solenne.getByRole('link', { name: 'The adoption rite' }).closest('li')).toHaveTextContent(
      'Adopted by Mira Solenne',
    );
    await user.click(solenne.getByRole('button', { name: 'and 3 more events' }));
    expect(solenne.getByRole('list', { name: 'More events' })).toHaveTextContent('The lantern fire');
    // No uids, statuses or truth badges where nothing is in doubt.
    expect(screen.getByTestId('life-tab').textContent).not.toMatch(/\b[ef]_[0-9a-z]{6,}/);
    expect(screen.getByTestId('life-tab').querySelector('.truth')).toBeNull();
  });
});
