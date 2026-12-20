/**
 * W5c.2 (ADR 0143): the owner's map editor in a real browser, against the real bridge and the e2e map ("The Salahad",
 * test/wiki/maps/e2e-map.ts): "Edit the map", a pin drawn where clicked and named, saved as one revision and there
 * after a reload; chosen and dragged, it moves by the drag; deleted, it is gone (the map is left as it was found, for
 * maps.spec.ts). Nothing the CSP refuses, no page error.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-not-a-secret';
const NAME = 'E2E Watchtower';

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

/** The pin's place on the screen (its drawn element's centre). */
async function centreOf(frame: Locator, uid: string) {
  const box = (await frame.locator(`[data-uid="${uid}"]`).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('the owner draws, saves, moves and deletes a pin', async ({ page }) => {
  const problems = watch(page);
  await page.goto('/ui/w');
  await expect(page).toHaveURL(/\/oauth\/login\?return_to=/);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Maps' }).click();
  await page.getByRole('link', { name: 'The Salahad' }).click();
  await page.getByRole('button', { name: 'Edit the map' }).click();
  await expect(page).toHaveURL(/edit=1/);
  const frame = page.getByTestId('map-frame');
  const box = (await frame.boundingBox())!;

  // A pin where clicked, named, saved.
  await page.getByRole('radio', { name: 'Pin' }).click();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const panel = page.getByRole('group', { name: /A new pin/ });
  await panel.getByRole('textbox', { name: 'Name' }).fill(NAME);
  await page.getByRole('button', { name: 'Save (1)' }).click();
  await expect(page.getByText(/Saved: 1 change, one revision/)).toBeVisible();

  // There after a reload.
  await page.reload();
  const list = page.locator('details.map-list-view');
  await list.locator('summary').click();
  await list.getByRole('button', { name: NAME }).click();
  const chosen = page.getByRole('group', { name: /The pin/ });
  await expect(chosen.getByRole('textbox', { name: 'Name' })).toHaveValue(NAME);
  const uid = await frame.locator('.map-f-chosen').first().getAttribute('data-uid');
  expect(uid).toMatch(/^mf_/);

  // Chosen, it is dragged: it moves by the drag.
  await page.getByRole('radio', { name: 'Select' }).click();
  const from = await centreOf(frame, uid!);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y + 10, { steps: 5 });
  await page.mouse.move(from.x + 60, from.y + 20, { steps: 5 });
  await page.mouse.up();
  const to = await centreOf(frame, uid!);
  expect(to.x - from.x).toBeGreaterThan(40);
  await page.getByRole('button', { name: 'Save (1)' }).click();
  await expect(page.getByText(/Saved: 1 change/)).toBeVisible();

  // Deleted: gone, and the map is as it was.
  await list.getByRole('button', { name: NAME }).click();
  await page.getByRole('button', { name: 'Delete this pin' }).click();
  await page.getByRole('button', { name: 'Save (1)' }).click();
  await expect(page.getByText(/Saved: 1 change/)).toBeVisible();
  await expect(frame.locator(`[data-uid="${uid}"]`)).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).not.toHaveURL(/edit=1/);
  expect(problems).toEqual([]);
});

test('the owner adds, reorders and removes depicted places', async ({ page }, info) => {
  const problems = watch(page);
  await page.goto('/ui/w');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Maps' }).click();
  await page.getByRole('link', { name: 'The Salahad' }).click();
  const open = async () => {
    await page.getByTestId('map-menu').click();
    await page.getByTestId('map-place').click();
  };
  const dialog = page.getByTestId('map-place-dialog');
  const save = async () => {
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
  };
  await open();
  await dialog.getByRole('combobox', { name: 'Add a place' }).fill('Ashar City');
  await dialog
    .getByRole('option', { name: /Ashar City/ })
    .first()
    .click();
  await dialog.getByRole('button', { name: 'Move Ashar City up' }).click();
  await expect(dialog.getByRole('button', { name: 'Move Ashar City up' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('places.png') });
  await save();
  await page.reload();
  await expect(page.getByText(/The map of Ashar City, Arka/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('map.png') });
  const url = page.url();
  for (const name of ['Ashar City', 'Arka']) {
    await page
      .getByText(/The map of Ashar City, Arka/)
      .getByRole('link', { name, exact: true })
      .click();
    const section = page.getByTestId('sidebar-maps');
    const toggle = section.getByRole('button', { name: /Maps/ });
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    const link = section.getByRole('link', { name: 'Open the map of ' + name });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', new RegExp(new URL(url).pathname));
    await page.goto(url);
  }
  await open();
  await dialog.getByRole('button', { name: 'Remove Ashar City' }).click();
  await save();
  await expect(page.getByText(/The map of Arka/)).toBeVisible();
  expect(problems).toEqual([]);
});
