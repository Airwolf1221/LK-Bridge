// @vitest-environment jsdom
/**
 * I1.4 (ADR 0103, parts 11 and 12) on the dashboard: a clean-up proposal shows its one-sentence summary, its question
 * and context, and what goes as blocks (a heading as a heading, a list with its items, each cut as its block with what
 * goes struck through), never one run of text; a proposal made before falls back to its text. A question's sides carry
 * their labels and each passage's block, readable, with the context under the question.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

/** The element, once it is there. */
const found = (sel: string) =>
  waitFor(() => {
    const e = document.querySelector(sel);
    if (!e) throw new Error(`${sel} is not shown yet`);
    return e as HTMLElement;
  });
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

// The live case: the Saray Oratrice proposal (11 Dec) read as one paragraph of 1,400 characters.
const proposal = {
  id: 'cp_sar',
  page: { id: 'saray001', name: '[BSRC] Saray Oratrice' },
  flags: ['section'],
  headings: ['Author-facing notes'],
  cuts: [{ blockId: 'sb7', text: 'Originally the Oratrice stood in Qasr al-Nur.' }],
  removeBlocks: ['sh5', 'sb6', 'sl1'],
  removed:
    'Author-facing notes. The Oratrice was first drafted as a temple. Earlier drafts: a temple; a library.',
  accounting: { items: [] },
  reason: '',
  summary: 'Removes the author-facing notes on the Saray Oratrice.',
  question: 'Should the drafting note on its founding go to Design References?',
  context: 'The founding date it gives is already on the Polity Core.',
  removedBlocks: [
    { kind: 'heading', level: 2, text: 'Author-facing notes', blockId: 'sh5' },
    { kind: 'paragraph', text: 'The Oratrice was first drafted as a temple.', blockId: 'sb6' },
    {
      kind: 'list',
      ordered: false,
      blockId: 'sl1',
      items: [
        { blocks: [{ kind: 'paragraph', text: 'Earlier drafts: a temple' }] },
        { blocks: [{ kind: 'paragraph', text: 'a library' }] },
      ],
    },
    { kind: 'other', label: 'a table', blockId: 'st1' },
    {
      kind: 'cut',
      blockId: 'sb7',
      before: 'The Oratrice sings at dawn. Originally the Oratrice stood in Qasr al-Nur.',
      removed: 'Originally the Oratrice stood in Qasr al-Nur.',
      after: 'The Oratrice sings at dawn.',
    },
  ],
  state: 'open',
  agent: 'cleaner',
  createdAt: iso(NOW - 5000),
};
const legacyProposal = {
  ...proposal,
  id: 'cp_old',
  summary: undefined,
  question: undefined,
  context: undefined,
  reason: 'Design history.',
  removedBlocks: undefined,
  removed: 'Earlier versions. Originally the battle was set in 3A 12.',
};
const cleanupRoutes = (proposals: unknown[]) => ({
  ...baseRoutes(),
  'GET /cleanup/proposals': { proposals },
  'GET /cleanup/pages': {
    pages: [],
    total: 0,
    scannedAt: iso(NOW),
    rule: 'Current canon states what is true now.',
  },
  'GET /cleanup/edits': { edits: [] },
});

describe('a clean-up proposal, readable (I1.4)', () => {
  it('shows the summary, question and context, and what goes block by block', async () => {
    installApi(cleanupRoutes([proposal]));
    renderApp('/ui/cleanup');
    const p = await found('[data-proposal="cp_sar"]');
    expect(within(p).getByText(proposal.summary)).toBeInTheDocument();
    expect(p).toHaveTextContent(`Question: ${proposal.question}`);
    expect(within(p).getByText(proposal.context)).toBeInTheDocument();
    const blocks = within(p).getByLabelText('What it removes');
    expect(within(blocks).getByRole('heading', { name: 'Author-facing notes' })).toBeInTheDocument();
    expect(within(blocks).getByText('The Oratrice was first drafted as a temple.').tagName).toBe('P');
    const items = within(within(blocks).getByRole('list')).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['Earlier drafts: a temple', 'a library']);
    expect(blocks).toHaveTextContent('[a table]');
    const cut = blocks.querySelector('[data-cut="sb7"]') as HTMLElement;
    expect(cut.querySelector('del')).toHaveTextContent('Originally the Oratrice stood in Qasr al-Nur.');
    expect(cut).toHaveTextContent('Leaves: The Oratrice sings at dawn.');
  });

  it('a proposal made before I1.4 still shows its reason and its text', async () => {
    installApi(cleanupRoutes([legacyProposal]));
    renderApp('/ui/cleanup');
    const p = await found('[data-proposal="cp_old"]');
    expect(within(p).getByText('Design history.')).toBeInTheDocument();
    expect(p.querySelector('blockquote')).toHaveTextContent('Originally the battle was set in 3A 12.');
    expect(within(p).queryByLabelText('What it removes')).toBeNull();
  });
});

// The live case: Harun's title, asked as a paragraph that listed both sides in the question.
const passage = (id: string, side: string, text: string) => ({
  role: 'side',
  passageId: id,
  page: { id: `${id}pg`, name: `[BSRC] ${side}` },
  lifecycle: 'Authoritative',
  excerpt: text,
  side,
  blocks: [{ kind: 'paragraph', text, blockId: `${id}b` }],
});
const question = {
  key: 'ir:ir_q',
  source: 'agent',
  kind: 'report',
  subject: 'Harun',
  subjectKey: 'page:harncor1',
  state: 'open',
  summary: 'title: Caliph or Sultan?',
  code: null,
  findingId: null,
  reportId: 'ir_q',
  authority: null,
  reasoning: null,
  agent: 'sweeper',
  decision: null,
  fix: null,
  createdAt: iso(NOW),
  reportKind: 'question',
  basis: null,
  question: 'Which title did Harun hold in 3A 900?',
  context: 'The Polity Reference dates the Sultanate from 3A 912.',
  passages: [
    passage('psa', 'Caliph of the Sands', 'In 3A 900 Harun ruled as Caliph of the Sands.'),
    passage('psb', 'Sultan', 'Sultan Harun received the envoys in 3A 900.'),
  ],
};

describe('a question, readable (I1.4)', () => {
  it('shows its context, each side under its label, and each side’s passage as its block', async () => {
    installApi({
      ...baseRoutes(),
      'GET /inconsistencies': {
        items: [question],
        total: 1,
        counts: { open: 1, fixing: 0, rule: 0, agent: 1 },
        subjects: [{ key: 'page:harncor1', name: 'Harun' }],
        rule: 'Fix edits the losing passage.',
      },
      'GET /inconsistencies/declarations': { declarations: [] },
    });
    renderApp('/ui/inconsistencies');
    const card = await found('[data-item="ir:ir_q"]');
    expect(within(card).getByTestId('question')).toHaveTextContent(question.question);
    expect(within(card).getByTestId('context')).toHaveTextContent(question.context);
    const sides = within(card).getByTestId('sides');
    expect(within(sides).getByRole('heading', { name: 'Caliph of the Sands' })).toBeInTheDocument();
    expect(within(sides).getByRole('heading', { name: 'Sultan' })).toBeInTheDocument();
    const a = sides.querySelector('[data-side="Caliph of the Sands"]') as HTMLElement;
    const blocks = within(a).getByLabelText('[BSRC] Caliph of the Sands: the passage');
    expect(within(blocks).getByText('In 3A 900 Harun ruled as Caliph of the Sands.').tagName).toBe('P');
    expect(screen.queryByText('One side')).toBeNull();
  });
});
