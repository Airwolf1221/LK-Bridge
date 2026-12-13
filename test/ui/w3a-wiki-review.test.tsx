// @vitest-environment jsdom
/**
 * W3a (ADR 0111; design 5D) on the Wiki review page: each revision with its author, summary, changes in words, findings
 * and state; Revert on every applied revision (a revert too), refused on the live wiki while it is a shadow; overlap
 * questions with both versions; housekeeping revisions grouped and collapsed; the trial wiki cloned and thrown away;
 * the page says what it is doing and how each action ended.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();

const rev = (o: Record<string, unknown>) => ({
  revision: 'r_a',
  author: 'mcp:Claude desktop/writer',
  summary: 'Sharpen Tarek',
  state: 'applied',
  housekeeping: false,
  changes: ['in “Character Core” (b_1): Tarek Voss [-is-]{+was+} a duellist.'],
  reverts: null,
  revertedBy: [],
  appliedAt: NOW - 60_000,
  createdAt: NOW - 60_000,
  findings: [],
  canRevert: true,
  ...o,
});

const payload = (wiki: 'trial' | 'live') => ({
  wiki,
  slug: wiki === 'trial' ? 'baisheng-trial' : 'baisheng',
  writable: wiki === 'trial',
  total: 5,
  offset: 0,
  revisions:
    wiki === 'trial'
      ? [
          rev({ revision: 'r_h1', summary: '', housekeeping: true, changes: ['b_1: duellist[-,-]{+;+}'] }),
          rev({ revision: 'r_h2', summary: '', housekeeping: true, author: 'owner' }),
          rev({ revision: 'r_rv', summary: 'Revert r_a', author: 'owner', reverts: 'r_a' }),
          rev({ revertedBy: ['r_rv'] }),
          rev({ revision: 'r_imp', author: 'importer', summary: 'Import', more: 412 }),
        ]
      : [rev({ revision: 'r_imp', author: 'importer', summary: 'Import' })],
  questions:
    wiki === 'trial'
      ? [
          {
            question: 'q_1',
            text: 'Reverting r_a would undo a change to block b_1 that a later edit has also changed. Which should stand?',
            reverting: 'r_a',
            kind: 'block',
            uid: 'b_1',
            createdAt: NOW,
            earlier: 'Tarek Voss is a duellist.',
            now: 'Tarek Voss was a duellist, once.',
            canPutBack: true,
          },
        ]
      : [],
});

const routes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(),
  'GET /wiki/trial': {
    available: true,
    exists: true,
    slug: 'baisheng-trial',
    path: '/x',
    entities: 12,
    documents: 30,
    revisions: 5,
  },
  'GET /wiki/revisions': (c: Call) =>
    payload(new URLSearchParams(c.query).get('wiki') === 'live' ? 'live' : 'trial'),
  'POST /wiki/revisions/r_a/revert': {
    revision: 'r_new',
    message: 'Reverted r_a as r_new: 1 record put back.',
  },
  'POST /wiki/revisions/r_rv/revert': {
    revision: 'r_new2',
    message: 'Reverted r_rv as r_new2: 1 record put back.',
  },
  'POST /wiki/questions/q_1/settle': {
    revision: 'r_s',
    message: 'Put the earlier version back (r_s); the question is answered.',
  },
  'POST /wiki/trial/clone': {
    message: 'Cloned baisheng into the trial wiki baisheng-trial: 12 entities. The live wiki is unchanged.',
  },
  'POST /wiki/trial/discard': { discarded: true, message: 'Threw the trial wiki away.' },
  ...over,
});

const article = (uid: string) => document.querySelector<HTMLElement>(`[data-revision="${uid}"]`)!;

describe('the Wiki review page', () => {
  it('shows each revision with author, summary, words, findings and state; housekeeping grouped and collapsed', async () => {
    installApi(routes());
    renderApp('/ui/wiki-review');
    expect(await screen.findByRole('heading', { level: 1, name: 'Wiki review' })).toBeInTheDocument();
    await screen.findByText('Sharpen Tarek');
    const a = within(article('r_a'));
    expect(a.getByText('Claude desktop (writer)')).toBeInTheDocument();
    expect(a.getByText('applied')).toBeInTheDocument();
    expect(a.getByText('was').tagName).toBe('INS');
    expect(a.getByText('is').tagName).toBe('DEL');
    expect(a.getByText('No findings.')).toBeInTheDocument();
    expect(a.getByText(/reverted by r_rv/)).toBeInTheDocument();
    expect(within(article('r_imp')).getByText('the import')).toBeInTheDocument();
    expect(within(article('r_imp')).getByText('…and 412 more')).toBeInTheDocument();
    const group = screen.getByTestId('housekeeping-group');
    expect(group).not.toHaveAttribute('open');
    expect(
      within(group).getByText('2 housekeeping revisions (formatting, spelling, link targets)'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('trial-state')).toHaveTextContent('12 entities, 30 documents and 5 revisions');
  });

  it('reverts an applied revision, and a revert, after asking; the page says what it did', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-review');
    await screen.findByText('Sharpen Tarek');
    await user.click(within(article('r_a')).getByRole('button', { name: 'Revert r_a' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/both versions/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(api.find('POST', '/wiki/revisions/r_a/revert')).toHaveLength(1));
    expect(api.find('POST', '/wiki/revisions/r_a/revert')[0]!.query).toContain('wiki=trial');
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent(
        'Reverted r_a as r_new: 1 record put back.',
      ),
    );
    await user.click(within(article('r_rv')).getByRole('button', { name: 'Revert r_rv' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(api.find('POST', '/wiki/revisions/r_rv/revert')).toHaveLength(1));
  });

  it('shows an overlap question with both versions and settles it', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-review');
    const q = within(await screen.findByLabelText('Question q_1'));
    expect(q.getByTestId('earlier')).toHaveTextContent('Tarek Voss is a duellist.');
    expect(q.getByTestId('now')).toHaveTextContent('Tarek Voss was a duellist, once.');
    await user.click(q.getByRole('button', { name: 'Put the earlier version back' }));
    await waitFor(() => expect(api.find('POST', '/wiki/questions/q_1/settle')).toHaveLength(1));
    expect(api.find('POST', '/wiki/questions/q_1/settle')[0]!.body).toEqual({ choice: 'put_back' });
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('the question is answered'),
    );
  });

  it('on the live wiki, Revert is shown but refused while it is a shadow', async () => {
    installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-review');
    await screen.findByText('Sharpen Tarek');
    await user.click(screen.getByRole('radio', { name: 'Live wiki' }));
    expect(await screen.findByTestId('live-note')).toHaveTextContent('only the import changes it');
    expect(within(article('r_imp')).getByRole('button', { name: 'Revert r_imp' })).toBeDisabled();
  });

  it('clones the trial again and throws it away, asking first, with a clear result', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-review');
    await user.click(await screen.findByRole('button', { name: 'Clone the trial wiki again' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Throw it away and clone' }),
    );
    await waitFor(() => expect(api.find('POST', '/wiki/trial/clone')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('The live wiki is unchanged.'),
    );
    await user.click(screen.getByRole('button', { name: 'Throw the trial away' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Throw it away' }),
    );
    await waitFor(() => expect(api.find('POST', '/wiki/trial/discard')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('Threw the trial wiki away.'),
    );
  });
});
