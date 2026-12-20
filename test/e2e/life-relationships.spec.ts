import { expect, test, type Page } from '@playwright/test';
import type { addLifeWorld } from '../wiki/life-world.js';

let world: ReturnType<typeof addLifeWorld>;
test.beforeAll(async ({ request }) => {
  const res = await request.get(
    'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1) + '/wiki-life-world',
  );
  expect(res.ok()).toBe(true);
  world = (await res.json()) as typeof world;
});

async function open(page: Page, tab = '') {
  await page.goto('/ui/w/' + world.person + tab);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('lives')).toBeVisible();
}
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [size, width] of [
  ['desktop', 1440],
  ['phone', 390],
] as const) {
  test.describe(size, () => {
    test.use({
      isMobile: size === 'phone',
      hasTouch: size === 'phone',
      viewport: { width, height: size === 'phone' ? 844 : 1180 },
    });
    test('P-07 · compare lives and follow the phase and intervening events · ' + size, async ({ page }) => {
      const requests: string[] = [];
      page.on('request', (req) => {
        if (req.url().includes('compare-lives?')) requests.push(req.url());
      });
      await open(page);
      const button = page.getByRole('button', { name: 'Compare lives' });
      expect(requests).toHaveLength(0);
      if (size === 'phone') await button.tap();
      else await button.press('Enter');
      const view = page.getByRole('region', { name: 'Compare lives' });
      await expect(view.locator('h3')).toHaveText(['Yue Bailu', 'Tamamo-no-Mae', 'Tamamo']);
      await expect(view.getByText('Keeper of the three seals.')).toHaveCount(1);
      await expect(view).toContainText('She trusts her brother with the keys.');
      await expect(view).not.toContainText('Not a personality passage.');
      await expect(view).toContainText('Estranged');
      await expect(view).toContainText('Joint command');
      await expect(view.locator('img')).toHaveCount(1);
      await view.locator('img').evaluate(async (img: HTMLImageElement) => img.decode());
      await fits(page);
      await view.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await view.screenshot({ path: 'test-results/screenshots/P-07-' + size + '.png' });
      await view.getByRole('link', { name: 'Shared command' }).click();
      await expect(page.locator('#' + world.source)).toContainText('Shared command');
      await page.goBack();
      await expect(view).toBeVisible();
      await view.getByRole('link', { name: 'Personality' }).first().click();
      await expect(page.locator('#' + world.passage)).toContainText('She trusts her brother with the keys.');
      await page.goBack();
      await expect(view).toBeVisible();
      await view.getByRole('link', { name: 'Events between 5A 846 and 5A 862' }).click();
      await expect(page.getByTestId('timeline-vertical')).toContainText('Battle of the river gate');
      expect(new URL(page.url()).searchParams.get('lane')).toBe('e:' + world.person);
      expect(new URL(page.url()).searchParams.get('from')).toBe('5A 846');
      expect(new URL(page.url()).searchParams.get('to')).toBe('5A 862');
    });
    test('P-09 · explore one further person at a date, by keyboard · ' + size, async ({ page }) => {
      await open(page, '/relationships');
      const around = page.getByRole('button', { name: 'Around this person' });
      if (size === 'phone') await around.tap();
      else await around.press('Enter');
      const view = page.getByRole('region', { name: 'Around this person' });
      await expect(view).toContainText('Joint command');
      await page.getByLabel('As of', { exact: true }).fill('5A 920');
      await page.getByLabel('As of', { exact: true }).press('Enter');
      await expect(view).toContainText('Truce');
      await expect(view).not.toContainText('Joint command');
      await expect(view.locator('h4', { hasText: 'Winter council' })).toHaveCount(1);
      const council = view.locator('article', { hasText: 'Winter council' });
      const possible = council.getByRole('listitem').filter({ hasText: 'speaker' });
      await expect(possible).toHaveCSS('border-left-style', 'dotted');
      await expect(possible).toContainText('unknown after 5A 919');
      await expect(council.getByRole('listitem')).toHaveCount(4);
      await council.getByRole('button', { name: /Show remaining participants/ }).press('Enter');
      await expect(council.getByRole('listitem')).toHaveCount(5);
      await view.getByRole('button', { name: 'Expand Ren Guji' }).first().press('Enter');
      await expect(view).toContainText('The eastern watch');
      await expect(view.locator('.tie-centre')).toContainText('Tamamo');
      await fits(page);
      await view.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await view.screenshot({ path: 'test-results/screenshots/P-09-' + size + '.png' });
      await view.getByRole('button', { name: 'Expand Zhuang Fangyi' }).press('Enter');
      await expect(view).toContainText('The northern embassy');
      await expect(view).not.toContainText('The eastern watch');
      await view.getByRole('button', { name: 'Read as sentences' }).press('Enter');
      await expect(view).toContainText('Ren Guji is recorded as brother in The river oath.');
      await view.getByRole('button', { name: 'Family only' }).press('Enter');
      await expect(view).not.toContainText('Winter council');
      await expect(view).toContainText('The river oath');
      await fits(page);
      await page.getByRole('button', { name: 'Show all roles' }).click();
      await page.getByLabel('As of', { exact: true }).fill('5A 840');
      await page.getByLabel('As of', { exact: true }).press('Enter');
      await expect(view).toContainText('Shared command');
      await expect(view).not.toContainText('Winter council');
      await expect(view.locator('.tie-centre')).toContainText('Life 1');
    });
  });
}
