/**
 * FB-146, part 2 (issue #272): a revision's loose ends on Review in the real dashboard, on a phone and a desktop, light
 * and dark. An agent moved a coronation by five days (`/wiki-loose-ends`), and two passages still give the old date:
 * the revision shows “2 loose ends”, which opens to each passage with the old date marked and its links, then “Worth
 * reading”, and the page never scrolls sideways. Nothing is closed here (the four runs share the revision); the actions
 * are tested in test/wiki/fb-146-review.test.ts and test/ui/fb-146-review-ui.test.tsx. Named to run last: the
 * revision would change what other browser tests find on Review.
 */
import { expect, test, type Page } from '@playwright/test';

const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);
let revision: string;
test.beforeAll(async ({ request }) => {
  const res = await request.get(control + '/wiki-loose-ends');
  expect(res.ok()).toBe(true);
  revision = ((await res.json()) as { revision: string }).revision;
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
      test(`FB-146 · a revision's loose ends on Review · ${size} ${scheme}`, async ({ page }) => {
        await open(page, '/ui/review');
        const row = page.locator(`[data-revision="${revision}"]`);
        await expect(row).toBeVisible();
        const line = row.getByTestId('loose-ends');
        await expect(line).toContainText('2 loose ends');
        await line.getByText('2 loose ends').click();
        const list = row.getByTestId('loose-ends-open');
        await expect(list.getByRole('listitem')).toHaveCount(2);
        await expect(list.getByTestId('old-value').first()).toBeVisible();
        await expect(list.getByRole('link', { name: 'Read it' }).first()).toHaveAttribute('href', /#b_/);
        await expect(list.getByRole('link', { name: 'Open in the editor' }).first()).toHaveAttribute(
          'href',
          /\?edit=d_/,
        );
        await expect(list.getByRole('button', { name: /^Fine as it is/ }).first()).toBeVisible();
        await expect(row.getByRole('button', { name: 'All fine' })).toBeVisible();
        await expect(row.getByTestId('worth-reading')).toContainText('Worth reading');
        await fits(page);
        await row.screenshot({ path: `test-results/screenshots/FB-146-${size}-${scheme}.png` });
      });
    });
