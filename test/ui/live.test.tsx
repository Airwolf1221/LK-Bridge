// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- parsed JSON replies and mock data in tests */
import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { apiConfig, signInUrl } from '../../ui/src/api';
import {
  FakeSource,
  OTHER_PROJECT_ID,
  PROJECT_ID,
  baseRoutes,
  budgetEvent,
  controls,
  installApi,
  lastSource,
  openStream,
  renderApp,
  snapshot,
  useDom,
} from './helpers';

useDom();

describe('the stream connection', () => {
  it('shows whether updates are live, and reloads after a resync but not after a resumed reconnect', async () => {
    const api = installApi({ ...baseRoutes(), 'GET /overview': overviewJson() });
    renderApp('/ui');
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    expect(screen.getByRole('status', { name: 'Live updates: Connecting…' })).toBeInTheDocument();
    const stream = await openStream();
    expect(await screen.findByRole('status', { name: 'Live updates: Live' })).toBeInTheDocument();
    await waitFor(() => expect(api.find('GET', '/overview').length).toBe(2)); // initial + the first hello

    act(() => stream.fail());
    expect(await screen.findByRole('status', { name: 'Live updates: Reconnecting…' })).toBeInTheDocument();
    act(() => {
      stream.open();
      stream.emit('hello', { bootId: 'abcd1234', lastId: 5, resumed: true, heartbeatMs: 15_000 });
    });
    expect(await screen.findByRole('status', { name: 'Live updates: Live' })).toBeInTheDocument();
    expect(api.find('GET', '/overview').length).toBe(2); // the bridge replays what was missed: nothing to reload

    act(() => stream.emit('resync', { reason: 'position_unavailable' }));
    await waitFor(() => expect(api.find('GET', '/overview').length).toBe(3)); // too long away: reload what is shown
  });

  it('opens a fresh connection when the stream goes quiet (missed heartbeats)', async () => {
    installApi({ ...baseRoutes(), 'GET /overview': overviewJson() });
    renderApp('/ui');
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    await waitFor(() => expect(FakeSource.all.length).toBe(1));
    const first = lastSource();
    act(() => {
      first.open();
      first.emit('hello', { bootId: 'abcd1234', lastId: 0, resumed: false, heartbeatMs: 40 });
    });
    // 3 x 40 ms + 1 s of grace, with no heartbeat: the page reconnects by itself.
    await waitFor(() => expect(FakeSource.all.length).toBe(2), { timeout: 3000 });
    expect(first.closed).toBe(true);
  });

  it('sends the page to sign-in when the stream says the session ended, and when any request gets a 401', async () => {
    const onUnauth = vi.fn();
    const original = apiConfig.onUnauthenticated;
    apiConfig.onUnauthenticated = onUnauth;
    try {
      installApi({ ...baseRoutes(), 'GET /overview': overviewJson() });
      renderApp('/ui');
      await screen.findByRole('heading', { level: 1, name: 'Overview' });
      apiConfig.onUnauthenticated = onUnauth; // renderApp resets nothing, but be explicit
      const stream = await openStream();
      act(() => stream.emit('unauthenticated', { reason: 'session_ended' }));
      expect(await screen.findByRole('status', { name: 'Live updates: Signed out' })).toBeInTheDocument();
      expect(stream.closed).toBe(true);
    } finally {
      apiConfig.onUnauthenticated = original;
    }
  });

  // ADR 0062: the owner's log showed the stream refused (401) every three seconds for hours, with nothing on the screen.
  it('a stream the bridge refuses, its session ended: the page goes to sign-in instead of reconnecting', async () => {
    const onUnauth = vi.fn();
    const original = apiConfig.onUnauthenticated;
    try {
      const api = installApi({
        ...baseRoutes(),
        'GET /overview': overviewJson(),
        'GET /session': { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } } },
      });
      renderApp('/ui');
      await screen.findByRole('heading', { level: 1, name: 'Overview' });
      apiConfig.onUnauthenticated = onUnauth;
      await waitFor(() => expect(FakeSource.all.length).toBe(1));
      const stream = lastSource();
      act(() => {
        stream.close(); // the browser gives up on a 401
        stream.fail();
      });
      await waitFor(() => expect(onUnauth).toHaveBeenCalledTimes(1));
      expect(await screen.findByRole('status', { name: 'Live updates: Signed out' })).toBeInTheDocument();
      expect(api.find('GET', '/session')).toHaveLength(1);
      expect(FakeSource.all).toHaveLength(1);
    } finally {
      apiConfig.onUnauthenticated = original;
    }
  });

  it('treats a 401 from the API as a signed-out session', async () => {
    const onUnauth = vi.fn();
    const original = apiConfig.onUnauthenticated;
    installApi({
      ...baseRoutes(),
      'GET /overview': { status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } } },
    });
    apiConfig.onUnauthenticated = onUnauth;
    try {
      renderApp('/ui');
      await waitFor(() => expect(onUnauth).toHaveBeenCalled());
    } finally {
      apiConfig.onUnauthenticated = original;
    }
  });

  it('sends a signed-out page to the sign-in page and back to where it was', () => {
    expect(signInUrl('/ui/jobs', '?view=history&status=failed')).toBe(
      '/oauth/login?return_to=%2Fui%2Fjobs%3Fview%3Dhistory%26status%3Dfailed',
    );
  });
});

const overviewJson = () => {
  const snap = snapshot();
  return {
    health: {
      checkedAt: Date.now(),
      reachable: true,
      projectName: 'P',
      keyRole: 'ADMIN',
      plan: 'ok',
      note: null,
    },
    controls: controls(),
    activeJobs: { total: 0, running: 0, queued: 0, waiting: 0, paused: 0, uncertain: 0 },
    errorsLastHour: { count: 0, capped: false },
    pendingProposals: 0,
    writes: { state: 'running', perMinute: 0 },
    budget: {
      queues: snap.queues,
      gauges: ['write-min', 'key-min', 'key-hour', 'project-hour'].map(
        (t) => snap.tiers[t as keyof typeof snap.tiers],
      ),
    },
  };
};

describe('budgets and writers update live', () => {
  it('moves the gauges from budget events', async () => {
    const api = installApi({
      ...baseRoutes(),
      'GET /budgets': {
        snapshot: snapshot(),
        writesPerMinute: 12,
        tierOrder: ['write-min', 'upload'],
        reserveFloors: {
          current: { interactive: 0.1, job: 0.25, maintenance: 0.5 },
          environment: { interactive: 0.1, job: 0.25, maintenance: 0.5 },
          stored: null,
        },
        projectDrift: null,
        samples: { since: 0, until: 1, bucketMs: 10_000, count: 0, points: [] },
      },
    });
    renderApp('/ui/budgets');
    expect(await screen.findByRole('region', { name: 'Writes per minute' })).toHaveTextContent('12 / 120');
    const stream = await openStream();
    const calls = api.find('GET', '/budgets').length;
    // v2 A1: the event carries every project's budget, by LegendKeeper id. Another project's figures move nothing.
    act(() =>
      stream.emit(
        'budget',
        budgetEvent({
          [OTHER_PROJECT_ID]: { snapshot: snapshot({ 'write-min': { used: 30 } }), writesPerMinute: 30 },
        }),
      ),
    );
    expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent('12 / 120');
    act(() =>
      stream.emit(
        'budget',
        budgetEvent({
          [PROJECT_ID]: { snapshot: snapshot({ 'write-min': { used: 96 } }), writesPerMinute: 96 },
          [OTHER_PROJECT_ID]: { snapshot: snapshot({ 'write-min': { used: 30 } }), writesPerMinute: 30 },
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent('96 / 120'),
    );
    expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent('80% used');
    expect(api.find('GET', '/budgets').length).toBe(calls);
  });
});
