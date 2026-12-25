/**
 * W4c.5 (ADR 0126): Review for the wiki. Every change to the wiki is a revision; Review lists them newest first with who
 * made them (an agent's connection and profile, the nightly sweep, the owner, the import), the tool, the summary and
 * the entities touched; each opens to its changes (prose as a word-level diff, facts as sentences); the owner marks them
 * reviewed (one, a group, or the whole filtered set, confirmed by its fingerprint), and reverts after a preview of what
 * goes back and what overlaps a later edit. The reviewed state is kept on the revision (migration 0016).
 *
 * Only applied (and verified) revisions are listed: a draft or an abandoned revision changed nothing.
 */
import { replacementWords } from './dashes.js';
import { quietly, wikiChanged } from './events.js';
import { SCOPE_LIMIT } from './scope.js';
import { SET_WITHDRAWAL_REASON } from './question-state.js';
import { createHash } from 'node:crypto';
import { textChange, type TextChange } from './text-change.js';
import { markdownDiff, type MarkdownDiff } from './markdown-diff.js';
import { byParent, pageReverts } from './reverted.js';
import type { ApplyResult, RevisionRow } from './revisions.js';
import type { WikiService } from './service.js';
import { runsOf, type BlockContent } from './content.js';
import {
  canonical,
  WikiError,
  type BlockState,
  type DocumentState,
  type FactState,
  type ItemKind,
  type ItemState,
} from './store.js';
import { describeChange, factWords, roleWords, wordDiff, type Sayer } from './wording.js';
import { collectionChangeWords } from './collection-store.js';
import { mapChangeWords } from './maps/model.js';
import { timelineChangeWords } from './timeline-store.js';
import { typeChangeWords } from './type-changes.js';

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
  readonly entities: readonly { readonly uid: string; readonly name: string; readonly inferred?: boolean }[];
  readonly moreEntities: number;
  readonly reverts: string | null;
  readonly revertsTogether?: readonly string[];
  readonly revertedBy: readonly string[];
  readonly reviewed: { readonly at: number; readonly via: string } | null;
  readonly appliedAt: number | null;
  readonly orderUncertain?: boolean;
  readonly createdAt: number;
  readonly canRevert: boolean;
  readonly openFindings: number;
  /** FB-146 (issue #272): its loose ends still open (what still says what it corrected), apart from its findings. */
  readonly looseEnds?: number;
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
    const e = svc.store.entity(svc.resolveMention(slug, f.entity));
    entity = { uid: e.uid, name: e.display_name };
    parts.push(`r.id IN (SELECT revision_id FROM revision_entities WHERE person_id=?
      UNION SELECT revision_id FROM revision_entities WHERE entity_id=?)`);
    args.push(e.id, e.id);
  }
  return { where: { sql: parts.join(' AND '), args }, entity };
}

type Row = Pick<
  RevisionRow,
  | 'id'
  | 'uid'
  | 'summary'
  | 'state'
  | 'housekeeping'
  | 'author'
  | 'sweep'
  | 'tool'
  | 'reverts'
  | 'reviewed_at'
  | 'reviewed_via'
  | 'applied_at'
  | 'order_uncertain'
  | 'created_at'
> & {
  target: string | null;
  open_count: number;
  loose_count: number;
  ws_uid: string | null;
  ws_title: string | null;
};

/** The fingerprint of a set of revisions (their uids, in order). */
export function fingerprintOf(uids: readonly string[]): string {
  return createHash('sha256').update(uids.join('\n')).digest('hex').slice(0, 32);
}

/** Entities touched, counting each life as its person. Review shows the first eight. Workstreams show all. */
export function touchedEntities(
  svc: WikiService,
  target: number | { workstreamId: number; wikiId: number },
): { entities: { uid: string; name: string; inferred?: boolean }[]; more: number } {
  const single = typeof target === 'number';
  const where = single ? '= ?' : 'IN (SELECT id FROM revisions WHERE workstream_id=? AND wiki_id=?)';
  const args = single ? [target] : [target.workstreamId, target.wikiId];
  const rows = svc.db
    .prepare<number[], { uid: string; name: string; inferred: number }>(
      `SELECT e.uid,e.display_name AS name,MAX(t.inferred) AS inferred FROM revision_entities t
       JOIN entities e ON e.id=t.person_id WHERE t.revision_id ${where}
       GROUP BY e.id ORDER BY e.display_name LIMIT ?`,
    )
    .all(...args, single ? 8 : -1)
    .map(({ uid, name, inferred }) => ({ uid, name, ...(inferred ? { inferred: true } : {}) }));
  if (!single) return { entities: rows, more: 0 };
  // DASH-6: "and N more" counts every page touched, however many.
  const all = svc.db
    .prepare<[number], { n: number }>(
      'SELECT COUNT(DISTINCT person_id) AS n FROM revision_entities WHERE revision_id = ?',
    )
    .get(target)!.n;
  return { entities: rows, more: Math.max(0, all - rows.length) };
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
      `SELECT r.id,r.uid,r.summary,r.state,r.housekeeping,r.author,r.sweep,r.tool,r.reverts,
 r.reviewed_at,r.reviewed_via,r.applied_at,r.order_uncertain,r.created_at,
 (SELECT uid FROM revisions WHERE id=r.reverts) AS target,
 (SELECT count(*) FROM findings WHERE revision_id=r.id AND state='open' AND kind<>'loose_end') AS open_count,
 (SELECT count(*) FROM findings WHERE revision_id=r.id AND state='open' AND kind='loose_end') AS loose_count,
 ws.uid AS ws_uid, ws.title AS ws_title FROM revisions r
         LEFT JOIN workstreams ws ON ws.id = r.workstream_id
       WHERE ${full.where.sql} ORDER BY r.application_seq DESC LIMIT ? OFFSET ?`,
    )
    .all(...full.where.args, limit, offset);
  // "Mark all reviewed": the unreviewed revisions the filter lists, whatever state it shows.
  const open = filterSql(svc, slug, w.id, { ...f, state: 'unreviewed' }, { state: true, author: true });
  const openUids = db
    .prepare<(string | number)[], { uid: string }>(
      `SELECT r.uid FROM revisions r WHERE ${open.where.sql} ORDER BY r.application_seq DESC`,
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
                'SELECT author FROM revisions WHERE wiki_id = ? AND sweep = 1 ORDER BY application_seq DESC LIMIT 1',
              )
              .get(w.id)?.author ?? '')
          : a.author;
      return { ...whoOf(sweepAuthor, a.sweep === 1), count: a.n };
    });
  const ids = rows.map((r) => r.id);
  const page = JSON.stringify(ids);
  const revertedBy = pageReverts(db, ids);
  const subjects = byParent(
    db
      .prepare<[string], { parent: number; uid: string; name: string; inferred: number }>(
        `
 SELECT t.revision_id parent,e.uid,e.display_name name,MAX(t.inferred) inferred
 FROM revision_entities t JOIN entities e ON e.id=t.person_id
 WHERE t.revision_id IN (SELECT value FROM json_each(?))
 GROUP BY t.revision_id,e.id ORDER BY e.display_name`,
      )
      .all(page),
  );
  const targets = byParent(
    db
      .prepare<[string], { parent: number; uid: string }>(
        `
 SELECT t.revision_id parent,r.uid FROM revert_targets t JOIN revisions r ON r.id=t.target_id
 WHERE t.revision_id IN (SELECT value FROM json_each(?)) ORDER BY t.seq`,
      )
      .all(page),
  );
  const items = rows.map((r): ReviewItem => {
    const touched = subjects.get(r.id) ?? [];
    const together = targets.get(r.id) ?? [];
    return {
      revision: r.uid,
      summary: r.summary,
      state: r.state,
      housekeeping: r.housekeeping === 1,
      author: r.author,
      who: whoOf(r.author, r.sweep === 1),
      tool: r.tool,
      workstream: r.ws_uid ? { uid: r.ws_uid, title: r.ws_title ?? r.ws_uid } : null,
      entities: touched
        .slice(0, 8)
        .map(({ uid, name, inferred }) => ({ uid, name, ...(inferred ? { inferred: true } : {}) })),
      moreEntities: Math.max(0, touched.length - 8),
      reverts: r.target,
      ...(together.length > 1 ? { revertsTogether: together.map((x) => x.uid) } : {}),
      revertedBy: (revertedBy.get(r.id) ?? []).map((x) => x.uid),
      reviewed: r.reviewed_at !== null ? { at: r.reviewed_at, via: r.reviewed_via ?? 'marked' } : null,
      appliedAt: r.applied_at,
      ...(r.order_uncertain ? { orderUncertain: true } : {}),
      createdAt: r.created_at,
      canRevert: r.state === 'applied' || r.state === 'verified',
      openFindings: r.open_count,
      ...(r.loose_count ? { looseEnds: r.loose_count } : {}),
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
      `SELECT r.uid FROM revisions r WHERE ${open.where.sql} ORDER BY r.application_seq DESC`,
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
  readonly passages: { uid: string; before: string | null; after: string | null }[];
  readonly document: { readonly uid: string; readonly name: string };
  readonly entity: { readonly uid: string; readonly name: string } | null;
  /** Each edited passage: the sentence before and after, the replaced words marked. */
  readonly textChanges: readonly TextChange[];
  /** The changed passages as text, before and after, line by line (added and removed passages show here). */
  readonly diff: MarkdownDiff | null;
  /** DASH-6: the words that now link elsewhere, or gained or lost a link: “the captain” now links to Kael Dorn (was Tarek Voss). */
  readonly links: readonly string[];
}

export interface FactChange {
  readonly fact: string;
  readonly subject: { readonly uid: string; readonly name: string };
  readonly what: 'new' | 'changed' | 'retracted' | 'restored';
  /** The fact as a sentence, before and after (null where there was none). */
  readonly before: string | null;
  readonly after: string | null;
  /** DASH-6: a rewritten note, before and after, as a word-level difference (`[-was-]{+now+}`). */
  readonly note?: string;
  /**
   * DASH-6: what changed that the sentences don't say (its sources, rulings, unresolved point…), in words. When the two
   * sentences come out the same, every field that changed is named here, so Review never shows a change as none.
   */
  readonly fields?: readonly string[];
  /** DASH-6: the two sentences say the same (but for their tense): Review shows one, and the fields that changed. */
  readonly same?: true;
}

export interface ReviewDetail {
  readonly reviewed: boolean;
  readonly nextOffset: number;
  readonly revision: string;
  readonly prose: readonly ProseChange[];
  readonly facts: readonly FactChange[];
  /** Everything else in words: entities made, renamed or merged, documents, collections. */
  readonly other: readonly string[];
  /** Collapsed changes left after this page. */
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

/**
 * A fact as a sentence: "Mehrana’s race is Human, from 5A 906." DASH-6: in the same words as the diff in words
 * (`factWords`): the value, the kind of name, the side, the dates and the status.
 */
export function factSentence(f: FactState, say: Sayer, past = false): string {
  const who = say.entityName(f.subject);
  const what = `${f.property.replace(/_/g, ' ')}${roleWords(f.role, say)}`;
  return `${who}’s ${what} ${past ? 'was' : 'is'} ${factWords(f, say, true)}.`;
}

/** DASH-6: a fact's fields in Review's words, for those its sentence leaves out. */
const FIELD_WORDS: Record<keyof FactState, string> = {
  subject: 'subject',
  property: 'property',
  nameKind: 'kind of name',
  role: 'role',
  value: 'value',
  start: 'start',
  end: 'end',
  status: 'status',
  point: 'unresolved point',
  contest: 'contest',
  document: 'document',
  sources: 'sources',
  rulings: 'rulings',
  deleted: 'retracted',
  note: 'note',
  side: 'side',
};
/** The fields a fact's sentence never says. */
const UNSAID = new Set<keyof FactState>(['point', 'contest', 'document', 'sources', 'rulings']);

/** DASH-6: one changed field in words: a list's ids added and taken away, a reference's before and after. */
function fieldWords(k: keyof FactState, a: FactState, b: FactState): string {
  const name = FIELD_WORDS[k];
  if (k === 'sources' || k === 'rulings') {
    const added = b[k].filter((x) => !a[k].includes(x));
    const gone = a[k].filter((x) => !b[k].includes(x));
    const parts = [
      added.length ? `added ${added.join(', ')}` : '',
      gone.length ? `took away ${gone.join(', ')}` : '',
    ].filter(Boolean);
    return parts.length ? `${name}: ${parts.join('; ')}` : `${name}: reordered`;
  }
  if (k === 'point' || k === 'contest' || k === 'document')
    return `${name}: ${a[k] ?? 'none'} → ${b[k] ?? 'none'}`;
  return name;
}

/** DASH-6: what Review adds to a changed fact's two sentences: the note's difference, and the fields they leave out. */
function factDifferences(
  a: FactState,
  b: FactState,
  same: boolean,
): Pick<FactChange, 'note' | 'fields' | 'same'> {
  const keys = (Object.keys(FIELD_WORDS) as (keyof FactState)[]).filter(
    (k) => canonical(a[k] ?? null) !== canonical(b[k] ?? null),
  );
  const fields = keys.filter((k) => same || UNSAID.has(k)).map((k) => fieldWords(k, a, b));
  const note = keys.includes('note') ? wordDiff(a.note ?? '', b.note ?? '') : undefined;
  return {
    ...(note !== undefined ? { note } : {}),
    ...(fields.length ? { fields } : {}),
    ...(same ? { same: true as const } : {}),
  };
}

/** A link in a passage: the words linked and where they go (an entity's name, or an address). */
interface LinkRun {
  readonly words: string;
  readonly key: string;
  readonly to: string;
}

function linksOf(c: BlockContent, say: Sayer): LinkRun[] {
  const out: LinkRun[] = [];
  for (const run of runsOf(c)) {
    let last: { words: string; href: string } | null = null;
    const flush = () => {
      if (last) out.push({ words: last.words, key: `h:${last.href}`, to: last.href });
      last = null;
    };
    for (const i of run) {
      if (i.type === 'text' && i.href) {
        if (last && last.href === i.href) last.words += i.text;
        else {
          flush();
          last = { words: i.text, href: i.href };
        }
        continue;
      }
      flush();
      if (i.type === 'mention')
        out.push({ words: i.words, key: `e:${i.entity}`, to: say.entityName(i.entity) });
    }
    flush();
  }
  return out;
}

/**
 * DASH-6: the links an edit to a passage changed, in words: “the captain” now links to Kael Dorn (was Tarek Voss), and
 * a link added or taken away. Links kept as they were say nothing.
 */
export function linkChanges(before: BlockContent, after: BlockContent, say: Sayer): string[] {
  const group = (ls: LinkRun[]) => {
    const m = new Map<string, LinkRun[]>();
    for (const l of ls) m.set(l.words, [...(m.get(l.words) ?? []), l]);
    return m;
  };
  const was = group(linksOf(before, say));
  const now = group(linksOf(after, say));
  const out: string[] = [];
  for (const words of new Set([...was.keys(), ...now.keys()])) {
    const a = [...(was.get(words) ?? [])];
    const b = [...(now.get(words) ?? [])];
    // The same words linked to the same place in both are unchanged.
    for (let i = a.length - 1; i >= 0; i--) {
      const j = b.findIndex((x) => x.key === a[i]!.key);
      if (j >= 0) {
        a.splice(i, 1);
        b.splice(j, 1);
      }
    }
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const x = a[i];
      const y = b[i];
      if (x && y) out.push(`“${words}” now links to ${y.to} (was ${x.to})`);
      else if (y) out.push(`“${words}” now links to ${y.to}`);
      else if (x) out.push(`“${words}” no longer links to ${x.to}`);
    }
  }
  return out;
}

/** A revision's changes, for Review: prose as word-level diffs by document, facts as sentences, the rest in words. */
export function reviewDetail(svc: WikiService, slug: string, revision: string, offset = 0): ReviewDetail {
  const w = svc.wiki(slug);
  const rev = svc.revisionOf(slug, revision);
  const say = svc.sayer(w.id);
  // Collapse before paging: the first journal position fixes the order and
  // the last edit supplies the final state. Fetch large bodies only for this page.
  const page = svc.db
    .prepare<
      [number, number, number],
      { item_kind: ItemKind; item_id: number; before: string | null; after: string; total: number }
    >(
      `
 WITH grouped AS (
 SELECT min(id) first_id,max(id) last_id,count(*) OVER () total FROM changes
 WHERE revision_id=? GROUP BY item_kind,item_id ORDER BY first_id LIMIT ? OFFSET ?)
 SELECT a.item_kind,a.item_id,a.before,b.after,g.total FROM grouped g
 JOIN changes a ON a.id=g.first_id JOIN changes b ON b.id=g.last_id ORDER BY g.first_id`,
    )
    .all(rev.id, DETAIL_MAX, offset);
  const shown = page.map((c) => ({
    kind: c.item_kind,
    uid: svc.store.uidOf(c.item_kind, c.item_id),
    before: c.before ? (JSON.parse(c.before) as ItemState) : null,
    after: JSON.parse(c.after) as ItemState,
  }));
  const docs = new Map<
    string,
    {
      before: { pos: string; text: string }[];
      after: { pos: string; text: string }[];
      edits: TextChange[];
      passages: ProseChange['passages'];
      links: string[];
    }
  >();
  const docOf = (uid: string) => {
    let d = docs.get(uid);
    if (!d) docs.set(uid, (d = { before: [], after: [], edits: [], passages: [], links: [] }));
    return d;
  };
  const facts: FactChange[] = [];
  const other: string[] = offset ? [] : [...svc.pointEdits(rev.id), ...svc.tagEdits(rev.id)];
  if (!offset)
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
      d.passages.push({ uid: c.uid, before: was, after: now });
      if (was !== null) d.before.push({ pos: a!.position, text: was });
      if (now !== null) d.after.push({ pos: b.position, text: now });
      if (was !== null && now !== null) {
        d.links.push(...linkChanges(a!.content, b.content, say));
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
        ...(a && !a.deleted && !b.deleted ? factDifferences(a, b, factSentence(a, say) === after) : {}),
      });
      continue;
    }
    other.push(describeChange(c, say));
  }
  if (!offset)
    other.push(
      ...replacementWords(rev.result),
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
    return {
      document: { uid, name: say.documentName(uid) },
      entity,
      passages: d.passages,
      textChanges: d.edits,
      diff,
      links: d.links,
    };
  });
  const nextOffset = offset + shown.length;
  return {
    revision,
    reviewed: rev.reviewed_at !== null,
    nextOffset,
    prose,
    facts,
    other,
    more: Math.max(0, (page[0]?.total ?? 0) - nextOffset),
  };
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
        const name = (kind: ItemKind | 'type' | 'point' | 'question' | 'record', uid: string) => {
          if (kind === 'point' || kind === 'question' || kind === 'record') return `the ${kind} ${uid}`;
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
            what: q.what ?? name(q.kind, q.uid),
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
