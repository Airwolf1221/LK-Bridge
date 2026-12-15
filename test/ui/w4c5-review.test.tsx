// @vitest-environment jsdom
/**
 * W4c.5 (ADR 0126): Review, for the wiki. Every revision newest first with its author (connection and profile; the
 * nightly sweep its own), tool, summary and entities; each opens to its changes (prose as word diffs, facts as
 * sentences); grouped by workstream then connection, each group with Mark reviewed; housekeeping grouped and collapsed;
 * filters (Unreviewed / Reviewed / All, author, entity); Mark all reviewed confirmed with the set's fingerprint; Revert
 * with a preview first, of one or several together; the page reloads on the `wiki` event; which wiki is in the address
 * (live by default in primary, trial in shadow). W3a's trial card and overlap questions stay (ADR 0113).
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, SESSION, useDom } from './helpers';

useDom();

const NOW = Date.now();
const PRIMARY = { ...SESSION, wikiMode: 'primary' as const };

const who = (author: string) => {
  if (author === 'owner') return { key: 'owner', connection: 'You', profile: null, label: 'you' };
  if (author === 'sweep')
    return {
      key: 'sweep',
      connection: 'The nightly sweep',
      profile: 'nightly',
      label: 'the nightly sweep (Claude Code, nightly)',
    };
  const m = /^mcp:(.+)\/(.+)$/.exec(author)!;
  return { key: author, connection: m[1]!, profile: m[2]!, label: `${m[1]} (${m[2]})` };
};

const item = (o: Record<string, unknown> & { author?: string }) => ({
  revision: 'r_a',
  summary: 'Sharpen Tarek',
  state: 'applied',
  housekeeping: false,
  author: o.author ?? 'mcp:Claude desktop/writer',
  who: who(o.author ?? 'mcp:Claude desktop/writer'),
  tool: 'wiki_edit',
  workstream: { uid: 'ws_1', title: 'Duellists' },
  entities: [{ uid: 'e_tarek', name: 'Tarek Voss' }],
  moreEntities: 0,
  reverts: null,
  revertedBy: [],
  reviewed: null,
  appliedAt: NOW - 60_000,
  createdAt: NOW - 60_000,
  canRevert: true,
  openFindings: 0,
  ...o,
});

const ITEMS = [
  item({ revision: 'r_h1', summary: '', housekeeping: true, tool: 'wiki_edit' }),
  item({ revision: 'r_h2', summary: '', housekeeping: true }),
  item({}),
  item({ revision: 'r_b', summary: 'Tarek’s blade', entities: [{ uid: 'e_blade', name: 'Moonblade' }] }),
  item({
    revision: 'r_s',
    author: 'sweep',
    summary: 'Nightly: link two names',
    workstream: null,
    tool: 'wiki_edit',
  }),
  item({
    revision: 'r_c',
    author: 'mcp:ChatGPT/enrichment',
    summary: 'Dates for Tarek',
    workstream: null,
    revertedBy: ['r_rv'],
    reviewed: { at: NOW, via: 'revert' },
  }),
];

const list = (c: Call) => {
  const q = new URLSearchParams(c.query);
  const wiki = q.get('wiki') === 'live' ? 'live' : 'trial';
  const author = q.get('author');
  const entity = q.get('entity');
  let items = wiki === 'live' ? [item({ revision: 'r_live', summary: 'On the live wiki' })] : ITEMS;
  if (author) items = items.filter((i) => i.who.key === author);
  if (entity) items = items.filter((i) => i.entities.some((e) => e.uid === entity));
  const unreviewed = items.filter((i) => !i.reviewed);
  return {
    wiki,
    slug: wiki === 'trial' ? 'baisheng-trial' : 'baisheng',
    writable: wiki === 'trial' || q.get('mode') === 'primary',
    mode: 'shadow',
    total: items.length,
    offset: 0,
    counts: { unreviewed: unreviewed.length, matching: items.length, unreviewedMatching: unreviewed.length },
    markAll: { count: unreviewed.length, fingerprint: `fp-${unreviewed.length}` },
    facets: {
      authors: [
        { ...who('mcp:Claude desktop/writer'), count: 4 },
        { ...who('sweep'), count: 1 },
        { ...who('mcp:ChatGPT/enrichment'), count: 1 },
      ],
    },
    entity: entity ? { uid: entity, name: entity === 'e_blade' ? 'Moonblade' : entity } : null,
    items,
    openQuestions: 3,
    openFindings: 2,
  };
};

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
  'GET /wiki/review': list,
  'GET /wiki/review/r_a': {
    revision: 'r_a',
    prose: [
      {
        document: { uid: 'd_core', name: 'Character Core' },
        entity: { uid: 'e_tarek', name: 'Tarek Voss' },
        textChanges: [
          {
            page: 'Character Core',
            before: 'Tarek Voss is a duellist.',
            after: 'Tarek Voss was a duellist.',
            removed: { start: 11, end: 13 },
            added: { start: 11, end: 14 },
          },
        ],
        diff: {
          added: 1,
          removed: 1,
          hunks: [
            {
              beforeStart: 1,
              beforeLines: 1,
              afterStart: 1,
              afterLines: 1,
              lines: [
                { kind: 'del', text: 'Tarek Voss is a duellist.' },
                { kind: 'add', text: 'Tarek Voss was a duellist.' },
              ],
            },
          ],
        },
      },
    ],
    facts: [
      {
        fact: 'f_1',
        subject: { uid: 'e_tarek', name: 'Tarek Voss' },
        what: 'new',
        before: null,
        after: 'Tarek Voss was born in 5A 801.',
      },
    ],
    other: [],
    more: 0,
    findings: [],
  },
  'GET /wiki/revisions': (c: Call) => ({
    questions:
      new URLSearchParams(c.query).get('wiki') === 'live'
        ? []
        : [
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
          ],
  }),
  'GET /wiki/findings': { total: 0, findings: [] },
  'GET /wiki/revert-preview': (c: Call) => {
    const revs = new URLSearchParams(c.query).get('revisions')!.split(',');
    return {
      revisions: revs,
      ok: true,
      goesBack: ['in “Character Core” (b_1): Tarek Voss [-was-]{+is+} a duellist.'],
      more: 0,
      overlaps: revs.includes('r_b')
        ? [{ what: 'block b_9', why: 'a later edit changed it', later: ['r_later'] }]
        : [],
      dependents: [],
    };
  },
  'POST /wiki/review/mark': (c: Call) => ({
    marked: (c.body as { revisions: string[] }).revisions.length,
    message: `Marked ${(c.body as { revisions: string[] }).revisions.length} revisions reviewed.`,
  }),
  'POST /wiki/review/mark-all': { marked: 5, message: 'Marked 5 revisions reviewed.' },
  'POST /wiki/revisions/r_a/revert': {
    revision: 'r_new',
    message: 'Reverted r_a as r_new: 1 record put back.',
  },
  'POST /wiki/revisions/revert-together': {
    revision: 'r_new2',
    message: 'Reverted r_a, r_b together as r_new2: 2 records put back.',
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

const row = (uid: string) => document.querySelector<HTMLElement>(`[data-revision="${uid}"]`)!;

describe('Review, for the wiki (W4c.5)', () => {
  it('lists each revision with who, tool, summary and entities; grouped by workstream then connection; housekeeping collapsed', async () => {
    installApi(routes());
    renderApp('/ui/review');
    expect(await screen.findByRole('heading', { level: 1, name: 'Review' })).toBeInTheDocument();
    await screen.findByText('Sharpen Tarek');
    const a = within(row('r_a'));
    expect(a.getByTestId('who')).toHaveTextContent('Claude desktop (writer)');
    expect(a.getByText(/wiki_edit/)).toBeInTheDocument();
    expect(a.getByRole('button', { name: 'Tarek Voss' })).toBeInTheDocument();
    // Groups: Duellists · Claude desktop; No workstream · the nightly sweep; No workstream · ChatGPT.
    const groups = screen.getAllByRole('region').filter((r) => r.classList.contains('review-group'));
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual([
      'Duellists · Claude desktop',
      'No workstream · The nightly sweep',
      'No workstream · ChatGPT',
    ]);
    expect(within(row('r_s')).getByTestId('who')).toHaveTextContent('the nightly sweep');
    // A reverted revision shows as reverted.
    expect(within(row('r_c')).getByText('reverted')).toBeInTheDocument();
    expect(within(row('r_c')).getByText(/reverted by r_rv/)).toBeInTheDocument();
    const hk = screen.getByTestId('housekeeping-group');
    expect(hk).not.toHaveAttribute('open');
    expect(within(hk).getByText(/2 housekeeping revisions/)).toBeInTheDocument();
    // The open questions and findings, linked.
    expect(screen.getByTestId('open-questions')).toHaveTextContent('3 open questions');
    expect(screen.getByTestId('open-questions')).toHaveAttribute('href', '/ui/wiki-questions?wiki=trial');
    expect(screen.getByTestId('open-findings-count')).toHaveTextContent('2 open findings');
    expect(screen.getByTestId('trial-state')).toHaveTextContent('12 entities, 30 documents and 5 revisions');
  });

  it('opens a revision to its changes: prose as a word diff, facts as sentences', async () => {
    installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    await user.click(within(row('r_a')).getByRole('button', { name: 'Show the changes' }));
    const d = within(await screen.findByTestId('review-detail'));
    const words = d.getByRole('group', { name: 'Words that changed in Character Core' });
    expect(within(words).getByTestId('tc-del')).toHaveTextContent(/^is$/);
    expect(within(words).getByTestId('tc-ins')).toHaveTextContent(/^was$/);
    expect(d.getByTestId('fact-changes')).toHaveTextContent('new Tarek Voss: Tarek Voss was born in 5A 801.');
    expect(d.getByText('The whole diff')).toBeInTheDocument();
  });

  it('Mark reviewed on one, on a group, and Mark all reviewed with the fingerprint', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    await user.click(within(row('r_a')).getByRole('button', { name: 'Mark r_a reviewed' }));
    await waitFor(() => expect(api.find('POST', '/wiki/review/mark')).toHaveLength(1));
    expect(api.find('POST', '/wiki/review/mark')[0]!.body).toEqual({ revisions: ['r_a'] });
    expect(api.find('POST', '/wiki/review/mark')[0]!.query).toContain('wiki=trial');
    await user.click(screen.getByRole('button', { name: 'Mark reviewed: Duellists · Claude desktop' }));
    await waitFor(() => expect(api.find('POST', '/wiki/review/mark')).toHaveLength(2));
    expect(api.find('POST', '/wiki/review/mark')[1]!.body).toEqual({
      revisions: ['r_h1', 'r_h2', 'r_a', 'r_b'],
    });
    await user.click(screen.getByRole('button', { name: 'Mark all reviewed (5)' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Mark 5 revisions reviewed?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Mark all reviewed' }));
    await waitFor(() => expect(api.find('POST', '/wiki/review/mark-all')).toHaveLength(1));
    expect(api.find('POST', '/wiki/review/mark-all')[0]!.body).toEqual({
      filter: {},
      count: 5,
      fingerprint: 'fp-5',
      confirm: true,
    });
  });

  it('filters by author and by entity; the filter goes with Mark all reviewed', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    await user.selectOptions(screen.getByLabelText('Author'), 'sweep');
    await waitFor(() => expect(screen.queryByText('Sharpen Tarek')).not.toBeInTheDocument());
    expect(screen.getByText('Nightly: link two names')).toBeInTheDocument();
    expect(api.find('GET', '/wiki/review').at(-1)!.query).toContain('author=sweep');
    await user.selectOptions(screen.getByLabelText('Author'), '');
    await user.click(within(await waitFor(() => row('r_b'))).getByRole('button', { name: 'Moonblade' }));
    await waitFor(() => expect(screen.queryByText('Sharpen Tarek')).not.toBeInTheDocument());
    expect(screen.getByTestId('review-counts')).toHaveTextContent('touching Moonblade');
    expect(api.find('GET', '/wiki/review').at(-1)!.query).toContain('entity=e_blade');
    await user.click(screen.getByRole('button', { name: 'Mark all reviewed (1)' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Mark all reviewed' }),
    );
    await waitFor(() => expect(api.find('POST', '/wiki/review/mark-all')).toHaveLength(1));
    expect(api.find('POST', '/wiki/review/mark-all')[0]!.body).toMatchObject({
      filter: { entity: 'e_blade' },
    });
  });

  it('Revert shows its preview first, then reverts; the page says what it did', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    await user.click(within(row('r_a')).getByRole('button', { name: 'Revert r_a' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(api.find('GET', '/wiki/revert-preview')[0]!.query).toContain('revisions=r_a');
    const back = within(within(dialog).getByTestId('goes-back'));
    expect(back.getByText('is').tagName).toBe('INS');
    await user.click(within(dialog).getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(api.find('POST', '/wiki/revisions/r_a/revert')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent(
        'Reverted r_a as r_new: 1 record put back.',
      ),
    );
  });

  it('reverts several together, the preview naming what overlaps a later edit', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    await user.click(screen.getByRole('checkbox', { name: 'Choose r_a to revert together' }));
    await user.click(screen.getByRole('checkbox', { name: 'Choose r_b to revert together' }));
    expect(screen.getByTestId('picked')).toHaveTextContent('2 revisions chosen');
    await user.click(screen.getByRole('button', { name: 'Revert them together' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Revert 2 revisions together?')).toBeInTheDocument();
    expect(within(dialog).getByTestId('overlaps')).toHaveTextContent('block b_9: a later edit changed it');
    await user.click(within(dialog).getByRole('button', { name: 'Revert them together' }));
    await waitFor(() => expect(api.find('POST', '/wiki/revisions/revert-together')).toHaveLength(1));
    expect(api.find('POST', '/wiki/revisions/revert-together')[0]!.body).toEqual({
      revisions: ['r_a', 'r_b'],
    });
    await waitFor(() => expect(screen.queryByTestId('picked')).not.toBeInTheDocument());
  });

  it('a revert the preview refuses says why and sends nothing', async () => {
    const api = installApi(
      routes({
        'GET /wiki/revert-preview': {
          revisions: ['r_a'],
          ok: false,
          refused: 'r_a is already reverted.',
          goesBack: [],
          more: 0,
          overlaps: [],
          dependents: [],
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    await user.click(within(row('r_a')).getByRole('button', { name: 'Revert r_a' }));
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('r_a is already reverted.'),
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(api.find('POST', '/wiki/revisions/r_a/revert')).toHaveLength(0);
  });

  it('reloads on the dashboard’s wiki event', async () => {
    const api = installApi(routes());
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    const stream = await openStream();
    const before = api.find('GET', '/wiki/review').length;
    act(() => stream.emit('wiki', { wiki: 'baisheng-trial', change: 'applied', revision: 'r_new' }));
    await waitFor(() => expect(api.find('GET', '/wiki/review').length).toBeGreaterThan(before), {
      timeout: 3000,
    });
  });

  it('which wiki is in the address: the trial in shadow, the live wiki in primary, ?wiki= over both', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    const first = renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    expect(api.find('GET', '/wiki/review')[0]!.query).toContain('wiki=trial');
    // In shadow the live wiki is a shadow of LegendKeeper: Revert is refused there.
    await user.click(screen.getByRole('radio', { name: 'Live wiki' }));
    expect(await screen.findByText('On the live wiki')).toBeInTheDocument();
    expect(window.location.search).toBe('?wiki=live');
    expect(screen.getByTestId('live-note')).toHaveTextContent('only the import changes it');
    expect(within(row('r_live')).getByRole('button', { name: 'Revert r_live' })).toBeDisabled();
    first.unmount();

    installApi(routes());
    const second = renderApp('/ui/review', PRIMARY);
    expect(await screen.findByText('On the live wiki')).toBeInTheDocument();
    second.unmount();

    installApi(routes());
    renderApp('/ui/review?wiki=trial', PRIMARY);
    expect(await screen.findByText('Sharpen Tarek')).toBeInTheDocument();
  });

  it('the old Wiki review address goes to Review, its wiki kept', async () => {
    installApi(routes());
    renderApp('/ui/wiki-review?wiki=live');
    expect(await screen.findByText('On the live wiki')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/ui/review');
  });

  it('shows an overlap question with both versions and settles it', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    const q = within(await screen.findByLabelText('Question q_1'));
    expect(q.getByTestId('earlier')).toHaveTextContent('Tarek Voss is a duellist.');
    expect(q.getByTestId('now')).toHaveTextContent('Tarek Voss was a duellist, once.');
    await user.click(q.getByRole('button', { name: 'Put the earlier version back' }));
    await waitFor(() => expect(api.find('POST', '/wiki/questions/q_1/settle')).toHaveLength(1));
    expect(api.find('POST', '/wiki/questions/q_1/settle')[0]!.body).toEqual({ choice: 'put_back' });
  });

  it('clones the trial again and throws it away, asking first, with a clear result', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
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
  });

  it('the navigation: Review at the top with the wiki’s unreviewed count; the LegendKeeper review under LegendKeeper', async () => {
    installApi(routes());
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    const nav = screen.getByRole('navigation');
    const review = within(nav).getByRole('link', { name: /^Review/ });
    expect(review).toHaveAttribute('href', '/ui/review');
    await waitFor(() => expect(review).toHaveTextContent('5'));
    expect(nav.querySelector('a[href="/ui/lk-review"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/ui/wiki-review"]')).toBeNull();
  });
});
