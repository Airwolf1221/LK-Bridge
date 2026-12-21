import { expect, test } from '@playwright/test';
test.use({ locale: 'en-GB' });
const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1) + '/question-fixture';

test('the owner can reach the oldest answer, combine filters and see a live mark in place', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1500, height: 960 });
  const fixture = await request.get(control);
  expect(fixture.ok()).toBeTruthy();
  const { pending } = (await fixture.json()) as { pending: string };
  await page.goto('/ui/wiki-questions');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const pager = page.getByRole('navigation', { name: 'answered questions' });
  const rows = page.getByTestId('answered').locator('tbody tr');
  await page.getByRole('combobox', { name: 'Workstream' }).selectOption({ label: 'Coastal survey' });
  await expect(pager).toContainText('60 answered questions');
  await expect(rows).toHaveCount(50);
  await pager.getByText('Next').click();
  await expect(rows).toHaveCount(10);
  await expect(rows.last()).toContainText('Coral Haven - Can ships anchor here in winter?');
  const row = rows.last();
  const id = await row.getAttribute('data-question');
  await row.locator('summary').first().click();
  const result = await request.get(control + '?mark=' + id);
  expect(result.ok()).toBeTruthy();
  await expect(row).toContainText('carried out');
  await expect(row.getByRole('link', { name: /^r_/ })).toBeVisible();
  await expect(row.locator('details').first()).toHaveAttribute('open', '');
  await expect(pager).toContainText('Page 2');
  await page.getByRole('combobox', { name: 'Carry-out state' }).selectOption('to_carry_out');
  await expect(rows).toHaveCount(47);
  await page.getByRole('combobox', { name: 'Record' }).fill('Coral Haven');
  await page.getByRole('option', { name: /Coral Haven/ }).click();
  await expect(rows).toHaveCount(7);
  await expect(rows.filter({ hasNotText: 'Coral Haven' })).toHaveCount(0);
  await page.reload();
  await expect(rows).toHaveCount(7);
  await page.getByRole('combobox', { name: 'Carry-out state' }).selectOption('');
  await expect(rows).toHaveCount(10);
  await expect(page.locator('.live-arrivals')).toHaveCount(0);
  await page.locator('#wqa-h').evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 32));
  await page.screenshot({ path: 'test-results/screenshots/questions.png' });
  await row.getByText('Set back', { exact: true }).click();
  await row.getByLabel('Reason').fill('Please check the harbour chart.');
  await row.getByRole('button', { name: /back to carry out/ }).click();
  await row.getByText('History (1)').click();
  await expect(row).toContainText('Please check the harbour chart.');
  await expect(row.getByRole('link', { name: /^r_/ })).toBeVisible();

  // A new answer removes a card above the table and inserts a row above
  // the reader. Neither change should displace the row being read.
  const position = () => row.evaluate((el) => el.getBoundingClientRect().top);
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const before = await position();
  expect((await request.get(control + '?answer=' + pending)).ok()).toBeTruthy();
  await expect(rows).toHaveCount(11);
  await expect(rows.first()).toContainText('The light is visible at low tide.');
  await expect(page.locator('article[data-question="' + pending + '"]')).toHaveCount(0);
  // The browser rounds scroll offsets to whole pixels.
  await expect.poll(async () => Math.abs((await position()) - before)).toBeLessThanOrEqual(1);

  // FB-113: reset a no-change decision from the table without reloading.
  const unchanged = rows.filter({ hasText: 'nothing to change' }).first();
  const question = await unchanged.getAttribute('data-question');
  const reset = page.locator(`tr[data-question="${question}"]`);
  await reset.getByText('Set back', { exact: true }).click();
  await reset.getByLabel('Reason').fill('Check the harbour notes again.');
  await reset.getByRole('button', { name: /back to carry out/ }).click();
  await expect(reset.getByText('to carry out', { exact: true })).toBeVisible();
  await reset.getByText('History (1)').click();
  await expect(reset.getByText(/Check the harbour notes again/)).toBeVisible();
});
