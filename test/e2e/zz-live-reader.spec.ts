import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);
const bio = '/ui/w/fangyi/biography';
async function open(page: Page) {
  await page.goto(bio);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('wiki-document')).toContainText('Entry 6.4.');
  await expect(page.locator('.reader-live')).toContainText('Live');
}
test.beforeEach(async ({ request }) => {
  expect((await request.get(control + '/wiki-live-reader')).ok()).toBe(true);
});
test('Fangyi’s Biography keeps the passage, offset, tab and copied heading', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await open(page);
  const passage = page.getByText(/^Entry 6\.4\./);
  const top = () => passage.evaluate((el) => el.getBoundingClientRect().top);
  await passage.evaluate((el) => {
    window.scrollBy(
      0,
      el.getBoundingClientRect().top -
        document.querySelector('.reader-header')!.getBoundingClientRect().bottom +
        7,
    );
  });
  await expect
    .poll(() =>
      page.evaluate(() => (history.state as { readerPlace?: { block: string } } | null)?.readerPlace?.block),
    )
    .toBe(await passage.getAttribute('id'));
  const y = await top();
  await page.reload();
  await expect.poll(top).toBeCloseTo(y, 0);
  // Simulate Duplicate tab by opening an independent page with the copied history entry.
  const duplicate = await page.context().newPage();
  await duplicate.setViewportSize(page.viewportSize()!);
  await duplicate.addInitScript(
    (state: unknown) => history.replaceState(state, ''),
    await page.evaluate(() => history.state as unknown),
  );
  await duplicate.goto(page.url());
  await expect
    .poll(() => duplicate.getByText(/^Entry 6\.4\./).evaluate((el) => el.getBoundingClientRect().top))
    .toBeCloseTo(y, 0);
  await duplicate.close();
  // An image acquires its intrinsic height after the return.
  await page
    .getByTestId('wiki-document')
    .locator('img')
    .first()
    .evaluate((el) => {
      el.style.height = '640px';
    });
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expect.poll(top).toBeCloseTo(y, 0);
  await page.getByRole('tab', { name: 'Notes' }).evaluate((e: HTMLElement) => e.click());
  await expect(page.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect.poll(top).toBeCloseTo(y, 0);
  const title = 'The Conduit Ordeal';
  await page.getByTestId('contents-column').getByRole('link', { name: title }).click();
  const heading = page.getByRole('heading', { name: title, exact: true });
  const atHeading = () =>
    heading.evaluate((el) =>
      Math.abs(
        el.getBoundingClientRect().top -
          document.querySelector('.reader-header')!.getBoundingClientRect().bottom,
      ),
    );
  await expect.poll(atHeading).toBeLessThan(50);
  await expect(page).toHaveURL(/#the-conduit-ordeal$/);
  await page.reload();
  await expect.poll(atHeading).toBeLessThan(50);
  await page.goto('about:blank');
  await page.goto(bio + '#voyage-9');
  await expect(page.getByRole('heading', { name: 'Voyage 9', exact: true })).toBeInViewport();
});
test('a conflicting passage shows the new words and leaves the draft alone', async ({ page, browser }) => {
  const reader = await browser.newPage();
  try {
    await open(page);
    await open(reader);
    for (const tab of [reader, page]) {
      await tab.getByText(/^Entry 4\.1\./).click();
      await expect(tab.getByTestId('doc-editor').locator('.ProseMirror')).toBeVisible();
      await tab.keyboard.press('End');
      await tab.keyboard.type(tab === reader ? ' Private draft.' : ' The ships returned.');
    }
    await page.keyboard.press('Control+s');
    await expect(reader.locator('.live-conflict')).toContainText(
      'This passage changed while you were editing',
    );
    await expect(reader.locator('.live-conflict')).toContainText('The ships returned.');
    const draft = reader.getByTestId('doc-editor').locator('.ProseMirror');
    await expect(draft).toContainText('Private draft.');
    await expect(draft).not.toContainText('The ships returned.');
  } finally {
    await reader.close();
  }
});
test('two independent sessions see a passage, a sidebar fact and a tab rename without a reload', async ({
  page,
  browser,
}) => {
  const reader = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await open(page);
    await open(reader);
    const doc = reader.getByTestId('wiki-document');
    await reader.evaluate(() => (document.body.dataset.original = 'yes'));
    mkdirSync('test-results/screenshots', { recursive: true });
    await reader.screenshot({ path: 'test-results/screenshots/r31-before.png' });
    await page.getByText(/^Entry 1\.1\./).click({ position: { x: 5, y: 5 } });
    const editor = page.getByTestId('doc-editor');
    await expect(editor.locator('.ProseMirror')).toBeVisible();
    await page.keyboard.press('Home');
    await page.keyboard.type('The beacon shone. ');
    await page.keyboard.press('Control+s');
    await expect(editor.getByRole('status').filter({ hasText: 'Saved as' })).toBeVisible();
    await expect(doc).toContainText('The beacon shone.');
    await reader.screenshot({ path: 'test-results/screenshots/r31-after.png' });
    // Insert enough text above the other session's place to force a reflow.
    const passage = reader.getByText(/^Entry 6\.4\./);
    const top = () => passage.evaluate((el) => el.getBoundingClientRect().top);
    await passage.evaluate((el) =>
      window.scrollBy(
        0,
        el.getBoundingClientRect().top -
          document.querySelector('.reader-header')!.getBoundingClientRect().bottom +
          7,
      ),
    );
    const y = await top();
    await page.keyboard.insertText('The crew lowered the sails and waited by the quay. '.repeat(5));
    await page.keyboard.press('Control+s');
    await expect(doc).toContainText('The crew lowered the sails');
    await expect.poll(top).toBeCloseTo(y, 0);
    await reader.evaluate(() => window.scrollTo(0, 0));
    await editor.getByRole('button', { name: 'Done' }).click();
    const side = page.getByTestId('entity-side');
    await side
      .locator('.fact-editable', { hasText: 'Harbour keeper' })
      .getByRole('button', { name: /Edit / })
      .click();
    const fact = page.getByTestId('fact-editor');
    await fact.getByRole('textbox', { name: 'Title', exact: true }).fill('Harbour master');
    await fact.getByRole('button', { name: 'Save' }).click();
    await expect(reader.getByTestId('entity-side')).toContainText('Harbour master');
    await page.getByTestId('document-tab-menu').click();
    await page.getByTestId('document-rename').click();
    const input = page.getByTestId('rename-document-input');
    await input.fill('Sea journals');
    await input.press('Enter');
    await expect(reader.getByRole('tab', { name: /Sea journals/, selected: true })).toBeVisible();
    await expect(reader).toHaveURL(/sea-journals/);
    await expect(reader.locator('body')).toHaveAttribute('data-original', 'yes');
  } finally {
    await reader.close();
  }
});
