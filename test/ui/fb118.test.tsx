// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { type Call, baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

it('FB-118 links the exact tab and standalone document on open and answered cards', async () => {
  installApi({
    ...baseRoutes(),
    'GET /wiki/questions': ({ query }: Call) => {
      const answered = new URLSearchParams(query).get('state') === 'answered';
      const state = answered ? 'answered' : 'open';
      return {
        slug: 'demo',
        writable: true,
        total: 1,
        questions: [
          {
            question: 'q_' + state,
            kind: 'open',
            state,
            text: answered ? 'Who kept the keys?' : 'When did River take office?',
            createdAt: Date.now(),
            askedBy: null,
            ...(answered ? { answer: 'River.', answeredAt: Date.now() } : {}),
            items: ['d_log', 'd_index', 'd_old', 'd_missing', 'b_note'],
            records: [
              { uid: 'e_river', name: 'River', type: 'character', deleted: 0 },
              {
                uid: 'd_log',
                document: 1,
                name: 'River › Log',
                owner: 'e_river',
                type: 'entity',
                deleted: 0,
              },
              { uid: 'd_index', document: 1, name: 'Index', type: 'guide', deleted: 0 },
              {
                uid: 'd_old',
                document: 1,
                name: 'River › Notes',
                owner: 'e_river',
                type: 'entity',
                deleted: 1,
              },
            ],
            passages: [{ uid: 'b_note', text: 'River kept the keys.' }],
          },
        ],
      };
    },
  });
  renderApp('/ui/wiki-questions');
  expect(await screen.findAllByText('River › Log')).toHaveLength(2);
  for (const [label, path] of [
    ['River › Log', 'e_river/d_log'],
    ['Index', 'doc/d_index'],
    ['River', 'e_river'],
  ] as const) {
    const links = screen.getAllByRole('link', { name: label });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/ui/w/' + path);
  }
  expect(screen.getAllByText(/River › Notes.*deleted/)).toHaveLength(2);
  expect(screen.queryByRole('link', { name: /Notes/ })).toBeNull();
  expect(screen.getAllByText(/Document unavailable.*d_missing/)).toHaveLength(2);
  expect(screen.getAllByText(/River kept the keys/)).toHaveLength(2);
  expect(screen.queryByText(/d_log/)).toBeNull();
});
