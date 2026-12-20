/**
 * R1.1 (ADR 0151): the reader's layout in a real browser, against the real bridge and the reader world the e2e server
 * writes (test/wiki/reader-world.ts).
 *
 * - Documents switch in place on a person with lives: no full reload (a mark left on the window survives), the header
 *   and sidebar the same DOM nodes, a switch of life in place with its address, and Back returning.
 * - A cached switch on a document the size of Arkona's largest (about 150,000 characters) draws in under 100 ms: the
 *   click, React's commit, then the frame's style and layout (budget 100 ms at the 95th percentile; PLAN-v4,
 *   "Performance budgets").
 * - The contents column on a wide screen (nested, highlighting the section being read, a click scrolling there,
 *   collapsed and remembered), and the drawer on a phone.
 * - Screenshots of the new layout, light and dark, wide and narrow (`test-results/screenshots/r1-*.png`, uploaded by
 *   CI), for the owner to see before merging.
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

const heading = (page: Page) => page.getByTestId('entity-name');

test('documents and lives switch in place: no reload, the header and sidebar kept, Back returning', async ({
  page,
}) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Mehrana%20al-Khalid');
  await expect(heading(page)).toHaveText('Mehrana the Twice-Born');
  await expect(page.getByTestId('wiki-document')).toContainText('In her second life she is Djinn');
  // A mark on the window, and the header's and sidebar's own nodes: a full reload would lose all three.
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__r1mark = 'still here';
    w.__r1head = document.querySelector('[data-testid="entity-name"]');
    w.__r1side = document.querySelector('[data-testid="entity-side"]');
  });
  const kept = () =>
    page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      return (
        w.__r1mark === 'still here' &&
        w.__r1head === document.querySelector('[data-testid="entity-name"]') &&
        w.__r1side === document.querySelector('[data-testid="entity-side"]')
      );
    });
  const tabs = page.getByRole('tablist');
  await tabs.getByRole('tab', { name: /Personality/ }).click();
  await expect(page.getByTestId('wiki-document')).toContainText('She hums when thinking');
  await expect(page).toHaveURL(/\/personality/);
  expect(await kept()).toBe(true);

  // A life switched in place: its facts in the header, its name in the address; the header's node is the same.
  const lives = page.getByTestId('lives');
  await lives.getByRole('button', { pressed: false }).click();
  await expect(page).toHaveURL(/life=mehrana-al-khalid-life-1/);
  await expect(lives.getByRole('button', { pressed: true })).toContainText('Mehrana al-Khalid');
  // As of the present (the reader's date), the first life's identity is its birth and death.
  await expect(page.getByTestId('identity')).toContainText('5A 880');
  await expect(page.getByTestId('identity')).toContainText('5A 905');
  expect(await kept()).toBe(true);

  // Back: the previous life, then the previous document, still without a reload.
  await page.goBack();
  await expect(lives.getByRole('button', { pressed: true })).toContainText(/^Mehrana(from| )/);
  await page.goBack();
  await expect(tabs.getByRole('tab', { name: /Biography/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('wiki-document')).toContainText('In her second life she is Djinn');
  expect(await kept()).toBe(true);
  expect(problems).toEqual([]);
});

test('a cached switch to a document the size of Arkona’s largest draws in under 100 ms', async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  const prefetched = page.waitForResponse(
    (r) => /\/wiki\/read\/document\?/.test(r.url()) && r.status() === 200,
    {
      timeout: 30_000,
    },
  );
  await signIn(page, '/ui/w/Arka/a-history-of-arka');
  await expect(page.getByTestId('wiki-document')).toContainText('The first settlements');
  await prefetched;
  const big = page.getByRole('tab', { name: 'The annals of Arka' });
  const small = page.getByRole('tab', { name: 'A history of Arka' });
  // The first visit reads it (or finds it prefetched); every later switch is from the cache, with no request.
  await big.click();
  await expect(page.getByTestId('wiki-document')).toContainText('Part 1: the years of the desert');
  const chars = await page.getByTestId('wiki-document').evaluate((el) => el.textContent?.length ?? 0);
  expect(chars).toBeGreaterThan(140_000);
  await small.click();
  await expect(page.getByTestId('wiki-document')).toContainText('The first settlements');

  let requests = 0;
  page.on('request', (r) => {
    if (/\/wiki\/read\/document\?/.test(r.url())) requests++;
  });
  const times = await page.evaluate(async () => {
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    const tab = (name: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === name)!;
    const out: number[] = [];
    for (let i = 0; i < 20; i++) {
      for (const [name, text] of [
        ['The annals of Arka', 'Part 1: the years of the desert'],
        ['A history of Arka', 'The first settlements'],
      ] as const) {
        const t0 = performance.now();
        tab(name).click();
        await frame();
        const doc = document.querySelector(
          '[data-testid="panel-view"]:not([hidden]) [data-testid="wiki-document"]',
        );
        if (!doc?.textContent?.includes(text)) throw new Error(`${name} was not drawn within the frame`);
        if (name === 'The annals of Arka') out.push(performance.now() - t0);
      }
    }
    return out;
  });
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
  console.log(
    `R1.1 a cached document switch, ${times.length} switches to about 150,000 characters: p50 ` +
      `${times[Math.floor(times.length / 2)]!.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${times[times.length - 1]!.toFixed(1)} ms`,
  );
  expect(requests, 'a cached switch makes no request').toBe(0);
  expect(p95, 'the cached switch’s p95 (budget 100 ms)').toBeLessThanOrEqual(100);
  expect(problems).toEqual([]);
});

test('the contents: a column on a wide screen, a drawer on a phone', async ({ page, browser }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await signIn(page, '/ui/w/Arka/the-annals-of-arka');
  const column = page.getByTestId('contents-column');
  await expect(column).toBeVisible();
  const list = column.getByRole('list', { name: 'Sections of this document' });
  await expect(list.locator('li.contents-level-1').first()).toHaveText('Part 1: the years of the desert');
  await expect(list.locator('li.contents-level-2').first()).toHaveText('Chapter 1.1');
  await expect(list.locator('li.contents-level-3').first()).toHaveText('A note on part 1');
  // A click scrolls there (under the header), and the section is highlighted as it is read.
  await list.getByRole('link', { name: 'Part 4: the years of the river' }).click();
  await expect(list.getByRole('link', { name: 'Part 4: the years of the river' })).toHaveAttribute(
    'aria-current',
    'location',
  );
  const top = await page
    .getByRole('heading', { name: 'Part 4: the years of the river' })
    .evaluate((el) => el.getBoundingClientRect().top);
  const header = (await page.locator('.reader-header').boundingBox())!.height;
  expect(top).toBeGreaterThanOrEqual(header - 1);
  expect(top).toBeLessThan(header + 80);
  // The address names the heading and no section opened for editing.
  await expect(page).toHaveURL(/the-annals-of-arka#part-4-the-years-of-the-river$/);
  await expect(page.getByTestId('section-editor')).toHaveCount(0);
  // Scrolling on: the highlight follows.
  await page
    .getByRole('heading', { name: 'Part 7: the years of the harbour' })
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.evaluate(() => window.scrollBy(0, 150));
  await expect(list.locator('[aria-current="location"]')).toContainText(/Part 7|Chapter 7|A note on part 7/);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/r1-contents-wide-light.png` });

  // Collapsed, and remembered after a reload.
  await column.getByRole('button', { name: 'Collapse the contents' }).click();
  await expect(list).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByTestId('contents-column').getByRole('button', { name: 'Show the contents' }),
  ).toBeVisible();
  await page.getByTestId('contents-column').getByRole('button', { name: 'Show the contents' }).click();

  // A phone: a "Contents" button opens the same list as a drawer; a choice closes it.
  const state = await page.context().storageState();
  const phone = await browser.newContext({
    storageState: state,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const p2 = await phone.newPage();
  const phoneProblems = watch(p2);
  await p2.goto('/ui/w/Arka/the-annals-of-arka');
  await expect(p2.getByTestId('contents-column')).toBeHidden();
  await p2.getByRole('button', { name: 'Contents', exact: true }).click();
  const drawer = p2.getByTestId('contents-drawer');
  await expect(drawer).toBeVisible();
  await p2.screenshot({ path: `${SHOTS}/r1-contents-drawer-phone.png` });
  await drawer.getByRole('link', { name: 'Part 2: the years of the court' }).tap();
  await expect(drawer).toHaveCount(0);
  await expect(p2.getByRole('heading', { name: 'Part 2: the years of the court' })).toBeInViewport();
  const spill = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(spill).toBeLessThanOrEqual(1);
  await phone.close();
  expect(phoneProblems).toEqual([]);
  expect(problems).toEqual([]);
});

test('screenshots of the new layout: light and dark, wide and narrow', async ({ page, browser }) => {
  const problems = watch(page);
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page, '/ui/w/Mehrana%20al-Khalid/biography');
  await expect(heading(page)).toHaveText('Mehrana the Twice-Born');
  await expect(page.getByTestId('wiki-document')).toBeVisible();
  // A note behind its marker, shown for the picture.
  const marker = page.getByTestId('entity-side').getByTestId('note-marker').first();
  if ((await marker.count()) > 0) await marker.click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/r1-entity-wide-light.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${SHOTS}/r1-entity-wide-dark.png`, fullPage: true });
  await page.goto('/ui/w/Arka/the-annals-of-arka');
  await expect(page.getByTestId('contents-column')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/r1-document-wide-dark.png` });
  await page.emulateMedia({ colorScheme: 'light' });

  const state = await page.context().storageState();
  for (const scheme of ['light', 'dark'] as const) {
    const phone = await browser.newContext({
      storageState: state,
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: scheme,
    });
    const p2 = await phone.newPage();
    const phoneProblems = watch(p2);
    await p2.goto('/ui/w/Mehrana%20al-Khalid/biography');
    await expect(p2.getByTestId('entity-name')).toHaveText('Mehrana the Twice-Born');
    await expect(p2.getByTestId('wiki-document')).toBeVisible();
    await p2.screenshot({ path: `${SHOTS}/r1-entity-narrow-${scheme}.png`, fullPage: true });
    await phone.close();
    expect(phoneProblems).toEqual([]);
  }
  expect(problems).toEqual([]);
});
