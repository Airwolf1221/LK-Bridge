/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return -- parsed JSON tool results */
/**
 * W6.0b (ADR 0167): draft pages in LegendKeeper. The project here is invented and held in memory, answered in the shapes
 * of LegendKeeper's v3 API.
 *
 * - Only the bridge's own hidden drafts are written: by the tool, and in `callOp` whatever code asks.
 * - A draft the owner moved, or a drafts page no longer hidden, is left alone.
 * - Writes carry the version last read; ids are kept; `unsupported` blocks are never dropped.
 * - Who may use it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultGovernorSettings } from '../../src/config/lk.js';
import { DEFAULT_TOOLS_SETTINGS, type ToolsSettings } from '../../src/config/tools.js';
import { LK_ALLOWED_OPERATIONS, LK_DRAFT_OPERATIONS } from '../../src/lk/allowed.js';
import { createLkClient } from '../../src/lk/client.js';
import { isDraftId, isDraftsRootId, newDraftId, newDraftsRootId } from '../../src/lk/draft-guard.js';
import { callOp, type OpParams } from '../../src/lk/lk-call.js';
import { requireOperation } from '../../src/lk/registry.js';
import { LK_DRAFT_SENTENCE } from '../../src/mcp/tools/lk-draft-access.js';
import { DRAFTS_PAGE_NAME, lkDraftTool } from '../../src/mcp/tools/lk-draft.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { startStack, type Stack } from './helpers.js';

type Obj = Record<string, any>;

/** A small LegendKeeper: pages, their documents, and blocks with a version that moves at every write. */
class FakeLk {
  pages = new Map<string, Obj>();
  blocks = new Map<string, { version: number; blocks: Obj[] }>();
  seen: { method: string; path: string; body: any; ifMatch: string | null; key: string | null }[] = [];
  /** Run before the nth write from now is answered (the owner editing at the same moment). */
  beforeWrite: (() => void) | null = null;
  private n = 0;

  constructor() {
    this.pages.set('ownerspage01', {
      id: 'ownerspage01',
      name: 'Tamsin Orrow',
      parentId: null,
      isHidden: false,
      documents: [{ id: 'docowner', name: 'Main', type: 'page', rank: 'a0' }],
    });
    this.blocks.set('docowner', { version: 1, blocks: [] });
  }

  get writes() {
    return this.seen.filter((c) => c.method !== 'GET');
  }

  private ids(b: Obj): Obj {
    const out: Obj = { ...b, id: b.id ?? `b${++this.n}` };
    if (b.children) out.children = b.children.map((c: Obj) => this.ids(c));
    if (b.kind === 'infobox') out.rows = b.rows.map((c: Obj) => this.ids(c));
    return out;
  }

  private find(list: Obj[], id: string): { list: Obj[]; i: number } | null {
    for (const [i, b] of list.entries()) {
      if (b.id === id) return { list, i };
      const inner = b.children ? this.find(b.children, id) : null;
      if (inner) return inner;
    }
    return null;
  }

  private place(list: Obj[], block: Obj, at: Obj): boolean {
    if (at.parent) {
      const p = this.find(list, at.parent);
      if (!p) return false;
      (p.list[p.i]!.children ??= []).push(block);
      return true;
    }
    const anchor = at.after ?? at.before;
    if (!anchor) {
      list.push(block);
      return true;
    }
    const a = this.find(list, anchor);
    if (!a) return false;
    a.list.splice(a.i + (at.after ? 1 : 0), 0, block);
    return true;
  }

  readonly transport = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init?.headers);
    const path = url.pathname.replace(/^.*\/projects\/[^/]+/, '').replace(/\/+$/, '');
    this.seen.push({
      method,
      path,
      body,
      ifMatch: headers.get('if-match'),
      key: headers.get('idempotency-key'),
    });
    if (method !== 'GET' && this.beforeWrite) {
      const f = this.beforeWrite;
      this.beforeWrite = null;
      f();
    }
    const send = (status: number, b: unknown, etag?: string) =>
      new Response(status === 204 ? null : JSON.stringify(b), {
        status,
        headers: { 'content-type': 'application/json', ...(etag ? { etag: `"${etag}"` } : {}) },
      });
    const missing = () => send(404, { code: 'NOT_FOUND', message: 'Not found', requestId: 'r' });
    if (path === '/resources' && method === 'GET') {
      const parent = url.searchParams.get('parentId');
      const all = [...this.pages.values()].filter((p) => parent === null || p.parentId === parent);
      const start = Number(url.searchParams.get('cursor') ?? 0);
      const more = start + 2 < all.length;
      return send(200, {
        data: all.slice(start, start + 2),
        hasMore: more,
        nextCursor: more ? String(start + 2) : null,
      });
    }
    if (path === '/resources' && method === 'POST') {
      const documents = (body.documents ?? [{ name: 'Main', type: 'blank' }]).map((d: Obj, i: number) => {
        const id = `doc${++this.n}`;
        this.blocks.set(id, { version: 1, blocks: (d.blocks ?? []).map((b: Obj) => this.ids(b)) });
        return { id, name: d.name, type: d.type, rank: `a${i}` };
      });
      const page = { parentId: null, tags: [], aliases: [], ...body, documents };
      this.pages.set(page.id, page);
      return send(201, page);
    }
    const [, , pageId, docs, docId, blocks, blockId, move] = path.split('/');
    const page = this.pages.get(pageId!);
    if (!page) return missing();
    if (!docs) {
      if (method === 'DELETE') return (this.pages.delete(pageId!), send(204, null));
      if (method === 'PATCH') Object.assign(page, body);
      return send(200, page);
    }
    if (!docId) {
      const d = { id: `doc${++this.n}`, name: body.name, type: body.type, rank: `a${page.documents.length}` };
      page.documents.push(d);
      this.blocks.set(d.id, { version: 1, blocks: [] });
      return send(201, d);
    }
    const doc = page.documents.find((d: Obj) => d.id === docId);
    if (!doc) return missing();
    if (!blocks) {
      if (method === 'DELETE') {
        page.documents = page.documents.filter((d: Obj) => d !== doc);
        return send(204, null);
      }
      return send(200, Object.assign(doc, body));
    }
    const held = this.blocks.get(docId)!;
    const now = () => `v${held.version}`;
    if (method === 'GET') return send(200, { id: docId, version: now(), blocks: held.blocks }, now());
    if (headers.get('if-match') !== now())
      return send(412, { code: 'VERSION_MISMATCH', message: 'Version mismatch', requestId: 'r' });
    if (!blockId) {
      if (method === 'PUT') held.blocks = body.blocks.map((b: Obj) => this.ids(b));
      else if (!this.place(held.blocks, this.ids(body.block), body)) return missing();
    } else {
      const f = this.find(held.blocks, blockId);
      if (!f) return missing();
      if (move) {
        const [b] = f.list.splice(f.i, 1);
        this.place(held.blocks, b!, body);
      } else if (method === 'PUT') f.list[f.i] = this.ids({ ...body, id: blockId });
      else if (method === 'PATCH') Object.assign(f.list[f.i]!, body);
      else f.list.splice(f.i, 1);
    }
    held.version++;
    // A removal answers 204: the version is in the ETag alone.
    return method === 'DELETE' ? send(204, null, now()) : send(200, { version: now() }, now());
  };
}

function rig(settings: Partial<ToolsSettings> = {}, readOnly = false) {
  const world = new FakeLk();
  const lk = createLkClient({
    apiKey: 'test-key-not-real',
    projectId: 'proj_test',
    baseUrl: 'http://mock-lk.test',
    // The real clock, as the governor paces writes (a fake one that never moves would hold them), with no spacing.
    governor: defaultGovernorSettings({ writeSpacingMs: 0, writeSpacingStretchedMs: 0 }),
    transport: world.transport,
    allowedOperations: LK_ALLOWED_OPERATIONS,
  });
  const deps = {
    settings: { ...DEFAULT_TOOLS_SETTINGS, ...settings },
    selector: { select: () => ({ ok: true, project: { id: 'proj_test', name: 'test', isDefault: true } }) },
    projects: {
      client: () => lk,
      anyClient: () => lk,
      readOnly: () => readOnly,
      agentDefault: () => ({ id: 'proj_test', name: 'test' }),
    },
  } as unknown as ToolDeps;
  const tool = lkDraftTool(deps);
  const call = async (args: Obj, profile = 'Claude', scope = 'write') => {
    const r = await tool.handler(tool.inputSchema.parse(args), {
      signal: new AbortController().signal,
      scope,
      principal: { principalId: 'pat_1', profile, label: 'Test' },
    } as never);
    // DASH-4: a read-only project's refusal comes before the tool, on one line (no budget line: nothing was sent).
    const lines = (r.content[0] as { text: string }).text.split('\n');
    const json = lines.length > 1 ? lines.slice(0, -1).join('\n') : lines[0]!;
    return { body: JSON.parse(json), isError: r.isError === true };
  };
  const ok = async (args: Obj): Promise<any> => {
    const r = await call(args);
    expect(r.isError, JSON.stringify(r.body)).toBe(false);
    return r.body;
  };
  const code = async (args: Obj): Promise<string> => {
    const r = await call(args);
    expect(r.isError, JSON.stringify(r.body)).toBe(true);
    return r.body.error.code;
  };
  return { world, lk, tool, call, ok, code };
}

const heading = (id: string, text: string) => ({ id, kind: 'heading', level: 3, content: [{ text }] });
const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const callout = (id: string, text: string) => ({
  id,
  kind: 'callout',
  tone: 'custom',
  icon: 'users',
  color: '#3B82F6',
  children: [heading(`${id}h`, text)],
});

/** A rig with one draft, its one tab read. */
async function withDraft(blocks: Obj[]) {
  const r = rig();
  const made = await r.ok({ action: 'create', name: 'Sample', tabs: [{ name: 'Main', blocks }] });
  const page = made.page as string;
  const doc = made.tabs[0].id as string;
  const { version } = await r.ok({ action: 'read', page });
  return { ...r, page, doc, version: version as string, now: () => r.world.blocks.get(doc)!.blocks };
}

describe('W6.0b making a draft', () => {
  it('makes one hidden page to hold them, and each draft hidden beneath it, with its tabs, blocks and ids', async () => {
    const { ok, world } = rig();
    expect((await ok({ action: 'list' })).drafts).toEqual([]);
    expect(world.writes).toEqual([]);
    const a = await ok({
      action: 'create',
      name: 'Sample character',
      tags: ['stub'],
      aliases: ['Other name'],
      tabs: [{ name: 'Main', blocks: [callout('c1', 'Appearance')] }, { name: 'Gallery' }],
    });
    const b = await ok({ action: 'create', name: 'Second' });
    const root = [...world.pages.values()].filter((p) => p.name === DRAFTS_PAGE_NAME);
    expect(root).toHaveLength(1);
    expect(isDraftsRootId(root[0]!.id)).toBe(true);
    expect(root[0]).toMatchObject({ parentId: null, isHidden: true });
    for (const id of [a.page, b.page]) {
      expect(isDraftId(id)).toBe(true);
      expect(world.pages.get(id)).toMatchObject({ parentId: root[0]!.id, isHidden: true });
    }
    expect(a).toMatchObject({ tags: ['stub'], aliases: ['Other name'], hidden: true });
    expect(a.tabs.map((t: Obj) => t.name)).toEqual(['Main', 'Gallery']);
    const read = await ok({ action: 'read', page: a.page, tab: 'main' });
    expect(read.blocks).toEqual([callout('c1', 'Appearance')]);
    expect((await ok({ action: 'list' })).drafts.map((d: Obj) => d.page).sort()).toEqual(
      [a.page, b.page].sort(),
    );
    // A POST can be sent again safely: each has its own key.
    const keys = world.writes.filter((w) => w.method === 'POST').map((w) => w.key);
    expect(new Set(keys).size).toBe(3);
    expect(keys).not.toContain(null);
  });

  it('refuses a kind it does not write, before anything is sent', async () => {
    const { code, world } = rig();
    const tabs = [{ name: 'Main', blocks: [{ ...callout('c', 'x'), children: [{ kind: 'map' }] }] }];
    expect(await code({ action: 'create', name: 'Sample', tabs })).toBe('KIND_NOT_ALLOWED');
    expect(world.seen).toEqual([]);
  });
});

describe('W6.0b what it may touch', () => {
  it('refuses the owner’s page in every action that takes one', async () => {
    const { code, world, tool } = rig();
    const more: Obj = {
      name: 'x',
      tab: 'Main',
      version: 'v1',
      blocks: [],
      edits: [{ op: 'delete', block: 'b1' }],
    };
    const actions = tool.inputSchema.shape.action.options.filter(
      (a: string) => a !== 'list' && a !== 'create',
    );
    expect(actions).toHaveLength(9);
    for (const action of actions)
      expect(await code({ action, page: 'ownerspage01', ...more }), action).toBe('NOT_A_DRAFT');
    expect(world.seen).toEqual([]);
  });

  it('leaves alone a draft the owner moved, and every draft while the page that holds them is shown', async () => {
    const { code, world, page, version } = await withDraft([para('p1', 'Filler')]);
    const before = world.writes.length;
    const root = world.pages.get(page)!.parentId as string;
    world.pages.get(page)!.parentId = 'ownerspage01';
    expect(await code({ action: 'write', page, version, blocks: [] })).toBe('DRAFT_MOVED');
    expect(await code({ action: 'delete', page })).toBe('DRAFT_MOVED');
    world.pages.get(page)!.parentId = root;
    world.pages.get(root)!.isHidden = false;
    expect(await code({ action: 'write', page, version, blocks: [] })).toBe('DRAFTS_NOT_HIDDEN');
    expect(await code({ action: 'create', name: 'Another' })).toBe('DRAFTS_NOT_HIDDEN');
    expect(world.writes).toHaveLength(before);
  });

  it('whatever code asks, callOp sends no write but to a draft', async () => {
    const { lk, world } = rig();
    const send = (opId: string, params: OpParams) =>
      callOp(lk, requireOperation(opId), params, {
        priority: 'P0',
        requestIdPrefix: 't',
        ifMatch: 'v1',
        idempotencyKey: 't',
      });
    const id = newDraftId();
    const root = newDraftsRootId();
    const path = { resourceId: 'ownerspage01', documentId: 'docowner', blockId: 'b' };
    const refused: [string, OpParams][] = [
      ...LK_DRAFT_OPERATIONS.filter((o) => o !== 'createResource').map((o): [string, OpParams] => [
        o,
        { path, body: { name: 'x' } },
      ]),
      ['createResource', { body: { name: 'x', isHidden: true } }],
      ['createResource', { body: { id, name: 'x', isHidden: true } }],
      ['createResource', { body: { id, parentId: 'ownerspage01', name: 'x', isHidden: true } }],
      ['createResource', { body: { id, parentId: root, name: 'x' } }],
      ['createResource', { body: { id: root, name: 'x' } }],
      ['createResource', { body: { id: root, parentId: 'ownerspage01', name: 'x', isHidden: true } }],
      ['updateResource', { path: { resourceId: id }, body: { isHidden: false } }],
      ['updateResource', { path: { resourceId: id }, body: { permissions: {} } }],
      ['updateResource', { path: { resourceId: root }, body: { name: 'x' } }],
      ['deleteResource', { path: { resourceId: id }, query: { cascade: true } }],
      // Not one of the draft operations at all.
      ['moveResource', { path: { resourceId: id }, body: { parentId: null } }],
      ['saveResourceAsTemplate', { path: { resourceId: id }, body: {} }],
    ];
    for (const [op, params] of refused)
      await expect(send(op, params), op).rejects.toMatchObject({ code: 'NOT_A_DRAFT' });
    expect(world.seen).toEqual([]);
  });
});

describe('W6.0b changing a draft', () => {
  it('writes a whole tab at the version read, and answers the new version and the ids', async () => {
    const { ok, code, page, version, world } = await withDraft([para('p1', 'Filler')]);
    const blocks = [callout('c1', 'Life'), { kind: 'rule' }];
    const r = await ok({ action: 'write', page, version, blocks });
    expect(world.writes.at(-1)).toMatchObject({ method: 'PUT', ifMatch: version });
    expect(r.version).not.toBe(version);
    expect(r.blocks.slice(0, 2)).toEqual(['callout c1 · users', '  heading c1h · Life']);
    // The version it was first read at no longer holds.
    expect(await code({ action: 'write', page, version, blocks: [] })).toBe('VERSION_MISMATCH');
  });

  it('never overwrites a change made between its reading and its write', async () => {
    const { code, page, doc, version, world, now } = await withDraft([para('p1', 'Filler')]);
    world.beforeWrite = () => {
      const held = world.blocks.get(doc)!;
      held.version++;
      held.blocks = [para('p1', 'The owner’s words')];
    };
    expect(await code({ action: 'write', page, version, blocks: [] })).toBe('VERSION_MISMATCH');
    expect(now()).toEqual([para('p1', 'The owner’s words')]);
  });

  it('edits in order, each at the version the last one gave, a removal’s included', async () => {
    const { ok, page, version, world, now } = await withDraft([
      callout('c1', 'Life'),
      para('p1', 'One'),
      para('p2', 'Two'),
    ]);
    const before = world.writes.length;
    const r = await ok({
      action: 'edit',
      page,
      version,
      edits: [
        { op: 'delete', block: 'p1' },
        { op: 'insert', content: para('p3', 'Three'), parent: 'c1' },
        { op: 'update', block: 'c1h', set: { content: [{ text: 'Reputation' }] } },
        { op: 'replace', block: 'p2', content: { kind: 'rule' } },
        { op: 'move', block: 'p2', before: 'c1' },
      ],
    });
    expect(world.writes.slice(before).map((w) => w.ifMatch)).toEqual(['v1', 'v2', 'v3', 'v4', 'v5']);
    expect(now().map((b) => b.id)).toEqual(['p2', 'c1']);
    expect(r).toMatchObject({ version: 'v6', writes: 5 });
    expect(r.blocks).toEqual([
      'rule p2',
      'callout c1 · users',
      '  heading c1h · Reputation',
      '  paragraph p3 · Three',
    ]);
  });

  it('stops at the first edit that fails, and says which and what was done', async () => {
    const { call, page, version, now } = await withDraft([para('p1', 'One'), para('p2', 'Two')]);
    const r = await call({
      action: 'edit',
      page,
      version,
      edits: [
        { op: 'delete', block: 'p1' },
        { op: 'delete', block: 'nothere' },
        { op: 'delete', block: 'p2' },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.body).toMatchObject({ writes: 1, error: { code: 'NOT_FOUND' } });
    expect(r.body.error.message).toMatch(/^Edit 2 of 3 \(delete\).*before it were made/);
    expect(now().map((b) => b.id)).toEqual(['p2']);
  });

  it('never drops a block LegendKeeper’s API cannot express', async () => {
    const { ok, code, page, doc, version, world, now } = await withDraft([callout('c1', 'Life')]);
    const odd = { id: 'u1', kind: 'unsupported' };
    const row = { id: 'u2', kind: 'unsupported' };
    const infobox = { id: 'i1', kind: 'infobox', rows: [row] };
    world.blocks.get(doc)!.blocks = [{ ...callout('c1', 'Life'), children: [odd] }, infobox, para('p1', 'x')];
    const before = world.writes.length;
    const edit = (...edits: Obj[]) => code({ action: 'edit', page, version, edits });
    const lost = 'UNSUPPORTED_BLOCK';
    expect(await code({ action: 'write', page, version, blocks: [infobox] })).toBe(lost);
    expect(await edit({ op: 'delete', block: 'c1' })).toBe(lost);
    expect(await edit({ op: 'replace', block: 'c1', content: callout('c1', 'New') })).toBe(lost);
    expect(await edit({ op: 'update', block: 'i1', set: { rows: [] } })).toBe(lost);
    expect(await edit({ op: 'move', block: 'u1', parent: 'p1' }, { op: 'delete', block: 'p1' })).toBe(lost);
    // One that was never there cannot be made up either.
    expect(await edit({ op: 'insert', content: { id: 'u9', kind: 'unsupported' } })).toBe('KIND_NOT_ALLOWED');
    expect(world.writes).toHaveLength(before);
    // Sent back where it is read, it is kept.
    await ok({ action: 'write', page, version, blocks: [odd, infobox] });
    expect(now()).toEqual([odd, infobox]);
  });

  it('adds, renames, orders and deletes tabs, keeps the last, and deletes the draft', async () => {
    const { ok, code, page, world } = await withDraft([]);
    const names = () =>
      [...world.pages.get(page)!.documents]
        .sort((a: Obj, b: Obj) => (a.rank < b.rank ? -1 : 1))
        .map((d: Obj) => d.name);
    await ok({ action: 'add_tab', page, name: 'Chronicle' });
    await ok({ action: 'add_tab', page, name: 'Pictures' });
    await ok({ action: 'rename_tab', page, tab: 'pictures', name: 'Gallery' });
    const order = (...n: string[]) => ({ action: 'order_tabs', page, tabs: n.map((name) => ({ name })) });
    await ok(order('Gallery', 'Main', 'Chronicle'));
    expect(names()).toEqual(['Gallery', 'Main', 'Chronicle']);
    expect(await code(order('Gallery', 'Main'))).toBe('INVALID_INPUT');
    await ok({ action: 'delete_tab', page, tab: 'Gallery' });
    await ok({ action: 'delete_tab', page, tab: 'Chronicle' });
    expect(await code({ action: 'delete_tab', page, tab: 'Main' })).toBe('LAST_TAB');
    await ok({ action: 'update', page, name: 'Renamed', tags: ['stub'] });
    expect(world.pages.get(page)).toMatchObject({ name: 'Renamed', tags: ['stub'], isHidden: true });
    await ok({ action: 'delete', page });
    expect(world.pages.has(page)).toBe(false);
  });
});

describe('W6.0b who may use lk_draft', () => {
  it('a write connection on a named profile alone; nobody when the setting is empty, or the project read-only', async () => {
    const list = { action: 'list' };
    const refused = async (r: ReturnType<typeof rig>, profile?: string, scope?: string) => {
      const x = await r.call(list, profile, scope);
      expect(r.world.seen).toEqual([]);
      return x.body.error.code;
    };
    expect(await refused(rig(), 'ChatGPT')).toBe('TOOL_NOT_AVAILABLE');
    expect(await refused(rig(), 'Claude', 'read')).toBe('TOOL_NOT_AVAILABLE');
    expect(await refused(rig(), 'Claude', 'propose')).toBe('TOOL_NOT_AVAILABLE'); // DASH-4: an old value counts as read
    expect(await refused(rig({ lkDraftProfiles: '' }))).toBe('TOOL_NOT_AVAILABLE');
    expect(await refused(rig({}, true))).toBe('PROJECT_READ_ONLY'); // DASH-4: refused before the tool runs
    expect((await rig({ lkDraftProfiles: 'gemini, CHATGPT' }).call(list, 'ChatGPT')).isError).toBe(false);
  });

  describe('in the running bridge', () => {
    let stack: Stack;
    beforeAll(async () => {
      stack = await startStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
    }, 60_000);
    afterAll(async () => stack?.close());

    it('is shown to a Claude connection with write scope, which is told of it; to no other', async () => {
      const claude = await stack.connect(stack.newToken('Claude', 'write').token);
      expect((await claude.listTools()).tools.map((t) => t.name)).toContain('lk_draft');
      expect(claude.getInstructions()).toContain(LK_DRAFT_SENTENCE);
      const info = await stack.call(claude, 'bridge_info');
      expect(info.body.legendKeeper).toMatchObject({ canWrite: false, draftWith: 'lk_draft' });
      expect((await stack.call(claude, 'wiki_guide')).body.legendKeeper).toContain(LK_DRAFT_SENTENCE);

      const other = await stack.connect();
      expect((await other.listTools()).tools.map((t) => t.name)).not.toContain('lk_draft');
      expect(other.getInstructions() ?? '').not.toContain('lk_draft');

      const live = stack.runtime.configSettings.live;
      live.set('LK_DRAFT_PROFILES', '', 'owner', Date.now());
      try {
        const off = await stack.connect(stack.newToken('Claude', 'write').token);
        expect((await off.listTools()).tools.map((t) => t.name)).not.toContain('lk_draft');
        expect(off.getInstructions()).not.toContain('lk_draft');
      } finally {
        live.set('LK_DRAFT_PROFILES', null, 'owner', Date.now());
      }
    });
  });
});
