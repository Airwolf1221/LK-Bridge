// @vitest-environment jsdom
/**
 * DASH-2 (brief #324): every form warns before losing what the owner typed, and answers keep drafts.
 *
 * - Leaving with unsaved work asks: by a link, by Back and by reload (the browser's warning); a form with nothing in it
 *   never asks, and several unsaved forms ask once.
 * - An answer comes back after a reload, and is gone once sent.
 * - An offered answer asks before discarding typed words; with nothing typed it is sent at once, as before.
 * - A failed save keeps the text; saving (or refreshing) one setting keeps another's unsaved list; a feedback note is
 *   not lost by clicking the entry's title.
 * - The session ending with unsaved work keeps the page; signing in again in another tab lets the save go through.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, apiConfig, SIGNED_OUT_MESSAGE } from '../../ui/src/api';
import { mayLeave, useUnsaved } from '../../ui/src/unsaved';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';
import { configView, settingsView } from './settings-fixtures';

useDom();

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

/** Whether the browser would warn before a reload now (a `beforeunload` listener cancels it). */
const reloadWarns = (): boolean => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

// ------------------------------------------------------------------------------------------- questions

const asked = {
  question: 'q_1',
  kind: 'open',
  text: 'Was Soraya born Rangawan or Khayali?',
  sides: ['Rangawan', 'Khayali'],
  items: [],
  state: 'open',
  askedBy: 'mcp:Claude desktop/writer',
  createdAt: Date.now() - 60_000,
};
const questionRoutes = () => ({
  ...baseRoutes(),
  'GET /wiki/questions': (c: Call) => {
    const answered = new URLSearchParams(c.query).get('state') === 'answered';
    return { slug: 'baisheng', writable: true, total: answered ? 0 : 1, questions: answered ? [] : [asked] };
  },
  'POST /wiki/questions/q_1/answer': { revision: 'r_q', message: 'Answered q_1 (r_q).' },
});
const card = () => within(document.querySelector<HTMLElement>('article[data-question="q_1"]')!);
const ownWords = () => card().getByLabelText('Or in your own words');

describe('DASH-2 leaving with unsaved work asks', () => {
  it('DASH-2 an answer being written: by a link, by Back and by reload', async () => {
    installApi(questionRoutes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByText(asked.text);
    expect(reloadWarns()).toBe(false);
    await user.type(ownWords(), 'Rangawan by birth.');
    // A link.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(screen.getByRole('link', { name: 'Overview' }));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringMatching(/Your answer to “Was Soraya born Rangawan or Khayali\?” is not sent/),
    );
    expect(window.location.pathname).toBe('/ui/wiki-questions');
    // Back.
    confirm.mockClear();
    act(() => {
      window.history.pushState({}, '', '/ui/overview');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/ui/wiki-questions');
    // Reload.
    expect(reloadWarns()).toBe(true);
    expect(ownWords()).toHaveValue('Rangawan by birth.');
  });

  it('DASH-2 a form with nothing in it never asks', async () => {
    installApi(questionRoutes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByText(asked.text);
    const confirm = vi.spyOn(window, 'confirm');
    await user.click(screen.getByRole('link', { name: 'Overview' }));
    expect(confirm).not.toHaveBeenCalled();
    expect(window.location.pathname).not.toBe('/ui/wiki-questions');
    expect(reloadWarns()).toBe(false);
  });

  it('DASH-2 several unsaved forms ask once, together', () => {
    function Form({ q }: { q: string | null }) {
      useUnsaved(q);
      return null;
    }
    render(
      <>
        <Form q="The fact is not saved." />
        <Form q="The note is not saved." />
        <Form q={null} />
      </>,
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(mayLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0]).toMatch(/The fact is not saved\.[\s\S]*The note is not saved\./);
    expect(reloadWarns()).toBe(true);
  });
});

describe('DASH-2 an answer comes back after a reload', () => {
  it('DASH-2 an answer comes back after a reload, and is gone once sent', async () => {
    const routes = installApi(questionRoutes());
    const user = userEvent.setup();
    const view = renderApp('/ui/wiki-questions');
    await screen.findByText(asked.text);
    await user.type(ownWords(), 'Rangawan by birth.');
    view.unmount();
    renderApp('/ui/wiki-questions');
    await screen.findByText(asked.text);
    expect(ownWords()).toHaveValue('Rangawan by birth.');
    expect(card().getByText(/Your unsent answer from .* is back/)).toBeInTheDocument();
    await user.click(card().getByRole('button', { name: 'Answer q_1' }));
    await waitFor(() => expect(routes.find('POST', '/wiki/questions/q_1/answer')).toHaveLength(1));
    await waitFor(() => expect(ownWords()).toHaveValue(''));
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('lkb.kept:'))).toEqual([]);
  });
});

describe('DASH-2 an offered answer asks before discarding typed words', () => {
  it('DASH-2 an offered answer asks before discarding typed words; staying keeps them', async () => {
    const routes = installApi(questionRoutes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByText(asked.text);
    await user.type(ownWords(), 'Rangawan, but only by her mother.');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(card().getByRole('button', { name: 'This side is right: Khayali' }));
    expect(confirm).toHaveBeenCalledWith(
      expect.stringMatching(
        /Send “Khayali” and discard what you wrote\?[\s\S]*Rangawan, but only by her mother\./,
      ),
    );
    expect(routes.find('POST', '/wiki/questions/q_1/answer')).toHaveLength(0);
    expect(ownWords()).toHaveValue('Rangawan, but only by her mother.');
    confirm.mockReturnValue(true);
    await user.click(card().getByRole('button', { name: 'This side is right: Khayali' }));
    await waitFor(() => expect(routes.find('POST', '/wiki/questions/q_1/answer')).toHaveLength(1));
    expect(routes.find('POST', '/wiki/questions/q_1/answer')[0]!.body).toEqual({ answer: 'Khayali' });
  });

  it('DASH-2 with nothing typed, an offered answer is sent at once', async () => {
    const routes = installApi(questionRoutes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByText(asked.text);
    const confirm = vi.spyOn(window, 'confirm');
    await user.click(card().getByRole('button', { name: 'This side is right: Rangawan' }));
    await waitFor(() => expect(routes.find('POST', '/wiki/questions/q_1/answer')).toHaveLength(1));
    expect(confirm).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------------------------------ smaller forms

const fb1 = {
  entry: 'FB-001',
  title: 'An empty document needs an anchor',
  kind: 'ergonomics',
  severity: 'friction',
  status: 'observed',
  tool: 'wiki_edit',
  author: 'mcp:Claude desktop/writer',
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  notes: 0,
  items: ['e_1'],
};
const counts = { observed: 1, reproduced: 0, fixed: 0, retested: 0, 'not a defect': 0, 'won’t fix': 0 };
const feedbackRoutes = () => ({
  ...baseRoutes(),
  'GET /wiki/feedback': { wiki: 'live', slug: 'baisheng', total: 1, open: 1, counts, entries: [fb1] },
  'GET /wiki/feedback/FB-001': {
    ...fb1,
    report: {
      did: { tool: 'wiki_edit', args: { document: 'd_1', markdown: 'A paragraph.' } },
      happened: 'Refused: blocks without anchors need a place.',
      expected: 'Accepted at the document’s start.',
      canon: { effect: 'prevented' },
      workaround: 'Used section.',
      confidence: 'certain',
    },
    items: [{ uid: 'e_1', kind: 'entity', label: 'HMS Viceroy', href: '/w/e_1', exists: true }],
    notes: [],
    build: '1.0.2+abc1234',
    toolsHash: 'f00dcafe',
  },
});

describe('DASH-2 a failed save keeps the text', () => {
  it('DASH-2 a feedback note is not lost by clicking its entry’s title', async () => {
    installApi(feedbackRoutes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    await user.click(await screen.findByRole('button', { name: /^FB-001 / }));
    const note = await screen.findByLabelText('Your note');
    await user.type(note, 'An unsaved observation');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(screen.getByRole('button', { name: /^FB-001 / }));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/not saved/));
    expect(screen.getByLabelText('Your note')).toHaveValue('An unsaved observation');
  });

  it('DASH-2 saving or refreshing one setting keeps another’s unsaved list', async () => {
    const PATTERN = String.raw`\bthe former date\b`;
    const list = () => ({
      key: 'CLEANUP_PHRASE_PATTERNS',
      group: 'automation',
      label: 'Clean-up: phrase patterns',
      description: 'The design-history phrases the current-canon clean-up finds.',
      type: 'json',
      default: '{"add":[],"remove":[]}',
      min: null,
      max: null,
      enum: null,
      integer: false,
      applies: 'now',
      secret: false,
      editedOn: 'settings',
      editable: true,
      bootstrapReason: null,
      managedAt: null,
      projectSetting: null,
      scope: 'env',
      unit: null,
      pendingRestart: false,
      value: '{"add":[],"remove":[]}',
      source: 'default',
      list: {
        kind: 'patterns',
        form: 'layered',
        defaults: [{ value: PATTERN, removed: false, isNew: false, replaces: [] }],
        additions: [],
        effective: [PATTERN],
        newSince: [],
        maxEntries: 200,
        maxLength: 500,
      },
    });
    installApi({
      ...baseRoutes(),
      'GET /settings': { settings: settingsView() },
      // A fresh answer each time, as the bridge gives it after any setting is saved.
      'GET /settings/config': () =>
        configView({ groups: [{ id: 'automation', label: 'Audits and automation' }], entries: [list()] }),
      'GET /audit': { entries: [] },
    });
    const user = userEvent.setup();
    renderApp('/ui/settings');
    const box = await screen.findByTestId('list-setting-CLEANUP_PHRASE_PATTERNS');
    await user.type(within(box).getByLabelText('New pattern'), String.raw`\bledger\b`);
    await user.click(within(box).getByRole('button', { name: 'Add' }));
    expect(within(box).getByDisplayValue(String.raw`\bledger\b`)).toBeInTheDocument();
    const stream = await openStream();
    act(() => stream.emit('hello', { bootId: 'efgh5678', lastId: 0, resumed: false, heartbeatMs: 15_000 }));
    await new Promise((r) => setTimeout(r, 100));
    const again = await screen.findByTestId('list-setting-CLEANUP_PHRASE_PATTERNS');
    expect(within(again).getByDisplayValue(String.raw`\bledger\b`)).toBeInTheDocument();
    expect(reloadWarns()).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------- the session ending

describe('DASH-2 signing in again in another tab lets the save go through', () => {
  const location = window.location;
  afterEach(() => {
    document.getElementById('signed-out')?.remove();
    Object.defineProperty(window, 'location', { configurable: true, value: location });
  });

  it('DASH-2 signing in again in another tab lets the save go through', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, assign, pathname: '/ui/wiki-questions', search: '' },
    });
    let signedIn = false;
    const calls = installApi({
      ...baseRoutes(),
      'GET /session': () =>
        signedIn ? { authenticated: true, csrfToken: 'the-new-token' } : { status: 401, body: {} },
      'POST /wiki/questions/q_1/answer': (c: Call) =>
        !signedIn
          ? { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Signed out.' } } }
          : c.headers['x-csrf-token'] !== 'the-new-token'
            ? {
                status: 403,
                body: { error: { code: 'BAD_CSRF', message: 'The security token has expired.' } },
              }
            : { revision: 'r_q', message: 'Answered q_1 (r_q).' },
    });
    apiConfig.csrfToken = 'the-old-token';
    function Unsaved() {
      useUnsaved('Your answer is not sent.');
      return null;
    }
    render(<Unsaved />);
    // The session has ended: the page stays, and says what to do.
    await expect(api.post('/wiki/questions/q_1/answer', { answer: 'x' })).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(assign).not.toHaveBeenCalled();
    expect(document.getElementById('signed-out')).toHaveTextContent(SIGNED_OUT_MESSAGE);
    // Signed in again in another tab: the page's old token is refused once, the new one fetched, and the save made.
    signedIn = true;
    await expect(api.post('/wiki/questions/q_1/answer', { answer: 'x' })).resolves.toMatchObject({
      revision: 'r_q',
    });
    expect(apiConfig.csrfToken).toBe('the-new-token');
    const tokens = calls.find('POST', '/wiki/questions/q_1/answer').map((c) => c.headers['x-csrf-token']);
    expect(tokens).toEqual(['the-old-token', 'the-old-token', 'the-new-token']);
    expect(document.getElementById('signed-out')).toBeNull();
  });

  it('DASH-2 with nothing unsaved, the session ending goes to the sign-in page as now', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, assign, pathname: '/ui/overview', search: '' },
    });
    installApi({
      ...baseRoutes(),
      'POST /x': { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Signed out.' } } },
    });
    await expect(api.post('/x')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(assign).toHaveBeenCalledWith(expect.stringContaining('/oauth/login?return_to='));
    expect(document.getElementById('signed-out')).toBeNull();
  });
});
