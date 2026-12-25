/**
 * FB-140 (ADR 0162): deleting images for good, through the bin, in a real browser against the real bridge, at a phone's
 * width: two pictures imported for the purpose (nothing else uses them), selected in the Gallery, "Delete for good…"
 * (the dialog lists their uses: none), into the bin; the Bin view lists them; one taken out of the bin; the other
 * deleted now (asked twice), then the first deleted from its own page with "Delete now". The file runs last (its name),
 * so no other spec sees what it deletes. Screenshots, light and dark (`test-results/screenshots/fb140-*.png`), uploaded
 * by CI.
 *
 * #385: the image's own page, under the dialog, waits for the dialog to close before it reads again. It used to read
 * the deleted image at once (a 404, twice: its gallery read and its enrichment), racing the Close that leaves the page.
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
    await page.screenshot({ path: `${SHOTS}/fb140-${name}-${scheme}.png`, fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** #385: counts the live stream's `wiki` events, so the test knows when the bridge has told the page of a change. */
async function countWikiEvents(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __wikiEvents: number };
    w.__wikiEvents = 0;
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(...a: ConstructorParameters<typeof Real>) {
        super(...a);
        this.addEventListener('wiki', () => void w.__wikiEvents++);
      }
    };
  });
  return () => page.evaluate(() => (window as unknown as { __wikiEvents: number }).__wikiEvents);
}

test('FB-140 the dialog, the bin and Delete now, at a phone’s width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const wikiEvents = await countWikiEvents(page);
  const problems = watch(page);
  await signIn(page, 'w/gallery');
  await expect(page.getByTestId('gallery-page')).toBeVisible();

  // Two pictures, imported for the purpose.
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const files = await Promise.all(
    [
      ['Spare sketch north.png', '#8a4f7d'],
      ['Spare sketch south.png', '#4f8a5c'],
    ].map(async ([name, colour]) => ({
      name: name!,
      mimeType: 'image/png',
      buffer: await sharp({ create: { width: 240, height: 300, channels: 3, background: colour! } })
        .png()
        .toBuffer(),
    })),
  );
  await page.locator('input[type=file]').setInputFiles(files);
  await page.getByRole('button', { name: 'Import 2', exact: true }).click();
  await expect(page.getByTestId('import-status')).toContainText('done');
  await page.getByTestId('import-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.gallery-name').filter({ hasText: 'Spare sketch north' })).toBeVisible();

  // Selected in the Gallery: Delete for good… lists their uses, and offers the bin or now.
  await page.getByRole('button', { name: 'Select Spare sketch north' }).click();
  await page.getByRole('button', { name: 'Select Spare sketch south' }).click();
  await page.getByTestId('bulk-delete').click();
  const dialog = page.getByTestId('delete-images-dialog');
  await expect(dialog.getByRole('heading')).toHaveText('Delete 2 images for good?');
  await expect(dialog.getByTestId('delete-images-uses')).toContainText('Spare sketch north');
  await expect(dialog.getByTestId('delete-images-uses')).toContainText('Nothing uses it.');
  await expect(dialog).toContainText('its copy on Drive goes too, at the next off-site run.');
  await expect(dialog.getByRole('button', { name: 'Put in the bin (seven days)' })).toBeVisible();
  await shoot(page, 'dialog');
  await dialog.getByRole('button', { name: 'Put in the bin (seven days)' }).click();
  await expect(dialog.getByTestId('delete-images-done')).toContainText('are in the bin until');
  // DASH-5: one revision for each, so each has its own Revert, and all of them can be taken out at once.
  await expect(dialog.getByTestId('delete-images-done')).toContainText('each with its own Revert on Review');
  await expect(dialog.getByRole('button', { name: 'Take all of these out' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.gallery-name').filter({ hasText: 'Spare sketch north' })).toHaveCount(0);

  // The Bin view lists both, with when they go.
  await page.getByTestId('gallery-bin').click();
  const bin = page.getByTestId('bin-view');
  const waiting = bin.getByRole('list', { name: 'Images in the bin' });
  await expect(waiting.getByRole('listitem')).toHaveCount(2);
  await expect(waiting).toContainText(/goes on \d{1,2} [A-Z][a-z]+ \d{4}/);
  await shoot(page, 'bin');

  // One taken out of the bin: back in the Gallery.
  const north = waiting.getByRole('listitem').filter({ hasText: 'Spare sketch north' });
  await north.getByRole('button', { name: 'Take out of the bin' }).click();
  await expect(waiting.getByRole('listitem')).toHaveCount(1);

  // The other deleted now: asked a second time, then listed by name and date, with no picture.
  const south = waiting.getByRole('listitem').filter({ hasText: 'Spare sketch south' });
  await south.getByRole('button', { name: 'Delete now' }).click();
  const confirm = bin.getByTestId('bin-confirm');
  await expect(confirm).toContainText('This cannot be undone.');
  await shoot(page, 'delete-now');
  await confirm.getByRole('button', { name: 'Delete Spare sketch south for good now' }).click();
  await expect(bin.getByRole('region', { name: 'Deleted for good' })).toContainText('Spare sketch south');
  // FB-140 part 2: off-site copies are not set up on this server, so its Drive copy shows as waiting.
  await expect(bin.getByRole('region', { name: 'Deleted for good' }).getByTestId('bin-drive')).toHaveText(
    '· Waiting for the next off-site run',
  );
  await expect(bin.getByText('Nothing is in the bin.')).toBeVisible();

  // The first, from its own page: Delete now in the dialog asks a second time too.
  await page.getByTestId('gallery-bin').click();
  await page
    .locator('.gallery-tile')
    .filter({ hasText: 'Spare sketch north' })
    .getByRole('link', { name: 'Page' })
    .click();
  await page.getByTestId('image-delete').click();
  const own = page.getByTestId('delete-images-dialog');
  await expect(own.getByRole('heading')).toHaveText('Delete Spare sketch north for good?');
  await own.getByRole('button', { name: 'Delete now' }).click();
  await expect(own.getByTestId('delete-now-confirm')).toContainText('This cannot be undone.');
  const before = await wikiEvents();
  await own.getByRole('button', { name: 'Delete for good now' }).click();
  await expect(own.getByTestId('delete-images-done')).toContainText(
    'Spare sketch north was deleted for good.',
  );
  // #385: told of the deletion, the page under the dialog does not read the image again while it is open (the
  // reader's live queue runs a change at most 65 ms after it comes, and a view at most once a second).
  await expect.poll(wikiEvents).toBeGreaterThan(before);
  await page.waitForTimeout(1_200);
  expect(problems).toEqual([]);
  await own.getByRole('button', { name: 'Close' }).click();
  // Closed, the page it was on is gone: the Gallery's Bin, where it is listed.
  await expect(page).toHaveURL(/\/w\/gallery\?view=bin$/);
  await expect(page.getByTestId('bin-view').getByRole('region', { name: 'Deleted for good' })).toContainText(
    'Spare sketch north',
  );
  expect(problems).toEqual([]);
});
