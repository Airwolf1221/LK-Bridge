// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { api, apiConfig, inflightPaths } from '../../ui/src/api';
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

it.each([
  'submit',
  'resync',
  'hello',
  'pending version change',
  'pending removal',
  'pending evidence rehome',
  'two-page controls',
])('FB-127 keeps the unfinished reason across a changed build on %s', async (event) => {
  await load();
  let changed = false;
  const evidence = event === 'pending evidence rehome';
  const calls = installApi({
    ...baseRoutes(),
    'GET /wiki/questions': (c: Call) => ({
      slug: 'baisheng',
      writable: true,
      total: c.query.includes('state=answered') ? (event === 'two-page controls' ? 51 : 1) : 0,
      questions: c.query.includes('state=answered')
        ? [
            {
              question: 'q_port',
              text: 'Can ships anchor here in winter?',
              kind: 'open',
              items: evidence ? ['d_log'] : [],
              ...(evidence
                ? {
                    records: [
                      {
                        document: 1,
                        uid: 'd_log',
                        deleted: 0,
                        owner: changed ? 'e_brook' : 'e_river',
                        name: changed ? 'Brook › Log' : 'River › Log',
                      },
                    ],
                  }
                : {}),
              state: 'answered',
              createdAt: Date.now(),
              answeredAt: Date.now(),
              answer: 'Yes.',
              carryOut: {
                state: 'carried_out',
                revisions: ['r_chart'],
                decisionVersion: changed ? 'v2' : 'v1',
                at: Date.now(),
              },
            },
          ]
        : [],
    }),
  });
  const user = userEvent.setup();
  renderApp('/ui/wiki-questions');
  const pager = within(await screen.findByRole('navigation', { name: 'answered questions' }));
  if (event === 'two-page controls') {
    await user.click(pager.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(
        calls
          .find('GET', '/wiki/questions')
          .some((c) => c.query.includes('state=answered') && c.query.includes('offset=50')),
      ).toBe(true),
    );
    await waitFor(() => expect(inflightPaths().some((p) => p.includes('state=answered'))).toBe(false));
  }
  await user.click(await screen.findByText('Set back'));
  const reason = screen.getByLabelText('Reason');
  await user.type(reason, 'Please check the harbour chart.');
  changed = true;
  const original = window.fetch.bind(window);
  // A live refresh can already be on the wire when the tab learns of the deploy.
  const pending = event.startsWith('pending');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let refreshes = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (url, init) => {
      if (typeof url === 'string' && url.endsWith('/session')) return session('new');
      const response = await original(url, init);
      if (typeof url !== 'string' || !url.includes('/wiki/questions?state=answered')) return response;
      refreshes++;
      if (pending) await gate;
      if (event === 'pending removal') return Response.json({ writable: true, total: 0, questions: [] });
      return response;
    }),
  );
  if (pending) {
    act(() =>
      lastSource().emit(
        'wiki',
        evidence
          ? { wiki: 'baisheng', change: 'applied', scope: { tabs: ['d_log'] } }
          : { change: 'question' },
      ),
    );
    await waitFor(() => expect(refreshes).toBe(1));
    if (evidence) {
      expect(screen.getByRole('link', { name: 'River › Log' })).toHaveAttribute(
        'href',
        '/ui/w/e_river/d_log',
      );
      act(() =>
        lastSource().emit('wiki', {
          wiki: 'baisheng',
          change: 'applied',
          scope: { renamed: ['e_brook'] },
        }),
      );
    }
  } else if (event !== 'submit') {
    act(() => lastSource().emit(event === 'two-page controls' ? 'resync' : event, { build: 'new' }));
    expect(document.getElementById('dashboard-outdated')).toHaveTextContent(/reload/i);
  }
  await user.click(screen.getByRole('button', { name: /back to carry out/ }));
  await waitFor(() => expect(screen.getByTestId('questions-status')).toHaveTextContent(/not set back/i));
  await act(async () => {
    release();
    await gate;
  });
  await waitFor(() => expect(inflightPaths().some((p) => p.includes('state=answered'))).toBe(false));
  if (event === 'two-page controls') {
    const previous = pager.getByRole('button', { name: 'Previous' });
    const filter = screen.getByRole('combobox', { name: 'Carry-out state' });
    const saved = history.state as { wikiFilters: Record<string, unknown> };
    expect(Object.entries(saved.wikiFilters)).toContainEqual([
      expect.stringMatching(/\.questions\.\.answered$/),
      50,
    ]);
    await user.click(previous);
    await user.selectOptions(filter, 'carried_out');
    expect(pager.getByText('Page 2 of 2')).toBeVisible();
    expect(history.state).toEqual(saved);
    expect(previous).toBeDisabled();
    expect(filter).toHaveValue('');
  }
  expect(reason).toBeVisible();
  expect(screen.getByLabelText('Reason')).toBe(reason);
  expect(refreshes).toBe(pending ? 1 : 0);
  if (evidence) {
    expect(screen.getByRole('link', { name: 'River › Log' })).toHaveAttribute('href', '/ui/w/e_river/d_log');
    expect(screen.queryByRole('link', { name: 'Brook › Log' })).toBeNull();
  }
  expect(calls.find('POST', /to-carry-out/)).toHaveLength(0);
  expect(document.getElementById('dashboard-outdated')).toHaveTextContent(/copy.*reload/i);
  expect(screen.getByLabelText('Reason')).toHaveValue('Please check the harbour chart.');
  expect(screen.getByLabelText('Live updates: Reload needed')).toBeInTheDocument();
  if (event === 'two-page controls') {
    await user.type(reason, ' Keep this note.');
    expect(reason).toHaveValue('Please check the harbour chart. Keep this note.');
  }
});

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
