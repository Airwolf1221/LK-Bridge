// @vitest-environment jsdom
/**
 * R1.2 (ADR 0151): the vertical timeline and the event categories, in the browser's place (jsdom). The fake API answers
 * from the real reading functions over the timeline world with its categories (test/wiki/r1-timeline-world.ts), so
 * every payload is the server's own.
 *
 * - The list is the Timeline tab's default: items in date order, the gaps in the margin from the calendar engine (none
 *   where a date is too uncertain), approximate “c.” and faded, bounded with a bracket, a span's length, “possibly”
 *   labelled, the undated last; Ages and lives as dividers, which the contents column lists.
 * - Tracks: an event's category in its colour (its chip's text black or white as reads), uncategorised neutral, a fact's
 *   kind outlined; chips with counts filter, in the address and remembered per timeline; several lanes interleave, each
 *   card marked with its lane, with a lane filter.
 * - List | Chart in the address; a timeline block draws the list too, its dividers not the page's sections.
 * - The Types page's categories: previews in both themes with their contrast; a colour that fails refused in words
 *   before it is sent; an add sent as one type change; a category in use cannot be removed.
 * - A long timeline (5,000 items) draws only what is near the screen, quickly.
 */
import { act, fireEvent, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkColour, SEED_CATEGORIES } from '../../src/wiki/categories.js';
import { seededRandom } from '../../src/wiki/ids.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { factForm, fieldsFor } from '../../src/wiki/owner-facts.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { Ambiguous, entityPage, readDate } from '../../src/wiki/reader.js';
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
import { rangeOfTimeline } from '../../src/wiki/timelines.js';
import { categoriesOf } from '../../src/wiki/categories.js';
import { typesPage } from '../../src/wiki/type-changes.js';
import { typeOpSchema, typeOpWords } from '../../src/wiki/type-changes.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import { withCategories, WORLD_CATEGORIES } from '../wiki/r1-timeline-world.js';
import { addTimelineWorld, type TimelineWorld } from '../wiki/w5b1-timeline-world.js';
import type { Call } from './helpers';
import { App } from '../../ui/src/app';
import { baseRoutes, factory, installApi, renderApp, SESSION, useDom } from './helpers';

useDom();

const W = 'arkona';
let svc: WikiService;
let t: TimelineWorld;
beforeAll(() => {
  let now = Date.UTC(2026, 11, 18);
  svc = WikiService.open(':memory:', {
    now: () => (now += 1000),
    random: seededRandom(12),
    liveChecks: false,
  });
  t = withCategories(svc, W, addTimelineWorld(svc, W, buildReaderWorld(svc, W)));
  svc.edit(W, { author: 'owner', summary: 'A chronicle with a timeline' }, [
    { op: 'create_document', entity: t.kael, name: 'Chronicle', ref: '$d' },
    {
      op: 'insert_block',
      document: '$d',
      content: { type: 'paragraph', content: [{ type: 'text', text: 'Kael’s years at the Ford.' }] },
    },
    {
      op: 'insert_block',
      document: '$d',
      content: { type: 'timeline', lanes: [{ kind: 'entity', entity: t.kael }], caption: 'The Ford years' },
    },
  ]);
  // UI-2: a person whose events are known to the day, two of them timed and one not, all on the same day.
  const cal = svc.calendar(W);
  const day = (text: string) => cleanTextDate(cal, text) as DateSpec & { kind: 'exact' };
  const at = (text: string, hour: number) => ({ ...day(text), hour, minute: 0 });
  const event = (ref: string, name: string, date: DateSpec) => [
    { op: 'create_entity', ref, type: 'event', name },
    { op: 'set_fact', subject: ref, property: 'date', value: { date } },
    { op: 'link', from: ref, property: 'participant', to: '$il' },
  ];
  svc.edit(W, { author: 'owner', summary: 'Ilsa Vane’s days' }, [
    { op: 'create_entity', ref: '$i', type: 'character', name: 'Ilsa Vane', firstLife: '$il' },
    ...event('$o', 'Oath of Ilsa', day('Isar 3rd, 5A 821')),
    ...event('$f', 'Feast of Ilsa', day('Isar 19th, 5A 821')),
    ...event('$d', 'Dawn Vigil', at('Isar 19th, 5A 821', 6)),
    ...event('$n', 'Noon Muster', at('Isar 19th, 5A 821', 12)),
    ...event('$r', 'Return of Ilsa', day('Selaphos 9th, 5A 822')),
  ] as Parameters<WikiService['edit']>[2]);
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

/** The timeline view as the read route answers it (src/admin/routes/wiki-read.ts), `list=1` with the categories. */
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
    ...(q.get('width') ? { width: Number(q.get('width')) } : {}),
  });
  if (q.get('list') !== '1') return v;
  return { ...v, categories: categoriesOf(svc.store.typeDef(svc.wiki(W).id, 'event')) };
}

const typeChanges: unknown[] = [];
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
  'GET /wiki/read/timeline-view': read(viewOf),
  'GET /wiki/read/timeline-mark': read((q) => timelineMark(svc, W, q.get('ref')!, date(q))),
  'GET /wiki/read/timelines-of': read(() => ({ timelines: [] })),
  'GET /wiki/read/types': read(() => ({
    types: typesPage(svc.store, svc.wiki(W).id, () => false),
    writable: true,
  })),
  'POST /wiki/types/change': (c: Call) => {
    const op = typeOpSchema.parse((c.body as { operation: unknown }).operation);
    typeChanges.push(op);
    try {
      const r = svc.edit(W, { author: 'owner', summary: `Type change: ${typeOpWords(op)}` }, [op]);
      return { revision: r.revision, message: `Done: ${typeOpWords(op)} (${r.revision}).` };
    } catch (e) {
      if (e instanceof WikiError)
        return { status: 400, body: { error: { code: e.code, message: e.message } } };
      throw e;
    }
  },
  'GET /wiki/edit/fact': read((q) => factForm(svc, W, q.get('uid')!)),
  'GET /wiki/edit/fields': read((q) => fieldsFor(svc, W, q.get('entity')!)),
});

async function openKael(extra = '') {
  installApi(routes());
  const user = userEvent.setup();
  renderApp(`/ui/w/Kael%20Dorn/timeline${extra}`);
  const list = await screen.findByTestId('timeline-vertical', {}, { timeout: 4000 });
  await waitFor(() => expect(list.querySelectorAll('.tl-item').length).toBeGreaterThan(5));
  return { user, list };
}

const titles = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('.tl-line > .tl-item .tl-card-title')].map((e) => e.textContent);
const card = (root: HTMLElement, title: string) =>
  [...root.querySelectorAll<HTMLElement>('.tl-line > .tl-item')].find(
    (li) => li.querySelector('.tl-card-title')?.textContent === title,
  )!;

describe('the vertical timeline', () => {
  it('is the Timeline tab’s default: in date order, the undated last, Ages and lives as dividers', async () => {
    const { list } = await openKael();
    const shown = titles(list);
    expect(shown).not.toContain('Warden of Red Ford');
    expect(shown).not.toContain('Ashar City');
    expect(shown.indexOf('Founding of the Ward')).toBeLessThan(shown.indexOf('Muster of Isar'));
    expect(shown.indexOf('Muster of Isar')).toBeLessThan(shown.indexOf('The Long Ride'));
    expect(shown.indexOf('The Long Ride')).toBeLessThan(shown.indexOf('Siege of the Ford'));
    // The line's entries: the Age first, then the first life, its items, then the second life.
    const line = [...list.querySelectorAll<HTMLElement>('.tl-line > li')].map((li) =>
      li.classList.contains('tl-divider')
        ? `— ${li.textContent.trim()}`
        : li.querySelector('.tl-card-title')!.textContent,
    );
    expect(line.slice(0, 2)).toEqual(['— Fifth Arkonan Age', '— Life: Kael Dorn']);
    expect(line.indexOf('— Life: Kael the Returned')).toBeGreaterThan(line.indexOf('Siege of the Ford'));
    // The undated, last, under “Undated”, with “Add its date” for an event.
    const undated = within(screen.getByTestId('timeline-vertical-undated'));
    expect(undated.getByRole('heading', { name: 'Undated' })).toBeInTheDocument();
    expect(undated.getByRole('link', { name: 'A Night Unremembered' })).toBeInTheDocument();
    expect(undated.getByRole('button', { name: 'Add its date' })).toBeInTheDocument();
    // The contents column lists the dividers.
    const column = screen.getByTestId('contents-column');
    await waitFor(() =>
      expect(
        within(column)
          .getAllByRole('link')
          .map((a) => a.textContent),
      ).toEqual(['Fifth Arkonan Age', 'Life: Kael Dorn', 'Life: Kael the Returned', 'Undated']),
    );
  });

  it('says the gap since the item before, at the coarser precision, and none where a date is too uncertain (UI-2: months as well as years between months)', async () => {
    const { list } = await openKael();
    const when = (title: string) => card(list, title).querySelector('.tl-when')!;
    expect(when('Founding of the Ward')).toHaveTextContent(/^Isar 3rd, 5A 821$/);
    // Known only to the month: years and months, and no day count (UI-2).
    expect(when('Muster of Isar')).toHaveTextContent(/^Isar 5A 825\s*4 years later$/);
    expect(when('Muster of Isar').querySelector('.tl-gap-days')).toBeNull();
    // Approximate: “c.” and faded; bounded: its years and a bracket; neither has a gap after it.
    expect(when('The Long Ride')).toHaveTextContent(/^c\. 5A 840$/);
    expect(card(list, 'The Long Ride')).toHaveClass('tl-faded');
    expect(when('The Quiet Treaty')).toHaveTextContent(/^5A 841 – 5A 845$/);
    expect(card(list, 'The Quiet Treaty').querySelector('.tl-marker-bounded')).not.toBeNull();
    expect(card(list, 'The Quiet Treaty')).toHaveTextContent('between 5A 841 and 5A 845');
    expect(when('Siege of the Ford').querySelector('.tl-gap')).toBeNull();
    // A span: from and to, and how long it lasted .
    expect(card(list, 'Siege of the Ford')).toHaveTextContent('5A 846 – 5A 848');
    expect(card(list, 'Siege of the Ford')).toHaveTextContent('for 2 years');
  });

  it('UI-2 the margin says the gap in years, months, weeks and days, with the days elapsed under it', async () => {
    installApi(routes());
    renderApp('/ui/w/Ilsa%20Vane/timeline');
    const list = await screen.findByTestId('timeline-vertical', {}, { timeout: 4000 });
    await waitFor(() => expect(list.querySelectorAll('.tl-item').length).toBe(5));
    expect(titles(list)).toEqual([
      'Oath of Ilsa',
      'Feast of Ilsa',
      'Dawn Vigil',
      'Noon Muster',
      'Return of Ilsa',
    ]);
    const gapOf = (title: string) => card(list, title).querySelector('.tl-gap')?.textContent ?? null;
    const daysOf = (title: string) => card(list, title).querySelector('.tl-gap-days')?.textContent ?? null;
    expect(gapOf('Oath of Ilsa')).toBeNull();
    // The words, then the days elapsed on their own line.
    expect(gapOf('Feast of Ilsa')).toBe('2 weeks later');
    expect(daysOf('Feast of Ilsa')).toBe('(16 days)');
    expect(card(list, 'Feast of Ilsa').querySelector('.tl-when')).toHaveTextContent(
      /^Isar 19th, 5A 821\s*2 weeks later\s*\(16 days\)$/,
    );
    // The same day is unchanged: in order where it is known, else said not to be.
    expect(gapOf('Dawn Vigil')).toBe('the same day, order not known');
    expect(daysOf('Dawn Vigil')).toBeNull();
    expect(gapOf('Noon Muster')).toBe('then');
    expect(daysOf('Noon Muster')).toBeNull();
    // From Isar 19th: a year later is Isar 19th, and Selaphos 9th is before Selaphos 19th, so days only.
    expect(gapOf('Return of Ilsa')).toBe('1 year and 32 days later');
    expect(daysOf('Return of Ilsa')).toBe('(748 days)');
  });

  it('marks each item with its track: a category in its colour, uncategorised neutral', async () => {
    const { list } = await openKael();
    const chip = (title: string) => card(list, title).querySelector<HTMLElement>('.tl-chip')!;
    const military = SEED_CATEGORIES.find((c) => c.name === 'Military')!.colour;
    expect(chip('Siege of the Ford')).toHaveTextContent('Military');
    expect(chip('Siege of the Ford').style.background).toBe(rgb(military));
    expect(chip('Siege of the Ford').style.color).toBe(rgb(checkColour(military).text));
    expect(chip('The Quiet Treaty')).toHaveTextContent('Uncategorised');
    expect(list.querySelector('.tl-chip-kind')).toBeNull();
    // The filter chips, with their counts (the uncategorised count includes the undated event).
    const filters = within(screen.getByRole('group', { name: 'Show or hide by track' }));
    expect(filters.getByRole('button', { name: 'Military 4' })).toHaveAttribute('aria-pressed', 'true');
    expect(filters.getByRole('button', { name: 'Uncategorised 3' })).toBeInTheDocument();
    expect(filters.getByRole('button', { name: 'Political 1' })).toBeInTheDocument();
  });

  it('filters by track in the address, remembered for this timeline', async () => {
    const { user, list } = await openKael();
    await user.click(screen.getByRole('button', { name: 'Military 4' }));
    await waitFor(() => expect(titles(list)).not.toContain('Siege of the Ford'));
    expect(new URLSearchParams(window.location.search).getAll('hide')).toEqual(['c.Military']);
    expect(screen.getByRole('button', { name: 'Military 4' })).toHaveAttribute('aria-pressed', 'false');
    expect(titles(list)).toContain('Founding of the Ward');
    // Opened again with nothing in the address: the last choice comes back into it.
    // A new visit (the App mounted again, as R1.1's remembered sections are tested; renderApp would forget them).
    cleanup();
    window.history.replaceState(null, '', '/ui/w/Kael%20Dorn/timeline');
    render(<App session={SESSION} createSource={factory} />);
    const again = { user, list: await screen.findByTestId('timeline-vertical', {}, { timeout: 4000 }) };
    await waitFor(() => expect(again.list.querySelectorAll('.tl-item').length).toBe(5));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).getAll('hide')).toEqual(['c.Military']),
    );
    await waitFor(() => expect(titles(again.list)).not.toContain('Siege of the Ford'));
    // Show all clears it.
    await again.user.click(screen.getByRole('button', { name: 'Show all' }));
    await waitFor(() => expect(titles(again.list)).toContain('Siege of the Ford'));
    expect(new URLSearchParams(window.location.search).getAll('hide')).toEqual([]);
  });

  it('interleaves several lanes by date, each card marked with its lane, with a lane filter', async () => {
    const { user, list } = await openKael(`?lane=e:${t.kael}&lane=e:${t.tarek}`);
    const lanes = within(screen.getByRole('group', { name: 'Show or hide by lane' }));
    expect(lanes.getByRole('button', { name: /Kael Dorn/ })).toHaveAttribute('aria-pressed', 'true');
    const siege = card(list, 'Siege of the Ford');
    // In both lanes: one card, marked with both.
    expect(within(siege).getByText('in the lane Kael Dorn')).toBeInTheDocument();
    expect(within(siege).getByText('in the lane Tarek Voss')).toBeInTheDocument();
    expect(titles(list).filter((x) => x === 'Siege of the Ford')).toHaveLength(1);
    await user.click(lanes.getByRole('button', { name: /Kael Dorn/ }));
    await waitFor(() => expect(titles(list)).not.toContain('Founding of the Ward'));
    expect(titles(list)).toContain('Siege of the Ford');
    expect(new URLSearchParams(window.location.search).getAll('hidelane')).toEqual([`e:${t.kael}`]);
  });

  it('switches to the chart and back, in the address', async () => {
    const { user } = await openKael();
    const nav = within(screen.getByRole('navigation', { name: 'How to show the timeline' }));
    expect(nav.getByRole('link', { name: 'List' })).toHaveAttribute('aria-current', 'page');
    await user.click(nav.getByRole('link', { name: 'Chart' }));
    expect(await screen.findByTestId('timeline-chart')).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get('view')).toBe('chart');
    expect(screen.queryByTestId('timeline-vertical')).toBeNull();
    await user.click(
      within(screen.getByRole('navigation', { name: 'How to show the timeline' })).getByRole('link', {
        name: 'List',
      }),
    );
    expect(await screen.findByTestId('timeline-vertical')).toBeInTheDocument();
    expect(new URLSearchParams(window.location.search).get('view')).toBeNull();
  });

  it('opens an old `view=list` address as the list', async () => {
    const { list } = await openKael('?view=list');
    expect(list).toBeInTheDocument();
  });

  it('⋮ opens the item’s panel: its date to edit, and Add to timeline', async () => {
    const { user, list } = await openKael();
    await user.click(
      within(card(list, 'Siege of the Ford')).getByRole('button', { name: 'More about Siege of the Ford' }),
    );
    const panel = await screen.findByTestId('timeline-panel');
    await waitFor(() => expect(within(panel).getByText('Who took part')).toBeInTheDocument());
    expect(
      await within(card(list, 'Siege of the Ford')).findByRole('button', { name: 'Add to timeline' }),
    ).toBeInTheDocument();
  });

  it('draws a timeline block as the list too, its dividers not the page’s sections', async () => {
    installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/w/Kael%20Dorn');
    await user.click(await screen.findByRole('tab', { name: /Chronicle/ }, { timeout: 4000 }));
    const block = await screen.findByTestId('timeline-block', {}, { timeout: 4000 });
    const list = await within(block).findByTestId('timeline-vertical', {}, { timeout: 4000 });
    await waitFor(() => expect(list.querySelectorAll('.tl-item').length).toBeGreaterThan(5));
    expect(list.querySelector('[data-toc-level]')).toBeNull();
    expect(within(block).getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the event categories on the Types page', () => {
  it('shows each category with its colour in both themes, refuses a failing colour in words, adds as one change', async () => {
    installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/w/types');
    const section = await screen.findByTestId('event-categories', {}, { timeout: 4000 });
    const rows = within(section).getAllByTestId('category-row');
    expect(rows.map((r) => r.querySelector('strong')!.textContent)).toEqual(
      SEED_CATEGORIES.map((c) => c.name),
    );
    // Each previewed on a light and a dark card, with the contrast said.
    const military = rows[2]!;
    const m = checkColour(SEED_CATEGORIES[2]!.colour);
    expect(
      within(military).getByRole('img', { name: new RegExp(`light card: ${m.light.toFixed(1)}:1`) }),
    ).toBeInTheDocument();
    expect(
      within(military).getByRole('img', { name: new RegExp(`dark card: ${m.dark.toFixed(1)}:1`) }),
    ).toBeInTheDocument();
    // In use: cannot be removed; uses counted.
    expect(within(military).getByText(/3 events/)).toBeInTheDocument();
    expect(within(military).getByRole('button', { name: 'Remove Military' })).toBeDisabled();
    expect(within(rows[0]!).getByRole('button', { name: 'Move Historical up' })).toBeDisabled();
    // A colour too light for a light card: refused before it is sent.
    await user.click(within(section).getByRole('button', { name: 'Add a category' }));
    await user.type(within(section).getByLabelText('The new category’s name'), 'Natural');
    const hex = within(section).getByLabelText('The new category’s colour (#rrggbb)');
    await user.clear(hex);
    await user.type(hex, '#e0e0e0');
    expect(within(section).getByRole('alert')).toHaveTextContent('too light against a light card');
    expect(within(section).getByRole('button', { name: 'Add the category' })).toBeDisabled();
    await user.clear(hex);
    await user.type(hex, '#3d7a8a');
    const before = typeChanges.length;
    await user.click(within(section).getByRole('button', { name: 'Add the category' }));
    await waitFor(() => expect(within(section).getAllByTestId('category-row')).toHaveLength(8));
    expect(typeChanges.slice(before)).toEqual([
      {
        op: 'change_field',
        type: 'event',
        field: 'category',
        // DASH-8 (#330): every change names the type's version.
        version: expect.any(Number) as number,
        addValues: ['Natural'],
        colours: { Natural: '#3d7a8a' },
      },
    ]);
    expect(within(section).getByRole('status')).toHaveTextContent('Done');
    // Moved down: one change naming the whole order.
    await user.click(within(section).getByRole('button', { name: 'Move Historical down' }));
    await waitFor(() =>
      expect(within(section).getAllByTestId('category-row')[0]!.querySelector('strong')).toHaveTextContent(
        'Political',
      ),
    );
    expect(typeChanges.at(-1)).toMatchObject({
      order: ['Political', 'Historical', 'Military'].concat(
        SEED_CATEGORIES.slice(3).map((c) => c.name),
        ['Natural'],
      ),
    });
  });
});

describe('a long timeline', () => {
  it('draws only the entries near the screen, the dividers always, quickly', async () => {
    const cal = svc.calendar(W);
    const N = 5000;
    const marks = Array.from({ length: N }, (_, i) => {
      const year = 5001 + Math.floor(i / 10);
      const r = cal.yearRange(year);
      return {
        id: `m${i}`,
        kind: 'event',
        label: `Event ${i}`,
        date: `5A ${year - 5000}`,
        precision: 'year',
        shape: { kind: 'within', unit: 'year', lo: r.lo, hi: r.hi },
        truth: 'true',
        href: `/w/e${i}`,
        entity: `e${i}`,
        category: Object.values(WORLD_CATEGORIES)[i % 3],
        sort: r.lo + i,
      };
    });
    const big = {
      lanes: [
        {
          param: 'all',
          spec: { kind: 'all' },
          kind: 'all',
          name: 'The whole wiki',
          bands: [],
          rows: [
            { id: 'events', key: 'events', label: 'Events', marks, total: N, undated: [], undatedTotal: 0 },
          ],
          extent: null,
        },
      ],
      range: { lo: 0, hi: 1 },
      cursor: null,
      categories: SEED_CATEGORIES,
    };
    installApi({ ...routes(), 'GET /wiki/read/timeline-view': () => big });
    const started = performance.now();
    renderApp('/ui/w/chronology');
    const line = await screen.findByTestId('timeline-vertical-virtual', {}, { timeout: 8000 });
    const took = performance.now() - started;
    expect(line).toHaveAccessibleName(/5,001 entries/);
    const drawn = line.querySelectorAll('.tl-item').length;
    expect(drawn).toBeGreaterThan(5);
    expect(drawn).toBeLessThan(100);
    // The Age's divider is drawn wherever it is.
    expect(line.querySelectorAll('.tl-divider')).toHaveLength(1);
    // Well inside a second on a developer's machine; the bound is loose for CI.
    expect(took).toBeLessThan(4000);
    // Scrolling far down draws the entries there instead.
    const rect = line.getBoundingClientRect();
    line.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect, top: -88 * 3000 });
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    await waitFor(() => expect(line).toHaveTextContent('Event 3000'));
    expect(line).not.toHaveTextContent('Event 10 ');
  });
});

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

it('E-17 / E-18 Chronology edits existing dates and appends without replacing rows', async () => {
  const { toolsOf, call } = await import('../wiki/w5a-tools.js');
  const tools = toolsOf(svc);
  for (const [name, dates] of [
    ['Bound', ['after 4A 628']],
    ['Unknown', ['unknown']],
    ['Conflict', ['after 4A 628', 'before 4A 500']],
  ] as const) {
    const entity = svc.edit(W, { author: 'owner' }, [{ op: 'create_entity', type: 'event', name, ref: '$e' }])
      .refs.$e!;
    for (const [i, date] of dates.entries()) {
      // TOOL-2: an event has one date, so a conflicting claim comes from a second record of it, merged (a contest).
      const into =
        i === 0
          ? entity
          : svc.edit(W, { author: 'owner' }, [
              {
                op: 'create_entity',
                type: 'event',
                name: 'Second record ' + name,
                ref: '$e',
                distinct: true,
              },
            ]).refs.$e!;
      const result = await call(tools, 'wiki_set_facts', {
        entity: into,
        facts: [{ property: 'date', value: { date } }],
      });
      expect(result.isError, result.text).toBe(false);
      if (into !== entity)
        svc.edit(W, { author: 'owner' }, [{ op: 'merge_entities', from: into, into: entity }]);
    }
  }
  svc.edit(
    W,
    { author: 'owner' },
    Array.from({ length: 60 }, (_, i) => ({ op: 'create_entity', type: 'event', name: 'Undated ' + i })),
  );
  installApi(routes());
  renderApp('/ui/w/chronology');
  const section = await screen.findByTestId('timeline-vertical-undated');
  const row = (name: string) => within(section).getByRole('link', { name }).closest('li')!;
  const first = row('Bound');
  expect(first).toHaveTextContent('after 4A 628');
  for (const name of ['Bound', 'Unknown', 'Conflict']) {
    expect(row(name)).not.toHaveTextContent('Add its date');
    expect(within(row(name)).getAllByRole('button', { name: /^Edit/ })).toHaveLength(
      name === 'Conflict' ? 2 : 1,
    );
  }
  expect(row('Undated 0')).toHaveTextContent('Add its date');
  expect(section.querySelectorAll('li')).toHaveLength(50);
  fireEvent.click(screen.getByRole('button', { name: 'Show more undated' }));
  await within(section).findByText('Undated 59');
  expect(row('Bound')).toBe(first);
  expect(screen.queryByRole('button', { name: 'Show more undated' })).toBeNull();
});
