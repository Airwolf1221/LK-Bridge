/**
 * I1 (ADR 0094, Part 3): the Inconsistencies page in a real browser, against the real bridge (mock LegendKeeper; the
 * page reads the bridge's own tables). An agent's report shown with its passages side by side, filtered, marked
 * Not a conflict (I1.3, ADR 0102: was Intentional) with a note and reopened; a retired description added. The Fix (one job, If-Match) runs on the real
 * stack in test/inconsistencies/mehrana.test.ts: this harness builds no repository tree.
 */
import { expect, test, type Page } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8799);
const CONTROL = `http://127.0.0.1:${PORT + 1}`;
const PASSWORD = 'e2e-password-not-a-secret';

async function signIn(page: Page, path: string) {
  await page.goto(path);
  await expect(page).toHaveURL(/\/oauth\/login\?return_to=/);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('an agent’s report: side by side, filtered, not a conflict with a note, reopened; a retired description added', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const r = await page.request.get(`${CONTROL}/inconsistency-fixture`);
  expect(r.ok()).toBe(true);
  const { id } = (await r.json()) as { id: string };
  await signIn(page, '/ui/inconsistencies');
  await expect(page.getByRole('heading', { name: 'Inconsistencies' })).toBeVisible();
  const item = page.locator(`[data-item="ir:${id}"]`);
  await expect(item).toBeVisible();
  await expect(item).toContainText('reported by E2E sweeper');
  const side = item.getByTestId('side-by-side');
  // I1.2 (ADR 0097): an agent's report shows the side it decided for (here the authority page) and the side Fix edits.
  await expect(side).toContainText('Decided side');
  await expect(side).toContainText('Kingdom');
  await expect(side).toContainText('Losing side (Fix edits it)');
  await expect(side).toContainText('“Miyabi is the sister of Ren.”');
  await expect(side).toContainText('“Sister of Kaede.”');
  await expect(side).toContainText('Suggested: “Sister of Ren.”');
  // The Fix's editor holds the suggested correction, editable.
  await item.getByRole('button', { name: 'Fix…' }).click();
  await expect(item.getByLabel('The passage as it should read')).toHaveValue('Sister of Ren.');

  // Filtered to agents: still there; to rules: gone.
  await page.getByLabel('Source').selectOption('rule');
  await expect(item).toHaveCount(0);
  await page.getByLabel('Source').selectOption('agent');
  await expect(item).toBeVisible();

  // Not a conflict, with a note: off the open list, on the Not a conflict one.
  await item.getByRole('button', { name: 'Not a conflict…' }).click();
  await item.getByLabel('Note (optional)').fill('Ren is her half-brother: both are right.');
  await item.getByRole('button', { name: 'Mark not a conflict' }).click();
  await expect(item).toHaveCount(0);
  await page.getByLabel('State').selectOption('intentional');
  await expect(item.getByTestId('decision')).toContainText('Ren is her half-brother: both are right.');
  await item.getByRole('button', { name: 'Reopen' }).click();
  await expect(item).toHaveCount(0);
  await page.getByLabel('State').selectOption('open');
  await expect(item).toBeVisible();

  // A retired description, added on the page.
  await page.getByRole('button', { name: 'Add a retired description' }).click();
  const form = page.getByRole('form', { name: 'Retired description' });
  await form.getByLabel(/^Subject/).fill('Asagiri Miyabi');
  await form.getByLabel(/^Authority pages/).fill('res2');
  await form.getByLabel(/^Retired terms/).fill('raven-haired, violet-eyed');
  // I1.4 (ADR 0103, part 1): a drop-in replacement term, and an explanation that is never pasted into a page.
  await form.getByLabel(/^Replacement term/).fill('silver-haired');
  await form.getByLabel(/^Explanation/).fill('Silver hair and amber eyes since her awakening.');
  await form.getByRole('button', { name: 'Save' }).click();
  const table = page.getByRole('table', { name: 'Retired descriptions' });
  await expect(table).toContainText('raven-haired, violet-eyed');
  await expect(table).toContainText('silver-haired');
  await expect(table).toContainText('Silver hair and amber eyes since her awakening.');
  expect(problems).toEqual([]);
});
