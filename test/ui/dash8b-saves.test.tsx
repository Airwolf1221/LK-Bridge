// @vitest-environment jsdom
/**
 * DASH-8b (#394): the last dashboard saves that could put an older value back over an agent's change. In the browser's
 * place (jsdom), with the fake API answering from the real functions, so payloads and refusals are the server's own.
 *
 * - Dragging an image note sends the note's version: moved by an agent meanwhile, the drag is refused and the note goes
 *   back where it is now, with a short message.
 * - Renaming a workstream sends the version of the title the owner saw: renamed meanwhile, the form keeps the owner's
 *   title and shows the one there now, and either choice works.
 * - A feedback entry's status is sent with the status the owner saw: changed meanwhile, the change is refused, the page
 *   shows the status now, and the owner can choose again.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Feedback } from '../../src/wiki/feedback.js';
import { imagePage, saveImageNote } from '../../src/wiki/gallery-page.js';
import { imageNoteState } from '../../src/wiki/images/records.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import type { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import {
  changeWorkstream,
  openWorkstream,
  workstreamTitleVersion,
  workstreamView,
  type WorkstreamAction,
} from '../../src/wiki/workstreams.js';
import { frozenWiki } from '../wiki/frozen/worlds.js';
import { imageWorld, WIKI as IMAGE_WIKI, type ImageWorld } from '../wiki/w5a-world.js';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

/** A WikiError as the bridge's routes answer it: 409 for a conflict, with what it holds now. */
const refused = (e: WikiError) => ({
  status: e.code === 'NOT_FOUND' ? 404 : e.code === 'CONFLICT' ? 409 : 400,
  body: {
    error: {
      code: e.code,
      message: e.message,
      ...(e.details && typeof e.details === 'object' ? { details: e.details } : {}),
    },
  },
});
const answer = (f: () => unknown) => {
  try {
    return f();
  } catch (e) {
    if (e instanceof WikiError) return refused(e);
    throw e;
  }
};

describe('DASH-8b an image note dragged', () => {
  let x: ImageWorld;
  beforeAll(async () => {
    x = await imageWorld();
  });
  afterAll(() => x.close());
  const routes = () => ({
    ...baseRoutes(),
    'GET /wiki/read/info': () => ({
      wiki: 'live',
      slug: IMAGE_WIKI,
      name: 'Arkona',
      date: readDate(x.svc, IMAGE_WIKI, undefined),
      documents: 1,
      writable: true,
    }),
    'GET /wiki/read/entity': (c: Call) => ({
      wiki: 'live',
      ...entityPage(
        x.svc,
        IMAGE_WIKI,
        new URLSearchParams(c.query).get('ref')!,
        readDate(x.svc, IMAGE_WIKI, undefined),
      ),
    }),
    'GET /wiki/gallery/image': (c: Call) => ({
      wiki: 'live',
      writable: true,
      ...imagePage(x.svc, IMAGE_WIKI, new URLSearchParams(c.query).get('ref')!, null),
    }),
    'POST /wiki/gallery/note': (c: Call) => answer(() => saveImageNote(x.svc, IMAGE_WIKI, c.body as never)),
  });

  it('DASH-8 dragging a note over an agent’s move is refused', async () => {
    const art = x.imageOf('as_art2');
    saveImageNote(x.svc, IMAGE_WIKI, {
      image: art,
      region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      text: 'A jade clasp',
    });
    const uid = imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!.uid;
    const api = installApi(routes());
    renderApp(`/ui/w/${art}`);
    const page = await screen.findByTestId('image-tab');
    const stage = within(page).getByTestId('image-notes');
    const shape = () => stage.querySelector<SVGRectElement>('rect.image-note')!;
    await waitFor(() => expect(shape()).toBeTruthy());
    // Meanwhile an agent moves it (the page has not heard yet).
    const agents = { kind: 'rect' as const, x: 0.6, y: 0.6, w: 0.2, h: 0.2 };
    saveImageNote(x.svc, IMAGE_WIKI, { image: art, note: uid, region: agents });
    // The owner drags it from where they see it, by (0.2, 0.1).
    fireEvent.pointerDown(shape(), { clientX: 0.2, clientY: 0.2, button: 0, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 0.4, clientY: 0.3, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 0.4, clientY: 0.3, pointerId: 1 });
    await waitFor(() => expect(api.find('POST', '/wiki/gallery/note')).toHaveLength(1));
    const sent = api.find('POST', '/wiki/gallery/note')[0]!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ note: uid, region: { kind: 'rect', x: 0.3, y: 0.2 } });
    expect(typeof sent.version).toBe('string');
    // Refused with a short message; the agent's place stands, and the note is shown there.
    expect(await within(page).findByRole('alert')).toHaveTextContent(/Not moved/);
    expect(imageNoteState(x.svc.store, uid)!.state.region).toEqual(agents);
    await waitFor(() => expect(shape().getAttribute('x')).toBe('0.6'));
    expect(shape().getAttribute('y')).toBe('0.6');
  });
});

describe('DASH-8b a workstream renamed', () => {
  const W = 'arkona';
  let svc: WikiService;
  let uid: string;
  beforeEach(() => {
    svc = frozenWiki('fixture');
    uid = openWorkstream(svc, W, 'The northern survey', 'owner');
  });
  const routes = () => ({
    ...baseRoutes(),
    [`GET /wiki/workstreams/${uid}`]: () => {
      const view = workstreamView(svc, W, uid);
      return { writable: true, ...view, titleVersion: workstreamTitleVersion(view.title) };
    },
    [`POST /wiki/workstreams/${uid}`]: (c: Call) =>
      answer(() => changeWorkstream(svc, W, uid, c.body as WorkstreamAction, 'owner')),
  });
  const title = () => workstreamView(svc, W, uid).title;

  /** Opens the rename form, lets an agent rename meanwhile, and saves the owner's title: refused. */
  const renameOverAgent = async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp(`/ui/workstreams/${uid}`);
    await user.click(await screen.findByRole('button', { name: 'Rename' }));
    changeWorkstream(svc, W, uid, { action: 'rename', title: 'The northern survey, second season' }, 'agent');
    const box = screen.getByLabelText('Title');
    await user.clear(box);
    await user.type(box, 'The Ninefold survey');
    await user.click(screen.getByRole('button', { name: 'Save title' }));
    const clash = await screen.findByRole('group', { name: 'The title was changed meanwhile' });
    return { user, api, clash };
  };

  it('DASH-8 a workstream renamed by someone else is not overwritten', async () => {
    const { user, api, clash } = await renameOverAgent();
    expect(title()).toBe('The northern survey, second season');
    expect(clash).toHaveTextContent('“The northern survey, second season”');
    expect(screen.getByLabelText('Title')).toHaveValue('The Ninefold survey');
    const first = api.find('POST', `/wiki/workstreams/${uid}`)[0]!.body as Record<string, unknown>;
    expect(first).toMatchObject({ action: 'rename', title: 'The Ninefold survey' });
    expect(typeof first.version).toBe('string');
    // Save mine over it: the owner's title, over the one there now.
    await user.click(within(clash).getByRole('button', { name: 'Save mine over it' }));
    await waitFor(() => expect(title()).toBe('The Ninefold survey'));
    expect(screen.queryByLabelText('Title')).toBeNull();
  });

  it('DASH-8 a workstream renamed by someone else: keep the one there now', async () => {
    const { user, clash } = await renameOverAgent();
    await user.click(within(clash).getByRole('button', { name: 'Keep the one there now' }));
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(title()).toBe('The northern survey, second season');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'The northern survey, second season' }),
    ).toBeInTheDocument();
  });

  it('an agent’s rename names no version, and applies as before', () => {
    changeWorkstream(svc, W, uid, { action: 'rename', title: 'Renamed by an agent' }, 'agent');
    expect(title()).toBe('Renamed by an agent');
  });
});

describe('DASH-8b a feedback entry’s status', () => {
  const W = 'arkona';
  let svc: WikiService;
  let log: Feedback;
  beforeEach(() => {
    svc = frozenWiki('fixture');
    log = new Feedback(svc, W);
    log.report(
      {
        title: 'Anchors are refused',
        kind: 'defect',
        severity: 'blocks work',
        report: {
          did: { tool: 'wiki_edit' },
          happened: 'It went wrong.',
          expected: 'It should not.',
          workaround: 'Edit by section.',
          canon: { effect: 'prevented' },
          confidence: 'certain',
        },
        differentFrom: [],
      },
      { author: 'mcp:Claude desktop/writer', toolsHash: 'f00dcafe', build: '1.0.2' },
    );
  });
  const routes = () => ({
    ...baseRoutes(),
    'GET /wiki/feedback': () => ({ wiki: 'live', slug: W, ...log.list({}) }),
    'GET /wiki/feedback/FB-001': () => log.read('FB-001'),
    'POST /wiki/feedback/FB-001/note': (c: Call) =>
      answer(() => {
        const b = c.body as Parameters<Feedback['note']>[1];
        const r = log.note('FB-001', b, { author: 'owner' }, 'owner');
        return { ...r, message: `${r.entry} is now ${r.status}; your note is kept with it.` };
      }),
  });
  const status = () => log.read('FB-001').status;

  it('DASH-8 a feedback status changed by someone else is not overwritten', async () => {
    const user = userEvent.setup();
    const api = installApi(routes());
    renderApp('/ui/wiki-feedback');
    await user.click(await screen.findByRole('button', { name: /FB-001/ }));
    const card = within(await screen.findByRole('article', { name: 'Entry FB-001' }));
    await user.type(card.getByLabelText('Your note'), 'Not a defect: anchors are required.');
    await user.selectOptions(card.getByLabelText('Status'), 'not a defect');
    // Meanwhile an agent reproduces it.
    log.note('FB-001', { text: 'Reproduced, smaller.', status: 'reproduced' }, { author: 'agent' }, 'agent');
    await user.click(card.getByRole('button', { name: 'Save the note on FB-001' }));
    await waitFor(() => expect(api.find('POST', '/wiki/feedback/FB-001/note')).toHaveLength(1));
    expect(api.find('POST', '/wiki/feedback/FB-001/note')[0]!.body).toMatchObject({
      status: 'not a defect',
      seen: 'observed',
    });
    // Refused: the status the agent set stands; the page shows it and the owner chooses again, note kept.
    expect(await card.findByRole('alert')).toHaveTextContent(/changed from observed to reproduced/);
    expect(status()).toBe('reproduced');
    await waitFor(() =>
      expect(card.getByRole('option', { name: 'Unchanged (reproduced)' })).toBeInTheDocument(),
    );
    expect(card.getByLabelText('Status')).toHaveValue('');
    expect(card.getByLabelText('Your note')).toHaveValue('Not a defect: anchors are required.');
    // Chosen again, it applies.
    await user.selectOptions(card.getByLabelText('Status'), 'not a defect');
    await user.click(card.getByRole('button', { name: 'Save the note on FB-001' }));
    await waitFor(() => expect(status()).toBe('not a defect'));
  });

  it('a note without a status change is unaffected', () => {
    log.note('FB-001', { text: 'Seen again.', seen: 'fixed' }, { author: 'owner' }, 'owner');
    expect(status()).toBe('observed');
    expect(log.read('FB-001').notes).toHaveLength(1);
  });
});
