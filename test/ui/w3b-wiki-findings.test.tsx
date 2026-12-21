// @vitest-environment jsdom
/**
 * W3b (ADR 0114; W3 part 7f) on Review (the Wiki review page until W4c.5): the live checks' open findings (the import's identity copies
 * among them) and each revision's own, each with Dismiss and an optional reason; the page says how it ended.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();

const finding = (o: Record<string, unknown>) => ({
  finding: 'fi_1',
  kind: 'prose',
  state: 'open',
  text: '“Soraya Menkheti came to court.” calls Soraya bint al-Noor Menkheti, but Soraya bint al-Noor’s naming culture is Khayali (f_1).',
  entity: 'e_1',
  entityName: 'Soraya bint al-Noor',
  item: { kind: 'block', uid: 'b_1' },
  raisedBy: 'r_a',
  createdAt: NOW,
  ...o,
});

const identity = finding({
  finding: 'fi_2',
  kind: 'identity_copy',
  text: 'The relationship page “[BSRC] Soraya bint al-Noor & Zayn al-Mulk - Relationship” gives Zayn al-Mulk’s Naming Culture as “Soraya and Zayn Menkheti”, but Zayn al-Mulk’s own is “Khayali”.',
  entity: 'e_2',
  entityName: 'Zayn al-Mulk',
  item: null,
  raisedBy: null,
});

const item = (o: Record<string, unknown>) => ({
  revision: 'r_a',
  summary: 'Soraya at court',
  state: 'applied',
  housekeeping: false,
  author: 'mcp:Claude desktop/writer',
  who: {
    key: 'mcp:Claude desktop/writer',
    connection: 'Claude desktop',
    profile: 'writer',
    label: 'Claude desktop (writer)',
  },
  tool: 'wiki_edit',
  workstream: null,
  entities: [],
  moreEntities: 0,
  reverts: null,
  revertedBy: [],
  reviewed: null,
  appliedAt: NOW,
  createdAt: NOW,
  canRevert: true,
  openFindings: 1,
  ...o,
});

// W4c.5 (ADR 0126): the page is Review now; a revision's own findings are under its changes.
const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/revisions': { questions: [] },
  'GET /wiki/review': {
    slug: 'baisheng',
    writable: true,
    mode: 'primary',
    total: 2,
    offset: 0,
    counts: { unreviewed: 1, matching: 2, unreviewedMatching: 1 },
    markAll: { count: 1, fingerprint: 'fp' },
    facets: { authors: [] },
    entity: null,
    items: [
      item({}),
      item({
        revision: 'r_b',
        summary: 'Tidy',
        state: 'verified',
        author: 'owner',
        who: { key: 'owner', connection: 'You', profile: null, label: 'you' },
        reviewed: { at: NOW, via: 'own' },
        openFindings: 0,
      }),
    ],
    openQuestions: 0,
    openFindings: 2,
  },
  'GET /wiki/review/r_a': {
    revision: 'r_a',
    prose: [],
    facts: [],
    other: ['b_1: {+Soraya Menkheti came to court.+}'],
    more: 0,
    findings: [finding({})],
  },
  'GET /wiki/review/r_b': {
    revision: 'r_b',
    prose: [],
    facts: [],
    other: ['b_1: {+Soraya Menkheti came to court.+}'],
    more: 0,
    findings: [],
  },
  'GET /wiki/findings': { total: 2, findings: [finding({}), identity] },
  'POST /wiki/findings/fi_2/dismiss': {
    message: 'Dismissed fi_2 (“Menkheti at court, on purpose”): it will not be raised again.',
  },
});

describe('the Wiki review page’s findings (W3b)', () => {
  it('inspects and approves one versioned source reference, then revokes it with a reason', async () => {
    const passage = {
      document: 'd_1',
      block: 'b_1',
      phrase: 'System mechanics',
      sentence:
        'This source does not define universal logistics doctrine, new military institutions, ranks, units or System mechanics.',
    };
    const inspect = '/wiki/findings/fi_1/source-boundaries';
    const approvals = '/wiki/source-boundary-approvals';
    const revoke = `${approvals}/1/revoke`;
    const api = installApi({
      ...routes(),
      'GET /wiki/findings': { total: 1, findings: [finding({ designHistory: true })] },
      [`GET ${inspect}`]: { passages: [{ ...passage, version: 'inspected' }] },
      [`POST ${inspect}`]: { message: 'Approved the exact reference.' },
      [`GET ${approvals}`]: {
        approvals: [
          { ...passage, id: 1, active: true, approvedBy: 'owner', approvedAt: NOW, reason: 'Explicit scope' },
        ],
      },
      [`POST ${revoke}`]: { message: 'Revoked the approval.' },
    });
    const user = userEvent.setup();
    renderApp('/ui/review');
    await user.click(await screen.findByRole('button', { name: 'Inspect source references' }));
    expect(await screen.findByText(passage.sentence)).toBeInTheDocument();
    const approve = screen.getByRole('button', { name: 'Approve this source reference' });
    expect(approve).toBeDisabled();
    await user.type(screen.getByLabelText('Approval reason'), 'Explicit scope');
    await user.click(approve);
    await waitFor(() =>
      expect(api.find('POST', inspect)[0]?.body).toEqual({ version: 'inspected', reason: 'Explicit scope' }),
    );
    await user.click(screen.getByRole('button', { name: 'View source-boundary approvals' }));
    await user.click(await screen.findByRole('button', { name: 'Review revocation' }));
    await user.type(screen.getByLabelText('Revocation reason'), 'Reconsidered');
    await user.click(screen.getByRole('button', { name: 'Revoke approval' }));
    await waitFor(() => expect(api.find('POST', revoke)[0]?.body).toEqual({ reason: 'Reconsidered' }));
  });

  it('lists the open findings, the import’s included, and each revision’s under its changes', async () => {
    installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    const open = within(await screen.findByTestId('open-findings'));
    expect(open.getByText('identity copy')).toBeInTheDocument();
    expect(open.getByText(/gives Zayn al-Mulk’s Naming Culture/)).toBeInTheDocument();
    const a = within(document.querySelector<HTMLElement>('[data-revision="r_a"]')!);
    expect(a.getByText('1 open finding')).toBeInTheDocument();
    await user.click(a.getByRole('button', { name: 'Show the changes' }));
    expect(await a.findByText('prose against facts')).toBeInTheDocument();
    expect(a.getByRole('button', { name: 'Dismiss fi_1' })).toBeInTheDocument();
    const b = within(document.querySelector<HTMLElement>('[data-revision="r_b"]')!);
    expect(b.getByText('yours')).toBeInTheDocument();
    await user.click(b.getByRole('button', { name: 'Show the changes' }));
    expect(await b.findByText('No findings.')).toBeInTheDocument();
  });

  it('dismisses a finding with the owner’s reason, and says it will not be raised again', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/review');
    const open = within(await screen.findByTestId('open-findings'));
    await user.type(open.getByLabelText('Why dismiss fi_2'), 'Menkheti at court, on purpose');
    await user.click(open.getByRole('button', { name: 'Dismiss fi_2' }));
    await waitFor(() => expect(api.find('POST', '/wiki/findings/fi_2/dismiss')).toHaveLength(1));
    const call = api.find('POST', '/wiki/findings/fi_2/dismiss')[0]!;
    expect(call.body).toEqual({ reason: 'Menkheti at court, on purpose' });
    expect(call.query).not.toContain('wiki=');
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('it will not be raised again'),
    );
  });
});

// W5b.2 (ADR 0141): the pairs of events agents resolved as different, each with Reopen.
describe('Review’s different events (W5b.2)', () => {
  const pair = finding({
    finding: 'fi_9',
    kind: 'same_event',
    state: 'resolved',
    text: '“Kumiko loses the ability to create new divinities” (1A 25) and “Kumiko loses the ability to create divinities” (Highsun 4th, 1A 25) may be one event.',
    item: null,
    reason: 'different events: the curse, then the treaty that confirmed it',
    different: { by: 'mcp:Claude desktop/writer', at: NOW - 3_600_000 },
  });
  const withPair = () => ({
    ...routes(),
    'GET /wiki/findings': (c: { query: string }) =>
      c.query.includes('different=1')
        ? { total: 1, findings: [pair] }
        : { total: 1, findings: [finding({})] },
    'POST /wiki/findings/fi_9/reopen': {
      message: 'Reopened fi_9: the two events are listed again as likely one.',
    },
  });

  it('lists each with its reason and who said so, and reopens it', async () => {
    const api = installApi(withPair());
    const user = userEvent.setup();
    renderApp('/ui/review');
    const list = within(await screen.findByTestId('different-events'));
    expect(screen.getByRole('heading', { name: 'Different events' })).toBeInTheDocument();
    expect(list.getByText(/may be one event/)).toBeInTheDocument();
    expect(
      list.getByText(/“different events: the curse, then the treaty that confirmed it”/),
    ).toBeInTheDocument();
    expect(list.getByText(/mcp:Claude desktop\/writer/)).toBeInTheDocument();
    // Only the pairs: the open finding is not listed here.
    expect(list.queryByText(/came to court/)).not.toBeInTheDocument();
    await user.click(list.getByRole('button', { name: 'Reopen fi_9' }));
    await waitFor(() => expect(api.find('POST', '/wiki/findings/fi_9/reopen')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('listed again as likely one'),
    );
  });

  it('shows no such list when there is none', async () => {
    installApi(routes());
    renderApp('/ui/review');
    await screen.findByTestId('open-findings');
    expect(screen.queryByTestId('different-events')).not.toBeInTheDocument();
  });
});
