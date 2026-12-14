// @vitest-environment jsdom
/**
 * W3b (ADR 0114; W3 part 7f) on the Wiki review page: the live checks' open findings (the import's identity copies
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

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/trial': { available: true, exists: true, slug: 'baisheng-trial', path: '/x' },
  'GET /wiki/revisions': {
    wiki: 'trial',
    slug: 'baisheng-trial',
    writable: true,
    total: 2,
    offset: 0,
    questions: [],
    revisions: [
      {
        revision: 'r_a',
        author: 'mcp:Claude desktop/writer',
        summary: 'Soraya at court',
        state: 'applied',
        housekeeping: false,
        changes: ['b_1: {+Soraya Menkheti came to court.+}'],
        reverts: null,
        revertedBy: [],
        appliedAt: NOW,
        createdAt: NOW,
        findings: [finding({})],
        canRevert: true,
      },
      {
        revision: 'r_b',
        author: 'owner',
        summary: 'Tidy',
        state: 'verified',
        housekeeping: false,
        changes: ['b_2: [-x-]{+y+}'],
        reverts: null,
        revertedBy: [],
        appliedAt: NOW,
        createdAt: NOW,
        findings: [],
        canRevert: true,
      },
    ],
  },
  'GET /wiki/findings': { total: 2, findings: [finding({}), identity] },
  'POST /wiki/findings/fi_2/dismiss': {
    message: 'Dismissed fi_2 (“Menkheti at court, on purpose”): it will not be raised again.',
  },
});

describe('the Wiki review page’s findings (W3b)', () => {
  it('lists the open findings, the import’s included, and each revision’s under it; a verified one says so', async () => {
    installApi(routes());
    renderApp('/ui/wiki-review');
    const open = within(await screen.findByTestId('open-findings'));
    expect(open.getByText('identity copy')).toBeInTheDocument();
    expect(open.getByText(/gives Zayn al-Mulk’s Naming Culture/)).toBeInTheDocument();
    const a = within(document.querySelector<HTMLElement>('[data-revision="r_a"]')!);
    expect(a.getByText('prose against facts')).toBeInTheDocument();
    expect(a.getByRole('button', { name: 'Dismiss fi_1' })).toBeInTheDocument();
    const b = within(document.querySelector<HTMLElement>('[data-revision="r_b"]')!);
    expect(b.getByText('No findings: verified.')).toBeInTheDocument();
  });

  it('dismisses a finding with the owner’s reason, and says it will not be raised again', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-review');
    const open = within(await screen.findByTestId('open-findings'));
    await user.type(open.getByLabelText('Why dismiss fi_2'), 'Menkheti at court, on purpose');
    await user.click(open.getByRole('button', { name: 'Dismiss fi_2' }));
    await waitFor(() => expect(api.find('POST', '/wiki/findings/fi_2/dismiss')).toHaveLength(1));
    const call = api.find('POST', '/wiki/findings/fi_2/dismiss')[0]!;
    expect(call.body).toEqual({ reason: 'Menkheti at court, on purpose' });
    expect(call.query).toContain('wiki=trial');
    await waitFor(() =>
      expect(screen.getByTestId('wiki-status')).toHaveTextContent('it will not be raised again'),
    );
  });
});
