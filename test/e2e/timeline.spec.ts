/**
 * W5b.1 (ADR 0140): timelines in a real browser, against the real bridge and the timeline world (test/wiki/
 * w5b1-timeline-world.ts) added to the reader's:
 *
 * - an entity's Timeline tab drawn: its marks focusable in date order (Tab and the arrow keys), each said with its date
 *   as written, precision, truth, role and side; Enter opens its panel (participants by side), Escape closes it;
 * - zooming by keyboard and the buttons, panning by dragging, the range kept in the address; choosing a point on the
 *   axis sets the reader's date (in the address, and the cursor says it);
 * - the List view kept beside it, with “Add its date” for the owner;
 * - a phone's width: drawn, nothing wider than the screen, a drag moves it;
 * - the Timelines page: a lane added by name, the timeline saved, then listed;
 * - a frame of panning or zooming with the whole wiki's lane under 16 ms, measured on the heaviest view the server
 *   sends (a row of 300 marks of every kind and a row of bins, given in place of the small world's).
 *
 * Nothing the CSP refuses, no page error. Screenshots (desktop and phone) go to `test-results/screenshots/`.
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-not-a-secret';
const SHOTS = 'test-results/screenshots';
const CONTROL = `http://127.0.0.1:${Number(process.env.E2E_PORT ?? 8799) + 1}`;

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

test.beforeAll(async ({ request }) => {
  const r = await request.get(`${CONTROL}/wiki-timeline-world`);
  expect(r.ok()).toBe(true);
});

test('an entity’s timeline: marks in date order by keyboard, the panel, zoom, the axis, the list', async ({
  page,
}) => {
  const problems = watch(page);
  // R1.2 (ADR 0151): the list is the tab's default; the chart is `view=chart`.
  await signIn(page, '/ui/w/Kael%20Dorn/timeline?view=chart');
  const chart = page.getByTestId('timeline-chart');
  await expect(chart).toBeVisible();
  const marks = chart.getByTestId('timeline-mark');
  await expect(marks.first()).toBeVisible();
  // The view opens on what the lane holds, and the address keeps it.
  await expect(page.getByTestId('timeline-range')).toHaveText(/^5A 7\d\d – 5A 931$/);
  await expect(page).toHaveURL(/from=5A\+7\d\d&to=5A\+931/);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/timeline-entity-desktop.png`, fullPage: true });

  // Each mark says itself: its name, its date as written, its precision; truth and side where it has them.
  const labels = await marks.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  expect(labels.some((l) => /^Founding of the Ward, Isar 3rd, 5A 821 \(day\)/.test(l))).toBe(true);
  expect(labels.some((l) => /^Muster of Isar, Isar 5A 825 \(month\)/.test(l))).toBe(true);
  expect(labels.some((l) => /^The Long Ride, .*\(approximate\)/.test(l))).toBe(true);
  expect(labels.some((l) => /^The Disputed Duel, .*contested/.test(l))).toBe(true);
  expect(labels.some((l) => /^Siege of the Ford, .*as defender, on the side of the Ward/.test(l))).toBe(true);
  expect(labels.some((l) => /^Ashar City, .*possibly/.test(l))).toBe(true);

  // Tab visits the marks in date order: the first mark, then on with the arrow key, each one later or the same.
  const lane = chart.getByTestId('timeline-lane').first();
  await lane.getByTestId('timeline-mark').first().focus();
  await expect(page.getByTestId('timeline-tip')).toBeVisible();
  const order: string[] = [];
  for (let i = 0; i < 6; i++) {
    order.push((await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) ?? '');
    await page.keyboard.press('ArrowRight');
  }
  expect(new Set(order).size).toBe(6);
  const tabbed = await lane
    .getByTestId('timeline-mark')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(order).toEqual(tabbed.slice(0, 6));
  await lane.getByTestId('timeline-mark').first().focus();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(tabbed[1]);

  // Enter opens the siege's panel: who took part, by side; Escape closes it.
  const siege = lane.getByRole('button', { name: /^Siege of the Ford,/ });
  await siege.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('timeline-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('panel-side')).toHaveText([
    /the Ward: Kael Dorn \(defender\)/,
    /Voss: Tarek Voss \(besieger\)/,
  ]);
  await expect(panel.getByRole('heading', { level: 3 })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  // Zoom in by the keyboard: the range narrows and the address follows.
  const box = page.getByTestId('timeline-box');
  await box.focus();
  const before = await page.getByTestId('timeline-range').textContent();
  await page.keyboard.press('+');
  await page.keyboard.press('+');
  await expect(page.getByTestId('timeline-range')).not.toHaveText(before ?? '');
  // A drag pans it.
  const at = await box.boundingBox();
  const shown = await page.getByTestId('timeline-range').textContent();
  await page.mouse.move(at!.x + at!.width * 0.7, at!.y + 120);
  await page.mouse.down();
  await page.mouse.move(at!.x + at!.width * 0.3, at!.y + 120, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('timeline-range')).not.toHaveText(shown ?? '');
  // The whole span, then a point on the axis sets the reader's date.
  await page.getByRole('button', { name: 'The whole span' }).click();
  await expect(page.getByTestId('timeline-range')).toHaveText(/^AA .* – 5A 931$/);
  await page.goto('/ui/w/Kael%20Dorn/timeline?view=chart&from=5A+800&to=5A+900');
  const axis = page.getByTestId('timeline-axis');
  await expect(axis).toBeVisible();
  const a = await axis.boundingBox();
  await axis.click({ position: { x: a!.width / 2, y: 30 } });
  await expect(page).toHaveURL(/asOf=5A\+8[45]\d/);
  await expect(page.getByTestId('date-said')).toContainText(/Reading as of 5A 8[45]\d/);
  await expect(axis).toHaveAttribute('aria-label', /as of 5A 8[45]\d/);

  // The list (R1.2: the default): the owner adds an undated event's date there.
  await page.getByRole('link', { name: 'List', exact: true }).click();
  const undated = page.getByTestId('timeline-vertical-undated');
  await expect(undated).toContainText('A Night Unremembered');
  await expect(undated.getByRole('button', { name: 'Add its date' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('a phone: the timeline is drawn within the screen and moves with a drag', async ({ browser }) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  const problems = watch(page);
  await signIn(page, '/ui/w/Kael%20Dorn/timeline?view=chart');
  const box = page.getByTestId('timeline-box');
  await expect(box.getByTestId('timeline-mark').first()).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/timeline-entity-phone.png`, fullPage: true });
  // The buttons zoom as well as a pinch does.
  const before = await page.getByTestId('timeline-range').textContent();
  await page.getByRole('button', { name: 'Zoom in' }).tap();
  await expect(page.getByTestId('timeline-range')).not.toHaveText(before ?? '');
  // A sideways drag (touch-action lets the page scroll up and down, not sideways).
  const plot = box.locator('svg.tl-plot:not(.tl-axis)').first();
  const at = (await box.boundingBox())!;
  const shown = await page.getByTestId('timeline-range').textContent();
  await plot.dispatchEvent('pointerdown', {
    pointerId: 7,
    clientX: at.x + 300,
    clientY: at.y + 100,
    isPrimary: true,
    pointerType: 'touch',
    bubbles: true,
  });
  for (let x = 290; x >= 100; x -= 10)
    await plot.dispatchEvent('pointermove', {
      pointerId: 7,
      clientX: at.x + x,
      clientY: at.y + 100,
      isPrimary: true,
      pointerType: 'touch',
      bubbles: true,
    });
  await plot.dispatchEvent('pointerup', {
    pointerId: 7,
    clientX: at.x + 100,
    clientY: at.y + 100,
    pointerType: 'touch',
    bubbles: true,
  });
  await expect(page.getByTestId('timeline-range')).not.toHaveText(shown ?? '');
  expect(problems).toEqual([]);
  await ctx.close();
});

test('the Timelines page: lanes by name, saved, then listed', async ({ page }) => {
  const problems = watch(page);
  await signIn(page, '/ui/w/timelines');
  await page.getByRole('link', { name: 'New timeline' }).click();
  await expect(page).toHaveURL(/\/ui\/w\/timeline/);
  const add = page.getByRole('form', { name: 'Add a lane' });
  await add.getByRole('textbox', { name: 'Name' }).fill('Kael Dorn');
  await add.getByRole('button', { name: 'Add the lane' }).click();
  await add.getByRole('textbox', { name: 'Name' }).fill('Tarek Voss');
  await add.getByRole('button', { name: 'Add the lane' }).click();
  // The list (R1.2) names both lanes; the chart draws them.
  await expect(page.getByRole('list', { name: 'The lanes' }).getByRole('listitem')).toHaveCount(2);
  await page.getByRole('link', { name: 'Chart', exact: true }).click();
  await expect(page.getByTestId('timeline-lane')).toHaveCount(2);
  await expect(page).toHaveURL(/lane=e%3AKael\+Dorn&lane=e%3ATarek\+Voss/);
  await page.getByRole('button', { name: 'Save the timeline' }).click();
  await page.getByLabel('Title').fill('The Ford');
  await page.getByRole('form', { name: 'Save the timeline' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('timeline-title')).toHaveText('The Ford');
  await expect(page).toHaveURL(/\/ui\/w\/timelines\/the-ford/);
  await page.getByRole('link', { name: '← Timelines' }).click();
  await expect(page.getByTestId('timeline-list')).toContainText('The Ford');
  expect(problems).toEqual([]);
});

/** The heaviest view the server sends: a row of 300 marks of every kind, and a row of bins (as the whole wiki's). */
function heavyView(lo: number, hi: number) {
  const n = 300;
  const kinds = ['point', 'within', 'approximate', 'bounded', 'span', 'value', 'recurring'] as const;
  const at = (i: number) => lo + Math.floor(((hi - lo) * i) / n);
  const step = Math.floor((hi - lo) / n);
  const marks = Array.from({ length: n }, (_, i) => {
    const k = kinds[i % kinds.length]!;
    const a = at(i);
    const b = a + Math.max(1, Math.floor(step / 2));
    const shape =
      k === 'span'
        ? { kind: 'span', from: { lo: a, hi: a + 1 }, to: { lo: b, hi: b + 1 } }
        : k === 'approximate'
          ? { kind: 'approximate', lo: a, hi: b, centre: { lo: a + 1, hi: a + 2 } }
          : k === 'within'
            ? { kind: 'within', lo: a, hi: b, unit: 'year' }
            : k === 'value'
              ? { kind: 'value', lo: a, hi: a + 1, value: '300' }
              : k === 'recurring'
                ? { kind: 'recurring', lo: a, hi: b, words: 'every year', ticks: [a, (a + b) >> 1, b] }
                : { kind: k, lo: a, hi: b };
    return {
      id: `m${i}`,
      kind: 'event',
      label: `Event number ${i}`,
      date: '5A 900',
      precision: 'year',
      shape,
      truth: i % 11 === 0 ? 'possibly' : i % 13 === 0 ? 'contested' : 'true',
      sort: a,
    };
  });
  const bins = Array.from({ length: 200 }, (_, i) => ({
    lo: at(i),
    hi: at(i) + step,
    count: 1 + ((i * 37) % 90),
    names: ['A', 'B', 'C'],
  }));
  const row = (id: string, extra: object) => ({
    id,
    key: 'events',
    label: id,
    total: 9000,
    undated: [],
    undatedTotal: 0,
    ...extra,
  });
  return {
    lanes: [
      {
        param: 'all',
        spec: { kind: 'all' },
        kind: 'all',
        name: 'Every event',
        bands: [],
        rows: [row('Marks', { marks }), row('Counted', { marks: [], bins })],
        switches: [],
        extent: { lo, hi },
      },
    ],
    range: { lo, hi },
    cursor: null,
  };
}

test('a frame of panning or zooming with the whole wiki’s lane: under 16 ms', async ({ page }) => {
  await signIn(page, '/ui/w/chronology?view=chart');
  await expect(page.getByTestId('timeline-lane').first()).toBeVisible();
  // The range of 5A, as the scale gives it, for the heavy view's positions.
  const scale = (await (await page.request.get('/api/admin/wiki/read/timeline-scale')).json()) as {
    ages: { abbr: string; lo: number; hi: number }[];
  };
  const fifth = scale.ages.find((x) => x.abbr === '5A')!;
  await page.route(/\/api\/admin\/wiki\/read\/timeline-view/, (route) =>
    route.fulfill({ json: heavyView(fifth.lo, fifth.hi) }),
  );
  await page.goto('/ui/w/chronology?view=chart&from=5A+1&to=5A+931');
  const box = page.getByTestId('timeline-box');
  await expect(box.getByTestId('timeline-mark').first()).toBeVisible();
  const drawn = await box.locator('[data-tl-mark]').count();
  expect(drawn).toBeGreaterThan(300);
  // Each frame: a pointer move (pan) or a wheel step (zoom), then React's render and commit, then style and layout,
  // timed from the event to the layout read; the browser paints after.
  const frames = await page.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('[data-testid=timeline-box]')!;
    const plot = el.querySelector<SVGElement>('.tl-plot:not(.tl-axis)')!;
    const r = el.getBoundingClientRect();
    const nextTask = () =>
      new Promise<void>((done) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => done();
        ch.port2.postMessage(0);
      });
    const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
    const out: number[] = [];
    const y = r.top + 120;
    plot.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 3, clientX: r.left + 600, clientY: y, bubbles: true }),
    );
    for (let i = 0; i < 60; i++) {
      await frame();
      const t0 = performance.now();
      if (i % 2 === 0)
        plot.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: 3,
            clientX: r.left + 600 - i * 4,
            clientY: y,
            bubbles: true,
          }),
        );
      else
        plot.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: i % 4 === 1 ? -40 : 40,
            clientX: r.left + 400,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
      await nextTask();
      void el.getBoundingClientRect().width;
      void document.body.offsetHeight;
      out.push(performance.now() - t0);
    }
    plot.dispatchEvent(new PointerEvent('pointerup', { pointerId: 3, bubbles: true }));
    return out;
  });
  const sorted = [...frames].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length / 2)]!;
  const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
  console.log(
    `timeline frame (ms): p50 ${p50.toFixed(1)}, p95 ${p95.toFixed(1)}, max ${sorted.at(-1)!.toFixed(1)}`,
  );
  expect(p95).toBeLessThan(16 * (Number(process.env.WIKI_PERF_MULTIPLIER ?? '1') || 1));
});

test('a timeline block in a document: drawn where it stands, read-only, and opened in Timelines', async ({
  page,
  request,
}) => {
  const problems = watch(page);
  const r = await request.get(`${CONTROL}/wiki-timeline-block`);
  expect(r.ok()).toBe(true);
  const b = (await r.json()) as { document: string; saved: string; slug: string };
  await signIn(page, `/ui/w/doc/${b.document}`);
  const blocks = page.getByTestId('timeline-block');
  await expect(blocks).toHaveCount(2);
  // The saved timeline, by its title, as the list (R1.2), and the block's own lane over its own range (the dates as
  // written) as the chart, chosen in the block.
  await expect(blocks.nth(0)).toContainText('The Ford in its years');
  await expect(blocks.nth(0).getByTestId('timeline-vertical')).toContainText('Founding of the Ward');
  await blocks.nth(1).getByRole('button', { name: 'Chart', exact: true }).click();
  await expect(blocks.nth(1).getByTestId('timeline-range')).toHaveText(/^5A 840 – 5A 85\d$/);
  await expect(page.locator('figure.wiki-timeline figcaption')).toHaveText([
    'The saved timeline',
    'The siege years',
  ]);
  // Read-only: the axis sets no date, and the page's address is left as it was.
  await expect(blocks.nth(1).getByTestId('timeline-axis')).toHaveAttribute('role', 'img');
  await blocks.nth(1).getByRole('button', { name: 'Zoom in' }).click();
  await page.waitForTimeout(600);
  expect(page.url()).not.toMatch(/[?&](from|to|asOf)=/);
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/timeline-block-desktop.png`, fullPage: true });
  // “Open in Timelines”: the saved timeline's own page.
  await blocks.nth(0).getByRole('link', { name: 'Open in Timelines' }).click();
  await expect(page).toHaveURL(new RegExp(`/ui/w/timelines/${b.slug}`));
  await expect(page.getByTestId('timeline-vertical')).toBeVisible();
  expect(problems).toEqual([]);
});

test('the owner inserts a timeline from the editor’s toolbar: the page’s entity, saved and drawn', async ({
  page,
  request,
}) => {
  const problems = watch(page);
  const b = (await (await request.get(`${CONTROL}/wiki-timeline-block`)).json()) as { document: string };
  await signIn(page, `/ui/w/doc/${b.document}`);
  await expect(page.getByTestId('timeline-block')).toHaveCount(2);
  await page.getByRole('button', { name: 'edit the whole document' }).click();
  const editor = page.locator('.editor-surface .ProseMirror');
  await expect(editor).toBeVisible();
  // The blocks already there open in the editor as what they will draw.
  await expect(editor.locator('figure.wiki-timeline')).toHaveCount(2);
  await editor.getByText('Kael’s years at the Ford.').click();
  await page.getByRole('button', { name: 'Insert a timeline' }).click();
  const picker = page.getByTestId('timeline-picker');
  await expect(picker.getByRole('button', { name: 'The Ford in its years' })).toBeVisible();
  await picker.getByLabel('Caption').fill('Kael, all of it');
  await picker.getByRole('button', { name: 'Kael Dorn’s own timeline' }).click();
  await expect(editor.locator('figure.wiki-timeline')).toHaveCount(3);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByTestId('timeline-block')).toHaveCount(3);
  await expect(page.locator('figure.wiki-timeline figcaption').first()).toHaveText('Kael, all of it');
  expect(problems).toEqual([]);
});
