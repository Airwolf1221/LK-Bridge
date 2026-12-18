/**
 * R1.2 (ADR 0151): the vertical timeline in a real browser against the real bridge. Its filters: a chip per track
 * hides and shows, in the address, and the choice comes back when the timeline is opened again; the lane filter; the
 * colours of the categories on both themes; nothing off the screen on a phone. Screenshots for the pull request: light
 * and dark, wide and narrow, and the Types page's categories.
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-not-a-secret';
const SHOTS = 'test-results/screenshots';
const CONTROL = `http://127.0.0.1:${Number(process.env.E2E_PORT ?? 8799) + 1}`;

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

let world: { kael: string; tarek: string };
test.beforeAll(async ({ request }) => {
  const r = await request.get(`${CONTROL}/wiki-timeline-world`);
  expect(r.ok()).toBe(true);
  world = (await r.json()) as { kael: string; tarek: string };
});

const card = (page: Page, title: string) =>
  page.locator('.tl-line > .tl-item').filter({ has: page.locator('.tl-card-title', { hasText: title }) });

test('the list’s filters: a track hidden and shown, in the address, remembered; the lanes', async ({
  page,
}) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await signIn(page, '/ui/w/Kael%20Dorn/timeline');
  const list = page.getByTestId('timeline-vertical');
  await expect(card(page, 'Siege of the Ford')).toBeVisible();
  const tracks = page.getByRole('group', { name: 'Show or hide by track' });
  const military = tracks.getByRole('button', { name: /^Military \d+$/ });
  await expect(military).toHaveAttribute('aria-pressed', 'true');

  // Military hidden: its cards go, the rest stay, the address says so.
  await military.click();
  await expect(military).toHaveAttribute('aria-pressed', 'false');
  await expect(card(page, 'Siege of the Ford')).toHaveCount(0);
  await expect(card(page, 'Founding of the Ward')).toBeVisible();
  await expect(page).toHaveURL(/[?&]hide=c\.Military/);
  // Opened again from a link with no filters: the last choice comes back.
  await page.goto('/ui/w/Kael%20Dorn/timeline');
  await expect(page).toHaveURL(/[?&]hide=c\.Military/);
  await expect(card(page, 'Siege of the Ford')).toHaveCount(0);
  // Shown again.
  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(card(page, 'Siege of the Ford')).toBeVisible();
  await expect(page).not.toHaveURL(/hide=/);

  // Two lanes, interleaved; Kael's hidden leaves what Tarek shares.
  await page.goto(`/ui/w/Kael%20Dorn/timeline?lane=e:${world.kael}&lane=e:${world.tarek}`);
  const lanes = page.getByRole('group', { name: 'Show or hide by lane' });
  await expect(lanes.getByRole('button')).toHaveCount(2);
  await expect(card(page, 'Siege of the Ford').locator('.tl-lane-tag')).toHaveCount(2);
  await lanes.getByRole('button', { name: /Kael Dorn/ }).click();
  await expect(card(page, 'Founding of the Ward')).toHaveCount(0);
  await expect(card(page, 'Siege of the Ford')).toBeVisible();
  await expect(page).toHaveURL(/[?&]hidelane=e%3A/);
  // A filter chip is reached and pressed by keyboard, with a visible focus.
  await page.goto('/ui/w/Kael%20Dorn/timeline');
  await tracks.getByRole('button', { name: /^Political \d+$/ }).focus();
  await page.keyboard.press('Enter');
  await expect(tracks.getByRole('button', { name: /^Political \d+$/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  const outline = await tracks
    .getByRole('button', { name: /^Political \d+$/ })
    .evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(list).toBeVisible();
  expect(problems).toEqual([]);
});

test('the list in light and dark, wide and narrow; the categories on the Types page', async ({ browser }) => {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    for (const [name, viewport] of [
      ['wide', { width: 1400, height: 1000 }],
      ['narrow', { width: 390, height: 844 }],
    ] as const) {
      const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      const problems = watch(page);
      await signIn(page, '/ui/w/Kael%20Dorn/timeline');
      await expect(card(page, 'Siege of the Ford')).toBeVisible();
      // The category's colour, its chip's text chosen to read.
      const chip = card(page, 'Siege of the Ford').locator('.tl-chip');
      await expect(chip).toHaveText('Military');
      expect(await chip.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(201, 67, 47)');
      // Nothing off the screen.
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(wide).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOTS}/timeline-list-${scheme}-${name}.png`, fullPage: true });
      if (name === 'wide') {
        await page.goto('/ui/w/types');
        const section = page.getByTestId('event-categories');
        await expect(section.getByTestId('category-row')).toHaveCount(7);
        await section.screenshot({ path: `${SHOTS}/event-categories-${scheme}.png` });
      }
      expect(problems).toEqual([]);
      await ctx.close();
    }
  }
});
