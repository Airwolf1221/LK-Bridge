// @vitest-environment jsdom
/**
 * DASH-9 (brief #331): the vertical timeline gives each card the role and side of the lanes shown, says when a range
 * hides items and clears it, says when a lane leaves members out, survives a lane typed as a shared name, and counts
 * every undated item. The fake API answers from the real reading functions over the timeline world
 * (test/wiki/w5b1-timeline-world.ts), so every payload is the server's own.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { categoriesOf } from '../../src/wiki/categories.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { laneFromParam, timelineScale, timelineView, type LaneSpec } from '../../src/wiki/timeline.js';
import { makeTimeline, rangeOfTimeline, readTimeline } from '../../src/wiki/timelines.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import { addTimelineWorld, type TimelineWorld } from '../wiki/w5b1-timeline-world.js';
import { arrange, asWords, buildList } from '../../ui/src/reader/timeline-list';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let t: TimelineWorld;
let saved: string;
beforeAll(() => {
  let now = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', {
    now: () => (now += 1000),
    random: seededRandom(331),
    liveChecks: false,
  });
  t = addTimelineWorld(svc, W, buildReaderWorld(svc, W));
  // Two pages that share a name.
  svc.edit(W, { author: 'owner' }, [
    { op: 'create_entity', type: 'character', name: 'Aren Hollow', ref: '$a' },
    { op: 'create_entity', type: 'place', name: 'Aren Hollow', ref: '$b', distinct: true },
  ]);
  // Sixty undated events: more than one page of them.
  svc.edit(
    W,
    { author: 'owner' },
    Array.from({ length: 60 }, (_, i) => ({ op: 'create_entity', type: 'event', name: `Undated ${i}` })),
  );
  // More than a lane's hundred members.
  svc.edit(
    W,
    { author: 'owner' },
    Array.from({ length: 101 }, (_, i) => ({ op: 'create_entity', type: 'polity', name: `Guild ${i}` })),
  );
  saved = makeTimeline(svc, W, {
    title: 'The siege years',
    lanes: [{ kind: 'entity', entity: t.kael }],
    from: '5A 846',
    to: '5A 848',
  }).timeline!.slug;
});

const params = (c: Call) => new URLSearchParams(c.query);
const read =
  (f: (q: URLSearchParams) => unknown) =>
  (c: Call): unknown => {
    try {
      return f(params(c));
    } catch (e) {
      if (e instanceof WikiError)
        return {
          status: e.code === 'NOT_FOUND' ? 404 : 400,
          body: { error: { code: e.code, message: e.message } },
        };
      throw e;
    }
  };
const date = (q: URLSearchParams) => readDate(svc, W, q.get('asOf') ?? undefined);

function viewOf(q: URLSearchParams) {
  const lanes = q
    .getAll('lane')
    .map(laneFromParam)
    .filter((l): l is LaneSpec => l !== null);
  const from = q.get('from') ? readDate(svc, W, q.get('from')).spec : null;
  const to = q.get('to') ? readDate(svc, W, q.get('to')).spec : null;
  const v = timelineView(svc, W, {
    lanes,
    ...rangeOfTimeline(svc, W, from, to),
    asOf: date(q),
    ...(q.get('undatedAfter') ? { undatedAfter: q.get('undatedAfter')! } : {}),
    ...(q.get('list') === '1' ? { list: true } : {}),
  });
  if (q.get('list') !== '1') return v;
  return { ...v, categories: categoriesOf(svc.store.typeDef(svc.wiki(W).id, 'event')) };
}

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': read((q) => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: date(q),
    documents: svc.wikiDocuments(W).length,
    writable: true,
    types: [{ key: 'character', label: 'Character' }],
  })),
  'GET /wiki/read/timeline-scale': read(() => timelineScale(svc, W).info),
  'GET /wiki/read/timeline-view': read(viewOf),
  'GET /wiki/read/timelines-of': read(() => ({ timelines: [] })),
  'GET /wiki/read/saved-timeline': read((q) =>
    readTimeline(svc, W, q.get('ref')!, date(q), q.get('view') === '0' ? { view: false } : {}),
  ),
  'GET /wiki/read/collections': read(() => ({ collections: [] })),
});

async function open(path: string) {
  installApi(routes());
  const user = userEvent.setup();
  renderApp(`/ui/w/${path}`);
  const list = await screen.findByTestId('timeline-vertical', {}, { timeout: 4000 });
  return { user, list };
}

const query = () => new URLSearchParams(window.location.search);
const count = () => screen.getByTestId('timeline-vertical-count').textContent;

describe('DASH-9', () => {
  it('DASH-9 a shared event shows the visible person’s role and side', () => {
    const lanes: LaneSpec[] = [
      { kind: 'entity', entity: t.kael },
      { kind: 'entity', entity: t.tarek },
    ];
    const data = {
      ...timelineView(svc, W, { lanes, asOf: date(new URLSearchParams()), list: true }),
      categories: [],
    };
    const cal = svc.calendar(W);
    const built = buildList(data as unknown as Parameters<typeof buildList>[0], cal);
    const [kael, tarek] = built.lanes.map((l) => l.param);
    const siege = (hidden: string[]) => {
      const e = arrange(built, cal, [], new Set(), new Set(hidden)).entries.find(
        (x) => x.kind === 'item' && x.mark.label === 'Siege of the Ford',
      );
      return e?.kind === 'item' ? asWords(e.as) : null;
    };
    // Kael switched off: Tarek's role and side, not Kael's.
    expect(siege([kael!])).toEqual(['as besieger', 'on the side of Voss']);
    // Tarek switched off: Kael's.
    expect(siege([tarek!])).toEqual(['as defender', 'on the side of the Ward']);
    // Both shown: each with the name.
    expect(siege([])).toEqual([
      'Kael Dorn as defender, on the side of the Ward',
      'Tarek Voss as besieger, on the side of Voss',
    ]);
  });

  it('DASH-9 a shared event shows the visible person’s role and side on the card', async () => {
    const { user, list } = await open(`timeline?lane=e:${t.kael}&lane=e:${t.tarek}`);
    const card = () =>
      [...list.querySelectorAll<HTMLElement>('.tl-line > .tl-item')].find(
        (li) => li.querySelector('.tl-card-title')?.textContent === 'Siege of the Ford',
      )!;
    await waitFor(() => expect(card()).toBeTruthy());
    expect(card().querySelector('.tl-card-date')).toHaveTextContent(
      'Kael Dorn as defender, on the side of the Ward · Tarek Voss as besieger, on the side of Voss',
    );
    const lanes = within(screen.getByRole('group', { name: 'Show or hide by lane' }));
    await user.click(lanes.getByRole('button', { name: /Kael Dorn/ }));
    await waitFor(() => expect(card().querySelector('.tl-card-date')).toHaveTextContent('as besieger'));
    expect(card().querySelector('.tl-card-date')).toHaveTextContent('on the side of Voss');
    expect(card().querySelector('.tl-card-date')).not.toHaveTextContent('defender');
    expect(card().querySelector('.tl-card-date')).not.toHaveTextContent('the Ward');
  });

  it('DASH-9 a list says its range and can clear it: one left by zooming the chart', async () => {
    // The chart leaves its range in the address; on the list it hid everything without a word.
    const { user } = await open('chronology?from=5A%20100&to=5A%20101');
    await waitFor(() => expect(count()).toMatch(/^0 items/));
    expect(screen.getByTestId('timeline-vertical-range')).toHaveTextContent('Showing 5A 100 to 5A 101');
    await user.click(screen.getByRole('button', { name: 'Show everything' }));
    await waitFor(() => expect(screen.queryByTestId('timeline-vertical-range')).toBeNull());
    expect(query().get('from')).toBeNull();
    expect(query().get('to')).toBeNull();
    await waitFor(() => expect(count()).not.toMatch(/^0 items/));
  });

  it('DASH-9 a list says its range and can clear it: a saved range', async () => {
    const { user } = await open(`timelines/${saved}`);
    const range = await screen.findByTestId('timeline-vertical-range');
    expect(range).toHaveTextContent('Showing 5A 846 to 5A 848');
    const form = within(screen.getByRole('form', { name: 'The range shown' }));
    expect(form.getByLabelText('From')).toHaveValue('5A 846');
    expect(form.getByLabelText('To')).toHaveValue('5A 848');
    await user.click(within(range).getByRole('button', { name: 'Show everything' }));
    await waitFor(() => expect(screen.queryByTestId('timeline-vertical-range')).toBeNull());
    // Blank over the saved range, so the saved one doesn't come back.
    expect(query().get('from')).toBe('');
    expect(query().get('to')).toBe('');
    const after = within(screen.getByRole('form', { name: 'The range shown' }));
    expect(after.getByLabelText('From')).toHaveValue('');
    expect(after.getByLabelText('To')).toHaveValue('');
    // The owner can save the change: the range cleared.
    expect(screen.getByRole('button', { name: 'Save the changes' })).toBeInTheDocument();
  });

  it('DASH-9 a lane with more than 100 members says so on the list', async () => {
    await open('timeline?lane=q:type%3Dpolity');
    expect(await screen.findByTestId('timeline-vertical-less')).toHaveTextContent(
      /^\d+ more members are not drawn\.$/,
    );
  });

  it('DASH-9 an ambiguous lane doesn’t break the others', async () => {
    const { user, list } = await open(`timeline?lane=e:Aren%20Hollow&lane=e:${t.kael}`);
    const asked = await screen.findByTestId('timeline-lane-ambiguous');
    expect(asked).toHaveTextContent('“Aren Hollow” means several pages: choose one for this lane.');
    // The other lane is drawn.
    await waitFor(() => expect(list.querySelectorAll('.tl-item').length).toBeGreaterThan(5));
    const choices = within(asked).getAllByRole('button', { name: 'Aren Hollow' });
    expect(choices).toHaveLength(2);
    await user.click(choices[0]!);
    await waitFor(() => expect(screen.queryByTestId('timeline-lane-ambiguous')).toBeNull());
    const now = query().getAll('lane');
    expect(now).toHaveLength(2);
    expect(now[0]).toMatch(/^e:e_[0-9a-z]{16}$/);
    expect(now[1]).toBe(`e:${t.kael}`);
  });

  it('DASH-9 the undated count is the total', async () => {
    const total = timelineView(svc, W, {
      lanes: [{ kind: 'all' }],
      asOf: date(new URLSearchParams()),
      list: true,
    }).lanes[0]!.rows.reduce((n, r) => n + r.undatedTotal, 0);
    expect(total).toBeGreaterThan(50);
    await open('chronology');
    await waitFor(() => expect(count()).toContain(`, and ${total} undated`));
    // Only the first page of them is loaded.
    expect(screen.getByTestId('timeline-vertical-undated').querySelectorAll('li')).toHaveLength(50);
  });
});
