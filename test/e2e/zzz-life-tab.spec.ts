/**
 * FB-147 (the owner's decision of 22 December 2026): a person's Life tab in the real reader, on a phone and a desktop,
 * light and dark: at an old date it opens at the chapter holding it; a character with one name is one chapter; a link
 * followed and Back return to the same place.
 */
import { expect, test, type Page } from '@playwright/test';
import type { addLifeTabWorld } from '../wiki/life-tab-world.js';

let world: ReturnType<typeof addLifeTabWorld> & { address: string };
test.beforeAll(async ({ request }) => {
  const res = await request.get(
    'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1) + '/wiki-life-tab-world',
  );
  expect(res.ok()).toBe(true);
  world = (await res.json()) as typeof world;
});

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
}
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [size, width] of [
  ['desktop', 1440],
  ['phone', 390],
] as const)
  for (const scheme of ['light', 'dark'] as const)
    test.describe(`${size} ${scheme}`, () => {
      test.use({
        isMobile: size === 'phone',
        hasTouch: size === 'phone',
        viewport: { width, height: size === 'phone' ? 844 : 1000 },
        colorScheme: scheme,
      });
      test(`FB-147 · the Life tab at an old date, a link and back · ${size} ${scheme}`, async ({ page }) => {
        await open(page, `/ui/w/${world.address}/life?asOf=${encodeURIComponent('5A 850')}`);
        const tab = page.getByTestId('life-tab');
        await expect(tab).toBeVisible();
        const now = tab.getByRole('region', { name: 'Kira Tal' });
        await expect(now).toContainText('At 5A 850');
        await expect(now).toContainText('Still Empress of Tianluo');
        // It opens at the chapter holding the date.
        await expect(now).toBeInViewport();
        await expect(tab.locator('details').nth(1)).not.toHaveAttribute('open', '');
        await fits(page);
        await page.screenshot({ path: `test-results/screenshots/FB-147-${size}-${scheme}.png` });
        // A link followed, and Back to the same place.
        const before = await page.evaluate(() => window.scrollY);
        await now.getByRole('link', { name: 'Tianluo', exact: true }).click();
        await expect(page).toHaveURL(/\/ui\/w\/tianluo/);
        await page.goBack();
        await expect(tab.getByRole('region', { name: 'Kira Tal' })).toBeVisible();
        // Within a pixel: the place is kept as a fraction of a pixel and the window scrolls by whole ones.
        await expect
          .poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - before))
          .toBeLessThanOrEqual(1);
        // The rest of a chapter's events open in place.
        const earlier = tab.getByRole('region', { name: 'Aria Solenne' });
        await earlier.getByRole('button', { name: 'and 3 more events' }).click();
        await expect(earlier.getByRole('list', { name: 'More events' })).toContainText('The long winter');
      });
      test(`FB-147 · a character with one name is one chapter · ${size} ${scheme}`, async ({ page }) => {
        await open(page, `/ui/w/${world.address}/life`);
        const tab = page.getByTestId('life-tab');
        const second = tab.locator('details').nth(1);
        await expect(second).toHaveAttribute('open', '');
        await expect(second.getByRole('heading', { level: 3 })).toHaveCount(1);
        await expect(second.getByRole('region', { name: 'Seren' })).toContainText('Now, 5A 931');
        await fits(page);
      });
    });
