// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- parsed JSON replies and mock data in tests */
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { configView, settingsView } from './settings-fixtures';
import { baseRoutes, connections, installApi, profiles, renderApp, snapshot, useDom } from './helpers';

useDom();

const h1 = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });

describe('navigation', () => {
  it('lists every page', async () => {
    installApi({ ...baseRoutes(), 'GET /overview': overview() });
    renderApp('/ui');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    for (const name of [
      'Overview',
      'Request Budgets',
      'Clients & Access',
      'Tool calls',
      'Projects',
      'Settings',
      'Maintenance Jobs',
      'Off-site copy',
    ]) {
      expect(
        within(nav).getByRole('link', { name: new RegExp(`^${name}`), hidden: true }),
      ).toBeInTheDocument();
    }
    // W7a.2 (ADR 0145): the LegendKeeper-era pages left the navigation; W7a.5: the engine's pages with the engine.
    for (const name of [
      'Chronology',
      'Repository Mappings',
      'Snapshots',
      'Audits',
      'Packs',
      'Staging',
      'Jobs',
      'Errors',
      'Concurrent Writers',
      'Proposals',
      'Journal',
    ])
      expect(
        within(nav).queryByRole('link', { name: new RegExp(`^${name}`), hidden: true }),
        name,
      ).toBeNull();
    expect(within(nav).getByRole('link', { name: /^Overview/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Owner dashboard · v9.9.9')).toBeInTheDocument();
  });

  it('says so for an unknown path', async () => {
    installApi(baseRoutes());
    renderApp('/ui/nope');
    expect(await screen.findByText('Page not found')).toBeInTheDocument();
  });

  it('cycles the theme and remembers it', async () => {
    installApi({ ...baseRoutes(), 'GET /overview': overview() });
    renderApp('/ui');
    const btn = await screen.findByRole('button', { name: /Theme: system/ });
    btn.click();
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    (await screen.findByRole('button', { name: /Theme: light/ })).click();
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(window.localStorage.getItem('lkb-theme')).toBe('dark');
  });
});

function overview(over: Record<string, unknown> = {}) {
  const snap = snapshot();
  return {
    health: {
      checkedAt: Date.now(),
      reachable: true,
      projectName: 'Baisheng',
      keyRole: 'ADMIN',
      plan: 'ok',
      note: null,
    },
    writes: { perMinute: 12 },
    project: { id: 'lkp_baisheng', name: 'baisheng' },
    projects: [
      {
        name: 'baisheng',
        id: 'lkp_baisheng',
        status: 'active',
        reason: null,
        isDefault: true,
        readOnly: false,
      },
      { name: 'test', id: 'lkp_test', status: 'active', reason: null, isDefault: false, readOnly: false },
    ],
    budget: {
      queues: snap.queues,
      gauges: ['write-min', 'key-min', 'key-hour', 'project-hour'].map(
        (t) => snap.tiers[t as keyof typeof snap.tiers],
      ),
    },
    ...over,
  };
}

describe('Overview', () => {
  it('shows health and the headline gauges, and no writes in the last minute (LEFT-2, D-23)', async () => {
    installApi({ ...baseRoutes(), 'GET /overview': overview() });
    renderApp('/ui');
    expect(await h1('Overview')).toBeInTheDocument();
    const health = screen.getByRole('region', { name: 'Health' });
    expect(within(health).getByText('reachable')).toBeInTheDocument();
    expect(within(health).getByText('ADMIN')).toBeInTheDocument();
    expect(within(health).getByText('paid plan')).toBeInTheDocument();
    expect(within(health).getByText('Project: Baisheng')).toBeInTheDocument();
    // W7a.5 (ADR 0145): the engine's read-only flag, writes state and Activity card went with it.
    // LEFT-2 (#349, D-23): the Writing card and its writes in the last minute went (only lk_draft writes now).
    expect(screen.queryByRole('region', { name: 'Writing' })).toBeNull();
    expect(screen.queryByText('Writes in the last minute')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Activity' })).toBeNull();
    const budget = screen.getByRole('region', { name: 'Request budget' });
    expect(within(budget).getByText('Writes per minute')).toBeInTheDocument();
    expect(within(budget).getByText('12 / 120')).toBeInTheDocument();
    expect(within(budget).getAllByRole('img', { name: /per cent used/ })).toHaveLength(4);
    // v3 F9 (ADR 0074): the bulk class's queue beside the others.
    expect(budget).toHaveTextContent('maintenance 0 · bulk 3 · dashboard 0');
    // v2 A1: which project this is, and no warning while every project is active.
    expect(screen.getByTestId('page-project')).toHaveTextContent('Project: baisheng');
    expect(screen.queryByRole('region', { name: /need(s)? attention/ })).toBeNull();
  });

  it('flags an unreachable LegendKeeper and an unpaid plan', async () => {
    installApi({
      ...baseRoutes(),
      'GET /overview': overview({
        health: {
          checkedAt: Date.now(),
          reachable: false,
          projectName: null,
          keyRole: 'unknown',
          plan: 'unpaid',
          note: 'LegendKeeper could not be reached.',
        },
        writes: { perMinute: 0 },
      }),
    });
    renderApp('/ui');
    expect(await screen.findByText('unreachable')).toBeInTheDocument();
    expect(screen.getByText('paid plan needed')).toBeInTheDocument();
    expect(screen.getByText('LegendKeeper could not be reached.')).toBeInTheDocument();
  });

  it('shows a plain error with a retry when the API fails', async () => {
    installApi({
      ...baseRoutes(),
      'GET /overview': {
        status: 500,
        body: { error: { code: 'INTERNAL', message: 'Something went wrong on the server.' } },
      },
    });
    renderApp('/ui');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on the server.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('Request Budgets', () => {
  const budgets = () => ({
    snapshot: snapshot({
      'project-hour': { drift: { atMs: Date.now(), observedUsed: 2600, modelledUsed: 2000, delta: 600 } },
      'write-min': { blockedUntilMs: Date.now() + 20_000 },
    }),
    writesPerMinute: 12,
    tierOrder: [
      'write-min',
      'write-hour',
      'key-min',
      'key-hour',
      'key-day',
      'project-hour',
      'items-min',
      'items-hour',
      'upload',
    ],
    reserveFloors: {
      current: { interactive: 0.1, job: 0.25, maintenance: 0.5, bulk: 0.7 },
      environment: { interactive: 0.1, job: 0.25, maintenance: 0.5, bulk: 0.7 },
      stored: null as null | Record<string, number>,
      bulkExplicit: false,
    },
    projectDrift: { atMs: Date.now(), observedUsed: 2600, modelledUsed: 2000, delta: 600 },
    samples: {
      since: Date.now() - 86_400_000,
      until: Date.now(),
      bucketMs: 300_000,
      count: 3,
      points: [0, 1, 2, 3].map((i) => ({
        at: Date.now() - (4 - i) * 300_000,
        tiers: { 'write-min': { used: i * 10, limit: 120 } },
        queues: {},
      })),
    },
  });

  it('shows one gauge per tier, upload as “reactive only”, sparklines, drift, queue depth and floors', async () => {
    installApi({ ...baseRoutes(), 'GET /budgets': budgets() });
    renderApp('/ui/budgets');
    expect(await h1('Request Budgets')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent('12 / 120');
    expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent(/refused for 20 s/);
    expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent(/resets in/);
    expect(screen.getByRole('region', { name: 'Image uploads' })).toHaveTextContent('reactive only');
    for (const name of [
      'Writes per hour',
      'All requests per minute',
      'All requests per hour',
      'All requests per day',
      'Project, per hour (all keys)',
      'Bulk-create items per minute',
      'Bulk-create items per hour',
    ]) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument();
    }
    expect(
      screen.getByRole('img', { name: 'Writes per minute: usage over the last 24 hours' }),
    ).toBeInTheDocument();
    const drift = screen.getByRole('region', { name: /observed against modelled/ });
    expect(drift).toHaveTextContent('2,600');
    expect(drift).toHaveTextContent('2,000');
    expect(drift).toHaveTextContent('+600');
    const queues = screen.getByRole('region', { name: 'Waiting for budget' });
    expect(queues).toHaveTextContent('P1 · interactive (agents)');
    expect(within(queues).getByText('14')).toBeInTheDocument();
    expect(screen.getByLabelText('Jobs (P2)')).toHaveValue('25');
    // v3 F9 (ADR 0074): the bulk class's queue and its floor.
    expect(queues).toHaveTextContent('P4 · bulk passes');
    expect(within(queues).getByText('3')).toBeInTheDocument();
    expect(screen.getByLabelText('Bulk (P4)')).toHaveValue('70');
    expect(screen.getByRole('region', { name: 'Reserve floors: minute and hour' })).toHaveTextContent(
      'The bulk floor follows its default (70%, or the maintenance floor if that is higher).',
    );
  });

  it('v3 F9 amendment 1: the day floors as a second row, saved together; why each class waits, in words', async () => {
    const b = {
      ...budgets(),
      dayReserveFloors: {
        current: { interactive: 0.02, job: 0.05, maintenance: 0.1, bulk: 0.15 },
        environment: { interactive: 0.02, job: 0.05, maintenance: 0.1, bulk: 0.15 },
        stored: null,
      },
    };
    b.snapshot = {
      ...b.snapshot,
      waits: [
        {
          priority: 'P4',
          queued: 2,
          cause: 'tier',
          tier: 'key-day',
          row: 'day',
          floor: 0.7,
          used: 18_009,
          limit: 60_000,
          freesAtMs: Date.now() + 1_195_000,
          text: 'bulk waiting: the daily tier is at 30.0% and bulk may use it up to 30% (frees in 20 min)',
        },
      ],
    } as typeof b.snapshot;
    const api = installApi({
      ...baseRoutes(),
      'GET /budgets': b,
      'PUT /budgets/reserve-day-floors': { dayReserveFloors: {} },
    });
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
    renderApp('/ui/budgets');
    const queues = await screen.findByRole('region', { name: 'Waiting for budget' });
    expect(within(queues).getByRole('list', { name: 'Why requests wait' })).toHaveTextContent(
      'bulk waiting: the daily tier is at 30.0% and bulk may use it up to 30% (frees in 20 min) · 2 queued',
    );
    const day = screen.getByRole('region', { name: 'Reserve floors: day' });
    expect(day).toHaveTextContent('the bulk passes may use the day until 85% of it is spent');
    expect(screen.getByLabelText('Bulk (P4), day')).toHaveValue('15');
    // The minute and hour row keeps its own fields.
    expect(screen.getByLabelText('Bulk (P4)')).toHaveValue('70');
    const maint = screen.getByLabelText('Maintenance (P3), day');
    await user.clear(maint);
    await user.type(maint, '20'); // above bulk's 15: invalid
    expect(within(day).getByRole('alert')).toHaveTextContent(/maintenance ≤ bulk/);
    expect(within(day).getByRole('button', { name: 'Save day floors' })).toBeDisabled();
    await user.clear(maint);
    await user.type(maint, '12');
    await user.click(within(day).getByRole('button', { name: 'Save day floors' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save day floors' }),
    );
    await waitFor(() => expect(api.find('PUT', '/budgets/reserve-day-floors')).toHaveLength(1));
    expect(api.find('PUT', '/budgets/reserve-day-floors')[0]!.body).toEqual({
      interactive: 0.02,
      job: 0.05,
      maintenance: 0.12,
      bulk: 0.15,
      confirm: true,
    });
  });

  it('v3 F9: sends the bulk floor only when it is changed, and refuses one below maintenance', async () => {
    const api = installApi({
      ...baseRoutes(),
      'GET /budgets': budgets(),
      'PUT /budgets/reserve-floors': { reserveFloors: {} },
    });
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
    renderApp('/ui/budgets');
    const bulk = await screen.findByLabelText('Bulk (P4)');
    await user.clear(bulk);
    await user.type(bulk, '40'); // below maintenance (50): invalid
    expect(screen.getByRole('alert')).toHaveTextContent(/maintenance ≤ bulk/);
    expect(screen.getByRole('button', { name: 'Save floors' })).toBeDisabled();
    await user.clear(bulk);
    await user.type(bulk, '80');
    await user.click(screen.getByRole('button', { name: 'Save floors' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save floors' }));
    await waitFor(() => expect(api.find('PUT', '/budgets/reserve-floors')).toHaveLength(1));
    expect(api.find('PUT', '/budgets/reserve-floors')[0]!.body).toEqual({
      interactive: 0.1,
      job: 0.25,
      maintenance: 0.5,
      bulk: 0.8,
      confirm: true,
    });
  });

  it('E5.5: lists the learned operation limits: group, operations seen, limit, window, remaining, last seen, expiry', async () => {
    const now = Date.now();
    const b = budgets();
    b.snapshot = {
      ...b.snapshot,
      operationTiers: [
        {
          id: 'group:assets',
          group: 'assets',
          ops: ['createAssetFolder', 'createImageUpload'],
          limit: 20,
          windowMs: 60_000,
          used: 7,
          remaining: 13,
          reportedRemaining: 13,
          resetAtMs: now + 30_000,
          firstSeenAtMs: now - 90_000,
          lastSeenAtMs: now - 30_000,
          expiresAtMs: now + 90_000,
          blockedUntilMs: now + 12_000,
          inFlight: 0,
        },
      ],
    } as typeof b.snapshot;
    installApi({ ...baseRoutes(), 'GET /budgets': b });
    renderApp('/ui/budgets');
    const card = await screen.findByRole('region', { name: 'Learned operation limits' });
    const table = within(card).getByRole('table', { name: 'Learned operation limits' });
    const row = within(table).getAllByRole('row')[1]!;
    const cells = within(row)
      .getAllByRole('cell')
      .map((c) => c.textContent);
    expect(cells[0]).toMatch(/^assets refused for 1[12] s$/);
    expect(cells.slice(1, 5)).toEqual(['createAssetFolder, createImageUpload', '20', 'minute', '13 of 20']);
    expect(cells[5]).toMatch(/^3\d s ago$/);
    expect(cells[6]).toMatch(/^in 1 min [23]\d s$/);
    // The documented write tier is untouched by it.
    expect(screen.getByRole('region', { name: 'Writes per minute' })).toHaveTextContent('12 / 120');
  });

  it('E5.5: says when no operation limit has been learned', async () => {
    installApi({ ...baseRoutes(), 'GET /budgets': budgets() });
    renderApp('/ui/budgets');
    const card = await screen.findByRole('region', { name: 'Learned operation limits' });
    expect(card).toHaveTextContent('None learned: LegendKeeper has reported only its documented limits.');
  });

  it('edits the reserve floors with a confirmation, and refuses an invalid order', async () => {
    const api = installApi({
      ...baseRoutes(),
      'GET /budgets': budgets(),
      'PUT /budgets/reserve-floors': { reserveFloors: {} },
    });
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
    renderApp('/ui/budgets');
    const job = await screen.findByLabelText('Jobs (P2)');
    await user.clear(job);
    await user.type(job, '5'); // below interactive (10): invalid
    expect(screen.getByRole('alert')).toHaveTextContent(/interactive ≤ jobs ≤ maintenance/);
    expect(screen.getByRole('button', { name: 'Save floors' })).toBeDisabled();
    await user.clear(job);
    await user.type(job, '30');
    await user.click(screen.getByRole('button', { name: 'Save floors' }));
    expect(api.find('PUT', '/budgets/reserve-floors')).toHaveLength(0); // asks first
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save floors' }));
    await waitFor(() => expect(api.find('PUT', '/budgets/reserve-floors')).toHaveLength(1));
    expect(api.find('PUT', '/budgets/reserve-floors')[0]!.body).toEqual({
      interactive: 0.1,
      job: 0.3,
      maintenance: 0.5,
      confirm: true,
    });
  });
});

describe('Clients & Access', () => {
  it('shows profiles with kind and scope, the default scope, and connections grouped by profile with last use', async () => {
    installApi(baseRoutes());
    renderApp('/ui/clients');
    expect(await h1('Clients & Access')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Default scope for new connections' })).toHaveValue('read');
    const prof = screen.getByRole('region', { name: 'Profiles' });
    const ccRow = within(prof).getByRole('row', { name: /claude-code/ });
    expect(within(ccRow).getByLabelText('Scope for claude-code')).toHaveValue('write');
    expect(ccRow).toHaveTextContent('claude-code');
    const conns = screen.getByRole('region', { name: /Connections, by profile/ });
    const grant = within(conns).getByRole('row', { name: /Claude \(untrusted name\)/ });
    expect(within(grant).getByText('OAuth grant')).toBeInTheDocument();
    expect(within(grant).getByText('2 min ago')).toBeInTheDocument();
    const pat = within(conns).getByRole('row', { name: /Laptop/ });
    expect(within(pat).getByText('Personal access token')).toBeInTheDocument();
    expect(within(pat).getByText('never')).toBeInTheDocument(); // last used
    expect(within(pat).getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
    expect(connections).toHaveLength(2);
    expect(profiles).toHaveLength(2);
  });
});

describe('Settings', () => {
  it('shows every group, the pending-restart ones, and recent audited changes', async () => {
    installApi({
      ...baseRoutes(),
      'GET /settings': { settings: settingsView() },
      'GET /settings/config': configView(),
      'GET /audit': {
        entries: [
          {
            id: 1,
            at: Date.now(),
            actor: 'owner',
            action: 'settings.tier_limits',
            target: null,
            before: null,
            after: null,
          },
        ],
      },
    });
    renderApp('/ui/settings');
    expect(await h1('Settings')).toBeInTheDocument();
    // W7a.5 (ADR 0145): the Read-only mode card went with the engine.
    expect(await screen.findByRole('region', { name: 'Images and uploads' })).toHaveTextContent(
      'pending restart',
    );
    expect(screen.queryByRole('region', { name: 'Read-only mode' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Tier limit overrides' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Recent changes' })).toHaveTextContent('settings.tier_limits');
  });
});
