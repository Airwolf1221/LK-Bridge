// @vitest-environment jsdom
/**
 * UI-3 (ADR 0151, amendment of 24 December 2026): measuring the time between any two events, in the browser's place
 * (jsdom). The fake API answers from the real reading functions over the timeline world (test/wiki/r1-timeline-world.ts)
 * and a person whose events are known to the day, so every payload is the server's own.
 *
 * - “Measure from here” on a card's ⋮ and on an event's own page; the bar at the reader's foot; “Measure to here” on
 *   any other event, or the bar's search; the answer in UI-2's words, saying which came first, announced once.
 * - The bar survives moving to another page; closing it ends the measuring.
 * - An event with no date is said so in the bar.
 * - All of it by keyboard.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { Ambiguous, entityPage, readDate, search } from '../../src/wiki/reader.js';
import { renderDocument } from '../../src/wiki/render.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import {
  laneFromParam,
  timelineMark,
  timelineScale,
  timelineView,
  type LaneSpec,
} from '../../src/wiki/timeline.js';
import { categoriesOf } from '../../src/wiki/categories.js';
import { gapOf, placeOf } from '../../src/wiki/timeline-gaps.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import { withCategories } from '../wiki/r1-timeline-world.js';
import { addTimelineWorld } from '../wiki/w5b1-timeline-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
beforeAll(() => {
  let now = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', {
    now: () => (now += 1000),
    random: seededRandom(12),
    liveChecks: false,
  });
  withCategories(svc, W, addTimelineWorld(svc, W, buildReaderWorld(svc, W)));
  const cal = svc.calendar(W);
  const day = (text: string) => cleanTextDate(cal, text) as DateSpec;
  const event = (ref: string, name: string, date: DateSpec | null) => [
    { op: 'create_entity', ref, type: 'event', name },
    ...(date ? [{ op: 'set_fact', subject: ref, property: 'date', value: { date } }] : []),
    { op: 'link', from: ref, property: 'participant', to: '$il' },
  ];
  svc.edit(W, { author: 'owner', summary: 'Ilsa Vane’s days' }, [
    { op: 'create_entity', ref: '$i', type: 'character', name: 'Ilsa Vane', firstLife: '$il' },
    ...event('$o', 'Oath of Ilsa', day('Isar 3rd, 5A 821')),
    ...event('$f', 'Feast of Ilsa', day('Isar 19th, 5A 821')),
    ...event('$m', 'Muster of Ilsa', day('Selaphos 2nd, 5A 821')),
    ...event('$r', 'Return of Ilsa', day('Selaphos 9th, 5A 822')),
    ...event('$u', 'Vigil Unrecorded', null),
  ] as Parameters<WikiService['edit']>[2]);
});

beforeEach(() => window.sessionStorage.clear());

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
const searches: string[] = [];
const views: string[] = [];

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': read((q) => ({
    wiki: 'live',
    slug: W,
    name: 'Arkona',
    date: date(q),
    documents: svc.wikiDocuments(W).length,
    writable: false,
    types: [],
  })),
  'GET /wiki/read/entity': read((q) => {
    const d = date(q);
    try {
      return {
        wiki: 'live',
        ...entityPage(svc, W, q.get('ref')!, d, { onPerson: true, life: q.get('life') ?? null }),
      };
    } catch (e) {
      if (e instanceof Ambiguous) return { date: d, ambiguous: { ref: e.ref, choices: e.choices } };
      throw e;
    }
  }),
  'GET /wiki/read/document': read((q) => {
    const d = renderDocument(svc, W, q.get('uid')!);
    const owner = d.entity ? svc.store.entity(d.entity) : null;
    return { ...d, entityName: owner?.display_name ?? null, entityAddress: owner?.slug ?? null };
  }),
  'GET /wiki/read/timeline-scale': read(() => timelineScale(svc, W).info),
  // The route's own reading (src/admin/routes/wiki-read.ts), `list=1` with the categories.
  'GET /wiki/read/timeline-view': read((q) => {
    views.push(q.getAll('lane').join(','));
    const lanes = q
      .getAll('lane')
      .map(laneFromParam)
      .filter((l): l is LaneSpec => l !== null);
    const v = timelineView(svc, W, {
      lanes,
      asOf: date(q),
      ...(q.get('list') === '1' ? { list: true } : {}),
    });
    return q.get('list') === '1'
      ? { ...v, categories: categoriesOf(svc.store.typeDef(svc.wiki(W).id, 'event')) }
      : v;
  }),
  'GET /wiki/read/timeline-mark': read((q) => timelineMark(svc, W, q.get('ref')!, date(q))),
  'GET /wiki/read/timelines-of': read(() => ({ timelines: [] })),
  'GET /wiki/read/search': read((q) => {
    searches.push(`${q.get('q')}|${q.get('type')}`);
    return search(svc, W, q.get('q')!, { ...(q.get('type') ? { type: q.get('type')! } : {}), limit: 8 });
  }),
});

const uidOf = (name: string) =>
  (
    svc.db.prepare('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0').get(name) as {
      uid: string;
    }
  ).uid;

async function openIlsa() {
  installApi(routes());
  const user = userEvent.setup();
  renderApp('/ui/w/Ilsa%20Vane/timeline');
  const list = await screen.findByTestId('timeline-vertical', {}, { timeout: 4000 });
  await waitFor(() => expect(list.querySelectorAll('.tl-item').length).toBeGreaterThan(3));
  return { user, list };
}

const card = (root: HTMLElement, title: string) =>
  [...root.querySelectorAll<HTMLElement>('.tl-line > .tl-item')].find(
    (li) => li.querySelector('.tl-card-title')?.textContent === title,
  )!;

/** The gap's words between two of Ilsa's days, from UI-2's function. */
function between(a: string, b: string): string {
  const cal = svc.calendar(W);
  const point = (name: string) =>
    svc.db
      .prepare(
        "SELECT d.value_lo AS lo, d.value_hi AS hi FROM facts d JOIN entities e ON e.id = d.subject_id WHERE e.display_name = ? AND d.property = 'date' AND d.deleted = 0",
      )
      .get(name) as { lo: number; hi: number } | undefined;
  const pa = point(a)!;
  const pb = point(b)!;
  const g = gapOf(cal, placeOf(cal, { kind: 'point', ...pa }), placeOf(cal, { kind: 'point', ...pb }))!;
  return `${g.words.replace(/ later$/, '')}${g.days === null ? '' : ` (${g.days.toLocaleString('en-GB')} days)`}`;
}

describe('UI-3: measuring between two events', () => {
  it('UI-3 the bar survives moving to another page, and closing it ends the measuring', async () => {
    const { user, list } = await openIlsa();
    // Start from a card's ⋮.
    await user.click(
      within(card(list, 'Oath of Ilsa')).getByRole('button', { name: 'More about Oath of Ilsa' }),
    );
    await user.click(
      await within(card(list, 'Oath of Ilsa')).findByRole('button', { name: 'Measure from here' }),
    );
    const bar = await screen.findByTestId('measure-bar');
    expect(bar).toHaveAccessibleName('Measuring the time between two events');
    await waitFor(() =>
      expect(within(bar).getByTestId('measure-from-line').textContent).toBe(
        'From Oath of Ilsa, Isar 3rd, 5A 821. Choose another event.',
      ),
    );
    expect(sessionStorage.getItem('lkb.reader.measure')).toContain(uidOf('Oath of Ilsa'));
    // Move to another page (the event's own): the bar stays, and the page offers “Measure to here”.
    await user.click(within(card(list, 'Return of Ilsa')).getByRole('link', { name: 'Return of Ilsa' }));
    await waitFor(() => expect(screen.getByTestId('entity-name').textContent).toContain('Return of Ilsa'));
    expect(screen.getByTestId('measure-bar')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Measure to here' }));
    const answer = await within(screen.getByTestId('measure-bar')).findByTestId('measure-answer');
    const time = `Return of Ilsa is ${between('Oath of Ilsa', 'Return of Ilsa')} after Oath of Ilsa.`;
    await waitFor(() => expect(within(answer).getAllByTestId('measure-line')[0]!.textContent).toBe(time));
    expect(time).toMatch(/^Return of Ilsa is 1 year, .*\(\d[\d,]* days\) after Oath of Ilsa\.$/);
    // Both events with links and their dates.
    expect(within(answer).getAllByRole('link', { name: 'Oath of Ilsa' })).toHaveLength(2);
    expect(within(answer).getAllByRole('link', { name: 'Return of Ilsa' })).toHaveLength(2);
    expect(answer.querySelector('.measure-pair')!.textContent).toContain('Isar 3rd, 5A 821');
    expect(answer.querySelector('.measure-pair')!.textContent).toContain('Selaphos 9th, 5A 822');
    // Announced once, in the live region.
    expect(screen.getByTestId('measure-announce').textContent).toBe(time);
    // Following a link from the bar keeps it; on the first event's page, it says it is measuring from there.
    await user.click(within(answer).getAllByRole('link', { name: 'Oath of Ilsa' })[0]!);
    await waitFor(() => expect(screen.getByTestId('entity-name').textContent).toContain('Oath of Ilsa'));
    expect(screen.getByTestId('measure-here')).toHaveTextContent('Measuring from here');
    expect(screen.getByTestId('measure-bar')).toBeInTheDocument();
    await user.click(
      within(screen.getByTestId('measure-bar')).getByRole('button', { name: 'Stop measuring' }),
    );
    expect(screen.queryByTestId('measure-bar')).toBeNull();
    expect(sessionStorage.getItem('lkb.reader.measure')).toBeNull();
    expect(screen.getByRole('button', { name: 'Measure from here' })).toBeInTheDocument();
  });

  it('UI-3 two events that aren’t neighbours, either order, through the bar’s search', async () => {
    const { user, list } = await openIlsa();
    // Picked later first: the earlier is “before”.
    await user.click(
      within(card(list, 'Muster of Ilsa')).getByRole('button', { name: 'More about Muster of Ilsa' }),
    );
    await user.click(
      await within(card(list, 'Muster of Ilsa')).findByRole('button', { name: 'Measure from here' }),
    );
    const bar = await screen.findByTestId('measure-bar');
    await user.type(within(bar).getByRole('searchbox'), 'Oath');
    await user.click(
      await within(bar).findByRole('button', { name: 'Measure to Oath of Ilsa' }, { timeout: 2000 }),
    );
    expect(searches.at(-1)).toBe('Oath|event');
    const words = between('Oath of Ilsa', 'Muster of Ilsa');
    await waitFor(() =>
      expect(within(bar).getAllByTestId('measure-line')[0]!.textContent).toBe(
        `Oath of Ilsa is ${words} before Muster of Ilsa.`,
      ),
    );
    // “Choose another” keeps the first event; an event with no date is said so, in the bar.
    await user.click(within(bar).getByRole('button', { name: 'Choose another' }));
    expect(within(bar).getByTestId('measure-from-line').textContent).toMatch(/^From Muster of Ilsa, /);
    await user.type(within(bar).getByRole('searchbox'), 'Vigil Unrecorded');
    await user.click(
      await within(bar).findByRole('button', { name: 'Measure to Vigil Unrecorded' }, { timeout: 2000 }),
    );
    await waitFor(() =>
      expect(within(bar).getAllByTestId('measure-line')[0]!.textContent).toBe(
        'Vigil Unrecorded has no date, so it can’t be measured.',
      ),
    );
    expect(within(bar).getByTestId('measure-answer').textContent).toContain('no date');
  });

  it('UI-3 keyboard only', async () => {
    const { user, list } = await openIlsa();
    const tabTo = async (el: () => HTMLElement | null) => {
      for (let i = 0; i < 80 && document.activeElement !== el(); i++) await user.tab();
      expect(document.activeElement).toBe(el());
    };
    const more = within(card(list, 'Oath of Ilsa')).getByRole('button', { name: 'More about Oath of Ilsa' });
    more.focus();
    await user.keyboard('{Enter}');
    await within(card(list, 'Oath of Ilsa')).findByRole('button', { name: 'Measure from here' });
    await tabTo(() =>
      within(card(list, 'Oath of Ilsa')).queryByRole('button', { name: 'Measure from here' }),
    );
    await user.keyboard('{Enter}');
    // The bar's search takes focus.
    const bar = await screen.findByTestId('measure-bar');
    await waitFor(() => expect(document.activeElement).toBe(within(bar).getByRole('searchbox')));
    await user.keyboard('Feast');
    const pick = await within(bar).findByRole(
      'button',
      { name: 'Measure to Feast of Ilsa' },
      { timeout: 2000 },
    );
    await tabTo(() => pick);
    await user.keyboard('{Enter}');
    // The answer takes focus, and is announced.
    const answer = await within(bar).findByTestId('measure-answer');
    const time = `Feast of Ilsa is ${between('Oath of Ilsa', 'Feast of Ilsa')} after Oath of Ilsa.`;
    expect(time).toBe('Feast of Ilsa is 2 weeks (16 days) after Oath of Ilsa.');
    await waitFor(() => expect(screen.getByTestId('measure-announce').textContent).toBe(time));
    await waitFor(() => expect(document.activeElement).toBe(answer));
    // “Choose another” by keyboard, back to the search; then the close.
    await tabTo(() => within(bar).queryByRole('button', { name: 'Choose another' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(within(bar).getByRole('searchbox')));
    expect(screen.getByTestId('measure-announce').textContent).toBe('');
    await tabTo(() => within(bar).queryByRole('button', { name: 'Stop measuring' }));
    await user.keyboard('{Enter}');
    expect(screen.queryByTestId('measure-bar')).toBeNull();
  });
});
