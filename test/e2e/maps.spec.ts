/**
 * W5c.1 (ADR 0142): a map in a real browser, against the real bridge and the map the e2e server adds to the reader
 * world (test/wiki/maps/e2e-map.ts: "The Salahad", 1,451 features over four political moments): the Maps page, the
 * tiles the bridge cut at start, the slider's frame time (budget: under 16 ms a frame, its script, style and layout,
 * at the 95th percentile), the date in the address, the panel, the keyboard, measuring by the map's scale, and a phone
 * (touch: a drag and a pinch; no sideways scroll). Nothing the CSP refuses, no page error. Screenshots of the map at
 * desktop and phone width are saved (`test-results/screenshots/`).
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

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

const scaleOf = (t: string) => Number(/scale\(([\d.e-]+)\)/.exec(t)?.[1] ?? NaN);
const transform = (frame: Locator) =>
  frame.locator('.map-stage').evaluate((el) => (el as HTMLElement).style.transform);

/** Opens the map, waiting for its tiles (cut in the background when the bridge started). */
async function openMap(page: Page) {
  await page.getByRole('link', { name: 'Maps' }).click();
  await page.getByRole('link', { name: 'The Salahad' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'The Salahad' })).toBeVisible();
  const frame = page.getByTestId('map-frame');
  await expect(async () => {
    await page.reload();
    await expect(frame.locator('img.map-tile').first()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  return frame;
}

test('a map: tiles, the slider within a frame, the date in the address, the panel, the keyboard and measuring', async ({
  page,
  browser,
}) => {
  mkdirSync(SHOTS, { recursive: true });
  const problems = watch(page);
  await signIn(page, '/ui/w?asOf=5A%20450');
  const frame = await openMap(page);
  await expect(page).toHaveURL(/asOf=5A(\+|%20)450/);
  // 5A 450: the 5A 400 holdings are "possibly" (until 5A 700), the earlier ones gone; the claim hatched.
  await expect(frame.locator('[data-truth="possibly"][data-meaning="control"]')).toHaveCount(300);
  await expect(frame.locator('[data-meaning="claim"]')).toHaveAttribute('fill', /^url\(#hatch-/);

  // The slider: each step's script, style and layout (the preview of 1,451 features) within a frame.
  const steps = await page.evaluate(async () => {
    const el = document.querySelector('[data-testid="map-slider"]') as HTMLInputElement;
    const svg = document.querySelector('.map-svg') as SVGSVGElement;
    // React hears a changed value only through the input's own setter.
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    const setValue = (v: string) => descriptor.set!.call(el, v);
    const lo = Number(el.min);
    const hi = Number(el.max);
    const xs: number[] = [];
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      const t0 = performance.now();
      setValue(String(Math.round(lo + ((hi - lo) * (i % 45)) / 45)));
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const sync = performance.now() - t0;
      const inFrame = await new Promise<number>((r) =>
        requestAnimationFrame((start) => {
          // The preview's own frame callback ran before this one; the style and layout it caused are counted too.
          svg.getBoundingClientRect();
          void getComputedStyle(svg.querySelector('[data-uid]')!).opacity;
          r(performance.now() - start);
        }),
      );
      if (i >= 10) xs.push(sync + inFrame);
    }
    return xs.sort((a, b) => a - b);
  });
  const p95 = steps[Math.ceil(steps.length * 0.95) - 1]!;
  console.log(
    `W5c.1 the slider, a frame (${steps.length} steps): p50 ${steps[Math.floor(steps.length / 2)]!.toFixed(2)} ms, ` +
      `p95 ${p95.toFixed(2)} ms, max ${steps[steps.length - 1]!.toFixed(2)} ms`,
  );
  expect(p95, 'the slider’s p95 frame work (budget 16 ms)').toBeLessThanOrEqual(16);

  // A tick: its date goes into the address and the map is the server's at that date.
  await page
    .getByRole('list', { name: 'Moments of the political layers' })
    .getByRole('button', { name: /700/ })
    .click();
  await expect(page).toHaveURL(/asOf=5A(\+|%20)700/);
  await expect(frame.locator('[data-truth="true"][data-meaning="control"]')).toHaveCount(300);

  // The keyboard: the map is focusable; arrows move it, + zooms, 0 fits again.
  await frame.focus();
  const before = await transform(frame);
  await page.keyboard.press('ArrowLeft');
  expect(await transform(frame)).not.toBe(before);
  await page.keyboard.press('+');
  expect(scaleOf(await transform(frame))).toBeGreaterThan(scaleOf(before));
  await page.keyboard.press('0');
  expect(scaleOf(await transform(frame))).toBeCloseTo(scaleOf(before), 5);

  // A feature from the list: the panel, with its page and its own map.
  await page.getByText(/^Features in view/).click();
  await page.getByRole('button', { name: 'Ashar City', exact: true }).click();
  const panel = page.getByTestId('map-panel');
  await expect(panel.getByRole('heading', { level: 2, name: 'Ashar City' })).toBeFocused();
  await expect(panel.getByRole('link', { name: 'Open the page' })).toBeVisible();

  // Measuring by the map's scale (2 km a pixel): two clicks, a distance and travel times in days and hours.
  await page.getByRole('button', { name: 'Measure' }).click();
  const box = (await frame.boundingBox())!;
  await page.mouse.click(box.x + 100, box.y + 100);
  await page.mouse.click(box.x + 300, box.y + 100);
  const said = page.getByTestId('map-measure');
  await expect(said).toContainText('kilometres');
  await expect(said).toContainText(/On foot: \d+ days?/);
  await page.screenshot({ path: `${SHOTS}/map-desktop.png` });
  expect(problems).toEqual([]);

  // A phone: no sideways scroll; a drag moves the map and a pinch zooms it.
  const phone = await browser.newContext({
    storageState: await page.context().storageState(),
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const p2 = await phone.newPage();
  const phoneProblems = watch(p2);
  await p2.goto(page.url().replace(/[?&]feature=[^&]*/, ''));
  const f2 = p2.getByTestId('map-frame');
  await expect(f2).toBeVisible();
  expect(
    await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1);
  const b2 = (await f2.boundingBox())!;
  const cx = b2.x + b2.width / 2;
  const cy = b2.y + b2.height / 2;
  const touch = (type: string, id: number, x: number, y: number) =>
    f2.dispatchEvent(type, {
      pointerId: id,
      pointerType: 'touch',
      isPrimary: id === 1,
      clientX: x,
      clientY: y,
      button: 0,
    });
  const t0 = await transform(f2);
  await touch('pointerdown', 1, cx, cy);
  await touch('pointermove', 1, cx + 60, cy + 30);
  await touch('pointerup', 1, cx + 60, cy + 30);
  const t1 = await transform(f2);
  expect(t1).not.toBe(t0);
  await touch('pointerdown', 1, cx - 40, cy);
  await touch('pointerdown', 2, cx + 40, cy);
  await touch('pointermove', 1, cx - 100, cy);
  await touch('pointermove', 2, cx + 100, cy);
  await touch('pointerup', 1, cx - 100, cy);
  await touch('pointerup', 2, cx + 100, cy);
  expect(scaleOf(await transform(f2))).toBeGreaterThan(scaleOf(t1) * 2);
  await p2.screenshot({ path: `${SHOTS}/map-phone.png` });
  await phone.close();
  expect(phoneProblems).toEqual([]);
});
