/**
 * W4b.2 (ADR 0121): primary mode completed. Every bridge tool outside the wiki's own is classified (kept or withdrawn,
 * with the reason), the ADR's table is the classification's, and the running bridge in primary lists only what is kept;
 * LegendKeeper is frozen: its automation and audits are skipped, no change snapshot is taken, and the dashboard's
 * LegendKeeper-era actions are refused while their pages still read. Fixtures and the mock only.
 *
 * W7a.2 (ADR 0145): the withdrawn tools, the stopped jobs and most refused actions are gone, and the tool classification
 * with them (ADR 0121's table is history now). W7a.5: the job engine, change snapshots and the proposals went too, so
 * nothing is left to refuse. What stays: the notice, the LegendKeeper-era tools absent, and the mode on the session.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frozenNotice, LK_STOPS } from '../../src/wiki/freeze.js';
import { REPOSITORY_CONTENT_TOOLS } from '../../src/wiki/mode.js';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';

describe('the freeze', () => {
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

  it('E-27 keeps the historical withdrawal inventory out of the registered tools', () => {
    const names = stack.runtime.tools.map((t) => t.name);
    for (const n of REPOSITORY_CONTENT_TOOLS) expect(names, n).not.toContain(n);
    for (const n of ['bridge_info', 'list_projects', 'calendar_date', 'wiki_sweep', 'wiki_story'])
      expect(names, n).toContain(n);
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

  it('says it is in shadow (W7a.2: the LegendKeeper tools are gone in either mode)', async () => {
    expect((await stack.get('/api/admin/session')).json).toMatchObject({
      wikiMode: 'shadow',
      primarySince: null,
    });
  });
});
