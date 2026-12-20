import { expect, test } from '@playwright/test';

const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1);
test.beforeEach(async ({ page }) => {
  const seed = await page.request.get(control + '/wiki-dress');
  expect(seed.ok(), await seed.text()).toBeTruthy();
  await page.goto('/ui/w/Saffron%20Coast');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('tab', { name: 'Dress and adornment' }).click();
});
test('P-08 compares two periods on a culture and keeps mood and alternatives apart', async ({ page }) => {
  const dress = page.locator('.dress');
  await expect(dress.getByText('2 wearers').first()).toBeVisible();
  await expect(dress.getByText('Summer variation')).toBeHidden();
  await expect(dress.locator('h4:visible')).toHaveText(['5A 901', '5A 914', 'Undated']);
  await expect(dress.getByText('Lantern procession')).toHaveCount(1);
  await expect(dress.getByText('Depicts this culture').first()).toBeVisible();
  await dress.getByRole('button', { name: 'Compare', exact: true }).first().click();
  await dress.getByRole('button', { name: 'Compare', exact: true }).first().click();
  const pair = dress.locator('.dress-pair');
  await expect(pair.locator('figure')).toHaveCount(2);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 950 });
    await expect
      .poll(() =>
        pair
          .locator('img')
          .evaluateAll((imgs) => imgs.every((i) => i instanceof HTMLImageElement && i.naturalWidth > 0)),
      )
      .toBe(true);
    const [a, b] = await pair
      .locator('img')
      .evaluateAll((imgs) => imgs.map((i) => i.getBoundingClientRect()));
    expect(a!.right).toBeLessThanOrEqual(b!.left);
    expect(b!.right).toBeLessThanOrEqual(width);
    expect(a!.top).toBe(b!.top);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: 'test-results/screenshots/p08-' + width + '.png', fullPage: true });
  }
  await pair.getByRole('button', { name: 'Enlarge Lantern procession' }).click();
  await expect(page.getByTestId('lightbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await pair.getByText('Remove from comparison').first().click();
  await dress.locator('summary').click();
  await expect(dress.getByText('Summer variation')).toBeVisible();
  await expect(dress.getByText('Evening light')).toBeVisible();
  await expect(dress.getByText(/Unseen sketch|Withdrawn sketch/)).toHaveCount(0);
  await dress.locator('details').screenshot({ path: 'test-results/screenshots/p08-drawer.png' });
  await dress.getByText('Lantern procession').click();
  await expect(page).toHaveURL(/\/image/);
});

test('P-08 narrows to a depicted period, retains undated art and opens the wearer', async ({ page }) => {
  const dress = page.locator('.dress');
  await expect(dress.getByText('Boat festival')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/screenshots/p08-periods.png', fullPage: true });
  await page.getByRole('textbox', { name: 'As of' }).fill('5A 901');
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(dress.locator('h4:visible')).toHaveText(['5A 901', 'Undated']);
  await dress.getByRole('link', { name: 'Mira Sen' }).first().click();
  await expect(page.getByRole('heading', { name: 'Mira Sen', exact: true })).toBeVisible();
});
