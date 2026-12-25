/**
 * W4c.3 (ADR 0124): collections as wiki data (design topic 4 C), at the store's level: the operations' shapes, a
 * collection's whole state, and writing it as a revision's change. The reader's and the owner's side are in
 * `collections.ts`.
 *
 * A collection is the owner's: a title, a description, and either a fixed list (entities in the owner's order, each with
 * an optional note) or a saved query over Browse's filters, read as of the reader's date. Making, changing and deleting
 * one are revisions: each change keeps the collection's whole state before and after (`collection_changes`), so a revert
 * puts back exactly what was there, and refuses, naming the later revision, when the collection changed again since.
 * Collections are not canon: no canon check runs on them.
 */
import * as z from 'zod';
import { canonical, WikiError, type WikiStore } from './store.js';

/** A list's entry: an entity (uid, or `$ref` in a revision) and the owner's optional note. */
export const collectionItemSchema = z
  .object({ entity: z.string().min(1), note: z.string().max(500).optional() })
  .strict();

/** A saved query: Browse's filters (and words, matched against every name an entity has had). */
export const collectionQuerySchema = z
  .object({
    type: z.string().min(1).max(60).optional(),
    species: z.string().min(1).max(200).optional(),
    culture: z.string().min(1).max(200).optional(),
    lifeState: z.string().min(1).max(200).optional(),
    /** An entity (a polity, an institution) its members belong to at the date. */
    memberOf: z.string().min(1).optional(),
    hideStubs: z.boolean().optional(),
    /** Words in a name (any it has had). */
    text: z.string().min(1).max(200).optional(),
  })
  .strict();
export type CollectionQuery = z.infer<typeof collectionQuerySchema>;

/** A collection's whole state, as each change keeps it. */
export interface CollectionState {
  readonly title: string;
  readonly description: string;
  readonly kind: 'list' | 'query';
  readonly items: readonly { entity: string; note?: string }[];
  readonly query: CollectionQuery | null;
  readonly deleted: boolean;
}

export interface CollectionRow {
  id: number;
  uid: string;
  wiki_id: number;
  title: string;
  description: string;
  kind: 'list' | 'query';
  items: string;
  query: string | null;
  version: number;
  deleted: number;
  created_rev: number | null;
  updated_rev: number | null;
  created_at: number;
  updated_at: number;
}

/** The most entries a list holds. */
export const LIST_MAX = 1_000;

export function collectionRow(store: WikiStore, uid: string): CollectionRow {
  const r = store.db.prepare<[string], CollectionRow>('SELECT * FROM collections WHERE uid = ?').get(uid);
  if (!r) throw new WikiError('NOT_FOUND', `No collection ${uid}.`);
  return r;
}

export function stateOf(r: CollectionRow): CollectionState {
  return {
    title: r.title,
    description: r.description,
    kind: r.kind,
    items: JSON.parse(r.items) as CollectionState['items'],
    query: r.query ? (JSON.parse(r.query) as CollectionQuery) : null,
    deleted: r.deleted === 1,
  };
}

/** A query with its empty filters left out (so two that mean the same are stored the same). */
export function cleanQuery(q: CollectionQuery): CollectionQuery {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'string' && !v.trim()) continue;
    out[k] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

/** Checks a state before it is written: a title, a list's entities once each, a query's own shape. */
function checkState(s: CollectionState): void {
  if (!s.title.trim()) throw new WikiError('INVALID', 'A collection needs a title.');
  if (s.kind === 'list') {
    if (s.items.length > LIST_MAX)
      throw new WikiError('INVALID', `A list holds at most ${LIST_MAX} entities.`);
    const seen = new Set<string>();
    for (const i of s.items) {
      if (seen.has(i.entity))
        throw new WikiError('INVALID', `${i.entity} is in the list twice: an entity is listed once.`);
      seen.add(i.entity);
    }
  } else if (!s.query) throw new WikiError('INVALID', 'A saved query needs its filters.');
}

/**
 * Writes a collection's state as a change of revision `rev` (a new collection when `id` is null), keeping its state
 * before and after. Returns the collection's id.
 */
export function writeCollection(
  store: WikiStore,
  wikiId: number,
  rev: number,
  id: number | null,
  s: CollectionState,
  uid?: string,
): number {
  if (!s.deleted) checkState(s);
  const now = store.now();
  const db = store.db;
  let before: CollectionState | null = null;
  if (id === null) {
    uid ??= store.uid('co');
    id = Number(
      db
        .prepare(
          `INSERT INTO collections (uid, wiki_id, title, description, kind, items, query, version, deleted, created_rev,
             updated_rev, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        )
        .run(
          uid,
          wikiId,
          s.title.trim(),
          s.description,
          s.kind,
          JSON.stringify(s.items),
          s.query ? JSON.stringify(s.query) : null,
          s.deleted ? 1 : 0,
          rev,
          rev,
          now,
          now,
        ).lastInsertRowid,
    );
  } else {
    const row = db.prepare<[number], CollectionRow>('SELECT * FROM collections WHERE id = ?').get(id)!;
    uid = row.uid;
    before = stateOf(row);
    db.prepare(
      `UPDATE collections SET title = ?, description = ?, kind = ?, items = ?, query = ?, deleted = ?,
         version = version + 1, updated_rev = ?, updated_at = ? WHERE id = ?`,
    ).run(
      s.title.trim(),
      s.description,
      s.kind,
      JSON.stringify(s.items),
      s.query ? JSON.stringify(s.query) : null,
      s.deleted ? 1 : 0,
      rev,
      now,
      id,
    );
  }
  store.scope?.add('collections', uid);
  const seq =
    (db
      .prepare<[number], { n: number | null }>(
        'SELECT MAX(seq) AS n FROM collection_changes WHERE revision_id = ?',
      )
      .get(rev)?.n ?? 0) + 1;
  db.prepare(
    'INSERT INTO collection_changes (revision_id, seq, collection_id, before, after) VALUES (?, ?, ?, ?, ?)',
  ).run(
    rev,
    seq,
    id,
    before ? JSON.stringify(before) : null,
    JSON.stringify({ ...s, title: s.title.trim() }),
  );
  return id;
}

/**
 * Undoes what revision `target` did to collections, as changes of revision `rev` (so a revert of the revert does it
 * again): each collection goes back to its state before, last change first. A collection changed again since is not
 * overwritten: the revert is refused, naming the later revision.
 */
export function revertCollections(store: WikiStore, rev: number, target: number): string[] {
  const db = store.db;
  const rows = db
    .prepare<[number], { seq: number; collection_id: number; before: string | null; after: string }>(
      'SELECT seq, collection_id, before, after FROM collection_changes WHERE revision_id = ? ORDER BY seq DESC',
    )
    .all(target);
  const restored: string[] = [];
  // Per collection: its state after the target's last change to it, and before its first.
  const per = new Map<number, { before: CollectionState | null; after: CollectionState }>();
  for (const r of rows) {
    const cur = per.get(r.collection_id);
    const before = r.before ? (JSON.parse(r.before) as CollectionState) : null;
    if (cur) cur.before = before;
    else per.set(r.collection_id, { before, after: JSON.parse(r.after) as CollectionState });
  }
  for (const [id, c] of per) {
    const row = db.prepare<[number], CollectionRow>('SELECT * FROM collections WHERE id = ?').get(id)!;
    if (canonical(stateOf(row)) !== canonical(c.after)) {
      const later = db
        .prepare<[number, number], { uid: string }>(
          `SELECT DISTINCT r.uid FROM collection_changes c JOIN revisions r ON r.id = c.revision_id
            WHERE c.collection_id = ? AND r.application_seq > (SELECT application_seq FROM revisions WHERE id=?) AND r.state IN ('applied', 'verified')
            ORDER BY r.application_seq DESC LIMIT 5`,
        )
        .all(id, target)
        .map((r) => r.uid);
      throw new WikiError(
        'CONFLICT',
        `The collection “${row.title}” has changed since${later.length ? ` (${later.join(', ')})` : ''}: revert ${later.length === 1 ? 'that' : 'those'} first, or together with this one.`,
        { collection: row.uid, later },
      );
    }
    writeCollection(store, row.wiki_id, rev, id, c.before ?? { ...c.after, deleted: true });
    restored.push(row.uid);
  }
  return restored;
}

/**
 * TOOL-9 (brief #342): what changed in a collection since the version an agent read, so a change sent on that version
 * can be refused showing it: the revisions since (newest last, at most 10 named) and, for a list, the entities put in
 * and taken out since. Each version step is one kept change, so the last `now - version` changes are those since; the
 * state the agent read is the first one's `before`.
 */
export function collectionChangedSince(store: WikiStore, row: CollectionRow, version: number) {
  const steps = Math.max(0, row.version - version);
  const rows = steps
    ? store.db
        .prepare<[number, number], { uid: string; summary: string; before: string | null }>(
          `SELECT r.uid, r.summary, c.before FROM collection_changes c JOIN revisions r ON r.id = c.revision_id
            WHERE c.collection_id = ? ORDER BY COALESCE(r.application_seq, r.id) DESC, c.seq DESC LIMIT ?`,
        )
        .all(row.id, steps)
        .reverse()
    : [];
  const was = rows[0]?.before ? (JSON.parse(rows[0].before) as CollectionState) : null;
  const now = stateOf(row);
  const ids = (x: CollectionState | null) => new Set((x?.items ?? []).map((i) => i.entity));
  const before = ids(was);
  const after = ids(now);
  const revisions = [...new Map(rows.map((r) => [r.uid, r.summary])).entries()];
  const named = (uids: string[]) =>
    uids.map((entity) => {
      try {
        return { entity, name: store.entity(entity).display_name };
      } catch {
        return { entity };
      }
    });
  return {
    read: version,
    now: row.version,
    revisions: revisions.slice(-10).map(([revision, summary]) => ({ revision, summary })),
    ...(was && now.kind === 'list'
      ? {
          addedSince: named([...after].filter((e) => !before.has(e))),
          removedSince: named([...before].filter((e) => !after.has(e))),
        }
      : {}),
    ...(was && was.title !== now.title ? { titleWas: was.title } : {}),
    ...(was && was.kind !== now.kind ? { kindWas: was.kind } : {}),
  };
}

/**
 * What a revision did to collections, in words for Review (collections keep no `changes` rows): made, deleted, brought
 * back, renamed, described, entities added or taken out, reordered, notes, a query changed.
 */
export function collectionChangeWords(
  store: WikiStore,
  revisionId: number,
  name: (uid: string) => string,
): string[] {
  const rows = store.db
    .prepare<[number], { before: string | null; after: string }>(
      'SELECT before, after FROM collection_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(revisionId);
  const out: string[] = [];
  const names = (uids: readonly string[]) =>
    uids.length > 3
      ? `${uids.slice(0, 3).map(name).join(', ')} and ${uids.length - 3} more`
      : uids.map(name).join(', ');
  for (const r of rows) {
    const a = JSON.parse(r.after) as CollectionState;
    const b = r.before ? (JSON.parse(r.before) as CollectionState) : null;
    const t = `the collection “${a.title}”`;
    if (!b) {
      out.push(`makes ${t}, ${a.kind === 'list' ? `a list of ${a.items.length}` : 'a saved query'}`);
      continue;
    }
    if (a.deleted && !b.deleted) {
      out.push(`deletes ${t}`);
      continue;
    }
    if (!a.deleted && b.deleted) {
      out.push(`brings back ${t}`);
      continue;
    }
    const parts: string[] = [];
    if (a.title !== b.title) parts.push(`renamed from “${b.title}”`);
    if (a.description !== b.description) parts.push('its description changed');
    if (a.kind !== b.kind) parts.push(a.kind === 'list' ? 'now a list' : 'now a saved query');
    if (a.kind === 'list' && b.kind === 'list') {
      const was = b.items.map((i) => i.entity);
      const is = a.items.map((i) => i.entity);
      const added = is.filter((u) => !was.includes(u));
      const taken = was.filter((u) => !is.includes(u));
      if (added.length) parts.push(`adds ${names(added)}`);
      if (taken.length) parts.push(`takes out ${names(taken)}`);
      const kept = is.filter((u) => was.includes(u));
      if (kept.join() !== was.filter((u) => is.includes(u)).join()) parts.push('reordered');
      const noteOf = (s: CollectionState, u: string) => s.items.find((i) => i.entity === u)?.note ?? '';
      const noted = kept.filter((u) => noteOf(a, u) !== noteOf(b, u));
      if (noted.length) parts.push(`notes on ${names(noted)}`);
    }
    if (a.kind === 'query' && canonical(a.query) !== canonical(b.query)) parts.push('its query changed');
    out.push(`changes ${t}${parts.length ? `: ${parts.join('; ')}` : ''}`);
  }
  return out;
}
