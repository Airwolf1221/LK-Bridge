/**
 * W4c.1 (ADR 0122; design 5E): the owner edits documents in place, in the reader. This module is the editor's side of
 * the store: what the editor loads, what changed under it while it was open, the names it may offer, and the save.
 *
 * - **Load** (`editorDocument`): a document's blocks in order, each with its version and stored content (the editor
 *   builds its ProseMirror document from them with the shared schema, `schema.ts`), and what its references show now:
 *   each mention's entity (current name, type, whether the words are a former name) and each fact reference's value
 *   with its precision.
 * - **Changes while editing** (`changesSince`): the blocks whose version moved since the versions the editor holds,
 *   with what they say now and who changed them; blocks added and deleted meanwhile. The editor asks now and then, and
 *   the save asks again.
 * - **Save** (`saveDocument`): one revision, attributed to the owner, built from the existing block operations
 *   (`insert_block` with the uid the editor gave the block when it was made, `edit_block`, `delete_block`,
 *   `move_block`), applied at once with the live checks. Topic 5 C: it fails only when another change touched a block
 *   the owner changed (edited or deleted); each such block comes back as a conflict with both versions, and nothing is
 *   applied. A block an agent changed that the owner left alone is kept as the agent left it; a block an agent added
 *   meanwhile stays where it was put. The names the owner chose (link, make a stub, not an entity) go in the same
 *   revision; names left unlinked are never refused (findings of kind `unlinked_name`).
 */
import { canonical, WikiError, type BlockRow } from './store.js';
import { blockContentSchema, type BlockContent, type Inline } from './content.js';
import { mapRuns } from './content.js';
import { offerNames, type UnresolvedName } from './checks/live.js';
import { normName } from './checks/names.js';
import { factRef, readerHref } from './render.js';
import { search } from './reader.js';
import { OWNER_AUTHOR, type ApplyResult, type Op } from './revisions.js';
import type { WikiService } from './service.js';

export { OWNER_AUTHOR };

/** A block as the editor holds it. */
export interface EditorBlock {
  readonly uid: string;
  readonly version: number;
  readonly content: BlockContent;
}

/** What a document's references show now, for the editor's mentions and fact references. */
export interface EditorRefs {
  readonly entities: Record<
    string,
    { name: string; type: string; typeLabel: string; href: string; gone?: true; formerly?: string[] }
  >;
  readonly facts: Record<string, { value: string; status: string; title: string; gone?: string }>;
}

export interface EditorDocument {
  readonly wiki: string;
  readonly document: {
    readonly uid: string;
    readonly name: string;
    readonly kind: string;
    readonly scope: readonly string[];
    readonly entity: { uid: string; name: string; type: string } | null;
  };
  readonly blocks: readonly EditorBlock[];
  readonly refs: EditorRefs;
}

const liveBlocks = (svc: WikiService, docId: number): BlockRow[] =>
  svc.db
    .prepare<[number], BlockRow>(
      'SELECT * FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
    )
    .all(docId);

function docOf(svc: WikiService, slug: string, uid: string) {
  const w = svc.wiki(slug);
  let d: ReturnType<typeof svc.store.document>;
  try {
    d = svc.store.document(uid);
  } catch {
    throw new WikiError('NOT_FOUND', `No document ${uid}.`);
  }
  if (d.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No document ${uid}.`);
  if (d.deleted) throw new WikiError('NOT_FOUND', `Document ${uid} has been deleted.`);
  return { w, d };
}

/** Every entity and fact a run of blocks refers to. */
function referencesIn(contents: readonly BlockContent[]): { entities: Set<string>; facts: Set<string> } {
  const entities = new Set<string>();
  const facts = new Set<string>();
  for (const c of contents)
    mapRuns(c, (run: Inline[]) => {
      for (const i of run)
        if (i.type === 'mention') entities.add(i.entity);
        else if (i.type === 'fact') facts.add(i.fact);
      return run;
    });
  return { entities, facts };
}

/** What a set of references shows now (mentions by their entity, facts by their value with its precision). */
export function editorRefs(
  svc: WikiService,
  wikiId: number,
  want: { entities?: Iterable<string>; facts?: Iterable<string> },
): EditorRefs {
  const entities: Record<string, EditorRefs['entities'][string]> = {};
  const formerNames = svc.db.prepare<[number], { value_text: string | null }>(
    "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0",
  );
  for (const uid of want.entities ?? []) {
    try {
      const e = svc.store.entity(uid);
      if (e.wiki_id !== wikiId) throw new Error('other wiki');
      const t = svc.store.follow(e);
      const former = formerNames
        .all(t.id)
        .map((f) => f.value_text ?? '')
        .filter((n) => n && n !== t.display_name);
      entities[uid] = {
        name: t.display_name,
        type: t.type_key,
        typeLabel: svc.store.typeDef(wikiId, t.type_key)?.label ?? t.type_key,
        href: readerHref(t.slug),
        ...(t.deleted ? { gone: true as const } : {}),
        ...(former.length ? { formerly: former } : {}),
      };
    } catch {
      entities[uid] = { name: uid, type: '', typeLabel: '', href: '', gone: true };
    }
  }
  const facts: Record<string, EditorRefs['facts'][string]> = {};
  for (const uid of want.facts ?? []) {
    const r = factRef(svc, wikiId, uid);
    facts[uid] = { value: r.value, status: r.status, title: r.title, ...(r.gone ? { gone: r.gone } : {}) };
  }
  return { entities, facts };
}

/** A document as the editor opens it: its blocks with their versions, and what its references show now. */
export function editorDocument(svc: WikiService, slug: string, uid: string): EditorDocument {
  const { w, d } = docOf(svc, slug, uid);
  const blocks = liveBlocks(svc, d.id).map((b) => ({
    uid: b.uid,
    version: b.version,
    content: JSON.parse(b.content) as BlockContent,
  }));
  const refs = referencesIn(blocks.map((b) => b.content));
  const owner = d.entity_id !== null ? svc.store.entity(d.entity_id) : null;
  return {
    wiki: slug,
    document: {
      uid: d.uid,
      name: d.name,
      kind: d.kind,
      scope: JSON.parse(d.scope) as string[],
      entity: owner ? { uid: owner.uid, name: owner.display_name, type: owner.type_key } : null,
    },
    blocks,
    refs: editorRefs(svc, w.id, refs),
  };
}

/** A block another change touched while the editor had it, as it stands now. */
export interface TheirBlock {
  readonly uid: string;
  /** Its version now; null when it has been deleted. */
  readonly version: number | null;
  readonly content: BlockContent | null;
  /** The revision that last changed it, and its author and summary. */
  readonly revision: string | null;
  readonly author: string | null;
  readonly summary: string | null;
}

function lastChange(
  svc: WikiService,
  b: BlockRow,
): { revision: string; author: string; summary: string } | null {
  const r = svc.db
    .prepare<[number], { uid: string; author: string; summary: string }>(
      "SELECT r.uid, r.author, r.summary FROM changes c JOIN revisions r ON r.id = c.revision_id WHERE c.item_kind = 'block' AND c.item_id = ? ORDER BY c.id DESC LIMIT 1",
    )
    .get(b.id);
  return r ? { revision: r.uid, author: r.author, summary: r.summary } : null;
}

function theirs(svc: WikiService, b: BlockRow): TheirBlock {
  const last = lastChange(svc, b);
  return {
    uid: b.uid,
    version: b.deleted ? null : b.version,
    content: b.deleted ? null : (JSON.parse(b.content) as BlockContent),
    revision: last?.revision ?? null,
    author: last?.author ?? null,
    summary: last?.summary ?? null,
  };
}

/**
 * What changed in a document since the versions the editor holds (`base`, uid → version): blocks changed or deleted,
 * and blocks added (with their place: the block they follow). Nothing is written.
 */
export function changesSince(
  svc: WikiService,
  slug: string,
  document: string,
  base: Readonly<Record<string, number>>,
  /**
   * W4c.4: the editor holds one section (`base` is the section's): only passages added inside it (between its first
   * and last passages as they stand) are its news; the rest of the document is reading text, not the editor's.
   */
  o: { section?: boolean } = {},
): { changed: TheirBlock[]; added: (TheirBlock & { after: string | null })[]; refs: EditorRefs } {
  const { w, d } = docOf(svc, slug, document);
  const live = liveBlocks(svc, d.id);
  const liveUids = new Set(live.map((b) => b.uid));
  const changed: TheirBlock[] = [];
  for (const [uid, version] of Object.entries(base)) {
    if (liveUids.has(uid)) {
      const b = live.find((x) => x.uid === uid)!;
      if (b.version !== version) changed.push(theirs(svc, b));
      continue;
    }
    let b: BlockRow;
    try {
      b = svc.store.block(uid);
    } catch {
      continue;
    }
    changed.push(theirs(svc, b));
  }
  const added: (TheirBlock & { after: string | null })[] = [];
  let from = 0;
  let to = live.length - 1;
  if (o.section) {
    const held = live.map((b, i) => (b.uid in base ? i : -1)).filter((i) => i >= 0);
    from = held.length ? held[0]! : 1;
    to = held.length ? held[held.length - 1]! : 0;
  }
  live.forEach((b, i) => {
    if (i < from || i > to) return;
    if (!(b.uid in base)) added.push({ ...theirs(svc, b), after: i > 0 ? live[i - 1]!.uid : null });
  });
  const refs = referencesIn(
    [...changed, ...added].map((c) => c.content).filter((c): c is BlockContent => c !== null),
  );
  return { changed, added, refs: editorRefs(svc, w.id, refs) };
}

// ---------------------------------------------------------------------------------------------------- the save

/** How the owner resolved a name the editor offered (all optional: a name left alone is never refused). */
export interface NameChoiceInput {
  readonly name: string;
  /** Make a stub of this type and link the name to it. */
  readonly stub?: { readonly type: string } | undefined;
  /** Mark it not an entity, with the reason. */
  readonly notEntity?: string | undefined;
}

export interface SaveInput {
  readonly document: string;
  /** The document's blocks in their new order, by uid (new blocks with the uids the editor gave them). */
  readonly order: readonly string[];
  /** The blocks whose content the owner changed, and the new ones, with their content. */
  readonly blocks: readonly { readonly uid: string; readonly content: unknown }[];
  /** The version of each block as the editor opened it (or as the owner last chose, resolving a conflict). */
  readonly base: Readonly<Record<string, number>>;
  readonly names?: readonly NameChoiceInput[] | undefined;
  readonly summary?: string | undefined;
  /**
   * W4c.4 (ADR 0125): a save of one section, not the whole document. `order`, `blocks` and `base` are the section's
   * alone; passages outside it are never moved, deleted or sent. New and moved passages are placed against the
   * section's own passages that kept their place, else against its neighbours as the editor opened it: `after`, the
   * passage before the section, and `before`, the one after it (null at the document's start or end).
   */
  readonly section?: SectionPlace | undefined;
}

/** A section's neighbours as the editor opened it (see `SaveInput.section`). */
export interface SectionPlace {
  readonly after: string | null;
  readonly before: string | null;
}

/** A block the owner changed that another change touched meanwhile: both versions, and the revision in the way. */
export interface EditConflict {
  readonly uid: string;
  /** What the owner did with it: edited it, or deleted it. */
  readonly mine: 'edited' | 'deleted';
  readonly theirs: TheirBlock;
}

export class EditConflictError extends Error {
  constructor(
    readonly conflicts: readonly EditConflict[],
    readonly refs: EditorRefs,
  ) {
    super(
      `${conflicts.length === 1 ? 'A block you changed was' : `${conflicts.length} blocks you changed were`} changed by someone else while you were editing. Nothing was saved: choose, for each, whether to keep yours, take theirs or merge them by hand.`,
    );
    this.name = 'EditConflictError';
  }
}

export interface SaveResult {
  /** The revision; null when there was nothing to save. */
  readonly revision: string | null;
  readonly operations: number;
  readonly result: ApplyResult | null;
  /** The blocks as they stand after the save (the editor's new base): uid → version. */
  readonly versions: Record<string, number>;
  /** Names left unlinked (each is now an `unlinked_name` finding). */
  readonly unlinked: readonly { name: string; blocks: string[] }[];
  readonly message: string;
}

const BLOCK_UID = /^b_[0-9a-hjkmnp-tv-z]{16}$/;

/** The longest increasing subsequence of `xs` (indices into it): the blocks that keep their relative order. */
function stableIndices(xs: readonly number[]): Set<number> {
  const tails: number[] = [];
  const prev = new Array<number>(xs.length).fill(-1);
  for (let i = 0; i < xs.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[tails[mid]!]! < xs[i]!) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const out = new Set<number>();
  for (let k = tails.length ? tails[tails.length - 1]! : -1; k >= 0; k = prev[k]!) out.add(k);
  return out;
}

/**
 * The block operations that turn the document as it stands into the owner's version, keeping what others changed
 * meanwhile where the owner did not touch it. Throws `EditConflictError` for blocks the owner changed that changed
 * under them.
 */
export function planSave(
  svc: WikiService,
  slug: string,
  input: SaveInput,
): { ops: Op[]; bases: Record<string, number>; docId: number; wikiId: number } {
  const { w, d } = docOf(svc, slug, input.document);
  const live = liveBlocks(svc, d.id);
  const liveBy = new Map(live.map((b, i) => [b.uid, { b, i }]));
  const order = [...input.order];
  if (new Set(order).size !== order.length)
    throw new WikiError('INVALID', 'A block is listed twice in the order.');
  const edited = new Map<string, BlockContent>();
  for (const x of input.blocks) {
    const r = blockContentSchema.safeParse(x.content);
    if (!r.success)
      throw new WikiError(
        'INVALID',
        `Block ${x.uid} is not one the wiki can hold: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}.`,
      );
    edited.set(x.uid, r.data);
  }
  const inOrder = new Set(order);
  // A section's save names its own passages only: one outside it is never moved, so never sent.
  if (input.section)
    for (const uid of order)
      if (!(uid in input.base) && liveBy.has(uid))
        throw new WikiError(
          'INVALID',
          `Block ${uid} is outside the section being edited: a section's save changes only its own passages.`,
        );
  // New blocks: in the order, never seen by the editor before (no base), with content.
  const created = new Set<string>();
  for (const uid of order) {
    if (uid in input.base) continue;
    if (!BLOCK_UID.test(uid)) throw new WikiError('INVALID', `${uid} is not a block uid.`);
    if (!edited.has(uid)) throw new WikiError('INVALID', `New block ${uid} has no content.`);
    if (svc.store.versionOf('block', uid) !== null)
      throw new WikiError('INVALID', `Block ${uid} already exists: a new block needs a new uid.`);
    created.add(uid);
  }
  for (const uid of edited.keys())
    if (!(uid in input.base) && !created.has(uid))
      throw new WikiError('INVALID', `Block ${uid} is not in the order: say where it goes.`);
  // Conflicts: a block the owner edited or deleted that changed (or went) since the editor's base.
  const conflicts: EditConflict[] = [];
  const deleted: string[] = [];
  for (const [uid, version] of Object.entries(input.base)) {
    const now = liveBy.get(uid);
    const mine = edited.has(uid) ? 'edited' : !inOrder.has(uid) ? 'deleted' : null;
    if (mine === null) continue;
    if (!now) {
      if (mine === 'deleted') continue; // gone on both sides
      let b: BlockRow;
      try {
        b = svc.store.block(uid);
      } catch {
        throw new WikiError('NOT_FOUND', `No block ${uid}.`);
      }
      if (b.document_id !== d.id && !b.deleted)
        throw new WikiError('INVALID', `Block ${uid} is not in this document.`);
      conflicts.push({ uid, mine, theirs: theirs(svc, b) });
      continue;
    }
    if (now.b.version !== version) {
      conflicts.push({ uid, mine, theirs: theirs(svc, now.b) });
      continue;
    }
    if (mine === 'deleted') deleted.push(uid);
  }
  if (conflicts.length) {
    const refs = referencesIn(
      conflicts.map((c) => c.theirs.content).filter((c): c is BlockContent => c !== null),
    );
    throw new EditConflictError(conflicts, editorRefs(svc, w.id, refs));
  }
  const ops: Op[] = [];
  const bases: Record<string, number> = {};
  for (const uid of deleted) {
    ops.push({ op: 'delete_block', block: uid });
    bases[`block:${uid}`] = input.base[uid]!;
  }
  for (const [uid, content] of edited) {
    if (created.has(uid)) continue;
    const now = liveBy.get(uid)!;
    if (canonical(JSON.parse(now.b.content)) === canonical(content)) continue;
    ops.push({ op: 'edit_block', block: uid, content });
    bases[`block:${uid}`] = input.base[uid]!;
  }
  // The order: existing blocks the owner kept (and that still exist) and the new ones, in the owner's order.
  const gone = new Set(deleted);
  const desired = order.filter((uid) => created.has(uid) || (liveBy.has(uid) && !gone.has(uid)));
  const existing = desired.filter((uid) => !created.has(uid));
  const stable = stableIndices(existing.map((uid) => liveBy.get(uid)!.i));
  const stableUids = new Set([...stable].map((k) => existing[k]!));
  if (input.section)
    ops.push(...placeSection(d.uid, live, input.section, desired, created, edited, stableUids, gone));
  const first = live.find((b) => !gone.has(b.uid))?.uid ?? null;
  let prev: string | null = null;
  for (const uid of input.section ? [] : desired) {
    const place: { after?: string; before?: string } = prev
      ? { after: prev }
      : first && first !== uid
        ? { before: first }
        : {};
    if (created.has(uid))
      ops.push({ op: 'insert_block', document: d.uid, ...place, content: edited.get(uid)!, uid });
    else if (!stableUids.has(uid) && (place.after !== undefined || place.before !== undefined))
      ops.push({ op: 'move_block', block: uid, ...place });
    prev = uid;
  }
  // The names the owner chose to resolve: in the same revision.
  let n = 0;
  for (const c of input.names ?? []) {
    const name = c.name.trim();
    if (!name) continue;
    if (c.stub) {
      const ref = `$stub${++n}`;
      ops.push({ op: 'create_entity', ref, type: c.stub.type, name });
      ops.push({ op: 'resolve_name', name, entity: ref });
    } else if (c.notEntity) ops.push({ op: 'resolve_name', name, notEntity: c.notEntity });
  }
  return { ops, bases, docId: d.id, wikiId: w.id };
}

/**
 * W4c.4 (ADR 0125): the inserts and moves that put a section's passages in the owner's order, touching nothing outside
 * it. The passages that kept their relative place (`stable`) stay where they are; the others are placed against them,
 * those before the first stable one each before the next, the rest each after the one before. With none kept (every
 * passage new, or all deleted but new ones), the first goes after the section's neighbour before it, else before its
 * neighbour after it, else at the document's end, and the rest follow it.
 */
function placeSection(
  document: string,
  live: readonly BlockRow[],
  section: SectionPlace,
  desired: readonly string[],
  created: ReadonlySet<string>,
  edited: ReadonlyMap<string, BlockContent>,
  stable: ReadonlySet<string>,
  gone: ReadonlySet<string>,
): Op[] {
  const ops: Op[] = [];
  const there = (uid: string | null): uid is string =>
    uid !== null && !gone.has(uid) && live.some((b) => b.uid === uid);
  const put = (uid: string, place: { after?: string; before?: string }) => {
    if (created.has(uid))
      ops.push({ op: 'insert_block', document, ...place, content: edited.get(uid)!, uid });
    else if (!stable.has(uid)) ops.push({ op: 'move_block', block: uid, ...place });
  };
  const k = desired.findIndex((uid) => stable.has(uid));
  if (k >= 0) {
    for (let i = k - 1; i >= 0; i--) put(desired[i]!, { before: desired[i + 1]! });
    for (let i = k + 1; i < desired.length; i++) put(desired[i]!, { after: desired[i - 1]! });
    return ops;
  }
  if (!desired.length) return ops;
  const last = [...live].reverse().find((b) => !gone.has(b.uid) && !desired.includes(b.uid))?.uid ?? null;
  const anchor: { after?: string; before?: string } = there(section.after)
    ? { after: section.after }
    : there(section.before)
      ? { before: section.before }
      : last
        ? { after: last }
        : {};
  // None kept means every passage is new (any existing one would be kept): they go in at the anchor, in order.
  put(desired[0]!, anchor);
  for (let i = 1; i < desired.length; i++) put(desired[i]!, { after: desired[i - 1]! });
  return ops;
}

/** Saves the owner's edit of a document as one revision (see the module comment). */
export function saveDocument(svc: WikiService, slug: string, input: SaveInput): SaveResult {
  const { ops, bases, docId } = planSave(svc, slug, input);
  const versionsNow = () =>
    Object.fromEntries(liveBlocks(svc, docId).map((b) => [b.uid, b.version])) as Record<string, number>;
  if (!ops.length)
    return {
      revision: null,
      operations: 0,
      result: null,
      versions: versionsNow(),
      unlinked: [],
      message: 'Nothing to save: the document already says this.',
    };
  const d = svc.store.document(input.document);
  const rev = svc.openRevision(slug, {
    author: OWNER_AUTHOR,
    summary: input.summary?.trim() || `Edited “${d.name}” in the reader`,
  });
  let result: ApplyResult;
  try {
    svc.addOperations(rev, ops, { validate: false });
    // The bases are what the editor read, not what the store holds now: a block changed since conflicts at apply.
    const row = svc.revisionOf(slug, rev);
    const all = { ...(JSON.parse(row.bases) as Record<string, number>), ...bases };
    svc.db.prepare('UPDATE revisions SET bases = ? WHERE id = ?').run(JSON.stringify(all), row.id);
    result = svc.apply(rev);
  } catch (e) {
    svc.db.prepare("UPDATE revisions SET state = 'abandoned' WHERE uid = ? AND state = 'draft'").run(rev);
    if (e instanceof WikiError && e.code === 'CONFLICT') {
      // Changed between the plan and the apply: say so the same way as a conflict found first.
      const w = svc.wiki(slug);
      const cs = ((e.details as { conflicts?: { kind: string; uid: string }[] })?.conflicts ?? [])
        .filter((c) => c.kind === 'block')
        .map((c): EditConflict => {
          const b = svc.store.block(c.uid);
          return {
            uid: c.uid,
            mine: input.order.includes(c.uid) ? 'edited' : 'deleted',
            theirs: theirs(svc, b),
          };
        });
      if (cs.length) throw new EditConflictError(cs, editorRefs(svc, w.id, {}));
    }
    throw e;
  }
  const unlinked = (result.names ?? []).map((u: UnresolvedName) => ({ name: u.name, blocks: u.blocks }));
  const found = result.findings?.filter((f) => f.kind !== 'unlinked_name').length ?? 0;
  const parts = [`Saved as ${result.revision}`];
  if (unlinked.length)
    parts.push(
      `${unlinked.length} name${unlinked.length === 1 ? '' : 's'} left unlinked (listed for enrichment)`,
    );
  if (found) parts.push(`the checks found ${found} thing${found === 1 ? '' : 's'} to look at`);
  return {
    revision: result.revision,
    operations: ops.length,
    result,
    versions: versionsNow(),
    unlinked,
    message: `${parts.join('; ')}.`,
  };
}

/**
 * The names the owner's unsaved words bring in (see `offerNames`): `blocks` are the editor's changed and new blocks,
 * each with its uid; what each said before is read from the store (a new block has nothing before).
 */
export function namesToOffer(
  svc: WikiService,
  slug: string,
  document: string,
  blocks: readonly { uid: string; content: unknown }[],
): UnresolvedName[] {
  const { w, d } = docOf(svc, slug, document);
  const items = blocks.slice(0, 400).map((x) => {
    const content = blockContentSchema.parse(x.content);
    let before: BlockContent | null = null;
    try {
      const b = svc.store.block(x.uid);
      if (b.document_id === d.id && !b.deleted) before = JSON.parse(b.content) as BlockContent;
    } catch {
      before = null;
    }
    return { uid: x.uid, before, content };
  });
  return offerNames(svc.store, w.id, items, undefined, d.id);
}

/** A name's normal form (the editor matches the names it offered against the words it links). */
export const nameKey = normName;

// ------------------------------------------------------------------------------------------------- mentions

/** An entity offered for a mention: by the name typed (any it has had, an earlier one said so), with its type. */
export interface MentionChoice {
  readonly uid: string;
  readonly name: string;
  readonly type: string;
  readonly typeLabel: string;
  /** The name the words matched (its current one, or an earlier one). */
  readonly matched: string;
  /** Whether `matched` is an earlier name (offered as "formerly …"). */
  readonly formerly: boolean;
  readonly stub: boolean;
}

/**
 * Entities for `@` and `[[`, as the owner types: names that begin with the words typed first (every name an entity
 * has had, current or earlier, so a partly typed name is found), then the reader's search for the rest. At most 12.
 */
export function mentionChoices(
  svc: WikiService,
  slug: string,
  text: string,
  o: { type?: string | undefined } = {},
): MentionChoice[] {
  const w = svc.wiki(slug);
  const q = text.trim();
  if (!q) return [];
  const out = new Map<string, MentionChoice>();
  const like = `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = svc.db
    .prepare<
      [number, string, string | null, string | null],
      { uid: string; id: number; display_name: string; type_key: string; name: string }
    >(
      `SELECT e.uid, e.id, e.display_name, e.type_key, f.value_text AS name
         FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.wiki_id = ? AND e.deleted = 0 AND f.deleted = 0 AND f.property = 'name'
          AND f.value_text LIKE ? ESCAPE '\\' COLLATE NOCASE AND (? IS NULL OR e.type_key = ?)
        ORDER BY f.value_text = e.display_name DESC, length(f.value_text), e.id
        LIMIT 60`,
    )
    .all(w.id, like, o.type ?? null, o.type ?? null);
  const label = (t: string) => svc.store.typeDef(w.id, t)?.label ?? t;
  for (const r of rows) {
    if (out.has(r.uid) || out.size >= 12) continue;
    out.set(r.uid, {
      uid: r.uid,
      name: r.display_name,
      type: r.type_key,
      typeLabel: label(r.type_key),
      matched: r.name,
      formerly: r.name !== r.display_name,
      stub: svc.isStub(r.id),
    });
  }
  if (out.size < 12) {
    // The reader's search (whole words, any order) for the rest.
    const found = search(svc, slug, q, { limit: 12, ...(o.type ? { type: o.type } : {}) });
    for (const n of found.names) {
      if (out.has(n.uid) || out.size >= 12) continue;
      out.set(n.uid, {
        uid: n.uid,
        name: n.name,
        type: n.type,
        typeLabel: label(n.type),
        matched: n.matched,
        formerly: n.formerly,
        stub: n.stub,
      });
    }
  }
  return [...out.values()];
}
