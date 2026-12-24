// @vitest-environment jsdom
/**
 * DASH-8 (#330): a form left open can't undo a newer change. In the browser's place (jsdom), with the fake API
 * answering from the real functions, so payloads and refusals are the server's own.
 *
 * - The Types page's enrichment checklist names the type's version it was opened on: changed meanwhile, the save is
 *   refused, both texts are shown with the owner's kept, and either choice (save mine over it, take the one there now)
 *   works.
 * - A map feature's dates are three fields: the owner's new end never takes back an agent's new start, nor the other
 *   way round, nor a certainty.
 * - An image note's form sends only what the owner changed, with the note's version: correcting the words leaves its
 *   canon mark alone.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { imagePage, saveImageNote } from '../../src/wiki/gallery-page.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { SINGLE_VALUED } from '../../src/wiki/revisions.js';
import { WikiService } from '../../src/wiki/service.js';
import { WikiError } from '../../src/wiki/store.js';
import { typeOpSchema, typeOpWords, typesPage } from '../../src/wiki/type-changes.js';
import { changesOf, rebased, type Draft } from '../../ui/src/reader/map-editor';
import type { MapFeature } from '../../ui/src/reader/map-viewer';
import { buildReaderWorld } from '../wiki/reader-world.js';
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

describe('DASH-8 the Types page', () => {
  const W = 'arkona';
  let svc: WikiService;
  beforeEach(() => {
    let t = Date.UTC(2026, 11, 15);
    svc = WikiService.open(':memory:', {
      now: () => (t += 1000),
      random: seededRandom(23),
      liveChecks: false,
    });
    buildReaderWorld(svc, W);
    window.localStorage.clear();
  });
  const routes = () => ({
    ...baseRoutes(),
    'GET /wiki/read/info': () => ({
      wiki: 'live',
      slug: W,
      name: 'Arkona',
      date: readDate(svc, W, undefined),
      documents: svc.wikiDocuments(W).length,
      writable: true,
    }),
    'GET /wiki/read/types': () => ({
      types: typesPage(svc.store, svc.wiki(W).id, (k) => SINGLE_VALUED.has(k)),
      writable: true,
    }),
    'POST /wiki/types/change': (c: Call) => {
      const op = typeOpSchema.parse((c.body as { operation: unknown }).operation);
      try {
        const r = svc.edit(W, { author: 'owner', summary: `Type change: ${typeOpWords(op)}` }, [op]);
        return { revision: r.revision, message: `Done: ${typeOpWords(op)} (${r.revision}).` };
      } catch (e) {
        if (e instanceof WikiError) return refused(e);
        throw e;
      }
    },
  });
  const section = () => screen.getByRole('region', { name: /^Character/ });
  const checklist = () => svc.store.typeDef(svc.wiki(W).id, 'character')!.checklist;
  /** An agent's wiki_type change, made while the owner's form is open. */
  const agentWrites = (text: string) =>
    svc.edit(W, { author: 'agent:claude', summary: 'Type change' }, [
      { op: 'change_type', type: 'character', checklist: text },
    ]);

  const openAndWrite = async (mine: string) => {
    installApi(routes());
    renderApp('/ui/w/types');
    await screen.findByRole('heading', { level: 1, name: 'Types' });
    await userEvent.click(within(section()).getByRole('button', { name: 'Edit the checklist' }));
    const box = within(section()).getByLabelText(/^Enrichment checklist/);
    agentWrites('- Names, dated.\n- Their teachers.');
    await userEvent.clear(box);
    await userEvent.type(box, mine);
    await userEvent.click(within(section()).getByRole('button', { name: 'Save the checklist' }));
    return within(section()).findByRole('group', { name: 'The checklist was changed meanwhile' });
  };

  it('DASH-8 a checklist changed by someone else is not overwritten', async () => {
    svc.edit(W, { author: 'owner', summary: 'Type change' }, [
      { op: 'change_type', type: 'character', checklist: '- Names, dated.' },
    ]);
    const conflict = await openAndWrite('- Names, dated.\n- Lives, in order.');
    // Refused: the agent's stands, and both texts are shown, the owner's still in the box.
    expect(checklist()).toBe('- Names, dated.\n- Their teachers.');
    expect(within(conflict).getByText(/Their teachers/)).toBeTruthy();
    expect(within(section()).getByLabelText<HTMLTextAreaElement>(/^Enrichment checklist/).value).toBe(
      '- Names, dated.\n- Lives, in order.',
    );
    // The owner's choice: theirs over it.
    await userEvent.click(within(conflict).getByRole('button', { name: 'Save mine over it' }));
    await waitFor(() => expect(checklist()).toBe('- Names, dated.\n- Lives, in order.'));
  });

  it('DASH-8 a checklist changed by someone else: the one there now can be taken instead', async () => {
    svc.edit(W, { author: 'owner', summary: 'Type change' }, [
      { op: 'change_type', type: 'character', checklist: '- Names, dated.' },
    ]);
    const conflict = await openAndWrite('- Lives, in order.');
    await userEvent.click(within(conflict).getByRole('button', { name: 'Take the one there now' }));
    const box = within(section()).getByLabelText<HTMLTextAreaElement>(/^Enrichment checklist/);
    expect(box.value).toBe('- Names, dated.\n- Their teachers.');
    expect(
      within(section()).queryByRole('group', { name: 'The checklist was changed meanwhile' }),
    ).toBeNull();
    // Edited further from the one there now, it saves (the version taken with it).
    await userEvent.type(box, '\n- Lives, in order.');
    await userEvent.click(within(section()).getByRole('button', { name: 'Save the checklist' }));
    await waitFor(() => expect(checklist()).toBe('- Names, dated.\n- Their teachers.\n- Lives, in order.'));
  });
});

describe('DASH-8 a map feature’s dates', () => {
  const f = (over: Partial<MapFeature> = {}): MapFeature => ({
    uid: 'mf_a',
    version: 3,
    type: 'region',
    name: 'Ashar',
    geometry: { point: [10, 10] },
    style: {},
    group: '',
    entity: null,
    meaning: null,
    period: { start: '4A 100', end: '4A 300', certainty: 'throughout' },
    spans: [],
    truth: 'true',
    bounds: [10, 10, 10, 10],
    ...over,
  });
  const after = (
    mine: Partial<MapFeature['period']>,
    theirs: Partial<MapFeature['period']>,
  ): { kept: MapFeature['period']; sent: unknown[] } => {
    const was = f();
    const drafts = new Map<string, Draft>([
      ['mf_a', { kind: 'change', f: { ...was, period: { ...was.period, ...mine } }, was }],
    ]);
    const now = f({ version: 4, period: { ...was.period, ...theirs } });
    const r = rebased([now], drafts);
    return { kept: r.get('mf_a')!.f.period, sent: changesOf(r) };
  };

  it('DASH-8 a map feature keeps an agent’s new start when the owner changes the end', () => {
    const { kept, sent } = after({ end: '4A 350' }, { start: '4A 120' });
    expect(kept).toEqual({ start: '4A 120', end: '4A 350', certainty: 'throughout' });
    expect(sent).toEqual([{ op: 'change', feature: 'mf_a', version: 4, end: '4A 350' }]);
  });

  it('DASH-8 a map feature keeps an agent’s new end when the owner changes the start', () => {
    const { kept, sent } = after({ start: '4A 90' }, { end: '4A 280' });
    expect(kept).toEqual({ start: '4A 90', end: '4A 280', certainty: 'throughout' });
    expect(sent).toEqual([{ op: 'change', feature: 'mf_a', version: 4, start: '4A 90' }]);
  });

  it('DASH-8 a map feature keeps an agent’s new certainty when the owner changes a date, and the other way round', () => {
    const a = after({ end: '4A 350' }, { certainty: 'at_start' });
    expect(a.kept).toEqual({ start: '4A 100', end: '4A 350', certainty: 'at_start' });
    expect(a.sent).toEqual([{ op: 'change', feature: 'mf_a', version: 4, end: '4A 350' }]);
    const b = after({ certainty: 'at_start' }, { start: '4A 120' });
    expect(b.kept).toEqual({ start: '4A 120', end: '4A 300', certainty: 'at_start' });
    expect(b.sent).toEqual([{ op: 'change', feature: 'mf_a', version: 4, certainty: 'at_start' }]);
  });
});

describe('DASH-8 an image note', () => {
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
    'POST /wiki/gallery/note': (c: Call) => {
      try {
        return saveImageNote(x.svc, IMAGE_WIKI, c.body as never);
      } catch (e) {
        if (e instanceof WikiError) return refused(e);
        throw e;
      }
    },
  });
  const noteOf = (uid: string) =>
    x.svc.db
      .prepare<[string], { text: string; canon: number | null }>(
        'SELECT text, canon FROM image_notes WHERE uid = ?',
      )
      .get(uid)!;

  it('DASH-8 correcting a note’s text leaves its canon mark alone', async () => {
    const user = userEvent.setup();
    const art = x.imageOf('as_art2');
    saveImageNote(x.svc, IMAGE_WIKI, {
      image: art,
      region: { kind: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      text: 'A jade calsp',
    });
    const uid = imagePage(x.svc, IMAGE_WIKI, art, null).notes[0]!.uid;
    const api = installApi(routes());
    renderApp(`/ui/w/${art}`);
    const page = await screen.findByTestId('image-tab');
    await user.click(
      within(within(page).getByTestId('note-list')).getByRole('button', { name: 'A jade calsp' }),
    );
    // Meanwhile it is marked canon (another tab, or an agent citing the owner's ruling).
    saveImageNote(x.svc, IMAGE_WIKI, { image: art, note: uid, canon: true });
    const words = within(page).getByLabelText('Note');
    await user.clear(words);
    await user.type(words, 'A jade clasp');
    await user.click(within(page).getByRole('button', { name: 'Save' }));
    // The form was opened on the older note: refused, saying what it holds now; nothing changed.
    expect(await within(page).findByRole('alert')).toHaveTextContent(/changed since you opened it/);
    expect(noteOf(uid)).toEqual({ text: 'A jade calsp', canon: 1 });
    const first = api.find('POST', '/wiki/gallery/note')[0]!.body as Record<string, unknown>;
    expect(first).toMatchObject({ note: uid, text: 'A jade clasp' });
    expect(first).not.toHaveProperty('canon');
    expect(typeof first.version).toBe('string');
    // Saved again, only the words go: the canon mark stays.
    await user.click(within(page).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(noteOf(uid)).toEqual({ text: 'A jade clasp', canon: 1 }));
    const second = api.find('POST', '/wiki/gallery/note')[1]!.body as Record<string, unknown>;
    expect(second).not.toHaveProperty('canon');
  });
});
