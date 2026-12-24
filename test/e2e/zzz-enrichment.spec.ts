import { expect, test } from '@playwright/test';
const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1) + '/enrichment-fixture';

test('Browse, history, live owner flags and inferred workstreams', async ({ page, request }) => {
  await page.setViewportSize({ width: 1380, height: 860 });
  const seed = await request.get(control);
  expect(seed.ok(), await seed.text()).toBe(true);
  await page.goto('/ui/w/browse?type=programme');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const link = (name: string) => page.getByRole('link', { name, exact: true });
  const row = (name: string) => page.getByTestId('browse-list').locator('li').filter({ hasText: name });
  await expect(row('Beacon Restoration')).toContainText('Enriched');
  await expect(row('Harbour Survey')).toContainText('Content changed');
  await expect(row('River Watch')).toContainText('Never enriched');
  await page.screenshot({ path: 'test-results/screenshots/enrichment-list.png', fullPage: true });
  await button('Flag whole type for re-enrichment').click();
  await page.getByLabel('Note (optional)').fill('Check the new charter.');
  await button('Flag whole type').click();
  await expect(row('Coastal Patrol').getByTitle('Check the new charter.')).toHaveText('Flagged');
  await button('Unflag whole type').click();
  await expect(row('Coastal Patrol')).not.toContainText('Flagged');
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(other.getByTestId('browse-list')).toContainText('Enriched');
  await link('Beacon Restoration').click();
  const history = page.getByTestId('enrichment-history');
  await history.locator('summary').click();
  await expect(history).toContainText('Inferred from Enrichment: Programmes');
  await expect(history.locator('a[href*="review?revision="]')).toBeVisible();
  await button('Flag page for re-enrichment').click();
  await page.getByLabel('Note (optional)').fill('Check the keepers’ rota.');
  await button('Flag page').click();
  await expect(history).toContainText('Check the keepers’ rota.');
  await expect(other.getByTestId('browse-list').getByTitle('Check the keepers’ rota.')).toHaveText('Flagged');
  await other.getByRole('link', { name: 'Harbour Survey', exact: true }).click();
  const survey = other.getByTestId('enrichment-history');
  await survey.locator(':scope > summary').click();
  const changes = survey.locator('details').filter({ hasText: /Content changed \(1 revision, latest r_/ });
  await changes.locator('summary').click();
  await expect(changes.getByRole('link')).toHaveCount(1);
  await other.close();
  await page.screenshot({ path: 'test-results/screenshots/enrichment-history.png', fullPage: true });
  await button('Unflag page').click();
  await expect(history).not.toContainText('Flagged');
  await page.goto('/ui/');
  // UI-1: the Enrichment section is a table, most due first, at a desktop and a phone width, light and dark.
  const region = page.getByRole('region', { name: 'Enrichment' });
  const programme = region.getByRole('table').getByRole('row').filter({ hasText: 'Programme' });
  await expect(programme.getByRole('cell').nth(1)).toHaveText('2');
  await expect(programme.getByRole('link', { name: 'Programme', exact: true })).toHaveAttribute(
    'href',
    '/ui/w/browse?type=programme',
  );
  await expect(programme.getByRole('link', { name: /checks for Programme$/ })).toHaveAttribute(
    'href',
    '/ui/enrichment?checks=programme',
  );
  await expect(region.getByRole('link', { name: 'Manage enrichment' })).toHaveAttribute(
    'href',
    '/ui/enrichment',
  );
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 860 });
    const headers = region.locator('th[scope=col]:visible');
    await expect(headers).toHaveText(
      width < 600 ? ['Type', 'Due', 'Checks'] : ['Type', 'Enriched', 'Due', 'Checks'],
    );
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const scroll = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        table: (() => {
          const t = document.querySelector<HTMLElement>('.enrich-table')!;
          return t.scrollWidth - t.parentElement!.clientWidth;
        })(),
      }));
      expect(scroll, `${width} ${scheme}`).toEqual({ page: 0, table: 0 });
      await region.screenshot({ path: `test-results/screenshots/ui1-enrichment-${width}-${scheme}.png` });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1380, height: 860 });
  await page
    .getByTestId('wiki-card')
    .screenshot({ path: 'test-results/screenshots/enrichment-overview.png' });
  const reservation = await request.get(control.replace('/enrichment-fixture', '/reserve-programme'));
  expect(await reservation.json()).toEqual({ count: 1 });
  await link('Manage enrichment').click();
  const holds = page.getByRole('region', { name: 'Open handouts' });
  await expect(holds).toContainText('Coast writer');
  await page.screenshot({ path: 'test-results/screenshots/enrichment-handout.png' });
  const check = holds.getByRole('listitem').filter({ hasText: 'Check against Beacon Restoration' });
  await check.getByRole('button', { name: 'Release' }).click();
  await button('Release handout').click();
  await expect(check).toHaveCount(0);
  await expect(holds).toContainText('Coast writer');
  await holds.getByRole('button', { name: 'Release', exact: true }).click();
  await button('Release handout').click();
  await expect(holds).toHaveCount(0);
  await page.goto('/ui/');
  await link('Manage enrichment').click();
  const group = page.locator('.inferred-group').filter({ hasText: 'programme' });
  await group.locator('summary').click();
  await expect(group).toContainText('Coastal Patrol');
  await page.screenshot({ path: 'test-results/screenshots/enrichment-summary.png', fullPage: true });
  await group.locator('li').filter({ hasText: 'Coastal Patrol' }).getByRole('button').click();
  await button('Clear inferences').click();
  await expect(group).not.toContainText('Coastal Patrol');
  await button('Clear workstream inferences').click();
  await button('Clear inferences').click();
  await expect(page.getByText('No inferred records.')).toBeVisible();
  await page.goto('/ui/w/browse?type=programme');
  await expect(row('Beacon Restoration')).toContainText('Never enriched');
  await expect(row('Coastal Patrol')).toContainText('Never enriched');
});
