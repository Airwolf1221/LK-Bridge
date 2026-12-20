import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);
async function signIn(page: Page, path: string) {
  await page.goto('/ui/' + path);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.reader-live')).toContainText('Live');
  await page.evaluate(() => {
    document.body.dataset.original = 'yes';
  });
}
async function original(page: Page) {
  await expect(page.locator('body')).toHaveAttribute('data-original', 'yes');
}

async function checkReturn(page: Page) {
  const place = () =>
    page.evaluate(
      () =>
        (history.state as { listPlace?: { anchors: { id: string; y: number }[] } } | null)?.listPlace
          ?.anchors[0],
    );
  await expect.poll(async () => (await place())?.id).toBeTruthy();
  const anchor = (await place())!;
  const row = page.locator(`[data-live-row="${anchor.id}"]`);
  const y = () => row.evaluate((el) => el.getBoundingClientRect().top);
  await expect.poll(y).toBeCloseTo(anchor.y, 0);
  await page.reload();
  await expect.poll(y).toBeCloseTo(anchor.y, 0);
}

test('a timeline returns to the event being read', async ({ page }) => {
  expect((await page.request.get(control + '/wiki-timeline-world')).ok()).toBeTruthy();
  await page.setViewportSize({ width: 1100, height: 560 });
  await signIn(page, 'w/Kael%20Dorn/timeline');
  const list = page.getByTestId('timeline-vertical');
  await expect(list).toBeVisible();
  await list.evaluate((el) =>
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY + el.clientHeight / 2),
  );
  await checkReturn(page);
});

test('another session adds art to the open gallery and a pin to the panned map', async ({
  page,
  browser,
}) => {
  const reader = await browser.newPage();
  try {
    await signIn(page, 'w/gallery');
    await signIn(reader, 'w/gallery');
    await expect(reader.getByTestId('gallery-page')).toBeVisible();
    mkdirSync('test-results/screenshots', { recursive: true });
    await reader.screenshot({ path: 'test-results/screenshots/r32-before.png' });
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    const art = await sharp({ create: { width: 300, height: 360, channels: 3, background: '#478da6' } })
      .png()
      .toBuffer();
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'Dawn at Sea.png', mimeType: 'image/png', buffer: art });
    await page.getByRole('button', { name: 'Import 1', exact: true }).click();
    await expect(page.getByTestId('import-status')).toContainText('done');
    await expect(reader.locator('.gallery-name').filter({ hasText: 'Dawn at Sea' })).toBeVisible();
    await original(reader);
    await reader.screenshot({ path: 'test-results/screenshots/r32-after.png' });
    for (const p of [reader, page]) {
      await p.goto('/ui/w/maps');
      await p.getByRole('link', { name: 'The Salahad', exact: true }).click();
      await expect(p.getByTestId('map-frame')).toBeVisible();
    }
    const stage = reader.locator('.map-stage');
    const transform = () => stage.evaluate((el) => (el as HTMLElement).style.transform);
    const frame = reader.getByTestId('map-frame');
    await frame.focus();
    const start = await transform();
    await frame.press('+');
    await frame.press('ArrowLeft');
    await expect.poll(transform).not.toBe(start);
    const moved = await transform();
    await reader.evaluate(() => {
      document.body.dataset.original = 'yes';
    });
    await page.getByRole('button', { name: 'Edit the map' }).click();
    await page.getByRole('radio', { name: 'Pin' }).click();
    await page.getByTestId('map-frame').click();
    await page
      .getByRole('group', { name: /A new pin/ })
      .getByRole('textbox', { name: 'Name' })
      .fill('Beacon Hill');
    await page.getByRole('button', { name: 'Save (1)' }).click();
    await expect(page.getByText(/Saved: 1 change/)).toBeVisible();
    const list = reader.locator('details.map-list-view');
    await list.locator('summary').click();
    await expect(list.getByRole('button', { name: 'Beacon Hill' })).toBeAttached();
    await original(reader);
    expect(await transform()).toBe(moved);
    // The map batches history writes. Reload only once this exact view is saved.
    await expect
      .poll(() =>
        reader.evaluate(() => {
          const saved = (history.state as { mapPlace?: { x: number; y: number; s: number } } | null)
            ?.mapPlace;
          if (!saved) return null;
          const style = document.createElement('div').style;
          style.transform = `translate(${saved.x}px, ${saved.y}px) scale(${saved.s})`;
          return style.transform;
        }),
      )
      .toBe(moved);
    await reader.reload();
    await expect.poll(transform).toBe(moved);
  } finally {
    await reader.close();
  }
});

test('a new event arrives in Chronology and Review, and a half-read list returns to its item', async ({
  page,
  browser,
}) => {
  const reader = await browser.newPage();
  try {
    await signIn(page, 'review');
    await signIn(reader, 'w/chronology');
    const line = reader.getByTestId('timeline-vertical');
    await expect(line).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
    const edit = await page.request.get(control + '/wiki-live-event');
    expect(edit.ok()).toBe(true);
    await expect(line).toContainText('The arrival of the ice fleet');
    await expect(page.locator('.review-item')).toContainText(['Record the ice fleet']);
    await expect(page.getByRole('button', { name: /new above/ })).toBeVisible();
    await original(page);
    await original(reader);
    const seed = await page.request.get(control + '/wiki-live-many');
    expect(seed.ok()).toBe(true);
    const virtual = reader.getByTestId('timeline-vertical-virtual');
    await expect(virtual).toBeVisible({ timeout: 15000 });
    await virtual.evaluate((el) =>
      window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY + el.clientHeight / 2),
    );
    await checkReturn(reader);
    // Imports are reviewed when applied. Restore the selected filter too.
    await page.getByRole('combobox', { name: 'Show' }).selectOption('all');
    const rows = page.locator('.review-item');
    await expect(rows.nth(6)).toBeVisible();
    await rows.nth(5).evaluate((el) => el.scrollIntoView());
    await checkReturn(page);
    await expect(page.getByRole('combobox', { name: 'Show' })).toHaveValue('all');
  } finally {
    await reader.close();
  }
});

test('Browse keeps each name with its description across columns, including a type list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const entities = [1, 8, 3].map((count, i) => ({
    uid: 'e_browse' + i,
    name: 'Harbour ' + i,
    type: 'place',
    href: '/w/Harbour' + i,
    description: 'A sheltered bay near the western road. '.repeat(count).trim(),
  }));
  await page.route('**/wiki/read/browse**', (route) =>
    route.fulfill({
      json: {
        entities,
        types: [{ key: 'place', label: 'Place', count: 3 }],
        facets: { species: [], culture: [], lifeState: [], memberOf: [] },
        total: 3,
        offset: 0,
      },
    }),
  );
  await signIn(page, 'w/browse');
  for (const type of [false, true]) {
    if (type) await page.goto('/ui/w/browse?type=place');
    const rows = page.getByTestId('browse-list').locator('li');
    await expect(rows).toHaveCount(3);
    const columns = await rows.evaluateAll((items) =>
      items.map((item) => {
        const name = item.querySelector('a')!.getBoundingClientRect();
        const lines = Array.from(item.querySelector('.description-line')!.getClientRects());
        return [name.left, ...lines.map((line) => line.left)];
      }),
    );
    expect(new Set(columns.map((c) => c[0])).size).toBeGreaterThan(1);
    for (const [left, ...lines] of columns) expect(lines).toEqual([left]);
  }
});
