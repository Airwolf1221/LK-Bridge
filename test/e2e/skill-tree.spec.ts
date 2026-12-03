/**
 * T1 (ADR 0091): the Skill Tree Builder in a real browser, against the real bridge (mock LegendKeeper; the builder never
 * calls LegendKeeper anyway). It builds on a small sample tree (palette, autosave, undo, link, read-only view), then
 * measures drawing a tree of about 3,000 nodes and 4,000 links while panning and zooming. T2 (ADR 0092): the owner's
 * review of an agent's suggestion and question, from the list to the builder, approval saved by the autosave.
 *
 * `SKILL_TREE_SHOTS=<dir>` also saves screenshots there; `SKILL_TREE_PERF=<file>` writes the measurement as JSON.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8799);
const CONTROL = `http://127.0.0.1:${PORT + 1}`;
const PASSWORD = 'e2e-password-not-a-secret';
const SHOTS = process.env.SKILL_TREE_SHOTS;

async function signIn(page: Page, path: string) {
  await page.goto(path);
  await expect(page).toHaveURL(/\/oauth\/login\?return_to=/);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function fixture(
  page: Page,
  query: string,
): Promise<{ id: string; roots: number; nodes: number; edges: number }> {
  const r = await page.request.get(`${CONTROL}/skill-tree-fixture?${query}`);
  expect(r.ok()).toBe(true);
  return (await r.json()) as { id: string; roots: number; nodes: number; edges: number };
}

/** Two animation frames: whatever was asked to be drawn has been. */
const settle = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

test('builds on a sample tree: palette, autosave, undo, linking and the read-only view', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const tree = await fixture(page, 'clusters=3&graph=combat-e2e');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await signIn(page, '/ui/skill-trees');
  await expect(page.getByRole('heading', { name: 'Skill Trees' })).toBeVisible();
  await page.getByRole('link', { name: 'Sample Combat tree' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/ui/skill-trees/${tree.id}$`));
  const canvas = page.getByTestId('skill-tree-canvas');
  // Everything is in view once fitted: every node and every root is drawn.
  const all = tree.nodes + tree.roots;
  await expect(canvas).toHaveAttribute('data-drawn-nodes', String(all));
  await expect(page.getByText('All changes saved')).toBeVisible();
  await expect(page.getByText(/^0 errors$/)).toBeVisible();
  await shot(page, 'builder-sample');

  // A stat node from the palette, placed on empty canvas: saved by itself, then undone.
  await page.getByRole('button', { name: 'Stat node' }).click();
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + 60, box.y + 60);
  await expect(page.getByRole('region', { name: 'Node' })).toBeVisible();
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });
  await expect(canvas).toHaveAttribute('data-drawn-nodes', String(all + 1));
  // It is linked to nothing: an error on the canvas and in the list.
  await expect(page.getByText(/^1 errors$/)).toBeVisible();
  await page.getByRole('tab', { name: /^Problems/ }).click();
  await expect(page.getByRole('region', { name: 'Errors' })).toContainText('No root reaches this node');
  await shot(page, 'builder-problem');
  await canvas.focus();
  await page.keyboard.press('Control+z');
  await expect(canvas).toHaveAttribute('data-drawn-nodes', String(all));
  await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/^0 errors$/)).toBeVisible();

  // Search finds a node and selects it; the Totals tab shows what it costs from each root.
  await page.getByRole('searchbox', { name: 'Find a node by id or label' }).fill('agi-g1-notable');
  await page.getByRole('list', { name: 'Matches' }).getByRole('button').first().click();
  await expect(page.getByRole('region', { name: 'Node' })).toBeVisible();
  await page.getByRole('tab', { name: 'Totals' }).click();
  await expect(page.getByRole('table', { name: 'Path costs' })).toContainText('agi-entry');
  await shot(page, 'builder-totals');

  // The read-only view: no palette, no editing.
  await page.getByRole('link', { name: 'Read-only view' }).click();
  await expect(page.getByText('Read-only', { exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Palette' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('a node dragged onto a group’s centre snaps there and becomes its handle: dragging it moves the whole group', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const tree = await fixture(page, 'clusters=1&graph=combat-centre-e2e');
  await page.setViewportSize({ width: 1600, height: 1000 });
  await signIn(page, `/ui/skill-trees/${tree.id}`);
  const canvas = page.getByTestId('skill-tree-canvas');
  await expect(canvas).toHaveAttribute('data-drawn-nodes', String(tree.nodes + tree.roots), {
    timeout: 20_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (x: number, y: number) => ({ x: box.x + x, y: box.y + y });
  const layoutOf = async () => {
    await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 10_000 });
    const r = await page.request.get(`/api/admin/skill-trees/${tree.id}/export`);
    expect(r.ok()).toBe(true);
    return (
      (await r.json()) as {
        layout: {
          groups: { id: string; x: number; y: number; orbits: unknown[] }[];
          nodes: Record<
            string,
            { x: number; y: number; group: string | null; orbit: number | null; centre: boolean }
          >;
        };
      }
    ).layout;
  };

  const initial = await layoutOf();
  // A group, then a stat node beside it (snapping off, so it stays where it is put).
  const snap = page.getByLabel(/Snap to orbits and centres/);
  await snap.uncheck();
  await page.getByRole('button', { name: 'Group with orbits' }).click();
  const group = at(60, 60);
  await page.mouse.click(group.x, group.y);
  await page.getByRole('button', { name: 'Stat node' }).click();
  const start = at(60, 150);
  await page.mouse.click(start.x, start.y);
  await expect(page.getByRole('region', { name: 'Node' })).toBeVisible();
  const before = await layoutOf();
  const mine = before.groups.find((x) => !initial.groups.some((i) => i.id === x.id))!;
  const node = Object.keys(before.nodes).find((id) => !(id in initial.nodes))!;
  expect(before.nodes[node]).toMatchObject({ group: null, centre: false });

  // Dragged onto the centre of the group (within the reach of a slot) with snapping on: it joins the group there.
  await snap.check();
  await canvas.focus();
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++)
    await page.mouse.move(
      start.x + ((group.x + 3 - start.x) * i) / 8,
      start.y + ((group.y + 2 - start.y) * i) / 8,
    );
  await page.mouse.up();
  const anchored = await layoutOf();
  const g = anchored.groups.find((x) => x.id === mine.id)!;
  expect(anchored.nodes[node]).toMatchObject({ group: g.id, orbit: null, centre: true, x: g.x, y: g.y });
  await page.getByRole('region', { name: 'Node' }).getByRole('button', { name: 'Select its group' }).click();
  await expect(page.getByRole('region', { name: 'Group' })).toContainText(`${node} at its centre`);
  await shot(page, 'builder-centre-anchored');

  // Dragging the centre node moves the group, orbits and all, with the node staying on its centre.
  await page.mouse.move(group.x, group.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(group.x + (200 * i) / 8, group.y + (120 * i) / 8);
  await page.mouse.up();
  const moved = await layoutOf();
  const g2 = moved.groups.find((x) => x.id === mine.id)!;
  expect(g2.x).toBeGreaterThan(g.x);
  expect(g2.y).toBeGreaterThan(g.y);
  expect(g2.orbits).toEqual(g.orbits);
  expect(moved.nodes[node]).toMatchObject({ group: g.id, centre: true, x: g2.x, y: g2.y });
  await shot(page, 'builder-centre-moved');

  // Detach: it stays where it stands, the group where it is.
  await page.getByRole('searchbox', { name: 'Find a node by id or label' }).fill(node);
  await page.getByRole('list', { name: 'Matches' }).getByRole('button').first().click();
  await page.getByRole('button', { name: 'Detach' }).click();
  const detached = await layoutOf();
  expect(detached.nodes[node]).toMatchObject({ group: null, centre: false, x: g2.x, y: g2.y });
  expect(detached.groups.find((x) => x.id === mine.id)).toMatchObject({ x: g2.x, y: g2.y });
  expect(problems).toEqual([]);
});

test('reviews an agent’s suggestion and question: approved through the autosave, answered on the bridge', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  const tree = await fixture(page, 'clusters=1&graph=combat-review-e2e');
  const seeded = await page.request.get(`${CONTROL}/skill-tree-suggest-fixture?tree=${tree.id}`);
  expect(seeded.ok()).toBe(true);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await signIn(page, '/ui/skill-trees');
  const waiting = page.getByRole('region', { name: 'Agents’ suggestions' });
  await expect(waiting.getByRole('row')).toHaveCount(3);
  await waiting.getByRole('link', { name: 'str-g0-notable' }).click();
  await expect(page).toHaveURL(new RegExp(`/ui/skill-trees/${tree.id}\\?node=str-g0-notable$`));

  const canvas = page.getByTestId('skill-tree-canvas');
  await expect(canvas).toHaveAttribute('data-flagged', '2');
  await expect(page.getByTestId('review-count')).toHaveText('2');
  const card = page.getByRole('article', { name: 'Suggestion by E2E agent (PAT)' });
  await expect(card.getByText('A brute-force opener, as the intent asks.')).toBeVisible();
  await expect(card.getByText('10 AP', { exact: true })).toBeVisible();
  await shot(page, 'builder-review');
  await card.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByTestId('review-count')).toHaveText('1');
  await expect(page.getByText('All changes saved')).toBeVisible();

  // On the bridge: the node is approved from the suggestion, and the suggestion is approved with it.
  await page.reload();
  await expect(page.getByText('Approved from an agent’s suggestion.')).toBeVisible();
  await expect(page.getByTestId('review-count')).toHaveText('1');
  await page
    .getByRole('list', { name: 'Open suggestions and questions' })
    .getByRole('button')
    .first()
    .click();
  const q = page.getByRole('article', { name: 'Question from E2E agent (PAT)' });
  await expect(q.getByText('Is this a reaction or an action?')).toBeVisible();
  await q.getByLabel(/Your answer/).fill('An action, on the owner’s turn.');
  await q.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(page.getByTestId('review-count')).toHaveText('0');
  await expect(canvas).toHaveAttribute('data-flagged', '0');
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByRole('table', { name: 'Saved states' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('draws about 3,000 nodes and 4,000 links smoothly while panning and zooming', async ({ page }) => {
  const tree = await fixture(page, 'clusters=60&dense=1&graph=combat-scale');
  expect(tree.nodes).toBeGreaterThanOrEqual(3000);
  expect(tree.edges).toBeGreaterThanOrEqual(4000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await signIn(page, `/ui/skill-trees/${tree.id}`);
  const canvas = page.getByTestId('skill-tree-canvas');
  await expect(canvas).toHaveAttribute('data-drawn-nodes', /\d+/, { timeout: 20_000 });
  await settle(page);
  await shot(page, 'builder-scale-fit');
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2,
    cy = box.y + box.height / 2;
  const read = async () => ({
    ms: Number(await canvas.getAttribute('data-draw-ms')),
    nodes: Number(await canvas.getAttribute('data-drawn-nodes')),
    edges: Number(await canvas.getAttribute('data-drawn-edges')),
  });

  const fitted = await read();
  // Zoomed all the way out, every node is in view: the worst case for drawing.
  const samples: number[] = [];
  let mostNodes = 0;
  // Zoom in, then out, at the centre…
  for (let i = 0; i < 20; i++) {
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, i < 10 ? -240 : 240);
    await settle(page);
    const r = await read();
    samples.push(r.ms);
    mostNodes = Math.max(mostNodes, r.nodes);
  }
  // …and pan by dragging, with the browser's own frame times recorded meanwhile.
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    let last = performance.now();
    const tick = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(cx + Math.sin(i / 6) * 300, cy + Math.cos(i / 6) * 200);
    await settle(page);
    const r = await read();
    samples.push(r.ms);
    mostNodes = Math.max(mostNodes, r.nodes);
  }
  await page.mouse.up();
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __stop: boolean };
    w.__stop = true;
    return w.__frames.slice(1);
  });
  const sorted = [...samples].sort((a, b) => a - b);
  const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))]!;
  const frameSorted = [...frames].sort((a, b) => a - b);
  const result = {
    nodes: tree.nodes,
    edges: tree.edges,
    viewport: '1600×1000',
    fittedDrawMs: fitted.ms,
    fittedDrawnNodes: fitted.nodes,
    fittedDrawnEdges: fitted.edges,
    mostNodesDrawn: mostNodes,
    drawMs: { median: q(sorted, 0.5), p95: q(sorted, 0.95), max: sorted.at(-1) },
    frameMs: { median: q(frameSorted, 0.5), p95: q(frameSorted, 0.95), frames: frames.length },
  };
  console.log(`Skill Tree Builder drawing at scale: ${JSON.stringify(result)}`);
  if (process.env.SKILL_TREE_PERF)
    writeFileSync(process.env.SKILL_TREE_PERF, JSON.stringify(result, null, 2));
  await shot(page, 'builder-scale-zoomed');
  // Everything in view at once, still well inside one frame at 60 Hz on the test machine; a generous bound so a slow CI
  // machine does not fail it, while a regression to drawing everything every frame at full detail would.
  expect(fitted.nodes).toBeGreaterThanOrEqual(3000);
  expect(result.drawMs.median).toBeLessThan(50);
});
