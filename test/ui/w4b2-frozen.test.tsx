// @vitest-environment jsdom
/**
 * W4b.2 (ADR 0121) on the dashboard: in primary, LegendKeeper's pages say it is frozen since the wiki became primary and
 * offer no actions (their controls are switched off); in shadow they are as before. The Wiki page in primary shows the
 * date the wiki became primary instead of the catch-up.
 */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { WikiStatus } from '../../ui/src/pages/wiki';
import { baseRoutes, installApi, renderApp, SESSION, useDom } from './helpers';

useDom();

const SINCE = Date.UTC(2026, 11, 20, 12);
const PRIMARY = { ...SESSION, wikiMode: 'primary' as const, primarySince: SINCE };

const status = (over: Partial<WikiStatus> = {}): WikiStatus => ({
  project: 'baisheng',
  wikiEnabled: true,
  syncEnabled: false,
  imported: true,
  blocked: null,
  summary: 'The wiki is primary.',
  lastRun: null,
  lastWrite: null,
  waiting: { changeSnapshots: 0, pages: 0, since: null, missingImages: 0 },
  running: null,
  catchUpRequestedAt: null,
  heldBy: null,
  lastCatchUp: null,
  images: null,
  imagesError: null,
  fullReport: '/api/admin/wiki/images?project=baisheng',
  ...over,
});

describe('LegendKeeper frozen', () => {
  it('in primary, a LegendKeeper-era page says since when, and its controls are off', async () => {
    installApi(baseRoutes());
    renderApp('/ui/automation', PRIMARY);
    expect(await screen.findByTestId('lk-frozen')).toHaveTextContent(
      'LegendKeeper is frozen since 20 December 2026: the wiki is primary.',
    );
    expect(screen.getByTestId('lk-frozen-page')).toBeDisabled();
  });

  it('in primary, the bridge’s own pages are not frozen', async () => {
    installApi(baseRoutes());
    renderApp('/ui/budgets', PRIMARY);
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByTestId('lk-frozen')).toBeNull();
  });

  it('in shadow, nothing is frozen', async () => {
    installApi(baseRoutes());
    renderApp('/ui/automation', { ...SESSION, wikiMode: 'shadow', primarySince: null });
    expect(await screen.findByRole('main')).toBeInTheDocument();
    expect(screen.queryByTestId('lk-frozen')).toBeNull();
  });

  it('the Wiki page in primary shows the date the wiki became primary instead of the catch-up', async () => {
    installApi({ ...baseRoutes(), 'GET /wiki/status': status({ mode: 'primary', primarySince: SINCE }) });
    renderApp('/ui/wiki', PRIMARY);
    expect(await screen.findByTestId('wiki-primary-since')).toHaveTextContent('20 December 2026');
    expect(screen.queryByTestId('wiki-catch-up')).toBeNull();
    expect(screen.getByTestId('wiki-primary')).toHaveTextContent(/LegendKeeper is frozen/);
  });

  it('the Wiki page in shadow keeps the catch-up', async () => {
    installApi({ ...baseRoutes(), 'GET /wiki/status': status({ mode: 'shadow', primarySince: null }) });
    renderApp('/ui/wiki');
    expect(await screen.findByTestId('wiki-catch-up')).toBeInTheDocument();
    expect(screen.queryByTestId('wiki-primary')).toBeNull();
  });
});
