// @vitest-environment jsdom
/**
 * OPS4 (ADR 0137) on the dashboard: in primary, the Jobs and Maintenance pages say the nightly full snapshot has stopped
 * (naming the last full one, which is kept), and once LegendKeeper's history is archived they, and the LegendKeeper-era
 * pages (Proposals, Review's LegendKeeper tab, the audits), say where it went, naming the file.
 */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, SESSION, useDom } from './helpers';

useDom();

const SINCE = Date.UTC(2026, 11, 14, 22, 29);
const SNAPSHOT_NOTE =
  'The nightly full LegendKeeper snapshot has stopped (OPS4); the last full one, of 16 December 2026, is kept, whatever the snapshot retention says.';
const ARCHIVE_NOTE =
  'LegendKeeper’s history before 16 December 2026 is archived in lk-archive-2026-12-16.db.gz (beside the backups): the jobs that finished before the switch-over with their steps and artefacts, the write journal, proposals, the appraisal and audit runs, and every snapshot but the last full one.';
const HISTORY = {
  lastFullSnapshotAt: Date.UTC(2026, 11, 16, 1),
  snapshotNote: SNAPSHOT_NOTE,
  lkArchive: {
    file: 'lk-archive-2026-12-16.db.gz',
    createdAt: Date.UTC(2026, 11, 16, 12),
    cutoff: SINCE,
    note: ARCHIVE_NOTE,
  },
};
const PRIMARY = { ...SESSION, wikiMode: 'primary' as const, primarySince: SINCE, lkHistory: HISTORY };

describe('LegendKeeper’s history in primary (OPS4)', () => {
  for (const page of ['jobs', 'maintenance'])
    it(`the ${page} page says the nightly snapshot has stopped and where the history went`, async () => {
      installApi(baseRoutes());
      renderApp(`/ui/${page}`, PRIMARY);
      expect(await screen.findByTestId('lk-snapshot-stopped')).toHaveTextContent(SNAPSHOT_NOTE);
      expect(screen.getByTestId('lk-archived')).toHaveTextContent(ARCHIVE_NOTE);
    });

  // W7a.2 (ADR 0145): Proposals is the LegendKeeper-era page left (LegendKeeper review and Audits went).
  for (const page of ['proposals'])
    it(`the LegendKeeper-era ${page} page names the archive under the frozen notice`, async () => {
      installApi(baseRoutes());
      renderApp(`/ui/${page}`, PRIMARY);
      expect(await screen.findByTestId('lk-frozen')).toBeInTheDocument();
      expect(screen.getByTestId('lk-archived')).toHaveTextContent('lk-archive-2026-12-16.db.gz');
    });

  it('before the archive is made, only the stopped snapshot is said', async () => {
    installApi(baseRoutes());
    renderApp('/ui/jobs', { ...PRIMARY, lkHistory: { ...HISTORY, lkArchive: null } });
    expect(await screen.findByTestId('lk-snapshot-stopped')).toHaveTextContent(SNAPSHOT_NOTE);
    expect(screen.queryByTestId('lk-archived')).toBeNull();
  });

  it('in shadow, nothing is said', async () => {
    installApi(baseRoutes());
    renderApp('/ui/jobs', { ...SESSION, wikiMode: 'shadow', primarySince: null, lkHistory: null });
    expect(await screen.findByRole('main')).toBeInTheDocument();
    expect(screen.queryByTestId('lk-snapshot-stopped')).toBeNull();
    expect(screen.queryByTestId('lk-archived')).toBeNull();
  });
});
