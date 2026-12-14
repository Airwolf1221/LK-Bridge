/**
 * W4a (ADR 0119): the wiki's reading view in a real browser, against the real bridge and the reader world the e2e server
 * writes (test/wiki/reader-world.ts): opening an entity by name and by a former name; switching tabs (by mouse and
 * keyboard) and following a mention; changing the date and seeing a name and a fact change; a block-anchor link; search;
 * the trial's banner; the way in from the dashboard and back. Nothing the CSP refuses, no page error. It saves desktop
 * and phone screenshots of an entity page (`test-results/screenshots/`, uploaded by CI).
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-not-a-secret';
const SHOTS = 'test-results/screenshots';

function watch(page: Page) {
  const problems: string[] = [];
  page.on('console', (m) => {
    // The browser's own line for a refused request names no address; the response check below names each one.
    if (/^Failed to load resource: the server responded with a status of 400/.test(m.text())) return;
    if (m.type() === 'error' || /content security policy|refused to/i.test(m.text()))
      problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    // A date the calendar cannot read is answered 400 on purpose (the test types one).
    if (r.status() >= 400 && r.status() !== 401 && !/asOf=nonsense/.test(r.url()))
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

test('the reader: names, former names, tabs, mentions, the date, anchors, search and the trial', async ({
  page,
  browser,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/Tarek%20Voss');

  // By name: a stub, marked as such, made from its facts and the passages that mention it.
  await expect(heading(page)).toHaveText('Tarek Voss');
  await expect(page.getByTestId('stub-note')).toContainText('is a stub');
  await expect(page.getByTestId('mentions')).toContainText('to duel Tarek');

  // By a former name: it redirects and says so.
  await page.goto('/ui/w/Mehrana%20al-Khalid');
  await expect(heading(page)).toHaveText('Mehrana the Twice-Born');
  await expect(page.getByTestId('arrival')).toContainText(
    'Mehrana the Twice-Born was formerly Mehrana al-Khalid.',
  );
  await expect(page.getByTestId('lives')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Mehrana - Portrait' }).first()).toBeVisible();

  // Tabs: the first document is open; another by a click; back by the keyboard.
  const tabs = page.getByRole('tablist');
  await expect(tabs.getByRole('tab', { name: /Biography/ })).toHaveAttribute('aria-selected', 'true');
  await tabs.getByRole('tab', { name: /Personality/ }).click();
  await expect(page.getByTestId('wiki-document')).toContainText('She hums when thinking');
  await expect(page).toHaveURL(/\/ui\/w\/Mehrana%20al-Khalid\/personality/);
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.getByRole('tab', { name: /Biography/ })).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.getByRole('tab', { name: /Biography/ })).toBeFocused();
  const doc = page.getByTestId('wiki-document');
  await expect(doc).toContainText('In her second life she is Djinn');
  await expect(doc.getByRole('img', { name: 'Mehrana - Portrait' })).toBeVisible();

  // Screenshots of the entity page, desktop and phone width, for the report.
  mkdirSync(SHOTS, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  // From the top: the header is sticky, so a full-page capture taken mid-scroll paints it over the article.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/entity-desktop.png`, fullPage: true });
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
  await p2.goto(page.url());
  await expect(p2.getByTestId('entity-name')).toHaveText('Mehrana the Twice-Born');
  await expect(p2.getByTestId('wiki-document')).toContainText('Djinn');
  // A wide table scrolls sideways inside its own box; the page itself does not.
  const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await p2.screenshot({ path: `${SHOTS}/entity-phone.png`, fullPage: true });
  await phone.close();
  expect(phoneProblems).toEqual([]);

  // Following a mention: the hover names its type and current name; the click keeps the reader's place.
  const mention = doc.getByRole('link', { name: 'Tarek', exact: true });
  await expect(mention).toHaveAttribute('title', 'Character · Tarek Voss');
  const merged = doc.getByRole('link', { name: 'Salahad Wastes' });
  await expect(merged).toHaveAttribute('title', /^Place · Salahad Desert/);
  await mention.click();
  await expect(heading(page)).toHaveText('Tarek Voss');
  await page.goBack();
  await expect(heading(page)).toHaveText('Mehrana the Twice-Born');

  // The date: a name and a fact change with it, the address keeps it, and the date says what it understood.
  await page.getByLabel('As of').fill('5A 890');
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(page.getByTestId('date-said')).toContainText('Reading as of 5A 890');
  await expect(heading(page)).toHaveText('Mehrana al-Khalid');
  await expect(page).toHaveURL(/asOf=5A(\+|%20)890/);
  await expect(page.getByTestId('identity').first()).toContainText('Human');
  await expect(page.getByText('Shown as written')).toBeVisible();
  // A link followed from here keeps the date.
  await page.getByRole('link', { name: 'Mehrana al-Khalid', exact: true }).first().click();
  await expect(page).toHaveURL(/asOf=5A(\+|%20)890/);
  await page.goBack();
  // A date it cannot read: a clear message, and the page stays as it was.
  await page.getByLabel('As of').fill('nonsense');
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await expect(page.getByTestId('date-said')).toContainText('I can’t read “nonsense” as a date');
  await expect(heading(page)).toHaveText('Mehrana al-Khalid');
  await page.getByRole('button', { name: 'The present' }).click();
  await expect(heading(page)).toHaveText('Mehrana the Twice-Born');
  await expect(page.getByTestId('date-said')).toContainText('Reading as of 5A 931 (the present)');

  // A block anchor: the block is scrolled to and highlighted.
  const ent = (await (
    await page.request.get('/api/admin/wiki/read/entity?ref=Tarek%20Voss&project=test')
  ).json()) as {
    uid: string;
  };
  const mentions = (await (
    await page.request.get(`/api/admin/wiki/read/mentions?ref=${ent.uid}&project=test`)
  ).json()) as { mentions: { href: string; block: string }[] };
  const target = mentions.mentions[0]!;
  await page.goto(target.href);
  const block = page.locator(`[id="${target.block}"]`);
  await expect(block).toHaveClass(/wiki-highlight/);
  await expect(block).toBeInViewport();

  // Search: by a former name (labelled), and words in a passage linking to its block.
  await page.getByRole('searchbox', { name: 'Search the wiki' }).fill('Mehrana al-Khalid');
  await page.getByRole('searchbox', { name: 'Search the wiki' }).press('Enter');
  const results = page.getByTestId('search-results');
  await expect(results).toContainText('Mehrana the Twice-Born');
  await expect(results).toContainText('formerly “Mehrana al-Khalid”');
  await page.getByRole('searchbox', { name: 'Search the wiki' }).fill('duel');
  await page.getByRole('searchbox', { name: 'Search the wiki' }).press('Enter');
  await results.getByRole('link', { name: /Biography/ }).click();
  await expect(page.locator('.wiki-highlight')).toContainText('to duel Tarek');

  // The trial: its banner, and back to the live wiki.
  await page.goto('/ui/w?wiki=trial');
  await expect(page.getByTestId('trial-banner')).toHaveText(
    'Trial wiki: a copy agents write to. Nothing here is canon.',
  );
  await page.getByRole('navigation', { name: 'The wiki' }).getByRole('link', { name: 'Geography' }).click();
  await expect(page).toHaveURL(/wiki=trial/);
  await expect(page.getByTestId('trial-banner')).toBeVisible();
  await page.getByRole('combobox', { name: 'Which wiki' }).selectOption('live');
  await expect(page.getByTestId('trial-banner')).toHaveCount(0);

  // The way in from the dashboard, and the way back.
  await page.getByRole('link', { name: '← Dashboard' }).click();
  const nav = page.getByRole('navigation', { name: 'Main' });
  const entry = nav.getByRole('link', { name: 'Read the wiki', includeHidden: true });
  if (!(await entry.isVisible())) {
    await nav
      .locator('li.nav-group', {
        has: page.getByRole('link', { name: 'Read the wiki', includeHidden: true }),
      })
      .locator('button.nav-group-toggle')
      .click();
  }
  await entry.click();
  await expect(page.getByRole('heading', { level: 1, name: 'The wiki' })).toBeVisible();

  expect(problems).toEqual([]);
});
