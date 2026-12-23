/**
 * FLAKE-1: the reader keeps its place (`ui/src/reader/place.ts`) without moving an open form and without learning a
 * rounding. Each of these fails every time without the fix, whatever the machine's speed: they change the page at
 * known moments rather than waiting for a race.
 *
 * - An open form stays put when the document beside it grows: while the owner's form is open, the page isn't scrolled to
 *   hold the passage still (the form is what the owner is reading); once it closes, the passage is held again.
 * - A late image doesn't move the saved place: the scroll the browser makes when an image above the place gets its
 *   height (rounded to a whole pixel) is put back, never saved, so twenty reloads leave the place where it was.
 * - A small real scroll is still remembered: 3 px and 300 px each become the new place.
 *
 * They use Fangyi's page from the live reader's world (`/wiki-live-reader`), after `zz-live-reader.spec.ts` may have
 * renamed its Biography and its title fact, so they find both by what doesn't change.
 */
import { expect, test, type Page } from '@playwright/test';

const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);
const fangyi = '/ui/w/fangyi';

interface Saved {
  block: string;
  offset: number;
}

async function open(page: Page) {
  await page.goto(fangyi);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Biography, or Sea journals once renamed (then after Notes, in the automatic order).
  await page.getByRole('tab', { name: /Biography|Sea journals/ }).click();
  await expect(page.getByTestId('wiki-document')).toContainText('Entry 6.4.');
}

const saved = (page: Page) =>
  page.evaluate(() => (history.state as { readerPlace?: Saved } | null)?.readerPlace ?? null);

/** Two frames: whatever a change of size sets off (the resize observer, a scroll it makes) has happened. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );

/** How far the saved passage is from where the saved place puts it: 0 once the place is restored. */
const offPlace = (page: Page) =>
  page.evaluate(() => {
    const p = (history.state as { readerPlace?: Saved } | null)?.readerPlace;
    const el = p?.block ? document.getElementById(p.block) : null;
    if (!p || !el) return Infinity;
    const line = document.querySelector('.reader-header')!.getBoundingClientRect().bottom;
    return Math.abs(el.getBoundingClientRect().top - line + p.offset);
  });

/** Brings a passage to just under the header, 7.4 px past its top (a place with a fraction, as a reader's often is). */
async function readAt(page: Page, text: RegExp) {
  const passage = page.getByText(text);
  await passage.evaluate((el) => {
    const line = document.querySelector('.reader-header')!.getBoundingClientRect().bottom;
    window.scrollBy(0, el.getBoundingClientRect().top - line + 7.4);
  });
  const id = await passage.getAttribute('id');
  await expect.poll(async () => (await saved(page))?.block).toBe(id);
  return passage;
}

test.beforeEach(async ({ request }) => {
  expect((await request.get(control + '/wiki-live-reader')).ok()).toBe(true);
});

test('FLAKE-1 an open form stays put when the document beside it grows', async ({ page }) => {
  // Short enough that the fact's form doesn't fit below its row: opening it scrolls the page (W4c.4's `intoView`).
  await page.setViewportSize({ width: 1440, height: 600 });
  await open(page);
  const row = page
    .getByTestId('entity-side')
    .locator('.fact-editable', { hasText: /Harbour/ })
    .first();
  await expect(row).toBeVisible();
  // The row low in the window, as the owner finds it; that scroll kept as a place before the place is cleared.
  const low = await row.evaluate((el) =>
    Math.round(el.getBoundingClientRect().bottom + scrollY - innerHeight + 4),
  );
  if (low > 0) {
    await page.evaluate((y) => window.scrollTo(0, y), low);
    await expect.poll(async () => (await saved(page))?.block ?? '').toMatch(/^b_/);
  }
  await page.evaluate(() => {
    const { readerPlace: _, ...rest } = (history.state ?? {}) as { readerPlace?: unknown };
    history.replaceState(rest, '');
  });
  const was = await page.evaluate(() => scrollY);
  await row.getByRole('button', { name: /^Edit / }).click();
  const form = page.getByTestId('fact-editor');
  await expect(form).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => scrollY), 'opening the form scrolls it into view')
    .toBeGreaterThan(was);
  // The scroll is learnt as the reader's place: a passage of the document beside the form.
  await expect.poll(async () => (await saved(page))?.block ?? '').toMatch(/^b_/);
  const place = (await saved(page))!;
  const headerFoot = () =>
    page.evaluate(() => document.querySelector('.reader-header')!.getBoundingClientRect().bottom);
  const formTop = () => form.evaluate((el) => el.getBoundingClientRect().top);
  const top = await formTop();
  expect(top).toBeGreaterThanOrEqual(await headerFoot());

  // Something above the place grows: first by 20 px, then by 200 more.
  const grow = (height: number) =>
    page.getByTestId('wiki-document').evaluate((doc, h) => {
      let spacer = doc.querySelector<HTMLElement>(':scope > [data-flake-spacer]');
      if (!spacer) {
        spacer = document.createElement('div');
        spacer.dataset.flakeSpacer = '';
        doc.prepend(spacer);
      }
      spacer.style.height = h + 'px';
    }, height);
  for (const height of [20, 220]) {
    await grow(height);
    await frames(page);
    expect(await formTop(), `the form after the document grew to ${height} px above it`).toBe(top);
    expect(await formTop()).toBeGreaterThanOrEqual(await headerFoot());
  }

  // Closed, the page stays where the form left it, and the place is kept again: the same change holds the passage at
  // the reading line still. Clicked where it is (a pointer's click would scroll the button into view first, and that
  // would be a new place).
  const opened = await page.evaluate(() => scrollY);
  await form.getByRole('button', { name: 'Cancel' }).evaluate((b: HTMLElement) => b.click());
  await expect(form).toHaveCount(0);
  await frames(page);
  expect(await page.evaluate(() => scrollY), 'closing the form').toBe(opened);
  const passage = page.locator('#' + ((await saved(page)) ?? place).block);
  const at = () => passage.evaluate((el) => el.getBoundingClientRect().top);
  const before = await at();
  for (const height of [240, 440]) {
    await grow(height);
    await frames(page);
    expect(
      Math.abs((await at()) - before),
      `the passage after the document grew to ${height} px above it`,
    ).toBeLessThanOrEqual(0.5);
    // Holding it still was a scroll, kept (or not) within half a second, before which another change isn't held.
    await page.waitForTimeout(800);
  }
});

test('FLAKE-1 a late image doesn’t move the saved place', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 850 });
  await open(page);
  const passage = await readAt(page, /^Entry 6\.4\./);
  const top = () => passage.evaluate((el) => el.getBoundingClientRect().top);
  const y = await top();
  const first = (await saved(page))!;
  for (let i = 1; i <= 20; i++) {
    await page.reload();
    await expect(page.getByTestId('wiki-document')).toContainText('Entry 6.4.');
    // The place is restored first; only then does the image above it get its height (a fraction, as images' are).
    await expect.poll(() => offPlace(page), `reload ${i}: the place restored`).toBeLessThanOrEqual(0.5);
    await page
      .getByTestId('wiki-document')
      .locator('img')
      .first()
      .evaluate((el) => {
        el.style.height = '640.4px';
      });
    await frames(page);
    // The reader keeps a place at most twice a second: give the scroll the image caused time to be kept, or not.
    await page.waitForTimeout(800);
  }
  expect(Math.abs((await top()) - y), 'the passage after twenty reloads').toBeLessThanOrEqual(1);
  expect(await saved(page)).toMatchObject({ block: first.block, offset: first.offset });
});

test('FLAKE-1 a small real scroll is still remembered', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 850 });
  await open(page);
  const passage = await readAt(page, /^Entry 6\.4\./);
  const top = () => passage.evaluate((el) => el.getBoundingClientRect().top);
  await page.mouse.move(600, 500);
  let y = await top();
  for (const by of [3, 300]) {
    const from = await page.evaluate(() => scrollY);
    const was = (await saved(page))!;
    await page.mouse.wheel(0, by);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(from + by);
    await expect
      .poll(async () => {
        const now = await saved(page);
        return !!now && (now.block !== was.block || now.offset !== was.offset);
      }, `a scroll of ${by} px is kept`)
      .toBe(true);
    y -= by;
    expect(Math.abs((await top()) - y)).toBeLessThanOrEqual(0.5);
    await page.reload();
    await expect(page.getByTestId('wiki-document')).toContainText('Entry 6.4.');
    await expect.poll(top, `after a scroll of ${by} px and a reload`).toBeCloseTo(y, 0);
  }
});
