// @vitest-environment jsdom
/**
 * W5b.3 (ADR 0144) in the dashboard: the Wiki Questions page shows whether each answer has been carried out (to carry
 * out; carried out, with links to its revisions; nothing to change, with the reason) and sets one back; Review's
 * Different events list shows an occasion as one line with its events.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();

const answered = (question: string, carryOut: Record<string, unknown>) => ({
  question,
  kind: 'open',
  text: `Question ${question}?`,
  items: [],
  state: 'answered',
  askedBy: 'mcp:Claude desktop/writer',
  createdAt: NOW - 600_000,
  answer: `Answer to ${question}.`,
  answeredAt: NOW - 300_000,
  carryOut,
});

const questions = [
  answered('q_1', { state: 'to_carry_out' }),
  answered('q_2', {
    state: 'carried_out',
    revisions: ['r_a', 'r_b'],
    decisionVersion: 'decision2',
    by: 'mcp:Claude Code/nightly',
    at: NOW - 60_000,
  }),
  answered('q_3', {
    state: 'nothing_to_change',
    decisionVersion: 'decision3',
    reason: 'Her page already says so.',
    by: 'mcp:Claude Code/nightly',
    at: NOW - 60_000,
  }),
];

const routes = () => ({
  ...baseRoutes(),
  'GET /wiki/questions': (c: Call) => {
    const answeredOnly = new URLSearchParams(c.query).get('state') === 'answered';
    return answeredOnly
      ? { slug: 'baisheng', writable: true, total: 3, questions }
      : { slug: 'baisheng', writable: true, total: 0, questions: [] };
  },
  'POST /wiki/questions/q_2/to-carry-out': {
    question: { ...questions[1], carryOut: { state: 'to_carry_out' } },
    message:
      'Set back to carry out: agents find q_2 in the queue again (wiki_open_questions state to_carry_out).',
  },
});

const item = (uid: string) => within(document.querySelector<HTMLElement>(`tr[data-question="${uid}"]`)!);

describe('the Wiki Questions page: answers carried out (W5b.3)', () => {
  it('FB-113 sends the reason and version, then shows a conflict and refreshes the row', async () => {
    const user = userEvent.setup();
    const original = routes();
    let changed = false;
    const api = installApi({
      ...original,
      'GET /wiki/questions': (c: Call) => {
        const page = original['GET /wiki/questions'](c);
        if (!changed || !page.questions.length) return page;
        return { ...page, questions: [answered('q_3', { state: 'to_carry_out' })], total: 1 };
      },
      'POST /wiki/questions/q_3/to-carry-out': () => {
        changed = true;
        return { status: 409, body: { error: { code: 'CONFLICT', message: 'The decision has changed.' } } };
      },
    });
    renderApp('/ui/wiki-questions');
    await screen.findByTestId('answered');
    await user.click(item('q_3').getByText('Set back'));
    const reason = item('q_3').getByLabelText('Reason');
    const submit = item('q_3').getByRole('button', { name: /back to carry out/ });
    expect(reason).toHaveAttribute('maxlength', '1000');
    await user.type(reason, '  ');
    expect(submit).toBeDisabled();
    await user.type(reason, 'Check the dates. ');
    await user.click(submit);
    await waitFor(() =>
      expect(screen.getByTestId('questions-status')).toHaveTextContent('The decision has changed.'),
    );
    expect(api.find('POST', '/wiki/questions/q_3/to-carry-out')[0]?.body).toEqual({
      reason: 'Check the dates.',
      decisionVersion: 'decision3',
    });
    await item('q_3').findByText('to carry out');
  });

  it('P-11 expands the warning to the original edit, grouped revert and overlap', async () => {
    const carryOut = {
      state: 'carried_out',
      revisions: ['r_a', 'r_b'],
      warning: '1 of 2 cited revisions later reverted',
      reverted: [{ revision: 'r_a', reverts: [{ revision: 'r_group', questions: ['q_overlap'] }] }],
    };
    installApi({
      ...routes(),
      'GET /wiki/questions': (c: Call) => ({
        slug: 'baisheng',
        writable: true,
        total: 1,
        questions: c.query.includes('state=answered') ? [answered('q_2', carryOut)] : [],
      }),
    });
    renderApp('/ui/wiki-questions');
    await userEvent.setup().click(await screen.findByText('1 of 2 cited revisions later reverted'));
    for (const id of ['r_a', 'r_group', 'q_overlap'])
      expect(item('q_2').getByRole('link', { name: id })).toHaveAttribute(
        'href',
        expect.stringContaining(id),
      );
    expect(item('q_2').getByText('Set back')).toBeInTheDocument();
  });

  it('shows each answer’s state, links its revisions, and sets one back', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByTestId('answered');
    const states = [...document.querySelectorAll<HTMLElement>('[data-testid="carry-out"]')].map(
      (e) => e.dataset.state,
    );
    expect(states).toEqual(['to_carry_out', 'carried_out', 'nothing_to_change']);
    expect(item('q_1').getByText('to carry out')).toBeInTheDocument();
    expect(item('q_1').queryByRole('button', { name: /back to carry out/ })).toBeNull();
    expect(item('q_2').getByText('carried out')).toBeInTheDocument();
    expect(item('q_2').getByRole('link', { name: 'r_a' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/review\?revision=r_a$/),
    );
    expect(item('q_2').getByRole('link', { name: 'r_b' })).toBeInTheDocument();
    expect(item('q_3').getByText('nothing to change')).toBeInTheDocument();
    expect(item('q_3').getByText(/Her page already says so/)).toBeInTheDocument();
    await user.click(item('q_2').getByText('Set back'));
    await user.type(item('q_2').getByLabelText('Reason'), 'Check the map.');
    await user.click(item('q_2').getByRole('button', { name: 'Set q_2 back to carry out' }));
    await waitFor(() => expect(api.find('POST', '/wiki/questions/q_2/to-carry-out')).toHaveLength(1));
    expect(api.find('POST', '/wiki/questions/q_2/to-carry-out')[0]?.body).toMatchObject({
      decisionVersion: 'decision2',
      reason: 'Check the map.',
    });
    await waitFor(() =>
      expect(screen.getByTestId('questions-status')).toHaveTextContent('in the queue again'),
    );
  });
});

describe('Review’s different events: an occasion as one line (W5b.3)', () => {
  it('lists the occasion with its events, and reopens it', async () => {
    const occasion = {
      finding: 'fi_7',
      kind: 'same_event',
      state: 'resolved',
      text: 'An occasion: 3 events on Jehet 13th, 4A 424 that share a participant…',
      entity: 'e_1',
      entityName: 'Fangyi is crowned',
      item: null,
      raisedBy: 'r_1',
      reason: 'different events: Fangyi’s coronation day, each pledge its own ceremony',
      different: { by: 'mcp:Claude Code/nightly', at: NOW - 60_000 },
      occasion: {
        events: [
          { uid: 'e_1', name: 'Fangyi is crowned', date: 'Jehet 13th, 4A 424', participants: ['Fangyi'] },
          {
            uid: 'e_2',
            name: 'The Lotus Guard swears fealty',
            date: 'Jehet 13th, 4A 424',
            participants: ['Fangyi'],
          },
          {
            uid: 'e_3',
            name: 'Envoys of Kurogane arrive',
            date: 'Jehet 13th, 4A 424',
            participants: ['Fangyi'],
          },
        ],
        pairs: 3,
        similar: [],
      },
      createdAt: NOW - 3_600_000,
    };
    const api = installApi({
      ...baseRoutes(),
      'GET /wiki/review': {
        slug: 'baisheng',
        writable: true,
        mode: 'primary',
        total: 0,
        offset: 0,
        counts: { unreviewed: 0, matching: 0, unreviewedMatching: 0 },
        markAll: { count: 0, fingerprint: 'fp' },
        facets: { authors: [] },
        entity: null,
        items: [],
        openQuestions: 0,
      },
      'GET /wiki/revisions': { questions: [] },
      'GET /wiki/findings': (c: Call) =>
        c.query.includes('different=1') ? { total: 1, findings: [occasion] } : { total: 0, findings: [] },
      'POST /wiki/findings/fi_7/reopen': {
        message: 'Reopened fi_7: the occasion’s 3 events are listed again.',
      },
    });
    const user = userEvent.setup();
    renderApp('/ui/review');
    const list = within(await screen.findByTestId('different-events'));
    expect(
      list.getByText(
        /An occasion of 3 events on Jehet 13th, 4A 424: “Fangyi is crowned”; “The Lotus Guard swears fealty”; “Envoys of Kurogane arrive”/,
      ),
    ).toBeInTheDocument();
    expect(document.querySelector('li[data-finding="fi_7"]')).toHaveAttribute('data-occasion', '3');
    await user.click(list.getByRole('button', { name: 'Reopen fi_7' }));
    await waitFor(() => expect(api.find('POST', '/wiki/findings/fi_7/reopen')).toHaveLength(1));
  });
});
