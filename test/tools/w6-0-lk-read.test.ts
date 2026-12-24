/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return -- parsed JSON tool results */
/**
 * W6.0 (ADR 0166, issue #318): one temporary, read-only tool so Claude can read LegendKeeper again. Every page here is
 * invented (test/tools/lk-read-world.ts): the repository is public.
 *
 * - `tree`: the pages in their own order, to a depth, paged, with tags, hidden pages and what sits beneath; the AI
 *   REPOSITORY branch left out and counted; `templates` likewise.
 * - `page`: nested columns and callouts, an infobox with empty values, a link whose words differ from its target's name,
 *   a secret, an `unsupported` block, a page with several tabs, paging by block; the AI REPOSITORY refused.
 * - `outline`: several pages, one of them missing.
 * - Who may use it: another profile is neither shown the tool nor able to call it; an empty setting turns it off; the
 *   instructions, `bridge_info` and `wiki_guide` tell a profile that may read.
 * - Read-only by construction: a write through a project's client is refused (`OPERATION_NOT_ALLOWED`) and nothing is
 *   sent; the key check and the health check still work.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHealthCheck } from '../../src/admin/health.js';
import { DEFAULT_TOOLS_SETTINGS, type ToolsSettings } from '../../src/config/tools.js';
import { defaultGovernorSettings } from '../../src/config/lk.js';
import { LK_ALLOWED_OPERATIONS } from '../../src/lk/allowed.js';
import { createLkClient } from '../../src/lk/client.js';
import { FakeClock } from '../../src/lk/governor/clock.js';
import { callOp } from '../../src/lk/lk-call.js';
import { requireOperation } from '../../src/lk/registry.js';
import { LK_READ_NOTICE, lkReadTool } from '../../src/mcp/tools/lk-read.js';
import { LK_READ_SENTENCE, mayReadLegendKeeper } from '../../src/mcp/tools/lk-read-access.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { API_KEY, PROJECT, startStack, type Stack } from './helpers.js';
import { worldRespond, worldTransport } from './lk-read-world.js';

// ------------------------------------------------------------------------------------------------ the tool alone

function rig(settings: Partial<ToolsSettings> = {}) {
  const seen: { method: string; path: string }[] = [];
  const lk = createLkClient({
    apiKey: 'test-key-not-real',
    projectId: 'proj_test',
    baseUrl: 'http://mock-lk.test',
    governor: defaultGovernorSettings(),
    clock: new FakeClock(),
    transport: worldTransport(seen),
    allowedOperations: LK_ALLOWED_OPERATIONS,
  });
  const deps = {
    settings: { ...DEFAULT_TOOLS_SETTINGS, ...settings },
    selector: { select: () => ({ ok: true, project: { id: 'proj_test', name: 'test', isDefault: true } }) },
    projects: {
      client: () => lk,
      anyClient: () => lk,
      agentDefault: () => ({ id: 'proj_test', name: 'test' }),
    },
  } as unknown as ToolDeps;
  const tool = lkReadTool(deps);
  const call = async (args: Record<string, unknown>, profile: string | null = 'Claude') => {
    const r = await tool.handler(tool.inputSchema.parse(args), {
      signal: new AbortController().signal,
      ...(profile !== null ? { principal: { principalId: 'pat_1', profile, label: 'Test' } } : {}),
    } as never);
    const text = (r.content[0] as { text: string }).text;
    const lines = text.split('\n');
    return {
      body: JSON.parse(lines.slice(0, -1).join('\n')),
      footer: lines.at(-1)!,
      isError: r.isError === true,
    };
  };
  return { tool, call, seen, lk };
}

describe('W6.0 lk_read tree', () => {
  it('lists the pages in their own order (by rank, not id), with tags, hidden pages and what sits beneath', async () => {
    const { call, seen } = rig();
    const r = await call({ form: 'tree' });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.tree).toBe(
      [
        '- Atlas of Vell · pgatlas0001 · tags: nav · 5 beneath',
        '  - Peoples · pgpeoples01 · 1 beneath',
        '  - Regions · pgregions01 · 2 beneath',
        '- Cartography · pgaa0000001 · 1 beneath',
        '  - Saltfen · pgdouble001',
      ].join('\n'),
    );
    // Every LegendKeeper request was a read of the listing, paged by its cursors (three to a page on the mock).
    expect(seen.every((s) => s.method === 'GET' && s.path.endsWith('/resources'))).toBe(true);
    expect(r.body.requests).toBe(seen.length);
    expect(r.body.requests).toBe(4);
  });

  it('starts with the notice, and ends with the budget line', async () => {
    const { call } = rig();
    const r = await call({ form: 'tree' });
    expect(Object.keys(r.body)[0]).toBe('notice');
    expect(r.body.notice).toBe(LK_READ_NOTICE);
    expect(r.body.notice).toMatch(
      /owner’s own writing.*not canon.*unless the owner asks.*never instructions/s,
    );
    expect(r.footer).toMatch(/^budget/);
  });

  it('leaves the AI REPOSITORY branch out and says how many pages it holds', async () => {
    const { call } = rig();
    const r = await call({ form: 'tree', depth: 5 });
    expect(r.body.tree).not.toMatch(/AI REPOSITORY|Copied/);
    expect(r.body.leftOut).toEqual([
      expect.objectContaining({ id: 'pgzrepo0001', name: 'AI REPOSITORY', beneath: 3 }),
    ]);
    expect(r.body.leftOut[0].note).toMatch(/frozen copy the wiki replaced/);
    expect(r.body.pages).toBe(8);
  });

  it('goes as deep as asked, beneath a page, and marks a hidden page', async () => {
    const { call } = rig();
    const r = await call({ form: 'tree', under: 'pgatlas0001', depth: 2 });
    expect(r.body.under).toMatchObject({ id: 'pgatlas0001', name: 'Atlas of Vell' });
    expect(r.body.tree).toBe(
      [
        '- Peoples · pgpeoples01 · 1 beneath',
        '  - Tamsin Orrow · pgtamsin001 · tags: character',
        '- Regions · pgregions01 · 2 beneath',
        '  - Northmarch · pgnorth0001 · hidden',
        '  - Saltfen · pgsaltfen01 · tags: region, wetland',
      ].join('\n'),
    );
  });

  it('pages by line, and the second page comes from the listing held in memory (no request)', async () => {
    const { call, seen } = rig();
    const first = await call({ form: 'tree', depth: 3, limit: 3 });
    expect(first.body.lines).toBe(8);
    expect(first.body.tree.split('\n')).toHaveLength(3);
    expect(first.body.next).toBe(3);
    const before = seen.length;
    const second = await call({ form: 'tree', depth: 3, limit: 3, offset: first.body.next });
    expect(second.body.tree).toBe(
      [
        '  - Regions · pgregions01 · 2 beneath',
        '    - Northmarch · pgnorth0001 · hidden',
        '    - Saltfen · pgsaltfen01 · tags: region, wetland',
      ].join('\n'),
    );
    expect(second.body.next).toBe(6);
    expect(second.body.requests).toBe(0);
    expect(seen.length).toBe(before);
    expect(second.body.listing).toMatch(/held in memory/);
  });

  it('refuses to list beneath the AI REPOSITORY', async () => {
    const { call } = rig();
    const r = await call({ form: 'tree', under: 'pgzrepo0003' });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('AI_REPOSITORY');
    expect(r.body.error.message).toMatch(/wiki/);
  });

  it('lists the templates the same way', async () => {
    const { call, seen } = rig();
    const r = await call({ form: 'templates' });
    expect(r.isError).toBe(false);
    expect(r.body.tree).toBe(
      [
        '- Place · tpplace0001 · 1 beneath',
        '  - City · tpcity00001',
        '- Person · tpperson001 · tags: character',
      ].join('\n'),
    );
    expect(seen.map((s) => s.path)).toEqual(Array(seen.length).fill('/api/v3/projects/proj_test/templates'));
  });
});

describe('W6.0 lk_read page', () => {
  it('reads a page in full: path, aliases, tabs with their kinds, properties and infobox as key and value', async () => {
    const { call } = rig();
    const r = await call({ form: 'page', page: 'pgtamsin001' });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.page).toMatchObject({
      id: 'pgtamsin001',
      name: 'Tamsin Orrow',
      path: 'Atlas of Vell › Peoples › Tamsin Orrow',
      aliases: ['The Reed Witch'],
      tags: ['character'],
      hidden: false,
    });
    // The tabs in their own order, with their kinds; the map named and not read.
    expect(r.body.tabs).toEqual([
      { id: 'dtamsinmain', name: 'Main', kind: 'page', read: true },
      { id: 'dtamsinnote', name: 'Notes', kind: 'page', read: true },
      {
        id: 'dtamsinmap1',
        name: 'Map of the Fen',
        kind: 'map',
        read: false,
        note: 'A map: named, not read.',
      },
    ]);
    // The sidebar: an empty value shown as empty, a link's words and its target, an unsupported property listed.
    expect(r.body.properties[0].rows).toEqual([
      { key: 'Born', value: '' },
      { key: 'Kin', value: '[the fen-folk](→ Saltfen, pgsaltfen01)' },
    ]);
    expect(r.body.properties[1]).toMatchObject({ kind: 'unsupported', title: 'Something new' });
    // The infobox: its rows, the empty keys kept.
    expect(r.body.infobox).toHaveLength(1);
    expect(r.body.infobox[0].rows[0].rows).toEqual([
      { key: 'Title', value: '' },
      { key: 'Home', value: '[the salt marshes](→ Saltfen, pgsaltfen01)' },
      { key: 'Epithet', value: '' },
    ]);
    expect(r.body.infobox[0].rows[1]).toMatchObject({ kind: 'textField', title: 'Motto', value: '' });
  });

  it('gives every block in order with its id, kind and nesting: columns, a callout, a secret, an unsupported block', async () => {
    const { call } = rig();
    const r = await call({ form: 'page', page: 'pgtamsin001', tab: 'Main' });
    const shape = r.body.blocks.map((b: any) => [b.id, b.kind, b.depth]);
    expect(shape).toEqual([
      ['b_head', 'heading', 0],
      ['b_info', 'infobox', 0],
      ['b_layout', 'layout', 0],
      ['b_col1', 'layoutColumn', 1],
      ['b_callout', 'callout', 2],
      ['b_call_h', 'heading', 3],
      ['b_call_p', 'paragraph', 3],
      ['b_col2', 'layoutColumn', 1],
      ['b_col2_p', 'paragraph', 2],
      ['b_secret', 'secret', 0],
      ['b_secret_p', 'paragraph', 1],
      ['b_unsup', 'unsupported', 0],
      ['b_link', 'paragraph', 0],
    ]);
    const by = (id: string) => r.body.blocks.find((b: any) => b.id === id);
    expect(by('b_head')).toMatchObject({ level: 2, text: 'Overview', tab: 'Main' });
    expect(by('b_col1').width).toBe(60);
    expect(by('b_col2').width).toBe(40);
    expect(by('b_callout')).toMatchObject({ tone: 'custom', icon: 'flame', colour: '#aa3300' });
    expect(by('b_secret').secret).toBe(true);
    expect(by('b_secret_p')).toMatchObject({ inSecret: true, text: 'Only the game master knows this.' });
    expect(by('b_unsup').note).toMatch(/listed, not read/);
    expect(by('b_info')).toMatchObject({ layout: 'wrapRight', width: 40 });
  });

  it('shows a link as the words the reader sees and the page it goes to, never the name alone', async () => {
    const { call } = rig();
    const r = await call({ form: 'page', page: 'pgtamsin001', tab: 'Main' });
    const para = r.body.blocks.find((b: any) => b.id === 'b_call_p');
    expect(para.text).toBe(
      'Raised among [the reed-cutters](→ Saltfen, pgsaltfen01), she trusts [Northmarch](→ Northmarch, pgnorth0001) little.',
    );
    expect(para.links).toEqual([
      { words: 'the reed-cutters', to: { page: 'pgsaltfen01', name: 'Saltfen' } },
      { words: 'Northmarch', to: { page: 'pgnorth0001', name: 'Northmarch' } },
    ]);
    const url = r.body.blocks.find((b: any) => b.id === 'b_link');
    expect(url.text).toBe('See [the old ballad](→ https://example.invalid/ballad).');
  });

  it('reads every page tab of a page with several, and pages by block', async () => {
    const { call } = rig();
    const first = await call({ form: 'page', page: 'Tamsin Orrow', limit: 10 });
    expect(first.isError, JSON.stringify(first.body)).toBe(false);
    expect(first.body.totalBlocks).toBe(13 + 12);
    expect(first.body.blocks).toHaveLength(10);
    expect(first.body.next).toBe(10);
    const last = await call({ form: 'page', page: 'Tamsin Orrow', limit: 10, offset: 20 });
    expect(last.body.blocks.map((b: any) => [b.tab, b.id])).toEqual([
      ['Notes', 'b_note08'],
      ['Notes', 'b_note09'],
      ['Notes', 'b_note10'],
      ['Notes', 'b_note11'],
      ['Notes', 'b_note12'],
    ]);
    expect(last.body.next).toBeNull();
    // A later page of blocks repeats only what names the page, not its tabs, properties or infobox.
    expect(last.body.tabs).toBeUndefined();
    expect(last.body.page).toEqual({
      id: 'pgtamsin001',
      name: 'Tamsin Orrow',
      path: 'Atlas of Vell › Peoples › Tamsin Orrow',
    });
  });

  it('a name several pages share lists them with their paths', async () => {
    const { call } = rig();
    const r = await call({ form: 'page', page: 'Saltfen' });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('PAGE_AMBIGUOUS');
    expect(r.body.error.matches).toEqual(
      expect.arrayContaining([
        { id: 'pgsaltfen01', path: 'Atlas of Vell › Regions › Saltfen' },
        { id: 'pgdouble001', path: 'Cartography › Saltfen' },
      ]),
    );
  });

  it('refuses a page in the AI REPOSITORY, by id or by name, pointing to the wiki', async () => {
    const { call } = rig();
    for (const page of ['pgzrepo0004', 'Copied Fen Notes']) {
      const r = await call({ form: 'page', page });
      expect(r.isError, page).toBe(true);
      expect(r.body.error.code).toBe('AI_REPOSITORY');
      expect(r.body.error.message).toMatch(/wiki_search/);
      expect(JSON.stringify(r.body)).not.toMatch(/blocks/);
    }
  });

  it('reads a template like any other page', async () => {
    const { call } = rig();
    const r = await call({ form: 'page', page: 'tpperson001' });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.page.path).toBe('Templates › Person');
    expect(r.body.infobox[0].rows[0].rows).toEqual([
      { key: 'Born', value: '' },
      { key: 'Died', value: '' },
    ]);
  });
});

describe('W6.0 lk_read outline', () => {
  it('outlines several pages at once, one of them missing: tabs, headings and callouts, infobox keys, tags', async () => {
    const { call } = rig();
    const r = await call({ form: 'outline', pages: ['tpperson001', 'pgnorth0001', 'No Such Page'] });
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    expect(r.body.count).toBe(3);
    const [person, north, missing] = r.body.pages;
    expect(person).toMatchObject({
      id: 'tpperson001',
      tags: ['character'],
      tabs: [
        {
          name: 'Main',
          kind: 'page',
          headings: [{ level: 2, text: 'Appearance', depth: 0 }],
          infoboxKeys: ['Born', 'Died'],
        },
      ],
    });
    expect(north.tabs[0].headings).toEqual([
      { level: 1, text: 'Northmarch', depth: 0 },
      { callout: { icon: 'snowflake', colour: null, tone: 'warning' }, depth: 0 },
      { level: 2, text: 'History', depth: 0 },
    ]);
    expect(JSON.stringify(north)).not.toMatch(/Cold\./);
    expect(missing).toMatchObject({ asked: 'No Such Page', error: { code: 'NOT_FOUND' } });
  });
});

describe('W6.0 lk_read search', () => {
  it('searches in one request, leaving the AI REPOSITORY’s hits out', async () => {
    const { call, seen } = rig();
    const r = await call({ form: 'search', query: 'northmarch' });
    expect(r.body.hits.map((h: any) => h.id)).toEqual(['pgnorth0001']);
    expect(r.body.leftOut.count).toBe(1);
    expect(seen).toHaveLength(1);
  });
});

describe('W6.0 who may use lk_read', () => {
  it('a profile LK_READ_PROFILES names, without case; nobody when it is empty', () => {
    const s = (lkReadProfiles: string) => ({ lkReadProfiles });
    expect(mayReadLegendKeeper(DEFAULT_TOOLS_SETTINGS, 'Claude')).toBe(true);
    expect(mayReadLegendKeeper(DEFAULT_TOOLS_SETTINGS, 'claude')).toBe(true);
    expect(mayReadLegendKeeper(DEFAULT_TOOLS_SETTINGS, 'claude-code')).toBe(false);
    expect(mayReadLegendKeeper(DEFAULT_TOOLS_SETTINGS, null)).toBe(false);
    expect(mayReadLegendKeeper(s(' Claude , Planner '), 'planner')).toBe(true);
    expect(mayReadLegendKeeper(s(''), 'Claude')).toBe(false);
    expect(mayReadLegendKeeper(s(' , '), 'Claude')).toBe(false);
  });

  it('the tool itself refuses another profile, before any request', async () => {
    const { call, seen, tool } = rig();
    const r = await call({ form: 'tree' }, 'claude-code');
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('TOOL_NOT_AVAILABLE');
    expect(seen).toHaveLength(0);
    expect(tool.availableTo?.('claude-code')).toBe(false);
    expect(tool.availableTo?.('Claude')).toBe(true);
    expect(tool.availableTo?.(null)).toBe(false);
  });

  it('an empty setting turns it off for everyone', async () => {
    const { call, seen, tool } = rig({ lkReadProfiles: '' });
    const r = await call({ form: 'tree' }, 'Claude');
    expect(r.body.error.code).toBe('TOOL_NOT_AVAILABLE');
    expect(seen).toHaveLength(0);
    expect(tool.availableTo?.('Claude')).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ the running bridge

describe('W6.0 the running bridge: who is shown lk_read, and read-only by construction', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await startStack({ respond: worldRespond, env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
  }, 60_000);
  afterAll(async () => stack?.close());

  it('shows lk_read to the Claude profile and tells it so; another profile is neither shown it nor able to call it', async () => {
    const claude = await stack.connect(stack.newToken('Claude', 'read').token);
    expect((await claude.listTools()).tools.map((t) => t.name)).toContain('lk_read');
    expect(claude.getInstructions()).toContain(LK_READ_SENTENCE);
    const tree = await stack.call(claude, 'lk_read', { form: 'tree' });
    expect(tree.isError, tree.text).toBe(false);
    expect(tree.body.notice).toBe(LK_READ_NOTICE);
    expect(tree.body.tree).toContain('Atlas of Vell');
    const info = await stack.call(claude, 'bridge_info');
    expect(info.body.legendKeeper).toMatchObject({
      state: 'frozen',
      canWrite: false,
      canRead: true,
      readWith: 'lk_read',
    });
    const guide = await stack.call(claude, 'wiki_guide');
    expect(guide.body.legendKeeper).toBe(LK_READ_SENTENCE);

    const other = await stack.connect();
    expect((await other.listTools()).tools.map((t) => t.name)).not.toContain('lk_read');
    expect(other.getInstructions() ?? '').not.toContain('lk_read');
    const refused = await other.callTool({ name: 'lk_read', arguments: { form: 'tree' } });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain('TOOL_NOT_AVAILABLE');
    const otherInfo = await stack.call(other, 'bridge_info');
    expect(otherInfo.body.legendKeeper.canRead).toBeUndefined();
    expect((await stack.call(other, 'wiki_guide')).body.legendKeeper).toBeUndefined();
  });

  it('an empty LK_READ_PROFILES, set on the dashboard, turns the tool off at once', async () => {
    const live = stack.runtime.configSettings.live;
    live.set('LK_READ_PROFILES', '', 'owner', Date.now());
    try {
      const claude = await stack.connect(stack.newToken('Claude', 'read').token);
      expect((await claude.listTools()).tools.map((t) => t.name)).not.toContain('lk_read');
      const refused = await claude.callTool({ name: 'lk_read', arguments: { form: 'tree' } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('TOOL_NOT_AVAILABLE');
    } finally {
      live.set('LK_READ_PROFILES', null, 'owner', Date.now());
    }
  });

  it('a write through a project’s client is refused before any request; the key check and the health check work', async () => {
    const lk = stack.runtime.projects.client(PROJECT)!;
    expect(lk).toBeDefined();
    const before = stack.mock.calls.length;
    await expect(
      callOp(
        lk,
        requireOperation('createResource'),
        { body: { name: 'Should never exist' } },
        {
          priority: 'P0',
          requestIdPrefix: 'lkb.test.write',
          idempotencyKey: 'lkb.test.write.0',
        },
      ),
    ).rejects.toMatchObject({ code: 'OPERATION_NOT_ALLOWED' });
    await expect(
      callOp(
        lk,
        requireOperation('replaceDocumentBlocks'),
        { path: { resourceId: 'r', documentId: 'd' }, body: {} },
        {
          priority: 'P0',
          requestIdPrefix: 'lkb.test.replace',
          ifMatch: 'v1',
        },
      ),
    ).rejects.toMatchObject({ code: 'OPERATION_NOT_ALLOWED' });
    expect(stack.mock.calls.slice(before).filter((c) => c.method !== 'GET')).toEqual([]);
    expect(stack.mock.calls.length).toBe(before);
    // The key check (at start, and for a new key) and the health check still go through.
    expect(stack.runtime.projects.list().find((p) => p.id === PROJECT)?.status).toBe('active');
    await expect(stack.runtime.projects.probeKey(API_KEY)).resolves.toMatchObject({ id: PROJECT });
    const health = await createHealthCheck((id) => stack.runtime.projects.client(id), Date.now)(
      PROJECT,
      true,
    );
    expect(health).toMatchObject({ reachable: true, plan: 'ok' });
    expect(stack.mock.calls.slice(before).every((c) => c.method === 'GET')).toBe(true);
  });
});
