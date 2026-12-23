/**
 * FB-148 (the owner's decision of 22 December 2026): an image's credits in a real browser against the real bridge, at
 * a phone's width: a picture imported for the purpose with its batch's Artist, whose tile says “Art by …”; its page's
 * Credits section, a source added in place; the viewer's line; the Gallery's filter by artist and “No artist recorded”;
 * the bulk change setting a second picture's artist. The file runs after the others (its name), so none counts what it
 * imports. Screenshots, light and dark (`test-results/screenshots/fb148-*.png`), uploaded by CI. Artists are invented.
 */
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
import { expect, test, type Page } from '@playwright/test';

const SHOTS = 'test-results/screenshots';

function watch(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || /content security policy|refused to/i.test(m.text()))
      problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && r.status() !== 401)
      problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url()}`);
  });
  return problems;
}

async function signIn(page: Page, path: string) {
  await page.goto('/ui/' + path);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.reader-live')).toContainText('Live');
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${SHOTS}/fb148-${name}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

const picture = async (name: string, colour: string) => ({
  name,
  mimeType: 'image/png',
  buffer: await sharp({ create: { width: 240, height: 300, channels: 3, background: colour } })
    .png()
    .toBuffer(),
});

test('FB-148 the Credits section, the viewer’s line, the filter and the bulk change, at a phone’s width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const problems = watch(page);
  await signIn(page, 'w/gallery');
  await expect(page.getByTestId('gallery-page')).toBeVisible();

  // Imported with the batch's Artist: the tile says who made it.
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles([await picture('Credit study east.png', '#6d4f8a')]);
  await page.getByTestId('import-dialog').getByLabel('Artist').fill('Orrin Vale (pixiv24681357)');
  await page.getByRole('button', { name: 'Import 1', exact: true }).click();
  await expect(page.getByTestId('import-status')).toContainText('done');
  await page.getByTestId('import-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  const east = page.locator('figure').filter({ hasText: 'Credit study east' });
  await expect(east.getByTestId('art-credit')).toHaveText('Art by Orrin Vale (pixiv24681357)');
  await shoot(page, 'gallery-tiles');

  // The viewer's line.
  await east.getByRole('button', { name: 'View' }).click();
  const box = page.getByTestId('lightbox');
  await expect(box.getByTestId('art-credit')).toHaveText('Art by Orrin Vale (pixiv24681357)');
  await shoot(page, 'viewer');
  await box.getByRole('button', { name: 'Close' }).click();

  // The image's page: the Credits section, a source added in place.
  await east.getByRole('link', { name: 'Page' }).click();
  const credits = page.getByTestId('image-credits');
  await expect(credits).toContainText('Orrin Vale (pixiv24681357)');
  await credits.getByLabel('Add a source').fill('https://example.test/works/24681357');
  await credits.getByRole('button', { name: 'Save the source' }).click();
  await expect(credits.getByRole('link', { name: 'https://example.test/works/24681357' })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await shoot(page, 'credits');

  // The filter by artist, and “No artist recorded”; then the bulk change sets a second picture's artist.
  await page.goto('/ui/w/gallery');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.locator('input[type=file]').setInputFiles([await picture('Credit study west.png', '#8a7d4f')]);
  await page.getByRole('button', { name: 'Import 1', exact: true }).click();
  await expect(page.getByTestId('import-status')).toContainText('done');
  await page.getByTestId('import-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('artist-filter').selectOption({ label: 'No artist recorded' });
  await expect(page.locator('.gallery-name').filter({ hasText: 'Credit study west' })).toBeVisible();
  await expect(page.locator('.gallery-name').filter({ hasText: 'Credit study east' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Select Credit study west' }).click();
  const bar = page.getByTestId('bulk-bar');
  await bar.getByLabel('Their credit').fill('Orrin Vale (pixiv24681357)');
  await bar.getByRole('button', { name: 'Set' }).click();
  // It has an artist now, so it leaves the list of those with none.
  await expect(page.locator('.gallery-name').filter({ hasText: 'Credit study west' })).toHaveCount(0);
  await page.getByTestId('artist-filter').selectOption({ label: 'Orrin Vale (pixiv24681357) (2)' });
  await expect(page.locator('.gallery-name').filter({ hasText: /Credit study (east|west)/ })).toHaveCount(2);
  await shoot(page, 'filter');
  expect(problems).toEqual([]);
});
