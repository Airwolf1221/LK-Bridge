// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access -- fixtures */
/**
 * W4f (ADR 0135) on the dashboard: the Overview's Wiki card (the date the wiki became primary, moved from the shadow
 * sync's Wiki page; "Read the wiki"; the revisions not reviewed, the questions waiting, the open feedback and the
 * unreviewed images, each a link to its page); the Wiki page gone; Review, Wiki Questions and Feedback with no choice of
 * wiki. The Feedback page shows what an agent set on the owner's instruction, with the owner's words, and undoes it.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Status } from '../../ui/src/reader/enrichment';
import { describe, expect, it, vi } from 'vitest';
import {
  openStream,
  baseRoutes,
  controls,
  installApi,
  renderApp,
  SESSION,
  snapshot,
  useDom,
} from './helpers';

useDom();

const SINCE = Date.UTC(2026, 11, 20, 12);
const PRIMARY = { ...SESSION, wikiMode: 'primary' as const, primarySince: SINCE };

function overview(wiki: Record<string, unknown> | null) {
  const snap = snapshot();
  return {
    health: { checkedAt: Date.now(), reachable: true, projectName: 'Baisheng', keyRole: 'ADMIN', plan: 'ok' },
    controls: controls(),
    activeJobs: { total: 0, running: 0, queued: 0, waiting: 0, paused: 0, uncertain: 0 },
    errorsLastHour: { count: 0, capped: false },
    pendingProposals: 0,
    writes: { state: 'running', perMinute: 0 },
    project: { id: 'lkp_baisheng', name: 'baisheng' },
    projects: [],
    budget: {
      queues: snap.queues,
      gauges: ['write-min', 'key-min', 'key-hour', 'project-hour'].map(
        (t) => snap.tiers[t as keyof typeof snap.tiers],
      ),
    },
    wiki,
  };
}

const WIKI = {
  name: 'Arkona',
  mode: 'primary',
  primarySince: SINCE,
  unreviewedRevisions: 7,
  questionsWaiting: 3,
  openFeedback: 1,
  unreviewedImages: 12,
};

describe('the Overview’s Wiki card', () => {
  it('P-15 hides primary budget navigation and gauges. The wiki comes first, with since when the wiki is primary, the way in to the reader, and what waits', async () => {
    installApi({ ...baseRoutes(), 'GET /overview': overview(WIKI) });
    renderApp('/ui', PRIMARY);
    const card = within(await screen.findByTestId('wiki-card'));
    expect(screen.queryByText('Limits')).toBeNull();
    expect(screen.queryByText(/Request budget/i)).toBeNull();
    expect(card.getByRole('heading', { level: 2, name: 'Wiki' })).toBeInTheDocument();
    expect(card.getByTestId('wiki-primary-since')).toHaveTextContent(
      'Arkona is primary since 20 December 2026: it holds the canon, and LegendKeeper is frozen.',
    );
    expect(card.getByRole('link', { name: 'Read the wiki' })).toHaveAttribute('href', '/ui/w');
    expect(card.getByTestId('wiki-unreviewed')).toHaveTextContent('7 revisions not reviewed');
    expect(card.getByRole('link', { name: '7 revisions not reviewed' })).toHaveAttribute(
      'href',
      '/ui/review',
    );
    expect(card.getByTestId('wiki-questions')).toHaveTextContent('3 questions waiting');
    expect(card.getByRole('link', { name: '3 questions waiting' })).toHaveAttribute(
      'href',
      '/ui/wiki-questions',
    );
    expect(card.getByTestId('wiki-feedback')).toHaveTextContent('1 open feedback entry');
    expect(card.getByTestId('wiki-images')).toHaveTextContent('12 unreviewed images');
    expect(card.getByRole('link', { name: '12 unreviewed images' })).toHaveAttribute('href', '/ui/w/gallery');
    // First on the page: before every other card.
    const first = document.querySelector('main section.card');
    expect(first).toBe(screen.getByTestId('wiki-card'));
  });

  it('says the wiki is a shadow until the switch-over, and is absent without a wiki', async () => {
    installApi({
      ...baseRoutes(),
      'GET /overview': overview({ ...WIKI, mode: 'shadow', primarySince: null }),
    });
    const shadow = renderApp('/ui');
    expect(await screen.findByTestId('wiki-primary-since')).toHaveTextContent(
      'Arkona is a shadow of LegendKeeper until the switch-over.',
    );
    shadow.unmount();
    installApi({ ...baseRoutes(), 'GET /overview': overview(null) });
    renderApp('/ui');
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    expect(screen.queryByTestId('wiki-card')).toBeNull();
  });
});

describe('the shadow sync’s Wiki page', () => {
  it('is gone: no sidebar entry, and its address is not a page', async () => {
    const api = installApi(baseRoutes());
    renderApp('/ui/wiki');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav.querySelector('a[href="/ui/wiki"]')).toBeNull();
    expect(api.find('GET', '/wiki/status')).toHaveLength(0);
  });
});

describe('no choice of wiki on the dashboard', () => {
  it.each(['/ui/review', '/ui/wiki-questions', '/ui/wiki-feedback'])('%s has none', async (path) => {
    const api = installApi(baseRoutes());
    renderApp(`${path}?wiki=trial`, PRIMARY);
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Which wiki' })).toBeNull();
    expect(screen.queryByRole('radio', { name: /Trial wiki/ })).toBeNull();
    expect(api.calls.filter((c) => c.path.startsWith('/wiki')).every((c) => !c.query.includes('wiki='))).toBe(
      true,
    );
  });
});

describe('the Feedback page: a change made on the owner’s instruction', () => {
  const NOW = Date.now();
  const entry = {
    entry: 'FB-001',
    title: 'An empty document needs an anchor',
    kind: 'defect',
    severity: 'friction',
    status: 'fixed',
    tool: 'wiki_edit',
    author: 'mcp:Claude desktop/writer',
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
    fixedIn: '1.0.3',
    report: {
      did: { tool: 'wiki_edit' },
      happened: 'Refused.',
      expected: 'Accepted.',
      canon: { effect: 'prevented' },
      confidence: 'certain',
    },
    items: [],
    notes: [],
    build: null,
    toolsHash: null,
    changes: [
      {
        id: 7,
        kind: 'status',
        author: 'mcp:Claude desktop/writer',
        ownerWords: 'Yes, FB-001 is fixed now, mark it so.',
        before: { status: 'observed', fixedIn: null, duplicateOf: null },
        after: { status: 'fixed', fixedIn: '1.0.3', duplicateOf: null },
        at: NOW - 60_000,
      },
    ],
  };

  it('says who set it, on the owner’s instruction, in the owner’s words; the owner undoes it', async () => {
    const api = installApi({
      ...baseRoutes(),
      'GET /wiki/feedback': {
        total: 1,
        open: 1,
        counts: {
          observed: 0,
          reproduced: 0,
          fixed: 1,
          retested: 0,
          'not a defect': 0,
          'won’t fix': 0,
          duplicate: 0,
        },
        entries: [{ ...entry, notes: 0, items: [] }],
      },
      'GET /wiki/feedback/FB-001': entry,
      'POST /wiki/feedback/FB-001/changes/7/undo': {
        entry: 'FB-001',
        undone: 7,
        change: 8,
        message: 'Undone: FB-001 is as it was before that change.',
      },
    });
    const user = userEvent.setup();
    renderApp('/ui/wiki-feedback');
    await user.click(await screen.findByRole('button', { name: /FB-001/ }));
    const card = within(await screen.findByRole('article', { name: 'Entry FB-001' }));
    expect(card.getByTestId('set-by')).toHaveTextContent(
      /fixed, fixed in 1\.0\.3: set by .*Claude desktop.* on the owner’s instruction: ‘Yes, FB-001 is fixed now, mark it so\.’/,
    );
    await user.click(card.getByRole('button', { name: 'Undo the change 7 to FB-001' }));
    await waitFor(() => expect(api.find('POST', '/wiki/feedback/FB-001/changes/7/undo')).toHaveLength(1));
    expect(await card.findByText('Undone: FB-001 is as it was before that change.')).toBeInTheDocument();
  });
});

it('P-03 expands all five groups and distinguishes no run, last activity and an incomplete finish', async () => {
  const api = installApi({ ...baseRoutes(), 'GET /overview': overview({ ...WIKI, lastSweep: null }) });
  const user = userEvent.setup();
  renderApp('/ui', PRIMARY);
  expect(await screen.findByText(/No run recorded/)).toBeInTheDocument();
  const lastSweep = {
    run: 'sw_1',
    handedOut: 6,
    lastActivity: SINCE,
    finishedAt: null,
    counts: { reviewed: 4, clean: 1, fixed: 1, asked: 1, left: 1 },
    labels: { r_1: 'Updated the account', q_1: 'Which year?', r_2: 'A later edit' },
    reviewed: ['clean', 'fixed', 'asked', 'left'].map((outcome, i) => ({
      entity: 'e_' + i,
      name: ['River', 'Ford', 'Mill', 'Wood'][i],
      outcome,
      revisions: i === 1 ? ['r_1'] : [],
      questions: i === 2 ? ['q_1'] : [],
      text: i === 3 ? 'Two names remain.' : null,
      unread: i === 0 ? ['r_2'] : [],
      unverified: i === 3,
    })),
  };
  const refresh = async (finishedAt: number | null) => {
    api.routes['GET /overview'] = overview({ ...WIKI, lastSweep: { ...lastSweep, finishedAt } });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
  };
  await refresh(null);
  expect(await screen.findByText(/Last activity/)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Last sweep' })).toBeInTheDocument();
  expect(screen.queryByText(/Request budget/i)).toBeNull();
  expect(screen.queryByText('Limits')).toBeNull();
  const groups = screen.getByTestId('wiki-card').querySelectorAll('details');
  expect(groups).toHaveLength(5);
  for (const group of groups) {
    await user.click(group.querySelector('summary')!);
    expect(group.open).toBe(true);
    expect(within(group).getAllByRole('link')[0]).toHaveAttribute(
      'href',
      expect.stringMatching(/^\/ui\/w\/e_/),
    );
  }
  expect(groups[0]).toHaveTextContent('4 of 6 handed out were reviewed');
  expect(groups[1]).toHaveTextContent('Changed during review');
  expect(within(groups[2]!).getByText('Updated the account')).toHaveAttribute(
    'href',
    '/ui/review?revision=r_1',
  );
  expect(within(groups[3]!).getByText('Which year?')).toHaveAttribute(
    'href',
    '/ui/wiki-questions?question=q_1',
  );
  expect(groups[4]).toHaveTextContent('Two names remain.');
  expect(groups[4]).toHaveTextContent('Unverified handout');
  await refresh(SINCE + 500);
  expect(await screen.findByText(/Finished with 2 unreviewed/)).toBeInTheDocument();
  expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
});

it('coalesces continuous writes per tab, requests only changed counters and keeps the other cards', async () => {
  const api = installApi({ ...baseRoutes(), 'GET /overview': overview(WIKI) });
  renderApp('/ui', PRIMARY);
  await screen.findByTestId('wiki-card');
  const stream = await openStream();
  await waitFor(() => expect(api.find('GET', '/overview')).toHaveLength(2));
  api.routes['GET /overview'] = { wiki: { questionsWaiting: 8, unreviewedRevisions: 12 } };
  vi.useFakeTimers();
  try {
    for (let i = 0; i < 30; i++) {
      await act(async () => {
        stream.emit('wiki', { wiki: 'other', change: 'feedback' });
        stream.emit('wiki', { wiki: 'baisheng', change: 'finding', scope: { findings: ['f'] } });
        stream.emit('wiki', {
          wiki: 'baisheng',
          change: 'applied',
          revision: 'r_' + i,
          scope: { entities: ['e_1'] },
        });
        if (i === 2) stream.emit('wiki', { wiki: 'baisheng', change: 'question' });
        await vi.advanceTimersByTimeAsync(100);
      });
    }
    const reads = api.find('GET', '/overview');
    expect(reads).toHaveLength(3);
    expect(new URLSearchParams(reads[2]!.query).get('parts')).toBe('unreviewedRevisions,questionsWaiting');
    expect(screen.getByTestId('wiki-questions')).toHaveTextContent('8 questions waiting');
    expect(screen.getByTestId('wiki-feedback')).toHaveTextContent('1 open feedback entry');
    await act(async () => {
      stream.emit('wiki', { wiki: 'baisheng', change: 'enrichment' });
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(api.find('GET', '/overview')).toHaveLength(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(new URLSearchParams(api.find('GET', '/overview')[3]!.query).get('parts')).toBe('enrichment');
  } finally {
    vi.useRealTimers();
  }
});

it('shows three short reason chips and a count for the rest', () => {
  const base = { kind: 'connected' as const, revision: 'r_last', revisions: ['r_first', 'r_last'] };
  render(
    <Status
      page={{
        entity: 'e',
        state: 'due',
        last: 1,
        reasons: [
          { ...base, name: 'Shuelat liman Menkhet', entity: 'one' },
          { ...base, name: "Shaealat Menkhet Al'arbae", entity: 'two' },
          { kind: 'checklist', revision: 'r_check' },
          { kind: 'own', revision: 'r_last', revisions: ['r_last'] },
          { ...base, name: 'Elsewhere', entity: 'three' },
        ],
      }}
    />,
  );
  for (const label of ['Shuelat liman Menkhet', "Shaealat Menkhet Al'arbae", 'checklist', '+2 more'])
    expect(screen.getByText(label)).toBeInTheDocument();
  expect(screen.queryByText(/Elsewhere|Content changed|r_last/)).toBeNull();
});
