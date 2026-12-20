/**
 * W4c.5 (ADR 0126): Review for the wiki. Every change to the wiki is a revision; Review lists them newest first with who
 * made them (an agent's connection and profile, the nightly sweep, the owner, the import), the tool, the summary and
 * the entities touched; each opens to its changes (prose as a word-level diff, facts as sentences); the owner marks them
 * reviewed (one, a group, or the whole filtered set, confirmed by its fingerprint), and reverts after a preview of what
 * goes back and what overlaps a later edit. The reviewed state is kept on the revision (migration 0016).
 *
 * Only applied (and verified) revisions are listed: a draft or an abandoned revision changed nothing.
 */
import { quietly, wikiChanged } from './events.js';
import { SCOPE_LIMIT } from './scope.js';
import { SET_WITHDRAWAL_REASON } from './question-state.js';
import { createHash } from 'node:crypto';
import { textChange, type TextChange } from './text-change.js';
import { markdownDiff, type MarkdownDiff } from './markdown-diff.js';
import { REVERTED_BY_SQL, type ApplyResult, type RevisionRow } from './revisions.js';
import type { WikiService } from './service.js';
import {
  WikiError,
  type BlockState,
  type DocumentState,
  type FactState,
  type ItemKind,
  type ItemState,
} from './store.js';
import { collapseChanges, describeChange, type Sayer } from './wording.js';
import { collectionChangeWords } from './collection-store.js';
import { mapChangeWords } from './maps/model.js';
import { timelineChangeWords } from './timeline-store.js';
import { typeChangeWords } from './type-changes.js';
import type { DateSpec } from './dates.js';

export type ReviewState = 'unreviewed' | 'reviewed' | 'all';

export interface ReviewFilter {
  readonly state?: ReviewState;
  /** An author's key, as `facets.authors` gives it (`sweep` for the nightly sweep). */
  readonly author?: string;
  /** An entity (uid or any name): revisions that touched it or one of its lives. */
  readonly entity?: string;
}

/** Who made a revision, as Review groups and filters by it. */
export interface ReviewWho {
  /** The filter's key: the author as recorded, or `sweep` for the nightly sweep. */
  readonly key: string;
  /** The connection (Claude, ChatGPT…), "You", "The import" or "The nightly sweep": Review groups by it. */
  readonly connection: string;
  readonly profile: string | null;
  /** How the owner reads it: "Claude (writer)", "you", "the import", "the nightly sweep (Claude, nightly)". */
  readonly label: string;
}

export interface ReviewItem {
  readonly revision: string;
  readonly summary: string;
  readonly state: string;
  readonly housekeeping: boolean;
  readonly author: string;
  readonly who: ReviewWho;
  readonly tool: string | null;
  readonly workstream: { readonly uid: string; readonly title: string } | null;
  readonly entities: readonly { readonly uid: string; readonly name: string }[];
  readonly moreEntities: number;
  readonly reverts: string | null;
  readonly revertsTogether?: readonly string[];
  readonly revertedBy: readonly string[];
  readonly reviewed: { readonly at: number; readonly via: string } | null;
  readonly appliedAt: number | null;
  readonly createdAt: number;
  readonly canRevert: boolean;
  readonly openFindings: number;
}

export interface ReviewList {
  readonly total: number;
  readonly offset: number;
  readonly counts: {
    /** Every unreviewed revision of the wiki. */
    readonly unreviewed: number;
    /** The revisions the filter lists. */
    readonly matching: number;
    /** The unreviewed ones the filter (but for its state) lists: what "Mark all reviewed" marks. */
    readonly unreviewedMatching: number;
  };
  /** The set "Mark all reviewed" marks, as one fingerprint: a changed set under the same count is refused. */
  readonly markAll: { readonly count: number; readonly fingerprint: string };
  readonly facets: { readonly authors: readonly (ReviewWho & { readonly count: number })[] };
  readonly entity: { readonly uid: string; readonly name: string } | null;
  readonly items: readonly ReviewItem[];
}

const OWNER = 'owner';
const IMPORTER = 'importer';
const SWEEP = 'sweep';

/** Who made it, in Review's words. */
export function whoOf(author: string, sweep: boolean): ReviewWho {
  const m = /^mcp:(.+)\/([^/]+)$/.exec(author);
  const agent = m ? { connection: m[1]!, profile: m[2]! } : null;
  if (sweep)
    return {
      key: SWEEP,
      connection: 'The nightly sweep',
      profile: agent?.profile ?? null,
      label: `the nightly sweep${agent ? ` (${agent.connection}, ${agent.profile})` : ''}`,
    };
  if (author === OWNER) return { key: author, connection: 'You', profile: null, label: 'you' };
  if (author === IMPORTER)
    return { key: author, connection: 'The import', profile: null, label: 'the import' };
  if (agent)
    return {
      key: author,
      connection: agent.connection,
      profile: agent.profile,
      label: `${agent.connection} (${agent.profile})`,
    };
  const bare = author.replace(/^mcp:?/, '') || 'an agent';
  return { key: author, connection: bare, profile: null, label: bare };
}

interface Where {
  readonly sql: string;
  readonly args: (string | number)[];
}

/** The entity a filter names, with its lives: the ids a revision may have touched it by. */
function entityIds(
  svc: WikiService,
  slug: string,
  ref: string,
): { uid: string; name: string; ids: number[] } {
  const uid = svc.resolveMention(slug, ref);
  const e = svc.store.entity(uid);
  const ids = svc.db
    .prepare<[number, number], { id: number }>('SELECT id FROM entities WHERE id = ? OR person_id = ?')
    .all(e.id, e.id)
    .map((r) => r.id);
  return { uid: e.uid, name: e.display_name, ids };
}

/** The revisions that touched any of `ids` (an entity, its facts, its documents, their passages). */
function touchingSql(ids: readonly number[]): Where {
  const list = ids.map(() => '?').join(', ');
  return {
    sql: `r.id IN (
      SELECT c.revision_id FROM changes c WHERE c.item_kind = 'entity' AND c.item_id IN (${list})
      UNION SELECT s.revision_id FROM side_effects s WHERE json_extract(s.do_stmt,'$.tagChange') IS NOT NULL
        AND json_extract(s.do_stmt,'$.params[1]') IN (${list})
      UNION SELECT c.revision_id FROM changes c JOIN facts f ON f.id = c.item_id
        WHERE c.item_kind = 'fact' AND f.subject_id IN (${list})
      UNION SELECT c.revision_id FROM changes c JOIN documents d ON d.id = c.item_id
        WHERE c.item_kind = 'document' AND d.entity_id IN (${list})
      UNION SELECT c.revision_id FROM changes c JOIN blocks b ON b.id = c.item_id JOIN documents d ON d.id = b.document_id
        WHERE c.item_kind = 'block' AND d.entity_id IN (${list}))`,
    args: [...ids, ...ids, ...ids, ...ids, ...ids],
  };
}

function filterSql(
  svc: WikiService,
  slug: string,
  wikiId: number,
  f: ReviewFilter,
  o: { state: boolean; author: boolean },
): { where: Where; entity: { uid: string; name: string } | null } {
  const parts = ['r.wiki_id = ?', "r.state IN ('applied', 'verified')"];
  const args: (string | number)[] = [wikiId];
  const state = f.state ?? 'unreviewed';
  if (o.state && state === 'unreviewed') parts.push('r.reviewed_at IS NULL');
  if (o.state && state === 'reviewed') parts.push('r.reviewed_at IS NOT NULL');
  if (o.author && f.author) {
    if (f.author === SWEEP) parts.push('r.sweep = 1');
    else {
      parts.push('r.author = ? AND r.sweep = 0');
      args.push(f.author);
    }
  }
  let entity: { uid: string; name: string } | null = null;
  if (f.entity) {
    const e = entityIds(svc, slug, f.entity);
    entity = { uid: e.uid, name: e.name };
    const t = touchingSql(e.ids);
    parts.push(t.sql);
    args.push(...t.args);
  }
  return { where: { sql: parts.join(' AND '), args }, entity };
}

type Row = RevisionRow & { ws_uid: string | null; ws_title: string | null };

/** The fingerprint of a set of revisions (their uids, in order). */
export function fingerprintOf(uids: readonly string[]): string {
  return createHash('sha256').update(uids.join('\n')).digest('hex').slice(0, 32);
}

/** Entities touched, counting each life as its person. Review shows the first eight. Workstreams show all. */
export function touchedEntities(
  svc: WikiService,
  target: number | { workstreamId: number; wikiId: number },
): { entities: { uid: string; name: string }[]; more: number } {
  // For the first arm SQLite otherwise scans all entity changes per
  // visible revision to order the UNION. Start with this revision's index.
  const single = typeof target === 'number';
  const where = single ? '= ?' : 'IN (SELECT id FROM revisions WHERE workstream_id=? AND wiki_id=?)';
  const args = single ? [target] : [target.workstreamId, target.wikiId];
  const rows = svc.db
    .prepare<number[], { uid: string; name: string }>(
      `WITH ids(eid) AS (
         SELECT c.item_id FROM changes c INDEXED BY changes_revision WHERE c.revision_id ${where} AND c.item_kind = 'entity'
         UNION SELECT json_extract(s.do_stmt,'$.params[1]') FROM side_effects s WHERE s.revision_id ${where} AND json_extract(s.do_stmt,'$.tagChange') IS NOT NULL
         UNION SELECT f.subject_id FROM changes c JOIN facts f ON f.id = c.item_id
           WHERE c.revision_id ${where} AND c.item_kind = 'fact'
         UNION SELECT d.entity_id FROM changes c JOIN documents d ON d.id = c.item_id
           WHERE c.revision_id ${where} AND c.item_kind = 'document' AND d.entity_id IS NOT NULL
         UNION SELECT d.entity_id FROM changes c JOIN blocks b ON b.id = c.item_id JOIN documents d ON d.id = b.document_id
           WHERE c.revision_id ${where} AND c.item_kind = 'block' AND d.entity_id IS NOT NULL
       )
       SELECT DISTINCT e.uid, e.display_name AS name FROM ids
         JOIN entities x ON x.id = ids.eid
         JOIN entities e ON e.id = COALESCE(x.person_id, x.id)
       ORDER BY e.display_name LIMIT ?`,
    )
    .all(...args, ...args, ...args, ...args, ...args, single ? 201 : -1);
  const max = single ? 8 : rows.length;
  return { entities: rows.slice(0, max), more: Math.max(0, rows.length - max) };
}

/** The dashboard badge needs neither the list nor its mark-all fingerprint. */
export function unreviewedCount(svc: WikiService, wikiId: number): number {
  return svc.db
    .prepare<[number], { n: number }>(
      "SELECT COUNT(*) AS n FROM revisions WHERE wiki_id = ? AND state IN ('applied', 'verified') AND reviewed_at IS NULL",
    )
    .get(wikiId)!.n;
}

/** Review's list: the filtered revisions, newest first, with the counts, the authors and the set "Mark all" marks. */
export function reviewList(
  svc: WikiService,
  slug: string,
  f: ReviewFilter = {},
  o: { offset?: number; limit?: number } = {},
): ReviewList {
  const w = svc.wiki(slug);
  const offset = Math.max(0, o.offset ?? 0);
  const limit = Math.min(Math.max(1, o.limit ?? 50), 200);
  const db = svc.db;
  const full = filterSql(svc, slug, w.id, f, { state: true, author: true });
  const count = (where: Where) =>
    db
      .prepare<(string | number)[], { n: number }>(`SELECT COUNT(*) AS n FROM revisions r WHERE ${where.sql}`)
      .get(...where.args)!.n;
  const unreviewedOnly = !f.state || f.state === 'unreviewed';
  const rows = db
    .prepare<(string | number)[], Row>(
      `SELECT r.*, ws.uid AS ws_uid, ws.title AS ws_title FROM revisions r
         LEFT JOIN workstreams ws ON ws.id = r.workstream_id
       WHERE ${full.where.sql} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...full.where.args, limit, offset);
  // "Mark all reviewed": the unreviewed revisions the filter lists, whatever state it shows.
  const open = filterSql(svc, slug, w.id, { ...f, state: 'unreviewed' }, { state: true, author: true });
  const openUids = db
    .prepare<(string | number)[], { uid: string }>(
      `SELECT r.uid FROM revisions r WHERE ${open.where.sql} ORDER BY r.id DESC`,
    )
    .all(...open.where.args)
    .map((r) => r.uid);
  const total = unreviewedOnly ? openUids.length : count(full.where);
  const unreviewed = !f.author && !f.entity ? openUids.length : unreviewedCount(svc, w.id);
  // The authors to filter by: those of the revisions the state (and entity) shows.
  const facetWhere = filterSql(svc, slug, w.id, f, { state: true, author: false }).where;
  const authors = db
    .prepare<(string | number)[], { author: string; sweep: number; n: number }>(
      `SELECT CASE WHEN r.sweep = 1 THEN '' ELSE r.author END AS author, MAX(r.sweep) AS sweep, COUNT(*) AS n
         FROM revisions r WHERE ${facetWhere.sql}
         GROUP BY CASE WHEN r.sweep = 1 THEN '' ELSE r.author END ORDER BY n DESC`,
    )
    .all(...facetWhere.args)
    .map((a) => {
      const sweepAuthor =
        a.sweep === 1
          ? (db
              .prepare<[number], { author: string }>(
                'SELECT author FROM revisions WHERE wiki_id = ? AND sweep = 1 ORDER BY id DESC LIMIT 1',
              )
              .get(w.id)?.author ?? '')
          : a.author;
      return { ...whoOf(sweepAuthor, a.sweep === 1), count: a.n };
    });
  const revertedBy = db.prepare<[number, number], { uid: string }>(REVERTED_BY_SQL);
  const openFindings = db.prepare<[number], { n: number }>(
    "SELECT COUNT(*) AS n FROM findings WHERE revision_id = ? AND state = 'open'",
  );
  const uidOf = db.prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id = ?');
  const items = rows.map((r): ReviewItem => {
    const touched = touchedEntities(svc, r.id);
    const together = r.reverts !== null ? svc.revisions.targetsOf(r) : [];
    return {
      revision: r.uid,
      summary: r.summary,
      state: r.state,
      housekeeping: r.housekeeping === 1,
      author: r.author,
      who: whoOf(r.author, r.sweep === 1),
      tool: r.tool,
      workstream: r.ws_uid ? { uid: r.ws_uid, title: r.ws_title ?? r.ws_uid } : null,
      entities: touched.entities,
      moreEntities: touched.more,
      reverts: r.reverts !== null ? (uidOf.get(r.reverts)?.uid ?? null) : null,
      ...(together.length > 1
        ? { revertsTogether: together.map((id) => uidOf.get(id)?.uid ?? String(id)) }
        : {}),
      revertedBy: revertedBy.all(r.id, r.id).map((x) => x.uid),
      reviewed: r.reviewed_at !== null ? { at: r.reviewed_at, via: r.reviewed_via ?? 'marked' } : null,
      appliedAt: r.applied_at,
      createdAt: r.created_at,
      canRevert: r.state === 'applied' || r.state === 'verified',
      openFindings: openFindings.get(r.id)!.n,
    };
  });
  return {
    total,
    offset,
    counts: { unreviewed, matching: total, unreviewedMatching: openUids.length },
    markAll: { count: openUids.length, fingerprint: fingerprintOf(openUids) },
    facets: { authors },
    entity: full.entity,
    items,
  };
}

/** Marks revisions reviewed (those not reviewed yet); returns how many it marked. */
export function markReviewed(svc: WikiService, slug: string, uids: readonly string[]): number {
  const w = svc.wiki(slug);
  const mark = svc.db.prepare(
    "UPDATE revisions SET reviewed_at = ?, reviewed_via = 'marked' WHERE uid = ? AND wiki_id = ? AND reviewed_at IS NULL AND state IN ('applied', 'verified')",
  );
  const now = svc.store.now();
  const marked: string[] = [];
  svc.db.transaction(() => {
    for (const u of new Set(uids)) {
      const r = svc.db
        .prepare<[string], { wiki_id: number }>('SELECT wiki_id FROM revisions WHERE uid = ?')
        .get(u);
      if (!r || r.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No revision ${u} in this wiki.`);
      if (mark.run(now, u, w.id).changes) marked.push(u);
    }
  })();
  if (marked.length)
    wikiChanged({
      wiki: slug,
      change: 'review',
      scope: { reviews: marked.length > SCOPE_LIMIT ? 'many' : marked },
    });
  return marked.length;
}

/**
 * "Mark all reviewed" on the filtered set, as the owner confirmed it: refused unless the set is still the one shown (the
 * same count and the same fingerprint), so a revision that arrived meanwhile is never marked unseen.
 */
export function markAllReviewed(
  svc: WikiService,
  slug: string,
  f: ReviewFilter,
  expect: { count: number; fingerprint: string },
): number {
  const w = svc.wiki(slug);
  const open = filterSql(svc, slug, w.id, { ...f, state: 'unreviewed' }, { state: true, author: true });
  const uids = svc.db
    .prepare<(string | number)[], { uid: string }>(
      `SELECT r.uid FROM revisions r WHERE ${open.where.sql} ORDER BY r.id DESC`,
    )
    .all(...open.where.args)
    .map((r) => r.uid);
  if (uids.length !== expect.count || fingerprintOf(uids) !== expect.fingerprint)
    throw new WikiError(
      'CONFLICT',
      `The set changed since you looked: ${uids.length} unreviewed revision${uids.length === 1 ? '' : 's'} match now, not ${expect.count}. Nothing was marked: look again, then mark them.`,
    );
  return markReviewed(svc, slug, uids);
}

// ------------------------------------------------------------------------------------------ a revision's changes

/** A document's passages a revision changed: each edited passage's words, and the passages added or taken out. */
export interface ProseChange {
  readonly document: { readonly uid: string; readonly name: string };
  readonly entity: { readonly uid: string; readonly name: string } | null;
  /** Each edited passage: the sentence before and after, the replaced words marked. */
  readonly textChanges: readonly TextChange[];
  /** The changed passages as text, before and after, line by line (added and removed passages show here). */
  readonly diff: MarkdownDiff | null;
}

export interface FactChange {
  readonly fact: string;
  readonly subject: { readonly uid: string; readonly name: string };
  readonly what: 'new' | 'changed' | 'retracted' | 'restored';
  /** The fact as a sentence, before and after (null where there was none). */
  readonly before: string | null;
  readonly after: string | null;
}

export interface ReviewDetail {
  readonly revision: string;
  readonly prose: readonly ProseChange[];
  readonly facts: readonly FactChange[];
  /** Everything else in words: entities made, renamed or merged, documents, collections. */
  readonly other: readonly string[];
  /** Records left unsaid (a large revision, an import, is shown by its first changes). */
  readonly more: number;
}

const DETAIL_MAX = 400;

const TABLE: Record<ItemKind, string> = {
  entity: 'entities',
  fact: 'facts',
  document: 'documents',
  block: 'blocks',
};

/** A record's state now, by its uid. */
function stateByUid(svc: WikiService, kind: ItemKind, uid: string): ItemState {
  const row = svc.db
    .prepare<[string], { id: number }>(`SELECT id FROM ${TABLE[kind]} WHERE uid = ?`)
    .get(uid);
  if (!row) throw new WikiError('NOT_FOUND', `No ${kind} ${uid}.`);
  return svc.store.stateOf(kind, row.id);
}

function dateWords(say: Sayer, d: DateSpec | null): string | null {
  return d ? say.date(d) : null;
}

/** A fact as a sentence: "Mehrana’s race is Human, from 5A 906." */
export function factSentence(f: FactState, say: Sayer, past = false): string {
  const who = say.entityName(f.subject);
  const what = `${f.property.replace(/_/g, ' ')}${f.role ? ` (${f.role})` : ''}`;
  const v = f.value;
  const value =
    v.kind === 'text'
      ? `“${v.text}”`
      : v.kind === 'entity'
        ? say.entityName(v.entity)
        : v.kind === 'date'
          ? say.date(v.date)
          : v.kind === 'number'
            ? String(v.number)
            : v.kind === 'recurring'
              ? (say.recurring?.(v.recurring) ?? `every ${v.recurring.every}`)
              : v.value;
  const from = dateWords(say, f.start);
  const until = dateWords(say, f.end);
  const when = [from ? `from ${from}` : '', until ? `until ${until}` : ''].filter(Boolean).join(' ');
  const status =
    f.status === 'deduction' ? ' (a deduction)' : f.status === 'unresolved' ? ' (explicitly unresolved)' : '';
  return `${who}’s ${what} ${past ? 'was' : 'is'} ${value}${when ? `, ${when}` : ''}${status}.`;
}

/** A revision's changes, for Review: prose as word-level diffs by document, facts as sentences, the rest in words. */
export function reviewDetail(svc: WikiService, slug: string, revision: string): ReviewDetail {
  const w = svc.wiki(slug);
  const rev = svc.revisionOf(slug, revision);
  const say = svc.sayer(w.id);
  const all = collapseChanges(
    svc.db
      .prepare<[number], { item_kind: ItemKind; item_id: number; before: string | null; after: string }>(
        'SELECT item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id',
      )
      .all(rev.id)
      .map((c) => ({
        kind: c.item_kind,
        uid: svc.store.uidOf(c.item_kind, c.item_id),
        before: c.before ? (JSON.parse(c.before) as ItemState) : null,
        after: JSON.parse(c.after) as ItemState,
      })),
  );
  const shown = all.slice(0, DETAIL_MAX);
  const docs = new Map<
    string,
    { before: { pos: string; text: string }[]; after: { pos: string; text: string }[]; edits: TextChange[] }
  >();
  const docOf = (uid: string) => {
    let d = docs.get(uid);
    if (!d) docs.set(uid, (d = { before: [], after: [], edits: [] }));
    return d;
  };
  const facts: FactChange[] = [];
  const other: string[] = [...svc.pointEdits(rev.id), ...svc.tagEdits(rev.id)];
  for (const q of svc.db
    .prepare<[number, string], { uid: string; text: string; reason: string }>(
      `SELECT q.uid, q.text, json_extract(s.do_stmt,'$.params[0]') AS reason
       FROM side_effects s JOIN questions q ON q.id=json_extract(s.do_stmt,'$.params[1]')
       WHERE s.revision_id=? AND json_extract(s.do_stmt,'$.sql')=? ORDER BY s.seq`,
    )
    .all(rev.id, SET_WITHDRAWAL_REASON))
    other.push(`Withdrew ${q.uid} “${q.text}” because ${q.reason}.`);
  for (const c of shown) {
    if (c.kind === 'block') {
      const a = c.before as BlockState | null;
      const b = c.after as BlockState;
      const was = a && !a.deleted ? say.blockText(a.content) : null;
      const now = !b.deleted ? say.blockText(b.content) : null;
      const d = docOf(b.document);
      if (was !== null) d.before.push({ pos: a!.position, text: was });
      if (now !== null) d.after.push({ pos: b.position, text: now });
      if (was !== null && now !== null) {
        const t = textChange({
          page: say.documentName(b.document),
          pageId: b.document,
          blockId: c.uid,
          what: a!.position !== b.position ? 'passage moved and edited' : 'passage',
          before: was,
          after: now,
        });
        if (t) d.edits.push(t);
      }
      continue;
    }
    if (c.kind === 'fact') {
      const a = c.before as FactState | null;
      const b = c.after as FactState;
      const subject = { uid: b.subject, name: say.entityName(b.subject) };
      const before = a && !a.deleted ? factSentence(a, say, true) : null;
      const after = !b.deleted ? factSentence(b, say) : null;
      facts.push({
        fact: c.uid,
        subject,
        what: !a
          ? 'new'
          : b.deleted && !a.deleted
            ? 'retracted'
            : a.deleted && !b.deleted
              ? 'restored'
              : 'changed',
        before,
        after,
      });
      continue;
    }
    other.push(describeChange(c, say));
  }
  other.push(
    ...collectionChangeWords(svc.store, rev.id, (uid) => {
      try {
        return svc.store.follow(svc.store.entity(uid)).display_name;
      } catch {
        return uid;
      }
    }),
    // W4f (ADR 0135): type changes keep their own records too.
    ...typeChangeWords(svc.store, rev.id),
    // W5c.1 (ADR 0142): maps and features keep their own records.
    ...mapChangeWords(svc.store, rev.id, (uid) => {
      try {
        return svc.store.follow(svc.store.entity(uid)).display_name;
      } catch {
        return uid;
      }
    }),
    // W5b.1 (ADR 0140): and saved timelines.
    ...timelineChangeWords(svc.store, rev.id),
  );
  const byPos = (x: { pos: string }, y: { pos: string }) => (x.pos < y.pos ? -1 : x.pos > y.pos ? 1 : 0);
  const prose: ProseChange[] = [...docs].map(([uid, d]) => {
    let doc: DocumentState | null;
    try {
      doc = svc.store.documentState(svc.store.document(uid));
    } catch {
      doc = null;
    }
    const entity = doc?.entity ? { uid: doc.entity, name: say.entityName(doc.entity) } : null;
    // Prose bypasses describeChange. Name a description edit once alongside
    // the word-level diff, unless its document change already names it.
    if (doc?.kind === 'description' && entity && !shown.some((c) => c.kind === 'document' && c.uid === uid))
      other.push(`changes the description of ${entity.name} (${uid})`);
    const before = d.before
      .sort(byPos)
      .map((x) => x.text)
      .join('\n\n');
    const after = d.after
      .sort(byPos)
      .map((x) => x.text)
      .join('\n\n');
    const diff = before === after ? null : markdownDiff(before, after, 1);
    return { document: { uid, name: say.documentName(uid) }, entity, textChanges: d.edits, diff };
  });
  return { revision, prose, facts, other, more: Math.max(0, all.length - shown.length) };
}

// ------------------------------------------------------------------------------------------ the revert's preview

export interface RevertPreview {
  readonly revisions: readonly string[];
  /** Everything a revert may undo is an applied revision (nothing is refused). */
  readonly ok: boolean;
  /** Why not, in words, when not ok. */
  readonly refused?: string;
  /** What goes back, in words. */
  readonly goesBack: readonly string[];
  readonly more: number;
  /** What a later edit changed meanwhile: left as a question, nothing overwritten. */
  readonly overlaps: readonly {
    readonly what: string;
    readonly why: string;
    readonly later: readonly string[];
  }[];
  /** Later work that depends on what goes back, to look at. */
  readonly dependents: readonly string[];
}

/**
 * What reverting `revisions` (one, or several together) would do now, without doing it: the revert is applied inside a
 * transaction that is rolled back, and says nothing to the dashboard. So the preview is exactly what Revert will do,
 * unless the wiki changes before then.
 */
export function revertPreview(svc: WikiService, slug: string, revisions: readonly string[]): RevertPreview {
  const rollback = new Error('preview');
  let out: RevertPreview | undefined;
  try {
    quietly(() =>
      svc.db.transaction(() => {
        let r: ApplyResult;
        try {
          r =
            revisions.length === 1
              ? svc.revert(slug, revisions[0]!, { author: OWNER })
              : svc.revertTogether(slug, revisions, { author: OWNER });
        } catch (e) {
          if (!(e instanceof WikiError)) throw e;
          out = {
            revisions,
            ok: false,
            refused: e.message,
            goesBack: [],
            more: 0,
            overlaps: [],
            dependents: [],
          };
          throw rollback;
        }
        const words = svc.revisionInWords(r.revision, { limit: 40 });
        const rep = r.revert;
        const say = svc.sayer(svc.wiki(slug).id);
        const name = (kind: ItemKind | 'type', uid: string) => {
          if (kind === 'type') return `the type ${uid}`;
          try {
            if (kind === 'entity') return `the entity ${say.entityName(uid)}`;
            if (kind === 'document') return `the document “${say.documentName(uid)}”`;
            const st = stateByUid(svc, kind, uid);
            if (kind === 'block')
              return `the passage “${say.blockText((st as BlockState).content).slice(0, 160)}”`;
            return factSentence(st as FactState, say);
          } catch {
            return `${kind} ${uid}`;
          }
        };
        out = {
          revisions,
          ok: true,
          goesBack: words.changes,
          more: words.more ?? 0,
          overlaps: (rep?.questions ?? []).map((q) => ({
            what: name(q.kind, q.uid),
            why: q.why,
            later: q.later ?? [],
          })),
          dependents: (rep?.dependents ?? []).map((d) => `${d.kind} ${d.uid} ${d.rel} ${d.on}`),
        };
        throw rollback;
      })(),
    );
  } catch (e) {
    if (e !== rollback) throw e;
  } finally {
    // W4f (ADR 0135): a type the rolled-back revert changed is read again from the wiki.
    svc.store.forgetTypes();
  }
  return out!;
}
