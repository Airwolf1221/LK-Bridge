import { expect, test } from '@playwright/test';

test('Start this map uses the main portrait and opens the same entity in the editor', async ({ page }) => {
  const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);
  const seed = await page.request.get(control + '/wiki-empty-map');
  expect(seed.ok(), await seed.text()).toBeTruthy();
  const { map } = (await seed.json()) as { map: string };
  await page.goto('/ui/w/Salahad%20Coast');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('No map yet', { exact: true })).toBeVisible();
  await expect(page.getByText('The Salahad, painted', { exact: true }).first()).toBeVisible();
  await page
    .getByTestId('portrait-link')
    .locator('img')
    .evaluate((img: HTMLImageElement) => img.decode());
  await page.screenshot({ path: 'test-results/screenshots/no-map.png', fullPage: true });
  await page.getByRole('button', { name: 'Start map' }).click();
  const form = page.getByRole('form', { name: 'Start this map' });
  await expect(form.getByText('The Salahad, painted', { exact: true })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Start this map' })).toBeEnabled();
  await page.screenshot({ path: 'test-results/screenshots/start-map.png', fullPage: true });
  await form.getByRole('button', { name: 'Start this map' }).click();
  await expect(page).toHaveURL(new RegExp('/w/map/' + map + '\\?.*edit=1'));
  await expect(page.getByRole('radio', { name: 'Pin' })).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/map-editor.png' });
});
