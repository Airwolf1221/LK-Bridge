/**
 * R2.2 (ADR 0152, parts 6 and 7): small pages, descriptions and the link preview, in a real browser against the real
 * bridge and the reader world the e2e server writes (with Ahd al-Shuala, a ceremony that is a stub with nothing). The
 * file runs last (its name), so the descriptions it writes reach no other spec.
 *
 * - Ahd al-Shuala: no stub notice, no empty tab, no tab bar; “Add a description” opens the editor where the notice was;
 *   saved, the words stand at the top and the stub badge goes. Add carries “An image” and “A document”.
 * - The link preview: a mouse resting on a link shows the card (name, type, description) below it; Escape closes it;
 *   on a phone (touch) it never shows.
 * - Screenshots, light and dark, wide and narrow (`test-results/screenshots/r2-small-page-*.png`,
 *   `r2-preview-card-*.png`), uploaded by CI.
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

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `${SHOTS}/r2-${name}-${scheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Writes the open page's (first) description in the editor “Add a description” opens. */
async function describeHere(page: Page, words: string) {
  await page.getByTestId('add-description').first().click();
  const editor = page.getByTestId('doc-editor');
  await expect(editor).toBeVisible();
  await editor.locator('.ProseMirror').click();
  await page.keyboard.type(words);
  await page.keyboard.press('Control+s');
  await expect(editor.getByRole('status').filter({ hasText: 'Saved as' })).toBeVisible();
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('doc-editor')).toHaveCount(0);
}

test('Ahd al-Shuala: a small page with no empty tab, its description added in place', async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Ahd%20al-Shuala');
  await expect(page.getByTestId('entity-name')).toHaveText('Ahd al-Shuala');
  await expect(page.getByTestId('stub-note')).toHaveCount(0);
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.locator('.entity-type')).toContainText('stub');
  const add = page.getByTestId('sidebar-add');
  await expect(add.getByTestId('add-image')).toHaveText('An image');
  await expect(add.getByTestId('add-document')).toHaveText('A document');
  await expect(page.getByTestId('add-description')).toHaveText('Add a description');
  await shoot(page, 'small-page-before-wide');

  await describeHere(page, 'A covenant renewed each spring, its torches carried through Ashar City at dusk.');
  await expect(page.getByTestId('description-text')).toContainText('A covenant renewed each spring');
  await expect(page.locator('.entity-type')).not.toContainText('stub');
  await shoot(page, 'small-page-wide');

  // “An image” opens the art import with Ahd al-Shuala named; Escape closes it and gives focus back.
  await add.getByTestId('add-image').click();
  const dialog = page.getByTestId('import-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Ahd al-Shuala');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(add.getByTestId('add-image')).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await shoot(page, 'small-page-narrow');
  expect(problems).toEqual([]);
});

test('the link preview: on a mouse’s hover, below the link; Escape closes it; never on touch', async ({
  page,
  browser,
}) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Tarek%20Voss');
  await describeHere(
    page,
    'A duellist of the Ashari court, who fought Mehrana at Red Ford and lived to tell of it.',
  );

  await page.goto('/ui/w/Mehrana%20al-Khalid/biography');
  const link = page.getByTestId('wiki-document').getByRole('link', { name: 'Tarek', exact: true });
  await link.hover();
  const card = page.getByTestId('link-preview');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Tarek Voss');
  await expect(card).toContainText('Character');
  await expect(card).toContainText('A duellist of the Ashari court');
  // It stands clear of the link's line.
  const l = (await link.boundingBox())!;
  const c = (await card.boundingBox())!;
  expect(c.y >= l.y + l.height || c.y + c.height <= l.y).toBe(true);
  await shoot(page, 'preview-card-wide');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  // On a phone: a touch never shows it.
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    storageState: await page.context().storageState(),
  });
  const mobile = await phone.newPage();
  await mobile.goto('/ui/w/Mehrana%20al-Khalid/biography');
  const touched = mobile.getByTestId('wiki-document').getByRole('link', { name: 'Tarek', exact: true });
  await touched.hover();
  await mobile.waitForTimeout(1000);
  await expect(mobile.getByTestId('link-preview')).toHaveCount(0);
  await phone.close();

  // A narrow desktop window still has a mouse: the card fits inside it.
  await page.setViewportSize({ width: 600, height: 900 });
  await link.hover();
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(600);
  await shoot(page, 'preview-card-narrow');
  expect(problems).toEqual([]);
});
