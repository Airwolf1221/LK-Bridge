/**
 * The wiki's store (W1, ADR 0104): rows, the canonical state of every versioned record, and the four writers every
 * change goes through, an operation's and a revert's alike. A writer takes a record's whole target state, derives what
 * is derived (a date's positions, a block's plain text), bumps the version, records the change with its state before
 * and after, and keeps the indexes current in the same transaction: references both ways, event anchors, full-text
 * search (triggers) and the as-of index (triggers). Nothing is rebuilt by scanning.
 *
 * The store is synchronous (better-sqlite3); callers own the transaction (`src/wiki/revisions.ts`).
 */
import type { Dashes } from './dashes.js';
import type { NameKind } from './name-kind.js';
import type { RevisionScope } from './scope.js';
import { nameOrder } from './name-order.js';
import type { Db } from '../db/open.js';
import type { RecurringSpec } from './recurring.js';
import { blockContentSchema, plainText, referencesOf, type BlockContent } from './content.js';
import {
  isSpan,
  anchorsOf,
  dateSpecSchema,
  DateProblem,
  POS_MAX,
  POS_MIN,
  rangeOf,
  WikiCalendar,
  withSeconds,
  type DateSpec,
  type Range,
} from './dates.js';
import { newUid, slugify, type UidKind } from './ids.js';
import { OPEN_QUESTION } from './question-state.js';
import { DATES_PLACED_AGAIN } from './answers.js';
import {
  narrativeJson,
  narrativeSchema,
  supersededSchema,
  type Narrative,
  type Superseded,
} from './narrative.js';
import {
  fieldOf,
  STARTER_TYPES,
  typeDefinitionSchema,
  type TypeDefinition,
  type ValueKind,
} from './types.js';
import type { CanonSettings } from './checks/canon.js';

// ----------------------------------------------------------------------------------------------------- errors

/** TOOL-10 (brief #343): words for a beginning or an end that a type without lifecycle stages may still be sent. */
const STAGE_WORDS = new Set([
  'founded',
  'founding',
  'established',
  'built',
  'created',
  'formed',
  'dissolved',
  'disbanded',
  'abolished',
  'destroyed',
  'fell',
  'ended',
]);

/** A value kind with its article: “an enum”, “a text”. */
const kindWords = (kind: string): string => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`;

/** TOOL-10: the form a value of a kind is sent in. */
function valueForm(kind: string, values?: readonly string[]): string {
  switch (kind) {
    case 'enum':
      return `{enum: "${values?.[0] ?? '…'}"}`;
    case 'entity':
      return '{entity: "e_…" or its name}';
    case 'date':
      return '{date: "…"} in the world’s calendar';
    case 'recurring':
      return '{recurring: "…"}';
    case 'number':
      return 'a number';
    default:
      return 'the words as a string';
  }
}

export type WikiErrorCode =
  | 'NOT_FOUND'
  | 'INVALID'
  | 'CONFLICT'
  | 'DATE_GONE'
  | 'DATE_LOOP'
  | 'NOT_A_FIELD'
  | 'IN_USE'
  | 'REVISION_STATE'
  | 'NOT_HOUSEKEEPING'
  /** W3b: a live check refused the revision (a reference to something deleted). */
  | 'INTEGRITY'
  /** W3b: proper names in the revision's prose that are not yet linked, made stubs or marked "not an entity". */
  | 'NAMES_UNRESOLVED'
  /** W3b: a new entity's name is a near-duplicate of an existing one (confirm with `distinct: true`). */
  | 'NEAR_DUPLICATE'
  /** W3b: the live wiki refuses writes in shadow mode. */
  | 'WIKI_SHADOW'
  /** W3b: the import refuses to write into a primary wiki unless told to rebuild it (with the owner's confirmation). */
  | 'WIKI_PRIMARY'
  /** W4b.1: the Drafting Gate: a chapter's plan has its Question Gate open (override with a recorded reason). */
  | 'GATE_OPEN'
  /** W5a (ADR 0133): an agent's change to an image's authority, or a note marked canon, cites no ruling of the owner's. */
  | 'RULING_REQUIRED'
  /** W4f (ADR 0135): a start in shadow over a wiki that has been primary (the way back to shadow is retired). */
  | 'SHADOW_AFTER_PRIMARY'
  /** W4f (ADR 0135, FB-028): an order of names that contradicts their dates, or goes round. */
  | 'ORDER_CONTRADICTS'
  /** TOOL-2: an event given a second date, or its dates put in an order. */
  | 'ONE_DATE'
  /** FB-152 (issue #310): a person put in an event twice (the same record, or the person and one of the lives). */
  | 'PARTICIPANT_TWICE'
  /** W4f (ADR 0135): a type change that existing facts depend on (counted, and where). */
  | 'TYPE_IN_USE'
  /** W4f (ADR 0135): an agent's feedback status change or edit without the owner's words asking for it. */
  | 'OWNER_WORDS_REQUIRED'
  /** W4g (ADR 0136, FB-044): a fact named for a change that is not the named entity's (nor its person's or lives'). */
  | 'FACT_NOT_OF_ENTITY'
  /** W4g (ADR 0136, FB-047): Markdown that would store a mention inside a mention's words, or two that overlap. */
  | 'MENTION_NESTED'
  /** W4g.2 (ADR 0138, FB-053): a write asked of a connection that may only read. */
  | 'READ_ONLY'
  /** W5c (ADR 0142): a change to a map's geometry, style or existence asked by an agent (the owner draws). */
  | 'OWNER_ONLY'
  /** FB-140 (ADR 0162): a revert that would bring back an image deleted for good. */
  | 'IMAGE_DELETED'
  /** FB-148: an image's title that holds the artist (the artist goes in its credits). */
  | 'ARTIST_IN_TITLE'
  /** WRITE-6 (issue #304): an agent's edit swaps a heading for a passage, or a passage for a heading (allowTypeChange). */
  | 'TYPE_CHANGE'
  /** TOOL-9 (brief #342, ADR 0170): a sweep run or a draft that another connection began (only it, or the owner). */
  | 'ANOTHER_CONNECTION';

export class WikiError extends Error {
  constructor(
    readonly code: WikiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'WikiError';
  }
}

// ------------------------------------------------------------------------------------------- canonical states

/** A fact's value, as stored in history and returned by the service. */
export type FactValue =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'entity'; readonly entity: string }
  | { readonly kind: 'date'; readonly date: DateSpec }
  | { readonly kind: 'number'; readonly number: number }
  | { readonly kind: 'enum'; readonly value: string }
  /** W4g.2 (ADR 0138): a date that recurs, kept as its parts (stored in value_date, with no position of its own). */
  | { readonly kind: 'recurring'; readonly recurring: RecurringSpec };

export type FactStatus = 'established' | 'deduction' | 'unresolved';

export interface FactState {
  readonly subject: string;
  readonly property: string;
  readonly nameKind?: NameKind;
  readonly role: string | null;
  readonly value: FactValue;
  readonly start: DateSpec | null;
  readonly end: DateSpec | null;
  readonly status: FactStatus;
  /** W4c.6 (ADR 0127): the unresolved point an explicitly unresolved fact cites (never a question). */
  readonly point: string | null;
  readonly contest: string | null;
  readonly document: string | null;
  readonly sources: readonly string[];
  readonly rulings: readonly string[];
  readonly deleted: boolean;
  /** W2a: why its dates are as they are, shown beside an as-of answer ("imported without dates"). Absent when none. */
  readonly note?: string;
  /**
   * W4g.2 (ADR 0138, FB-017): whose side an entity-valued fact was on (a battle's participant): words, or an entity.
   * Absent when none.
   */
  readonly side?: FactSide;
}

export type FactSide = { readonly text: string } | { readonly entity: string };

export interface EntityState {
  readonly dayOrder?: { day: string; rank: number };
  readonly type: string;
  readonly person: string | null;
  readonly ordinal: number | null;
  readonly slug: string;
  readonly displayName: string;
  readonly deleted: boolean;
  /** W3a: the entity it was merged into; absent when none. */
  readonly redirect?: string;
}

/** W2a, W2a.2 (ADR 0107): the kinds of document that belong to the wiki rather than to an entity. */
export const WIKI_DOCUMENT_KINDS = ['governance', 'guide', 'narrative'] as const;
export type WikiDocumentKind = (typeof WIKI_DOCUMENT_KINDS)[number];

/**
 * R2.2 (ADR 0152): an entity's description, a document of its own kind (one per entity, named “Description”): prose
 * with mentions, live checks and history like any document, kept out of the tab bar and the documents' order, at most
 * {@link DESCRIPTION_MAX_CHARS} characters.
 */
export const DESCRIPTION_KIND = 'description' as const;
export const DESCRIPTION_NAME = 'Description';
export const DESCRIPTION_MAX_CHARS = 1000;

export interface DocumentState {
  /** The entity it belongs to; null for a wiki-level document (governance, guide, narrative: W2a, W2a.2). */
  readonly entity: string | null;
  /** W2a: the kind of a wiki-level document; R2.2: `description` for an entity's description; absent for a tab. */
  readonly kind?: WikiDocumentKind | typeof DESCRIPTION_KIND;
  /** W2a.2: a wiki-level document's place (the indexes it sat under) and order; absent when none. */
  readonly folder?: string;
  readonly position?: number;
  readonly name: string;
  readonly scope: readonly string[];
  readonly deleted: boolean;
  /** W4b.1 (ADR 0120): a narrative document's fields (src/wiki/narrative.ts); absent when none. */
  readonly narrative?: Narrative;
  /** W4b.1: a wiki-level document superseded by the wiki (a LegendKeeper-era guide naming old tools); absent when not. */
  readonly superseded?: Superseded;
}

export interface BlockState {
  readonly document: string;
  readonly position: string;
  readonly content: BlockContent;
  readonly deleted: boolean;
}

export type ItemKind = 'entity' | 'fact' | 'document' | 'block';
export type ItemState = EntityState | FactState | DocumentState | BlockState;

/** The words an entity's address is made from: an incarnation's carries its life (`mehrana-al-azraq-life-2`). */
export const addressName = (name: string, ordinal: number | null): string =>
  ordinal !== null ? `${name} life ${ordinal}` : name;

/** Canonical JSON (sorted keys) for comparing two states. */
export function canonical(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

// --------------------------------------------------------------------------------------------------- rows

export interface WikiRow {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly calendar_version: number | null;
  /** W2a: the world's present as a date point (JSON), or null. */
  readonly present: string | null;
}

export interface EntityRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly type_key: string;
  readonly person_id: number | null;
  readonly ordinal: number | null;
  readonly slug: string;
  readonly display_name: string;
  readonly version: number;
  readonly deleted: number;
  readonly created_rev: number | null;
  readonly updated_rev: number | null;
  /** W3a: the entity it was merged into (it is then deleted, and resolves to that one). */
  readonly redirect_id: number | null;
}

export interface FactRow {
  readonly name_kind: NameKind | null;
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly subject_id: number;
  readonly property: string;
  readonly role: string | null;
  readonly value_kind: ValueKind;
  readonly value_text: string | null;
  readonly value_entity: number | null;
  readonly value_number: number | null;
  readonly value_date: string | null;
  readonly value_lo: number | null;
  readonly value_hi: number | null;
  readonly start_date: string | null;
  readonly end_date: string | null;
  readonly start_lo: number;
  readonly start_hi: number;
  readonly end_lo: number;
  readonly end_hi: number;
  readonly date_problem: number | null;
  readonly status: FactStatus;
  /** W4c.6 (ADR 0127): the unresolved point an explicitly unresolved fact cites (a fact never cites a question). */
  readonly point_id: number | null;
  readonly contest_id: number | null;
  readonly document_id: number | null;
  readonly sources: string;
  readonly rulings: string;
  readonly note: string | null;
  /** W4g.2 (ADR 0138): the side an entity-valued fact was on, words or an entity. */
  readonly side_text: string | null;
  readonly side_entity: number | null;
  readonly stale: number;
  readonly version: number;
  readonly deleted: number;
  readonly created_rev: number | null;
  readonly updated_rev: number | null;
}

export interface DocumentRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly entity_id: number | null;
  readonly kind: 'entity' | typeof DESCRIPTION_KIND | WikiDocumentKind;
  readonly name: string;
  readonly scope: string;
  readonly folder: string;
  readonly position: number | null;
  /** W4b.1: JSON (src/wiki/narrative.ts), or null. */
  readonly narrative: string | null;
  readonly superseded: string | null;
  readonly version: number;
  readonly deleted: number;
  readonly created_rev: number | null;
  readonly updated_rev: number | null;
}

export interface BlockRow {
  readonly id: number;
  readonly uid: string;
  readonly document_id: number;
  readonly position: string;
  readonly content: string;
  readonly text: string;
  readonly version: number;
  readonly deleted: number;
  readonly created_rev: number | null;
  readonly updated_rev: number | null;
}

export interface QuestionRow {
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly kind: 'open' | 'revert_overlap' | 'calendar_date';
  readonly text: string;
  readonly details: string;
  readonly state: 'open' | 'answered';
  readonly answer: string | null;
  readonly created_rev: number | null;
  readonly created_at: number;
  /** W4c.6 (ADR 0127): the point it asks about. */
  readonly point_id: number | null;
  /** W4c.6: the point it became (the import's unresolved material); no longer a question. */
  readonly became_point: number | null;
}

/** W4c.6 (ADR 0127): an unresolved point, what is not established about an entity. */
export interface PointRow {
  readonly narrowed_rev: number | null;
  readonly id: number;
  readonly uid: string;
  readonly wiki_id: number;
  readonly entity_id: number;
  readonly text: string;
  readonly state: 'open' | 'settled' | 'withdrawn';
  readonly settlement: string | null;
  readonly ruling_id: number | null;
  readonly settled_rev: number | null;
  readonly settled_at: number | null;
  readonly created_rev: number | null;
  readonly created_at: number;
  readonly from_question: number | null;
}

const TABLE: Record<ItemKind, string> = {
  entity: 'entities',
  fact: 'facts',
  document: 'documents',
  block: 'blocks',
};

const PREFIX_KIND: Record<
  string,
  'entity' | 'fact' | 'document' | 'block' | 'question' | 'ruling' | 'contest' | 'point'
> = {
  e: 'entity',
  f: 'fact',
  d: 'document',
  b: 'block',
  q: 'question',
  ru: 'ruling',
  c: 'contest',
  u: 'point',
};

/** The kind of record a uid names, from its prefix (null for a local `$ref` or anything else). */
export function kindOfUid(uid: string) {
  const m = /^([a-z]+)_/.exec(uid);
  return m ? (PREFIX_KIND[m[1]!] ?? null) : null;
}

export interface StoreOptions {
  readonly now?: () => number;
  /** Random bytes for uids (seeded in the fixture generator and the tests). */
  readonly random?: () => Buffer;
  /**
   * W3b (ADR 0114): run the live checks, the names check and the near-duplicate refusal on every revision but the
   * import's (the default). Off only where a world is generated in bulk (the fixture generator), never in the bridge.
   */
  readonly liveChecks?: boolean;
  /**
   * W7a.4 (ADR 0145): the owner's settings the canon checks read (LEGACY_ERA_MAP, CLEANUP_HEADING_PATTERNS,
   * CLEANUP_PHRASE_PATTERNS); the built-in defaults where absent. The bridge's runtime sets them (`WikiStore.canon`).
   */
  readonly canon?: CanonSettings;
  /**
   * Performance review, finding 8: the reader's render cache bound in characters
   * (WIKI_RENDER_CACHE_CHARS), read each time the cache trims itself; the built-in default where
   * absent. The bridge's runtime sets it (`WikiStore.renderCacheChars`).
   */
  readonly renderCacheChars?: () => number;
  /**
   * FB-140 (ADR 0162): the days an image waits in the bin before it is deleted for good (WIKI_IMAGE_BIN_DAYS), read
   * each time an image is put in the bin; 7 where absent. The bridge's runtime sets it (`WikiStore.imageBinDays`).
   */
  readonly imageBinDays?: () => number;
}

/** What one apply touched, for the cascade and the result. */
export interface Touched {
  /** Entities whose `date` fact changed: everything anchored to them is recomputed. */
  readonly events: Set<number>;
  /** Entities whose name facts changed: their current name and address are refreshed. */
  readonly names: Set<number>;
  /** Facts whose content changed (deductions citing them become stale). */
  readonly facts: Set<number>;
}

export const newTouched = (): Touched => ({ events: new Set(), names: new Set(), facts: new Set() });

// ------------------------------------------------------------------------------------------------- the store

export class WikiStore {
  /** Present only while applying a revision with subscribers. */
  scope: RevisionScope | undefined;
  readonly now: () => number;
  readonly liveChecks: boolean;
  /** W7a.4 (ADR 0145): the owner's canon settings (see StoreOptions), set by the bridge's runtime once it is attached. */
  canon: CanonSettings | null;
  /** Performance review, finding 8: the render cache's bound (see StoreOptions), set by the bridge's runtime once attached. */
  renderCacheChars: (() => number) | null;
  /** FB-140 (ADR 0162): the bin's wait in days (see StoreOptions), set by the bridge's runtime once attached. */
  imageBinDays: (() => number) | null;
  private readonly random: (() => Buffer) | undefined;
  private readonly calendars = new Map<string, WikiCalendar>();
  private readonly types = new Map<string, TypeDefinition | null>();
  private readonly stmt: ReturnType<WikiStore['prepare']>;

  constructor(
    readonly db: Db,
    options: StoreOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.liveChecks = options.liveChecks ?? true;
    this.canon = options.canon ?? null;
    this.renderCacheChars = options.renderCacheChars ?? null;
    this.imageBinDays = options.imageBinDays ?? null;
    this.random = options.random;
    cacheStatements(db);
    this.stmt = this.prepare();
  }

  private prepare() {
    const d = this.db;
    return {
      entityById: d.prepare<[number], EntityRow>('SELECT * FROM entities WHERE id = ?'),
      entityByUid: d.prepare<[string], EntityRow>('SELECT * FROM entities WHERE uid = ?'),
      factById: d.prepare<[number], FactRow>('SELECT * FROM facts WHERE id = ?'),
      factByUid: d.prepare<[string], FactRow>('SELECT * FROM facts WHERE uid = ?'),
      docById: d.prepare<[number], DocumentRow>('SELECT * FROM documents WHERE id = ?'),
      docByUid: d.prepare<[string], DocumentRow>('SELECT * FROM documents WHERE uid = ?'),
      blockById: d.prepare<[number], BlockRow>('SELECT * FROM blocks WHERE id = ?'),
      blockByUid: d.prepare<[string], BlockRow>('SELECT * FROM blocks WHERE uid = ?'),
      questionByUid: d.prepare<[string], QuestionRow>('SELECT * FROM questions WHERE uid = ?'),
      questionById: d.prepare<[number], QuestionRow>('SELECT * FROM questions WHERE id = ?'),
      pointByUid: d.prepare<[string], PointRow>('SELECT * FROM points WHERE uid = ?'),
      pointById: d.prepare<[number], PointRow>('SELECT * FROM points WHERE id = ?'),
      idByUid: {
        ruling: d.prepare<[string], { id: number }>('SELECT id FROM rulings WHERE uid = ?'),
        contest: d.prepare<[string], { id: number }>('SELECT id FROM contests WHERE uid = ?'),
      },
      uidById: {
        entity: d.prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE id = ?'),
        fact: d.prepare<[number], { uid: string }>('SELECT uid FROM facts WHERE id = ?'),
        document: d.prepare<[number], { uid: string }>('SELECT uid FROM documents WHERE id = ?'),
        block: d.prepare<[number], { uid: string }>('SELECT uid FROM blocks WHERE id = ?'),
        question: d.prepare<[number], { uid: string }>('SELECT uid FROM questions WHERE id = ?'),
        point: d.prepare<[number], { uid: string }>('SELECT uid FROM points WHERE id = ?'),
        contest: d.prepare<[number], { uid: string }>('SELECT uid FROM contests WHERE id = ?'),
      },
      eventDate: d.prepare<
        [number],
        { value_lo: number | null; value_hi: number | null; date_problem: number | null }
      >(
        "SELECT value_lo, value_hi, date_problem FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0 ORDER BY id LIMIT 1",
      ),
      eventDateFacts: d.prepare<[number], { id: number; value_date: string | null }>(
        "SELECT id, value_date FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0",
      ),
      anchoredTo: d.prepare<[number], { from_id: number }>(
        "SELECT from_id FROM refs WHERE to_kind = 'entity' AND to_id = ? AND rel = 'anchor' AND from_kind = 'fact'",
      ),
      sourcesOf: d.prepare<[number], { from_id: number }>(
        "SELECT from_id FROM refs WHERE to_kind = 'fact' AND to_id = ? AND rel = 'source' AND from_kind = 'fact'",
      ),
      deleteRefs: d.prepare<[string, number]>('DELETE FROM refs WHERE from_kind = ? AND from_id = ?'),
      insertRef: d.prepare<[string, number, string, number, string]>(
        'INSERT OR IGNORE INTO refs (from_kind, from_id, to_kind, to_id, rel) VALUES (?, ?, ?, ?, ?)',
      ),
      insertChange: d.prepare<[number, string, number, string | null, string | null, number | null, number]>(
        'INSERT INTO changes (revision_id, item_kind, item_id, before, after, before_version, after_version) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ),
      names: d.prepare<
        [number],
        { value_text: string; start_lo: number; end_hi: number; id: number; open_end: number }
      >(
        // W3a: an alias (a name an entity merged into this one went by) still finds it, but is not its name. W4d.3
        // (ADR 0130): nor is a retrospective name, given later by others: it never heads the page or makes the address.
        "SELECT value_text, start_lo, end_hi, id, end_date IS NULL AS open_end FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 AND ifnull(role, '') NOT IN ('alias', 'retrospective')",
      ),
      addressOf: d.prepare<[number, string], { entity_id: number }>(
        'SELECT entity_id FROM addresses WHERE wiki_id = ? AND slug = ?',
      ),
      insertAddress: d.prepare<[number, string, number]>(
        'INSERT OR IGNORE INTO addresses (wiki_id, slug, entity_id) VALUES (?, ?, ?)',
      ),
      setPositions: d.prepare<
        [number, number, number, number, number | null, number | null, number | null, number]
      >(
        'UPDATE facts SET start_lo = ?, start_hi = ?, end_lo = ?, end_hi = ?, value_lo = ?, value_hi = ?, date_problem = ? WHERE id = ?',
      ),
      markStale: d.prepare<[number]>("UPDATE facts SET stale = 1 WHERE id = ? AND status = 'deduction'"),
    };
  }

  uid(kind: UidKind): string {
    return newUid(kind, this.random);
  }

  // --------------------------------------------------------------------------------------------- wikis

  createWiki(slug: string, name: string, calendar: unknown): WikiRow {
    // Refuses a calendar the engine or the wiki cannot use. W4g.2 (ADR 0138): with seconds.
    const cal = new WikiCalendar(1, withSeconds(calendar));
    const now = this.now();
    return this.db.transaction(() => {
      const id = Number(
        this.db
          .prepare('INSERT INTO wikis (slug, name, calendar_version, created_at) VALUES (?, ?, 1, ?)')
          .run(slug, name, now).lastInsertRowid,
      );
      this.db
        .prepare(
          'INSERT INTO calendars (wiki_id, version, definition, note, created_at) VALUES (?, 1, ?, ?, ?)',
        )
        .run(id, JSON.stringify(cal.definition), 'the first calendar', now);
      for (const [key, def] of Object.entries(STARTER_TYPES))
        this.db
          .prepare(
            'INSERT INTO types (wiki_id, key, version, definition, approved, created_at) VALUES (?, ?, 1, ?, 0, ?)',
          )
          .run(id, key, JSON.stringify(def), now);
      return this.wikiById(id);
    })();
  }

  wikiById(id: number): WikiRow {
    const w = this.db.prepare<[number], WikiRow>('SELECT * FROM wikis WHERE id = ?').get(id);
    if (!w) throw new WikiError('NOT_FOUND', `No wiki ${id}.`);
    return w;
  }

  wikiBySlug(slug: string): WikiRow {
    const w = this.db.prepare<[string], WikiRow>('SELECT * FROM wikis WHERE slug = ?').get(slug);
    if (!w) throw new WikiError('NOT_FOUND', `No wiki “${slug}”.`);
    return w;
  }

  /** The wiki's current calendar (cached per version). */
  calendar(wikiId: number): WikiCalendar {
    const w = this.wikiById(wikiId);
    const key = `${wikiId}:${w.calendar_version}`;
    let c = this.calendars.get(key);
    if (!c) {
      const row = this.db
        .prepare<[number, number], { definition: string }>(
          'SELECT definition FROM calendars WHERE wiki_id = ? AND version = ?',
        )
        .get(wikiId, w.calendar_version!);
      if (!row) throw new WikiError('NOT_FOUND', `Wiki ${w.slug} has no calendar ${w.calendar_version}.`);
      c = new WikiCalendar(w.calendar_version!, JSON.parse(row.definition));
      this.calendars.set(key, c);
    }
    return c;
  }

  // --------------------------------------------------------------------------------------------- types

  /** The type definition facts are checked against: the newest approved version, else the newest draft. */
  typeDef(wikiId: number, key: string): TypeDefinition | null {
    const k = `${wikiId}:${key}`;
    if (this.types.has(k)) return this.types.get(k)!;
    const row = this.db
      .prepare<[number, string], { definition: string }>(
        'SELECT definition FROM types WHERE wiki_id = ? AND key = ? ORDER BY approved DESC, version DESC LIMIT 1',
      )
      .get(wikiId, key);
    const def = row ? typeDefinitionSchema.parse(JSON.parse(row.definition)) : null;
    this.types.set(k, def);
    return def;
  }

  /**
   * DASH-8 (#330): the version of the definition `typeDef` gives (the newest approved, else the newest draft); null when
   * there is no such type. A type change names it to be refused once the type has changed since.
   */
  typeVersion(wikiId: number, key: string): number | null {
    return (
      this.db
        .prepare<[number, string], { version: number }>(
          'SELECT version FROM types WHERE wiki_id = ? AND key = ? ORDER BY approved DESC, version DESC LIMIT 1',
        )
        .get(wikiId, key)?.version ?? null
    );
  }

  /** A new version of a type (adding a type or a field is an edit, not a release). */
  defineType(wikiId: number, key: string, definition: unknown, approved: boolean): number {
    const def = typeDefinitionSchema.parse(definition);
    const v =
      (this.db
        .prepare<[number, string], { v: number | null }>(
          'SELECT MAX(version) AS v FROM types WHERE wiki_id = ? AND key = ?',
        )
        .get(wikiId, key)?.v ?? 0) + 1;
    this.db
      .prepare(
        'INSERT INTO types (wiki_id, key, version, definition, approved, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(wikiId, key, v, JSON.stringify(def), approved ? 1 : 0, this.now());
    this.types.delete(`${wikiId}:${key}`);
    this.typeWrites++;
    return v;
  }

  /**
   * W4f (ADR 0135): every version of a type removed (a revert of the revision that added it, nothing of the type left).
   * Its versions are put back by writing the definition again (a revert of that revert).
   */
  removeType(wikiId: number, key: string): void {
    this.db.prepare('DELETE FROM types WHERE wiki_id = ? AND key = ?').run(wikiId, key);
    this.types.delete(`${wikiId}:${key}`);
    this.typeWrites++;
  }

  /**
   * W4f (ADR 0135): how many times a type was written since the store opened. A revision that changes a type and is then
   * rolled back (a preview, a refused apply) leaves the cache holding what was rolled back: the caller compares this
   * count before and after, and forgets the cache when it moved.
   */
  typeWrites = 0;

  /** W4f: forgets every cached type definition (they are read again from the wiki). */
  forgetTypes(): void {
    this.types.clear();
  }

  // --------------------------------------------------------------------------------------------- lookups

  entity(ref: string | number): EntityRow {
    const r = typeof ref === 'number' ? this.stmt.entityById.get(ref) : this.stmt.entityByUid.get(ref);
    if (!r) throw new WikiError('NOT_FOUND', `No entity ${ref}.`);
    return r;
  }
  fact(ref: string | number): FactRow {
    const r = typeof ref === 'number' ? this.stmt.factById.get(ref) : this.stmt.factByUid.get(ref);
    if (!r) throw new WikiError('NOT_FOUND', `No fact ${ref}.`);
    return r;
  }
  document(ref: string | number): DocumentRow {
    const r = typeof ref === 'number' ? this.stmt.docById.get(ref) : this.stmt.docByUid.get(ref);
    if (!r) throw new WikiError('NOT_FOUND', `No document ${ref}.`);
    return r;
  }
  block(ref: string | number): BlockRow {
    const r = typeof ref === 'number' ? this.stmt.blockById.get(ref) : this.stmt.blockByUid.get(ref);
    if (!r) throw new WikiError('NOT_FOUND', `No block ${ref}.`);
    return r;
  }
  openQuestionsNaming(ids: readonly number[]) {
    return this.db
      .prepare<number[], { id: number; uid: string }>(
        `SELECT DISTINCT q.id, q.uid FROM question_items i JOIN questions q ON q.id = i.question_id
        WHERE i.item_kind = 'entity' AND i.item_id IN (${ids.map(() => '?').join(',')}) AND ${OPEN_QUESTION} ORDER BY q.id`,
      )
      .all(...ids);
  }
  /** FB-093. Only an open point belonging to another entity can hold up deletion.
   * Follow its live fact and passage ids. A mention in its wording is not a reference. */
  externalPoints(ids: readonly number[]) {
    const marks = ids.map(() => '?').join(',');
    return this.db
      .prepare<number[], { uid: string }>(
        `SELECT DISTINCT p.uid FROM points p JOIN point_items i ON i.point_id=p.id
        WHERE p.state='open' AND p.entity_id NOT IN (${marks}) AND (
          (i.item_kind='fact' AND i.item_id IN (SELECT id FROM facts WHERE subject_id IN (${marks}) AND deleted=0))
          OR (i.item_kind='block' AND i.item_id IN (SELECT b.id FROM blocks b JOIN documents d ON d.id=b.document_id
            WHERE d.entity_id IN (${marks}) AND b.deleted=0 AND d.deleted=0)))
       ORDER BY 1`,
      )
      .all(...ids, ...ids, ...ids)
      .map((r) => r.uid);
  }

  question(ref: string | number): QuestionRow {
    const r = typeof ref === 'number' ? this.stmt.questionById.get(ref) : this.stmt.questionByUid.get(ref);
    if (!r) throw new WikiError('NOT_FOUND', `No question ${ref}.`);
    return r;
  }
  point(ref: string | number): PointRow {
    const r = typeof ref === 'number' ? this.stmt.pointById.get(ref) : this.stmt.pointByUid.get(ref);
    if (!r) throw new WikiError('NOT_FOUND', `No unresolved point ${ref}.`);
    return r;
  }
  rulingId(uid: string): number {
    const r = this.stmt.idByUid.ruling.get(uid);
    if (!r) throw new WikiError('NOT_FOUND', `No ruling ${uid}.`);
    return r.id;
  }
  /**
   * WRITE-4 (ADR 0169): when a ruling was withdrawn (reverting the revision that made it), and by which revision; null
   * while it stands. A database at an older migration has no withdrawals.
   */
  rulingWithdrawal(ref: string | number): { revision: string; at: number } | null {
    if (!hasWikiTable(this.db, 'ruling_withdrawals')) return null;
    const id = typeof ref === 'number' ? ref : this.rulingId(ref);
    return (
      this.db
        .prepare<[number], { revision: string; at: number }>(
          `SELECT r.uid AS revision, w.withdrawn_at AS at FROM ruling_withdrawals w JOIN revisions r ON r.id = w.revision_id
            WHERE w.ruling_id = ?`,
        )
        .get(id) ?? null
    );
  }
  contestId(uid: string): number {
    const r = this.stmt.idByUid.contest.get(uid);
    if (!r) throw new WikiError('NOT_FOUND', `No contest ${uid}.`);
    return r.id;
  }
  uidOf(
    kind: 'entity' | 'fact' | 'document' | 'block' | 'question' | 'contest' | 'point',
    id: number,
  ): string {
    const r = this.stmt.uidById[kind].get(id);
    if (!r) throw new WikiError('NOT_FOUND', `No ${kind} ${id}.`);
    return r.uid;
  }

  /** The current version of a record (null when it does not exist). */
  versionOf(kind: ItemKind, uid: string): number | null {
    const r = this.db
      .prepare<[string], { version: number }>(`SELECT version FROM ${TABLE[kind]} WHERE uid = ?`)
      .get(uid);
    return r?.version ?? null;
  }

  // --------------------------------------------------------------------------------------------- states

  factState(f: FactRow): FactState {
    const value: FactValue =
      f.value_kind === 'text'
        ? { kind: 'text', text: f.value_text ?? '' }
        : f.value_kind === 'entity'
          ? { kind: 'entity', entity: this.uidOf('entity', f.value_entity!) }
          : f.value_kind === 'date'
            ? { kind: 'date', date: JSON.parse(f.value_date!) as DateSpec }
            : f.value_kind === 'number'
              ? { kind: 'number', number: f.value_number! }
              : f.value_kind === 'recurring'
                ? { kind: 'recurring', recurring: JSON.parse(f.value_date!) as RecurringSpec }
                : { kind: 'enum', value: f.value_text ?? '' };
    return {
      subject: this.uidOf('entity', f.subject_id),
      property: f.property,
      role: f.role,
      ...(f.name_kind ? { nameKind: f.name_kind } : {}),
      value,
      start: f.start_date ? (JSON.parse(f.start_date) as DateSpec) : null,
      end: f.end_date ? (JSON.parse(f.end_date) as DateSpec) : null,
      status: f.status,
      point: f.point_id !== null ? this.uidOf('point', f.point_id) : null,
      contest: f.contest_id !== null ? this.uidOf('contest', f.contest_id) : null,
      document: f.document_id !== null ? this.uidOf('document', f.document_id) : null,
      sources: JSON.parse(f.sources) as string[],
      rulings: JSON.parse(f.rulings) as string[],
      deleted: f.deleted === 1,
      ...(f.note !== null ? { note: f.note } : {}),
      ...(f.side_entity !== null
        ? { side: { entity: this.uidOf('entity', f.side_entity) } }
        : f.side_text !== null
          ? { side: { text: f.side_text } }
          : {}),
    };
  }

  entityState(e: EntityRow): EntityState {
    const dayOrder =
      e.type_key === 'event' &&
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='event_day_order'").get()
        ? this.db
            .prepare<[number], { day: string; rank: number }>(
              'SELECT day,rank FROM event_day_order WHERE event_id=?',
            )
            .get(e.id)
        : undefined;
    return {
      type: e.type_key,
      person: e.person_id !== null ? this.uidOf('entity', e.person_id) : null,
      ordinal: e.ordinal,
      ...(dayOrder ? { dayOrder } : {}),
      slug: e.slug,
      displayName: e.display_name,
      deleted: e.deleted === 1,
      ...(e.redirect_id !== null && e.redirect_id !== undefined
        ? { redirect: this.uidOf('entity', e.redirect_id) }
        : {}),
    };
  }

  documentState(d: DocumentRow): DocumentState {
    return {
      entity: d.entity_id !== null ? this.uidOf('entity', d.entity_id) : null,
      ...(d.kind !== 'entity' ? { kind: d.kind } : {}),
      ...(d.folder ? { folder: d.folder } : {}),
      ...(d.position !== null && d.position !== undefined ? { position: d.position } : {}),
      name: d.name,
      scope: JSON.parse(d.scope) as string[],
      deleted: d.deleted === 1,
      ...(d.narrative ? { narrative: JSON.parse(d.narrative) as Narrative } : {}),
      ...(d.superseded ? { superseded: JSON.parse(d.superseded) as Superseded } : {}),
    };
  }

  blockState(b: BlockRow): BlockState {
    return {
      document: this.uidOf('document', b.document_id),
      position: b.position,
      content: JSON.parse(b.content) as BlockContent,
      deleted: b.deleted === 1,
    };
  }

  stateOf(kind: ItemKind, id: number): ItemState {
    switch (kind) {
      case 'entity':
        return this.entityState(this.entity(id));
      case 'fact':
        return this.factState(this.fact(id));
      case 'document':
        return this.documentState(this.document(id));
      case 'block':
        return this.blockState(this.block(id));
    }
  }

  // --------------------------------------------------------------------------------------------- positions

  /** An event's positions: those of its `date` fact's value; null when it has none, or one the calendar lacks. */
  eventRange(eventId: number): Range | null {
    const r = this.stmt.eventDate.get(eventId);
    if (!r || r.value_lo === null || r.value_hi === null || r.date_problem !== null) return null;
    return { lo: r.value_lo, hi: r.value_hi };
  }

  private eventResolver(wikiId: number) {
    return (uid: string): Range | null => {
      const e = this.stmt.entityByUid.get(uid);
      if (!e || e.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No event ${uid}.`);
      return this.eventRange(e.id);
    };
  }

  /**
   * The derived positions of a fact's dates under the current calendar. Throws {@link DateProblem} for a date the
   * calendar does not have (the caller decides: refused on a write, a question after a calendar change).
   */
  positionsOf(
    wikiId: number,
    s: { start: DateSpec | null; end: DateSpec | null; value: DateSpec | null },
  ): { start: Range; end: Range; value: Range | null } {
    const cal = this.calendar(wikiId);
    const ev = this.eventResolver(wikiId);
    const start = s.start ? rangeOf(cal, s.start, ev) : { lo: POS_MIN, hi: POS_MIN };
    const end = s.end ? rangeOf(cal, s.end, ev) : { lo: POS_MAX, hi: POS_MAX };
    // Every moment its end could be is before every moment its start could be: a span that cannot be.
    if (end.hi <= start.lo || (s.end?.kind === 'unknown' && s.end.after && end.lo < start.lo))
      throw new DateProblem('DATE_INVALID', 'It ends before it begins.');
    return { start, end, value: s.value ? rangeOf(cal, s.value, ev) : null };
  }

  /** Whether event `from`'s date depends, through anchors, on event `target` (a loop if `target` anchors to `from`). */
  private anchorReaches(wikiId: number, from: number, target: number, seen = new Set<number>()): boolean {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    for (const f of this.stmt.eventDateFacts.all(from)) {
      if (!f.value_date) continue;
      for (const uid of anchorsOf(JSON.parse(f.value_date) as DateSpec)) {
        const e = this.stmt.entityByUid.get(uid);
        if (e && this.anchorReaches(wikiId, e.id, target, seen)) return true;
      }
    }
    return false;
  }

  // --------------------------------------------------------------------------------------------- history

  private record(
    rev: number,
    kind: ItemKind,
    id: number,
    before: ItemState | null,
    after: ItemState,
    bv: number | null,
    av: number,
  ) {
    this.stmt.insertChange.run(
      rev,
      kind,
      id,
      before ? JSON.stringify(before) : null,
      JSON.stringify(after),
      bv,
      av,
    );
  }

  /**
   * A slug no other entity of the wiki has had (an entity keeps its own former ones). W2a.2 (ADR 0107): when another
   * entity has the name's slug, the type qualifies it (`shenxia-polity` beside the place `shenxia`) before a number.
   */
  uniqueSlug(wikiId: number, name: string, entityId: number | null, qualifier?: string): string {
    const base = slugify(name);
    const q = qualifier ? slugify(qualifier) : '';
    // The type qualifies a name only where the address is taken by an entity of another type (Shenxia the place,
    // shenxia-polity the state); two of one type are numbered.
    const taken = this.stmt.addressOf.get(wikiId, base);
    const sameType =
      taken && taken.entity_id !== entityId && this.entity(taken.entity_id).type_key === qualifier;
    const tries = [base, ...(q && !sameType && !base.endsWith(`-${q}`) ? [`${base}-${q}`] : [])];
    for (const s of tries) {
      const owner = this.stmt.addressOf.get(wikiId, s);
      if (!owner || owner.entity_id === entityId) return s;
    }
    const stem = tries[tries.length - 1]!;
    for (let n = 2; ; n++) {
      const s = `${stem}-${n}`;
      const owner = this.stmt.addressOf.get(wikiId, s);
      if (!owner || owner.entity_id === entityId) return s;
    }
  }

  // --------------------------------------------------------------------------------------------- writers

  writeEntity(wikiId: number, rev: number, id: number | null, s: EntityState, uid?: string): EntityRow {
    if (!this.typeDef(wikiId, s.type))
      throw new WikiError(
        'INVALID',
        `This wiki has no type “${s.type}” (its types: ${this.typeKeys(wikiId).join(', ')}).`,
      );
    const person = s.person !== null ? this.entity(s.person) : null;
    if (person && person.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No entity ${s.person}.`);
    const prev = id !== null ? this.entity(id) : null;
    const before = prev ? this.entityState(prev) : null;
    const redirect = s.redirect !== undefined ? this.entity(s.redirect).id : null;
    let rowId: number;
    if (prev) {
      this.db
        .prepare(
          'UPDATE entities SET type_key = ?, person_id = ?, ordinal = ?, slug = ?, display_name = ?, version = version + 1, deleted = ?, redirect_id = ?, updated_rev = ? WHERE id = ?',
        )
        .run(
          s.type,
          person?.id ?? null,
          s.ordinal,
          s.slug,
          s.displayName,
          s.deleted ? 1 : 0,
          redirect,
          rev,
          prev.id,
        );
      rowId = prev.id;
    } else {
      rowId = Number(
        this.db
          .prepare(
            'INSERT INTO entities (uid, wiki_id, type_key, person_id, ordinal, slug, display_name, deleted, created_rev, updated_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            uid ?? this.uid('e'),
            wikiId,
            s.type,
            person?.id ?? null,
            s.ordinal,
            s.slug,
            s.displayName,
            s.deleted ? 1 : 0,
            rev,
            rev,
          ).lastInsertRowid,
      );
    }
    if (s.dayOrder && s.type === 'event' && !s.deleted)
      this.db
        .prepare('INSERT OR REPLACE INTO event_day_order (event_id,day,rank) VALUES (?,?,?)')
        .run(rowId, s.dayOrder.day, s.dayOrder.rank);
    else if (before?.dayOrder) this.db.prepare('DELETE FROM event_day_order WHERE event_id=?').run(rowId);
    this.stmt.insertAddress.run(wikiId, s.slug, rowId);
    const row = this.entity(rowId);
    this.scope?.entity(row.uid, before, s);
    this.record(rev, 'entity', rowId, before, this.entityState(row), prev?.version ?? null, row.version);
    return row;
  }

  writeFact(
    wikiId: number,
    rev: number,
    id: number | null,
    s: FactState,
    touched: Touched,
    uid?: string,
  ): FactRow {
    if (s.nameKind && s.property !== 'name')
      throw new WikiError('INVALID', 'nameKind applies only to name facts.');
    const prev = id !== null ? this.fact(id) : null;
    const before = prev ? this.factState(prev) : null;
    const subject = this.entity(s.subject);
    if (subject.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No entity ${s.subject}.`);
    if (!s.deleted) this.checkField(wikiId, subject, s);
    const valueEntity = s.value.kind === 'entity' ? this.entity(s.value.entity) : null;
    if (valueEntity && valueEntity.wiki_id !== wikiId)
      throw new WikiError('NOT_FOUND', `No entity ${valueEntity.uid}.`);
    // W4g.2 (ADR 0138): a side qualifies an entity-valued fact (a participant), and names an entity of this wiki.
    if (s.side && s.value.kind !== 'entity' && !s.deleted)
      throw new WikiError(
        'INVALID',
        'A side says whose side an entity was on: give it only on a fact whose value is an entity (a participant).',
      );
    const sideEntity = s.side && 'entity' in s.side ? this.entity(s.side.entity) : null;
    if (sideEntity && sideEntity.wiki_id !== wikiId)
      throw new WikiError('NOT_FOUND', `No entity ${sideEntity.uid}.`);
    for (const d of [s.start, s.end, s.value.kind === 'date' ? s.value.date : null])
      if (d) dateSpecSchema.parse(d);
    // W4d.1 (ADR 0128): a span lasts; a fact's start and end are each one moment, and so are a birth and a death.
    if (!s.deleted) {
      for (const [d, which] of [
        [s.start, 'start'],
        [s.end, 'end'],
      ] as const)
        if (isSpan(d))
          throw new WikiError(
            'INVALID',
            `A fact's ${which} is one moment, not a span: give when it began as start and when it ended as end, or “between A and B” where the ${which} is only known to fall between them.`,
          );
      if (s.value.kind === 'date' && isSpan(s.value.date) && (s.property === 'born' || s.property === 'died'))
        throw new WikiError(
          'INVALID',
          `${s.property === 'born' ? 'A birth' : 'A death'} is a moment, not a span: give its date, or “between A and B” where it is only known to fall between them${s.property === 'died' ? '; a resuscitation is the death’s end (end)' : ''}.`,
        );
    }
    // An event's date anchored (through other events) to itself would never settle.
    if (s.property === 'date' && s.value.kind === 'date' && !s.deleted)
      for (const a of anchorsOf(s.value.date)) {
        const e = this.entity(a);
        if (this.anchorReaches(wikiId, e.id, subject.id))
          throw new WikiError(
            'DATE_LOOP',
            `${subject.display_name}'s date would be anchored, through ${e.display_name}, to itself.`,
          );
      }
    let pos;
    try {
      pos = this.positionsOf(wikiId, {
        start: s.start,
        end: s.end,
        value: s.value.kind === 'date' ? s.value.date : null,
      });
    } catch (e) {
      if (e instanceof DateProblem)
        throw new WikiError(e.code === 'DATE_INVALID' ? 'INVALID' : 'DATE_GONE', e.message, { code: e.code });
      throw e;
    }
    // W4d.3 (ADR 0130): a death's end is its resuscitation, which follows it.
    if (s.property === 'died' && !s.deleted && s.end && pos.value && pos.end.hi <= pos.value.lo)
      throw new WikiError(
        'INVALID',
        'A death’s end is the resuscitation, and comes after the death: give a later end, or none if it was final.',
      );
    const pointId = s.point !== null ? this.point(s.point).id : null;
    const contestId = s.contest !== null ? this.contestId(s.contest) : null;
    const documentId = s.document !== null ? this.document(s.document).id : null;
    const sources = s.sources.map((u) => this.fact(u));
    const rulings = s.rulings.map((u) => this.rulingId(u));
    // Older migration fixtures can still write an unclassified name before 0038.
    const writeKind = !!(s.nameKind || prev?.name_kind);
    const cols = [
      subject.id,
      s.property,
      s.role,
      s.value.kind,
      s.value.kind === 'text' ? s.value.text : s.value.kind === 'enum' ? s.value.value : null,
      valueEntity?.id ?? null,
      s.value.kind === 'number' ? s.value.number : null,
      s.value.kind === 'date'
        ? JSON.stringify(s.value.date)
        : s.value.kind === 'recurring'
          ? JSON.stringify(s.value.recurring)
          : null,
      pos.value?.lo ?? null,
      pos.value?.hi ?? null,
      s.start ? JSON.stringify(s.start) : null,
      s.end ? JSON.stringify(s.end) : null,
      pos.start.lo,
      pos.start.hi,
      pos.end.lo,
      pos.end.hi,
      s.status,
      pointId,
      contestId,
      documentId,
      JSON.stringify(s.sources),
      JSON.stringify(s.rulings),
      s.note ?? null,
      s.side && 'text' in s.side ? s.side.text : null,
      sideEntity?.id ?? null,
      ...(writeKind ? [s.nameKind ?? null] : []),
      s.deleted ? 1 : 0,
    ] as const;
    let rowId: number;
    if (prev) {
      this.db
        .prepare(
          `UPDATE facts SET subject_id = ?, property = ?, role = ?, value_kind = ?, value_text = ?, value_entity = ?,
             value_number = ?, value_date = ?, value_lo = ?, value_hi = ?, start_date = ?, end_date = ?, start_lo = ?,
             start_hi = ?, end_lo = ?, end_hi = ?, status = ?, point_id = ?, contest_id = ?, document_id = ?,
             sources = ?, rulings = ?, note = ?, side_text = ?, side_entity = ?, ${writeKind ? 'name_kind = ?, ' : ''}deleted = ?, date_problem = NULL, stale = 0, version = version + 1, updated_rev = ?
           WHERE id = ?`,
        )
        .run(...cols, rev, prev.id);
      rowId = prev.id;
    } else {
      rowId = Number(
        this.db
          .prepare(
            `INSERT INTO facts (subject_id, property, role, value_kind, value_text, value_entity, value_number, value_date,
               value_lo, value_hi, start_date, end_date, start_lo, start_hi, end_lo, end_hi, status, point_id,
               contest_id, document_id, sources, rulings, note, side_text, side_entity, ${writeKind ? 'name_kind, ' : ''}deleted, uid, wiki_id, created_rev,
               updated_rev)
             VALUES (${writeKind ? '?, ' : ''}?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...cols, uid ?? this.uid('f'), wikiId, rev, rev).lastInsertRowid,
      );
    }
    // The reference index (both ways), for impact analysis.
    this.stmt.deleteRefs.run('fact', rowId);
    if (!s.deleted) {
      if (valueEntity) this.stmt.insertRef.run('fact', rowId, 'entity', valueEntity.id, 'value');
      if (sideEntity) this.stmt.insertRef.run('fact', rowId, 'entity', sideEntity.id, 'value');
      for (const f of sources) this.stmt.insertRef.run('fact', rowId, 'fact', f.id, 'source');
      for (const r of rulings) this.stmt.insertRef.run('fact', rowId, 'ruling', r, 'ruling');
      const anchors = new Set([
        ...anchorsOf(s.start),
        ...anchorsOf(s.end),
        ...(s.value.kind === 'date' ? anchorsOf(s.value.date) : []),
      ]);
      for (const a of anchors) this.stmt.insertRef.run('fact', rowId, 'entity', this.entity(a).id, 'anchor');
    }
    const row = this.fact(rowId);
    const after = this.factState(row);
    if (subject.type_key === 'event') this.scope?.add('events', after.subject);
    if (before) this.scope?.fact(row.uid, before, subject.type_key === 'image');
    this.scope?.fact(row.uid, after, subject.type_key === 'image');
    this.record(rev, 'fact', rowId, before, after, prev?.version ?? null, row.version);
    if (s.property === 'date' || before?.property === 'date') {
      touched.events.add(subject.id);
      // WRITE-5: a date that moved from one event to another (a merge, or its revert) leaves the event it left to be
      // recalculated as well: what counts from that event's date counts from what it holds now.
      if (before && before.subject !== s.subject && before.property === 'date')
        touched.events.add(this.entity(before.subject).id);
    }
    if (s.property === 'name' || before?.property === 'name') touched.names.add(subject.id);
    if (before && before.subject !== s.subject) touched.names.add(this.entity(before.subject).id);
    touched.facts.add(rowId);
    return row;
  }

  /**
   * W4d.3 (ADR 0130): why a fact would not fit its subject's type (the same words a write refuses with), or null. For
   * a retype: each fact is asked of the entity as it is after the change.
   */
  fieldProblem(wikiId: number, subject: EntityRow, s: FactState): string | null {
    try {
      this.checkField(wikiId, subject, s);
      return null;
    } catch (e) {
      if (e instanceof WikiError) return e.message;
      throw e;
    }
  }

  /** W4d.3: the keys of a wiki's types, in order. */
  typeKeys(wikiId: number): string[] {
    return this.db
      .prepare<[number], { key: string }>('SELECT DISTINCT key FROM types WHERE wiki_id = ? ORDER BY key')
      .all(wikiId)
      .map((r) => r.key);
  }

  /** TOOL-10: whether any of the wiki's types has this as a lifecycle stage. */
  private isStageAnywhere(wikiId: number, property: string): boolean {
    return this.typeKeys(wikiId).some((k) => this.typeDef(wikiId, k)?.lifecycle?.includes(property));
  }

  /** A fact's property must be a field of its subject's type, with the field's value kind and level. */
  private checkField(wikiId: number, subject: EntityRow, s: FactState) {
    const def = this.typeDef(wikiId, subject.type_key);
    const field = def ? fieldOf(def, s.property) : null;
    if (!def || !field) {
      // W5a (FB-023): a lifecycle stage (founded, dissolved…) is not a field: it is an event the entity takes part in.
      if (def?.lifecycle?.includes(s.property))
        throw new WikiError(
          'NOT_A_FIELD',
          `“${s.property}” is a lifecycle stage of the type “${subject.type_key}”, not a field: record it as an event (wiki_create type event, with its date) whose participant fact names ${subject.display_name} with role “${s.property}”. Its names are untouched: a ${subject.type_key} that is dissolved keeps the names it had.`,
        );
      // TOOL-10 (brief #343): a beginning or an end (founded, built, destroyed…) on a type without lifecycle stages is
      // still an event: say how it is recorded, not only that it is not a field.
      const event = STAGE_WORDS.has(s.property.toLowerCase()) || this.isStageAnywhere(wikiId, s.property);
      throw new WikiError(
        'NOT_A_FIELD',
        `“${s.property}” is not a field of the type “${subject.type_key}”${event ? `: when something began or ended is recorded as a dated event (wiki_create type event, with its date), whose participant fact names ${subject.display_name} with a role saying what happened` : ''}${def ? ` (its fields: name, ${def.fields.map((f) => f.key).join(', ')}; wiki_guide topic types says what each holds)` : ''}.`,
      );
    }
    if (field.value !== s.value.kind)
      // TOOL-10 (brief #343): “an”, and the form to send (with an enum's values).
      throw new WikiError(
        'INVALID',
        `“${s.property}” holds ${kindWords(field.value)} value, not ${kindWords(s.value.kind)}: send ${valueForm(field.value, field.values)}${field.value === 'enum' && field.values ? ` (one of ${field.values.join(', ')})` : ''}.`,
      );
    if (
      field.value === 'enum' &&
      s.value.kind === 'enum' &&
      field.values &&
      !field.values.includes(s.value.value)
    )
      throw new WikiError('INVALID', `“${s.property}” is one of ${field.values.join(', ')}.`);
    if (field.roles && s.role !== null && !field.roles.includes(s.role))
      throw new WikiError('INVALID', `“${s.property}” takes the roles ${field.roles.join(', ')}.`);
    if (field.entityTypes && s.value.kind === 'entity') {
      const t = this.entity(s.value.entity).type_key;
      if (!field.entityTypes.includes(t))
        throw new WikiError(
          'INVALID',
          `“${s.property}” points at a ${field.entityTypes.join(' or ')}, not a ${t}.`,
        );
    }
    // Design 1E: a person-level fact belongs to the person, an incarnation-level one to a life (where the type has lives).
    if (field.level === 'person' && subject.person_id !== null)
      throw new WikiError('INVALID', `“${s.property}” belongs to the person, not to one incarnation.`);
    if (field.level === 'incarnation' && def.incarnations === true) {
      const lives = this.db
        .prepare<[number], { uid: string }>(
          'SELECT uid FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
        )
        .all(subject.id)
        .map((l) => l.uid);
      throw new WikiError(
        'INVALID',
        `“${s.property}” belongs to one incarnation of ${subject.display_name}, not to the person${lives.length ? `: set it on a life (${lives.join(', ')})` : ''}.`,
      );
    }
  }

  writeDocument(
    wikiId: number,
    rev: number,
    id: number | null,
    s: DocumentState,
    uid?: string,
    dashes?: Dashes,
  ): DocumentRow {
    const description = s.kind === DESCRIPTION_KIND;
    const wikiLevel = s.kind !== undefined && !description;
    if (wikiLevel !== (s.entity === null))
      throw new WikiError(
        'INVALID',
        wikiLevel
          ? `A ${s.kind} document belongs to the wiki, not to an entity.`
          : 'A document belongs to an entity (only a governance, guide or narrative document belongs to the wiki).',
      );
    const entity = s.entity !== null ? this.entity(s.entity) : null;
    if (entity && entity.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No entity ${s.entity}.`);
    // W4b.1 (ADR 0120): a narrative document's fields, checked as data; only a narrative document has them.
    let narrative: string | null = null;
    if (s.narrative) {
      if (s.kind !== 'narrative')
        throw new WikiError('INVALID', 'Only a narrative document has narrative fields.');
      const r = narrativeSchema.safeParse(s.narrative);
      // A stored title at the input limit may be longer by the spaces we supplied.
      // Revalidate that case on a later edit or Revert without changing the stored words.
      if (
        !r.success &&
        !narrativeSchema.safeParse(
          Object.fromEntries(
            Object.entries(s.narrative).map(([k, v]) => [
              k,
              typeof v === 'string' ? v.replaceAll(' - ', '-') : v,
            ]),
          ),
        ).success
      )
        throw new WikiError(
          'INVALID',
          `Narrative fields: ${r.error.issues.map((i) => `${i.path.join('.') || 'fields'}: ${i.message}`).join('; ')}`,
        );
    }
    // Check the supplied lengths before adding separator spaces. Revert supplies stored states verbatim.
    const original = s;
    if (dashes) s = dashes.document(s);
    if (s.narrative) narrative = narrativeJson(s.narrative);
    let superseded: string | null = null;
    if (s.superseded) {
      if (!wikiLevel) throw new WikiError('INVALID', 'Only a wiki-level document is marked superseded.');
      superseded = narrativeJson(supersededSchema.parse(s.superseded));
    }
    const folder = s.folder ?? '';
    const prev = id !== null ? this.document(id) : null;
    const before = prev ? this.documentState(prev) : null;
    if (description && !s.deleted) {
      const other = this.db
        .prepare<[number, number], { id: number }>(
          "SELECT id FROM documents WHERE entity_id = ? AND kind = 'description' AND deleted = 0 AND id != ?",
        )
        .get(entity!.id, prev?.id ?? -1);
      if (other)
        throw new WikiError(
          'INVALID',
          `${entity!.display_name} already has a description: edit it rather than making another.`,
        );
    }
    if (!s.deleted && !description) {
      const taken = (name: string) =>
        entity
          ? this.db
              .prepare<[number, string, number], { id: number }>(
                "SELECT id FROM documents WHERE entity_id = ? AND kind = 'entity' AND name = ? AND deleted = 0 AND id != ?",
              )
              .get(entity.id, name, prev?.id ?? -1)
          : this.db
              .prepare<[number, string, string, string, number], { id: number }>(
                'SELECT id FROM documents WHERE wiki_id = ? AND entity_id IS NULL AND kind = ? AND folder = ? AND name = ? AND deleted = 0 AND id != ?',
              )
              .get(wikiId, s.kind!, folder, name, prev?.id ?? -1);
      // Two distinct titles can coincide after replacement. Keep both documents and their uids.
      if (original.name !== s.name || original.folder !== s.folder) {
        const base = s.name;
        for (let n = 2; taken(s.name); n++) s = { ...s, name: `${base} (${n})` };
      } else if (taken(s.name))
        throw new WikiError(
          'INVALID',
          `${entity ? entity.display_name : 'The wiki'} already has a ${entity ? '' : `${s.kind} `}document “${s.name}”${folder ? ` in ${folder}` : ''}.`,
        );
    }
    const kind = s.kind ?? 'entity';
    const position = s.position ?? null;
    let rowId: number;
    if (prev) {
      this.db
        .prepare(
          'UPDATE documents SET entity_id = ?, kind = ?, name = ?, scope = ?, folder = ?, position = ?, narrative = ?, superseded = ?, deleted = ?, version = version + 1, updated_rev = ? WHERE id = ?',
        )
        .run(
          entity?.id ?? null,
          kind,
          s.name,
          JSON.stringify(s.scope),
          folder,
          position,
          narrative,
          superseded,
          s.deleted ? 1 : 0,
          rev,
          prev.id,
        );
      rowId = prev.id;
    } else {
      rowId = Number(
        this.db
          .prepare(
            'INSERT INTO documents (uid, wiki_id, entity_id, kind, name, scope, folder, position, narrative, superseded, deleted, created_rev, updated_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            uid ?? this.uid('d'),
            wikiId,
            entity?.id ?? null,
            kind,
            s.name,
            JSON.stringify(s.scope),
            folder,
            position,
            narrative,
            superseded,
            s.deleted ? 1 : 0,
            rev,
            rev,
          ).lastInsertRowid,
      );
    }
    const row = this.document(rowId);
    if (before) this.scope?.document(row.uid, before);
    this.scope?.document(row.uid, s);
    this.record(rev, 'document', rowId, before, this.documentState(row), prev?.version ?? null, row.version);
    return row;
  }

  writeBlock(
    wikiId: number,
    rev: number,
    id: number | null,
    s: BlockState,
    uid?: string,
    dashes?: Dashes,
  ): BlockRow {
    const doc = this.document(s.document);
    if (doc.wiki_id !== wikiId) throw new WikiError('NOT_FOUND', `No document ${s.document}.`);
    let parsed = blockContentSchema.safeParse(s.content);
    if (!parsed.success && 'caption' in s.content && s.content.caption) {
      const check = blockContentSchema.safeParse({
        ...s.content,
        caption: s.content.caption.replaceAll(' - ', '-'),
      });
      if (check.success) parsed = { success: true, data: s.content };
    }
    if (!parsed.success)
      throw new WikiError(
        'INVALID',
        `The block does not fit the wiki's schema: ${parsed.error.issues[0]?.message ?? ''}`,
      );
    const content = dashes ? dashes.block(parsed.data, doc) : parsed.data;
    const refs = referencesOf(content);
    const entityIds = refs.entities.map((u) => this.entity(u).id);
    const factIds = refs.facts.map((u) => this.fact(u).id);
    const prev = id !== null ? this.block(id) : null;
    const before = prev ? this.blockState(prev) : null;
    const text = plainText(content);
    let rowId: number;
    if (prev) {
      this.db
        .prepare(
          'UPDATE blocks SET document_id = ?, position = ?, content = ?, text = ?, deleted = ?, version = version + 1, updated_rev = ? WHERE id = ?',
        )
        .run(doc.id, s.position, JSON.stringify(content), text, s.deleted ? 1 : 0, rev, prev.id);
      rowId = prev.id;
    } else {
      rowId = Number(
        this.db
          .prepare(
            'INSERT INTO blocks (uid, document_id, position, content, text, deleted, created_rev, updated_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            uid ?? this.uid('b'),
            doc.id,
            s.position,
            JSON.stringify(content),
            text,
            s.deleted ? 1 : 0,
            rev,
            rev,
          ).lastInsertRowid,
      );
    }
    this.stmt.deleteRefs.run('block', rowId);
    if (!s.deleted) {
      for (const e of entityIds) this.stmt.insertRef.run('block', rowId, 'entity', e, 'mention');
      for (const f of factIds) this.stmt.insertRef.run('block', rowId, 'fact', f, 'factref');
    }
    const row = this.block(rowId);
    this.scope?.block(row.uid, before, { ...s, content }, doc, refs.entities);
    this.record(rev, 'block', rowId, before, this.blockState(row), prev?.version ?? null, row.version);
    return row;
  }

  /** Writes any record from its state (a revert's restore). */
  writeState(wikiId: number, rev: number, kind: ItemKind, id: number, s: ItemState, touched: Touched): void {
    switch (kind) {
      case 'entity':
        this.writeEntity(wikiId, rev, id, s as EntityState);
        return;
      case 'fact':
        this.writeFact(wikiId, rev, id, s as FactState, touched);
        return;
      case 'document':
        this.writeDocument(wikiId, rev, id, s as DocumentState);
        return;
      case 'block':
        this.writeBlock(wikiId, rev, id, s as BlockState);
        return;
    }
  }

  // --------------------------------------------------------------------------------------------- after the operations

  /**
   * What follows from the operations, in the same transaction: everything anchored to a moved event is recalculated
   * (transitively: an event anchored to a moved event moves too), deductions whose sources changed are flagged, and
   * renamed entities get their current name and address.
   */
  settle(wikiId: number, rev: number, touched: Touched): { moved: number; stale: number } {
    let moved = 0;
    const queue = [...touched.events];
    const done = new Map<number, number>();
    while (queue.length > 0) {
      const ev = queue.shift()!;
      const n = (done.get(ev) ?? 0) + 1;
      if (n > 50) throw new WikiError('DATE_LOOP', 'Dates anchored to one another form a loop.');
      done.set(ev, n);
      for (const { from_id } of this.stmt.anchoredTo.all(ev)) {
        const f = this.fact(from_id);
        if (f.deleted) continue;
        const changed = this.recompute(wikiId, f, (fact, p) =>
          this.openDateQuestion(
            wikiId,
            rev,
            fact,
            'date_conflict',
            `After ${this.entity(ev).display_name}'s date changed, fact ${fact.uid} (${this.entity(fact.subject_id).display_name}: ${fact.property}) no longer fits: ${p.message} Its dates are kept as written; what should they be?`,
            { fact: fact.uid, event: this.entity(ev).uid, code: p.code },
          ),
        );
        if (changed) {
          this.scope?.tryRead(() => this.scope?.fact(f.uid, this.factState(f), false));
          moved++;
          if (f.property === 'date') queue.push(f.subject_id);
        }
      }
    }
    let stale = 0;
    for (const id of touched.facts)
      for (const { from_id } of this.stmt.sourcesOf.all(id)) {
        if (touched.facts.has(from_id)) continue;
        // WRITE-5: a deduction whose every source is back to exactly what it rested on is no longer flagged (its
        // finding closes when the checks look again); any other change to a source flags it.
        const back = this.restsOnSources(from_id);
        const changes = back
          ? this.db.prepare('UPDATE facts SET stale = 0 WHERE id = ? AND stale = 1').run(from_id).changes
          : this.stmt.markStale.run(from_id).changes;
        if (!back) stale += changes;
        if (changes)
          this.scope?.tryRead(() => {
            const f = this.fact(from_id);
            this.scope?.fact(f.uid, this.factState(f), false);
          });
      }
    for (const e of touched.names) this.refreshName(wikiId, rev, e);
    return { moved, stale };
  }

  /**
   * WRITE-5: whether a deduction's sources are each exactly as they were when the deduction was last written (a revert,
   * or an edit put back by hand). False for anything but a live deduction, or when the record of then is missing.
   */
  private restsOnSources(id: number): boolean {
    const f = this.fact(id);
    if (f.deleted || f.status !== 'deduction') return false;
    const written = this.db
      .prepare<[number], { id: number }>(
        "SELECT max(id) AS id FROM changes WHERE item_kind = 'fact' AND item_id = ?",
      )
      .get(id)?.id;
    if (written == null) return false;
    const then = this.db.prepare<[number, number], { after: string | null }>(
      "SELECT after FROM changes WHERE item_kind = 'fact' AND item_id = ? AND id < ? ORDER BY id DESC LIMIT 1",
    );
    const sources = JSON.parse(f.sources) as string[];
    if (!sources.length) return false;
    return sources.every((uid) => {
      const src = this.db.prepare<[string], FactRow>('SELECT * FROM facts WHERE uid = ?').get(uid);
      if (!src) return false;
      const was = then.get(src.id, written)?.after;
      return was != null && canonical(JSON.parse(was)) === canonical(this.factState(src));
    });
  }

  /**
   * Opens a question about a fact whose dates cannot be placed (a calendar change, or an event it is anchored to
   * moved), naming the fact; returns its id. The fact's stored dates are never changed.
   */
  openDateQuestion(
    wikiId: number,
    rev: number,
    f: FactRow,
    kind: 'calendar_date' | 'date_conflict',
    text: string,
    details: Record<string, unknown>,
  ): number {
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO questions (uid, wiki_id, kind, text, details, created_rev, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(this.uid('q'), wikiId, kind, text, JSON.stringify(details), rev, this.now()).lastInsertRowid,
    );
    this.db
      .prepare("INSERT INTO question_items (question_id, item_kind, item_id) VALUES (?, 'fact', ?)")
      .run(id, f.id);
    this.scope?.question(id);
    return id;
  }

  /**
   * Recomputes one fact's derived positions; true when they changed. A date that cannot be placed keeps (or opens,
   * through `onProblem`) a question; one that can be placed again answers it.
   */
  recompute(wikiId: number, f: FactRow, onProblem?: (f: FactRow, p: DateProblem) => number): boolean {
    let start: Range;
    let end: Range;
    let value: Range | null;
    let problem: number | null = null;
    const date = f.value_date ? (JSON.parse(f.value_date) as DateSpec) : null;
    try {
      const p = this.positionsOf(wikiId, {
        start: f.start_date ? (JSON.parse(f.start_date) as DateSpec) : null,
        end: f.end_date ? (JSON.parse(f.end_date) as DateSpec) : null,
        value: date,
      });
      ({ start, end, value } = p);
    } catch (e) {
      if (!(e instanceof DateProblem) || !onProblem) throw e;
      problem = f.date_problem ?? onProblem(f, e);
      // Never moved: the stored date stands; its position is unknown until the owner answers.
      start = f.start_date ? { lo: POS_MIN, hi: POS_MAX } : { lo: POS_MIN, hi: POS_MIN };
      end = f.end_date ? { lo: POS_MIN, hi: POS_MAX } : { lo: POS_MAX, hi: POS_MAX };
      // An ongoing duration has no dated occurrence until both evidence bounds can be placed again.
      value = date && date.kind !== 'ongoing' ? { lo: POS_MIN, hi: POS_MAX } : null;
    }
    const same =
      f.start_lo === start.lo &&
      f.start_hi === start.hi &&
      f.end_lo === end.lo &&
      f.end_hi === end.hi &&
      f.value_lo === (value?.lo ?? null) &&
      f.value_hi === (value?.hi ?? null) &&
      f.date_problem === problem;
    if (same) return false;
    if (f.date_problem !== null && problem === null)
      this.db
        .prepare(
          `UPDATE questions AS q SET state = 'answered', answer = ?, answered_at = ? WHERE id = ? AND ${OPEN_QUESTION}`,
        )
        .run(DATES_PLACED_AGAIN, this.now(), f.date_problem);
    this.stmt.setPositions.run(
      start.lo,
      start.hi,
      end.lo,
      end.hi,
      value?.lo ?? null,
      value?.hi ?? null,
      problem,
      f.id,
    );
    return true;
  }

  /**
   * The name fact that heads the entity's page (FB-133: the one a correction changes in place): in an order (W4f, ADR
   * 0135, FB-028), the last placed name that has not ended; otherwise an open-ended name fact, the latest begun. Aliases
   * and retrospective names never head it. Null when the entity has no name fact.
   */
  currentNameFact(entityId: number): { id: number; text: string } | null {
    const names = this.stmt.names.all(entityId);
    if (names.length === 0) return null;
    const order = nameOrder(this.db, entityId);
    if (order.ordered && order.current) return { id: order.current.id, text: order.current.value_text ?? '' };
    // A name still in use has no end written (W2a: a former name imported without dates ends at an unknown time, which
    // leaves its latest end open too).
    const written = names.filter((n) => n.open_end === 1);
    const open = written.length > 0 ? written : names.filter((n) => n.end_hi === POS_MAX);
    const pool = open.length > 0 ? open : names;
    pool.sort((a, b) => (open.length > 0 ? b.start_lo - a.start_lo : b.end_hi - a.end_hi) || b.id - a.id);
    return { id: pool[0]!.id, text: pool[0]!.value_text };
  }

  /** The entity's current name: an open-ended name fact, the latest begun; its address follows (old ones redirect). */
  refreshName(wikiId: number, rev: number, entityId: number): void {
    const e = this.entity(entityId);
    const current = this.currentNameFact(entityId);
    if (!current) return;
    const name = current.text;
    if (name === e.display_name) return;
    const slug = this.uniqueSlug(wikiId, addressName(name, e.ordinal), e.id, e.type_key);
    this.writeEntity(wikiId, rev, e.id, { ...this.entityState(e), displayName: name, slug });
  }

  /** W3a: an entity merged into another resolves to that one (following a chain of merges). */
  follow(e: EntityRow): EntityRow {
    let cur = e;
    for (let n = 0; cur.redirect_id !== null && cur.redirect_id !== undefined && n < 50; n++)
      cur = this.entity(cur.redirect_id);
    return cur;
  }

  /** Resolves a readable address (a current or a former one) to its entity: old names redirect. */
  entityByAddress(wikiId: number, slug: string): EntityRow | null {
    const a = this.stmt.addressOf.get(wikiId, slug);
    return a ? this.entity(a.entity_id) : null;
  }
}

export function maximumDatedPosition(db: Db, wikiId: number): number | null {
  return (
    db
      .prepare<[number, number, number], { hi: number | null }>(
        `SELECT MAX(x) AS hi FROM (
             SELECT MAX(value_hi) AS x FROM facts WHERE wiki_id = ? AND deleted = 0 AND value_hi < ${POS_MAX}
             UNION ALL SELECT MAX(end_hi) FROM facts WHERE wiki_id = ? AND deleted = 0 AND end_hi < ${POS_MAX}
             UNION ALL SELECT MAX(start_hi) FROM facts WHERE wiki_id = ? AND deleted = 0 AND start_hi < ${POS_MAX})`,
      )
      .get(wikiId, wikiId, wikiId)?.hi ?? null
  );
}

const CACHED = new WeakSet<Db>();
const STATEMENT_CACHES = new WeakMap<Db, Map<string, unknown>>();
const TABLES_PRESENT = new WeakMap<Db, Set<string>>();

/** WRITE-4 (ADR 0169): a withdrawn ruling's mark, as it is shown wherever the ruling is listed or cited. */
export function withdrawnRuling(w: { revision: string; at: number }): {
  by: string;
  on: string;
  note: string;
} {
  return {
    by: w.revision,
    on: new Date(w.at).toISOString().slice(0, 10),
    note: `Withdrawn by ${w.revision}, which reverted the revision that made it: kept for the record, never cited again.`,
  };
}

/**
 * WRITE-4 (ADR 0169): an SQL condition true while the ruling `alias.id` stands (not withdrawn by a revert). A database
 * at an older migration, without the withdrawals table, has every ruling standing.
 */
export function rulingStands(db: Db, alias = 'r'): string {
  return hasWikiTable(db, 'ruling_withdrawals')
    ? `NOT EXISTS (SELECT 1 FROM ruling_withdrawals rw WHERE rw.ruling_id = ${alias}.id)`
    : '1';
}

/**
 * Whether a wiki table exists yet. A database the migration runner opened has every table; one
 * built by hand at an older migration (as the conversion tests build) may not, and the stored
 * derivations of migration 0048 (the vocabulary's version, the sweep ranking, the timeline
 * maximum) are read through this, falling back to deriving where their store is absent. Only a
 * positive answer is remembered: a table a test creates later in the process is seen at once.
 */
export function hasWikiTable(db: Db, name: string): boolean {
  let set = TABLES_PRESENT.get(db);
  if (set?.has(name)) return true;
  const found =
    db
      .prepare<[string], { n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name)!.n > 0;
  if (found) {
    if (!set) TABLES_PRESENT.set(db, (set = new Set()));
    set.add(name);
  }
  return found;
}

/** The most statements one connection's cache holds (performance review, finding 9). */
const STATEMENT_CACHE_MAX = 4000;
/** SQL generated for one call: an IN list of four or more placeholders, whose length follows the input. */
const GENERATED_IN = /IN\s*\(\s*\?(?:\s*,\s*\?){3,}/i;

/** How many statements a connection's cache holds (for tests). */
export function statementCacheSize(db: Db): number {
  return STATEMENT_CACHES.get(db)?.size ?? 0;
}

/**
 * Prepares each SQL text once per connection and reuses the statement. The wiki prepares its queries where it uses
 * them; uncached, every call compiled a new statement whose native memory outlived it until a garbage collection the
 * small JavaScript heap rarely triggered: the harness's steady workload reached 620 MB resident, nearly all of it
 * statements. None of the wiki's statements is iterated or switched to pluck, raw or expand mode, which a shared
 * statement could not allow.
 *
 * Performance review, finding 9: the cache is bounded, and generated SQL is never cached. A query built for one
 * call with an IN list as long as its input would otherwise hold a compiled statement for every length ever seen,
 * growing the cache (and the native memory it pins) without limit; past the bound, new SQL is prepared uncached
 * rather than evicting the hot statements every caller shares.
 */
function cacheStatements(db: Db): void {
  if (CACHED.has(db)) return;
  CACHED.add(db);
  const prepare = db.prepare.bind(db);
  const cache = new Map<string, ReturnType<Db['prepare']>>();
  STATEMENT_CACHES.set(db, cache);
  (db as { prepare: Db['prepare'] }).prepare = ((sql: string) => {
    if (GENERATED_IN.test(sql)) return prepare(sql);
    let s = cache.get(sql);
    if (!s) {
      if (cache.size >= STATEMENT_CACHE_MAX) return prepare(sql);
      s = prepare(sql);
      cache.set(sql, s);
    }
    return s;
  }) as Db['prepare'];
}

export { POS_MAX, POS_MIN };
