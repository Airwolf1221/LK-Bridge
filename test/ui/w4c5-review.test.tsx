// @vitest-environment jsdom
/**
 * W4c.5 (ADR 0126): Review, for the wiki. Every revision newest first with its author (connection and profile; the
 * nightly sweep its own), tool, summary and entities; each opens to its changes (prose as word diffs, facts as
 * sentences); grouped by workstream then connection, each group with Mark reviewed; housekeeping grouped and collapsed;
 * filters (Unreviewed / Reviewed / All, author, entity); Mark all reviewed confirmed with the set's fingerprint; Revert
 * with a preview first, of one or several together; the page reloads on the `wiki` event. W3a's overlap questions stay
 * (ADR 0113). W4f (ADR 0135): one wiki, no choice of wiki, no trial card.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Call } from './helpers';
import { baseRoutes, installApi, openStream, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();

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

const list = (c: Call, o: { shadow?: boolean } = {}) => {
  const q = new URLSearchParams(c.query);
  const author = q.get('author');
  const entity = q.get('entity');
  let items = o.shadow ? [item({ revision: 'r_live', summary: 'On the shadow wiki' })] : ITEMS;
  if (author) items = items.filter((i) => i.who.key === author);
  if (entity) items = items.filter((i) => i.entities.some((e) => e.uid === entity));
  const unreviewed = items.filter((i) => !i.reviewed);
  return {
    slug: 'baisheng',
    writable: !o.shadow,
    mode: o.shadow ? 'shadow' : 'primary',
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
      new URLSearchParams(c.query).get('shadow') === '1'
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
    expect(screen.getByTestId('open-questions')).toHaveAttribute('href', '/ui/wiki-questions');
    expect(screen.getByTestId('open-findings-count')).toHaveTextContent('2 open findings');
    // W4f (ADR 0135): no trial card, and no choice of wiki.
    expect(screen.queryByTestId('trial-state')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Which wiki' })).toBeNull();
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
    expect(api.find('POST', '/wiki/review/mark')[0]!.query).not.toContain('wiki=');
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
    act(() => stream.emit('wiki', { wiki: 'baisheng', change: 'applied', revision: 'r_new' }));
    await waitFor(() => expect(api.find('GET', '/wiki/review').length).toBeGreaterThan(before), {
      timeout: 3000,
    });
  });

  it('W4f: one wiki, never chosen in the address; a shadow wiki is listed but not reverted', async () => {
    const api = installApi(routes({ 'GET /wiki/review': (c: Call) => list(c, { shadow: true }) }));
    renderApp('/ui/review?wiki=trial');
    expect(await screen.findByText('On the shadow wiki')).toBeInTheDocument();
    expect(api.find('GET', '/wiki/review').every((c) => !c.query.includes('wiki='))).toBe(true);
    expect(screen.getByTestId('live-note')).toHaveTextContent('only the import changes it');
    expect(within(row('r_live')).getByRole('button', { name: 'Revert r_live' })).toBeDisabled();
  });

  it('the old Wiki review address goes to Review', async () => {
    installApi(routes());
    renderApp('/ui/wiki-review');
    expect(await screen.findByText('Sharpen Tarek')).toBeInTheDocument();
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

  it('WRITE-4 put back sends the version shown, and a passage edited while the question was open is refused with its words now', async () => {
    const now = 'The fort stood by the bay.';
    const api = installApi(
      routes({
        'GET /wiki/revisions': {
          questions: [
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
              nowVersion: 'v_shown',
            },
          ],
        },
        'POST /wiki/questions/q_1/settle': {
          status: 409,
          body: {
            error: {
              code: 'CONFLICT',
              message: `The passage b_1 has changed since it was shown, so the earlier version was not put back. It now reads: ${now}`,
            },
          },
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/review');
    const q = within(await screen.findByLabelText('Question q_1'));
    await user.click(q.getByRole('button', { name: 'Put the earlier version back' }));
    await waitFor(() => expect(api.find('POST', '/wiki/questions/q_1/settle')).toHaveLength(1));
    expect(api.find('POST', '/wiki/questions/q_1/settle')[0]!.body).toEqual({
      choice: 'put_back',
      seen: 'v_shown',
    });
    expect(await screen.findByText(new RegExp(`It now reads: ${now}`))).toBeInTheDocument();
  });

  it('the navigation: Review at the top with the wiki’s unreviewed count; the LegendKeeper review gone (W7a.2)', async () => {
    installApi(routes());
    renderApp('/ui/review');
    await screen.findByText('Sharpen Tarek');
    const nav = screen.getByRole('navigation');
    const review = within(nav).getByRole('link', { name: /^Review/ });
    expect(review).toHaveAttribute('href', '/ui/review');
    await waitFor(() => expect(review).toHaveTextContent('5'));
    expect(nav.querySelector('a[href="/ui/lk-review"]')).toBeNull();
    expect(nav.querySelector('a[href="/ui/wiki-review"]')).toBeNull();
  });
});

it('P-13 adds the remaining changes under the same document with a jump to facts', async () => {
  const detail = routes()['GET /wiki/review/r_a'];
  installApi(
    routes({
      'GET /wiki/review/r_a': (c: Call) =>
        new URLSearchParams(c.query).get('offset') === '400'
          ? detail
          : { ...detail, more: 2, nextOffset: 400, facts: [] },
    }),
  );
  renderApp('/ui/review');
  await screen.findByText('Sharpen Tarek');
  await userEvent.click(within(row('r_a')).getByRole('button', { name: 'Show the changes' }));
  await userEvent.click(await screen.findByText('Show remaining 2'));
  const view = within(screen.getByTestId('review-detail'));
  expect(await view.findByText('Jump to facts')).toHaveAttribute(
    'href',
    '#' + view.getByTestId('fact-changes').id,
  );
  expect(view.getAllByRole('heading', { name: /Character Core/ })).toHaveLength(1);
  expect(view.getAllByTestId('text-change')).toHaveLength(2);
});

it('P-02 pages both findings lists independently, filters by kind and steps back after dismissal', async () => {
  let total = 51;
  const api = installApi(
    routes({
      'GET /wiki/findings': (c: Call) => {
        const q = new URLSearchParams(c.query),
          diff = q.has('different'),
          offset = Number(q.get('offset'));
        const n = diff ? 51 : total;
        return {
          total: n,
          findings:
            offset >= n
              ? []
              : [
                  {
                    finding: 'fi_' + (diff ? 'd' : 'o') + offset,
                    kind: 'prose',
                    state: diff ? 'resolved' : 'open',
                    text: (diff ? 'Different ' : 'Open ') + (offset + 1),
                    createdAt: NOW,
                    ...(diff ? { different: { by: 'Agent', at: NOW } } : {}),
                  },
                ],
        };
      },
      'POST /wiki/findings/fi_o50/dismiss': () => {
        total = 50;
        return { message: 'Dismissed' };
      },
    }),
  );
  renderApp('/ui/review');
  await screen.findByText('Open 1');
  const next = (label: string) =>
    userEvent.click(within(screen.getByRole('group', { name: label + ' pages' })).getByText('Next'));
  await next('Open findings');
  await screen.findByText('Open 51');
  await next('Different events');
  await screen.findByText(/Different 51/);
  expect(screen.getByText('Open 51')).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss fi_o50' }));
  await screen.findByText('Open 1');
  expect(screen.getByText(/Different 51/)).toBeVisible();
  await userEvent.selectOptions(screen.getByLabelText('Finding kind'), 'prose');
  await waitFor(() => expect(api.find('GET', '/wiki/findings').at(-1)?.query).toContain('kind=prose'));
});

it('DASH-6 Review shows a same-sentence fact once with what changed, a note’s difference, and the links that moved', async () => {
  const detail = routes()['GET /wiki/review/r_a'];
  installApi(
    routes({
      'GET /wiki/review/r_a': {
        ...detail,
        prose: [
          {
            document: { uid: 'd_core', name: 'Character Core' },
            entity: { uid: 'e_tarek', name: 'Tarek Voss' },
            textChanges: [],
            diff: null,
            links: ['“the captain” now links to Kael Dorn (was Tarek Voss)'],
          },
        ],
        facts: [
          {
            fact: 'f_1',
            subject: { uid: 'e_b', name: 'Battle of the Reed Ford' },
            what: 'changed',
            before: 'Battle of the Reed Ford’s participant was Tarek Voss.',
            after: 'Battle of the Reed Ford’s participant is Tarek Voss.',
            same: true,
            note: 'From the [-chronicle-]{+annals+} of the ford.',
            fields: ['note', 'sources: added f_2'],
          },
        ],
      },
    }),
  );
  renderApp('/ui/review');
  await screen.findByText('Sharpen Tarek');
  await userEvent.click(within(row('r_a')).getByRole('button', { name: 'Show the changes' }));
  const d = within(await screen.findByTestId('review-detail'));
  expect(d.getByTestId('link-changes')).toHaveTextContent(
    '“the captain” now links to Kael Dorn (was Tarek Voss)',
  );
  expect(d.queryByText(/No change of words/)).toBeNull();
  const facts = d.getByTestId('fact-changes');
  expect(facts).not.toHaveTextContent('participant was Tarek Voss');
  expect(facts.querySelector('del:not([data-testid="fact-note"] del)')).toBeNull();
  expect(within(facts).getByTestId('fact-fields')).toHaveTextContent('Changed: note; sources: added f_2');
  const note = within(facts).getByTestId('fact-note');
  expect(note.querySelector('del')).toHaveTextContent('chronicle');
  expect(note.querySelector('ins')).toHaveTextContent('annals');
});

it('DASH-6 a passage with no change of words or links says formatting or order only', async () => {
  const detail = routes()['GET /wiki/review/r_a'];
  installApi(
    routes({
      'GET /wiki/review/r_a': {
        ...detail,
        prose: [{ ...detail.prose[0]!, textChanges: [], diff: null, links: [] }],
      },
    }),
  );
  renderApp('/ui/review');
  await screen.findByText('Sharpen Tarek');
  await userEvent.click(within(row('r_a')).getByRole('button', { name: 'Show the changes' }));
  const d = within(await screen.findByTestId('review-detail'));
  expect(d.getByText('No change of words (formatting or order only).')).toBeInTheDocument();
});
