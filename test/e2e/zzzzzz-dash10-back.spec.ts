/**
 * DASH-10: going back from a result to Browse, Search or Geography lands where the reader was: the same row at the same
 * height, the same results shown (Search's “Show more” kept), and Geography's branches still open. Eighty waymarks in
 * the Waymark Reach (`/wiki-dash10-places`) give each list enough rows to scroll. Named to run last: the waymarks would
 * change the counts other browser tests read.
 */
import { expect, test, type Page } from '@playwright/test';

const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);

async function signIn(page: Page, path: string) {
  expect((await page.request.get(control + '/wiki-dash10-places')).ok()).toBeTruthy();
  await page.setViewportSize({ width: 1100, height: 560 });
  await page.goto('/ui/' + path);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Scrolls a row to just under the header and returns the place the list saved: its first row, and that row's height. */
async function readAt(page: Page, name: string) {
  const row = page.locator('[data-live-row]').filter({ has: page.getByRole('link', { name, exact: true }) });
  await row.first().evaluate((el) => {
    const line = document.querySelector('.reader-header')?.getBoundingClientRect().bottom ?? 0;
    window.scrollBy(0, el.getBoundingClientRect().top - line + 7.5);
  });
  const anchor = () =>
    page.evaluate(
      () =>
        (history.state as { listPlace?: { anchors: { id: string; y: number }[] } } | null)?.listPlace
          ?.anchors[0],
    );
  // Saved once the scroll has settled (at most half a second after it).
  await expect.poll(async () => (await anchor())?.y ?? Infinity).toBeLessThan(400);
  const saved = (await anchor())!;
  return { row: page.locator(`[data-live-row="${saved.id}"]`), y: saved.y };
}

async function backAndCheck(page: Page, name: string, at: { row: ReturnType<Page['locator']>; y: number }) {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
  await page.goBack();
  await expect(at.row).toBeVisible();
  await expect.poll(() => at.row.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(at.y, 0);
}

test('DASH-10 Back keeps the place in Browse', async ({ page }) => {
  await signIn(page, 'w/browse?type=place&text=waymark');
  await expect(page.getByTestId('browse-list')).toContainText('Waymark 060');
  const at = await readAt(page, 'Waymark 040');
  await backAndCheck(page, 'Waymark 041', at);
});

test('DASH-10 Back keeps the place in Search, with more shown', async ({ page }) => {
  await signIn(page, 'w/search?q=waymark');
  const results = page.getByTestId('search-results');
  await expect(results).toContainText('Waymark');
  await expect(page.getByTestId('search-total-names')).toHaveText('20 of 81');
  await page.getByRole('button', { name: 'Show 20 more of 61' }).first().click();
  await expect(page.getByTestId('search-total-names')).toHaveText('40 of 81');
  const last = page.locator('[data-live-row]').nth(35);
  const name = (await last.getByRole('link').first().textContent())!;
  const at = await readAt(page, name);
  await backAndCheck(page, name, at);
  await expect(page.getByTestId('search-total-names')).toHaveText('40 of 81');
});

test('DASH-10 Back keeps the place in Geography, its branches open', async ({ page }) => {
  await signIn(page, 'w/geography');
  await page.getByRole('button', { name: 'Open Waymark Reach' }).click();
  await expect(page.getByRole('link', { name: 'Waymark 050', exact: true })).toBeVisible();
  const at = await readAt(page, 'Waymark 030');
  await backAndCheck(page, 'Waymark 031', at);
  await expect(page.getByRole('button', { name: 'Close Waymark Reach' })).toBeVisible();
});
