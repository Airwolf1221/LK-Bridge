/**
 * W4b.2 (ADR 0121): primary mode completed. Every bridge tool outside the wiki's own is classified (kept or withdrawn,
 * with the reason), the ADR's table is the classification's, and the running bridge in primary lists only what is kept;
 * LegendKeeper is frozen: its automation and audits are skipped, no change snapshot is taken, and the dashboard's
 * LegendKeeper-era actions are refused while their pages still read. Fixtures and the mock only.
 *
 * W7a.2 (ADR 0145): the withdrawn tools, the stopped jobs and most refused actions are gone, and the tool classification
 * with them (ADR 0121's table is history now). W7a.5: the job engine, change snapshots and the proposals went too, so
 * nothing is left to refuse. What stays: the notice, the LegendKeeper-era tools absent, and the mode on the session.
 *
 * LEFT-2 (#349): the withdrawn tools' names, a list only this test read, went. The guard is rewritten to hold for any
 * tool, named or not: no tool given to an agent can write to LegendKeeper, apart from lk_draft writing to its own
 * drafts (W6.0b, ADR 0167).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LK_ALLOWED_OPERATIONS, LK_DRAFT_OPERATIONS, LK_READ_OPERATIONS } from '../../src/lk/allowed.js';
import { requireOperation } from '../../src/lk/registry.js';
import { frozenNotice } from '../../src/wiki/freeze.js';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';

describe('the freeze', () => {
  it('says since when', () => {
    expect(frozenNotice(Date.UTC(2026, 11, 20, 12))).toBe(
      'LegendKeeper is frozen since 20 December 2026: the wiki is primary.',
    );
    expect(frozenNotice(null)).toBe('LegendKeeper is frozen since the switch-over: the wiki is primary.');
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

  it('E-27 offers no tool that writes to LegendKeeper, but lk_draft to its own drafts (W6.0b)', () => {
    // Only lk_read and lk_draft hold a LegendKeeper client or send through callOp: every other tool cannot reach it.
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
      );
    const reaching = files('src/mcp')
      .filter((f) => /\bcallOp\(|\bprojects\.client\(/.test(readFileSync(f, 'utf8')))
      .map((f) => f.replaceAll('\\', '/'))
      .sort();
    expect(reaching).toEqual(['src/mcp/tools/lk-draft.ts', 'src/mcp/tools/lk-read.ts']);
    // lk_read names only reads.
    const read = readFileSync('src/mcp/tools/lk-read.ts', 'utf8');
    const named = [...read.matchAll(/\b(?:call|listAll)\('(\w+)'/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(0);
    for (const op of named) expect(LK_READ_OPERATIONS as readonly string[], op).toContain(op);
    for (const op of LK_READ_OPERATIONS) expect(requireOperation(op).method, op).toBe('GET');
    // Every write the bridge may send at all is one of lk_draft's, which callOp refuses anywhere but a draft of its
    // own (test/tools/w6-0b-lk-draft.test.ts, "whatever code asks, callOp sends no write but to a draft").
    for (const op of LK_ALLOWED_OPERATIONS)
      if (requireOperation(op).method !== 'GET')
        expect(LK_DRAFT_OPERATIONS as readonly string[], op).toContain(op);
    const names = stack.runtime.tools.map((t) => t.name);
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
