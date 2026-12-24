/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- route JSON */
/**
 * PERF-4 (issue #279, part 3): LegendKeeper is frozen and the wiki is the primary, so loading the Overview never sends
 * LegendKeeper anything and never waits for it. The Health card shows the last known state, or "not checked", and
 * only the page's Refresh (`refresh=true`) asks. In shadow mode nothing changes: the page asks, cached a minute. Every
 * LegendKeeper request here is held at the bridge (a LegendKeeper that never answers) and counted.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { startAdminStack, until, type AdminStack } from './helpers.js';

let stack: AdminStack | undefined;
afterEach(async () => {
  await stack?.close();
  stack = undefined;
});

/** Settles within `ms`, or says it did not. */
const within = <T>(p: Promise<T>, ms: number): Promise<T | 'waited'> =>
  Promise.race([p, new Promise<'waited'>((r) => setTimeout(() => r('waited'), ms))]);

describe('PERF-4: the Overview and LegendKeeper', () => {
  it('PERF-4 the Overview sends LegendKeeper nothing while the wiki is primary', async () => {
    stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
    const s = stack;
    const lk = s.gate(() => true);
    const seen = s.mock.calls.length;

    // Loading the page: it replies at once, with nothing known yet, and nothing was sent.
    const first = await within(s.get('/api/admin/overview'), 2_000);
    expect(first).not.toBe('waited');
    const page = first as Awaited<ReturnType<AdminStack['get']>>;
    expect(page.status, page.text).toBe(200);
    expect(page.json.health).toMatchObject({ checkedAt: null, reachable: null });
    expect(page.json.health.note).toMatch(/Refresh checks it/u);
    expect(lk.waiting()).toBe(0);
    expect(s.mock.calls.length).toBe(seen);

    // Refresh asks LegendKeeper, and waits for it.
    const refresh = s.get('/api/admin/overview?refresh=true');
    await until(() => lk.waiting() > 0);
    expect(lk.waiting()).toBe(1);
    lk.releaseAll();
    const refreshed = await refresh;
    expect(refreshed.status, refreshed.text).toBe(200);
    expect(refreshed.json.health).toMatchObject({ reachable: true, checkedAt: expect.any(Number) });
    const asked = s.mock.calls.length;
    expect(asked).toBeGreaterThan(seen);

    // Loading the page again: the last known state, however old it is, and nothing sent.
    const again = s.gate(() => true);
    const later = await within(s.get('/api/admin/overview'), 2_000);
    expect(later).not.toBe('waited');
    expect((later as Awaited<ReturnType<AdminStack['get']>>).json.health).toEqual(refreshed.json.health);
    expect(again.waiting()).toBe(0);
    expect(s.mock.calls.length).toBe(asked);
    again.releaseAll();
  });

  it('PERF-4 in shadow mode the Overview still asks LegendKeeper as before', async () => {
    stack = await startAdminStack();
    const s = stack;
    expect(s.runtime.config.wiki.mode).toBe('shadow');
    const lk = s.gate(() => true);
    const page = s.get('/api/admin/overview');
    await until(() => lk.waiting() > 0);
    lk.releaseAll();
    const r = await page;
    expect(r.status, r.text).toBe(200);
    expect(r.json.health).toMatchObject({ reachable: true, checkedAt: expect.any(Number) });
  });
});
