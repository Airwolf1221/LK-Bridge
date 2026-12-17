// @vitest-environment jsdom
/**
 * W5c.1 (ADR 0142): maps in the reader, in the browser's place (jsdom). The fake API answers from the real map reading
 * over the imported fixture map world (test/wiki/maps/map-world.ts), so the payloads are the server's own.
 *
 * - The Maps page lists the maps nested by place; the reader's navigation has Maps.
 * - The viewer: features drawn by type, the political view at the address's date (4A 300's kingdom certain, its claims
 *   hatched), the Long Night's region faded ("possibly"); the layers switch off; the keyboard moves and zooms the map.
 * - The slider: its ticks are the political moments; one puts its date in the address, and the server's answer
 *   redraws the map (4A 400: the painted political image shown).
 * - Choosing a feature opens the panel with its entity's facts and a link; `?feature=` chooses it on arrival.
 * - The entity's sidebar: "Open the map of Ranalore"; a place shown on a map links to it with the feature chosen.
 * - Scale: none means no measuring; the owner sets it as a value (one change, the map's version sent), then two
 *   points measure a distance with travel times in the world's days and hours.
 * - The pure parts: truth from periods, the layer of a feature, distances and travel words.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importLkMaps } from '../../src/wiki/maps/lk-import.js';
import { mapsList, mapsOf, mapView } from '../../src/wiki/maps/read.js';
import { setMapScale } from '../../src/wiki/maps/owner.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { WikiError } from '../../src/wiki/store.js';
import { distanceOf, layerOf, travelWords, truthAt } from '../../ui/src/reader/map-viewer';
import { PROJECT } from '../wiki/import/fixture.js';
import { importedMapWorld, WIKI, type MapWorld } from '../wiki/maps/map-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

let w: MapWorld;
beforeAll(async () => {
  w = await importedMapWorld();
  await importLkMaps(w.svc, WIKI, w.f.world, PROJECT);
  // Tidegate is within Ranalore (the fixture says nothing of it): its map then nests under Ranalore's.
  w.svc.edit(WIKI, { author: 'owner', via: 'test' } as never, [
    {
      op: 'set_fact',
      subject: uidOf('Tidegate', 'place'),
      property: 'contained_in',
      value: { entity: uidOf('Ranalore', 'place') },
    },
  ]);
});
afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});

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
          status: e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
          body: { error: { code: e.code, message: e.message } },
        };
      throw e;
    }
  };
const date = (q: Q) => readDate(w.svc, WIKI, q.asOf);
const uidOf = (name: string, type?: string) =>
  w.svc.db
    .prepare<[string], { uid: string; type_key: string }>(
      'SELECT uid, type_key FROM entities WHERE display_name = ? AND deleted = 0',
    )
    .all(name)
    .find((r) => !type || r.type_key === type)!.uid;
const RANALORE_MAP = () => uidOf('Ranalore - Map', 'map');

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/read/info': answer((q) => ({
    wiki: 'live',
    slug: WIKI,
    name: 'Arkona',
    date: date(q),
    documents: 1,
    writable: true,
  })),
  'GET /wiki/read/entity': answer((q) => ({ wiki: 'live', ...entityPage(w.svc, WIKI, q.ref!, date(q)) })),
  'GET /wiki/read/maps': answer((q) => mapsList(w.svc, WIKI, date(q))),
  'GET /wiki/read/map': answer((q) => mapView(w.svc, WIKI, q.ref!, date(q))),
  'GET /wiki/read/maps-of': answer((q) => mapsOf(w.svc, WIKI, q.ref!, date(q))),
  'GET /wiki/read/map-dates': answer((q) => {
    const cal = w.svc.calendar(WIKI);
    return {
      dates: q
        .pos!.split(',')
        .map(Number)
        .map((pos) => ({ pos, text: cal.format(pos, Number(q.detail ?? 3) as 1) })),
    };
  }),
  'POST /wiki/edit/map/scale': answer((_q, c) => setMapScale(w.svc, WIKI, c.body as never)),
  'GET /wiki/read/relationships': () => ({ groups: [] }),
  'GET /wiki/read/mentions': () => ({ total: 0, items: [] }),
  'GET /wiki/read/collections-of': () => ({ collections: [] }),
});

const frame = () => screen.findByTestId('map-frame');
const shape = (root: HTMLElement, name: string) => {
  const uid = w.svc.db
    .prepare<[string], { uid: string }>('SELECT uid FROM map_features WHERE name = ? ORDER BY id')
    .all(name)
    .map((r) => r.uid);
  return uid.map((u) => root.querySelector(`[data-uid="${u}"]`)).filter((e): e is Element => !!e);
};

describe('the Maps page', () => {
  it('lists the maps nested by the places they show, from the reader’s navigation', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp('/ui/w');
    await user.click(await screen.findByRole('link', { name: 'Maps' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Maps' })).toBeInTheDocument();
    const outer = screen.getByRole('link', { name: 'Ranalore - Map' }).closest('li')!;
    expect(within(outer).getByRole('link', { name: 'Ranalore - Map — Tidegate' })).toBeInTheDocument();
  });
});

describe('the viewer', () => {
  it('draws the features, the political view at the address’s date, and switches layers off', async () => {
    installApi(routes());
    renderApp(`/ui/w/map/${RANALORE_MAP()}?asOf=${encodeURIComponent('4A 300')}`);
    const f = await frame();
    expect(await screen.findByRole('heading', { level: 1, name: 'Ranalore - Map' })).toBeInTheDocument();
    // Pins, a label, a region and a path, each drawn by type.
    expect(shape(f, 'Port')[0]?.getAttribute('class')).toContain('map-f-pin');
    expect(shape(f, 'Mount Hollow')[0]?.getAttribute('class')).toContain('map-f-label');
    expect(shape(f, 'River Ash')[0]?.tagName.toLowerCase()).toBe('polyline');
    // 4A 300: the kingdom as drawn then is certain; the one drawn at 4A 400 is not yet; claims are hatched.
    const kingdoms = shape(f, 'Kingdom of Ashar');
    expect(kingdoms.map((k) => k.getAttribute('data-truth')).sort()).toEqual(['false', 'true']);
    const claims = shape(f, 'Ashari claims')[0]!;
    expect(claims.getAttribute('data-meaning')).toBe('claim');
    expect(claims.getAttribute('fill')).toMatch(/^url\(#hatch-/u);
    // The Long Night's moment is a question for the owner: its region is "possibly", faded.
    expect(shape(f, 'The Dark')[0]?.getAttribute('data-truth')).toBe('possibly');
    // The hidden folder's pin is kept, not drawn.
    expect(shape(f, 'Hidden Cove')).toHaveLength(0);
    // Layers: switching Political off takes the kingdom away; Geography stays.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Political' }));
    await waitFor(() => expect(shape(f, 'Kingdom of Ashar')).toHaveLength(0));
    expect(shape(f, 'Port')).toHaveLength(1);
  });

  it('moves and zooms by the keyboard, and the map is the first stop after the toolbar', async () => {
    installApi(routes());
    renderApp(`/ui/w/map/${RANALORE_MAP()}`);
    const f = await frame();
    const stage = f.querySelector<HTMLElement>('.map-stage')!;
    await waitFor(() => expect(stage.style.transform).toMatch(/scale/u));
    const before = stage.style.transform;
    f.focus();
    fireEvent.keyDown(f, { key: 'ArrowLeft' });
    expect(stage.style.transform).not.toBe(before);
    const moved = stage.style.transform;
    fireEvent.keyDown(f, { key: '+' });
    const scaleOf = (t: string) => Number(/scale\(([\d.e-]+)\)/u.exec(t)![1]);
    expect(scaleOf(stage.style.transform)).toBeGreaterThan(scaleOf(moved));
    fireEvent.keyDown(f, { key: '0' });
    expect(scaleOf(stage.style.transform)).toBeCloseTo(scaleOf(before), 5);
    expect(f).toHaveAttribute('tabindex', '0');
    expect(f).toHaveAccessibleName(/arrow keys/u);
  });

  it('has the political moments as the slider’s ticks; one puts its date in the address and the map follows', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/map/${RANALORE_MAP()}?asOf=${encodeURIComponent('4A 300')}`);
    const f = await frame();
    const ticks = within(screen.getByRole('list', { name: 'Moments of the political layers' }));
    expect(ticks.getAllByRole('button').map((b) => b.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('300'), expect.stringContaining('400')]),
    );
    expect(screen.getByTestId('map-slider')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('300'),
    );
    expect(shape(f, 'Kingdom of Ashar').map((k) => k.getAttribute('data-truth'))).toEqual(['true', 'false']);
    await user.click(ticks.getByRole('button', { name: /400/u }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('asOf')).toBe('4A 400'));
    // The server's answer: the kingdom as drawn at 4A 400 is now the certain one, on the painted political image.
    // Decision 1: a tab's drawing ends at the next tab's moment.
    await waitFor(() =>
      expect(shape(f, 'Kingdom of Ashar').map((k) => k.getAttribute('data-truth'))).toEqual([
        'false',
        'true',
      ]),
    );
    expect(screen.getByText(/painted image/u)).toBeInTheDocument();
  });

  it('previews the slider from the periods without asking the server for the map', async () => {
    const calls: string[] = [];
    const r = routes();
    installApi({
      ...r,
      'GET /wiki/read/map': (c: Call) => {
        calls.push(c.query);
        return r['GET /wiki/read/map'](c);
      },
    });
    renderApp(`/ui/w/map/${RANALORE_MAP()}?asOf=${encodeURIComponent('4A 300')}`);
    const f = await frame();
    await waitFor(() => expect(shape(f, 'Kingdom of Ashar')).toHaveLength(2));
    const asked = calls.length;
    const pos = w.svc.asOfRange(WIKI, readDate(w.svc, WIKI, '4A 450').spec).lo;
    fireEvent.change(screen.getByTestId('map-slider'), { target: { value: String(pos) } });
    await waitFor(() =>
      // 4A 450: the 4A 300 drawing ended at 4A 400; the last one is "possibly" until the present.
      expect(shape(f, 'Kingdom of Ashar').map((k) => k.getAttribute('data-truth'))).toEqual([
        'false',
        'possibly',
      ]),
    );
    expect(calls.length).toBe(asked);
    expect(new URLSearchParams(window.location.search).get('asOf')).toBe('4A 300');
  });

  it('opens the panel for a chosen feature, with its entity’s facts and a link; ?feature= chooses on arrival', async () => {
    const tidegate = w.svc.db
      .prepare<[], { uid: string }>("SELECT uid FROM map_features WHERE name = 'Tidegate'")
      .get()!.uid;
    installApi(routes());
    renderApp(`/ui/w/map/${RANALORE_MAP()}?feature=${tidegate}`);
    const panel = await screen.findByTestId('map-panel');
    expect(await within(panel).findByRole('heading', { level: 2, name: 'Tidegate' })).toHaveFocus();
    expect(within(panel).getByRole('link', { name: 'Open the page' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/ui/w/`),
    );
    expect(within(panel).getByRole('link', { name: 'Open the map of Tidegate' })).toBeInTheDocument();
    // The features in view are a list of buttons, in the focus order after the slider.
    const list = screen.getByText(/Features in view/u).closest('details')!;
    fireEvent.click(within(list).getByText(/Features in view/u));
    const other = within(list)
      .getAllByRole('button')
      .find((b) => b.textContent !== 'Tidegate')!;
    fireEvent.click(other);
    expect(
      await within(screen.getByTestId('map-panel')).findByRole('heading', {
        level: 2,
        name: other.textContent,
      }),
    ).toBeInTheDocument();
  });

  it('measures only with a scale; the owner sets one as a value, then two points give distance and times', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/map/${RANALORE_MAP()}`);
    const f = await frame();
    expect(screen.queryByRole('button', { name: 'Measure' })).toBeNull();
    await user.click(screen.getByText('Scale and travel'));
    expect(screen.getByText(/no scale yet/u)).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'As a value' }));
    await user.type(screen.getByRole('textbox', { name: 'Units per pixel' }), '2');
    await user.click(screen.getByRole('button', { name: 'Save the scale' }));
    expect(await screen.findByRole('button', { name: 'Measure' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add a speed' }));
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'On foot');
    await user.type(screen.getByRole('textbox', { name: 'A day' }), '30');
    await user.click(screen.getByRole('button', { name: 'Save the speeds' }));
    await screen.findByText(/On foot 30 kilometres a day/u);

    // Measure: the stage at a known transform, then two clicks 100 image pixels apart.
    await user.click(screen.getByRole('button', { name: 'Measure' }));
    const stage = f.querySelector<HTMLElement>('.map-stage')!;
    const s = Number(/scale\(([\d.e-]+)\)/u.exec(stage.style.transform)![1]);
    const [tx, ty] = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/u
      .exec(stage.style.transform)!
      .slice(1)
      .map(Number);
    const at = (ix: number, iy: number) => ({
      clientX: tx! + ix * s,
      clientY: ty! + iy * s,
      pointerId: 1,
      button: 0,
    });
    for (const p of [at(100, 100), at(200, 100)]) {
      fireEvent.pointerDown(f, p);
      fireEvent.pointerUp(f, p);
    }
    const said = await screen.findByTestId('map-measure');
    expect(said).toHaveTextContent('200 kilometres');
    expect(said).toHaveTextContent(/On foot: 6 days and 20 hours/u);
  });
});

describe('the entity’s sidebar', () => {
  it('opens the map of a place, and links a place shown on a map with its feature chosen', async () => {
    installApi(routes());
    renderApp(`/ui/w/${uidOf('Ranalore', 'place')}`);
    const side = await screen.findByTestId('sidebar-maps');
    expect(within(side).getByRole('link', { name: 'Open the map of Ranalore' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/ui/w/map/${RANALORE_MAP()}`),
    );
  });
});

describe('the viewer’s pure parts', () => {
  it('reads truth from periods, puts features on layers, measures and says travel times', () => {
    const spans = [
      { lo: 0, hi: 10, truth: 'true' as const },
      { lo: 10, hi: 20, truth: 'possibly' as const },
    ];
    expect([truthAt(spans, 5), truthAt(spans, 15), truthAt(spans, 25)]).toEqual([
      'true',
      'possibly',
      'false',
    ]);
    const p = { meaning: null, period: { start: null, end: null, certainty: 'throughout' as const } };
    expect(layerOf({ ...p, group: '' })).toBe('Geography');
    expect(layerOf({ ...p, group: 'Geography / Secrets' })).toBe('Geography');
    expect(layerOf({ ...p, group: 'Trade routes' })).toBe('Trade routes');
    expect(layerOf({ ...p, meaning: 'claim', group: 'Political - 4A 300' })).toBe('Political');
    expect(
      distanceOf(
        [
          [0, 0],
          [3, 4],
          [3, 10],
        ],
        2,
      ),
    ).toBe(22);
    expect(travelWords(6 + 2 / 3, 30)).toBe('6 days and 20 hours');
    expect(travelWords(1, 30)).toBe('1 day');
    expect(travelWords(0.001, 30)).toBe('under an hour');
  });
});
