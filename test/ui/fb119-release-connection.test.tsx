// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, useDom } from './helpers';

useDom();

const hold = (n: number, connection: string, type = 'character') => ({
  reservation: String(n).padStart(64, 'a'),
  kind: 'page',
  changed: null,
  entity: 'e_' + n,
  name: 'Page ' + n,
  type,
  connection,
  expires: Date.UTC(2027, 0, 1),
  deleted: 0,
});

function routes() {
  return installApi({
    ...baseRoutes(),
    'GET /wiki/enrichment': {
      rows: [],
      writable: true,
      holds: [hold(1, 'Muse'), hold(2, 'Muse', 'place'), hold(3, 'Muse'), hold(4, 'ChatGPT')],
    },
    'POST /wiki/enrichment': { released: 3, connection: 'Muse' },
  });
}

it('FB-119 confirms Release all with the connection and count, and cancelling releases nothing', async () => {
  const api = routes();
  const user = userEvent.setup();
  renderApp('/ui/enrichment');
  const muse = await screen.findByRole('region', { name: 'Handouts of Muse' });
  expect(within(muse).getByRole('heading', { name: 'Muse (3)' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'ChatGPT (1)' })).toBeTruthy();
  expect(within(muse).getAllByRole('button', { name: 'Release' })).toHaveLength(3);
  await user.click(within(muse).getByRole('button', { name: 'Release all (3)' }));
  let dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent("Release all of Muse's handouts?");
  expect(dialog).toHaveTextContent('End all 3 reservations held by Muse?');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.find('POST', '/wiki/enrichment')).toHaveLength(0);

  await user.click(within(muse).getByRole('button', { name: 'Release all (3)' }));
  dialog = screen.getByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Release 3' }));
  await waitFor(() => expect(api.find('POST', '/wiki/enrichment')).toHaveLength(1));
  expect(api.find('POST', '/wiki/enrichment')[0]!.body).toEqual({
    action: 'release_connection',
    connection: 'Muse',
  });
});

it("FB-119 releases only the chosen type of a connection's handouts", async () => {
  const api = routes();
  const user = userEvent.setup();
  renderApp('/ui/enrichment');
  const muse = await screen.findByRole('region', { name: 'Handouts of Muse' });
  await user.selectOptions(within(muse).getByLabelText('Type to release for Muse'), 'place');
  await user.click(within(muse).getByRole('button', { name: 'Release all (1)' }));
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('End the 1 reservation of type place held by Muse?');
  await user.click(within(dialog).getByRole('button', { name: 'Release 1' }));
  await waitFor(() => expect(api.find('POST', '/wiki/enrichment')).toHaveLength(1));
  expect(api.find('POST', '/wiki/enrichment')[0]!.body).toEqual({
    action: 'release_connection',
    connection: 'Muse',
    type: 'place',
  });
  expect(screen.queryByLabelText('Type to release for ChatGPT')).toBeNull();
});
