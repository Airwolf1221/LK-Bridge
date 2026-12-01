/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed MCP responses */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { DEFAULT_PROGRESSION_SETTINGS } from '../../src/config/tools.js';
import { classprof, plan, replay } from '../../src/progression/index.js';
import { eventBlock } from '../../src/progression/native/ledger.js';
import { CORE_TEMPLATE, factsWorld, P, SidebarModel, type FactsWorld } from '../facts/world.js';
import { PROJECT } from '../tools/helpers.js';
import { stats, proof } from '../unit/progression/world.js';

const resource = P.miyabi;
const propertyId = 'meter001';
const hp = { id: 'meter-hp', name: 'HP', icon: 'heart', color: '#112233', current: 3, max: 10 };
const ap = {
  id: 'meter-ap',
  name: 'AP',
  icon: 'bolt',
  color: '#334455',
  ratingIcon: 'spark',
  current: 5,
  max: 7,
};
const templateAp = { ...ap, id: 'template-ap', icon: 'star', color: '#123456' };
const flags = {
  mode: 'pool',
  showText: false,
  showIcon: true,
  showMax: true,
  isTitleHidden: true,
  isHidden: false,
};
const meter = (items = [hp, ap]) => ({
  id: propertyId,
  kind: 'meter' as const,
  title: 'Pools',
  meter: { ...flags, items },
});
const secret = 'umbrachronicle originated in 4A 416.';
const blockId = 'infobox1';
const infobox = {
  id: blockId,
  kind: 'infobox',
  layout: 'wrapRight',
  width: 40,
  rows: [
    {
      id: 'group001',
      kind: 'keyValue',
      title: 'System',
      rows: [
        { id: 'row00001', key: 'Rank', rank: 'b', content: [{ text: 'A' }] },
        { id: 'row00002', key: 'Title', rank: 'c', content: [{ text: 'Keeps its style', bold: true }] },
      ],
    },
    { id: 'prop0002', kind: 'unsupported', originalKind: 'custom' },
  ],
};
const unsupported = { id: 'unsup001', kind: 'unsupported', originalKind: 'widget' };

const definitions = { model: classprof([]), abilities: [] };
const created = plan(
  replay([], definitions),
  {
    eventId: 'probe-create',
    type: 'core.create',
    kumikanDate: 'fixture',
    inputs: { race: 'human' },
  },
  [],
  definitions,
);
const adult = plan(
  created.newState,
  {
    eventId: 'probe-adult',
    type: 'core.adulthood',
    kumikanDate: 'fixture',
    inputs: stats(3, 2, 2),
  },
  proof('biological adulthood'),
  definitions,
);
const correction = plan(
  adult.newState,
  {
    eventId: 'probe-correct',
    type: 'core.adulthood',
    kumikanDate: 'fixture',
    inputs: stats(2, 3, 2),
    supersedes: 'probe-adult',
  },
  proof('biological adulthood'),
  definitions,
);

let w: FactsWorld;
let client: Client;
let mainId: string;
let hiddenId: string;
let hiddenPrefixId: string;
let ledgerId: string;
const call = (tool: string, args: Record<string, unknown> = {}) =>
  w.stack.call(client, tool, { project: PROJECT, ...args });
const sidebar = async () =>
  (await call('get_resource', { resource })).body.resource.sidebar as Record<string, unknown>[];
const property = async () => (await sidebar()).find((p) => p.id === propertyId)!;
const edit = (propertyVersion: unknown, change: Record<string, unknown>, dryRun = false) =>
  call('set_meter', { resource, propertyId, propertyVersion, edit: change, dryRun });
const writes = () => w.sidebars.requests.filter((r) => r.method === 'PATCH' && r.path.includes(propertyId));
const storedMeter = () => w.sidebars.pages.get(resource)!.props.find((p) => p.id === propertyId)!.meter!;
const append = (event: unknown, dryRun = false) => call('append_system_ledger', { resource, event, dryRun });
const ledger = () => w.repo.blocks.get(ledgerId)!;

beforeAll(async () => {
  w = await factsWorld({
    seed: (world) => {
      mainId = world.repo.live(resource)!.docs[0]!;
      ledgerId = world.repo.outside.addDocument(resource, 'System Ledger').id;
      hiddenId = world.repo.outside.addDocument(resource, 'Hidden').id;
      hiddenPrefixId = world.repo.outside.addDocument(resource, 'Hidden - Another secret').id;
      for (const id of [hiddenId, hiddenPrefixId])
        world.repo.blocks.set(id, {
          version: 1,
          blocks: [{ id: 'hidden001', kind: 'paragraph', content: [{ text: secret }] }],
        });
    },
  });
  w.overrides.set(/\/docs\/[^/]+\/blocks\/infobox1\/properties\/group001\/rows\/row00001$/, (req) => {
    const d = w.repo.blocks.get(mainId)!;
    const block = d.blocks[0] as typeof infobox;
    if (req.method === 'GET')
      return { status: 200, body: { data: block.rows[0]!.rows, version: `v${d.version}` } };
    if (req.headers['if-match'] !== `v${d.version}`)
      return { status: 412, body: { code: 'VERSION_MISMATCH', message: 'Version changed.' } };
    const row = block.rows[0]!.rows![0]!;
    row.content = (req.body as { content: typeof row.content | null }).content ?? [];
    d.version++;
    return { status: 200, body: { ...row, version: `v${d.version}` } };
  });
  w.overrides.set(/\/search$/, () => ({
    status: 200,
    body: {
      hasMore: false,
      nextCursor: null,
      data: [
        {
          resource: { id: resource, name: 'Asagiri Miyabi' },
          document: { id: hiddenId, name: 'Hidden', highlights: [{ segment: secret }] },
        },
      ],
    },
  }));
  client = await w.stack.connect();
});

afterAll(async () => w.close());

beforeEach(() => {
  w.sidebars.page(resource, [
    meter(),
    SidebarModel.kvRanked('stats001', 'System Statistics', [
      ['Rank', 'A', 'p', 'statsrow1'],
      ['HP', '10', 'b', 'statsrow2'],
      ['Notes', 'Keep me', 'd', 'statsrow3'],
      ['Strength (STR)', '3', 'x', 'statsrow4'],
      ['Agility (AGI)', '2', 'y', 'statsrow5'],
    ]),
    { id: 'unknown1', kind: 'unsupported', title: 'Unsupported' },
  ]);
  w.sidebars.page(CORE_TEMPLATE, [meter([templateAp])]);
  w.stack.db
    .prepare('UPDATE tree_nodes SET template_id = ? WHERE project_id = ? AND id = ?')
    .run(CORE_TEMPLATE, PROJECT, resource);
  w.stack.db.prepare('DELETE FROM progression_meter_styles').run();
  w.repo.blocks.set(mainId, { version: 1, blocks: [structuredClone(infobox), unsupported] });
  w.repo.blocks.set(ledgerId, { version: 1, blocks: [] });
});

it('reads all meter flags and ordered values, and versions unsupported properties', async () => {
  expect(await property()).toMatchObject({
    ...flags,
    propertyVersion: expect.any(String),
    items: [
      { id: hp.id, icon: hp.icon, colour: hp.color, current: 3, max: 10, order: 0 },
      { id: ap.id, icon: ap.icon, colour: ap.color, current: 5, max: 7, order: 1 },
    ],
  });
  expect(await sidebar()).toContainEqual(
    expect.objectContaining({ id: 'unknown1', propertyVersion: expect.any(String) }),
  );
});

it('dry-runs and sets values with verified preservation of sibling items and flags', async () => {
  const { propertyVersion } = await property();
  const change = { operation: 'set', itemId: hp.id, current: 9, max: 12 };
  const n = writes().length;
  expect((await edit(propertyVersion, change, true)).body).toMatchObject({ status: 'dry_run' });
  expect(writes()).toHaveLength(n);
  const result = await edit(propertyVersion, change);
  expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
  expect(storedMeter()).toEqual({ ...flags, items: [{ ...hp, current: 9, max: 12 }, ap] });
});

it('refuses a stale property version before writing', async () => {
  const n = writes().length;
  const result = await edit('stale', { operation: 'remove', itemId: hp.id });
  expect(result.body).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  expect(writes()).toHaveLength(n);
});

it('refuses a property changed between planning and execution inside the fence', async () => {
  const n = writes().length;
  const { propertyVersion } = await property();
  w.sidebars.after(/^GET \/resources\/miyabi01\/properties\/?$/, 0, () => {
    storedMeter().showText = true;
  });
  const result = await edit(propertyVersion, { operation: 'remove', itemId: hp.id });
  expect(result.body, result.text).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  expect(writes()).toHaveLength(n);
});

it.each([
  [{ operation: 'set', itemId: hp.id, current: 0, max: 0 }, 'INVALID_METER_MAX'],
  [{ operation: 'add', itemId: hp.id, name: 'HP', current: 0, max: 1, position: 0 }, 'DUPLICATE_METER_ID'],
  [
    { operation: 'add', itemId: 'new', name: 'Rage', current: 0, max: 1, position: 0 },
    'METER_STYLE_UNAVAILABLE',
  ],
])('refuses invalid meter changes %#', async (change, code) => {
  const n = writes().length;
  const result = await edit((await property()).propertyVersion, change);
  expect(result.body, result.text).toMatchObject({ error: { code } });
  expect(writes()).toHaveLength(n);
});

it('removes AP and prefers the registered template style when adding it back', async () => {
  const remove = await edit((await property()).propertyVersion, { operation: 'remove', itemId: ap.id });
  expect(remove.body, remove.text).toMatchObject({ verified: true });
  const add = await edit((await property()).propertyVersion, {
    operation: 'add',
    itemId: ap.id,
    name: 'AP',
    position: 0,
    current: 6,
    max: 8,
  });
  expect(add.body, add.text).toMatchObject({ verified: true });
  expect(storedMeter()).toEqual({ ...flags, items: [{ ...templateAp, id: ap.id, current: 6, max: 8 }, hp] });
});

it('recovers the exact last removed style when the template cannot supply it', async () => {
  const remove = await edit((await property()).propertyVersion, { operation: 'remove', itemId: ap.id });
  expect(remove.body, remove.text).toMatchObject({ verified: true });
  w.sidebars.pages.delete(CORE_TEMPLATE);
  const add = await edit((await property()).propertyVersion, {
    operation: 'add',
    itemId: ap.id,
    name: 'AP',
    position: 1,
    current: ap.current,
    max: ap.max,
  });
  expect(add.body, add.text).toMatchObject({ verified: true });
  expect(storedMeter()).toEqual({ ...flags, items: [hp, ap] });
});

it('reads and conditionally updates one named infobox row, keeping other rows and unsupported content', async () => {
  const read = await call('read_infobox', { resource, blockId });
  expect(read.body, read.text).toMatchObject({
    version: 'v1',
    groups: [{ title: 'System', rows: [{ key: 'Rank' }, { key: 'Title' }] }],
  });
  const args = { resource, blockId, property: 'System', row: 'Rank', text: 'B', baseVersion: 'v1' };
  expect((await call('set_infobox_row', { ...args, dryRun: true })).body).toMatchObject({
    status: 'dry_run',
  });
  expect(w.repo.blocks.get(mainId)!.version).toBe(1);
  const result = await call('set_infobox_row', args);
  expect(result.body, result.text).toMatchObject({ verified: true });
  const expected = structuredClone(infobox);
  expected.rows[0]!.rows![0]!.content = [{ text: 'B' }];
  expect(w.repo.blocks.get(mainId)!.blocks).toEqual([expected, unsupported]);
  expect((await call('set_infobox_row', args)).body).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  expect((await call('set_infobox_row', { ...args, baseVersion: 'v2', row: 'Missing' })).body).toMatchObject({
    error: { code: 'INFOBOX_ROW_UNRESOLVED' },
  });
});

it('appends ledger events and corrections atomically, and returns the same event on replay', async () => {
  const first = created.event!;
  expect((await append(first, true)).body).toMatchObject({ status: 'dry_run' });
  expect(ledger().blocks).toHaveLength(0);
  for (const event of [first, adult.event!, correction.event!]) {
    const result = await append(event);
    expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
  }
  expect(ledger().blocks).toEqual(
    [first, adult.event!, correction.event!].map((event) => ({
      ...eventBlock('code', event),
      id: expect.any(String),
    })),
  );
  for (const block of ledger().blocks as { text: string }[])
    expect(block.text.startsWith('{"summary":')).toBe(true);
  const stored = await call('read_system_ledger', { resource });
  expect(stored.body).toMatchObject({
    format: 'code',
    valid: true,
    events: [first, adult.event!, correction.event!],
    issues: [],
    warnings: [],
  });
  const raw = await call('read_document', { resource, document: ledgerId, format: 'json' });
  expect(raw.body.content.blocks).toEqual(ledger().blocks);
  const markdown = await call('read_document', { resource, document: ledgerId });
  expect(markdown.body.markdown).toEqual(expect.any(String));
  expect((markdown.body.markdown as string).match(/^```json$/gm)).toHaveLength(3);
  expect((await append(first)).body).toMatchObject({ status: 'duplicate', event: first });
  const id = (ledger().blocks[0] as { id: string }).id;
  const del = await call('lk_api_write', {
    operationId: 'deleteBlock',
    params: { path: { resourceId: resource, documentId: ledgerId, blockId: id } },
  });
  expect(del.isError, del.text).toBe(true);
  expect(del.text).toMatch(/append-only/);
  expect(ledger().blocks).toHaveLength(3);
});

it('rejects the former callout shape at mock LK and round-trips a standalone code block', async () => {
  const code = eventBlock('code', created.event!);
  const path = { resourceId: resource, documentId: mainId };
  const opts = {
    project: PROJECT,
    origin: { kind: 'test', client: 'contract', tool: 'ledger-code' },
  } as const;
  await expect(
    w.stack.runtime.engine.run(
      'insertBlock',
      {
        path,
        ifMatch: 'v1',
        body: {
          block: {
            kind: 'callout',
            tone: 'note',
            children: [{ kind: 'paragraph', content: [{ text: 'Summary' }] }, code],
          },
        },
      },
      opts,
    ),
  ).rejects.toMatchObject({
    lkCode: 'INVALID_CONTENT',
    message: expect.stringContaining('callout cannot contain paragraph, code here'),
  });
  expect(w.repo.blocks.get(mainId)).toEqual({ version: 1, blocks: [infobox, unsupported] });
  expect((await append(created.event!)).body).toMatchObject({ status: 'written', verified: true });
  expect(ledger().blocks).toEqual([{ ...code, id: expect.any(String) }]);
});

it('warns about an edited summary without breaking the hash chain or blocking a subsequent append', async () => {
  const first = created.event!;
  const second = adult.event!;
  const block = eventBlock('code', first);
  block.text = block.text!.replace('1. core.create', 'Edited summary for core.create');
  ledger().blocks.push(block);
  const result = await append(second);
  expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
  expect((await call('read_system_ledger', { resource })).body).toMatchObject({
    events: [first, second],
    valid: true,
    issues: [],
    warnings: [{ block: 1, eventId: first.eventId, message: expect.stringMatching(/summary/) }],
  });
});

it('refuses a 412 after an external edit between the ledger read and send', async () => {
  const route = new RegExp(`/docs/${ledgerId}/blocks$`);
  w.overrides.set(route, (req) => {
    if (req.method === 'POST') {
      expect(req.headers['if-match']).toBe('v1');
      ledger().version++;
      ledger().blocks.push(unsupported);
    }
    return w.repo.respond(req);
  });
  try {
    const response = await append(created.event!);
    expect(response.body, response.text).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
    expect(ledger().blocks).toEqual([unsupported]);
  } finally {
    w.overrides.delete(route);
  }
});

it('reports each malformed ledger block and refuses to append past it', async () => {
  const edited = eventBlock('code', created.event!);
  edited.text += ' ';
  ledger().blocks.push(edited, unsupported);
  const result = await call('read_system_ledger', { resource });
  expect(result.body).toMatchObject({ valid: false, issues: [{ block: 1 }, { block: 2 }] });
  expect((await append(created.event!)).body).toMatchObject({ error: { code: 'MALFORMED_LEDGER' } });
  expect(ledger().blocks).toHaveLength(2);
});

it('round-trips the table format through the same ledger tools', async () => {
  const live = w.stack.runtime.configSettings.live;
  live.set('PROGRESSION_LEDGER_FORMAT', 'table', 'owner', Date.now());
  try {
    const result = await append(created.event!);
    expect(result.body, result.text).toMatchObject({ verified: true, format: 'table' });
    expect(ledger().blocks[0]).toMatchObject({ kind: 'table' });
    expect((await call('read_system_ledger', { resource })).body).toMatchObject({
      valid: true,
      events: [created.event!],
    });
  } finally {
    live.set('PROGRESSION_LEDGER_FORMAT', null, 'owner', Date.now());
  }
});

it.each(['STR', 'strength (str)', 'agi'])(
  'refuses a near match for the named property row %s',
  async (key) => {
    const start = w.sidebars.requests.length;
    const result = await call('set_facts', {
      page: resource,
      property: 'System Statistics',
      facts: { [key]: '12' },
      dryRun: true,
    });
    const name = key === 'agi' ? 'Agility (AGI)' : 'Strength (STR)';
    expect(result.body, result.text).toMatchObject({
      error: { code: 'UNKNOWN_ROW', key, matches: [name], message: expect.stringContaining(name) },
    });
    expect(w.sidebars.requests.slice(start).map((r) => r.method)).toEqual(['GET']);
  },
);

it('keeps System Statistics ids, ranks and untouched rows in one optional updateProperty', async () => {
  const live = w.stack.runtime.configSettings.live;
  expect(DEFAULT_PROGRESSION_SETTINGS.groupWrite).toBe(false);
  w.sidebars.preserveGroupRanks = true;
  live.set('SYSTEM_STATISTICS_GROUP_WRITE', true, 'owner', Date.now());
  try {
    const start = w.sidebars.requests.length;
    const rows = structuredClone(w.sidebars.rows(resource, 'System Statistics'));
    const result = await call('set_facts', {
      page: resource,
      property: 'System Statistics',
      facts: { 'Strength (STR)': '12', 'Agility (AGI)': '13' },
    });
    expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
    const patches = w.sidebars.requests.slice(start).filter((r) => r.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0]!.path).toMatch(/\/properties\/stats001\/?$/);
    const actual = w.sidebars.rows(resource, 'System Statistics');
    expect(actual.map(({ id, rank }) => ({ id, rank }))).toEqual(rows.map(({ id, rank }) => ({ id, rank })));
    expect(actual.find((r) => r.key === 'Notes')).toEqual(rows.find((r) => r.key === 'Notes'));
  } finally {
    live.set('SYSTEM_STATISTICS_GROUP_WRITE', null, 'owner', Date.now());
    w.sidebars.preserveGroupRanks = false;
  }
});

it('redacts named hidden documents and authenticates and audits the explicit reveal', async () => {
  for (const document of [hiddenId, hiddenPrefixId]) {
    const hidden = await call('read_document', { resource, document, format: 'json' });
    expect(hidden.body).toMatchObject({ document: { id: document, hidden: true } });
    expect(hidden.text).not.toContain(secret);
    const visible = await call('read_document', { resource, document, reveal: true });
    expect(visible.text).toContain(secret);
  }
  expect(
    w.stack.db
      .prepare("SELECT actor, target FROM audit_log WHERE action = 'read_document.reveal' ORDER BY id")
      .all(),
  ).toMatchObject([
    { actor: expect.any(String), target: hiddenId },
    { actor: expect.any(String), target: hiddenPrefixId },
  ]);
  expect((await call('get_resource', { resource })).body.resource.documents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'Hidden', hidden: true }),
      expect.objectContaining({ name: 'Hidden - Another secret', hidden: true }),
    ]),
  );
  const search = await call('search', { query: 'umbrachronicle', content: 'live' });
  expect(search.body).toMatchObject({ total: 0 });
  expect(search.text).not.toContain(secret);
});

it('returns the existing ledger event if another job appended it before the fenced read', async () => {
  const route = new RegExp(`/docs/${ledgerId}/blocks$`);
  let reads = 0;
  w.overrides.set(route, (req) => {
    const reply = w.repo.respond(req);
    if (req.method === 'GET' && reads++ === 0) {
      ledger().blocks.push(eventBlock('code', created.event!));
      ledger().version++;
    }
    return reply;
  });
  try {
    const result = await append(created.event!);
    expect(result.body, result.text).toMatchObject({ status: 'duplicate', event: created.event! });
    expect(ledger().blocks).toHaveLength(1);
  } finally {
    w.overrides.delete(route);
  }
});

it('does not return hidden content through low-level reads or after a live rename', async () => {
  const read = await call('lk_api_read', {
    operationId: 'getDocumentBlocks',
    params: { path: { resourceId: resource, documentId: hiddenId } },
    detail: 'full',
  });
  expect(read.body, read.text).toMatchObject({ result: { name: 'Hidden', hidden: true } });
  expect(read.text).not.toContain(secret);

  const doc = w.repo.docs.get(mainId)!;
  doc.name = 'Hidden - just renamed';
  try {
    const result = await call('read_document', { resource, document: mainId });
    expect(result.body, result.text).toMatchObject({ document: { hidden: true, name: doc.name } });
    expect(result.text).not.toContain('Keeps its style');
  } finally {
    doc.name = 'Main';
  }
});

it('validates the bridge property version on direct property writes', async () => {
  const n = writes().length;
  const { propertyVersion } = await property();
  const path = { resourceId: resource, propertyId };
  const read = await call('lk_api_read', { operationId: 'getProperty', params: { path }, detail: 'full' });
  expect(read.body).toMatchObject({ result: { propertyVersion } });
  storedMeter().showText = true;
  const write = await call('lk_api_write', {
    operationId: 'updateProperty',
    propertyVersion,
    params: { path, body: { showText: false } },
  });
  expect(write.body, write.text).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  expect(writes()).toHaveLength(n);
});

it('keeps the per-row System Statistics writes when the probe setting is off', async () => {
  const start = w.sidebars.requests.length;
  const result = await call('set_facts', {
    page: resource,
    property: 'System Statistics',
    facts: { 'Strength (STR)': '12', 'Agility (AGI)': '13' },
  });
  expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
  const patches = w.sidebars.requests.slice(start).filter((r) => r.method === 'PATCH');
  expect(patches).toHaveLength(2);
  expect(patches.every((r) => r.path.includes('/properties/stats001/rows/'))).toBe(true);
});
