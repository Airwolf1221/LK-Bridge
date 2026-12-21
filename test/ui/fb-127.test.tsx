// @vitest-environment jsdom
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { api, apiConfig } from '../../ui/src/api';
import { boot } from '../../ui/src/boot';
import { baseRoutes, installApi, lastSource, renderApp, useDom, type Call } from './helpers';

useDom();
const session = (build: string) =>
  Response.json({ csrfToken: 'token' }, { headers: { 'x-lkb-build': build } });

async function load() {
  document.head.insertAdjacentHTML('beforeend', '<meta name="lkb-build" content="old">');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(session('old')));
  await boot(document.createElement('div'), vi.fn());
}

afterEach(() => {
  document.querySelector('meta[name="lkb-build"]')?.remove();
  document.getElementById('dashboard-outdated')?.remove();
});

it.each(['submit', 'resync', 'hello'])(
  'FB-127 keeps the unfinished reason across a changed build on %s',
  async (event) => {
    await load();
    const calls = installApi({
      ...baseRoutes(),
      'GET /wiki/questions': (c: Call) => ({
        slug: 'baisheng',
        writable: true,
        total: c.query.includes('state=answered') ? 1 : 0,
        questions: c.query.includes('state=answered')
          ? [
              {
                question: 'q_port',
                text: 'Can ships anchor here in winter?',
                kind: 'open',
                items: [],
                state: 'answered',
                createdAt: Date.now(),
                answeredAt: Date.now(),
                answer: 'Yes.',
                carryOut: {
                  state: 'carried_out',
                  revisions: ['r_chart'],
                  decisionVersion: 'v1',
                  at: Date.now(),
                },
              },
            ]
          : [],
      }),
    });
    const user = userEvent.setup();
    renderApp('/ui/wiki-questions');
    await user.click(await screen.findByText('Set back'));
    const reason = screen.getByLabelText('Reason');
    await user.type(reason, 'Please check the harbour chart.');
    const original = window.fetch.bind(window);
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((url, init) =>
        typeof url === 'string' && url.endsWith('/session')
          ? Promise.resolve(session('new'))
          : original(url, init),
      ),
    );
    if (event !== 'submit') {
      act(() => lastSource().emit(event, { build: 'new' }));
      expect(document.getElementById('dashboard-outdated')).toHaveTextContent(/reload/i);
    }
    await user.click(screen.getByRole('button', { name: /back to carry out/ }));
    expect(calls.find('POST', /to-carry-out/)).toHaveLength(0);
    expect(document.getElementById('dashboard-outdated')).toHaveTextContent(/copy/i);
    expect(screen.getByLabelText('Reason')).toHaveValue('Please check the harbour chart.');
    expect(screen.getByLabelText('Live updates: Reload needed')).toBeInTheDocument();
  },
);

it('FB-127 sends the original build and CSRF on an unchanged build', async () => {
  await load();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(session('old'))
    .mockResolvedValueOnce(Response.json({ saved: true }));
  vi.stubGlobal('fetch', send);
  await expect(api.post('/change')).resolves.toEqual({ saved: true });
  expect(send.mock.calls[1]?.[1]?.headers).toMatchObject({
    'x-lkb-build': 'old',
    'x-csrf-token': apiConfig.csrfToken,
  });
  expect(document.getElementById('dashboard-outdated')).toBeNull();
});

it('FB-127 catches a deploy between page load and session start without mounting', async () => {
  document.head.insertAdjacentHTML('beforeend', '<meta name="lkb-build" content="old">');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(session('new')));
  const mount = vi.fn();
  await boot(document.createElement('div'), mount);
  expect(mount).not.toHaveBeenCalled();
  expect(document.getElementById('dashboard-outdated')).toHaveTextContent(/reload/i);
});

it('FB-127 latches the server refusal if the release changes after preflight', async () => {
  await load();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(session('old'))
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: 'DASHBOARD_OUTDATED' } },
        { status: 412, headers: { 'x-lkb-build': 'new' } },
      ),
    );
  vi.stubGlobal('fetch', send);
  await expect(api.put('/change')).rejects.toMatchObject({ code: 'DASHBOARD_OUTDATED' });
  await expect(api.delete('/change')).rejects.toMatchObject({ code: 'DASHBOARD_OUTDATED' });
  expect(send).toHaveBeenCalledTimes(2);
});
