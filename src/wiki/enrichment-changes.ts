/** ADR 0160. Expand the requested pages once, in both directions. A reference
 * to a fact reaches its subject. Only a participant edge can cross a shared
 * event or relationship. Neither enrichment records nor flags are revisions. */
import type { WikiService } from './service.js';
import {
  canonical,
  type BlockState,
  type DocumentState,
  type FactState,
  type ItemKind,
  type ItemState,
} from './store.js';
import { textChange } from './text-change.js';
import { describeChange } from './wording.js';
import { factSentence } from './review.js';
import { plainText, referencesOf } from './content.js';
import { IDENTITY } from './reader.js';
import { PLACE_RELATIONS, typeDefinitionSchema, type TypeDefinition } from './types.js';

interface Edit {
  kind: ItemKind;
  id: number;
  before: ItemState | null;
  after: ItemState;
}
interface Row {
  revision: number;
  person: number;
  subjectType: string;
  kind: ItemKind;
  id: number;
  before: string | null;
  after: string;
}

// Read a batch revision once, irrespective of how many pages refer to it.
// Attribute both sides at the time of the edit (including moves and rehomes).
function journal(svc: WikiService, revisions: number[]) {
  return svc.db
    .prepare<[string], Row>(
      `
  WITH images AS MATERIALIZED (
    SELECT c.id, c.revision_id, c.item_kind, c.item_id, i.value AS image
    FROM json_each(?) ids JOIN changes c ON c.revision_id=ids.value
    JOIN json_each(json_array(c.before,c.after)) i WHERE i.value IS NOT NULL
  ), subjects AS (
    SELECT i.*, CASE i.item_kind
     WHEN 'entity' THEN (SELECT uid FROM entities WHERE id=i.item_id)
     WHEN 'fact' THEN i.image ->> 'subject'
     WHEN 'document' THEN i.image ->> 'entity'
     WHEN 'block' THEN (SELECT COALESCE(
       (SELECT after FROM changes WHERE item_kind='document' AND item_id=d.id AND id<=i.id ORDER BY id DESC LIMIT 1),
       (SELECT before FROM changes WHERE item_kind='document' AND item_id=d.id AND id>i.id ORDER BY id LIMIT 1),
       json_object('entity',e.uid)) ->> 'entity'
       FROM documents d LEFT JOIN entities e ON e.id=d.entity_id WHERE d.uid=i.image ->> 'document')
    END AS subject FROM images i
  ), grouped AS (
    SELECT t.person_id, e.type_key, min(s.id) first_id,max(s.id) last_id
    FROM subjects s JOIN entities e ON e.uid=s.subject
    JOIN revision_entities t ON t.entity_id=e.id AND t.revision_id=s.revision_id
    GROUP BY s.revision_id,t.person_id,e.id,s.item_kind,s.item_id
  )
  SELECT a.revision_id revision,g.person_id person,g.type_key subjectType,
    a.item_kind kind,a.item_id id,a.before,b.after
  FROM grouped g JOIN changes a ON a.id=g.first_id JOIN changes b ON b.id=g.last_id
  ORDER BY a.id`,
    )
    .iterate(JSON.stringify(revisions));
}

const loreFields = new Set([
  ...IDENTITY,
  'name',
  'alias',
  'pronouns',
  'title',
  'soul',
  'divinity',
  'participant',
  'phase',
  'after',
  'member_of',
  'allegiance',
  'office',
  'nationality',
  'of',
  ...PLACE_RELATIONS,
  'place',
  'capital',
  'seat',
  'residence',
  'home_port',
  'location',
]);

// Compare the recorded states, including on Revert. Ignore separators only
// in strings, so the sign of a number or year cannot disappear.
const comparable = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'string' ? v.replace(/[\s\p{Dash_Punctuation}]/gu, '') : v,
  );
const run =
  '(EXISTS (SELECT 1 FROM enrichment_runs WHERE id=r.workstream_id) OR EXISTS (SELECT 1 FROM enrichment_fixes WHERE id=r.id))';
// The dashboard and MCP supply these author formats. Imported rows and
// automatic passes can share the same journal as ordinary canon edits.
const interactive = `(r.author IN ('owner','mcp') OR r.author GLOB 'mcp:*'
  OR EXISTS (SELECT 1 FROM answer_outcome_revisions WHERE revision_id=r.id))`;
export const ordinary = `r.sweep=0 AND ${interactive} AND NOT ${run}`;

interface TypeEdit {
  uid: string;
  seq: number;
  before: string;
  after: string;
  checklistBefore: string | null;
  checklistAfter: string | null;
  definition: string | null;
  mechanical: number;
  /** FB-145: null for a change made before it; 0 or 1 since (whoever made it asked for every page again). */
  again: number | null;
}
// FB-135: a field's reverse label says how the page it names lists it. It
// asks nothing new of the type's own pages, so a change to it alone (the
// owner's or an agent's) is not a change to the fields here. The state is
// [checklist, fields, lifecycle, incarnations], or null before the type.
function withoutInverses(state: string) {
  const parsed = JSON.parse(state) as unknown;
  if (!Array.isArray(parsed) || !Array.isArray(parsed[1])) return parsed;
  const [checklist, fields, ...rest] = parsed as [unknown, unknown[], ...unknown[]];
  const bare = fields.map((f) => {
    if (!f || typeof f !== 'object') return f;
    const { inverse: _i, ...field } = f as Record<string, unknown>;
    return field;
  });
  return [checklist, bare, ...rest];
}
// A type's definition as the store keeps it, so a revision's `after` and the
// version it wrote compare equal.
function stored(definition: string) {
  try {
    return canonical(typeDefinitionSchema.parse(JSON.parse(definition)));
  } catch {
    return definition;
  }
}
/**
 * FB-150: the version of the type that `edit` wrote, or null if it cannot be told. Each applied type change wrote one
 * approved version, in application order; versions written without a revision (an import, a code pass) are passed
 * over. So walk both from the newest, matching each change to the next older version holding its definition. A
 * removal deletes every version, so nothing before one can be matched.
 */
function versionWritten(svc: WikiService, wiki: number, type: string, rows: TypeEdit[], edit: TypeEdit) {
  const versions = svc.db
    .prepare<[number, string], { version: number; definition: string }>(
      'SELECT version,definition FROM types WHERE wiki_id=? AND key=? AND approved=1 ORDER BY version DESC',
    )
    .all(wiki, type);
  const seen = new Map<number, string>();
  const at = (i: number) => {
    if (!seen.has(i)) seen.set(i, stored(versions[i]!.definition));
    return seen.get(i)!;
  };
  let i = 0;
  for (const row of rows) {
    if (row.definition === null) return null;
    const want = stored(row.definition);
    while (i < versions.length && at(i) !== want) i++;
    if (i === versions.length) return null;
    if (row === edit) return versions[i]!.version;
    i++;
  }
  return null;
}
/**
 * FB-145: whether one type change makes the type's finished pages due. Never a pass's. A change made before FB-145
 * (`again` null) keeps the meaning it had: any change to the checklist, fields, lifecycle stages or lives, reverse
 * labels left out (FB-135). Since then only the checklist's own words do, unless whoever made the change asked for
 * every page to be enriched again: a new field, new values, a reworded label or line, a new stage make nothing due by
 * themselves. The handout still says what is new (`checklistChanges`).
 */
function makesDue(r: TypeEdit) {
  if (r.mechanical) return false;
  if (r.again === 1) return true;
  if (r.again === null) return comparable(withoutInverses(r.before)) !== comparable(withoutInverses(r.after));
  return comparable(r.checklistBefore) !== comparable(r.checklistAfter);
}
/** The same test in SQL, for the background queue (`t` a row of type_changes); it may let more through, never less. */
export const typeChangeMakesDue = `(json_extract(t.before,'$.checklist') IS NOT json_extract(t.after,'$.checklist')
  OR t.enrich_again=1
  OR (t.enrich_again IS NULL AND json_extract(t.before,'$.checklist','$.fields','$.lifecycle','$.incarnations')
    IS NOT json_extract(t.after,'$.checklist','$.fields','$.lifecycle','$.incarnations')))`;
const typeEdits = `
    SELECT r.uid,r.application_seq seq,r.housekeeping OR r.author GLOB 'bridge (*)' OR r.sweep=1 AS mechanical,
      json_extract(t.before,'$.checklist','$.fields','$.lifecycle','$.incarnations') AS "before",
      json_extract(t.after,'$.checklist','$.fields','$.lifecycle','$.incarnations') AS "after",
      json_extract(t.before,'$.checklist') AS checklistBefore,json_extract(t.after,'$.checklist') AS checklistAfter,
      t.after AS definition,t.enrich_again AS again,t.type_key AS type
    FROM type_changes t JOIN revisions r ON r.id=t.revision_id`;

// A start-up pass can add a field. Keep its version for the next handout,
// but never let that revision alone put the whole type back on the queue.
// FB-150: `version` is the type's version the edit wrote, so a page's record
// can be compared with it by version (null when it cannot be told).
export function latestTypeEdit(svc: WikiService, wiki: number, type: string) {
  const rows = svc.db
    .prepare<{ wiki: number; type: string }, TypeEdit>(
      `${typeEdits}
    WHERE r.wiki_id=@wiki AND t.type_key=@type AND r.application_seq IS NOT NULL
    ORDER BY r.application_seq DESC,t.seq DESC`,
    )
    .all({ wiki, type });
  if (!rows.length) return undefined; // An imported definition without a revision.
  const edit = rows.find(makesDue);
  if (!edit) return null;
  return { uid: edit.uid, seq: edit.seq, version: versionWritten(svc, wiki, type, rows, edit) };
}
/** FB-145: a type's label in the plural, lower case, for a sentence (“2,171 events”). */
function pluralLabel(label: string, n: number) {
  const w = label.toLowerCase();
  if (n === 1) return w;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(w)) return `${w}es`;
  return `${w}s`;
}
/**
 * FB-145: the type's finished pages (enriched, and neither a life nor deleted), which a change that makes them due
 * puts back in the queue. The Types page shows the count beside its tick box.
 */
export function finishedPages(svc: { db: WikiService['db'] }, wiki: number, type: string) {
  return svc.db
    .prepare<[number, string], { n: number }>(
      `SELECT count(*) n FROM entities e WHERE e.wiki_id=? AND e.type_key=? AND e.deleted=0 AND e.person_id IS NULL
        AND EXISTS (SELECT 1 FROM enrichments WHERE entity_id=e.id AND outcome='enriched')`,
    )
    .get(wiki, type)!.n;
}
/**
 * FB-145: what an applied revision's type changes did to enrichment, in words: “No pages were made due.” or
 * “2,171 events are due again.” Empty when the revision changed no type.
 */
export function typeChangeDueWords(svc: WikiService, revision: number) {
  const rows = svc.db
    .prepare<[number], TypeEdit & { type: string; wiki: number }>(
      `${typeEdits.replace('t.type_key AS type', 't.type_key AS type,r.wiki_id AS wiki')}
    WHERE t.revision_id=? AND r.application_seq IS NOT NULL ORDER BY t.seq`,
    )
    .all(revision);
  if (!rows.length) return '';
  const types = [...new Set(rows.filter(makesDue).map((r) => r.type))];
  const due = types
    .map((type) => {
      const wiki = rows[0]!.wiki;
      const label = svc.store.typeDef(wiki, type)?.label ?? type;
      const n = finishedPages(svc, wiki, type);
      return n ? `${n.toLocaleString('en-GB')} ${pluralLabel(label, n)}` : '';
    })
    .filter(Boolean);
  if (!due.length) return 'No pages were made due.';
  const list = due.length === 1 ? due[0]! : `${due.slice(0, -1).join(', ')} and ${due.at(-1)!}`;
  return `${list} ${due.length === 1 && /^1 /.test(list) ? 'is' : 'are'} due again.`;
}
function factContent(f: FactState | null) {
  if (!f || f.deleted) return null;
  const { subject, property, role, value, start, end, status, side } = f;
  return { subject, property, role, value, start, end, status, side };
}
function relevance(edit: Edit, subjectType: string) {
  const { before, after, kind } = edit;
  if (comparable(before) === comparable(after)) return 'none';
  if (kind === 'document') return 'own';
  if (kind === 'block') {
    const content = (s: BlockState | null) =>
      s && !s.deleted ? [s.document, plainText(s.content), referencesOf(s.content)] : null;
    return comparable(content(before as BlockState | null)) === comparable(content(after as BlockState))
      ? 'own'
      : 'both';
  }
  if (kind === 'entity') return 'both';
  const a = factContent(before as FactState | null);
  const b = factContent(after as FactState);
  if (comparable(a) === comparable(b)) {
    const withoutKind = (f: FactState | null) => f && { ...f, nameKind: undefined };
    return comparable(withoutKind(before as FactState | null)) === comparable(withoutKind(after as FactState))
      ? 'none'
      : 'own';
  }
  if (subjectType === 'event' && (a ?? b)?.property === 'category' && (!b || b.property === 'category'))
    return 'none';
  const affectsNeighbour = (f: typeof a) =>
    f &&
    (loreFields.has(f.property) ||
      subjectType === 'relationship' ||
      f.value.kind === 'date' ||
      f.value.kind === 'recurring');
  return affectsNeighbour(a) ||
    affectsNeighbour(b) ||
    comparable([a?.start ?? null, a?.end ?? null]) !== comparable([b?.start ?? null, b?.end ?? null])
    ? 'both'
    : 'own';
}
function readEdit(row: Row): Edit {
  return {
    kind: row.kind,
    id: row.id,
    before: row.before ? (JSON.parse(row.before) as ItemState) : null,
    after: JSON.parse(row.after) as ItemState,
  };
}

// Keep the seed on the left of each indexed lookup. Otherwise SQLite can
// scan the whole references index for each batch, even for a single page.
// `want` (PERF-3) is set only for a check handout: the neighbours asked for.
const circleEdges = `WITH base AS MATERIALIZED (
    SELECT value ->> 'id' AS page, value ->> 'seq' AS seq, value ->> 'start' AS start, value -> 'want' AS want
    FROM json_each(?)
  ), members AS MATERIALIZED (
    SELECT page, page AS id FROM base UNION ALL
    SELECT page,e.id FROM base JOIN entities e ON e.person_id=page WHERE e.deleted=0
  ), docs AS MATERIALIZED (
    SELECT m.page,d.id FROM members m JOIN documents d ON d.entity_id=m.id WHERE d.deleted=0
  ), properties AS MATERIALIZED (
    SELECT m.page,f.id FROM members m JOIN facts f ON f.subject_id=m.id WHERE f.deleted=0
  ), outgoing AS MATERIALIZED (
    SELECT p.page,r.to_kind,r.to_id FROM properties p CROSS JOIN refs r ON r.from_kind='fact' AND r.from_id=p.id
    UNION ALL
    SELECT d.page,r.to_kind,r.to_id FROM docs d CROSS JOIN blocks b ON b.document_id=d.id AND b.deleted=0
      CROSS JOIN refs r ON r.from_kind='block' AND r.from_id=b.id
  ), incoming AS MATERIALIZED (
    SELECT m.page,r.from_kind,r.from_id FROM members m CROSS JOIN refs r ON r.to_kind='entity' AND r.to_id=m.id
    UNION ALL
    SELECT p.page,r.from_kind,r.from_id FROM properties p CROSS JOIN refs r ON r.to_kind='fact' AND r.to_id=p.id
  ), edges(page,id) AS (
    SELECT page,to_id FROM outgoing WHERE to_kind='entity'
    UNION ALL SELECT page,f.subject_id FROM outgoing JOIN facts f ON to_kind='fact' AND f.id=to_id
    UNION ALL SELECT page,f.subject_id FROM incoming CROSS JOIN facts f ON from_kind='fact' AND f.id=from_id WHERE f.deleted=0
    UNION ALL SELECT page,d.entity_id FROM incoming CROSS JOIN blocks b ON from_kind='block' AND b.id=from_id
      JOIN documents d ON d.id=b.document_id WHERE b.deleted=0 AND d.deleted=0
    UNION ALL SELECT m.page,COALESCE(l.to_entity,d.entity_id) FROM members m JOIN links l ON l.from_entity=m.id
      LEFT JOIN documents d ON d.id=l.to_document
    UNION ALL SELECT page,l.from_entity FROM members m JOIN links l ON l.to_entity=m.id
    UNION ALL SELECT page,l.from_entity FROM docs d CROSS JOIN links l ON l.to_document=d.id
    UNION ALL SELECT m.page,b.value_entity FROM members m
      JOIN facts a ON a.value_entity=m.id AND a.property='participant' AND a.deleted=0
      JOIN entities ev ON ev.id=a.subject_id AND ev.type_key IN ('event','relationship') AND ev.deleted=0
      CROSS JOIN facts b INDEXED BY facts_subject ON b.subject_id=ev.id AND b.property='participant' AND b.deleted=0
  )`;
const neighbourhood = `${circleEdges}, neighbours AS MATERIALIZED (
    SELECT page,page AS person FROM base
    UNION SELECT page,COALESCE(e.person_id,e.id) FROM edges JOIN entities e ON e.id=edges.id
  )
`;
// PERF-3: only the neighbours asked for, and each only while it is still one
// (the same edges as above). The page itself is not asked for: a check is never
// the page's own change.
const wanted = `${circleEdges}, neighbours AS MATERIALIZED (
    SELECT DISTINCT edges.page,COALESCE(e.person_id,e.id) AS person FROM edges JOIN entities e ON e.id=edges.id
    JOIN base ON base.page=edges.page JOIN json_each(base.want) w ON w.value=COALESCE(e.person_id,e.id)
    WHERE COALESCE(e.person_id,e.id)<>edges.page
  )
`;

function* neighbours(svc: WikiService, ids: number[]) {
  const rows = svc.db
    .prepare<[string], { id: number }>(`${neighbourhood} SELECT DISTINCT person id FROM neighbours`)
    .iterate(JSON.stringify(ids.map((id) => ({ id }))));
  for (const { id } of svc.db.readonly ? rows : [...rows]) yield id;
}

// Large revisions often appear in hundreds of consecutive page queries.
// Cache only their classification, never the graph, candidates or citations.
// A later application can retype a subject or move a document, so invalidate
// even a historical classification when the application sequence changes.
export class JournalCache {
  private seq: number | null = null;
  private readonly seen = new Set<number>();
  private readonly own = new Set<string>();
  private readonly prose = new Set<string>();
  private readonly connected = new Set<string>();
  private readonly ordinaryChecks = new Set<string>();

  read(svc: WikiService, revisions: number[]) {
    // A hub can share tens of thousands of old revisions with the next page.
    // Bound the retained classifications, without bypassing the cache for a busy page.
    if (revisions.length > 65_536) return meaningful(svc, revisions);
    const seq = svc.db.prepare<[], { n: number }>('SELECT max(application_seq) n FROM revisions').get()!.n;
    if (seq !== this.seq || this.seen.size > 65_536 || this.own.size > 100_000) {
      this.seq = seq;
      this.seen.clear();
      this.own.clear();
      this.connected.clear();
      this.prose.clear();
      this.ordinaryChecks.clear();
    }
    const missing = revisions.filter((id) => !this.seen.has(id));
    if (missing.length) {
      const fresh = meaningful(svc, missing);
      for (const id of missing) this.seen.add(id);
      for (const key of fresh.prose) this.prose.add(key);
      for (const key of fresh.own) this.own.add(key);
      for (const key of fresh.connected) this.connected.add(key);
      for (const key of fresh.ordinaryChecks) this.ordinaryChecks.add(key);
    }
    return {
      prose: this.prose,
      own: this.own,
      connected: this.connected,
      ordinaryChecks: this.ordinaryChecks,
    };
  }
}

/**
 * `scope`: the whole circle (the default); `own`, the page alone (a due handout); or, for a check handout (PERF-3),
 * for each page the neighbours wanted, and only those still in its circle. A pair's rows do not depend on which other
 * pairs are read with it, so each comes out as it would from the whole circle.
 */
export type ChangeScope = 'circle' | 'own' | ReadonlyMap<number, readonly number[]>;
export function changesSince(
  svc: WikiService,
  pages: { id: number; seq: number | null; start: number }[],
  cache?: JournalCache,
  scope: ChangeScope = 'circle',
) {
  if (!pages.length) return [];
  // A due handout has no reason to walk (or read the history of) the circle.
  const graph =
    scope === 'own'
      ? `WITH base AS (
    SELECT value ->> 'id' AS page,value ->> 'seq' AS seq,value ->> 'start' AS start FROM json_each(?)
  ), neighbours AS (SELECT page,page person FROM base)`
      : scope === 'circle'
        ? neighbourhood
        : wanted;
  const seeds =
    typeof scope === 'string'
      ? pages
      : pages.flatMap((p) => (scope.get(p.id)?.length ? [{ ...p, want: scope.get(p.id) }] : []));
  if (!seeds.length) return [];
  const candidates = svc.db
    .prepare<
      [string],
      {
        rev: number;
        person: number;
        page: number;
        entity: string;
        name: string;
        revision: string;
        own: number;
        enrichment: number;
        author: string;
        answer: number;
        seq: number;
        baseline: number;
        legacy: number;
      }
    >(
      `${graph}, found AS MATERIALIZED (
  SELECT DISTINCT r.id rev,n.person,n.page,e.uid entity,e.display_name name,r.uid revision,n.page=n.person own,
    r.application_seq seq, ${run} enrichment, r.author author,
    EXISTS (SELECT 1 FROM answer_outcome_revisions WHERE revision_id=r.id) answer,
    prev.entity_id IS NOT NULL AND r.application_seq<=cut.seq legacy,
    coalesce(h.application_seq,prev.baseline,base.start) baseline
  FROM neighbours n JOIN base ON base.page=n.page
  JOIN entities e ON e.id=n.person JOIN entities p ON p.id=n.page AND p.wiki_id=e.wiki_id
  CROSS JOIN enrichment_check_start cut
  LEFT JOIN enrichment_previous_checks prev ON prev.entity_id=n.page AND prev.neighbour=n.person
  LEFT JOIN enrichment_check_holds h ON h.token=(SELECT token FROM enrichment_check_holds
    WHERE entity_id=n.page AND neighbour=n.person AND resolved_at IS NOT NULL ORDER BY application_seq DESC LIMIT 1)
  JOIN revision_entities t ON t.person_id=n.person
  CROSS JOIN revisions r INDEXED BY enrichment_since ON r.id=t.revision_id
  WHERE r.application_seq > CASE WHEN n.page=n.person THEN base.seq
      ELSE coalesce(h.application_seq,prev.baseline,base.start) END
    AND r.housekeeping=0 AND r.author NOT GLOB 'bridge (*)' AND r.sweep=0
    AND CASE WHEN n.page=n.person THEN ${interactive} AND NOT ${run}
      WHEN r.application_seq>base.start THEN ${interactive} OR ${run}
      ELSE prev.entity_id IS NOT NULL AND r.uid IN (SELECT value FROM json_each(prev.revisions)) END
  )
  -- PERF-2: a neighbour's enrichment revision never leaves the query, to be classified (meaningful, below) only to be
  -- dropped by the filter. Keep the filter's precedence exactly: legacy (whoever made it), an answer carried out, the
  -- owner's, else not a run. The flags are worked out once, above, and only tested here.
  SELECT * FROM found WHERE own OR legacy OR answer OR author='owner' OR NOT enrichment
  ORDER BY own DESC,seq,entity`,
    )
    .all(JSON.stringify(seeds));
  if (!candidates.length) return [];
  const revisions = [...new Set(candidates.map((c) => c.rev))];
  const { own, connected, ordinaryChecks } = cache ? cache.read(svc, revisions) : meaningful(svc, revisions);
  // ADR 0160, amendment of 21 December 2026 (real changes): a check is for a
  // real change to a passage about the checked page. The owner's own edits
  // keep the rule above (any meaningful neighbour change, one hop). An
  // ordinary chat or an answer carried out keeps that rule for facts, links
  // and participations, but a prose change of theirs counts only when the
  // block's words changed. Amendment of 22 December 2026 (FB-132): an
  // enrichment run (or a cited check fix) raises no connected check at all;
  // its own page's due state keeps the `own` rule above. PERF-2: the SQL
  // already leaves those rows out; the line below stays as a guard.
  return candidates.filter((c) => {
    if (c.legacy) return true;
    const key = c.rev + ':' + c.person;
    if (c.own) return own.has(key);
    if (c.answer) return ordinaryChecks.has(key);
    if (c.author === 'owner') return connected.has(key);
    if (c.enrichment) return false;
    return ordinaryChecks.has(key);
  });
}

function proseChanged(edit: Edit) {
  if (edit.kind !== 'block') return false;
  const text = (s: BlockState | null) => (s && !s.deleted ? plainText(s.content) : '');
  return comparable(text(edit.before as BlockState | null)) !== comparable(text(edit.after as BlockState));
}

/** ADR 0160, amendment of 21 December 2026 (real changes): what a block edit
 * changed in words, and what it mentions. The words are the block's plain
 * text: plainText already drops mention markup, link targets and formatting
 * (a mention contributes its written words, a text run only its text), and
 * `comparable` drops dashes and spacing, so a link-only, formatting-only or
 * dash-only edit changes no words. A revision whose summary begins "Design
 * history removed (owner's rule" is design history, not canon, and counts
 * as changing no words at all. */
export interface BlockWords {
  changed: boolean;
  /** The entity uids the block mentions, before or after, by mention markup. */
  uids: string[];
  /** The block's plain text, before and after. */
  texts: string[];
}
export const DESIGN_HISTORY_PREFIX = "Design history removed (owner's rule";
export function isDesignHistory(summary: string | null | undefined) {
  return (summary ?? '').replace(/’/g, "'").startsWith(DESIGN_HISTORY_PREFIX);
}
export function blockWords(edit: Edit, designHistory = false): BlockWords {
  if (edit.kind !== 'block' || designHistory) return { changed: false, uids: [], texts: [] };
  const state = (s: BlockState | null) => (s && !s.deleted ? s : null);
  const before = state(edit.before as BlockState | null);
  const after = state(edit.after as BlockState);
  const texts = [before, after].map((s) => (s ? plainText(s.content) : ''));
  const changed = comparable(texts[0]) !== comparable(texts[1]);
  if (!changed) return { changed: false, uids: [], texts: [] };
  const uids = new Set<string>();
  for (const s of [before, after]) if (s) for (const uid of referencesOf(s.content).entities) uids.add(uid);
  return { changed: true, uids: [...uids], texts };
}

/** Whether a word-changed block mentions a page: by mention markup pointing
 * at the page or one of its lives, or by one of the page's names (its display
 * name, or a name or alias of it or a life) appearing in the block's words.
 * Names are read once per page and cached for the checker's lifetime. */
export class MentionChecker {
  private readonly names = new Map<number, string[]>();
  constructor(private readonly svc: WikiService) {}
  private namesOf(person: number) {
    let names = this.names.get(person);
    if (!names) {
      const ids = this.svc.db
        .prepare<[number, number], { id: number; name: string }>(
          'SELECT id,display_name name FROM entities WHERE id=? OR person_id=?',
        )
        .all(person, person);
      names = ids.map((r) => r.name);
      if (ids.length)
        names.push(
          ...this.svc.db
            .prepare<[string], { value: string }>(
              `SELECT value_text value FROM facts WHERE deleted=0 AND property IN ('name','alias')
               AND value_text IS NOT NULL AND subject_id IN (SELECT value FROM json_each(?))`,
            )
            .all(JSON.stringify(ids.map((r) => r.id)))
            .map((r) => r.value),
        );
      names = [...new Set(names.filter(Boolean))];
      this.names.set(person, names);
    }
    return names;
  }
  mentions(words: BlockWords, person: number) {
    if (!words.changed) return false;
    for (const uid of words.uids) {
      try {
        const e = this.svc.store.entity(uid);
        if ((e.person_id ?? e.id) === person) return true;
      } catch {
        // A mention of something since deleted names nobody here.
      }
    }
    const names = this.namesOf(person);
    return words.texts.some((text) =>
      names.some((name) => {
        const pattern = name
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\s+/g, '\\s+');
        return pattern && new RegExp(`(^|[^\\p{L}\\p{N}])${pattern}([^\\p{L}\\p{N}]|$)`, 'iu').test(text);
      }),
    );
  }
}

/** The journal classification the check derivation filters on: for each
 * revision and subject, whether the change counts for the page itself (own),
 * for a neighbour (connected), and whether an enrichment revision changed
 * prose or a description (prose). Exported for the #231 re-derivation pass
 * (enrichment-rederive.ts), which re-tests converted checks by this same
 * classification rather than a second reading of the rules. */
export function meaningful(svc: WikiService, revisions: number[]) {
  const own = new Set<string>();
  const connected = new Set<string>();
  const prose = new Set<string>();
  const words = new Set<string>();
  const ordinaryChecks = new Set<string>();
  const mentions = new Map<string, BlockWords>();
  const summaries = new Map(
    revisions.length
      ? svc.db
          .prepare<[string], { id: number; summary: string }>(
            'SELECT id,summary FROM revisions WHERE id IN (SELECT value FROM json_each(?))',
          )
          .all(JSON.stringify(revisions))
          .map((r) => [r.id, r.summary] as const)
      : [],
  );
  for (const row of journal(svc, revisions)) {
    const key = row.revision + ':' + row.person;
    const edit = readEdit(row);
    const scope = relevance(edit, row.subjectType);
    if (scope === 'own' || scope === 'both') own.add(key);
    if (scope === 'both') {
      connected.add(key);
      if (proseChanged(edit)) prose.add(key);
      const w = blockWords(edit, isDesignHistory(summaries.get(row.revision)));
      // The 21 December rules, for an ordinary chat or an answer carried
      // out: a prose change counts only when its words changed, while any
      // other meaningful change (a fact, a link, a participation) counts
      // as it did before.
      if (edit.kind !== 'block' || w.changed) ordinaryChecks.add(key);
      if (w.changed) {
        words.add(key);
        const held = mentions.get(key);
        if (held) {
          held.uids = [...new Set([...held.uids, ...w.uids])];
          held.texts = [...new Set([...held.texts, ...w.texts])];
        } else mentions.set(key, { ...w });
      }
    }
  }
  return { own, connected, prose, words, ordinaryChecks, mentions };
}

// Reuse the journal's exact eligibility rule for reverse invalidation. Edits
// to a document's owner or the membership of a life change the graph even
// when the author is a mechanical pass.
//
// PERF-2 (ADR 0160, amendment of 23 December 2026): an enrichment run's
// revision, its first time through the queue (`whole` false), changes no
// neighbour's checks (changesSince drops it for every neighbour), only the
// graph. So it queues its own page (invalidate's subjects) and the ends of
// the edges it changed. Mentions, fact references and typed links are marked
// by migration 0044's triggers (`enrichment_reference`, `_unreference`,
// `_link`, `_unlink`, which fire on every rewrite of a block's or fact's
// references, a retired document's lifted references and re-pointed links
// included). Two edges of `neighbourhood` are not: a shared event's or
// relationship's co-participants, queued here, and a fact that changed its
// subject (whatever refers to it now reaches another page), which takes the
// whole circle. An entity change (a retype, a life's membership), a moved
// document, an answer carried out, the owner's edit and a reclassified
// revision (`whole` true) take the whole circle, as before.
const narrowable = `${run} AND r.author<>'owner'
  AND NOT EXISTS (SELECT 1 FROM answer_outcome_revisions WHERE revision_id=r.id)`;
export function* affectedNeighbours(svc: WikiService, revision: number, whole = true) {
  const meta = svc.db
    .prepare<[number], { eligible: number; narrow: number }>(
      `SELECT r.housekeeping=0 AND r.author NOT GLOB 'bridge (*)' eligible, ${narrowable} narrow
       FROM revisions r WHERE r.id=?`,
    )
    .get(revision);
  const eligible = !!meta?.eligible;
  const narrow = !whole && !!meta?.narrow;
  const people = new Set<number>();
  const events = new Set<number>();
  // Only the dedicated reader may keep a cursor between turns. In-memory
  // fixtures share their connection with callers (including handouts).
  const rows = journal(svc, [revision]);
  for (const row of svc.db.readonly ? rows : [...rows]) {
    const edit = readEdit(row);
    const moved =
      row.kind === 'document' &&
      (edit.before as DocumentState | null)?.entity !== (edit.after as DocumentState).entity;
    if (row.kind === 'entity' || moved) people.add(row.person);
    else if (narrow) {
      if (row.kind === 'fact') {
        const before = edit.before as FactState | null;
        const after = edit.after as FactState;
        if (before && before.subject !== after.subject) people.add(row.person);
        else if (
          (row.subjectType === 'event' || row.subjectType === 'relationship') &&
          (before?.property === 'participant' || after.property === 'participant')
        )
          events.add(row.person);
      }
    } else if (eligible && relevance(edit, row.subjectType) === 'both') people.add(row.person);
    yield;
  }
  if (events.size) {
    const participants = svc.db.prepare<[number, number], { id: number }>(
      `SELECT DISTINCT coalesce(e.person_id,e.id) id FROM facts f JOIN entities e ON e.id=f.value_entity
       WHERE f.subject_id IN (SELECT id FROM entities WHERE id=? OR person_id=?)
         AND f.property='participant' AND f.deleted=0`,
    );
    for (const event of events) for (const { id } of participants.all(event, event)) yield id;
  }
  // Bound the materialised graph to a few seeds. A single hub can still
  // reach thousands of pages, so also stop between individual neighbours.
  const seeds = [...people];
  for (let i = 0; i < seeds.length; i += 8) {
    yield* neighbours(svc, seeds.slice(i, i + 8));
  }
}

/** Limit the diff to the changed neighbour and its lives, even for a batch revision. */
export function connectedChange(
  svc: WikiService,
  wiki: string,
  page: number,
  entity: string,
  revisions: string[],
  baseline: number,
) {
  const revision = revisions.at(-1)!;
  const rev = svc.revisionOf(wiki, revision);
  const person = svc.store.entity(entity).id;
  const say = svc.sayer(rev.wiki_id);
  const passages = svc.db
    .prepare<[number, number, number, number], { document: string; block: string; text: string }>(
      `SELECT DISTINCT d.uid document,b.uid block,b.text FROM entities target
 CROSS JOIN refs r ON r.to_kind='entity' AND r.to_id=target.id AND r.from_kind='block' AND r.rel='mention'
 JOIN blocks b ON b.id=r.from_id AND b.deleted=0 JOIN documents d ON d.id=b.document_id AND d.deleted=0
 JOIN entities x ON x.id=d.entity_id AND x.deleted=0
 WHERE (target.id=? OR target.person_id=?) AND (x.id=? OR x.person_id=?) ORDER BY d.id,b.position,b.id`,
    )
    .all(person, person, page, page);
  const rows: Edit[] = [];
  // Pick items from the uncited meaningful edits, then compare the actual
  // endpoints, including intervening repairs, reversions and later moves.
  const ids = svc.db
    .prepare<[string], { id: number }>(
      'SELECT r.id FROM revisions r WHERE uid IN (SELECT value FROM json_each(?))',
    )
    .all(JSON.stringify(revisions));
  const endpoints = svc.db.prepare<[ItemKind, number, number], { before: string | null; after: string }>(`
    SELECT c.before,c.after FROM changes c JOIN revisions r ON r.id=c.revision_id
    WHERE c.item_kind=? AND c.item_id=? AND r.application_seq>?
    ORDER BY r.application_seq,c.id`);
  const seen = new Set<string>();
  for (const item of journal(
    svc,
    ids.map((r) => r.id),
  )) {
    // ADR 0160, amendment of 22 December 2026 (FB-132): an enrichment run
    // raises no check, so a check cites one only as a converted (legacy)
    // reason; its items are shown like any other source's.
    if (item.person !== person) continue;
    const key = item.kind + ':' + item.id;
    if (seen.has(key) || relevance(readEdit(item), item.subjectType) !== 'both') continue;
    seen.add(key);
    const images = endpoints.all(item.kind, item.id, baseline);
    const edit = readEdit({ ...item, before: images[0]!.before, after: images.at(-1)!.after });
    if (!edit.before && edit.after.deleted) continue;
    if (relevance(edit, item.subjectType) === 'both') rows.push(edit);
    if (rows.length > 12) break;
  }
  const diff = rows.slice(0, 12).map((row) => {
    const { before, after } = row;
    const uid = svc.store.uidOf(row.kind, row.id);
    const change = { kind: row.kind, uid, before, after };
    if (row.kind === 'block' || row.kind === 'fact') {
      const render = (s: ItemState | null, past: boolean) =>
        !s || s.deleted
          ? ''
          : row.kind === 'block'
            ? say.blockText((s as BlockState).content)
            : factSentence(s as FactState, say, past);
      const edit = textChange({ page: entity, before: render(before, true), after: render(after, false) });
      if (edit) return { uid, before: edit.before, after: edit.after };
    }
    return { uid, change: describeChange(change, say).slice(0, 600) };
  });
  return { entity, revision, revisions, summary: rev.summary, diff, more: rows.length > 12, passages };
}

export function checklistChanges(
  svc: WikiService,
  wikiId: number,
  type: string,
  previous: { type: string; checklist: number; fields: number },
) {
  const current = svc.store.typeDef(wikiId, type)!;
  const read = (version: number) => {
    const row = svc.db
      .prepare<[number, string, number], { definition: string }>(
        'SELECT definition FROM types WHERE wiki_id=? AND key=? AND version=?',
      )
      .get(wikiId, previous.type, version);
    return row ? (JSON.parse(row.definition) as TypeDefinition) : null;
  };
  const old = read(previous.fields);
  const lines = (d: TypeDefinition | null) =>
    d?.checklist
      ?.split('\n')
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  const was = lines(read(previous.checklist));
  const now = lines(current);
  return {
    newItems: now.filter((x) => !was.includes(x)),
    removedItems: was.filter((x) => !now.includes(x)),
    newFields: current.fields.filter((f) => !old?.fields.some((o) => o.key === f.key)),
    changedFields: current.fields.filter((f) =>
      old?.fields.some((o) => o.key === f.key && JSON.stringify(o) !== JSON.stringify(f)),
    ),
    removedFields:
      old?.fields.filter((o) => !current.fields.some((f) => o.key === f.key)).map((o) => o.key) ?? [],
    newStages: current.lifecycle?.filter((x) => !old?.lifecycle?.includes(x)) ?? [],
  };
}
