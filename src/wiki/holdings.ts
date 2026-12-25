/**
 * WRITE-2: what sits on a page. One list, read by everything that takes a page away: deleting an entity (what it
 * removes with the page, and what refers to it and so holds it up), a revert that would remove a page its revision made
 * (what later work put on it, which keeps it), and the live integrity check (nothing live on a deleted page).
 */
import type Database from 'better-sqlite3';
import { OPEN_QUESTION } from './question-state.js';
import { hasWikiTable, rulingStands } from './store.js';

export interface LinkHolding {
  readonly from_entity: number;
  readonly rel: string;
  readonly to_entity: number | null;
  readonly to_document: number | null;
}

/** Everything live on one entity, by kind. */
export interface PageHoldings {
  /** Its own facts (it is their subject). */
  readonly facts: readonly number[];
  /** Its documents, its description among them. */
  readonly documents: readonly { readonly id: number; readonly kind: string; readonly name: string }[];
  /** A person's lives. */
  readonly lives: readonly number[];
  /** Passages and other entities' facts that refer to it (mentions, values, anchors), not its own facts. */
  readonly refs: readonly {
    readonly from_kind: 'block' | 'fact';
    readonly from_id: number;
    readonly rel: string;
  }[];
  /** Other entities' facts whose value is it. */
  readonly naming: readonly number[];
  /** Open questions naming it. */
  readonly questions: readonly {
    readonly id: number;
    readonly uid: string;
    readonly created_rev: number | null;
    readonly kind: string;
    /** A revert's question: the revision it was reverting. */
    readonly reverting: string | null;
  }[];
  /** Its open unresolved points. */
  readonly points: readonly {
    readonly id: number;
    readonly uid: string;
    readonly created_rev: number | null;
  }[];
  readonly tags: readonly string[];
  /** Typed links from it, and to it from other entities. */
  readonly linksFrom: readonly LinkHolding[];
  readonly linksTo: readonly LinkHolding[];
  /** The lists (collections) it is an entry of. */
  readonly lists: readonly { readonly id: number; readonly uid: string; readonly title: string }[];
  /** Rulings whose scope names it (WRITE-4: standing ones; a withdrawn ruling holds nothing up). */
  readonly rulings: readonly {
    readonly id: number;
    readonly uid: string;
    readonly created_rev: number | null;
  }[];
}

/** What sits on the entity `id` now. */
export function pageHoldings(db: Database.Database, id: number): PageHoldings {
  const ids = (sql: string, ...p: number[]) =>
    db
      .prepare<number[], { id: number }>(sql)
      .all(...p)
      .map((r) => r.id);
  const uid = db
    .prepare<[number], { uid: string; wiki_id: number }>('SELECT uid, wiki_id FROM entities WHERE id = ?')
    .get(id);
  return {
    facts: ids('SELECT id FROM facts WHERE subject_id = ? AND deleted = 0 ORDER BY id', id),
    documents: db
      .prepare<[number], { id: number; kind: string; name: string }>(
        'SELECT id, kind, name FROM documents WHERE entity_id = ? AND deleted = 0 ORDER BY id',
      )
      .all(id),
    lives: ids('SELECT id FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal, id', id),
    refs: db
      .prepare<[number, number], { from_kind: 'block' | 'fact'; from_id: number; rel: string }>(
        `SELECT r.from_kind, r.from_id, r.rel FROM refs r WHERE r.to_kind = 'entity' AND r.to_id = ? AND NOT (r.from_kind = 'fact'
           AND EXISTS (SELECT 1 FROM facts f WHERE f.id = r.from_id AND f.subject_id = ?)) ORDER BY r.from_kind, r.from_id, r.rel`,
      )
      .all(id, id),
    naming: ids(
      "SELECT id FROM facts WHERE value_kind = 'entity' AND value_entity = ? AND deleted = 0 AND subject_id <> ? ORDER BY id",
      id,
      id,
    ),
    // Older schemas (the migration tests' databases) may lack the tables for some of these.
    questions: !hasWikiTable(db, 'question_withdrawals')
      ? []
      : db
          .prepare<
            [number],
            { id: number; uid: string; created_rev: number | null; kind: string; reverting: string | null }
          >(
            `SELECT DISTINCT q.id, q.uid, q.created_rev, q.kind, json_extract(q.details, '$.reverting') AS reverting
           FROM question_items i JOIN questions q ON q.id = i.question_id
          WHERE i.item_kind = 'entity' AND i.item_id = ? AND ${OPEN_QUESTION} ORDER BY q.id`,
          )
          .all(id),
    points: !hasWikiTable(db, 'points')
      ? []
      : db
          .prepare<[number], { id: number; uid: string; created_rev: number | null }>(
            "SELECT id, uid, created_rev FROM points WHERE entity_id = ? AND state = 'open' ORDER BY id",
          )
          .all(id),
    tags: db
      .prepare<[number], { tag: string }>('SELECT tag FROM tags WHERE entity_id = ? ORDER BY tag')
      .all(id)
      .map((r) => r.tag),
    linksFrom: db
      .prepare<[number], LinkHolding>(
        'SELECT from_entity, rel, to_entity, to_document FROM links WHERE from_entity = ? ORDER BY id',
      )
      .all(id),
    linksTo: db
      .prepare<[number, number], LinkHolding>(
        'SELECT from_entity, rel, to_entity, to_document FROM links WHERE to_entity = ? AND from_entity <> ? ORDER BY id',
      )
      .all(id, id),
    lists:
      uid && hasWikiTable(db, 'collections')
        ? db
            .prepare<[number, string, string], { id: number; uid: string; title: string }>(
              `SELECT c.id, c.uid, c.title FROM collections c WHERE c.wiki_id = ? AND c.deleted = 0 AND c.kind = 'list'
               AND c.items LIKE ? AND EXISTS (SELECT 1 FROM json_each(c.items) j WHERE json_extract(j.value, '$.entity') = ?)
             ORDER BY c.id`,
            )
            .all(uid.wiki_id, `%${uid.uid}%`, uid.uid)
        : [],
    rulings: db
      .prepare<[number], { id: number; uid: string; created_rev: number | null }>(
        `SELECT r.id, r.uid, r.created_rev FROM ruling_scope s JOIN rulings r ON r.id = s.ruling_id
          WHERE s.item_kind = 'entity' AND s.item_id = ? AND ${rulingStands(db)} ORDER BY r.id`,
      )
      .all(id),
  };
}

/**
 * What still sits on a page that is gone, in words: its documents, open questions, open points, tags, links and list
 * entries (a merged page's list entries are read through the merge, so they are not counted for one).
 */
export function strandedOn(h: PageHoldings, merged: boolean): string[] {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const out: string[] = [];
  if (h.documents.length)
    out.push(`${n(h.documents.length, 'document')} (${h.documents.map((d) => `“${d.name}”`).join(', ')})`);
  if (h.questions.length)
    out.push(`${n(h.questions.length, 'open question')} (${h.questions.map((q) => q.uid).join(', ')})`);
  if (h.points.length)
    out.push(`${n(h.points.length, 'open unresolved point')} (${h.points.map((p) => p.uid).join(', ')})`);
  if (h.tags.length) out.push(`${n(h.tags.length, 'tag')} (${h.tags.map((t) => `‘${t}’`).join(', ')})`);
  const links = h.linksFrom.length + h.linksTo.length;
  if (links) out.push(n(links, 'typed link'));
  if (!merged && h.lists.length)
    out.push(
      `${n(h.lists.length, 'list entry', 'list entries')} (${h.lists.map((l) => `“${l.title}”`).join(', ')})`,
    );
  return out;
}

/** The rows a revision's side effects inserted into `table`, each read by the columns its statement names. */
export function insertedBy(
  db: Database.Database,
  revisionId: number,
  table: 'tags' | 'links',
): Record<string, string | number | null>[] {
  const out: Record<string, string | number | null>[] = [];
  if (!hasWikiTable(db, 'side_effects')) return out;
  const into = new RegExp(`^INSERT(?: OR IGNORE)? INTO ${table}\\s*\\(([^)]*)\\)`);
  for (const r of db
    .prepare<[number, string], { do_stmt: string }>(
      'SELECT do_stmt FROM side_effects WHERE revision_id = ? AND do_stmt LIKE ? ORDER BY seq',
    )
    .all(revisionId, `%INTO ${table}%`)) {
    const s = JSON.parse(r.do_stmt) as { sql: string; params: (string | number | null)[] };
    const m = into.exec(s.sql.trim());
    if (!m) continue;
    const cols = m[1]!.split(',').map((c) => c.trim());
    out.push(Object.fromEntries(cols.map((c, i) => [c, s.params[i] ?? null])));
  }
  return out;
}

/** The entities a revision added to each list (by collection id), from its recorded collection changes. */
export function listEntriesAddedBy(db: Database.Database, revisionId: number): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  if (!hasWikiTable(db, 'collection_changes')) return out;
  const items = (s: string | null) =>
    new Set(s ? ((JSON.parse(s) as { items?: { entity: string }[] }).items ?? []).map((i) => i.entity) : []);
  for (const r of db
    .prepare<[number], { collection_id: number; before: string | null; after: string }>(
      'SELECT collection_id, before, after FROM collection_changes WHERE revision_id = ? ORDER BY seq',
    )
    .all(revisionId)) {
    const before = items(r.before);
    const set = out.get(r.collection_id) ?? new Set<string>();
    for (const e of items(r.after)) if (!before.has(e)) set.add(e);
    out.set(r.collection_id, set);
  }
  return out;
}
