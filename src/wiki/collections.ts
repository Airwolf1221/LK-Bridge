/**
 * W4c.3 (ADR 0124): collections in the reader and for the owner (design topic 4 C). The store's side (the operations'
 * shapes, a collection's whole state, its changes and their revert) is `collection-store.ts`.
 *
 * - **Reading**: the wiki's collections, and one collection's entities with the facts their headers show, as of the
 *   reader's date. A list keeps the owner's order and notes (an entity merged since is shown as the one it went into);
 *   a saved query is Browse's, so its entities are those matching at the date.
 * - **The owner's changes**: make one (from Browse, a search or nothing), change its title, description, list or query,
 *   add an entity to a list, delete it. Each is one revision by the owner, revertible, and not canon (no canon checks).
 *   A change made on a version the collection has since moved past is refused (`CONFLICT`), never silently overwritten.
 */
import * as z from 'zod';
import {
  collectionItemSchema,
  collectionQuerySchema,
  collectionRow,
  LIST_MAX,
  stateOf,
  type CollectionQuery,
  type CollectionRow,
} from './collection-store.js';
import { applyOwner } from './owner-facts.js';
import { browse, headerAt, type BrowseFilter, type ReaderDate } from './reader.js';
import type { WikiService } from './service.js';
import { WikiError } from './store.js';

/** A page of a collection's entities. */
export const COLLECTION_PAGE = 100;

export interface CollectionSummary {
  readonly uid: string;
  readonly title: string;
  readonly description: string;
  readonly kind: 'list' | 'query';
  /** A list's entities (a query's depend on the date). */
  readonly count: number | null;
  /** A query in words. */
  readonly words: string | null;
  readonly version: number;
}

function rowIn(svc: WikiService, slug: string, uid: string): CollectionRow {
  const w = svc.wiki(slug);
  const r = collectionRow(svc.store, uid);
  if (r.wiki_id !== w.id || r.deleted) throw new WikiError('NOT_FOUND', `No collection ${uid}.`);
  return r;
}

const nameOf = (svc: WikiService, uid: string) => {
  try {
    return svc.store.follow(svc.store.entity(uid)).display_name;
  } catch {
    return uid;
  }
};

/** A saved query said in words: "Characters · race Human · member of Mehraniye · names with “Tal” · no stubs". */
export function queryWords(svc: WikiService, slug: string, q: CollectionQuery): string {
  const w = svc.wiki(slug);
  const parts: string[] = [];
  parts.push(q.type ? (svc.store.typeDef(w.id, q.type)?.label ?? q.type) : 'Every type');
  if (q.species) parts.push(`race ${q.species}`);
  if (q.culture) parts.push(`cultural belonging ${q.culture}`);
  if (q.lifeState) parts.push(`life state ${q.lifeState}`);
  if (q.memberOf) parts.push(`member of ${nameOf(svc, q.memberOf)}`);
  if (q.text) parts.push(`names with “${q.text}”`);
  if (q.hideStubs) parts.push('no stubs');
  return parts.join(' · ');
}

function summaryOf(svc: WikiService, slug: string, r: CollectionRow): CollectionSummary {
  const s = stateOf(r);
  return {
    uid: r.uid,
    title: s.title,
    description: s.description,
    kind: s.kind,
    count: s.kind === 'list' ? s.items.length : null,
    words: s.query ? queryWords(svc, slug, s.query) : null,
    version: r.version,
  };
}

/** The wiki's collections, by title. */
export function listCollections(svc: WikiService, slug: string): { collections: CollectionSummary[] } {
  const w = svc.wiki(slug);
  const rows = svc.db
    .prepare<[number], CollectionRow>(
      'SELECT * FROM collections WHERE wiki_id = ? AND deleted = 0 ORDER BY title COLLATE NOCASE, id',
    )
    .all(w.id);
  return { collections: rows.map((r) => summaryOf(svc, slug, r)) };
}

export type CollectionMember = ReturnType<typeof headerAt> & {
  /** The owner's note (a list's). */
  readonly note?: string;
  /** The uid the list holds, when the entity was merged into this one since. */
  readonly listed?: string;
};

/** One collection, with a page of its entities as of the date. */
export function readCollection(
  svc: WikiService,
  slug: string,
  uid: string,
  date: ReaderDate,
  o: { offset?: number; limit?: number } = {},
) {
  const r = rowIn(svc, slug, uid);
  const s = stateOf(r);
  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(COLLECTION_PAGE, Math.max(1, o.limit ?? COLLECTION_PAGE));
  let total: number;
  let members: CollectionMember[];
  /** A list's entries whose entity is no longer in the wiki (deleted, not merged). */
  let gone: { entity: string; note?: string }[] = [];
  if (s.kind === 'list') {
    const live: { entity: string; note?: string; uid: string }[] = [];
    for (const i of s.items) {
      try {
        const e = svc.store.follow(svc.store.entity(i.entity));
        if (e.deleted) gone.push(i);
        else live.push({ ...i, uid: e.uid });
      } catch {
        gone.push(i);
      }
    }
    total = live.length;
    members = live.slice(offset, offset + limit).map((i) => ({
      ...headerAt(svc, slug, i.uid, date),
      ...(i.note ? { note: i.note } : {}),
      ...(i.uid !== i.entity ? { listed: i.entity } : {}),
    }));
  } else {
    // The saved filters, those it has (never one given as undefined).
    const q = Object.fromEntries(
      Object.entries(s.query ?? {}).filter(([, v]) => v !== undefined),
    ) as BrowseFilter;
    const b = browse(svc, slug, date, { ...q, offset, limit });
    total = b.total;
    members = b.entities.map((e) => headerAt(svc, slug, e.uid, date));
    gone = [];
  }
  return {
    ...summaryOf(svc, slug, r),
    date,
    query: s.query,
    /** A list's entries in order (uids and notes), for reordering and notes. */
    items: s.kind === 'list' ? s.items : [],
    total,
    offset,
    members,
    gone,
  };
}

/** The collections an entity is listed in, and the lists it could be added to. */
export function collectionsOf(svc: WikiService, slug: string, entity: string) {
  const w = svc.wiki(slug);
  const e = svc.store.follow(svc.store.entity(entity));
  const lists = svc.db
    .prepare<[number], CollectionRow>(
      "SELECT * FROM collections WHERE wiki_id = ? AND deleted = 0 AND kind = 'list' ORDER BY title COLLATE NOCASE, id",
    )
    .all(w.id)
    .map((r) => ({ r, s: stateOf(r) }));
  return {
    entity: e.uid,
    lists: lists.map(({ r, s }) => ({
      uid: r.uid,
      title: s.title,
      version: r.version,
      count: s.items.length,
      has: s.items.some((i) => i.entity === e.uid),
    })),
  };
}

// ---------------------------------------------------------------------------------------------- the owner's

export const makeCollectionSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(2000).optional(),
    list: z.array(collectionItemSchema).max(LIST_MAX).optional(),
    query: collectionQuerySchema.optional(),
  })
  .strict()
  .refine((o) => (o.list === undefined) !== (o.query === undefined), {
    message: 'a collection is a list or a query: give one of them',
  });

export const changeCollectionSchema = z
  .object({
    collection: z.string().min(1),
    version: z.number().int().positive(),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    list: z.array(collectionItemSchema).max(LIST_MAX).optional(),
    query: collectionQuerySchema.optional(),
  })
  .strict()
  .refine((o) => o.list === undefined || o.query === undefined, {
    message: 'a collection is a list or a query, not both',
  });

export const addToCollectionSchema = z
  .object({
    collection: z.string().min(1),
    entity: z.string().min(1),
    note: z.string().max(500).optional(),
  })
  .strict();

export const deleteCollectionSchema = z
  .object({ collection: z.string().min(1), version: z.number().int().positive() })
  .strict();

export interface CollectionResult {
  readonly revision: string;
  readonly collection: CollectionSummary | null;
  readonly message: string;
}

const done = (
  svc: WikiService,
  slug: string,
  revision: string,
  uid: string,
  message: string,
): CollectionResult => {
  const r = collectionRow(svc.store, uid);
  return { revision, collection: r.deleted ? null : summaryOf(svc, slug, r), message };
};

/** Makes a collection: one revision by the owner. */
export function makeCollection(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof makeCollectionSchema>,
): CollectionResult {
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'create_collection',
        ref: '$c',
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.list ? { list: input.list } : {}),
        ...(input.query ? { query: input.query } : {}),
      },
    ],
    {},
    `Made the collection “${input.title}”`,
  );
  const uid = r.refs.$c!;
  return done(svc, slug, r.revision, uid, `Made “${input.title}”. It is on Wiki review, with Revert.`);
}

/** Changes a collection's title, description, list or query: one revision by the owner. */
export function changeCollection(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof changeCollectionSchema>,
): CollectionResult {
  const row = rowIn(svc, slug, input.collection);
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'change_collection',
        collection: row.uid,
        version: input.version,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.list !== undefined ? { list: input.list } : {}),
        ...(input.query !== undefined ? { query: input.query } : {}),
      },
    ],
    {},
    `Changed the collection “${input.title ?? row.title}”`,
  );
  return done(svc, slug, r.revision, row.uid, 'Saved. It is on Wiki review, with Revert.');
}

/** Adds an entity to the end of a list (said, and nothing written, when it is there already). */
export function addToCollection(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof addToCollectionSchema>,
): CollectionResult | { already: true; message: string } {
  const row = rowIn(svc, slug, input.collection);
  const s = stateOf(row);
  if (s.kind !== 'list')
    throw new WikiError('INVALID', `“${s.title}” is a saved query: its entities are those its filters find.`);
  const e = svc.store.follow(svc.store.entity(svc.resolveMention(slug, input.entity)));
  if (s.items.some((i) => i.entity === e.uid))
    return { already: true, message: `${e.display_name} is already in “${s.title}”.` };
  const note = input.note?.trim();
  const r = applyOwner(
    svc,
    slug,
    [
      {
        op: 'change_collection',
        collection: row.uid,
        version: row.version,
        list: [...s.items, { entity: e.uid, ...(note ? { note } : {}) }],
      },
    ],
    {},
    `Added ${e.display_name} to the collection “${s.title}”`,
  );
  return done(svc, slug, r.revision, row.uid, `Added to “${s.title}”.`);
}

/** Deletes a collection: one revision by the owner (Revert puts it back). */
export function deleteCollection(
  svc: WikiService,
  slug: string,
  input: z.infer<typeof deleteCollectionSchema>,
): CollectionResult {
  const row = rowIn(svc, slug, input.collection);
  const r = applyOwner(
    svc,
    slug,
    [{ op: 'delete_collection', collection: row.uid, version: input.version }],
    {},
    `Deleted the collection “${row.title}”`,
  );
  return done(svc, slug, r.revision, row.uid, `Deleted “${row.title}”. Revert on Wiki review puts it back.`);
}
