// @vitest-environment jsdom
/**
 * TOOL-6 (brief #339) in the dashboard: an answer an agent marked carried out by an edit elsewhere, with its reason,
 * says so on the Wiki Questions page, so that the owner can set it back; one carried out by a related edit does not.
 */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';
import type { Call } from './helpers';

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
  answered('q_1', {
    state: 'carried_out',
    revisions: ['r_a'],
    decisionVersion: 'd1',
    elsewhere: true,
    reason: 'Her birthplace is a new page.',
    by: 'mcp:Claude Code/nightly',
    at: NOW - 60_000,
  }),
  answered('q_2', {
    state: 'carried_out',
    revisions: ['r_b'],
    decisionVersion: 'd2',
    by: 'mcp:Claude Code/nightly',
    at: NOW - 60_000,
  }),
];
const item = (uid: string) => within(document.querySelector<HTMLElement>(`tr[data-question="${uid}"]`)!);

describe('the Wiki Questions page (TOOL-6)', () => {
  it('TOOL-6 an answer carried out by an edit elsewhere shows it, with the reason', async () => {
    installApi({
      ...baseRoutes(),
      'GET /wiki/questions': (c: Call) =>
        new URLSearchParams(c.query).get('state') === 'answered'
          ? { slug: 'baisheng', writable: true, total: 2, questions }
          : { slug: 'baisheng', writable: true, total: 0, questions: [] },
    });
    renderApp('/ui/wiki-questions');
    await screen.findByTestId('answered');
    expect(item('q_1').getByTestId('carry-out-elsewhere')).toHaveTextContent(/Cites an edit elsewhere/);
    expect(item('q_1').getByText('“Her birthplace is a new page.”')).toBeInTheDocument();
    expect(item('q_1').getByText('Set back')).toBeInTheDocument();
    expect(item('q_2').queryByTestId('carry-out-elsewhere')).toBeNull();
  });
});
