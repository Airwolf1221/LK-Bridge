// @vitest-environment jsdom
/**
 * W5a.3 (ADR 0138) on the dashboard: in primary, the Jobs and Maintenance pages say which LegendKeeper jobs are stopped
 * and why, and each stopped job's row on the Maintenance page says "stopped: LegendKeeper is frozen (primary)", whether
 * it is enabled or paused.
 */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, SESSION, useDom } from './helpers';

useDom();

const NOW = Date.now();
const STOPPED = 'stopped: LegendKeeper is frozen (primary)';
const NOTE =
  'LegendKeeper’s scheduled jobs are stopped: LegendKeeper is frozen (primary). Nothing reads it on a schedule any more: repository tree sweep, repository tree consistency check, asset tree refresh, asset tree consistency check, template list refresh, as well as the automation, the audit, the block-id sweep, the chronology check, the link sweep and the nightly full snapshot. The backups, their off-site copy, the wiki’s own jobs and the nightly wiki sweep go on.';
const HISTORY = {
  lastFullSnapshotAt: Date.UTC(2026, 11, 16, 1),
  snapshotNote: 'The nightly full LegendKeeper snapshot has stopped (OPS4).',
  lkArchive: null,
  stoppedJobs: { jobs: ['Repository tree sweep', 'Template list refresh'], note: NOTE },
};
const PRIMARY = {
  ...SESSION,
  wikiMode: 'primary' as const,
  primarySince: Date.UTC(2026, 11, 14, 22, 29),
  lkHistory: HISTORY,
};

const job = (over: Record<string, unknown>) => ({
  description: 'A job.',
  implemented: true,
  writes: false,
  enabled: true,
  schedule: { kind: 'interval', everySeconds: 3600 },
  scheduleText: 'Every hour',
  defaultSchedule: { kind: 'interval', everySeconds: 3600 },
  scheduleOverridden: false,
  priority: 'P3',
  running: false,
  lastRun: null,
  nextRunAt: NOW + 60_000,
  note: null,
  ...over,
});

const routes = () => ({
  ...baseRoutes(),
  'GET /maintenance': {
    jobs: [
      job({ id: 'tree-sweep', name: 'Repository tree sweep', nextRunAt: null, stopped: STOPPED }),
      job({
        id: 'templates-refresh',
        name: 'Template list refresh',
        enabled: false,
        nextRunAt: null,
        stopped: STOPPED,
      }),
      job({ id: 'database-prune', name: 'Database prune' }),
    ],
    schedulerEnabled: true,
    now: NOW,
  },
});

const row = (id: string) => document.querySelector<HTMLElement>(`tr[data-job="${id}"]`)!;

describe('the LegendKeeper jobs stopped in primary (W5a.3)', () => {
  for (const page of ['jobs', 'maintenance'])
    it(`the ${page} page says which are stopped and why`, async () => {
      installApi(routes());
      renderApp(`/ui/${page}`, PRIMARY);
      expect(await screen.findByTestId('lk-jobs-stopped')).toHaveTextContent(NOTE);
    });

  it('each stopped job says so, enabled or paused; the others do not', async () => {
    installApi(routes());
    renderApp('/ui/maintenance', PRIMARY);
    await screen.findByText('Repository tree sweep');
    for (const id of ['tree-sweep', 'templates-refresh']) {
      expect(within(row(id)).getByText('Stopped')).toBeInTheDocument();
      expect(within(row(id)).getByTestId('job-stopped')).toHaveTextContent(STOPPED);
    }
    expect(within(row('database-prune')).queryByText('Stopped')).toBeNull();
    expect(within(row('database-prune')).getByText('Enabled')).toBeInTheDocument();
  });

  it('in shadow, nothing is said', async () => {
    installApi(routes());
    renderApp('/ui/jobs', { ...SESSION, wikiMode: 'shadow', primarySince: null, lkHistory: null });
    expect(await screen.findByRole('main')).toBeInTheDocument();
    expect(screen.queryByTestId('lk-jobs-stopped')).toBeNull();
  });
});
