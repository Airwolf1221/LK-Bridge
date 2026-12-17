import { expect, test, type Page } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8799);
const CONTROL = `http://127.0.0.1:${PORT + 1}`;
const PASSWORD = 'e2e-password-not-a-secret';

/** Records anything the browser's Content-Security-Policy refuses, and any uncaught page error. */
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

/**
 * Clicks a link in the main navigation (v3 F3c). If its sidebar group is closed, the group's button is clicked first,
 * as the owner would.
 */
async function goTo(page: Page, name: string | RegExp, exact = false) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  const link = nav.getByRole('link', { name, exact, includeHidden: true });
  if (!(await link.isVisible())) {
    const inGroup = page.getByRole('link', { name, exact, includeHidden: true });
    const toggle = nav.locator('li.nav-group', { has: inGroup }).locator('button.nav-group-toggle');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
  await link.click();
}

/**
 * ADR 0062, ADR 0081: a credential change (a key, a token, a connection, the password) asks for the step-up in a
 * dialog: without an authenticator, the password. The change then goes on by itself. Nothing else asks.
 */
async function stepUp(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

/** The browser's record of the one refusal that asked for the step-up (403 REAUTH_REQUIRED) on `method path`. */
const stepUpRefusal = (method: string, path: RegExp) => (p: string) =>
  new RegExp(`HTTP 403 ${method} .*${path.source}$`).test(p) || /status of 403 \(Forbidden\)$/.test(p);

async function signIn(page: Page, path = '/ui') {
  await page.goto(path);
  await expect(page).toHaveURL(/\/oauth\/login\?return_to=/);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('signs in, comes back to where it was going, and every page renders under the strict CSP', async ({
  page,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/budgets');
  await expect(page).toHaveURL(/\/ui\/budgets$/);
  await expect(page.getByRole('heading', { name: 'Request Budgets' })).toBeVisible();
  await expect(page.locator('[data-tier="write-min"]')).toBeVisible();
  await expect(page.locator('[data-tier="upload"]')).toContainText('reactive only');

  for (const [name, heading] of [
    ['Overview', 'Overview'],
    ['Jobs', 'Jobs'],
    ['Errors', 'Errors'],
    ['Audit log', 'Audit log'],
    ['Concurrent Writers', 'Concurrent Writers'],
    ['Proposals', 'Proposals'],
    ['Clients & Access', 'Clients & Access'],
    ['Journal', 'Journal'],
    ['Settings', 'Settings'],
    ['Maintenance Jobs', 'Maintenance Jobs'],
    ['Projects', 'Projects'],
    ['Account', 'Account'], // OPS2
  ] as const) {
    await goTo(page, new RegExp(`^${name}`));
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
  await expect(page.getByRole('status', { name: /Live updates: Live/ })).toBeVisible();

  // The headers really are on the document.
  const res = await page.request.get('/ui');
  const csp = res.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(problems).toEqual([]);
});

test('OPS2: the Account page asks for the password again, then draws the authenticator QR code under the CSP', async ({
  page,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/account');
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
  await page.getByRole('button', { name: 'Set up the authenticator…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  const qr = page.getByRole('img', { name: 'QR code for your authenticator app' });
  await expect(qr).toBeVisible();
  expect(Number(await qr.getAttribute('data-modules'))).toBeGreaterThanOrEqual(33);
  // Nothing was fetched for it: the code is drawn in the page.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(qr).toBeHidden();
  // The Projects page offers to add a project with a write-only key field.
  await goTo(page, /^Projects/);
  await page.getByRole('button', { name: 'Add a project…' }).click();
  await expect(page.getByLabel('API key')).toHaveAttribute('type', 'password');
  // The one refusal is the bridge asking for the password again (403 REAUTH_REQUIRED), which opened the dialog.
  const expected = (p: string) =>
    /HTTP 403 POST .*\/api\/admin\/security\/totp\/enrol$/.test(p) || /status of 403 \(Forbidden\)$/.test(p);
  expect(problems.filter((p) => /HTTP 403 POST/.test(p))).toHaveLength(1);
  expect(problems.filter((p) => !expected(p))).toEqual([]);
});

test('a job runs while the Jobs, Budgets and Writers pages update live', async ({ page, request }) => {
  const problems = watch(page);
  await signIn(page, '/ui/jobs');
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible();

  const started = await request.get(`${CONTROL}/job?steps=5&title=Live%20E2E%20job`);
  const { jobId } = (await started.json()) as { jobId: string };
  expect(jobId).toBeTruthy();

  // Jobs: the row appears by itself and its progress moves.
  const row = page.locator(`tr[data-job="${jobId}"]`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('Live E2E job');
  await expect(row.getByText(/[1-4] \/ 5 steps/)).toBeVisible({ timeout: 15_000 });

  // Writers: a slot is busy with the job while it runs.
  await goTo(page, 'Concurrent Writers', true);
  await expect(page.locator('[data-slot][data-state="busy"]')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('[data-slot][data-state="busy"]')).toContainText('replaceDocumentBlocks');
  await expect(page.getByTestId('writes-per-minute')).not.toHaveText('0', { timeout: 10_000 });

  // WRITERS_MAX changes without a restart (a setting: ADR 0081, no step-up).
  await page.getByLabel('Writer slots').selectOption('3');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('dialog', { name: 'Confirm it’s you' })).toHaveCount(0);
  await expect(page.locator('[data-slot]')).toHaveCount(3);

  // Budgets: the writes gauge has moved.
  await goTo(page, 'Request Budgets', true);
  const gauge = page.locator('[data-tier="write-min"] .gauge-figure');
  await expect(gauge).not.toContainText(/^0 \//, { timeout: 10_000 });

  // The job finishes; it moves to history.
  await goTo(page, 'Jobs', true);
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator(`tr[data-job="${jobId}"]`)).toContainText('Succeeded', { timeout: 30_000 });
  expect(problems).toEqual([]); // no 403: nothing asked for the step-up
});

test('reviews a proposal as a readable diff and approves it; a token is shown once', async ({
  page,
  request,
}) => {
  const problems = watch(page);
  const { proposalId } = (await (
    await request.get(`${CONTROL}/proposal?text=A%20brand%20new%20opening`)
  ).json()) as { proposalId: string };
  await signIn(page, '/ui/proposals');
  const row = page.locator(`tr[data-proposal="${proposalId}"]`);
  await expect(row).toContainText('Scribe');

  // A token is a credential: it asks for the step-up (ADR 0081). Approving the proposal below (an lk_api_write document
  // replace that drops the page's block) never does, whatever it holds (ADR 0081).
  await goTo(page, 'Clients & Access', true);
  await page.getByLabel('Name', { exact: true }).fill('Playwright laptop');
  await page.getByRole('button', { name: 'Create token' }).click();
  await stepUp(page); // ADR 0081: a token is a key
  const token = (await page.getByTestId('pat-token').textContent()) ?? '';
  expect(token).toMatch(/^lkb_pat_/);
  await page.getByRole('button', { name: 'I have copied it' }).click();
  await expect(page.getByTestId('pat-token')).toHaveCount(0);
  await page.reload();
  expect(await page.content()).not.toContain(token);

  await goTo(page, /^Proposals/);
  await row.getByRole('button', { name: 'Review' }).click();
  const diff = page.getByRole('group', { name: /Changes to/ });
  await expect(diff.locator('[data-kind="add"]').first()).toContainText('A brand new opening');
  await expect(diff.locator('[data-kind="del"]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator(`tr[data-proposal="${proposalId}"]`)).toContainText(/Execut/, {
    timeout: 15_000,
  });
  const expected = stepUpRefusal('POST', /\/api\/admin\/clients\/pats/);
  expect(problems.filter((p) => /HTTP 403/.test(p))).toHaveLength(1);
  expect(problems.filter((p) => !expected(p))).toEqual([]);
});

test('is usable on a phone, in the dark', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const problems = watch(page);
  await signIn(page, '/ui');
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  const overflow = await page.evaluate(
    'document.documentElement.scrollWidth - document.documentElement.clientWidth',
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'test-results/phone-dark-overview.png', fullPage: true });
  expect(problems).toEqual([]);
  await context.close();
});

// ADR 0062: the session cookie is SameSite=Strict, so a link to the dashboard from another site arrives without it. The
// bridge answers that arrival once with a page of its own that opens the address again, a same-origin navigation that
// carries the cookie: the owner stays signed in.
test('ADR 0062: a link from another site opens the dashboard signed in (the Strict cookie, bounced once)', async ({
  page,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/jobs');
  await expect(page.getByRole('heading', { name: 'Jobs' })).toBeVisible();
  const cookie = (await page.context().cookies()).find((c) => /lkb_session$/.test(c.name));
  expect(cookie?.sameSite).toBe('Strict');
  expect(cookie?.httpOnly).toBe(true);
  // About 30 days ahead (a sliding session).
  expect(cookie!.expires * 1000 - Date.now()).toBeGreaterThan(29 * 86_400_000);

  const elsewhere = 'http://elsewhere.example.test/';
  await page.route(elsewhere, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Elsewhere</title><a id="go" href="http://127.0.0.1:${PORT}/ui/budgets">LK-Bridge</a>`,
    }),
  );
  await page.goto(elsewhere);
  const arrivals: string[] = [];
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.url().includes('/ui/budgets')) arrivals.push(r.url());
  });
  await page.click('#go');
  await expect(page).toHaveURL(/\/ui\/budgets$/);
  await expect(page.getByRole('heading', { name: 'Request Budgets' })).toBeVisible();
  // Once without the cookie (cross-site: bounced), once with it (same-origin): never a third time.
  expect(arrivals).toHaveLength(2);
  expect(problems).toEqual([]);
});

test('v3 F5a: the Proposals page filters, selects and rejects in bulk with one confirmation (no step-up)', async ({
  page,
  request,
}) => {
  const problems = watch(page);
  const ids: string[] = [];
  for (const text of ['Bulk one', 'Bulk two'])
    ids.push(
      (
        (await (await request.get(`${CONTROL}/proposal?text=${encodeURIComponent(text)}`)).json()) as {
          proposalId: string;
        }
      ).proposalId,
    );
  await signIn(page, '/ui/proposals');
  const filters = page.getByRole('search', { name: 'Filter proposals' });
  await expect(filters).toBeVisible();
  await filters.getByLabel('Age').selectOption('');
  for (const id of ids) await expect(page.locator(`tr[data-proposal="${id}"]`)).toBeVisible();
  // Keyboard: tick each with the space bar.
  for (const id of ids) {
    await page.locator(`tr[data-proposal="${id}"]`).getByRole('checkbox').focus();
    await page.keyboard.press('Space');
  }
  const bar = page.getByRole('group', { name: 'Bulk actions' });
  await expect(bar).toContainText('2 selected');
  await bar.getByRole('button', { name: 'Reject selected' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reject all' }).click();
  await expect(page.getByRole('region', { name: 'Bulk results' })).toContainText('Rejected');
  for (const id of ids) await expect(page.locator(`tr[data-proposal="${id}"]`)).toHaveCount(0);
  // Rejecting is a brake: no step-up was asked.
  expect(problems.filter((p) => /HTTP 403/.test(p))).toEqual([]);
  expect(problems).toEqual([]);
});

// ============================================================================================ v3 F5b (ADR 0068)

test('v3 F8: every setting by group; an edit and a reset (no step-up); search; a bootstrap setting read-only', async ({
  page,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  const images = page.getByRole('region', { name: 'Images and uploads' });
  await expect(images).toBeVisible();
  const frames = images.getByRole('group', { name: 'Most frames in an animation' });
  await expect(frames).toContainText('300 frames');
  await expect(frames).toContainText('default');
  await expect(frames).toContainText('Applies at once');
  // Edit: confirmation (ADR 0081: no step-up); the value is saved here and applies at once.
  await frames.getByRole('button', { name: 'Edit Most frames in an animation' }).click();
  await frames.getByLabel('New value (frames)').fill('250');
  await frames.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click();
  await expect(frames).toContainText('250 frames', { timeout: 15_000 });
  await expect(frames).toContainText('saved here');
  // Reset: back to the default.
  await frames.getByRole('button', { name: 'Reset Most frames in an animation' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset' }).click();
  await expect(frames).toContainText('300 frames', { timeout: 15_000 });
  await expect(frames.getByRole('button', { name: /Reset/ })).toHaveCount(0);
  // A change that only applies at the next start shows as pending, and the restart card counts it.
  const upload = images.getByRole('group', { name: 'Largest image upload' });
  await upload.getByRole('button', { name: 'Edit Largest image upload' }).click();
  await upload.getByLabel('New value (MB)').fill('12');
  await upload.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Save' }).click();
  await expect(upload).toContainText('pending restart', { timeout: 15_000 });
  await expect(page.getByRole('region', { name: 'Restart the bridge' })).toContainText(
    '1 setting pending a restart',
  );
  await upload.getByRole('button', { name: 'Reset Largest image upload' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset' }).click();
  await expect(upload).not.toContainText('pending restart', { timeout: 15_000 });
  // Search over labels and keys.
  await page.getByLabel('Search settings').fill('DB_PATH');
  const db = page.getByRole('group', { name: 'Database file' });
  await expect(db).toBeVisible();
  await expect(frames).toBeHidden();
  // A bootstrap setting: its value, read-only, changed on the server.
  await expect(db).toContainText('Change on the server: the env file, via env-sync.');
  await expect(db.getByRole('button')).toHaveCount(0);
  // Outside systemd the restart button is disabled and says why.
  const restart = page.getByRole('region', { name: 'Restart the bridge' });
  await expect(restart.getByRole('button', { name: 'Restart the bridge' })).toBeDisabled();
  await expect(restart).toContainText('not running under systemd');
  await expect(page.getByRole('region', { name: 'Recent changes' })).toContainText('settings.config_reset');
  expect(problems).toEqual([]); // ADR 0081: no step-up
});
