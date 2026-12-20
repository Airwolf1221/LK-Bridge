import { expect, test } from '@playwright/test';
const control = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT ?? 8799) + 1) + '/workstream-fixture';

test('Workstreams follow the agent, keep drafts and link Review. Marking the group refreshes both counts.', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1380, height: 880 });
  await page.goto('/ui/workstreams');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('e2e-password-not-a-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.reader-live')).toContainText('Live');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const link = (name: string) => page.getByRole('link', { name, exact: true });
  const title = 'Harbours of the western coast';
  const { workstream } = (await (await request.get(control)).json()) as { workstream: string };
  await expect(link(title)).toBeVisible();
  await expect(page.getByText('Quiet', { exact: true })).toBeVisible();
  await expect(link('Winter festivals')).toHaveCount(0);
  await button('Closed').click();
  await expect(link('Winter festivals')).toBeVisible();
  await expect(link(title)).toHaveCount(0);
  await button('All').click();
  await expect(page.locator('.workstream-list li').first()).toContainText(title);
  await page.getByLabel('New workstream title').fill('River crossings');
  await button('Open workstream').click();
  await expect(page.getByRole('heading', { name: 'River crossings' })).toBeVisible();
  await button('Rename').click();
  await page.getByLabel('Title', { exact: true }).fill('Bridges and ferries');
  await button('Save title').click();
  await expect(page.getByRole('heading', { name: 'Bridges and ferries' })).toBeVisible();
  await link('← Workstreams').click();
  await link(title).click();
  const decision = 'Count the outer islands as part of the port.';
  await button('Record a decision').click();
  await page.getByRole('textbox', { name: 'Decision', exact: true }).fill(decision);
  const fixture = control + '?uid=' + workstream;
  expect((await request.get(fixture)).ok()).toBe(true);
  await expect(link('Record Silver Quay')).toBeVisible();
  await expect(page.getByText('Use the names on the oldest surviving chart.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Decision', exact: true })).toHaveValue(decision);
  await button('Save decision').click();
  const line = page.locator('li').filter({ hasText: decision });
  await line.getByRole('button', { name: 'Retire' }).click();
  await expect(line.locator('s')).toHaveText(decision);
  await expect(line).toContainText('Retired by You');
  await button('Close workstream').click();
  await page.getByLabel('Hand-off note').fill('Both charts agree. Check the northern ferry next.');
  await button('Close with note').click();
  await expect(page.getByText('Both charts agree. Check the northern ferry next.')).toBeVisible();
  await button('Reopen').click();
  await expect(button('Close workstream')).toBeVisible();
  await link('← Workstreams').click();
  await button('All').click();
  await expect(page.locator('.workstream-list li').first()).toContainText(title);
  await page.screenshot({ path: 'test-results/screenshots/workstreams.png', fullPage: true });
  await link(title).click();
  expect((await request.get(fixture + '&close')).ok()).toBe(true);
  await expect(page.getByText('Ports checked. The inland routes are next.')).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/workstream.png', fullPage: true });
  await page.getByRole('link', { name: /Does the harbour/ }).click();
  await expect(page.getByText(/Does the harbour extend/)).toBeVisible();
  await page.goBack();
  await page.getByRole('link', { name: /map loses its scale/ }).click();
  await expect(page.getByText('The scale changed.')).toBeVisible();
  await page.goBack();
  await link('Record Silver Quay').click();
  await expect(page.getByTestId('linked-revision')).toBeVisible();
  const heading = page.getByRole('heading').getByRole('link', { name: title });
  await heading.click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  const nav = page.locator('.nav-top a[href="/ui/review"]');
  await nav.click();
  const mark = page.getByRole('button', { name: 'Mark reviewed: ' + title + ' · Claude desktop' });
  await expect(mark).toContainText('(3)');
  const overview = await page.context().newPage();
  await overview.goto('/ui');
  const count = overview.getByTestId('wiki-unreviewed').locator('strong');
  const before = Number(await count.textContent());
  expect(before).toBeGreaterThanOrEqual(3);
  await expect(nav).toHaveText('Review' + before);
  await mark.click();
  await expect(nav).toHaveText('Review' + (before === 3 ? '' : before - 3));
  await expect(count).toHaveText(String(before - 3));
  await overview.close();
  await link('Workstreams').click();
  await link('Bridges and ferries').click();
  await expect(page.getByRole('heading', { name: 'Bridges and ferries' })).toBeVisible();
  const notes = control + '?uid=' + page.url().split('/').pop() + '&annotations=';
  expect((await request.get(notes + 'many')).ok()).toBe(true);
  await expect(page.getByText('Chart annotation 28', { exact: true })).toBeVisible();
  const anchor = page.getByText('Chart annotation 14', { exact: true });
  await anchor.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await expect
    .poll(() =>
      page.evaluate(() =>
        Boolean(
          (history.state as { listPlace?: { anchors?: unknown[] } } | null)?.listPlace?.anchors?.length,
        ),
      ),
    )
    .toBe(true);
  const position = () => anchor.evaluate((el) => el.getBoundingClientRect().top);
  const y = await position();
  expect((await request.get(notes + 'one')).ok()).toBe(true);
  await expect(page.getByText('One more chart annotation')).toBeVisible();
  await expect.poll(position).toBeCloseTo(y, 0);

  await page.goto('/ui/wiki-feedback');
  const status = page.getByRole('combobox', { name: 'Status' });
  await expect(status).toHaveValue('todo');
  for (const previous of ['open', 'all', 'fixed']) {
    await page.evaluate(
      (value) => history.replaceState({ wikiFilters: { 'test.status': value } }, ''),
      previous,
    );
    await page.reload();
    await expect(status).toHaveValue(previous === 'fixed' ? 'fixed' : 'todo');
    await status.selectOption(previous);
    await page.reload();
    await expect(status).toHaveValue(previous);
  }
});
