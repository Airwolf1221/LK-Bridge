// @vitest-environment jsdom
/**
 * W3b (ADR 0114; W3 part 9) on the Wiki Questions page: every kind of question, a side picked in one click or an answer
 * in the owner's words, made a ruling when the owner says so; answers listed; the wiki read-only while a shadow. W4f
 * (ADR 0135): one wiki, no choice of wiki; the heading is "Wiki Questions".
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Call } from './helpers';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const NOW = Date.now();

const asked = {
  question: 'q_1',
  kind: 'open',
  text: 'Was Soraya born Rangawan or Khayali?',
  sides: ['Rangawan', 'Khayali'],
  context: 'Her biography says Rangawan; the relationship page says Khayali.',
  items: ['e_1', 'e_deleted', 'b_unknown'],
  records: [
    { uid: 'e_1', name: 'Soraya', deleted: 0 },
    { uid: 'e_deleted', name: 'Old court', deleted: 1 },
  ],
  state: 'open',
  askedBy: 'mcp:Claude desktop/writer',
  createdAt: NOW - 60_000,
};
const overlap = {
  question: 'q_2',
  kind: 'revert_overlap',
  text: 'Reverting r_a would undo a change to block b_1 that a later edit has also changed. Which should stand?',
  items: ['b_1'],
  state: 'open',
  askedBy: 'owner',
  createdAt: NOW - 30_000,
};
const done = {
  question: 'q_0',
  kind: 'open',
  text: 'Is Tarek the elder?',
  items: [],
  state: 'answered',
  askedBy: 'mcp:Claude desktop/writer',
  createdAt: NOW - 600_000,
  answer: 'Yes, by four years.',
  answeredAt: NOW - 300_000,
  ruling: 'ru_1',
};

const routes = (writable = true) => ({
  ...baseRoutes(),
  'GET /wiki/questions': (c: Call) => {
    const q = new URLSearchParams(c.query);
    const answered = q.get('state') === 'answered';
    return {
      slug: 'baisheng',
      writable,
      total: answered ? 1 : 2,
      questions: answered ? [done] : [asked, overlap],
    };
  },
  'POST /wiki/questions/q_1/answer': {
    revision: 'r_q',
    ruling: 'ru_2',
    message: 'Answered q_1 (r_q); your words are now ruling ru_2. Agents see both with wiki_open_questions.',
  },
  'POST /wiki/questions/q_2/answer': {
    revision: 'r_q2',
    message: 'Answered q_2 (r_q2). Agents see your answer with wiki_open_questions.',
  },
});

const card = (uid: string) => within(document.querySelector<HTMLElement>(`article[data-question="${uid}"]`)!);

describe('the Wiki Questions page', () => {
  it('P-01 shows named evidence on each open question with its kind, sides, context and who asked; and the answers with their rulings', async () => {
    installApi(routes());
    renderApp('/ui/wiki-questions');
    expect(await screen.findByRole('heading', { level: 1, name: 'Wiki Questions' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Which wiki' })).toBeNull();
    await screen.findByText('Was Soraya born Rangawan or Khayali?');
    const q1 = card('q_1');
    expect(q1.getByRole('link', { name: 'Soraya' })).toHaveAttribute('href', '/ui/w/e_1');
    expect(q1.getByText(/Old court .deleted./).closest('a')).toBeNull();
    // DASH-11: an item no record names is said in words; its id, with the question's, waits behind Details.
    expect(q1.getByText(/An item not found/)).toBeVisible();
    const details = q1.getByTestId('id-details');
    expect(within(details).getByText('b_unknown')).not.toBeVisible();
    expect(within(details).getByText('q_1')).not.toBeVisible();
    await userEvent.click(within(details).getByText('Details'));
    expect(within(details).getByText('b_unknown')).toBeVisible();
    expect(within(details).getByRole('button', { name: 'Copy b_unknown' })).toBeInTheDocument();
    expect(q1.getByText('asked')).toBeInTheDocument();
    expect(q1.getByTestId('context')).toHaveTextContent('Her biography says Rangawan');
    expect(q1.getByRole('button', { name: 'This side is right: Khayali' })).toBeInTheDocument();
    expect(q1.getByText(/asked by Claude desktop \(writer\)/)).toBeInTheDocument();
    expect(card('q_2').getByText('revert overlap')).toBeInTheDocument();
    const answered = within(screen.getByTestId('answered'));
    expect(answered.getByText('“Yes, by four years.”')).toBeInTheDocument();
    expect(answered.getByText('ruling ru_1')).toBeInTheDocument();
  });

  it('answers in the owner’s words and makes it a ruling; a side is one click', async () => {
    const api = installApi(routes());
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByText('Was Soraya born Rangawan or Khayali?');
    const q1 = card('q_1');
    await user.type(q1.getByLabelText('Or in your own words'), 'Rangawan by birth.');
    await user.click(q1.getByRole('checkbox'));
    await user.type(q1.getByLabelText('What the ruling decides (a line)'), 'Soraya was born Rangawan');
    await user.click(q1.getByRole('button', { name: 'Answer q_1' }));
    await waitFor(() => expect(api.find('POST', '/wiki/questions/q_1/answer')).toHaveLength(1));
    expect(api.find('POST', '/wiki/questions/q_1/answer')[0]!.body).toEqual({
      answer: 'Rangawan by birth.',
      ruling: { summary: 'Soraya was born Rangawan' },
    });
    await waitFor(() =>
      expect(screen.getByTestId('questions-status')).toHaveTextContent('your words are now ruling ru_2'),
    );
  });

  it('W4c.6: a question about an unresolved point says so; W5a (FB-020): the answer settles the point only when the owner ticks it', async () => {
    const about = {
      question: 'q_3',
      kind: 'open',
      text: 'What was Tarek’s mother called?',
      items: ['e_2'],
      state: 'open',
      askedBy: 'mcp:Claude desktop/writer',
      createdAt: NOW - 10_000,
      point: { uid: 'u_1', text: 'His mother’s name.', state: 'open' },
    };
    const api = installApi({
      ...routes(),
      'GET /wiki/questions': (c: Call) => {
        const answered = new URLSearchParams(c.query).get('state') === 'answered';
        return {
          slug: 'baisheng',
          writable: true,
          total: answered ? 0 : 1,
          questions: answered ? [] : [about],
        };
      },
      'POST /wiki/questions/q_3/answer': { revision: 'r_q3', message: 'Answered q_3 (r_q3).' },
    });
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await screen.findByText('What was Tarek’s mother called?');
    const q3 = card('q_3');
    expect(q3.getByTestId('about-point')).toHaveTextContent(
      'About what is not established: “His mother’s name.”',
    );
    // DASH-11: the point's id waits behind Details.
    expect(q3.getByTestId('about-point')).not.toHaveTextContent('u_1');
    expect(within(q3.getByTestId('id-details')).getByText('u_1')).toBeInTheDocument();
    const settles = q3.getByRole('checkbox', { name: /My answer settles all of this point/ });
    expect(settles).not.toBeChecked();
    expect(settles.closest('label')).toHaveTextContent('“His mother’s name.”');
    await user.click(settles);
    await user.type(q3.getByLabelText('Your answer'), 'Sabra.');
    await user.click(q3.getByRole('button', { name: 'Answer q_3' }));
    await waitFor(() => expect(api.find('POST', '/wiki/questions/q_3/answer')).toHaveLength(1));
    expect(api.find('POST', '/wiki/questions/q_3/answer')[0]!.body).toEqual({
      answer: 'Sabra.',
      settles: true,
    });
  });

  it('while the wiki is a shadow, questions are shown but not answered', async () => {
    const api = installApi(routes(false));
    renderApp('/ui/wiki-questions');
    await screen.findByText('Was Soraya born Rangawan or Khayali?');
    expect(api.find('GET', '/wiki/questions').every((c) => !c.query.includes('wiki='))).toBe(true);
    expect(await screen.findByTestId('questions-live-note')).toHaveTextContent('once the wiki is primary');
    expect(card('q_1').getByRole('button', { name: 'This side is right: Rangawan' })).toBeDisabled();
  });
});
