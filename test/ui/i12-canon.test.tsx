// @vitest-environment jsdom
/**
 * I1.2 (ADR 0097) on the dashboard: an agent's report shows its decided side first, its kind and basis, the sums warning
 * and a failed fix's error; Flip, Answer (a question) and Sweep first; the Legacy dates view (bulk accept, reject); the
 * Clean-up page under Quality (accept, edit and accept, reject, bulk accept by heading, the direct edits with Revert).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, navLink, renderApp, useDom } from './helpers';

useDom();

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

const report = {
  key: 'ir:ir_9',
  source: 'agent',
  kind: 'report',
  subject: 'Aurelia',
  subjectKey: 'page:aurelia1',
  state: 'open',
  summary: 'strength: the legions number 48,000 here and 24,000 there.',
  code: null,
  findingId: null,
  reportId: 'ir_9',
  authority: { id: 'aurcore1', name: '[BSRC] Aurelia - Polity Core' },
  passages: [
    {
      role: 'authority',
      passageId: 'ps_core',
      page: { id: 'aurcore1', name: '[BSRC] Aurelia - Polity Core' },
      lifecycle: 'Authoritative',
      excerpt: 'Aurelia fields 48,000 legionaries.',
      changedAt: iso(NOW - 86_400_000),
    },
    {
      role: 'stale',
      passageId: 'ps_war',
      page: { id: 'aurwar01', name: '[BSRC] The Salt War' },
      lifecycle: 'Authoritative',
      excerpt: 'Aurelia fielded 24,000 legionaries.',
      correction: 'Aurelia fielded 48,000 legionaries.',
    },
  ],
  reasoning: 'The core page is newer.',
  agent: 'nightly-sweeper',
  decision: null,
  fix: 'fix',
  createdAt: iso(NOW - 30_000),
  reportKind: 'stale',
  basis: 'newer',
  question: null,
  flipped: false,
  sums: '48,000 = 2 × 24,000: one side may count a total the other counts in parts.',
  fixError: 'VERSION_CONFLICT: the page changed.',
};
const question = {
  ...report,
  key: 'ir:ir_10',
  reportId: 'ir_10',
  summary: 'title: Caliph or Sultan?',
  reportKind: 'question',
  basis: null,
  question: 'Is Harun Caliph or Sultan in 3A 900?',
  fix: null,
  sums: undefined,
  fixError: null,
  passages: [
    { ...report.passages[0], role: 'side', excerpt: 'Harun, Caliph of the Sands.' },
    { ...report.passages[1], role: 'side', excerpt: 'Sultan Harun.' },
  ],
};
const listOf = (items: unknown[]) => ({
  items,
  total: items.length,
  counts: { open: items.length, fixing: 0, rule: 0, agent: items.length },
  subjects: [{ key: 'page:aurelia1', name: 'Aurelia' }],
  rule: 'Fix edits the losing passage.',
});
const legacy = {
  key: 'ld_1',
  page: { id: 'shuelat1', name: '[BSRC] Shuelat' },
  passageId: 'ps_sh',
  excerpt: 'Shuelat was founded in 1E 13,519.',
  expression: '1E 13,519',
  kind: 'claim',
  conversion: { converted: '2A 61,481' },
  canon: { result: 'mismatch', canon: '2A 68,111', where: 'sidebar' },
  suggestion: 'Shuelat was founded in 2A 61,481.',
  corrected: null,
  state: 'open',
};
const legacy2 = {
  ...legacy,
  key: 'ld_2',
  excerpt: 'The pact held from 1E 160.',
  expression: '1E 160',
  conversion: { converted: '2A 74,840' },
  canon: { result: 'match', canon: 'Highsun 3rd, 2A 74,840', where: 'sentence' },
  suggestion: 'The pact held from 2A 74,840.',
};

const routes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(),
  'GET /inconsistencies': listOf([report, question]),
  'GET /inconsistencies/declarations': {
    declarations: [
      {
        id: 'rd_7',
        subject: 'Purandukht Mithra',
        identityPageId: 'pura0001',
        authorityPageIds: ['pura0001'],
        terms: ['Khshathra'],
        replacementTerm: 'Mithra',
        explanation: '',
        aliases: [],
        note: '',
        active: true,
        updatedAt: iso(NOW),
        origin: 'agent',
        createdBy: 'nightly-sweeper',
      },
    ],
    rule: 'A retired description.',
  },
  'GET /legacy-dates': {
    dates: [legacy, legacy2],
    scannedAt: iso(NOW),
    rule: 'Legacy era dates.',
    eraMap: [],
  },
  ...over,
});
const card = (key: string) => document.querySelector(`[data-item="${key}"]`) as HTMLElement;

describe('the Inconsistencies page (I1.2)', () => {
  it('shows the decided side first, its basis, the sums warning, the failed fix and the agent’s declaration', async () => {
    installApi(routes());
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(report.key)).toBeTruthy());
    const r = card(report.key);
    expect(within(r).getByText('Decided side')).toBeInTheDocument();
    expect(within(r).getByText('Losing side (Fix edits it)')).toBeInTheDocument();
    expect(within(r).getByText('decided: the newer passage')).toBeInTheDocument();
    expect(within(r).getByTestId('sums')).toHaveTextContent('48,000 = 2 × 24,000');
    expect(within(r).getByTestId('fix-error')).toHaveTextContent('VERSION_CONFLICT');
    expect(within(r).getByText(/^written /)).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Retired descriptions' });
    expect(table).toHaveTextContent('declared by nightly-sweeper');
    expect(within(table).getByRole('button', { name: 'Disable' })).toBeInTheDocument();
  });

  it('Flip and Sweep first', async () => {
    const api = installApi(
      routes({
        'POST /inconsistencies/flip': { item: report },
        'POST /inconsistencies/prioritise': { prioritised: [] },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(report.key)).toBeTruthy());
    await user.click(within(card(report.key)).getByRole('button', { name: 'Flip' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/flip')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/flip')[0]!.body).toEqual({ key: report.key });
    await user.click(within(card(report.key)).getByRole('button', { name: 'Sweep first' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/prioritise')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/prioritise')[0]!.body).toMatchObject({
      subjects: ['page:aurelia1'],
    });
  });

  it('a question has no Fix or Flip until the owner answers it', async () => {
    const api = installApi(routes({ 'POST /inconsistencies/answer': { item: question } }));
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(question.key)).toBeTruthy());
    const q = card(question.key);
    expect(within(q).getByTestId('question')).toHaveTextContent('Is Harun Caliph or Sultan in 3A 900?');
    expect(within(q).queryByRole('button', { name: 'Fix…' })).toBeNull();
    expect(within(q).queryByRole('button', { name: 'Flip' })).toBeNull();
    // I1.3 (ADR 0102): each side has its own "This side is right"; the side's passages come pre-ticked.
    expect(within(q).queryByText('The authority page.')).toBeNull();
    const war = q.querySelector('[data-side="ps_war"]') as HTMLElement;
    expect(war).toHaveTextContent('Sultan Harun.');
    await user.click(within(war).getByRole('button', { name: 'This side is right…' }));
    expect(within(q).getByRole('checkbox', { name: /Sultan Harun/ })).toBeChecked();
    expect(within(q).getByRole('checkbox', { name: /Caliph of the Sands/ })).not.toBeChecked();
    await user.click(within(q).getByRole('button', { name: 'This side is right' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/answer')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/answer')[0]!.body).toEqual({
      key: question.key,
      kind: 'side',
      decided: ['ps_war'],
    });
  });

  it('I1.3: a question answered "Both stand" or "Something else" in the owner’s words', async () => {
    const api = installApi(routes({ 'POST /inconsistencies/answer': { item: question } }));
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(question.key)).toBeTruthy());
    const q = card(question.key);
    await user.click(within(q).getByRole('button', { name: 'Both stand: not a conflict…' }));
    await user.type(within(q).getByLabelText(/Note/), 'Two offices in two places.');
    await user.click(within(q).getByRole('button', { name: 'Both stand: not a conflict' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/answer')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/answer')[0]!.body).toEqual({
      key: question.key,
      kind: 'both',
      note: 'Two offices in two places.',
    });
    await user.click(within(q).getByRole('button', { name: 'Something else…' }));
    await user.type(within(q).getByLabelText(/What is right/), 'He was Caliph until 3A 905, then Sultan.');
    await user.click(within(q).getByRole('button', { name: 'Send my answer' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/answer')).toHaveLength(2));
    expect(api.find('POST', '/inconsistencies/answer')[1]!.body).toEqual({
      key: question.key,
      kind: 'other',
      text: 'He was Caliph until 3A 905, then Sultan.',
    });
  });

  it('I1.3: an answered question awaits corrections, each losing passage with its own Fix and Edit and apply', async () => {
    const answered = {
      ...question,
      key: 'ir:ir_11',
      reportId: 'ir_11',
      state: 'answered',
      fix: 'fix',
      answer: { kind: 'side', side: ['ps_core'], note: 'The withdrawal stands.', at: '2026-12-11T10:00:00Z' },
      passages: [
        { ...report.passages[0], role: 'authority', excerpt: 'The episode was withdrawn.' },
        {
          ...report.passages[1],
          passageId: 'ps_l1',
          role: 'stale',
          page: { id: 'p1', name: 'Mehrana' },
          blockId: 'b1',
          documentId: 'd1',
          excerpt: 'Mehrana’s MSO crisis shook the court.',
          correctionState: 'pending',
        },
        {
          ...report.passages[1],
          passageId: 'ps_l2',
          role: 'stale',
          page: { id: 'p2', name: 'Nahla' },
          blockId: 'b2',
          documentId: 'd2',
          excerpt: 'Nahla’s MSO support saved her.',
          correction: 'Nahla stood by Mehrana.',
          correctionBy: 'nightly-sweeper',
          correctionState: 'pending',
        },
        {
          ...report.passages[1],
          passageId: 'ps_l3',
          role: 'stale',
          page: { id: 'p3', name: 'Court' },
          excerpt: 'The MSO crisis was settled.',
          correctionState: 'corrected',
        },
      ],
    };
    const api = installApi(
      routes({
        'GET /inconsistencies': listOf([answered]),
        'POST /inconsistencies/draft': {
          draft: {
            pageId: 'p2',
            pageName: 'Nahla',
            documentId: 'd2',
            reason: '',
            blocks: [
              {
                blockId: 'b2',
                markdown: 'Nahla’s MSO support saved her.',
                suggested: 'Nahla stood by Mehrana.',
              },
            ],
          },
        },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(answered.key)).toBeTruthy());
    const a = card(answered.key);
    expect(within(a).getByText('answered: awaiting corrections')).toBeInTheDocument();
    expect(within(a).getByTestId('answer')).toHaveTextContent('This side is right: The withdrawal stands.');
    expect(within(a).getByTestId('answer')).toHaveTextContent('Awaiting corrections: 2 of 3');
    const l2 = a.querySelector('[data-losing="ps_l2"]') as HTMLElement;
    expect(l2).toHaveTextContent('correction by nightly-sweeper');
    expect(l2).toHaveTextContent('Suggested: “Nahla stood by Mehrana.”');
    const l3 = a.querySelector('[data-losing="ps_l3"]') as HTMLElement;
    expect(l3).toHaveTextContent('corrected');
    expect(within(l3).queryByRole('button', { name: 'Fix…' })).toBeNull();
    // Never a Fix without a correction to write: each pending passage has its own.
    expect(within(a).getAllByRole('button', { name: 'Fix…' })).toHaveLength(2);
    await user.click(within(l2).getByRole('button', { name: 'Edit and apply…' }));
    await waitFor(() => expect(api.find('POST', '/inconsistencies/draft')).toHaveLength(1));
    expect(api.find('POST', '/inconsistencies/draft')[0]!.body).toMatchObject({
      key: answered.key,
      passageId: 'ps_l2',
    });
    expect(await within(a).findByTestId('edit-and-apply')).toBeInTheDocument();
  });

  it('the Legacy dates view: conversions beside the canon, bulk accept and reject', async () => {
    const api = installApi(
      routes({
        'POST /legacy-dates/bulk-accept': { accepted: [], refused: [] },
        'POST /legacy-dates/reject': { date: legacy },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/inconsistencies');
    await waitFor(() => expect(card(report.key)).toBeTruthy());
    await user.selectOptions(screen.getByLabelText('Show'), 'legacy');
    const one = await waitFor(() => document.querySelector('[data-legacy="ld_1"]') as HTMLElement);
    expect(one).toHaveTextContent('1E 13,519 → 2A 61,481');
    expect(one).toHaveTextContent('“2A 68,111”');
    expect(within(one).getByText('differs')).toBeInTheDocument();
    const two = document.querySelector('[data-legacy="ld_2"]') as HTMLElement;
    expect(within(two).getByText('matches')).toBeInTheDocument();
    await user.click(within(one).getByRole('checkbox'));
    await user.click(within(two).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Accept selected (2)' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.find('POST', '/legacy-dates/bulk-accept')).toHaveLength(1));
    expect(api.find('POST', '/legacy-dates/bulk-accept')[0]!.body).toEqual({
      keys: ['ld_1', 'ld_2'],
      confirm: true,
    });
    await user.click(within(one).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.find('POST', '/legacy-dates/reject')).toHaveLength(1));
  });
});

const proposal = {
  id: 'cp_1',
  page: { id: 'dhuqar01', name: '[BSRC] Battle of Dhu-Qar' },
  flags: ['section', 'no archive copy'],
  headings: ['Earlier versions'],
  cuts: [{ blockId: 'b4', text: 'Originally the battle was set in 3A 12.' }],
  removeBlocks: ['h3', 'b5'],
  removed: 'Earlier versions. Originally the battle was set in 3A 12.',
  accounting: { items: [{ kind: 'date', text: '3A 12', as: 'superseded', verified: true }] },
  reason: 'Design history.',
  state: 'open',
  agent: 'cleaner',
  createdAt: iso(NOW - 5000),
};
const cleanupRoutes = (over: Record<string, unknown> = {}) => ({
  ...baseRoutes(),
  'GET /cleanup/proposals': { proposals: [proposal] },
  'GET /cleanup/pages': {
    pages: [{ page: proposal.page, score: 140, findings: 3, sections: 1, openProposals: 1 }],
    total: 1,
    scannedAt: iso(NOW),
    rule: 'Current canon states what is true now.',
  },
  'GET /cleanup/edits': {
    edits: [
      {
        id: 'ce_1',
        page: proposal.page,
        removed: 'formerly a Caliphate',
        words: 3,
        jobId: 'job_5',
        state: 'done',
        agent: 'cleaner',
        createdAt: iso(NOW),
      },
    ],
  },
  ...over,
});

describe('the Clean-up page (I1.2)', () => {
  it('is in the Quality group; a proposal shows its flags and accounting; accept, edit and accept, reject', async () => {
    const api = installApi(
      cleanupRoutes({
        'POST /cleanup/proposals/cp_1/accept': { jobId: 'job_9', proposal: 'cp_1', state: 'applying' },
        'POST /cleanup/proposals/cp_1/reject': { proposal },
      }),
    );
    const user = userEvent.setup();
    renderApp('/ui/overview');
    await user.click(await navLink(user, 'Clean-up'));
    expect(await screen.findByRole('heading', { name: 'Current-canon clean-up' })).toBeInTheDocument();
    const p = await waitFor(() => document.querySelector('[data-proposal="cp_1"]') as HTMLElement);
    expect(within(p).getByText('removes a section')).toBeInTheDocument();
    expect(within(p).getByText('no archive copy')).toBeInTheDocument();
    expect(within(p).getByRole('table', { name: 'What it loses' })).toHaveTextContent('superseded');
    await user.click(within(p).getByRole('button', { name: 'Edit…' }));
    await user.click(within(p).getByRole('checkbox', { name: /Originally the battle/ }));
    await user.click(within(p).getByRole('button', { name: 'Accept the rest…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('no copy');
    await user.click(within(dialog).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(api.find('POST', '/cleanup/proposals/cp_1/accept')).toHaveLength(1));
    expect(api.find('POST', '/cleanup/proposals/cp_1/accept')[0]!.body).toEqual({
      confirm: true,
      keep: ['Originally the battle was set in 3A 12.'],
    });
    await user.type(within(p).getByLabelText('Rejection note'), 'Keep it for now.');
    await user.click(within(p).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.find('POST', '/cleanup/proposals/cp_1/reject')).toHaveLength(1));
    expect(api.find('POST', '/cleanup/proposals/cp_1/reject')[0]!.body).toEqual({ note: 'Keep it for now.' });
  });

  it('bulk accepts by heading pattern; the direct edits carry Revert', async () => {
    const api = installApi(cleanupRoutes({ 'POST /cleanup/bulk-accept': { accepted: [], refused: [] } }));
    const user = userEvent.setup();
    renderApp('/ui/cleanup');
    await waitFor(() => expect(document.querySelector('[data-proposal="cp_1"]')).toBeTruthy());
    await user.type(screen.getByLabelText('Heading pattern'), 'Earlier versions');
    await user.click(screen.getByRole('button', { name: 'Bulk accept…' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Accept them' }),
    );
    await waitFor(() => expect(api.find('POST', '/cleanup/bulk-accept')).toHaveLength(1));
    expect(api.find('POST', '/cleanup/bulk-accept')[0]!.body).toEqual({
      pattern: 'Earlier versions',
      confirm: true,
    });
    await user.click(screen.getByRole('tab', { name: 'Direct edits' }));
    const row = await waitFor(() => document.querySelector('[data-edit="ce_1"]') as HTMLElement);
    expect(row).toHaveTextContent('formerly a Caliphate');
    expect(within(row).getByRole('button', { name: /Revert/ })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Pages' }));
    expect(await screen.findByRole('table', { name: 'Pages by design-history score' })).toHaveTextContent(
      '140',
    );
  });
});
