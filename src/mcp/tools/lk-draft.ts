/**
 * W6.0b (ADR 0167): `lk_draft`, one temporary tool that builds draft pages in LegendKeeper, so the owner can judge a
 * page template as a real page before making it. W6 replaces or removes it.
 *
 * What it can touch is settled below it, in `callOp` (src/lk/draft-guard.ts): only pages the bridge made, known by
 * their ids, directly beneath one hidden page of its own. Here, before each write, the page is read again: a draft the
 * owner has moved elsewhere is theirs now and is refused, and so is every draft while the page that holds them is not
 * hidden. The owner's pages, their templates and the AI REPOSITORY cannot be named.
 *
 * A tab is written whole (`write`) or block by block (`edit`), always with the version last read (`If-Match`), so a
 * change the owner made meanwhile is never overwritten. Block ids are kept, and a block LegendKeeper's API cannot
 * express is never dropped. Nothing is stored in the bridge.
 */
import { randomBytes } from 'node:crypto';
import * as z from 'zod';
import type { LkClient } from '../../lk/client.js';
import { isDraftId, isDraftsRootId, newDraftId, newDraftsRootId } from '../../lk/draft-guard.js';
import { BridgeLkError, BudgetWaitError } from '../../lk/errors.js';
import { callOp, isNotFound, newCallStats, type CallStats, type OpParams } from '../../lk/lk-call.js';
import { requireOperation } from '../../lk/registry.js';
import { defineTool } from './define.js';
import { mayDraftInLegendKeeper } from './lk-draft-access.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

/** The page that holds the drafts, as the bridge names it (the owner may rename it: it is known by its id). */
export const DRAFTS_PAGE_NAME = 'Template drafts';

export const LK_DRAFT_NOTICE =
  'Drafts are hidden samples for the owner to look at. Use headings, labels and plain filler only: every word visitors will read is the owner’s to write.';

const PRIORITY = 'P2' as const;
const LIST_PAGE = 100;
const MAX_LIST_PAGES = 200;
const MAX_EDITS = 30;
/** LegendKeeper takes at most this many documents with a new page. */
const MAX_NEW_TABS = 5;
/** Tab ranks written by `order_tabs`: LegendKeeper's fractional indexes, one digit after `a`, in code-unit order. */
const RANK_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const ACTIONS = [
  'list',
  'read',
  'create',
  'update',
  'write',
  'edit',
  'add_tab',
  'rename_tab',
  'order_tabs',
  'delete_tab',
  'delete',
] as const;

/** The kinds a draft may hold. Left out: maps, boards and embeds, which a template sample does not need. */
const KINDS = new Set([
  'paragraph',
  'heading',
  'quote',
  'code',
  'rule',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'table',
  'tableRow',
  'tableCell',
  'callout',
  'expand',
  'layout',
  'layoutColumn',
  'image',
  'keyValue',
  'infobox',
  'meter',
  'resourceLink',
  'resourceCollection',
  'secret',
  'textField',
]);

// ------------------------------------------------------------------------------------------------ helpers

type Obj = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});

class Refusal extends Error {
  constructor(readonly body: { code: string; message: string; [k: string]: unknown }) {
    super(body.message);
  }
}
const refuse = (code: string, message: string, more: Obj = {}) => new Refusal({ code, message, ...more });

/** What sits directly in a block: its children, and an infobox's rows (which are blocks of their own). */
const within = (b: Obj): unknown[] => [...arr(b.children), ...(b.kind === 'infobox' ? arr(b.rows) : [])];

function* walk(blocks: readonly unknown[]): Generator<Obj> {
  for (const b of blocks) {
    const o = obj(b);
    yield o;
    yield* walk(within(o));
  }
}

const unsupportedIn = (blocks: readonly unknown[]): string[] =>
  [...walk(blocks)].filter((b) => b.kind === 'unsupported').map((b) => str(b.id) ?? '');

/** Refuses a kind the tool does not write. An `unsupported` block may only be sent back where it already was. */
function checkKinds(blocks: readonly unknown[], held: ReadonlySet<string>): void {
  for (const b of walk(blocks)) {
    const kind = str(b.kind);
    if (kind === 'unsupported' && held.has(str(b.id) ?? '')) continue;
    if (kind === null || !KINDS.has(kind))
      throw refuse('KIND_NOT_ALLOWED', `A draft cannot be given a block of kind “${kind ?? '(none)'}”.`, {
        kinds: [...KINDS],
      });
  }
}

function checkKept(before: readonly unknown[], after: readonly unknown[]): void {
  const kept = new Set(unsupportedIn(after));
  const lost = unsupportedIn(before).filter((id) => !kept.has(id));
  if (lost.length > 0)
    throw refuse(
      'UNSUPPORTED_BLOCK',
      'This would drop a block LegendKeeper’s API cannot express. Send it back as it was read, or ask the owner to remove it in LegendKeeper.',
      { blocks: lost },
    );
}

/** The first words of a block, so a list of ids can be read. */
function wordsOf(b: Obj): string {
  const runs = arr(b.content)
    .map((r) => str(obj(r).text) ?? str(obj(obj(r).mention).text) ?? str(obj(obj(r).mention).name) ?? '')
    .join('');
  const text = runs || str(b.text) || str(b.title) || str(b.icon) || '';
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

/** Every block as one line: its nesting, kind, id and first words. */
function outline(blocks: readonly unknown[], depth = 0): string[] {
  return blocks.flatMap((b) => {
    const o = obj(b);
    const words = wordsOf(o);
    return [
      `${'  '.repeat(depth)}${str(o.kind) ?? 'unknown'} ${str(o.id) ?? '(no id)'}${words ? ` · ${words}` : ''}`,
      ...outline(within(o), depth + 1),
    ];
  });
}

interface Tab {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly rank: string;
}

function tabsOf(resource: Obj): Tab[] {
  return arr(resource.documents)
    .map(obj)
    .filter((d) => str(d.id) !== null && (d.deletedAt === undefined || d.deletedAt === null))
    .map((d) => ({
      id: str(d.id)!,
      name: str(d.name) ?? '',
      kind: str(d.type) ?? 'unknown',
      rank: str(d.rank) ?? '',
    }))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1));
}

function tabNamed(tabs: readonly Tab[], asked: string | undefined): Tab {
  const names = tabs.map((t) => t.name);
  if (asked === undefined) {
    if (tabs.length === 1) return tabs[0]!;
    throw refuse('INVALID_INPUT', 'This draft has several tabs: pass tab.', { tabs: names });
  }
  const want = asked.trim().toLowerCase();
  const found = tabs.filter((t) => t.id === asked.trim() || t.name.trim().toLowerCase() === want);
  if (found.length === 1) return found[0]!;
  if (found.length > 1)
    throw refuse('TAB_AMBIGUOUS', `Several tabs are named “${asked}”: pass the tab’s id.`, {
      tabs: tabs.map((t) => ({ id: t.id, name: t.name })),
    });
  throw refuse('TAB_NOT_FOUND', `The draft has no tab “${asked}”.`, { tabs: names });
}

/** One call's requests: all through `callOp`, counted. */
class Session {
  readonly stats: CallStats = newCallStats();
  /** The writes LegendKeeper has accepted in this call. */
  written = 0;
  private n = 0;
  private readonly prefix = `lkb.draft.${randomBytes(9).toString('hex')}`;
  constructor(
    private readonly lk: LkClient,
    private readonly signal: AbortSignal | undefined,
  ) {}

  async call(opId: string, params: OpParams = {}, ifMatch?: string): Promise<Obj> {
    this.n++;
    const op = requireOperation(opId);
    const r = await callOp(this.lk, op, params, {
      priority: PRIORITY,
      requestIdPrefix: `${this.prefix}.${this.n}`,
      stats: this.stats,
      idempotencyKey: `${this.prefix}.${this.n}`,
      ...(ifMatch !== undefined ? { ifMatch } : {}),
      ...(this.signal ? { signal: this.signal } : {}),
    });
    if (op.method !== 'GET') this.written++;
    return obj(r);
  }

  /** Every page directly beneath `parentId`, or every page of the project. */
  async pages(parentId?: string): Promise<Obj[]> {
    const out: Obj[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < MAX_LIST_PAGES; i++) {
      const r: Obj = await this.call('listResources', {
        query: { limit: LIST_PAGE, ...(parentId ? { parentId } : {}), ...(cursor ? { cursor } : {}) },
      });
      out.push(...arr(r.data).map(obj));
      cursor = r.hasMore === true ? str(r.nextCursor) : null;
      if (cursor === null) break;
    }
    return out;
  }

  async blocks(page: string, tab: Tab): Promise<{ blocks: unknown[]; version: string }> {
    if (tab.kind !== 'page' && tab.kind !== 'blank')
      throw refuse('NOT_A_PAGE_TAB', `“${tab.name}” is a ${tab.kind}, not a page of text.`);
    const r = await this.call('getDocumentBlocks', { path: { resourceId: page, documentId: tab.id } });
    const version = str(r.version);
    if (version === null)
      throw refuse('NO_VERSION', 'LegendKeeper gave no version for this tab: nothing was written.');
    return { blocks: arr(r.blocks), version };
  }
}

const hiddenOrRefuse = (root: Obj): void => {
  if (root.isHidden !== true)
    throw refuse(
      'DRAFTS_NOT_HIDDEN',
      `The page that holds the drafts (“${str(root.name) ?? ''}”) is no longer hidden, so nothing is written. Ask the owner to hide it again in LegendKeeper.`,
    );
};

/** The page that holds the drafts: at the top level, known by its id; null before the first draft. */
async function findRoot(s: Session): Promise<Obj | null> {
  return (await s.pages()).find((p) => isDraftsRootId(p.id) && !str(p.parentId)) ?? null;
}

/** A draft by id, refused unless it is one of the bridge's and still beneath the hidden page that holds them. */
async function draft(s: Session, asked: string | undefined): Promise<{ id: string; resource: Obj }> {
  const id = asked?.trim();
  if (!id) throw refuse('INVALID_INPUT', 'Pass page: a draft’s id (action list gives them).');
  if (!isDraftId(id))
    throw refuse(
      'NOT_A_DRAFT',
      'lk_draft only touches draft pages it made itself. This is not one of their ids (action list gives them).',
    );
  const resource = await s.call('getResource', { path: { resourceId: id } });
  const parent = resource.parentId;
  if (!isDraftsRootId(parent))
    throw refuse(
      'DRAFT_MOVED',
      'This draft is no longer beneath the drafts page: the owner has moved it, so it is theirs now and is left alone.',
    );
  hiddenOrRefuse(await s.call('getResource', { path: { resourceId: parent } }));
  return { id, resource };
}

const draftView = (r: Obj): Obj => ({
  page: str(r.id),
  name: str(r.name) ?? '',
  tags: arr(r.tags),
  aliases: arr(r.aliases),
  hidden: r.isHidden === true,
  tabs: tabsOf(r).map((t) => ({ id: t.id, name: t.name })),
});

// ------------------------------------------------------------------------------------------------ input

const blockId = z.string().min(1).max(256);
const block = z.record(z.string(), z.unknown());

const editSchema = z.object({
  op: z.enum(['insert', 'replace', 'update', 'move', 'delete']),
  block: blockId.optional().describe('replace, update, move, delete: the block’s id.'),
  content: block.optional().describe('insert, replace: the block, with what it holds.'),
  set: block
    .optional()
    .describe('update: only the fields that change (content, level, icon, color, width, rows …).'),
  after: blockId.optional().describe('insert, move: put it after this block.'),
  before: blockId.optional().describe('insert, move: put it before this block.'),
  parent: blockId.optional().describe('insert, move: last inside this block.'),
});
type Edit = z.infer<typeof editSchema>;

const inputSchema = z.object({
  action: z.enum(ACTIONS),
  page: z.string().min(1).max(256).optional().describe('The draft’s id. Every action but list and create.'),
  name: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe('create, update: the page’s name. add_tab, rename_tab: the tab’s.'),
  tags: z.array(z.string().min(1).max(100)).max(50).optional().describe('create, update: all its tags.'),
  aliases: z
    .array(z.string().min(1).max(256))
    .max(128)
    .optional()
    .describe('create, update: all its aliases.'),
  tab: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe('The tab’s id or name. Optional when the draft has one tab.'),
  tabs: z
    .array(
      z.object({
        name: z.string().min(1).max(500).describe('Its name. order_tabs also takes its id here.'),
        blocks: z.array(block).max(2_000).optional().describe('create: what the tab holds.'),
      }),
    )
    .min(1)
    .max(RANK_DIGITS.length)
    .optional()
    .describe(
      'create: the tabs in order, at most five (default one, Main). order_tabs: every tab, in the new order.',
    ),
  version: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('write, edit: the tab’s version as last read or answered.'),
  blocks: z.array(block).max(2_000).optional().describe('write: everything the tab is to hold.'),
  edits: z.array(editSchema).min(1).max(MAX_EDITS).optional().describe('edit: done in order.'),
  project: projectArg,
});
export type LkDraftInput = z.infer<typeof inputSchema>;

// ------------------------------------------------------------------------------------------------ the actions

async function list(s: Session): Promise<Obj> {
  const root = await findRoot(s);
  if (!root) return { drafts: [], note: 'No drafts yet: action create makes the first.' };
  const pages = (await s.pages(str(root.id)!)).filter((p) => isDraftId(p.id));
  return {
    draftsPage: { id: root.id, name: root.name, hidden: root.isHidden === true },
    drafts: pages.map((p) => ({ page: p.id, name: p.name, tags: arr(p.tags), hidden: p.isHidden === true })),
  };
}

async function create(s: Session, a: LkDraftInput): Promise<Obj> {
  if (!a.name) throw refuse('INVALID_INPUT', 'create needs name.');
  const tabs = a.tabs ?? [{ name: 'Main' }];
  if (tabs.length > MAX_NEW_TABS)
    throw refuse('INVALID_INPUT', `create takes at most ${MAX_NEW_TABS} tabs; add_tab adds more.`);
  for (const t of tabs) checkKinds(t.blocks ?? [], new Set());
  let root = await findRoot(s);
  if (root) hiddenOrRefuse(root);
  else
    root = await s.call('createResource', {
      body: { id: newDraftsRootId(), name: DRAFTS_PAGE_NAME, isHidden: true },
    });
  const made = await s.call('createResource', {
    body: {
      id: newDraftId(),
      parentId: root.id,
      name: a.name,
      isHidden: true,
      ...(a.tags ? { tags: a.tags } : {}),
      ...(a.aliases ? { aliases: a.aliases } : {}),
      documents: tabs.map((t) => ({ type: 'page', name: t.name, ...(t.blocks ? { blocks: t.blocks } : {}) })),
    },
  });
  return {
    ...draftView(made),
    next: 'Read a tab (action read) for its block ids and version before changing it.',
  };
}

async function update(s: Session, a: LkDraftInput): Promise<Obj> {
  const body = {
    ...(a.name !== undefined ? { name: a.name } : {}),
    ...(a.tags !== undefined ? { tags: a.tags } : {}),
    ...(a.aliases !== undefined ? { aliases: a.aliases } : {}),
  };
  if (Object.keys(body).length === 0) throw refuse('INVALID_INPUT', 'update needs name, tags or aliases.');
  const { id } = await draft(s, a.page);
  return draftView(await s.call('updateResource', { path: { resourceId: id }, body }));
}

async function read(s: Session, a: LkDraftInput): Promise<Obj> {
  const { id, resource } = await draft(s, a.page);
  const tabs = tabsOf(resource);
  if (a.tab === undefined && tabs.length !== 1) return draftView(resource);
  const tab = tabNamed(tabs, a.tab);
  const now = await s.blocks(id, tab);
  return { ...draftView(resource), tab: { id: tab.id, name: tab.name }, ...now };
}

/** The tab a write is for, as it is now, refused when it has changed since the version the agent holds. */
async function target(s: Session, a: LkDraftInput) {
  if (!a.version)
    throw refuse('INVALID_INPUT', `${a.action} needs version: read the tab first (action read).`);
  const { id, resource } = await draft(s, a.page);
  const tab = tabNamed(tabsOf(resource), a.tab);
  const now = await s.blocks(id, tab);
  if (now.version !== a.version) throw changed();
  return { id, tab, now, path: { resourceId: id, documentId: tab.id } };
}

const changed = () =>
  refuse(
    'VERSION_MISMATCH',
    'The tab has changed since you read it. Read it again (action read), then write to what is there now.',
  );

/** What a write answers: the tab as it now stands, by id, with the version for the next write. */
async function after(s: Session, id: string, tab: Tab): Promise<Obj> {
  const now = await s.blocks(id, tab);
  return { page: id, tab: { id: tab.id, name: tab.name }, version: now.version, blocks: outline(now.blocks) };
}

async function write(s: Session, a: LkDraftInput): Promise<Obj> {
  if (!a.blocks) throw refuse('INVALID_INPUT', 'write needs blocks: everything the tab is to hold.');
  const t = await target(s, a);
  checkKinds(a.blocks, new Set(unsupportedIn(t.now.blocks)));
  checkKept(t.now.blocks, a.blocks);
  await s.call('replaceDocumentBlocks', { path: t.path, body: { blocks: a.blocks } }, t.now.version);
  return after(s, t.id, t.tab);
}

const position = (e: Edit): Obj => ({
  ...(e.after ? { after: e.after } : {}),
  ...(e.before ? { before: e.before } : {}),
  ...(e.parent ? { parent: e.parent } : {}),
});

function checkEdit(e: Edit, n: number): void {
  const bad = (message: string) => refuse('INVALID_INPUT', `Edit ${n}: ${message}`);
  const places = Object.keys(position(e)).length;
  if (e.op !== 'insert' && !e.block) throw bad(`${e.op} needs block, the block’s id.`);
  if ((e.op === 'insert' || e.op === 'replace') && !e.content) throw bad(`${e.op} needs content, the block.`);
  if (e.op === 'update' && Object.keys(e.set ?? {}).length === 0) throw bad('update needs set.');
  if (e.op === 'insert' && places > 1) throw bad('pass one of after, before and parent.');
  if (e.op === 'move' && places !== 1) throw bad('move needs one of after, before and parent.');
}

async function edit(s: Session, a: LkDraftInput): Promise<Obj> {
  const edits = a.edits;
  if (!edits) throw refuse('INVALID_INPUT', 'edit needs edits.');
  edits.forEach((e, i) => checkEdit(e, i + 1));
  const t = await target(s, a);
  const byId = new Map([...walk(t.now.blocks)].map((b) => [str(b.id), b]));
  const unsupported = unsupportedIn(t.now.blocks);
  const held = new Set(unsupported);
  // Everything that can be judged is judged before the first edit is sent.
  let moved = false;
  for (const e of edits) {
    const before = e.block !== undefined ? byId.get(e.block) : undefined;
    if (e.op === 'move') moved = true;
    if (e.op === 'insert') checkKinds([e.content], new Set());
    if (e.op === 'replace') checkKinds([e.content], held);
    if (e.op === 'update' && before?.kind === 'infobox' && e.set?.rows !== undefined) {
      checkKinds(arr(e.set.rows), held);
      checkKept(arr(before.rows), arr(e.set.rows));
    }
    if (e.op === 'replace' || e.op === 'delete') {
      checkKept(before ? [before] : [], e.op === 'replace' ? [e.content] : []);
      // A block moved earlier in this call could have carried one in.
      if (moved && unsupported.length > 0)
        throw refuse(
          'UNSUPPORTED_BLOCK',
          'This tab holds a block LegendKeeper’s API cannot express. Move blocks in one call, and replace or delete in the next.',
          { blocks: unsupported },
        );
    }
  }
  let version = t.now.version;
  for (const [i, e] of edits.entries()) {
    const at = e.block !== undefined ? { ...t.path, blockId: e.block } : t.path;
    try {
      const r = await (() => {
        switch (e.op) {
          case 'insert':
            return s.call('insertBlock', { path: at, body: { block: e.content, ...position(e) } }, version);
          case 'replace':
            return s.call('replaceBlock', { path: at, body: e.content }, version);
          case 'update':
            return s.call('updateBlock', { path: at, body: e.set }, version);
          case 'move':
            return s.call('moveBlock', { path: at, body: position(e) }, version);
          case 'delete':
            return s.call('deleteBlock', { path: at }, version);
        }
      })();
      const next = str(r.version) ?? s.stats.etag;
      if (next === undefined)
        throw refuse(
          'NO_VERSION',
          'LegendKeeper gave no version after this edit, so the rest were not sent.',
        );
      version = next;
    } catch (err) {
      if (err instanceof BudgetWaitError) throw err;
      if (!(err instanceof BridgeLkError) && !(err instanceof Refusal)) throw err;
      const failed = err instanceof Refusal ? err.body : lkFailure(err);
      throw new Refusal({
        ...failed,
        message: `Edit ${i + 1} of ${edits.length} (${e.op}): ${failed.message}${i > 0 ? ' The edits before it were made: read the tab again.' : ''}`,
      });
    }
  }
  return after(s, t.id, t.tab);
}

async function addTab(s: Session, a: LkDraftInput): Promise<Obj> {
  if (!a.name) throw refuse('INVALID_INPUT', 'add_tab needs name.');
  const { id } = await draft(s, a.page);
  const made = await s.call('createDocument', {
    path: { resourceId: id },
    body: { type: 'page', name: a.name },
  });
  return {
    page: id,
    tab: { id: str(made.id), name: a.name },
    next: 'Read it for its version, then write it.',
  };
}

async function renameTab(s: Session, a: LkDraftInput): Promise<Obj> {
  if (!a.name || !a.tab) throw refuse('INVALID_INPUT', 'rename_tab needs tab and name.');
  const { id, resource } = await draft(s, a.page);
  const tab = tabNamed(tabsOf(resource), a.tab);
  await s.call('updateDocument', { path: { resourceId: id, documentId: tab.id }, body: { name: a.name } });
  return { page: id, tab: { id: tab.id, name: a.name } };
}

async function orderTabs(s: Session, a: LkDraftInput): Promise<Obj> {
  const { id, resource } = await draft(s, a.page);
  const tabs = tabsOf(resource);
  const order = (a.tabs ?? []).map((t) => tabNamed(tabs, t.name));
  if (order.length !== tabs.length || new Set(order).size !== tabs.length)
    throw refuse('INVALID_INPUT', 'order_tabs needs every tab once, in the new order.', {
      tabs: tabs.map((t) => ({ id: t.id, name: t.name })),
    });
  for (const [i, tab] of order.entries()) {
    const rank = `a${RANK_DIGITS[i]!}`;
    if (tab.rank === rank) continue;
    await s.call('updateDocument', { path: { resourceId: id, documentId: tab.id }, body: { rank } });
  }
  return { page: id, tabs: order.map((t) => ({ id: t.id, name: t.name })) };
}

async function deleteTab(s: Session, a: LkDraftInput): Promise<Obj> {
  if (!a.tab) throw refuse('INVALID_INPUT', 'delete_tab needs tab.');
  const { id, resource } = await draft(s, a.page);
  const tabs = tabsOf(resource);
  const tab = tabNamed(tabs, a.tab);
  if (tabs.length === 1) throw refuse('LAST_TAB', 'This is the draft’s only tab: delete the draft instead.');
  await s.call('deleteDocument', { path: { resourceId: id, documentId: tab.id } });
  return {
    page: id,
    deletedTab: { id: tab.id, name: tab.name },
    note: 'In LegendKeeper’s trash until the owner empties it.',
  };
}

async function remove(s: Session, a: LkDraftInput): Promise<Obj> {
  const { id, resource } = await draft(s, a.page);
  await s.call('deleteResource', { path: { resourceId: id } });
  return {
    deleted: { page: id, name: str(resource.name) },
    note: 'In LegendKeeper’s trash until the owner empties it.',
  };
}

const RUN: Readonly<Record<(typeof ACTIONS)[number], (s: Session, a: LkDraftInput) => Promise<Obj>>> = {
  list,
  read,
  create,
  update,
  write,
  edit,
  add_tab: addTab,
  rename_tab: renameTab,
  order_tabs: orderTabs,
  delete_tab: deleteTab,
  delete: remove,
};

function lkFailure(e: BridgeLkError): { code: string; message: string; [k: string]: unknown } {
  if (e.status === 412) return changed().body;
  return {
    code: e.code ?? 'LEGENDKEEPER_ERROR',
    message: isNotFound(e) ? 'LegendKeeper has no such page, tab or block.' : e.message,
    ...(e.status !== undefined ? { status: e.status } : {}),
    ...(e.errors.length > 0 ? { errors: e.errors.slice(0, 10) } : {}),
    ...(e.ambiguous
      ? { unsure: 'LegendKeeper may have made this change: read the draft before trying again.' }
      : {}),
  };
}

// ------------------------------------------------------------------------------------------------ the tool

export function lkDraftTool(deps: ToolDeps) {
  return defineTool({
    name: 'lk_draft',
    title: 'Build draft pages in LegendKeeper (temporary)',
    access: 'write',
    description:
      'Builds draft pages in the owner’s LegendKeeper, for a while, so they can judge a page template as a real page (W6 replaces it). Only when the owner asked for it. It touches only pages it made itself, always hidden, beneath one hidden page, “Template drafts”; never the owner’s pages or templates. Sample text only: headings, labels and filler, never prose or canon. Actions: list, create (name, tags, aliases, tabs with blocks), read (a tab’s blocks as LegendKeeper holds them, with ids and version), write (a whole tab), edit (insert, replace, update, move or delete blocks, in order; stops at the first failure and says which), update (name, tags, aliases), add_tab, rename_tab, order_tabs, delete_tab, delete (both to LegendKeeper’s trash). write and edit need the version last read. Blocks are LegendKeeper’s own: {kind: "heading", level: 3, content: [{text}]}; {kind: "paragraph", content: [{text, bold}, {mention: {resourceId, text}}]}; {kind: "rule"}; {kind: "callout", tone: "custom", icon: "users", color: "#3B82F6", children}; {kind: "layout", children: [{kind: "layoutColumn", width: 50, children}]}; {kind: "infobox", layout: "wrapRight", width: 41, rows: [{kind: "keyValue", title, isTitleHidden, rows: [{key, text}]}, {kind: "textField", title, children}, {kind: "image", url}]}; {kind: "secret", children}. An image’s url is one already in the project’s library. Give a block an id to keep it. Icons go by bare name; look at the page to see that one is drawn. Cost: LegendKeeper requests through the governor; each answer says how many.',
    inputSchema,
    // TOOL-1: the settings each action takes; any other is refused, naming the one that takes it.
    settingsByAction: {
      key: 'action',
      takes: {
        list: [],
        create: ['name', 'tags', 'aliases', 'tabs'],
        read: ['page', 'tab'],
        write: ['page', 'tab', 'version', 'blocks'],
        edit: ['page', 'tab', 'version', 'edits'],
        update: ['page', 'name', 'tags', 'aliases'],
        add_tab: ['page', 'name'],
        rename_tab: ['page', 'tab', 'name'],
        order_tabs: ['page', 'tabs'],
        delete_tab: ['page', 'tab'],
        delete: ['page'],
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    availableTo: (profile) => mayDraftInLegendKeeper(deps.settings, profile),
    handler: (a, ctx) =>
      withProject(deps, a.project, 'write', async (pd) => {
        if (!mayDraftInLegendKeeper(deps.settings, ctx.principal?.profile) || ctx.scope !== 'write')
          return errorResult(
            {
              code: 'TOOL_NOT_AVAILABLE',
              message:
                'lk_draft is not available to this connection. It needs write scope and a profile the bridge owner named in LK_DRAFT_PROFILES (the dashboard’s Settings page).',
            },
            pd,
            { budget: true },
          );
        if (deps.projects.readOnly(pd.project.id))
          return errorResult(
            {
              code: 'READ_ONLY',
              message: `The project "${pd.project.name}" is read-only (the dashboard’s Projects page).`,
            },
            pd,
            { budget: true },
          );
        const lk = deps.projects.client(pd.project.id);
        if (!lk)
          return errorResult(
            {
              code: 'PROJECT_UNAVAILABLE',
              message: `The project "${pd.project.name}" has no LegendKeeper connection now.`,
            },
            pd,
            { budget: true },
          );
        const s = new Session(lk, ctx.signal);
        const answer = (body: Obj, isError = false) =>
          render(
            {
              notice: LK_DRAFT_NOTICE,
              action: a.action,
              ...body,
              writes: s.written,
              requests: s.stats.attempts,
            },
            pd,
            isError,
            { budget: true },
          );
        try {
          return answer(await RUN[a.action](s, a));
        } catch (e) {
          if (e instanceof Refusal) return answer({ error: e.body }, true);
          if (e instanceof BudgetWaitError)
            return answer(
              {
                error: {
                  code: 'BUDGET',
                  message: `LegendKeeper’s request budget is held back for now: ${e.message}`,
                  ...(e.retryAfterMs !== undefined
                    ? { retryAfterSeconds: Math.ceil(e.retryAfterMs / 1000) }
                    : {}),
                },
              },
              true,
            );
          if (e instanceof BridgeLkError) return answer({ error: lkFailure(e) }, true);
          throw e;
        }
      }),
  });
}
