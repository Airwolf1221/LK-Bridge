// @vitest-environment jsdom
/**
 * W4b.2 (ADR 0121) on the dashboard: in primary, LegendKeeper's pages say it is frozen since the wiki became primary and
 * offer no actions (their controls are switched off); in shadow they are as before. (The Wiki page that showed the date
 * the wiki became primary went with W4f, ADR 0135: Overview's Wiki card shows it now.)
 */
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { baseRoutes, installApi, renderApp, SESSION, useDom } from './helpers';

useDom();

const SINCE = Date.UTC(2026, 11, 20, 12);
const PRIMARY = { ...SESSION, wikiMode: 'primary' as const, primarySince: SINCE };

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
});
