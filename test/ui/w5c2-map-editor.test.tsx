// @vitest-environment jsdom
/**
 * W5c.2 (ADR 0143): the owner's map editor, in the browser's place (jsdom). The fake API answers from the real map
 * reading and editing over the imported fixture map world (test/wiki/maps/map-world.ts), so payloads and refusals are
 * the server's own.
 *
 * - "Edit the map" opens the editor (`edit=1`); hidden features are drawn there, marked.
 * - A pin drawn and named is one change; Save sends it as one owner revision and the map shows it.
 * - The chosen feature dragged is moved by the drag's distance in the image's pixels; a feature deleted is gone.
 * - A feature an agent changed meanwhile: Save is refused (an old version), the map is read again and the owner's
 *   changes are kept over the agent's; saving again keeps both.
 * - New moment copies a political layer to a new date; the tiles' cutting is shown while it goes.
 * - The pure parts: drafts over the features, the changes sent, rebasing, moving a geometry.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { rmSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { newMoment, saveMap } from '../../src/wiki/maps/editor.js';
import { mapsList, mapView } from '../../src/wiki/maps/read.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiError } from '../../src/wiki/store.js';
import { afterSave, changesOf, moved, rebased, withDrafts, type Draft } from '../../ui/src/reader/map-editor';
import type { MapFeature } from '../../ui/src/reader/map-viewer';
import { mapWorld, WIKI, type FrozenMapWorld } from '../wiki/maps/map-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

let w: FrozenMapWorld;
beforeAll(() => {
  w = mapWorld();
});
afterAll(() => {
  w.svc.close();
  rmSync(w.dir, { recursive: true, force: true });
});
/** jsdom has no layout: a test says what is under the pointer, on the document itself (taken away after). */
const unpoint = () => delete (document as { elementFromPoint?: unknown }).elementFromPoint;
afterEach(unpoint);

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
const MAP = () => uidOf('Ranalore - Map', 'map');
interface Row {
  uid: string;
  name: string;
  version: number;
  state: string;
  entity_id: number | null;
  deleted: number;
}
const rows = (name: string) =>
  w.svc.db.prepare<[string], Row>('SELECT * FROM map_features WHERE name = ? ORDER BY id').all(name);
const stateOf = (r: Row) => JSON.parse(r.state) as { geometry: { point: [number, number] }; start: unknown };

const tiles: { answer: unknown } = { answer: { images: [] } };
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
  'GET /wiki/read/maps': answer((q) => mapsList(w.svc, WIKI, date(q))),
  'GET /wiki/read/map': answer((q) => mapView(w.svc, WIKI, q.ref!, date(q), { hidden: q.hidden === '1' })),
  'GET /wiki/read/map-tiles': () => tiles.answer,
  'GET /wiki/read/map-dates': answer((q) => {
    const cal = w.svc.calendar(WIKI);
    return {
      dates: q
        .pos!.split(',')
        .map(Number)
        .map((pos) => ({ pos, text: cal.format(pos, Number(q.detail ?? 3) as 1) })),
    };
  }),
  'POST /wiki/edit/map/save': answer((_q, c) => saveMap(w.svc, WIKI, c.body as never)),
  'POST /wiki/edit/map/moment': answer((_q, c) => newMoment(w.svc, WIKI, c.body as never)),
  'GET /wiki/read/relationships': () => ({ groups: [] }),
  'GET /wiki/read/mentions': () => ({ total: 0, items: [] }),
  'GET /wiki/read/collections-of': () => ({ collections: [] }),
});

const frame = () => screen.findByTestId('map-frame');
const shapes = (root: HTMLElement, name: string) =>
  rows(name)
    .filter((r) => !r.deleted)
    .map((r) => root.querySelector(`[data-uid="${r.uid}"]`))
    .filter((e): e is Element => !!e);
/** Image pixels to the page's, from the stage's transform. */
const screenOf = (f: HTMLElement) => {
  const stage = f.querySelector<HTMLElement>('.map-stage')!;
  const s = Number(/scale\(([\d.e-]+)\)/u.exec(stage.style.transform)![1]);
  const [tx, ty] = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/u
    .exec(stage.style.transform)!
    .slice(1)
    .map(Number);
  return { s, at: (ix: number, iy: number) => ({ clientX: tx! + ix * s, clientY: ty! + iy * s }) };
};
const choose = async (name: string) => {
  const list = screen.getByText(/Features in view/u).closest('details')!;
  fireEvent.click(within(list).getByText(/Features in view/u));
  fireEvent.click(within(list).getByRole('button', { name }));
  return screen.findByRole('group', { name: /^The (pin|label|path|region)/u });
};

describe('the owner’s map editor', () => {
  it('opens from the map, draws hidden features marked, and saves a drawn pin as one revision', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/map/${MAP()}`);
    await frame();
    expect(shapes(await frame(), 'Hidden Cove')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Edit the map' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('edit')).toBe('1'));
    const f = await frame();
    await waitFor(() => expect(shapes(f, 'Hidden Cove')).toHaveLength(1));
    expect(shapes(f, 'Hidden Cove')[0]).toHaveAttribute('data-hidden', 'true');

    const revs = w.svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number };
    await user.click(screen.getByRole('radio', { name: 'Pin' }));
    const { at } = screenOf(f);
    fireEvent.pointerDown(f, { ...at(300, 200), pointerId: 1, button: 0 });
    fireEvent.pointerUp(f, { ...at(300, 200), pointerId: 1, button: 0 });
    const panel = await screen.findByRole('group', { name: /A new pin/u });
    await user.type(within(panel).getByRole('textbox', { name: 'Name' }), 'Lighthouse');
    await user.type(within(panel).getByRole('textbox', { name: 'From' }), '4A 300');
    await user.click(screen.getByRole('button', { name: 'Save (1)' }));
    expect(await screen.findByText(/Saved: 1 change, one revision/u)).toBeInTheDocument();
    const [lighthouse] = rows('Lighthouse');
    expect(lighthouse).toBeDefined();
    const pt = stateOf(lighthouse!).geometry.point;
    expect(pt[0]).toBeCloseTo(300, 0);
    expect(pt[1]).toBeCloseTo(200, 0);
    expect(typeof (stateOf(lighthouse!).start as { kind?: unknown }).kind).toBe('string');
    const after = w.svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number };
    expect(after.n).toBe(revs.n + 1);
    await waitFor(() => expect(shapes(f, 'Lighthouse')).toHaveLength(1));
  });

  it('moves the chosen feature by a drag, and deletes another, in one save', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/map/${MAP()}?edit=1`);
    const f = await frame();
    await choose('Mount Hollow');
    const [label] = rows('Mount Hollow');
    const was = stateOf(label!).geometry.point;
    const el = f.querySelector(`[data-uid="${label!.uid}"]`)!;
    document.elementFromPoint = () => el;
    const { s, at } = screenOf(f);
    const from = at(was[0], was[1]);
    fireEvent.pointerDown(f, { ...from, pointerId: 1, button: 0 });
    fireEvent.pointerMove(f, { clientX: from.clientX + 40 * s, clientY: from.clientY, pointerId: 1 });
    fireEvent.pointerUp(f, {
      clientX: from.clientX + 40 * s,
      clientY: from.clientY,
      pointerId: 1,
      button: 0,
    });
    unpoint();

    const cove = await choose('Hidden Cove');
    await user.click(within(cove).getByRole('button', { name: 'Delete this pin' }));
    await user.click(screen.getByRole('button', { name: 'Save (2)' }));
    expect(await screen.findByText(/Saved: 2 changes/u)).toBeInTheDocument();
    const now = stateOf(rows('Mount Hollow')[0]!).geometry.point;
    expect(now[0]).toBeCloseTo(was[0] + 40, 1);
    expect(now[1]).toBeCloseTo(was[1], 1);
    expect(rows('Hidden Cove')[0]!.deleted).toBe(1);
  });

  it('refuses a save over an agent’s change, reads the map again, and keeps both on the next save', async () => {
    const user = userEvent.setup();
    installApi(routes());
    renderApp(`/ui/w/map/${MAP()}?edit=1`);
    await frame();
    const panel = await choose('River Ash');
    const name = within(panel).getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'River Ashen');
    // Meanwhile an agent links the river to Tidegate.
    const [river] = rows('River Ash');
    w.svc.edit(WIKI, { author: 'mcp:test', via: 'test' } as never, [
      {
        op: 'change_feature',
        feature: river!.uid,
        version: river!.version,
        entity: uidOf('Tidegate', 'place'),
      },
    ]);
    await user.click(screen.getByRole('button', { name: 'Save (1)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since this page read it/u);
    // The map read again: the owner's name over the agent's link, still unsaved. The name alone was there before the
    // re-read landed, so the agent's link is waited for too: a save sent before it goes on the old version and is
    // refused again (run 50134238787, shard 5/9).
    await waitFor(() => {
      const group = within(screen.getByRole('group', { name: /The path/u }));
      expect(group.getByRole('textbox', { name: 'Name' })).toHaveValue('River Ashen');
      expect(group.getByText('Tidegate')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Save (1)' }));
    // The second save follows a refusal and a whole re-read: on a loaded CI shard it took over the default second
    // (run 50100965330, shard 5/9), so it is given five, as test/ui/e2e.test.tsx gives its slow updates.
    expect(await screen.findByText(/Saved: 1 change/u, {}, { timeout: 5000 })).toBeInTheDocument();
    const [row] = rows('River Ashen');
    expect(row?.entity_id).not.toBeNull();
  });

  it('copies a political layer to a new moment, and shows the tiles being cut', async () => {
    const user = userEvent.setup();
    tiles.answer = {
      images: [{ role: 'base', name: 'Ranalore', state: 'running', soFar: 12, since: Date.now() - 3000 }],
    };
    installApi(routes());
    renderApp(`/ui/w/map/${MAP()}?edit=1&asOf=${encodeURIComponent('4A 300')}`);
    await frame();
    expect(await screen.findByRole('list', { name: 'Tiles being made' })).toHaveTextContent(
      /being cut into tiles: 12 so far/u,
    );
    tiles.answer = { images: [] };
    const before = rows('Kingdom of Ashar').length;
    await user.click(screen.getByRole('button', { name: 'New moment…' }));
    const form = screen.getByRole('form', { name: 'New moment' });
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Copy' }), '4A 300');
    await user.type(within(form).getByRole('textbox', { name: 'to' }), '4A 350');
    await user.click(within(form).getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText(/The moment was copied/u)).toBeInTheDocument();
    expect(rows('Kingdom of Ashar').length).toBe(before + 1);
  });
});

describe('the editor’s pure parts', () => {
  const f = (uid: string, over: Partial<MapFeature> = {}): MapFeature => ({
    uid,
    version: 3,
    type: 'pin',
    name: uid,
    geometry: { point: [10, 10] },
    style: {},
    group: '',
    entity: null,
    meaning: null,
    period: { start: null, end: null, certainty: 'throughout' },
    spans: [],
    truth: 'true',
    bounds: [10, 10, 10, 10],
    ...over,
  });
  it('draws the drafts over the features, sends only what changed, and carries drafts onto a newer version', () => {
    const a = f('mf_a');
    const b = f('mf_b');
    const drafts = new Map<string, Draft>([
      ['mf_a', { kind: 'change', f: { ...a, name: 'A2', geometry: { point: [12, 10] } }, was: a }],
      ['mf_b', { kind: 'delete', f: b, was: b }],
      ['new-1', { kind: 'add', f: f('new-1', { version: 0, name: 'C', group: 'Towns' }) }],
    ]);
    expect(withDrafts([a, b], drafts).map((x) => x.name)).toEqual(['A2', 'C']);
    expect(changesOf(drafts)).toEqual([
      { op: 'change', feature: 'mf_a', version: 3, geometry: { point: [12, 10] }, name: 'A2' },
      { op: 'delete', feature: 'mf_b', version: 3 },
      { op: 'add', type: 'pin', geometry: { point: [10, 10] }, name: 'C', group: 'Towns' },
    ]);
    // An agent linked A meanwhile (version 4): the owner's name and move stay, the link is kept.
    const a4 = f('mf_a', { version: 4, entity: { uid: 'e_x', name: 'X', href: '', type: 'place' } });
    const r = rebased([a4, b], drafts);
    expect(r.get('mf_a')!.f).toMatchObject({
      name: 'A2',
      geometry: { point: [12, 10] },
      entity: { uid: 'e_x' },
    });
    expect(changesOf(new Map([['mf_a', r.get('mf_a')!]]))).toEqual([
      { op: 'change', feature: 'mf_a', version: 4, geometry: { point: [12, 10] }, name: 'A2' },
    ]);
    // A feature gone meanwhile is dropped.
    expect(rebased([b], new Map([['mf_a', drafts.get('mf_a')!]])).size).toBe(0);
    expect(
      moved(
        {
          polygons: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
          ],
        },
        0.5,
        -1,
      ),
    ).toEqual({
      polygons: [
        [
          [0.5, -1],
          [1.5, -1],
          [1.5, 0],
        ],
      ],
    });
  });
});

describe('DASH-2 a map drawing comes back after a reload', () => {
  const kept = () => Object.keys(window.localStorage).filter((k) => k.startsWith('lkb.kept:map:'));
  it('DASH-2 a map drawing (an unfinished region too) comes back after a reload, and is gone once saved', async () => {
    window.localStorage.clear();
    const user = userEvent.setup();
    installApi(routes());
    const view = renderApp(`/ui/w/map/${MAP()}?edit=1`);
    const f = await frame();
    await user.click(screen.getByRole('radio', { name: 'Pin' }));
    const { at } = screenOf(f);
    fireEvent.pointerDown(f, { ...at(310, 210), pointerId: 1, button: 0 });
    fireEvent.pointerUp(f, { ...at(310, 210), pointerId: 1, button: 0 });
    const panel = await screen.findByRole('group', { name: /A new pin/u });
    await user.type(within(panel).getByRole('textbox', { name: 'Name' }), 'DASH Beacon');
    // An unfinished region: two corners, not finished.
    await user.click(screen.getByRole('radio', { name: 'Region' }));
    for (const [x, y] of [
      [100, 100],
      [140, 100],
    ] as const) {
      fireEvent.pointerDown(f, { ...at(x, y), pointerId: 1, button: 0 });
      fireEvent.pointerUp(f, { ...at(x, y), pointerId: 1, button: 0 });
    }
    await waitFor(() => expect(kept()).toHaveLength(1));
    const drawing = JSON.parse(window.localStorage.getItem(kept()[0]!)!) as {
      value: { drafts: unknown[]; sketch: unknown[] };
    };
    expect(drawing.value.drafts).toHaveLength(1);
    expect(drawing.value.sketch).toHaveLength(2);
    // Leaving would ask.
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    // The page goes (a reload) and comes back.
    view.unmount();
    renderApp(`/ui/w/map/${MAP()}?edit=1`);
    await frame();
    expect(await screen.findByText(/Your unsaved drawing from .* is back/u)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Region' })).toBeChecked();
    expect(screen.getByText(/^2 points/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save (1)' }));
    expect(await screen.findByText(/Saved: 1 change, one revision/u)).toBeInTheDocument();
    expect(rows('DASH Beacon').filter((r) => !r.deleted)).toHaveLength(1);
    // The unfinished region is still being drawn, so it is still kept; dropped once given up.
    expect(kept()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Start again' }));
    await waitFor(() => expect(kept()).toHaveLength(0));
  });
});

describe('DASH-1 a map save settles only what it sent', () => {
  const pin = (uid: string, name: string, at: [number, number]): MapFeature => ({
    uid,
    version: 0,
    type: 'pin',
    name,
    geometry: { point: at },
    style: {},
    group: '',
    entity: null,
    meaning: null,
    period: { start: null, end: null, certainty: 'throughout' },
    spans: [],
    truth: 'true',
    bounds: [at[0], at[1], at[0], at[1]],
  });
  const view = () =>
    mapView(w.svc, WIKI, MAP(), readDate(w.svc, WIKI, undefined), { hidden: true }) as unknown as {
      uid: string;
      features: MapFeature[];
    };

  it('DASH-1 a pin placed during a map save is kept', () => {
    const sent = new Map<string, Draft>([['new-1', { kind: 'add', f: pin('new-1', 'DASH Sent', [40, 40]) }]]);
    const r = saveMap(w.svc, WIKI, { map: MAP(), changes: changesOf(sent) } as never);
    expect(r.added).toHaveLength(1);
    expect(r.added[0]).toMatch(/^mf_/);
    // Placed while the save was on its way.
    const now = new Map(sent).set('new-2', { kind: 'add', f: pin('new-2', 'DASH Meanwhile', [44, 44]) });
    const left = afterSave(now, sent, r.added);
    expect([...left.keys()]).toEqual(['new-2']);
    expect(changesOf(left)).toEqual([expect.objectContaining({ op: 'add', name: 'DASH Meanwhile' })]);
  });

  it('DASH-1 a change to a feature being saved for the first time goes to it: one feature results, not two', () => {
    const first = pin('new-1', 'DASH First', [50, 50]);
    const sent = new Map<string, Draft>([['new-1', { kind: 'add', f: first }]]);
    const r = saveMap(w.svc, WIKI, { map: MAP(), changes: changesOf(sent) } as never);
    // Renamed and moved while the save was on its way.
    const now = new Map<string, Draft>([
      ['new-1', { kind: 'add', f: { ...first, name: 'DASH First, renamed', geometry: { point: [52, 50] } } }],
    ]);
    const left = afterSave(now, sent, r.added);
    expect([...left.keys()]).toEqual([r.added[0]]);
    // Drawn where it stands until the map is read again.
    expect(withDrafts([], left).map((f) => f.name)).toEqual(['DASH First, renamed']);
    // The map read again: the draft is carried onto the stored feature and saved as a change of it.
    const again = rebased(view().features, left);
    expect(changesOf(again)).toEqual([
      expect.objectContaining({ op: 'change', feature: r.added[0], name: 'DASH First, renamed' }),
    ]);
    saveMap(w.svc, WIKI, { map: MAP(), changes: changesOf(again) } as never);
    expect(rows('DASH First').filter((x) => !x.deleted)).toHaveLength(0);
    expect(rows('DASH First, renamed').filter((x) => !x.deleted)).toHaveLength(1);
    expect(stateOf(rows('DASH First, renamed')[0]!).geometry.point).toEqual([52, 50]);
  });

  it('DASH-1 a new feature removed during its save becomes a deletion of what was saved', () => {
    const first = pin('new-1', 'DASH Removed', [60, 60]);
    const sent = new Map<string, Draft>([['new-1', { kind: 'add', f: first }]]);
    const r = saveMap(w.svc, WIKI, { map: MAP(), changes: changesOf(sent) } as never);
    const left = afterSave(new Map(), sent, r.added);
    const again = rebased(view().features, left);
    expect(changesOf(again)).toEqual([expect.objectContaining({ op: 'delete', feature: r.added[0] })]);
    saveMap(w.svc, WIKI, { map: MAP(), changes: changesOf(again) } as never);
    expect(rows('DASH Removed').filter((x) => !x.deleted)).toHaveLength(0);
  });
});
