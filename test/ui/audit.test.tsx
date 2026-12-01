// @vitest-environment jsdom
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { baseRoutes, installApi, navLink, renderApp, useDom, type Call } from './helpers';

useDom();

const row = (id: number, action: string, target: string) => ({
  id,
  at: Date.UTC(2026, 11, 1, 10, 0),
  actor: 'owner',
  action,
  target,
});

it('opens the read-only audit log from Monitoring and pages through its four columns', async () => {
  const api = installApi({
    ...baseRoutes(),
    'GET /audit': ({ query }: Call) =>
      new URLSearchParams(query).get('beforeId') === '20'
        ? { entries: [row(19, 'settings.config', 'Older setting')], nextBeforeId: null }
        : { entries: [row(20, 'read_document.reveal', 'Hidden document')], nextBeforeId: 20 },
  });
  renderApp('/ui');
  const user = userEvent.setup();
  await user.click(await navLink(user, 'Audit log'));
  expect(await screen.findByRole('heading', { name: 'Audit log' })).toBeInTheDocument();
  const table = await screen.findByRole('table', { name: 'Audit entries' });
  expect(
    within(table)
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent),
  ).toEqual(['Time', 'Actor', 'Action', 'Target']);
  expect(
    within(table).getByRole('row', { name: /owner read_document.reveal Hidden document/ }),
  ).toBeInTheDocument();
  expect(within(table).getByRole('time')).toHaveAttribute('datetime', '2026-12-01T10:00:00.000Z');
  expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();

  await user.click(screen.getByRole('button', { name: 'Next page' }));
  expect(await screen.findByText('Older setting')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Previous page' }));
  expect(await screen.findByText('Hidden document')).toBeInTheDocument();
  expect(api.calls.filter((call) => call.path === '/audit').map((call) => call.method)).toEqual([
    'GET',
    'GET',
    'GET',
  ]);
});

it('applies an action filter from the first page and shows the empty state', async () => {
  const api = installApi({
    ...baseRoutes(),
    'GET /audit': ({ query }: Call) => {
      const params = new URLSearchParams(query);
      if (params.has('action')) return { entries: [], nextBeforeId: null };
      if (params.has('beforeId'))
        return { entries: [row(19, 'settings.config', 'Older setting')], nextBeforeId: null };
      return { entries: [row(20, 'read_document.reveal', 'Hidden document')], nextBeforeId: 20 };
    },
  });
  renderApp('/ui/audit');
  await screen.findByText('Hidden document');
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByText('Older setting');
  await user.type(screen.getByRole('textbox', { name: 'Action' }), 'settings.reset');
  await user.click(screen.getByRole('button', { name: 'Filter' }));
  expect(await screen.findByText('No audit entries found.')).toBeInTheDocument();
  const query = new URLSearchParams(api.find('GET', '/audit').at(-1)?.query);
  expect(query.get('action')).toBe('settings.reset');
  expect(query.has('beforeId')).toBe(false);
});
