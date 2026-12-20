/**
 * W4a (ADR 0119): the wiki's reading view in a real browser, against the real bridge and the reader world the e2e server
 * writes (test/wiki/reader-world.ts): opening an entity by name and by a former name; switching tabs (by mouse and
 * keyboard) and following a mention; changing the date and seeing a name and a fact change; a block-anchor link; search;
 * the tab's title; the way in from the dashboard and back. Nothing the CSP refuses, no page error. It saves desktop
 * and phone screenshots of an entity page (`test-results/screenshots/`, uploaded by CI).
 *
 * W4a.1 (the owner's first look): an entity with about twenty documents (Mehrana): tab rows that wrap and never scroll
 * sideways, a document's scope in full under the tab row, facts imported without dates read cleanly (no “unknown”, no
 * bracketed dates, “Imported without dates.” said once under a list), and the LegendKeeper index last. Its screenshots
 * (`entity-many-documents-desktop.png`, `…-phone.png`) are in the same folder.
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

/** R1.1 (ADR 0151): opens every folded section of the entity page's sidebar. */
async function openSidebar(page: Page) {
  const folded = page.locator('.entity-side .side-toggle[aria-expanded="false"]');
  while ((await folded.count()) > 0) await folded.first().click();
}

test('the reader: names, former names, tabs, mentions, the date, anchors, search and the tab’s title', async ({
  page,
  browser,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/Tarek%20Voss');

  // By name: a stub, marked as such (R2.2, ADR 0152: the badge only; the notice is gone), made from its facts and the
  // passages that mention it.
  await expect(heading(page)).toHaveText('Tarek Voss');
  await expect(page.locator('.entity-type')).toContainText('stub');
  await expect(page.getByTestId('stub-note')).toHaveCount(0);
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
  // R2.1 (ADR 0152): tabs are A–Z after a Core document, so Personality is no longer beside Biography: Home goes to
  // the first.
  await page.keyboard.press('Home');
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
  // A life switched from here keeps the date (R1.1, ADR 0151: in place, the life named in the address).
  await page.getByTestId('lives').getByRole('button', { pressed: false }).click();
  await expect(page).toHaveURL(/asOf=5A(\+|%20)890/);
  await expect(page).toHaveURL(/life=/);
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

  // W4f (ADR 0135): one wiki, no choice of it; the browser's tab names the page.
  await page.goto('/ui/w/geography');
  await expect(page.getByRole('combobox', { name: 'Which wiki' })).toHaveCount(0);
  await expect(page).toHaveTitle('Geography · Arkona');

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

/** No tab row scrolls sideways, and the tabs do wrap: more than one line of them. */
async function expectWrapping(page: Page) {
  const rows = await page.getByRole('tablist').evaluate((el) => {
    const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')];
    const lines = new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top)));
    return {
      tabs: tabs.length,
      lines: lines.size,
      scrolls: el.scrollWidth > el.clientWidth + 1,
      overflowX: getComputedStyle(el).overflowX,
      spill: tabs.some((t) => t.getBoundingClientRect().right > document.documentElement.clientWidth + 1),
    };
  });
  expect(rows.tabs).toBeGreaterThanOrEqual(24);
  expect(rows.lines).toBeGreaterThan(2);
  expect(rows.scrolls).toBe(false);
  expect(['auto', 'scroll']).not.toContain(rows.overflowX);
  expect(rows.spill).toBe(false);
  const page_ = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(page_).toBeLessThanOrEqual(1);
}

test('the reader’s first look: wrapping tabs, undated facts that read cleanly, the LegendKeeper index last', async ({
  page,
  browser,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/Mehrana%20al-Khalid');
  await expect(heading(page)).toHaveText('Mehrana the Twice-Born');
  const tabs = page.getByRole('tablist');

  // 1. An entity opens on its first other document; the LegendKeeper index is the last document tab.
  await expect(tabs.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.getByRole('tab').first()).toHaveText('Biography');
  const docTabs = await tabs.getByRole('tab').allTextContents();
  // R2.2 (ADR 0152): only the generated tabs that hold something (no passage elsewhere mentions Mehrana).
  const generated = ['Gallery', 'Relationships', 'Lived timeline', 'Unresolved'];
  expect(docTabs.slice(-5)).toEqual(['LegendKeeper index', ...generated]);
  expect(docTabs).toHaveLength(24);
  expect(docTabs).not.toContain('Index');

  // 2. A document tab shows only the document's name; its scope, in full, sits under the tab row.
  await expect(tabs.getByRole('tab', { name: /Biography/ })).not.toContainText('Both lives');
  await expect(page.getByTestId('tab-scope')).toHaveText('Both lives');
  const long = tabs.getByRole('tab', { name: 'Mehrana al-Khalid: The crossing of the Salahad' });
  await expect(long).toHaveText('Mehrana al-Khalid: The crossing of the Salahad');
  await long.click();
  await expect(page.getByTestId('tab-scope')).toHaveText(
    'Both lives, drawn from the Chronicle of the Salahad, the court records of Ashar and three later retellings',
  );

  // 3. Both tab rows wrap onto more lines, with no sideways scrollbar, at desktop width.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expectWrapping(page);

  // 4. Undated facts: no “unknown”, no “imported without dates” on each fact, no bracketed dates; said once under a list.
  await openSidebar(page);
  const side = page.getByRole('complementary', { name: 'About it' });
  await expect(side).toContainText('Order of the Veil');
  await expect(side).toContainText('Kingdom of Ashar · from 5A 912');
  const text = (await page.locator('main, body').first().innerText()).replace(/\s+/g, ' ');
  expect(text).not.toMatch(/unknown \(by/i);
  expect(text).not.toMatch(/\(from [^)]*\)/);
  expect(text).not.toMatch(/\(until [^)]*\)/);
  expect(text).not.toMatch(/\([^()]*\([^()]*\)[^()]*\)/);
  // The words appear only as the quiet line under a list, never on a fact.
  const note = page.getByTestId('undated-note');
  expect(text.match(/imported without dates/gi)).toHaveLength(await note.count());
  await expect(note.first()).toHaveText('Imported without dates.');
  // Once under each list, not once per fact: the sidebar's one list of memberships has exactly one.
  await expect(side.getByTestId('undated-note')).toHaveCount(1);
  // The truth labels are still there (the deduction, in the header).
  await expect(page.getByTestId('identity').first()).toContainText('Djinn');
  await expect(page.getByTestId('identity').first()).toContainText('deduction');
  // Relationships: the undated phase has no dates; the dated ones keep theirs; one quiet note under the list.
  await tabs.getByRole('tab', { name: 'Relationships' }).click();
  const phases = page.locator('.phases');
  await expect(phases).toContainText('Reconciled');
  await expect(phases).toContainText('Allies from 5A 915');
  await expect(phases.getByText('Reconciled')).not.toContainText('from');
  await expect(page.locator('#tab-panel').getByTestId('undated-note')).toHaveCount(1);
  await tabs.getByRole('tab', { name: 'Biography' }).click();

  // 5. The LegendKeeper index: last, in its own words, saying what it is; its address is its stored name's.
  await tabs.getByRole('tab', { name: 'LegendKeeper index' }).click();
  await expect(page).toHaveURL(/\/ui\/w\/Mehrana%20al-Khalid\/index/);
  await expect(page.getByTestId('routing-note')).toContainText('routing for the old repository');
  await expect(page.getByTestId('wiki-document')).toContainText('Routing for the old repository');
  await page.goto('/ui/w/Mehrana%20al-Khalid');
  await expect(tabs.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.getByRole('tab').first()).toHaveText('Biography');

  // Screenshots, from the top (the header is sticky), desktop and then phone width.
  mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/entity-many-documents-desktop.png`, fullPage: true });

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
  await p2.goto('/ui/w/Mehrana%20al-Khalid');
  await expect(p2.getByTestId('entity-name')).toHaveText('Mehrana the Twice-Born');
  await p2.getByRole('tab', { name: 'Mehrana al-Khalid: The crossing of the Salahad' }).click();
  await expect(p2.getByTestId('tab-scope')).toContainText('three later retellings');
  await expectWrapping(p2);
  // The scope wraps like body text: it is more than one line tall and not cut off.
  const scope = await p2.getByTestId('tab-scope').evaluate((el) => {
    const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4;
    return { lines: el.getBoundingClientRect().height / lh, cut: el.scrollWidth > el.clientWidth + 1 };
  });
  expect(scope.lines).toBeGreaterThan(1.5);
  expect(scope.cut).toBe(false);
  await p2.evaluate(() => window.scrollTo(0, 0));
  await p2.screenshot({ path: `${SHOTS}/entity-many-documents-phone.png`, fullPage: true });
  await phone.close();
  expect(phoneProblems).toEqual([]);
  expect(problems).toEqual([]);
});

/**
 * W4c.1 (ADR 0122): the owner's editor in a real browser: a click on a passage opens the editor there,
 * typed words and Ctrl+S save them as one revision, Done shows the document as it now reads. The editor's styles are
 * bundled (the CSP's `style-src 'self'` stays): nothing the CSP refuses, no page error.
 */
test('the owner’s editor: click a passage, type, save, done', async ({ page }) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/Mehrana%20al-Khalid/personality');
  const doc = page.getByTestId('wiki-document');
  await expect(doc).toContainText('She hums when thinking');
  await doc.getByText('She hums when thinking').click();
  const editor = page.getByTestId('doc-editor');
  await expect(editor).toBeVisible();
  const prose = editor.locator('.ProseMirror');
  await expect(prose).toContainText('She hums when thinking');
  await page.keyboard.press('End');
  await page.keyboard.type(' Softly, in the old tongue.');
  await expect(editor).toContainText('Unsaved changes');
  await page.keyboard.press('Control+s');
  await expect(editor.getByRole('status').filter({ hasText: 'Saved as' })).toBeVisible();
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByTestId('doc-editor')).toHaveCount(0);
  await expect(page.getByTestId('wiki-document')).toContainText('Softly, in the old tongue.');
  // Its phone width: the toolbar wraps, nothing spills sideways.
  await doc.getByText('Softly, in the old tongue.').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('doc-editor')).toBeVisible();
  await page.getByTestId('doc-editor').scrollIntoViewIfNeeded();
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/editor-phone.png` });
  const spill = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(spill).toBeLessThanOrEqual(1);
  expect(problems).toEqual([]);
});

/**
 * W4c.2 (ADR 0123): facts edited where the reader shows them, and a new entity, in a real browser: a
 * life's fact opens its form in place, a new value is said and saved as one revision, and the page says so; the form
 * fits a phone's width; "New" makes a stub. Nothing the CSP refuses, no page error, no refused request.
 */
test('the owner’s facts in place, and a new entity', async ({ page }) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/Mehrana%20al-Khalid');
  // R1.1 (ADR 0151): the header shows the open life's identity facts.
  const lives = page.getByTestId('identity');
  await expect(lives).toContainText('Mehrani');
  const row = lives.locator('.fact-editable', { hasText: 'Mehrani' }).first();
  await row.getByRole('button', { name: /^Edit / }).click();
  const form = page.getByTestId('fact-editor');
  await expect(form).toBeVisible();
  const value = form.getByRole('textbox', { name: 'Cultural belonging' });
  await value.fill('Mehrani of the Reach');
  await expect(form.getByTestId('new-value')).toBeVisible();
  await form.getByRole('combobox', { name: 'From: precision' }).selectOption('year');
  await form.getByRole('textbox', { name: 'From' }).fill('5A 906');
  await expect(form.getByTestId('date-start-words')).toContainText('Reads as 5A 906');
  // Its phone width: the form fits, nothing spills sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  await form.scrollIntoViewIfNeeded();
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/fact-form-phone.png` });
  const spill = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(spill).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('saved-note')).toContainText('Saved as r_');
  await expect(lives).toContainText('Mehrani of the Reach');

  await page.getByRole('navigation', { name: 'The wiki' }).getByRole('link', { name: 'New' }).click();
  const make = page.getByTestId('new-entity');
  await make.getByRole('textbox', { name: 'Name', exact: true }).fill('Seren Vale');
  await make.getByRole('button', { name: 'Make it', exact: true }).click();
  await expect(heading(page)).toHaveText('Seren Vale');
  // R2.2 (ADR 0152): where the stub notice was, the owner is offered a description.
  await expect(page.getByTestId('add-description').first()).toBeVisible();
  expect(problems).toEqual([]);
});

/**
 * W4c.3 (ADR 0124): collections in a real browser: Browse's filters saved as a collection, its page with
 * the entities and their header facts; an entity added to a new list from its page; the list reordered and noted; the
 * Collections section listing both. It fits a phone's width. Nothing the CSP refuses, no page error, no refused request.
 */
test('the owner’s collections: a saved search, a list from an entity’s page', async ({ page }) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/browse?type=place');
  await expect(page.getByTestId('browse-list')).toContainText('Ashar City');
  await page.getByRole('button', { name: 'Save as collection' }).click();
  const form = page.getByRole('form', { name: 'New collection' });
  await form.getByLabel('Title').fill('Every place');
  await form.getByRole('button', { name: 'Save the search' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Every place' })).toBeVisible();
  await expect(page.getByTestId('collection-members')).toContainText('Ashar City');

  await page.goto('/ui/w/Tarek%20Voss');
  await expect(heading(page)).toHaveText('Tarek Voss');
  await openSidebar(page);
  await page.getByRole('button', { name: 'Add to collection' }).click();
  const add = page.getByTestId('add-to-collection');
  await add.getByRole('button', { name: 'A new list with Tarek Voss' }).click();
  await add.getByLabel('Title').fill('Rivals');
  await add.getByRole('button', { name: 'Make the list' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rivals' })).toBeVisible();
  await page.getByRole('button', { name: 'Note on Tarek Voss' }).click();
  await page.getByLabel('Note on Tarek Voss').fill('The duellist');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('collection-members')).toContainText('The duellist');

  await page.setViewportSize({ width: 390, height: 844 });
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/collection-phone.png` });
  const spill = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(spill).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.getByRole('navigation', { name: 'The wiki' }).getByRole('link', { name: 'Collections' }).click();
  const list = page.getByTestId('collection-list');
  await expect(list).toContainText('Every place');
  await expect(list).toContainText('Rivals');
  expect(problems).toEqual([]);
});

/** Asserts that what `locator` finds is wholly inside the window. */
async function inViewport(page: Page, what: string, locator: ReturnType<Page['locator']>) {
  await expect(locator, what).toBeVisible();
  const box = (await locator.boundingBox())!;
  const view = page.viewportSize()!;
  expect(
    {
      what,
      left: box.x >= 0,
      top: box.y >= 0,
      right: box.x + box.width <= view.width,
      bottom: box.y + box.height <= view.height,
    },
    `${what} at ${JSON.stringify(box)} in ${JSON.stringify(view)}`,
  ).toEqual({ what, left: true, top: true, right: true, bottom: true });
}

/**
 * W4c.4 (ADR 0125): a section edited where it stands, deep in the fixture world's largest document ("A history of
 * Arka", 112 passages), in a real browser. Clicking its last passage opens that section in place, and the
 * page doesn't jump; with the caret there, everything the editor asks or offers opens inside the window: the `@` and
 * `[[` suggestions, the mention panel, the link panel, the fact picker, the new names from the toolbar's count (and
 * the name chosen highlighted in view). A fact's form opened at the window's foot comes into view too. Nothing the
 * CSP refuses, no page error, no refused request.
 */
test('a section edited in place deep in a long document; every panel inside the window', async ({ page }) => {
  const problems = watch(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, '/ui/w/Arka');
  await page.getByRole('tab', { name: /A history of Arka/ }).click();
  const doc = page.getByTestId('wiki-document');
  await expect(doc).toContainText('Arka in the present');
  const last = doc.getByText(/^A later retelling, passage 6:/).last();
  await last.scrollIntoViewIfNeeded();
  // The page's foot: the passage wholly in view, so the click needs no scroll of its own.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await inViewport(page, 'the last passage', last);
  const was = (await last.boundingBox())!.y;
  await last.click({ position: { x: 40, y: 8 } });
  const section = page.getByTestId('section-editor');
  await expect(section.locator('.ProseMirror')).toBeVisible();
  // Only the last era's subsection is in the editor; the rest reads as it was.
  await expect(section.locator('.ProseMirror')).toContainText('What the later retellings add (8)');
  await expect(section.locator('.ProseMirror')).not.toContainText('Arka in the present, passage 1');
  await expect(doc.getByText(/^Arka in the present, passage 6\./)).toBeVisible();
  // The page doesn't jump: the passage clicked is where it was.
  const now = (await section.locator('.ProseMirror p').last().boundingBox())!.y;
  expect(Math.abs(now - was), `the passage moved from ${was} to ${now}`).toBeLessThanOrEqual(24);
  mkdirSync(SHOTS, { recursive: true });

  // The caret at the end of the document's last passage.
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' Beside it stood @Asha');
  await inViewport(page, 'the @ suggestions', page.getByTestId('mention-suggest'));
  await page.screenshot({ path: `${SHOTS}/section-suggest.png` });
  await page.keyboard.press('Enter');
  await expect(section.locator('.editor-mention').last()).toBeVisible();
  await section.locator('.editor-mention').last().click();
  await inViewport(page, 'the mention panel', page.getByTestId('mention-panel'));
  await page.getByTestId('mention-panel').getByRole('button', { name: 'Close' }).click();

  await page.keyboard.press('Control+End');
  await page.keyboard.type(' and [[Mehr');
  await inViewport(page, 'the [[ suggestions', page.getByTestId('mention-suggest'));
  await page.keyboard.press('Escape');

  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  await inViewport(page, 'the link panel', page.getByTestId('link-panel'));
  await page.getByTestId('link-panel').getByRole('button', { name: 'Cancel' }).click();

  await section.locator('.ProseMirror').press('Control+End');
  await page.getByRole('button', { name: 'Insert a fact' }).click();
  await inViewport(page, 'the fact picker', page.getByTestId('fact-picker'));
  await page.getByTestId('fact-picker').getByRole('button', { name: 'Close' }).click();

  await section.locator('.ProseMirror').press('Control+End');
  await page.keyboard.type(', and a friend of Ysolde Varn came after.');
  const count = page.getByRole('button', { name: /^\d+ new names?$/ });
  await inViewport(page, 'the new names’ count', count);
  await count.click();
  const names = page.getByTestId('names-panel');
  await inViewport(page, 'the new names', names);
  await names.getByRole('button', { name: 'Show “Ysolde Varn” in the text' }).click();
  await inViewport(page, 'the name shown', section.locator('.name-highlight'));
  await page.screenshot({ path: `${SHOTS}/section-names.png` });

  // A phone: the suggestions still open inside the window.
  await page.setViewportSize({ width: 390, height: 844 });
  await names.getByRole('button', { name: 'Close' }).click();
  await section.locator('.ProseMirror').press('Control+End');
  await page.keyboard.type(' @Mehr');
  await inViewport(page, 'the @ suggestions on a phone', page.getByTestId('mention-suggest'));
  await page.screenshot({ path: `${SHOTS}/section-phone.png` });
  await page.keyboard.press('Escape');
  const spill = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(spill).toBeLessThanOrEqual(1);

  // W4c.2's fact form, opened at the window's foot, comes into view.
  page.on('dialog', (d) => void d.accept());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/ui/w/Mehrana%20al-Khalid');
  const row = page.getByTestId('identity').locator('.fact-editable', { hasText: 'Mehrani' }).first();
  await expect(row).toBeVisible();
  const rowTop = (await row.boundingBox())!.y + (await page.evaluate(() => window.scrollY));
  await page.evaluate((y) => window.scrollTo(0, y), rowTop - 800 + 40);
  await row.getByRole('button', { name: /^Edit / }).click();
  // Taller than the window here: its start comes into view, below the header.
  const form = page.getByTestId('fact-editor');
  await expect(form).toBeVisible();
  const headerFoot = (await page.locator('.reader-header').boundingBox())!.height;
  await expect
    .poll(async () => {
      const b = (await form.boundingBox())!;
      return b.y >= headerFoot && b.y < 800 - 120;
    }, 'the fact’s form starts in view, below the header')
    .toBe(true);
  expect(problems).toEqual([]);
});

// ============================================================================================ W4c.5 (ADR 0126)

test('Review: an agent’s revision arrives live, opens to its changes, and is reverted after its preview', async ({
  page,
  request,
}) => {
  const problems = watch(page);
  await signIn(page, '/ui/review');
  await expect(page.getByRole('heading', { level: 1, name: 'Review' })).toBeVisible();
  // W4f (ADR 0135): one wiki, no choice of it; nothing an agent made is waiting yet.
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByText('Nothing to review: no unreviewed revision here.')).toBeVisible();

  // An agent's revision: the page shows it without a reload (the dashboard's `wiki` event).
  const control = `http://127.0.0.1:${Number(process.env.E2E_PORT ?? 8799) + 1}`;
  const made = (await (await request.get(`${control}/wiki-agent-edit`)).json()) as { revision: string };
  const row = page.locator(`[data-revision="${made.revision}"]`);
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row.getByTestId('who')).toHaveText('Claude desktop (writer)');
  await expect(row).toContainText('wiki_create');
  await expect(row.getByRole('button', { name: 'E2E Harbour' })).toBeVisible();
  await expect(page.getByRole('navigation').getByRole('link', { name: /^Review/ })).toContainText('1');

  await row.getByRole('button', { name: 'Show the changes' }).click();
  await expect(row.getByTestId('review-detail')).toContainText('E2E Harbour');

  await row.getByRole('button', { name: `Revert ${made.revision}` }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByTestId('revert-preview')).toBeVisible();
  await expect(dialog.getByTestId('goes-back')).toContainText('E2E Harbour');
  await dialog.getByRole('button', { name: 'Revert' }).click();
  await expect(page.getByTestId('wiki-status')).toContainText(`Reverted ${made.revision}`);
  // Reverted is reviewed: it leaves the unreviewed list, and shows as reverted under All.
  await expect(row).toHaveCount(0);
  await page.getByLabel('Show').selectOption('all');
  await expect(
    page.locator(`[data-revision="${made.revision}"]`).getByText('reverted', { exact: true }),
  ).toBeVisible();
  expect(problems).toEqual([]);
});
