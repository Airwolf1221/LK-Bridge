/**
 * W4b.2 (ADR 0121): primary mode completed. Every bridge tool outside the wiki's own is classified (kept or withdrawn,
 * with the reason), the ADR's table is the classification's, and the running bridge in primary lists only what is kept;
 * LegendKeeper is frozen: its automation and audits are skipped, no change snapshot is taken, and the dashboard's
 * LegendKeeper-era actions are refused while their pages still read. Fixtures and the mock only.
 *
 * W7a.2 (ADR 0145): the withdrawn tools, the stopped jobs and most refused actions are gone, and the tool classification
 * with them (ADR 0121's table is history now). What stays: the job engine read-only in primary, no change snapshots,
 * the proposals' actions refused with the notice, and the mode on the session.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frozenAdminWrite, frozenNotice, LK_STOPS } from '../../src/wiki/freeze.js';
import { REPOSITORY_CONTENT_TOOLS } from '../../src/wiki/mode.js';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';

/** The engine's write observers: the snapshot service adds one, to take change snapshots (not in primary). */
const observers = (s: AdminStack) =>
  (s.runtime.engine as unknown as { writeObservers: Set<unknown> }).writeObservers.size;
let primaryObservers = -1;

describe('the freeze', () => {
  it('refuses the dashboard’s LegendKeeper-era actions, never a read, and never the bridge’s own', () => {
    expect(frozenAdminWrite('POST', '/proposals/p_1/approve')).toBe(true);
    expect(frozenAdminWrite('POST', '/proposals/p_1/reject')).toBe(true);
    for (const [m, p] of [
      ['GET', '/proposals'],
      ['POST', '/jobs/j_1/cancel'],
      ['POST', '/maintenance/database-prune/run'],
      ['POST', '/wiki/findings/fi_1/dismiss'],
      ['PUT', '/settings/config/WIKI_MODE'],
    ] as const)
      expect(frozenAdminWrite(m, p), `${m} ${p}`).toBe(false);
  });

  it('says since when', () => {
    expect(frozenNotice(Date.UTC(2026, 11, 20, 12))).toBe(
      'LegendKeeper is frozen since 20 December 2026: the wiki is primary.',
    );
    expect(frozenNotice(null)).toBe('LegendKeeper is frozen since the switch-over: the wiki is primary.');
    expect(LK_STOPS.join(' ')).toMatch(/change snapshots/);
  });
});

describe('the running bridge in primary', () => {
  let stack: AdminStack;
  beforeAll(async () => {
    stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  });
  afterAll(async () => {
    await stack.close();
  });

  it('takes no change snapshots (the snapshot service does not follow the engine’s writes)', async () => {
    await stack.runtime.snapshots.start();
    primaryObservers = observers(stack);
  });

  it('makes the job engine read-only: no write reaches LegendKeeper by any path', () => {
    expect(stack.runtime.engine.queries.controls().readOnly).toBe(true);
  });

  it('lists none of the LegendKeeper-era tools', () => {
    const names = stack.runtime.tools.map((t) => t.name);
    for (const n of REPOSITORY_CONTENT_TOOLS) expect(names, n).not.toContain(n);
    for (const n of ['bridge_info', 'list_projects', 'calendar_date', 'wiki_sweep', 'wiki_story'])
      expect(names, n).toContain(n);
  });

  it('refuses the LegendKeeper-era actions with the notice, and still reads their pages', async () => {
    const r = await stack.post('/api/admin/proposals/p_1/approve', {});
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: { code: 'LK_FROZEN' } });
    expect((r.json as { error: { message: string } }).error.message).toMatch(
      /^LegendKeeper is frozen since .*: the wiki is primary\.$/,
    );
    expect((await stack.get('/api/admin/proposals')).status).not.toBe(409);
  });

  it('tells the dashboard the mode (W4f: the Wiki page is gone; the date is on the Overview’s Wiki card)', async () => {
    const s = await stack.get('/api/admin/session');
    expect(s.json).toMatchObject({ wikiMode: 'primary' });
    // No wiki is open in this stack, so the Overview has no Wiki card (test/admin/w4f-overview.test.ts has it).
    expect(((await stack.get('/api/admin/overview')).json as { wiki: unknown }).wiki).toBeNull();
    expect((await stack.get('/api/admin/wiki/status')).status).toBe(404);
  });
});

describe('the running bridge in shadow', () => {
  let stack: AdminStack;
  beforeAll(async () => {
    stack = await startAdminStack({ env: { WIKI_ENABLED: 'true' } });
  });
  afterAll(async () => {
    await stack.close();
  });

  it('takes change snapshots: one more write observer than in primary', async () => {
    await stack.runtime.snapshots.start();
    expect(primaryObservers).toBeGreaterThanOrEqual(0);
    expect(observers(stack)).toBe(primaryObservers + 1);
  });

  it('refuses no action for the freeze (W7a.2: the LegendKeeper tools are gone in either mode)', async () => {
    const r = await stack.post('/api/admin/proposals/p_1/approve', {});
    expect(r.status).not.toBe(409);
    expect((await stack.get('/api/admin/session')).json).toMatchObject({
      wikiMode: 'shadow',
      primarySince: null,
    });
  });
});
