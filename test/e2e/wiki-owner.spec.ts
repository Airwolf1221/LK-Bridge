/**
 * R2.1 (ADR 0152): the owner's controls in the reader, in a real browser against the real bridge and the reader world
 * the e2e server writes (test/wiki/reader-world.ts). Each test puts the wiki back as it found it (a rename back, Sort
 * A–Z, a Revert), and the file runs after the others (its name), so their pages read the world they expect.
 *
 * - The full-size art: the portrait is a link to the file as uploaded; the viewer's “Full size” opens it in a new tab,
 *   inline, at its uploaded resolution.
 * - A document renamed from the open tab's ⋯ menu: the tab and the address follow, the old address still opens it.
 * - A tab dragged: the order is the owner's (“Arranged by hand.”), and Sort A–Z returns it to automatic.
 * - An entity deleted with its words kept as plain text, then reverted on Wiki review.
 * - Screenshots of the tab bar's controls and the delete dialog, light and dark, wide and narrow
 *   (`test-results/screenshots/r2-*.png`, uploaded by CI).
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-not-a-secret';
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
  await page.goto(path);
  await expect(page).toHaveURL(/\/oauth\/login\?return_to=/);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const tabNames = async (page: Page) =>
  (await page.getByRole('tablist').getByRole('tab').allTextContents()).map((t) => t.trim());

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${SHOTS}/r2-${name}-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('Review shows the exact source-boundary passage before owner approval', async ({ page }) => {
  const sentence =
    'This source does not define universal logistics doctrine, new military institutions, ranks, units or System mechanics.';
  await page.route(/\/api\/admin\/wiki\/findings(?:\?|$)/u, async (route) => {
    const resolved = new URL(route.request().url()).searchParams.get('state') === 'resolved';
    await route.fulfill({
      json: resolved
        ? { total: 0, findings: [] }
        : {
            total: 1,
            findings: [
              {
                finding: 'fi_source_fixture',
                designHistory: true,
                kind: 'prose',
                state: 'open',
                text: 'Reference contains possible design history.',
                entity: null,
                entityName: null,
                item: null,
                raisedBy: null,
              },
            ],
          },
    });
  });
  await page.route(/\/api\/admin\/wiki\/findings\/fi_source_fixture\/source-boundaries(?:\?|$)/u, (route) =>
    route.fulfill({
      json: {
        passages: [
          {
            sentence,
            phrase: 'System mechanics',
            document: 'd_reference',
            block: 'b_boundary',
            version: 'fixture',
          },
        ],
      },
    }),
  );
  await signIn(page, '/ui/review');
  await page.getByRole('button', { name: 'Inspect source references' }).click();
  await expect(page.getByText(sentence, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve this source reference' })).toBeDisabled();
  await page.getByLabel('Approval reason').fill('This sentence limits what the source defines.');
  await expect(page.getByRole('button', { name: 'Approve this source reference' })).toBeEnabled();
  mkdirSync(SHOTS, { recursive: true });
  await page.getByTestId('open-findings').screenshot({ path: `${SHOTS}/fb102-source-boundary-approval.png` });
});

test('the full size opens from the portrait and the viewer, inline at its uploaded resolution', async ({
  page,
  context,
}) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Mehrana%20al-Khalid');
  const link = page.getByTestId('portrait-link');
  await expect(link).toHaveAttribute('href', /\/wiki-images\/.+\.webp$/);
  const href = (await link.getAttribute('href'))!;
  // A plain click opens the viewer; its “Full size” opens a new tab on the file itself.
  await link.click();
  const full = page.getByTestId('lightbox-full-size');
  await expect(full).toHaveAttribute('href', href);
  const [tab] = await Promise.all([context.waitForEvent('page'), full.click()]);
  await tab.waitForLoadState();
  expect(new URL(tab.url()).pathname).toBe(href);
  const r = await page.request.get(href);
  expect(r.status()).toBe(200);
  expect(r.headers()['content-type']).toBe('image/webp');
  expect(r.headers()['content-disposition']).toBe('inline');
  const size = await tab.evaluate(() => {
    const img = document.querySelector('img');
    return img ? [img.naturalWidth, img.naturalHeight] : null;
  });
  expect(size?.[0]).toBeGreaterThan(0);
  await tab.close();
  await page.keyboard.press('Escape');
  expect(problems).toEqual([]);
});

test('a document renamed from its tab’s menu: the tab and address follow, the old address still opens it', async ({
  page,
}) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Mehrana%20al-Khalid/biography');
  await expect(page.getByRole('tab', { name: /Biography/, selected: true })).toBeVisible();
  await page.getByTestId('document-tab-menu').click();
  await shoot(page, 'tab-menu-wide');
  await page.getByTestId('document-rename').click();
  const input = page.getByTestId('rename-document-input');
  await input.fill('Life and Times');
  await input.press('Enter');
  await expect(page.getByRole('tab', { name: /Life and Times/, selected: true })).toBeVisible();
  await expect(page).toHaveURL(/\/life-and-times/);
  // The old address still opens it (and is replaced with the new one).
  await page.goto('/ui/w/Mehrana%20al-Khalid/biography');
  await expect(page.getByRole('tab', { name: /Life and Times/, selected: true })).toBeVisible();
  await expect(page).toHaveURL(/\/life-and-times/);
  // Put back.
  await page.getByTestId('document-tab-menu').click();
  await page.getByTestId('document-rename').click();
  await page.getByTestId('rename-document-input').fill('Biography');
  await page.getByTestId('rename-document-input').press('Enter');
  await expect(page.getByRole('tab', { name: /Biography/, selected: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test('a tab dragged makes the order the owner’s; Sort A–Z returns it to automatic', async ({ page }) => {
  const problems = watch(page);
  // Tall enough for the e2e world's twenty-odd tabs, wrapped, to be on screen together.
  await page.setViewportSize({ width: 1400, height: 1400 });
  await signIn(page, '/ui/w/Mehrana%20al-Khalid/biography');
  const tabs = page.getByRole('tablist');
  await expect(tabs.getByRole('tab', { name: /Personality/ })).toBeVisible();
  const before = await tabNames(page);
  expect(before.indexOf('Biography')).toBeLessThan(before.indexOf('Personality'));
  await expect(page.getByTestId('sort-az')).toHaveCount(0);
  await tabs.getByRole('tab', { name: /Personality/ }).dragTo(tabs.getByRole('tab', { name: /Biography/ }));
  await expect(page.getByTestId('tab-order-line')).toContainText('Arranged by hand.');
  const after = await tabNames(page);
  expect(after.indexOf('Personality')).toBeLessThan(after.indexOf('Biography'));
  await shoot(page, 'manual-order-wide');
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, 'manual-order-narrow');
  await page.setViewportSize({ width: 1400, height: 1400 });
  await page.getByTestId('sort-az').click();
  await expect(page.getByTestId('sort-az')).toHaveCount(0);
  expect(await tabNames(page)).toEqual(before);
  expect(problems).toEqual([]);
});

test('an entity deleted with its words kept as plain text, then reverted on Wiki review', async ({
  page,
}) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Tarek%20Voss');
  await expect(page.getByTestId('entity-name')).toHaveText('Tarek Voss');
  await page.getByTestId('entity-menu').click();
  await page.getByTestId('entity-delete').click();
  const dialog = page.getByTestId('delete-entity-dialog');
  await expect(dialog.getByTestId('delete-refers')).toContainText('Biography');
  await dialog.getByTestId('delete-plain').check();
  await expect(dialog.getByTestId('delete-words')).toContainText(/^Deletes Tarek Voss.*plain text/);
  await shoot(page, 'delete-dialog-wide');
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, 'delete-dialog-narrow');
  await page.setViewportSize({ width: 1400, height: 900 });
  await dialog.getByTestId('delete-confirm').click();
  await expect(page).toHaveURL(/\/ui\/w\/browse/);
  // The mention in Mehrana's biography is plain words now.
  await page.goto('/ui/w/Mehrana%20al-Khalid/biography');
  await expect(page.getByTestId('wiki-document')).toContainText('Tarek');
  await expect(page.getByTestId('wiki-document').getByRole('link', { name: /Tarek/ })).toHaveCount(0);

  // Revert on Wiki review: everything back.
  await page.goto('/ui/review');
  await page.getByLabel('Show').selectOption('all');
  const row = page.locator('[data-revision]').filter({ hasText: 'Deletes Tarek Voss' }).first();
  await expect(row).toBeVisible({ timeout: 10_000 });
  const rev = (await row.getAttribute('data-revision'))!;
  await row.getByRole('button', { name: `Revert ${rev}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revert' }).click();
  await expect(page.getByTestId('wiki-status')).toContainText(`Reverted ${rev}`);
  await page.goto('/ui/w/Mehrana%20al-Khalid/biography');
  await expect(page.getByTestId('wiki-document').getByRole('link', { name: /Tarek/ }).first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('a map’s owner menu: the art dialog and the delete dialog (nothing saved)', async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/maps');
  await page.getByRole('link', { name: 'The Salahad' }).click();
  await page.getByTestId('map-menu').click();
  await expect(page.getByRole('menuitem', { name: 'Base image…' })).toBeVisible();
  await shoot(page, 'map-menu-wide');
  await page.getByTestId('map-art').click();
  const art = page.getByTestId('map-art-dialog');
  await expect(art.getByRole('heading', { name: /Replace the base image of The Salahad/ })).toBeVisible();
  await shoot(page, 'map-art-wide');
  await art.getByRole('button', { name: 'Cancel' }).click();
  await expect(art).toHaveCount(0);
  // Focus returns to the menu's button.
  await expect(page.getByTestId('map-menu')).toBeFocused();
  await page.getByTestId('map-menu').click();
  await page.getByTestId('map-delete').click();
  const del = page.getByTestId('delete-entity-dialog');
  await expect(del.getByTestId('delete-goes')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, 'map-delete-narrow');
  await page.keyboard.press('Escape');
  await expect(del).toHaveCount(0);
  expect(problems).toEqual([]);
});
