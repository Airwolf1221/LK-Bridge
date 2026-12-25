// @vitest-environment jsdom
/**
 * W4d.4 (ADR 0131) on the Feedback page: entries by status with filters, the open count in the sidebar, an entry's
 * report with its items opening in the reader, the owner's status (fixed with its version), and "Copy for a build brief".
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();
const counts = { observed: 1, reproduced: 0, fixed: 0, retested: 1, 'not a defect': 0, 'won’t fix': 0 };
const fb1 = {
  entry: 'FB-001',
  title: 'An empty document needs an anchor',
  kind: 'ergonomics',
  severity: 'friction',
  status: 'observed',
  tool: 'wiki_edit',
  author: 'mcp:Claude desktop/writer',
  createdAt: NOW - 60_000,
  updatedAt: NOW - 60_000,
  notes: 0,
  items: ['e_1'],
};
const fb2 = {
  ...fb1,
  entry: 'FB-002',
  title: 'Ships have no type',
  kind: 'schema request',
  severity: 'blocks work',
  status: 'retested',
  tool: 'wiki_set_facts',
  notes: 2,
  items: [],
  fixedIn: '1.0.3',
};
const detail = {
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
};

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/feedback': (c: Call) => {
    const q = new URLSearchParams(c.query);
    const entries = q.get('status') === 'todo' ? [fb1] : [fb2, fb1];
    return { wiki: 'live', slug: 'baisheng', total: entries.length, open: 1, counts, entries };
  },
  'GET /wiki/feedback/FB-001': detail,
  'POST /wiki/feedback/FB-001/note': {
    entry: 'FB-001',
    status: 'fixed',
    notes: 1,
    message: 'FB-001 is now fixed; your note is kept with it.',
  },
  'POST /wiki/feedback/brief': { markdown: '# Feedback from the wiki (2)\n\n## FB-002 — Ships have no type' },
});

const entry = (e: string) => within(document.querySelector<HTMLElement>(`li[data-entry="${e}"]`)!);

describe('the Feedback page', () => {
  it('lists the open entries with their status, kind and severity; the sidebar counts what waits', async () => {
    const api = installApi(routes());
    renderApp('/ui/wiki-feedback');
    expect(await screen.findByRole('heading', { level: 1, name: 'Feedback' })).toBeInTheDocument();
    await screen.findByText('An empty document needs an anchor');
    expect(entry('FB-001').getByText('observed')).toBeInTheDocument();
    expect(entry('FB-001').getByText('ergonomics')).toBeInTheDocument();
    expect(entry('FB-001').getByText('friction')).toBeInTheDocument();
    expect(screen.getByText('1 waiting for you')).toBeInTheDocument();
    expect(api.find('GET', '/wiki/feedback').some((c) => /status=todo/.test(c.query))).toBe(true);
    // The sidebar's count: the live wiki's entries waiting for the owner.
    const nav = screen.getByRole('link', { name: /Feedback/ });
    await waitFor(() => expect(nav).toHaveTextContent('1'));
    expect(nav).toHaveAttribute('href', '/ui/wiki-feedback');

    expect(screen.getByRole('option', { name: /Fixed, awaiting retest/ })).toHaveValue('fixed');
    // All of them, by status.
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Status'), 'all');
    await screen.findByText('Ships have no type');
    expect(entry('FB-002').getByText('retested')).toBeInTheDocument();
  });

  it('opens an entry: its report, its items opening in the reader; the owner sets fixed with its version', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    await user.click(await screen.findByRole('button', { name: /FB-001/ }));
    const card = within(await screen.findByRole('article', { name: 'Entry FB-001' }));
    expect(card.getByText('Refused: blocks without anchors need a place.')).toBeInTheDocument();
    expect(card.getByTestId('args')).toHaveTextContent('"markdown": "A paragraph."');
    expect(card.getByRole('link', { name: 'HMS Viceroy' })).toHaveAttribute('href', '/ui/w/e_1');
    expect(card.getByText(/build 1\.0\.2\+abc1234/)).toBeInTheDocument();

    await user.type(card.getByLabelText('Your note'), 'Fixed in W4d.3.');
    await user.selectOptions(card.getByLabelText('Status'), 'fixed');
    const save = card.getByRole('button', { name: 'Save the note on FB-001' });
    expect(save).toBeDisabled();
    await user.type(card.getByLabelText(/Fixed in/), '1.0.3');
    await user.click(save);
    await waitFor(() => expect(api.find('POST', '/wiki/feedback/FB-001/note')).toHaveLength(1));
    expect(api.find('POST', '/wiki/feedback/FB-001/note')[0]!.body).toEqual({
      text: 'Fixed in W4d.3.',
      status: 'fixed',
      // DASH-8b (#394): with the status the owner saw when choosing.
      seen: 'observed',
      fixedIn: '1.0.3',
    });
    expect(await card.findByText('FB-001 is now fixed; your note is kept with it.')).toBeInTheDocument();
  });

  it('copies the chosen entries as Markdown for a build brief', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    await user.selectOptions(await screen.findByLabelText('Status'), 'all');
    await screen.findByText('Ships have no type');
    await user.click(screen.getByRole('checkbox', { name: 'Choose FB-002 for the brief' }));
    await user.click(screen.getByRole('button', { name: /Copy for a build brief \(1 chosen\)/ }));
    await waitFor(() => expect(api.find('POST', '/wiki/feedback/brief')).toHaveLength(1));
    expect(api.find('POST', '/wiki/feedback/brief')[0]!.body).toEqual({ entries: ['FB-002'] });
    expect(await screen.findByLabelText('The build brief, as Markdown')).toHaveValue(
      '# Feedback from the wiki (2)\n\n## FB-002 — Ships have no type',
    );
  });
});

it('admits a new report while retaining a draft on an entry outside the filter', async () => {
  let entries = [fb1];
  const api = installApi({
    ...routes(),
    'GET /wiki/feedback': () => ({ wiki: 'live', slug: 'baisheng', open: 1, total: 1, counts, entries }),
  });
  const user = userEvent.setup();
  renderApp('/ui/wiki-feedback');
  await user.click(await screen.findByRole('button', { name: /FB-001/ }));
  const note = await screen.findByLabelText('Your note');
  await user.type(note, 'An unsaved observation');
  const stream = await openStream();
  entries = [{ ...fb1, entry: 'FB-003', title: 'More ships' }];
  act(() => stream.emit('wiki', { wiki: 'baisheng', change: 'feedback', scope: { feedback: ['FB-003'] } }));
  await screen.findByRole('button', { name: /FB-003/ });
  expect(await screen.findByText(/This entry has left/)).toBeInTheDocument();
  expect(screen.getByLabelText('Your note')).toBe(note);
  expect(note).toHaveValue('An unsaved observation');
  expect(api.find('GET', '/wiki/feedback/FB-001')).toHaveLength(1);
});
