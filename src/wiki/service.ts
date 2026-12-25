/**
 * The wiki's service layer (W1, ADR 0104): the TypeScript API W2's tools will call. No MCP tools and no HTTP routes yet.
 *
 * Read: an entity (by uid, by address current or former, or by any name it has ever had), a document's blocks, an
 * entity's state as of a date, everyone holding a property at a date, impact, search, a record's history, why a fact
 * stands, open questions, an institution's lifecycle. Write: open a revision (optionally in a workstream), add
 * operations, preview, apply, revert; `edit` wraps a single change in a revision. Calendars and types are versioned data.
 */
import { deletedImageName } from './images/bin.js';
import { replacementWords, type Dashes } from './dashes.js';
import { REVERTED_BY_SQL } from './reverted.js';
import {
  openWorkstream,
  workstreamChanged,
  changeWorkstream,
  listWorkstreams,
  workstreamView,
  type WorkstreamAction,
} from './workstreams.js';
import { commonFields, fieldOf } from './types.js';
import type { NameKind } from './name-kind.js';
import { NOT_WITHDRAWN, OPEN_QUESTION } from './question-state.js';
import type { RecurringSpec } from './recurring.js';
import { nameOrder, type OrderStanding } from './name-order.js';
import { collectionChangeWords } from './collection-store.js';
import { mapChangeWords } from './maps/model.js';
import { linksOf, eventSequence, type EventLinks } from './sequence.js';
import { timelineChangeWords } from './timeline-store.js';
import { typeChangeWords } from './type-changes.js';
import { previewConvert, type ConvertPreview } from './convert-field.js';
import type { Narrative, Superseded } from './narrative.js';
import {
  judge,
  judgeEventDate,
  describer,
  distinctNames,
  type Judgement,
  type UndatedContext,
  undatedContext,
} from './asof.js';
import { changedBy, LifeSpans } from './checks/live.js';
import { pronounsAt } from './pronouns.js';
import { NameDictionary } from './checks/names.js';
import { foldName, foldTypography, ftsSpellings } from './fold.js';
import {
  isSpan,
  datePointSchema,
  dateSpecSchema,
  type DatePoint,
  POS_MAX,
  POS_MIN,
  rangeOf,
  WikiCalendar,
  withSeconds,
  type DateSpec,
  type Range,
} from './dates.js';
import { openWikiDatabase, type OpenWikiOptions } from './db.js';
import { checkpointerOf, startCheckpointer } from './checkpointer.js';
import { entityImpact, impactOf, unlinkedText, type EntityImpact, type Impact } from './impact.js';
import { EMPTY as EMPTY_LOOSE_ENDS, looseEndsOfRevision, type LooseEnds } from './loose-ends.js';
import { viewHref, type WikiView } from './views.js';
import { RevisionScope } from './scope.js';
import { quietly, wikiChanged } from './events.js';
import { localRefs, Revisions, type ApplyResult, type Authorship, type Op } from './revisions.js';
import { operationWords, rulingWords, type OpNamer } from './op-words.js';
import { Findings, type FindingKind, type FindingRow } from './checks/findings.js';
import type { QuestionOptions } from './question-filter.js';
import { whoOf } from './review.js';
import { byParent } from './reverted.js';
import { Answers, CARRIES_OUT, TO_CARRY_OUT, type AnswerOutcome, type AnswerReset } from './answers.js';
import { DIFFERENT_EVENTS, reconcileSameEvents } from './checks/same-event.js';
import { createHash } from 'node:crypto';
import {
  canonical,
  hasWikiTable,
  maximumDatedPosition,
  rulingStands,
  withdrawnRuling,
  WikiError,
  WikiStore,
  type BlockRow,
  type EntityRow,
  type FactRow,
  type FactState,
  type ItemKind,
  type StoreOptions,
  type WikiDocumentKind,
  type WikiRow,
} from './store.js';
import type { BlockContent } from './content.js';
import { planEdit, type ConflictWhy, type EditPlan, type ReadCompare } from './edit.js';
import { currentMark, ReadHistory, takeReadMark } from './read-marks.js';
import type { BlockState, DocumentRow, DocumentState, ItemState } from './store.js';
import { previewRetire, retiredBy, type RetireInput, type RetirePreview } from './retire.js';
import {
  collapseChanges,
  describeChanges,
  isHousekeeping,
  stateWords,
  type RecordChange,
  type Sayer,
} from './wording.js';
import { blockMarkdown } from './markdown.js';
import { isPlaceholderName } from './placeholder-names.js';
import { writtenDateSpec } from './written-dates.js';
import { plainText, runsOf } from './content.js';
import type { MarkdownContext } from './markdown.js';
import type { Db } from '../db/open.js';
import { inDocumentOrder, isManual } from './document-order.js';

// ------------------------------------------------------------------------------------------------------ views

export interface FactView {
  readonly fact: string;
  readonly subject: string;
  readonly property: string;
  readonly nameKind?: NameKind;
  readonly role: string | null;
  /** The value as written: text, an entity's uid and current name, a date as written, a number or an enum value. */
  readonly value:
    | string
    | number
    | { readonly entity: string; readonly name: string }
    | { readonly date: DateSpec; readonly text: string }
    /** W4g.2 (ADR 0138): a recurring date, its parts and its words. */
    | { readonly recurring: RecurringSpec; readonly text: string };
  readonly start: string | null;
  /** W4g.2 (ADR 0138, FB-017): whose side an entity-valued fact was on (a participant's), words or an entity. */
  readonly side?: { readonly text: string } | { readonly entity: string; readonly name: string };
  readonly end: string | null;
  /** Established is the default and is never marked (design 3A). */
  readonly canon: 'established' | 'deduction' | 'unresolved';
  readonly sources?: readonly string[];
  /** A deduction one of whose sources changed since. */
  readonly stale?: true;
  /** W4c.6 (ADR 0127): the unresolved point an explicitly unresolved fact cites. */
  readonly point?: string;
  readonly contest?: string;
  readonly rulings?: readonly string[];
  readonly document?: string;
  /** Why its dates are as they are (W2a: "imported without dates"). */
  readonly note?: string;
}

export interface FactAt extends FactView, Judgement {}

export interface EntityView extends EventLinks {
  readonly uid: string;
  readonly type: string;
  readonly name: string;
  readonly address: string;
  readonly formerAddresses: readonly string[];
  readonly names: readonly {
    name: string;
    start: string | null;
    end: string | null;
    current: boolean;
    nameKind?: NameKind;
    /** W4d.3 (ADR 0130): given later by others, never lived under (“later known as”). */
    retrospective?: true;
    /** W4f (ADR 0135, FB-028): in an order of names, the name it came after (no date is claimed). */
    after?: string;
    /** W4f: the name fact. */
    fact: string;
    /** W4f: among names in an order, one with neither a date nor a place in it (“also known as”). */
    alsoKnownAs?: true;
  }[];
  readonly person: { uid: string; name: string } | null;
  readonly incarnations: readonly { uid: string; ordinal: number; name: string }[];
  /**
   * Its documents in order, those made from a LegendKeeper [INDEX] page last (W4a.1): `routing` marks them. They were
   * routing for the old repository, not a factual owner, and enrichment will retire them.
   */
  readonly documents: readonly { uid: string; name: string; scope: readonly string[]; routing: boolean }[];
  /**
   * R2.1 (ADR 0152): whether the documents are in automatic order (a Core document first, then A–Z) or the order the
   * owner arranged.
   */
  readonly documentOrder: 'automatic' | 'manual';
  /**
   * R2.2 (ADR 0152): its description (one to three sentences, at most 1,000 characters), a document of its own kind
   * kept out of `documents`; its blocks are passages like any other (edit them with wiki_edit). Null when it has none.
   */
  readonly description: DescriptionView | null;
}

/** R2.2 (ADR 0152): an entity's description: its document, its passages and its words. */
export interface DescriptionView {
  readonly document: string;
  readonly version: number;
  readonly blocks: readonly { uid: string; version: number; text: string }[];
  /** Its words, the passages joined (mentions as their words). */
  readonly text: string;
}

/** R2.2: a description's words cut at the end of a sentence at or before `max` characters (else at a word, with “…”). */
export function shortDescription(text: string, max = 200): string {
  const t = text.replace(/\s+/gu, ' ').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max + 1);
  const ends = [...head.matchAll(/[.!?…](?:["”’)\]]*)(?=\s|$)/gu)].map((m) => (m.index ?? 0) + m[0].length);
  const end = ends.filter((i) => i <= max).at(-1);
  if (end !== undefined && end >= 40) return t.slice(0, end);
  const cut = t.slice(0, max).replace(/\s+\S*$/u, '');
  return `${cut}…`;
}

export interface AsOf {
  readonly entity: { uid: string; type: string; currentName: string };
  readonly date: { text: string; lo: number; hi: number };
  /** The names it went by then (true or possibly); a retrospective name (W4d.3) never counts. */
  readonly names: readonly { name: string; truth: string; reason?: string }[];
  /**
   * W4d.1 (ADR 0128, item 6): the name it lived under at the date (one it certainly held then, else one it possibly
   * held), beside its present name; null when no name fact covers the date.
   */
  readonly livedName: string | null;
  readonly facts: readonly FactAt[];
  /** A person's lives, each with its own facts at the date. */
  readonly incarnations: readonly { uid: string; ordinal: number; name: string; facts: readonly FactAt[] }[];
  /** Relationships it takes part in, with the phase(s) that apply at the date. */
  readonly relationships: readonly {
    uid: string;
    name: string;
    role: string | null;
    participation: string;
    phases: readonly FactAt[];
  }[];
  /**
   * W2b (amendment E): dated events it (or one of its lives) took part in whose date falls within the asked date's
   * precision window (a year asked: the events of that year). Events, not facts.
   */
  readonly events: readonly {
    kind: 'event';
    uid: string;
    name: string;
    role: string | null;
    date: string;
    via: string;
    /** W4g.2 (ADR 0138, FB-017): the side it took part on, in words, when one is given. */
    side?: string;
    /**
     * W4d.1 (ADR 0128): whether it was going on (a span: true throughout) or happened (one moment) within the date:
     * true, or possibly when its date is not precise enough to say.
     */
    truth: 'true' | 'possibly';
  }[];
}

/** DASH-10: one row of `searchPage`. */
export type SearchPageRow =
  | {
      readonly kind: 'passage';
      readonly block: string;
      readonly document: string;
      readonly documentName: string;
      readonly entity: string | null;
      readonly entityName: string | null;
      readonly snippet: string;
    }
  | {
      readonly kind: 'feature';
      readonly feature: string;
      readonly name: string;
      readonly type: string;
      readonly map: string;
      readonly mapName: string;
      readonly entity: string | null;
    }
  | {
      /** FB-149 (ADR 0168): an open unresolved point whose words match. */
      readonly kind: 'point';
      readonly point: string;
      readonly entity: string;
      readonly entityName: string;
      readonly snippet: string;
    }
  | (FactView &
      FactMatch & {
        readonly kind: 'fact';
        /** The fact as stored, for judging it at a date. */
        readonly row: FactRow;
        readonly entityName: string;
        readonly formerly: boolean;
        readonly alsoKnownAs?: true;
        readonly retrospective?: true;
        readonly stub?: boolean;
      });

/**
 * FB-149 (ADR 0168): where a fact hit's words were found (its value, its note, its role; several when more than one),
 * and, for a note or role hit, a snippet of that note or role with the words in brackets.
 */
export interface FactMatch {
  readonly matchedIn: readonly ('value' | 'note' | 'role')[];
  readonly snippet?: string;
}

/** FB-149 (ADR 0168): the extra columns the fact-hit query adds to a fact row. */
interface FactHitRow extends FactRow {
  hit_rank: number;
  hit_art: number;
  hit_in: string;
}

export interface SearchHit {
  readonly blocks: readonly {
    block: string;
    document: string;
    documentName: string;
    /** Null for a wiki-level (governance) document. */
    entity: string | null;
    entityName: string | null;
    snippet: string;
  }[];
  readonly facts: readonly (FactView &
    FactMatch & {
      entityName: string;
      formerly: boolean;
      /** W4f (ADR 0135, FB-028): among names in an order, one with neither a date nor a place in it. */
      alsoKnownAs?: true;
      /** W5a (ADR 0133, FB-001): a name given later (in use from its start), never “formerly”. */
      retrospective?: true;
      stub?: boolean;
    })[];
  /** FB-035: documents whose scope (the lines saying what each covers) holds every word searched for. */
  readonly scopes?: readonly {
    document: string;
    documentName: string;
    entity: string | null;
    entityName: string | null;
    scope: readonly string[];
  }[];
  /** W5c.1 (ADR 0142): map features by name (a pin, label, region or path), with their map. */
  readonly mapFeatures?: readonly {
    feature: string;
    name: string;
    type: string;
    map: string;
    mapName: string;
    entity: string | null;
  }[];
  /**
   * FB-149: the lists cut at the limit (more of that kind matched after these), present only when one was. The next
   * page of each is at `offset + limit`.
   */
  /** FB-149 (ADR 0168): open unresolved points whose words match, each with its entity and a snippet. */
  readonly points?: readonly { point: string; entity: string; entityName: string; snippet: string }[];
  readonly more?: Partial<Record<'blocks' | 'facts' | 'points' | 'scopes' | 'mapFeatures', true>>;
}

/** A typed link (W2a.2): to an entity, a document of it, or a wiki-level document alone. */
export interface LinkView {
  readonly rel: 'depends_on' | 'related';
  readonly uid?: string;
  readonly name?: string;
  readonly type?: string;
  readonly document?: { readonly uid: string; readonly name: string; readonly kind: string };
  /** W2b (ADR 0108): a generated view of the wiki (the chronology), with the address `wiki_read` reads. */
  readonly view?: { readonly name: WikiView; readonly href: string };
}

/** W2b (ADR 0108, part 4 item 3): the wiki's generated chronology, a page of it. */
export interface ChronologyView {
  readonly view: 'chronology';
  readonly href: string;
  /** Dated events, in date order (the earliest moment each could be); `offset` and `limit` page them. */
  readonly total: number;
  readonly offset: number;
  readonly events: readonly {
    uid: string;
    name: string;
    date: string;
    participants: string[];
    /** W4d.1 (ADR 0128): it lasted (a span), drawn as a bar; absent for an event at one moment. */
    lasts?: true;
  }[];
  /** Events with no date, or an unknown one: listed beside the chronology, never placed on it. */
  readonly undated: { readonly count: number; readonly names: readonly string[] };
}

/**
 * A name compared as the service compares display names (case, accents and typographic variants ignored, punctuation
 * kept). DASH-10: `foldName`, the one fold every name lookup shares (`normName` in checks/names.ts builds on it).
 */
const normName = foldName;

/**
 * FB-141: the entities a draft creates, by `$ref`, each with the name a mention or a write tool may find it by (null: a
 * first life, found by its ref only, as a person and their life share a name).
 */
export type DraftEntities = ReadonlyMap<string, string | null>;

/** W3a: a revision as its author and the owner read it. */
export interface RevisionInWords {
  readonly revision: string;
  readonly author: string;
  readonly summary: string;
  readonly state: string;
  readonly housekeeping: boolean;
  readonly changes: string[];
  readonly impact: { item: string; dependents: number; typedLinks?: number; examples: string[] }[];
  /** W3b amendment: a draft's operations in words (numbered from 1, as remove and replace count them). */
  readonly operations?: string[];
  /** W3b.2: after a split (a document rehomed into an entity the revision creates), what to link to the new entity. */
  readonly toLink?: SplitFollowUp[];
  /**
   * W4g (ADR 0136, FB-047): each block the revision inserts or edits, as it will be stored: read back from the stored
   * form inside the preview and written as annotated Markdown, so what an agent previews is what it gets.
   */
  readonly stored?: { block: string; markdown: string }[];
}

/**
 * W3b.2 (ADR 0117): after a document is rehomed into a new entity, the existing mentions of the entity it left whose
 * words name the new one, and the unlinked text naming the new one (as wiki_impact finds it).
 */
export interface SplitFollowUp {
  readonly entity: string;
  readonly name: string;
  readonly left: { uid: string; name: string };
  readonly mentions: readonly { block: string; document: string; words: string }[];
  readonly unlinkedText: readonly {
    block: string;
    document: string;
    entityName: string | null;
    snippet: string;
  }[];
  readonly truncated: boolean;
}

/** W3a: a revision as the Wiki review page shows it. */
export interface ReviewRevision extends RevisionInWords {
  readonly reverts: string | null;
  /** W4a (ADR 0119, L3): every revision a revert of several together reverted, newest first. */
  readonly revertsTogether?: string[];
  readonly appliedAt: number | null;
  readonly createdAt: number;
  /** Changes left unsaid (a large revision is described by its first ones). */
  readonly more?: number;
  readonly revertedBy: string[];
  /** W3b (ADR 0114): the findings this revision's live checks found, open first. */
  readonly findings: FindingView[];
  readonly canRevert: boolean;
}

/** W3b (ADR 0114): a finding as agents and the Review page see it. */
export interface FindingView {
  readonly finding: string;
  readonly designHistory?: true;
  readonly kind: FindingKind;
  readonly state: 'open' | 'resolved' | 'dismissed';
  readonly text: string;
  readonly entity: string | null;
  readonly entityName: string | null;
  /** TOOL-8: listed for a person, the life it is on (its uid), when not the person's own record. */
  readonly life?: string;
  readonly item: { readonly kind: string; readonly uid: string } | null;
  /** The revision whose checks raised it (null: the import). */
  readonly raisedBy: string | null;
  /** The revision that resolved it, when one did. */
  readonly resolvedBy?: string;
  readonly resolvedWithoutRevision?: true;
  /** The owner's reason, when dismissed (and the agent's, for a sweep or same_event finding it resolved). */
  readonly reason?: string;
  /** W5b.2 (ADR 0141): a pair resolved as different events, still remembered: who said so, and when (the owner may reopen). */
  readonly different?: { readonly by: string; readonly at: number };
  /**
   * W5b.3 (ADR 0144): an occasion (a day's events joined by a participant in common): every event with its date and
   * participants, how many pairs within it are to decide, and the pairs within it raised for similar names.
   */
  readonly occasion?: {
    readonly events: readonly {
      readonly uid: string;
      readonly name: string;
      readonly date: string;
      readonly participants: readonly string[];
    }[];
    readonly pairs: number;
    readonly similar: readonly (readonly [string, string])[];
  };
  readonly createdAt: number;
}

/** W3b (ADR 0114): a question for the owner, with its answer once given (and the ruling it became). */
export interface QuestionView {
  readonly history?: AnswerReset[];
  readonly passages?: { uid: string; text: string }[];
  readonly missingDocuments?: number;
  readonly records?: {
    type?: string;
    owner?: string;
    document: number;
    uid: string;
    name: string;
    deleted: number;
  }[];
  readonly workstream?: { uid: string; title: string };
  readonly connection?: string;
  readonly question: string;
  readonly kind: string;
  readonly text: string;
  readonly sides?: string[];
  readonly context?: string;
  readonly items: string[];
  readonly state: 'open' | 'answered';
  /** Who asked: the author of the revision that raised it (an agent, a revert by the owner, the import). */
  readonly askedBy: string | null;
  readonly createdAt: number;
  readonly answer?: string;
  readonly answeredAt?: number;
  readonly answerVersion?: string;
  readonly ruling?: string;
  /** W4c.6 (ADR 0127): the unresolved point it asks about. */
  readonly point?: { readonly uid: string; readonly text: string; readonly state: PointView['state'] };
  /**
   * W5b.3 (ADR 0144): an answer the owner gave, and whether it has been carried out into the wiki (to_carry_out,
   * carried_out with its revisions, or nothing_to_change with the reason), who recorded it and when.
   */
  readonly carryOut?: AnswerOutcome;
  /** Item ids stay in history. The dashboard labels deleted entities separately. */
  readonly deletedItems?: string[];
  readonly withdrawn?: { readonly revision: string; readonly at: number; readonly reason?: string };
}

/**
 * W4c.6 (ADR 0127): an unresolved point: what is not established about an entity, the facts or blocks it concerns (and
 * the facts that cite it), who recorded it and when, and, once settled, what settled it, by which revision.
 */
export interface PointView {
  readonly point: string;
  readonly entity: { readonly uid: string; readonly name: string };
  readonly text: string;
  readonly state: 'open' | 'settled' | 'withdrawn';
  readonly items: readonly string[];
  /** W4e (ADR 0132): those of its items that are blocks of a retired document (kept, shown as in a retired document). */
  readonly retired?: readonly string[];
  readonly recordedBy: string | null;
  readonly recordedIn: string | null;
  readonly recordedAt: number;
  readonly settlement?: string;
  readonly settledIn?: string;
  readonly narrowedIn?: string;
  readonly withdrawnIn?: string;
  readonly settledAt?: number;
  readonly ruling?: string;
  /** The questions about it (open ones first). */
  readonly questions: readonly { readonly question: string; readonly text: string; readonly state: string }[];
}

/** W3a: an overlap question a revert left open, with both versions in words. */
export interface OverlapQuestion {
  readonly question: string;
  readonly text: string;
  readonly reverting: string;
  readonly kind: ItemKind | 'type' | 'point' | 'question' | 'record';
  readonly uid: string;
  readonly createdAt: number;
  /** What the revert would put back (the record before the reverted revision). */
  readonly earlier: string | null;
  /** What stands now: WRITE-4 (ADR 0169), the record as it is today, not as it was when the revert ran. */
  readonly now: string | null;
  readonly canPutBack: boolean;
  /**
   * WRITE-4 (ADR 0169): a token for what `now` shows; putting the earlier version back is refused, with the new text,
   * if the record has changed since (a block's words, or its deletion).
   */
  readonly nowVersion?: string;
}

/**
 * WRITE-4 (ADR 0169): a token for a record's state as an overlap question shows it (a block's words and whether it is
 * deleted; any other record's whole state), so putting an earlier version back can tell whether it changed since.
 */
export function overlapVersion(s: ItemState): string {
  const b = s as Partial<BlockState>;
  const shown = 'content' in b ? { content: b.content, deleted: b.deleted } : s;
  return createHash('sha256').update(canonical(shown)).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------------------------- the service

/**
 * W4g (ADR 0136, FB-027): why a death past its end still holds. A period includes its end, so a death's end is the
 * last moment dead: at a day's precision the last day dead (undone after it), at a time's, the moment it was undone.
 */
export function undoneReason(end: DateSpec, words: string | null): string {
  if (!words) return 'It happened, and was undone later: resuscitated. The person lives again.';
  const timed = end.kind === 'exact' && end.hour !== undefined;
  return timed
    ? `It happened, and was undone at ${words}: resuscitated then. The person lives again.`
    : `It happened, and was undone after ${words} (the last day dead): resuscitated. The person lives again.`;
}

/** WRITE-1 (ADR 0164): why a passage refused an agent's edit, in words. */
const CONFLICT_WHY: Record<ConflictWhy, string> = {
  changed: 'was changed by another edit since you read it, and your edit changes it too',
  deleted: 'was deleted by another edit since you read it, and your edit changes it',
  unread: 'did not exist yet when you read (your mark is older than it)',
  unmarked: 'changed in the last 24 hours, and your text carries no mark saying what you read',
  'left-out':
    'was changed by another edit since you read it, and your section edit leaves it out (it would be deleted)',
  'left-out-unmarked':
    'changed in the last 24 hours, and your section edit, which carries no mark, leaves it out (it would be deleted)',
};

export class WikiService {
  readonly store: WikiStore;
  readonly revisions: Revisions;

  constructor(db: Db, options: StoreOptions = {}) {
    this.store = new WikiStore(db, options);
    this.revisions = new Revisions(this.store);
  }

  /** Opens the wiki's own database (creating and migrating it) and the service over it. */
  static open(path: string, options: StoreOptions & OpenWikiOptions = {}): WikiService {
    const { db } = openWikiDatabase(path, options);
    // #389 (ADR 0172): the log is checkpointed by a worker, never inside a commit on the event loop.
    startCheckpointer(db);
    return new WikiService(db, options);
  }

  get db(): Db {
    return this.store.db;
  }

  close(): void {
    checkpointerOf(this.store.db)?.close();
    this.store.db.close();
  }

  // --------------------------------------------------------------------------------------------- wikis

  createWiki(slug: string, name: string, calendar: unknown): WikiRow {
    return this.store.createWiki(slug, name, calendar);
  }

  wiki(slug: string): WikiRow {
    return this.store.wikiBySlug(slug);
  }

  defineType(wiki: string, key: string, definition: unknown, o: { approved?: boolean } = {}): number {
    return this.store.defineType(this.wiki(wiki).id, key, definition, o.approved === true);
  }

  /**
   * The world's present (W2a, ADR 0105): the date "now" means in the world, e.g. Arkona's 5A 931. A fact current in
   * canon but imported without dates began at an unknown time by it; an as-of question without a date asks about it.
   */
  setPresent(wiki: string, present: DatePoint | null): void {
    const w = this.wiki(wiki);
    if (present !== null) {
      const p = datePointSchema.parse(present);
      rangeOf(this.store.calendar(w.id), p, () => null);
    }
    this.db
      .prepare('UPDATE wikis SET present = ? WHERE id = ?')
      .run(present === null ? null : JSON.stringify(present), w.id);
  }

  present(wiki: string): { date: DatePoint; text: string } | null {
    const w = this.wiki(wiki);
    if (w.present === null) return null;
    const date = JSON.parse(w.present) as DatePoint;
    return { date, text: describer(this.store, w.id).date(date) };
  }

  /**
   * A new calendar version (design 2A). Every derived position is recalculated; a date the new calendar does not have
   * becomes a question for the owner and is never moved. Returns how many positions changed and the questions opened.
   */
  setCalendar(
    wiki: string,
    definition: unknown,
    note = '',
  ): { version: number; recalculated: number; questions: string[] } {
    const w = this.wiki(wiki);
    // Each Age keeps the named day it began on in the version before (design 2A, changed 12 December 2026).
    const cal = new WikiCalendar(
      (w.calendar_version ?? 0) + 1,
      withSeconds(definition),
      w.calendar_version !== null ? this.store.calendar(w.id) : undefined,
    );
    const db = this.db;
    const write = () => {
      const version = cal.version;
      db.prepare(
        'INSERT INTO calendars (wiki_id, version, definition, note, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run(w.id, version, JSON.stringify(cal.definition), note, this.store.now());
      db.prepare('UPDATE wikis SET calendar_version = ? WHERE id = ?').run(version, w.id);
      const rev = Number(
        db
          .prepare(
            "INSERT INTO revisions (uid, wiki_id, author, summary, state, housekeeping, created_at, applied_at) VALUES (?, ?, 'calendar', ?, 'applied', 1, ?, ?)",
          )
          .run(
            this.store.uid('r'),
            w.id,
            `Calendar version ${version}${note ? `: ${note}` : ''}`,
            this.store.now(),
            this.store.now(),
          ).lastInsertRowid,
      );
      const questions: string[] = [];
      const onProblem = (f: FactRow, p: Error & { code?: string }) => {
        const id = this.store.openDateQuestion(
          w.id,
          rev,
          f,
          'calendar_date',
          `Calendar version ${version} no longer has a date of fact ${f.uid} (${this.store.entity(f.subject_id).display_name}: ${f.property}): ${p.message} The date is kept as written; what should it be?`,
          {
            fact: f.uid,
            start: f.start_date,
            end: f.end_date,
            value: f.value_date,
            code: p.code,
            calendarVersion: version,
          },
        );
        questions.push(this.store.uidOf('question', id));
        return id;
      };
      let recalculated = 0;
      const all = db.prepare<[number], { id: number }>(
        'SELECT id FROM facts WHERE wiki_id = ? AND deleted = 0 AND (start_date IS NOT NULL OR end_date IS NOT NULL OR value_date IS NOT NULL)',
      );
      const anchored = db.prepare<[number], { id: number }>(
        "SELECT DISTINCT f.id FROM facts f JOIN refs r ON r.from_kind = 'fact' AND r.from_id = f.id AND r.rel = 'anchor' WHERE f.wiki_id = ? AND f.deleted = 0",
      );
      // Pass 1: every dated fact. Later passes: anchored facts only, until their events stop moving.
      let ids = all.all(w.id).map((r) => r.id);
      for (let pass = 0; pass < 50 && ids.length > 0; pass++) {
        let changed = 0;
        for (const id of ids) if (this.store.recompute(w.id, this.store.fact(id), onProblem)) changed++;
        recalculated += changed;
        if (changed === 0) break;
        ids = anchored.all(w.id).map((r) => r.id);
      }
      // The ordinary write triggers only raise the maximum. Reset it even if no surviving date moved.
      if (hasWikiTable(db, 'timeline_maxima')) {
        const maximum = maximumDatedPosition(db, w.id);
        if (maximum === null) db.prepare('DELETE FROM timeline_maxima WHERE wiki_id = ?').run(w.id);
        else
          db.prepare('INSERT OR REPLACE INTO timeline_maxima (wiki_id, max_pos) VALUES (?, ?)').run(
            w.id,
            maximum,
          );
      }
      return { version, recalculated, questions };
    };
    // CAL-1 (ADR 0163): inside a caller's transaction (a start-up pass's), no savepoint of its own. SQLite updates every
    // dated fact's positions hundreds of times slower under a savepoint (measured on the 3x performance world: 0.6 s
    // in a plain transaction, 239 s under a savepoint), and the caller's transaction already keeps all or nothing.
    return db.inTransaction ? write() : db.transaction(write)();
  }

  // --------------------------------------------------------------------------------------------- resolving

  private entityRow(w: WikiRow, ref: string): EntityRow {
    if (/^e_[0-9a-z]{16}$/.test(ref)) {
      const e = this.store.entity(ref);
      if (e.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No entity ${ref}.`);
      return this.store.follow(e);
    }
    const byAddress = this.store.entityByAddress(w.id, ref);
    if (byAddress) return this.store.follow(byAddress);
    const byName = this.findByName(w, ref);
    if (byName.length === 1) return this.store.entity(byName[0]!.uid);
    if (byName.length > 1)
      throw new WikiError(
        'INVALID',
        `“${ref}” names ${byName.length} entities: ${byName.map((e) => `${e.name} (${e.uid})`).join(', ')}.`,
      );
    throw new WikiError('NOT_FOUND', `No entity “${ref}”.`);
  }

  /**
   * Entities a name means exactly (case and accents ignored). W3b.2 (ADR 0117): exact names win, in tiers, and the first
   * tier with an entity in it answers: an entity whose current name it is; else one that had it as a name; else one
   * with it as an alias (a placeholder alias, “None established”, is no name). Two in one tier are an ambiguity; the
   * rest (and, with `also`, entities whose name only begins with it, `Soraya bint al-Noor - Portrait`) are not.
   */
  private findByName(w: WikiRow, name: string): { uid: string; name: string }[] {
    return this.nameTiers(w, name).hits;
  }

  private nameTiers(
    w: WikiRow,
    name: string,
  ): { hits: { uid: string; name: string }[]; tier: number; others: { uid: string; name: string }[] } {
    // W4h (ADR 0147, FB-058): the name as written and folded (“Ak’thar”, “Akʼthar” and “Ak'thar” are one name), each
    // compared by `normName`, the one fold every name lookup shares.
    const phrases = [...new Set([ftsPhrase(name), ftsPhrase(foldTypography(name))])].filter(
      (x): x is string => x !== null,
    );
    if (!phrases.length) return { hits: [], tier: -1, others: [] };
    const q = phrases.join(' OR ');
    const norm = normName;
    const rows = this.db
      .prepare<
        [string, number],
        { uid: string; display_name: string; value_text: string; property: string; person_id: number | null }
      >(
        `SELECT DISTINCT e.uid, e.display_name, f.value_text, f.property, e.person_id FROM facts_fts
           JOIN facts f ON f.id = facts_fts.rowid JOIN entities e ON e.id = f.subject_id
         WHERE facts_fts MATCH ? AND f.property IN ('name', 'alias') AND f.deleted = 0 AND e.deleted = 0 AND f.wiki_id = ? LIMIT 200`,
      )
      .all(q, w.id);
    const want = norm(name);
    const tiers = [new Map<string, string>(), new Map<string, string>(), new Map<string, string>()];
    for (const r of rows) {
      if (norm(r.value_text) !== want) continue;
      if (r.property === 'alias' && isPlaceholderName(r.value_text)) continue;
      const tier = r.property === 'alias' ? 2 : norm(r.display_name) === want ? 0 : 1;
      tiers[tier]!.set(r.uid, r.display_name);
    }
    // A person and their own lives often share a name: the name means the person, in whichever tier the person is
    // (a renamed person keeps the old name as a former one while a life may still carry it as its current name).
    const persons = new Set(
      tiers
        .flatMap((t) => [...t.keys()])
        .map((u) => this.store.entity(u))
        .filter((e) => e.person_id === null)
        .map((e) => e.id),
    );
    for (const seen of tiers) {
      for (const u of [...seen.keys()]) {
        const e = this.store.entity(u);
        if (e.person_id !== null && persons.has(e.person_id)) seen.delete(u);
      }
    }
    const at = tiers.findIndex((t) => t.size > 0);
    if (at < 0) return { hits: [], tier: -1, others: [] };
    const list = (m: Map<string, string>) => [...m].map(([uid, n]) => ({ uid, name: n }));
    const hits = list(tiers[at]!);
    const taken = new Set(hits.map((h) => h.uid));
    const others: { uid: string; name: string }[] = [];
    for (const t of tiers.slice(at + 1))
      for (const o of list(t))
        if (!taken.has(o.uid)) {
          taken.add(o.uid);
          others.push(o);
        }
    return { hits, tier: at, others };
  }

  /**
   * W3a (ADR 0113): the entity a mention's target names: its uid, an address it has had, or a name it has ever held
   * (case and accents ignored). Never a guess: a name that finds no entity, or several, is refused naming the
   * candidates.
   */
  resolveMention(wiki: string, target: string): string {
    return this.resolveIn(wiki, target, false);
  }

  /** `resolveMention`, saying where it looked: FB-141, “in the wiki or in this draft” for a draft's target. */
  private resolveIn(wiki: string, target: string, inDraft: boolean): string {
    const w = this.wiki(wiki);
    const t = target.trim();
    if (/^e_[0-9a-z]{16}$/.test(t)) {
      const e = this.store.entity(t);
      // By uid, even a deleted entity: a mention already pointing at it stays as it is; a merged one, its successor.
      if (e.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No entity ${t}.`);
      return this.store.follow(e).uid;
    }
    const at = this.store.entityByAddress(w.id, t);
    const byAddress = at ? this.store.follow(at) : null;
    if (byAddress && !byAddress.deleted) return byAddress.uid;
    const byName = this.findByName(w, t);
    if (byName.length === 1) return byName[0]!.uid;
    if (byName.length > 1)
      throw new WikiError(
        'INVALID',
        `“${t}” names ${byName.length} entities: ${byName.map((e) => `${e.name} (${e.uid})`).join(', ')}.`,
        { candidates: byName },
      );
    const near = this.findQualified(w, t).slice(0, 5);
    throw new WikiError(
      'NOT_FOUND',
      `No entity is or was called “${t}”${inDraft ? ' in the wiki or in this draft' : ''}${near.length ? `; near: ${near.map((e) => `${e.display_name} (${e.uid})`).join(', ')}` : ''}.`,
      { candidates: near.map((e) => ({ uid: e.uid, name: e.display_name })) },
    );
  }

  /**
   * W5a (ADR 0133, FB-014): a mention's target, which may be an entity the same draft creates (its `$ref`): kept as the
   * ref, bound to the new entity's uid when the revision is applied. A `$ref` the draft does not make is refused in words.
   *
   * FB-141: or that entity's name (case and accents ignored, as `resolveMention` compares names), kept as its `$ref`. An
   * existing uid or address still wins; a name that an existing entity also has, or that the draft gives two entities,
   * is refused as ambiguous, naming each by its uid or ref. Used for Markdown mentions, and by the write tools for a
   * name's entity and a fact's `{entity}` value in a draft.
   */
  resolveInDraft(wiki: string, target: string, draft?: DraftEntities): string {
    const t = target.trim();
    if (t.startsWith('$')) {
      if (draft?.has(t)) return t;
      throw new WikiError(
        'NOT_FOUND',
        `${t} is not an entity this draft creates${draft?.size ? ` (it creates ${[...draft.keys()].join(', ')})` : ''}: name an entity by its uid or name, or create it first in this draft (create_entity with ref ${t}, in this call or an earlier one).`,
      );
    }
    if (!draft?.size || /^e_[0-9a-z]{16}$/.test(t)) return this.resolveMention(wiki, t);
    const w = this.wiki(wiki);
    const at = this.store.entityByAddress(w.id, t);
    if (at && !this.store.follow(at).deleted) return this.resolveMention(wiki, t);
    const want = normName(t);
    const made = [...draft].filter(([, name]) => name !== null && normName(name) === want);
    if (!made.length) return this.resolveIn(wiki, t, true);
    const existing = this.findByName(w, t);
    if (made.length === 1 && !existing.length) return made[0]![0];
    const all = [
      ...existing.map((e) => ({ uid: e.uid, name: e.name })),
      ...made.map(([ref, name]) => ({ ref, name: name! })),
    ];
    throw new WikiError(
      'INVALID',
      `“${t}” names ${all.length} entities: ${all.map((e) => ('uid' in e ? `${e.name} (${e.uid})` : `${e.name} (${e.ref}, made in this draft)`)).join(', ')}. Name the one you mean by its uid or ref.`,
      { candidates: all },
    );
  }

  /** How a mention of `uid` is written: its current name when that name finds it alone, else its uid. */
  mentionTarget(uid: string): string {
    const e = this.store.entity(uid);
    const w = this.store.wikiById(e.wiki_id);
    if (/^e_[0-9a-z]{16}$/.test(e.display_name) || /[|\]\]\n]/.test(e.display_name)) return e.uid;
    const found = this.findByName(w, e.display_name);
    const byAddress = this.store.entityByAddress(w.id, e.display_name);
    if (byAddress && byAddress.uid !== e.uid) return e.uid;
    return found.length === 1 && found[0]!.uid === e.uid ? e.display_name : e.uid;
  }

  /**
   * The context the Markdown writer needs: names and values as they stand now, and how each mention is written (W3a:
   * by name only when that name finds its entity alone, else by uid). Cached for its own life: make one per read.
   */
  markdownContext(wiki?: string): MarkdownContext {
    const targets = new Map<string, string>();
    // W5b.2 (ADR 0141): a timeline block's range in words, in the wiki's calendar (the only wiki, when none is named).
    let slug = wiki;
    if (slug === undefined) {
      const all = this.db.prepare<[], { slug: string }>('SELECT slug FROM wikis LIMIT 2').all();
      if (all.length === 1) slug = all[0]!.slug;
    }
    const dates: Pick<MarkdownContext, 'dateText' | 'readDate'> = {};
    if (slug !== undefined) {
      const at = slug;
      let say: ReturnType<typeof describer> | null = null;
      dates.dateText = (d) => (say ??= describer(this.store, this.wiki(at).id)).date(d);
      dates.readDate = (t) => {
        const r = writtenDateSpec(this.calendar(at), t, null, { world: this.wiki(at).name });
        if ('why' in r) throw new WikiError('INVALID', `I can’t read “${t}” as a date (${r.why}).`);
        return r.date;
      };
    }
    return {
      ...dates,
      entityName: (uid) => {
        try {
          return this.store.entity(uid).display_name;
        } catch {
          return uid;
        }
      },
      factText: (uid) => {
        try {
          const v = this.factView(this.store.fact(uid)).value;
          return typeof v === 'string'
            ? v
            : typeof v === 'number'
              ? String(v)
              : 'entity' in v
                ? v.name
                : v.text;
        } catch {
          return '?';
        }
      },
      mentionTarget: (uid) => {
        let t = targets.get(uid);
        if (t === undefined) {
          try {
            t = this.mentionTarget(uid);
          } catch {
            t = uid;
          }
          targets.set(uid, t);
        }
        return t;
      },
    };
  }

  /** W3a (ADR 0113): the block operations an annotated Markdown edit of a document makes (planned, not applied). */
  planMarkdown(
    wiki: string,
    input: {
      document: string;
      markdown: string;
      section?: string | undefined;
      block?: string | undefined;
      after?: string | undefined;
      before?: string | undefined;
    },
    /** W4d.1 (ADR 0128, item 4): the local refs the revision already uses; new blocks' refs avoid them. */
    taken?: Set<string>,
    /**
     * W5a (ADR 0133, FB-014): entities the draft creates, by their `$ref`: a mention may name one (`[[$ref|words]]`), or
     * (FB-141) by its name.
     */
    locals?: DraftEntities,
    /**
     * WRITE-1 (ADR 0164): the text is an agent's, read with `wiki_read`: each passage is compared with what its author
     * read (its anchor's mark), never written over a newer edit (src/wiki/edit.ts).
     */
    asRead = false,
  ): EditPlan {
    const d = this.document(input.document);
    const w = this.wiki(wiki);
    if (this.store.document(input.document).wiki_id !== w.id)
      throw new WikiError('NOT_FOUND', `No document ${input.document} in this wiki.`);
    try {
      return planEdit({
        ...input,
        blocks: d.blocks,
        resolve: (t) => this.resolveInDraft(wiki, t, locals),
        ctx: this.markdownContext(wiki),
        ...(taken ? { taken } : {}),
        ...(asRead ? { read: this.readCompare(input.block) } : {}),
      });
    } catch (e) {
      throw this.explainConflict(e);
    }
  }

  /** WRITE-1 (ADR 0164): the wiki's history at a read's mark. */
  get readHistory(): ReadHistory {
    return (this._readHistory ??= new ReadHistory(this.db, () => this.store.now()));
  }
  private _readHistory?: ReadHistory;

  /** WRITE-1: the history an agent's Markdown edit is compared with. */
  private readCompare(block: string | undefined): ReadCompare {
    const h = this.readHistory;
    const blockMark = block !== undefined ? takeReadMark(block) : undefined;
    return {
      at: (uid, mark) => h.blockAt(uid, mark),
      position: (uid) => this.store.block(uid).position,
      recent: (uid) => h.recent('block', uid),
      ...(blockMark !== undefined ? { blockMark } : {}),
    };
  }

  /**
   * WRITE-1 (ADR 0164): the marks of what an applied revision changed: its passages (blocks still standing), facts and
   * unresolved points, each with the revision's place in the history (`b_…@48214`).
   */
  marksOf(revision: string): { mark: number; marks: string[] } {
    const r = this.db
      .prepare<[string], { id: number; seq: number | null }>(
        'SELECT id, application_seq AS seq FROM revisions WHERE uid = ?',
      )
      .get(revision);
    if (!r || r.seq === null) return { mark: 0, marks: [] };
    const uids = this.db
      .prepare<[number, number, number], { uid: string }>(
        `SELECT DISTINCT b.uid FROM changes c JOIN blocks b ON b.id = c.item_id
          WHERE c.revision_id = ? AND c.item_kind = 'block' AND b.deleted = 0
         UNION ALL
         SELECT DISTINCT f.uid FROM changes c JOIN facts f ON f.id = c.item_id
          WHERE c.revision_id = ? AND c.item_kind = 'fact' AND f.deleted = 0
         UNION ALL
         SELECT DISTINCT p.uid FROM points p WHERE p.id IN (
           SELECT json_extract(s.do_stmt, '$.params[#-1]') FROM side_effects s
            WHERE s.revision_id = ? AND json_extract(s.do_stmt, '$.sql') LIKE 'UPDATE points %')`,
      )
      .all(r.id, r.id, r.id);
    return { mark: r.seq, marks: [...new Set(uids.map((u) => `${u.uid}@${r.seq}`))] };
  }

  /** WRITE-1: the moment a read is taken at (what `wiki_read` writes after each anchor's uid). */
  readMark(): number {
    return currentMark(this.db);
  }

  /**
   * W3a: the blocks of a document created in the same revision (`document` is its local `$ref`), written as Markdown
   * without anchors. Their local refs are prefixed with `prefix` so several new documents can share a revision.
   */
  planMarkdownNew(
    wiki: string,
    document: string,
    markdown: string,
    prefix = '',
    locals?: DraftEntities,
  ): EditPlan {
    const plan = planEdit({
      document,
      markdown,
      section: document,
      blocks: [],
      resolve: (t) => this.resolveInDraft(wiki, t, locals),
      ctx: this.markdownContext(wiki),
    });
    if (!prefix) return plan;
    const re = (x: unknown) => (typeof x === 'string' && x.startsWith('$n') ? `$${prefix}${x.slice(1)}` : x);
    const ops = plan.ops.map((o) => {
      const r = { ...o } as Record<string, unknown>;
      for (const k of ['ref', 'after', 'before']) if (k in r) r[k] = re(r[k]);
      return r as unknown as (typeof plan.ops)[number];
    });
    return { ...plan, ops };
  }

  // --------------------------------------------------------------------------------------------- reading

  /** The ordered name facts without loading a life's documents, links and description. */
  namesOf(e: EntityRow): EntityView['names'] {
    const say = describer(this.store, e.wiki_id);
    // W4f (ADR 0135, FB-028): names in an order are listed in it, each with the name it came after.
    const order = nameOrder(this.db, e.id);
    const place = new Map(order.sequence.map((r, i) => [r.id, i]));
    const rows = this.db
      .prepare<[number], FactRow>(
        "SELECT * FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY start_lo, id",
      )
      .all(e.id);
    if (order.ordered)
      rows.sort(
        (a, b) =>
          (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9) || a.start_lo - b.start_lo || a.id - b.id,
      );
    return rows.map((f) => {
      const standing = order.ordered ? order.standing.get(f.id) : undefined;
      const after = order.after.get(f.id);
      let start = f.start_date ? (JSON.parse(f.start_date) as DateSpec) : null;
      // FB-079: an imported present-day upper bound cannot be later than the last day this name was held.
      // Only clamp a stated “by” date. Preserve a bare unknown or an explicit “after” date.
      if (start?.kind === 'unknown' && start.by && f.end_date && f.end_hi < f.start_hi) {
        const end = JSON.parse(f.end_date) as DateSpec;
        const by =
          end.kind === 'unknown'
            ? end.by
            : end.kind === 'bounded'
              ? end.to
              : end.kind === 'year' || end.kind === 'month' || end.kind === 'exact'
                ? end
                : undefined;
        start = by ? { kind: 'unknown', by } : { kind: 'unknown' };
      }
      return {
        fact: f.uid,
        name: f.value_text ?? '',
        ...(f.name_kind ? { nameKind: f.name_kind } : {}),
        start: start ? say.date(start) : null,
        end: f.end_date ? say.date(JSON.parse(f.end_date) as DateSpec) : null,
        current: standing
          ? standing === 'current'
          : f.role !== 'retrospective' && !isFormerName(f, e.display_name),
        ...(f.role === 'retrospective' ? { retrospective: true as const } : {}),
        ...(after ? { after: after.value_text ?? '' } : {}),
        ...(standing === 'aka' ? { alsoKnownAs: true as const } : {}),
      };
    });
  }

  /** An entity found by uid, by any address it has had, or by any name it has ever had. */
  entity(wiki: string, ref: string): EntityView {
    const w = this.wiki(wiki);
    const e = this.entityRow(w, ref);
    const names = this.namesOf(e);
    const person = e.person_id !== null ? this.store.entity(e.person_id) : null;
    return {
      uid: e.uid,
      type: e.type_key,
      name: e.display_name,
      address: e.slug,
      ...(e.type_key === 'event' ? linksOf(this.store, w.id, e.uid) : {}),
      formerAddresses: this.db
        .prepare<[number, string], { slug: string }>(
          'SELECT slug FROM addresses WHERE entity_id = ? AND slug != ? ORDER BY slug',
        )
        .all(e.id, e.slug)
        .map((r) => r.slug),
      names,
      person: person ? { uid: person.uid, name: person.display_name } : null,
      incarnations: this.db
        .prepare<[number], { uid: string; ordinal: number; display_name: string }>(
          'SELECT uid, ordinal, display_name FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
        )
        .all(e.id)
        .map((r) => ({ uid: r.uid, ordinal: r.ordinal, name: r.display_name })),
      // R2.1 (ADR 0152): in the entity's order (automatic, or the owner's), as the reader's tabs show them.
      ...((o) => ({
        documents: o.documents.map(({ version: _v, ...d }) => d),
        documentOrder: o.order,
      }))(this.documentsInOrder(e.id)),
      description: this.descriptionOf(e.id),
    };
  }

  /** R2.2 (ADR 0152): an entity's description, or null when it has none (or an empty one). */
  descriptionOf(entityId: number): DescriptionView | null {
    const d = this.db
      .prepare<[number], { id: number; uid: string; version: number }>(
        "SELECT id, uid, version FROM documents WHERE entity_id = ? AND kind = 'description' AND deleted = 0",
      )
      .get(entityId);
    if (!d) return null;
    const blocks = this.db
      .prepare<[number], { uid: string; version: number; text: string }>(
        'SELECT uid, version, text FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
      )
      .all(d.id);
    const text = blocks
      .map((b) => b.text.trim())
      .filter(Boolean)
      .join(' ');
    if (!text) return null;
    return { document: d.uid, version: d.version, blocks, text };
  }

  /** R2.2: the short descriptions of several entities at once (by id), cut at a sentence's end; for lists and search. */
  shortDescriptions(entityIds: readonly number[], max = 200): Map<number, string> {
    const out = new Map<number, string>();
    const ids = [...new Set(entityIds)];
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const rows = this.db
        .prepare<number[], { entity_id: number; text: string }>(
          `SELECT d.entity_id, b.text FROM documents d JOIN blocks b ON b.document_id = d.id AND b.deleted = 0
            WHERE d.kind = 'description' AND d.deleted = 0 AND d.entity_id IN (${part.map(() => '?').join(', ')})
            ORDER BY d.entity_id, b.position, b.id`,
        )
        .all(...part);
      const all = new Map<number, string[]>();
      for (const r of rows) all.set(r.entity_id, [...(all.get(r.entity_id) ?? []), r.text.trim()]);
      for (const [id, texts] of all) {
        const t = texts.filter(Boolean).join(' ');
        if (t) out.set(id, shortDescription(t, max));
      }
    }
    return out;
  }

  /** R2.1 (ADR 0152, part 3): an entity's live documents in its order, and whether that order is the owner's. */
  documentsInOrder(entityId: number): {
    documents: { uid: string; name: string; scope: string[]; routing: boolean; version: number }[];
    order: 'automatic' | 'manual';
  } {
    const rows = this.db
      .prepare<
        [number],
        {
          id: number;
          uid: string;
          name: string;
          scope: string;
          routing: number;
          position: number | null;
          version: number;
        }
      >(
        `SELECT d.id, d.uid, d.name, d.scope, COALESCE(i.routing, 0) AS routing, d.position, d.version FROM documents d
           LEFT JOIN import_documents i ON i.wiki_id = d.wiki_id AND i.document_uid = d.uid
          WHERE d.entity_id = ? AND d.deleted = 0 AND d.kind = 'entity'`,
      )
      .all(entityId)
      .map((d) => ({ ...d, routing: d.routing === 1 }));
    return {
      documents: inDocumentOrder(rows).map((d) => ({
        uid: d.uid,
        name: d.name,
        scope: JSON.parse(d.scope) as string[],
        routing: d.routing,
        version: d.version,
      })),
      order: isManual(rows) ? 'manual' : 'automatic',
    };
  }

  /** A document's blocks in order, each with its permanent uid. */
  document(uid: string): {
    uid: string;
    name: string;
    /** Null for a wiki-level (governance, guide, narrative) document. */
    entity: string | null;
    /** R2.2: `description` for an entity's description. */
    kind: 'entity' | 'description' | WikiDocumentKind;
    /** A wiki-level document's place (W2a.2): the indexes it sat under. */
    folder: string;
    /** W4b.1 (ADR 0120): a narrative document's fields; a wiki-level document the wiki superseded. */
    narrative?: Narrative;
    superseded?: Superseded;
    /** FB-035: the lines saying what the document covers (routing), empty when it has none. */
    scope: string[];
    blocks: { uid: string; content: BlockContent; text: string }[];
  } {
    const d = this.store.document(uid);
    if (d.deleted) throw new WikiError('NOT_FOUND', this.goneDocument(d));
    const blocks = this.db
      .prepare<[number], BlockRow>(
        'SELECT * FROM blocks WHERE document_id = ? AND deleted = 0 ORDER BY position, id',
      )
      .all(d.id);
    return {
      uid: d.uid,
      name: d.name,
      entity: d.entity_id !== null ? this.store.uidOf('entity', d.entity_id) : null,
      kind: d.kind,
      folder: d.folder,
      scope: JSON.parse(d.scope) as string[],
      ...(d.narrative ? { narrative: JSON.parse(d.narrative) as Narrative } : {}),
      ...(d.superseded ? { superseded: JSON.parse(d.superseded) as Superseded } : {}),
      blocks: blocks.map((b) => ({
        uid: b.uid,
        content: JSON.parse(b.content) as BlockContent,
        text: b.text,
      })),
    };
  }

  /**
   * W4e (ADR 0132): what became of a deleted document, in words: “retired, by r_…” (with where its links now lead), or
   * deleted.
   */
  goneDocument(d: DocumentRow): string {
    const by = retiredBy(this.store, d);
    const of = d.entity_id !== null ? ` of ${this.store.entity(d.entity_id).display_name}` : '';
    if (!by) return `Document ${d.uid} has been deleted.`;
    return `“${d.name}”${of} (${d.uid}) was retired, by ${by}: it is kept in history and is no longer read; Revert on Wiki review restores it.`;
  }

  factView(f: FactRow, say = describer(this.store, f.wiki_id)): FactView {
    const s: FactState = this.store.factState(f);
    const value: FactView['value'] =
      s.value.kind === 'text'
        ? s.value.text
        : s.value.kind === 'enum'
          ? s.value.value
          : s.value.kind === 'number'
            ? s.value.number
            : s.value.kind === 'entity'
              ? { entity: s.value.entity, name: this.store.entity(s.value.entity).display_name }
              : s.value.kind === 'recurring'
                ? { recurring: s.value.recurring, text: say.recurring(s.value.recurring) }
                : { date: s.value.date, text: say.date(s.value.date) };
    return {
      fact: f.uid,
      subject: s.subject,
      property: f.property,
      role: f.role,
      ...(f.name_kind ? { nameKind: f.name_kind } : {}),
      value,
      start: s.start ? say.date(s.start) : null,
      end: s.end ? say.date(s.end) : null,
      canon: f.status,
      ...(s.sources.length ? { sources: s.sources } : {}),
      ...(f.stale ? { stale: true as const } : {}),
      ...(s.point ? { point: s.point } : {}),
      ...(s.contest ? { contest: s.contest } : {}),
      ...(s.rulings.length ? { rulings: s.rulings } : {}),
      ...(s.document ? { document: s.document } : {}),
      ...(s.note ? { note: s.note } : {}),
      ...(s.side
        ? {
            side:
              'entity' in s.side
                ? { entity: s.side.entity, name: this.store.entity(s.side.entity).display_name }
                : { text: s.side.text },
          }
        : {}),
    };
  }

  /** The query interval of a date (any precision): the moments it could denote. */
  private queryRange(w: WikiRow, date: DateSpec): Range {
    const d = dateSpecSchema.parse(date);
    return rangeOf(this.store.calendar(w.id), d, (uid) => this.store.eventRange(this.store.entity(uid).id));
  }

  /** W4a (ADR 0119): the query interval of a date, for readers that judge facts themselves. */
  asOfRange(wiki: string, date: DateSpec): Range {
    return this.queryRange(this.wiki(wiki), date);
  }

  /** W4a: one fact judged at a query interval (as `asOf` judges each). */
  asOfFact(
    f: FactRow,
    q: Range,
    say = describer(this.store, f.wiki_id),
    ctx = this.undatedContext(f.wiki_id),
  ): FactAt {
    return { ...this.factView(f, say), ...judge(this.store, f, q, say, ctx) };
  }

  /**
   * W4g (ADR 0138, the owner's decision 3): what an as-of answer needs for undated facts: each field's lifelong flag, the
   * subject's life (a person's: its lives', first to last), and the world's present. Built once per answer.
   */
  undatedContext(wikiId: number): UndatedContext {
    return undatedContext(this.store, wikiId, new LifeSpans(this.store, wikiId));
  }

  private factsAt(
    entityId: number,
    q: Range,
    say: ReturnType<typeof describer>,
    includeFalse: boolean,
    ctx: UndatedContext,
  ): FactAt[] {
    const rows = this.db
      .prepare<[number], FactRow>(
        'SELECT * FROM facts WHERE subject_id = ? AND deleted = 0 ORDER BY property, start_lo, id',
      )
      .all(entityId);
    const out: FactAt[] = [];
    for (const f of rows) {
      // W4d.3 (ADR 0130): a death's end is its resuscitation, not when the death stopped being so: it still happened.
      const j = judge(
        this.store,
        f.property === 'died' && f.end_date !== null ? { ...f, end_lo: POS_MAX, end_hi: POS_MAX } : f,
        q,
        say,
        ctx,
      );
      if (j.truth === 'false' && !includeFalse) continue;
      const view = this.factView(f, say);
      // FB-027: past a death's end, it is still true that it happened, and the answer says it was undone. W4g (ADR 0136):
      // positions are half-open, so the first moment after the end is end_hi itself (the day after the last day dead).
      const undone =
        f.property === 'died' && f.end_date !== null && j.truth !== 'false' && q.lo >= f.end_hi
          ? { reason: undoneReason(JSON.parse(f.end_date) as DateSpec, view.end) }
          : {};
      out.push({ ...view, ...j, ...undone });
    }
    return out;
  }

  /**
   * An entity's state as of a date (design 2D): every fact judged true, possibly, unresolved or contested (false ones
   * left out unless asked for), its names then, a person's lives, and its relationships with the phases that apply.
   */
  asOf(wiki: string, ref: string, date: DateSpec, o: { includeFalse?: boolean } = {}): AsOf {
    const w = this.wiki(wiki);
    const e = this.entityRow(w, ref);
    const say = describer(this.store, w.id);
    const q = this.queryRange(w, date);
    const ctx = this.undatedContext(w.id);
    const facts = this.factsAt(e.id, q, say, o.includeFalse === true, ctx);
    const lives = this.db
      .prepare<[number], { id: number; uid: string; ordinal: number; display_name: string }>(
        'SELECT id, uid, ordinal, display_name FROM entities WHERE person_id = ? AND deleted = 0 ORDER BY ordinal',
      )
      .all(e.id);
    const relationships: AsOf['relationships'][number][] = [];
    const parts = this.db
      .prepare<[number], FactRow>(
        "SELECT f.* FROM facts f JOIN entities r ON r.id = f.subject_id WHERE f.value_entity = ? AND f.property = 'participant' AND f.deleted = 0 AND r.type_key = 'relationship' AND r.deleted = 0",
      )
      .all(e.id);
    // FB-034: a relationship is listed once, however many participant facts name the entity (a duplicate, or its
    // participation recorded at two dates): the one judged most certain gives its role and participation.
    const rank = (t: string) => ['true', 'possibly', 'contested', 'unresolved'].indexOf(t);
    const seen = new Map<number, number>();
    for (const p of parts) {
      const j = judge(this.store, p, q, say, ctx);
      if (j.truth === 'false') continue;
      const at = seen.get(p.subject_id);
      if (at !== undefined) {
        const had = relationships[at]!;
        if (rank(j.truth) >= 0 && (rank(had.participation) < 0 || rank(j.truth) < rank(had.participation)))
          relationships[at] = { ...had, role: p.role, participation: j.truth };
        continue;
      }
      seen.set(p.subject_id, relationships.length);
      const rel = this.store.entity(p.subject_id);
      const phases = this.db
        .prepare<[number], FactRow>(
          "SELECT * FROM facts WHERE subject_id = ? AND property = 'phase' AND deleted = 0 ORDER BY start_lo, id",
        )
        .all(rel.id)
        .map((f) => ({ ...this.factView(f, say), ...judge(this.store, f, q, say, ctx) }))
        .filter((f) => f.truth !== 'false');
      relationships.push({
        uid: rel.uid,
        name: rel.display_name,
        role: p.role,
        participation: j.truth,
        phases,
      });
    }
    const incarnations = lives.map((l) => ({
      uid: l.uid,
      ordinal: l.ordinal,
      name: l.display_name,
      facts: this.factsAt(l.id, q, say, o.includeFalse === true, ctx),
    }));
    // A name held then: the entity's own name facts, then its lives' (a life may carry the name it lived under).
    // W4f (ADR 0135, FB-028): a name placed only by an order of names has no date: never claimed for this one.
    const orderOnly = new Map<string, string>();
    for (const id of [e.id, ...lives.map((l) => l.id)]) {
      const o = nameOrder(this.db, id);
      for (const r of o.sequence)
        if (o.orderOnly.has(r.id)) {
          const a = o.after.get(r.id);
          orderOnly.set(
            r.uid,
            `its place in the order of names is known${a ? ` (after ${a.value_text ?? ''})` : ' (first)'}, not its dates`,
          );
        }
    }
    // W5b.1 (ADR 0140, FB-057): each distinct name once (case ignored), the strongest truth kept with its reason: a
    // person and its life often hold the same name.
    const names = distinctNames(
      [...facts, ...incarnations.flatMap((l) => l.facts)]
        .filter((f) => f.property === 'name' && f.role !== 'retrospective' && f.truth !== 'false')
        .map((f) => {
          const placed = orderOnly.get(f.fact);
          return {
            name: typeof f.value === 'string' ? f.value : '',
            truth: placed && f.truth === 'true' ? 'possibly' : f.truth,
            ...(placed ? { reason: placed, orderOnly: true } : f.reason ? { reason: f.reason } : {}),
          };
        }),
    );
    const lived =
      names.find((n) => n.truth === 'true') ??
      names.find((n) => n.truth === 'possibly' && !('orderOnly' in n));
    return {
      entity: { uid: e.uid, type: e.type_key, currentName: e.display_name },
      date: { text: say.date(date), lo: q.lo, hi: q.hi },
      names,
      livedName: lived?.name ?? null,
      facts,
      incarnations,
      relationships,
      events: this.eventsWithin(
        e.id,
        lives.map((l) => l.id),
        q,
        say,
      ),
    };
  }

  /**
   * W4h (ADR 0147, FB-063): a person's pronouns as of a date (the same rule for wiki_entity and the reader's header).
   * Recorded at the date (a life's own, else the preferred life's, else the latest life's with one): those. When none of
   * its lives holds at the date and one has ended before it, the pronouns of the last life to end, as they stood at
   * its end, marked `from: 'last life'`. Otherwise null: none recorded.
   */
  pronounsAsOf(
    at: AsOf,
    preferredLife?: string,
  ): { value: string | null; from?: 'last life'; life?: string } {
    const value = pronounsAt(at, preferredLife);
    if (value) return { value };
    const e = this.store.entity(at.entity.uid);
    const lives = e.person_id !== null ? [e] : at.incarnations.map((l) => this.store.entity(l.uid));
    if (!lives.length) return { value: null };
    const spans = new LifeSpans(this.store, e.wiki_id);
    const ended: { life: EntityRow; end: Range }[] = [];
    for (const l of lives) {
      const x = spans.existence(l.id);
      const end = x?.end?.range;
      // A life that may hold at the date (not known to have ended before it) keeps “none recorded”.
      if (!end || end.hi > at.date.lo) return { value: null };
      ended.push({ life: l, end });
    }
    const last = ended.sort((a, b) => b.end.hi - a.end.hi || b.life.ordinal! - a.life.ordinal!)[0]!;
    const ctx = this.undatedContext(e.wiki_id);
    const facts = this.factsAt(last.life.id, last.end, describer(this.store, e.wiki_id), false, ctx).filter(
      (f) => f.property === 'pronouns' && typeof f.value === 'string',
    );
    const f = facts.find((x) => x.truth === 'true') ?? facts[0];
    return f ? { value: f.value as string, from: 'last life', life: last.life.uid } : { value: null };
  }

  /** W2b (amendment E): the dated events an entity or its lives took part in, overlapping a query range. */
  private eventsWithin(
    entityId: number,
    lives: readonly number[],
    q: { lo: number; hi: number },
    say: ReturnType<typeof describer>,
  ): AsOf['events'][number][] {
    const ids = [entityId, ...lives];
    const marks = ids.map(() => '?').join(', ');
    const cal = this.store.calendar(this.store.entity(entityId).wiki_id);
    return this.db
      .prepare<
        (number | string)[],
        {
          uid: string;
          display_name: string;
          role: string | null;
          value_entity: number;
          value_date: string;
          value_lo: number;
          value_hi: number;
          side: string | null;
        }
      >(
        `SELECT ev.uid, ev.display_name, p.role, p.value_entity, d.value_date, d.value_lo, d.value_hi,
                COALESCE((SELECT display_name FROM entities WHERE id = p.side_entity), p.side_text) AS side
           FROM facts p JOIN entities ev ON ev.id = p.subject_id
           JOIN facts d ON d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0
          WHERE p.property = 'participant' AND p.deleted = 0 AND p.value_entity IN (${marks})
            AND ev.type_key = 'event' AND ev.deleted = 0 AND d.value_lo < ? AND d.value_hi > ?
          ORDER BY d.value_lo, ev.id`,
      )
      .all(...ids, q.hi, q.lo)
      .map((r) => {
        const d = JSON.parse(r.value_date) as DateSpec;
        const truth = judgeEventDate(cal, d, { lo: r.value_lo, hi: r.value_hi }, q);
        return {
          kind: 'event' as const,
          uid: r.uid,
          name: r.display_name,
          role: r.role,
          date: say.date(d),
          via: this.store.uidOf('entity', r.value_entity),
          ...(r.side ? { side: r.side } : {}),
          truth: truth === 'true' ? ('true' as const) : ('possibly' as const),
        };
      });
  }

  /**
   * Every fact of a property that holds (or may hold) at a date, across the wiki: who ruled where, who was alive. Uses
   * the as-of index (`facts_when`: property, earliest start, latest end) to find the candidates; the judgement decides.
   */
  holdersAsOf(wiki: string, property: string, date: DateSpec, o: { limit?: number } = {}): FactAt[] {
    const w = this.wiki(wiki);
    const say = describer(this.store, w.id);
    const q = this.queryRange(w, date);
    const rows = this.db
      .prepare<[number, string, number, number, number], FactRow>(
        `SELECT * FROM facts INDEXED BY facts_when
         WHERE wiki_id = ? AND property = ? AND deleted = 0 AND start_lo < ? AND end_hi > ?
         ORDER BY id LIMIT ?`,
      )
      .all(w.id, property, q.hi, q.lo, o.limit ?? 1000);
    const out: FactAt[] = [];
    const ctx = this.undatedContext(w.id);
    for (const f of rows) {
      const j = judge(this.store, f, q, say, ctx);
      if (j.truth !== 'false') out.push({ ...this.factView(f, say), ...j });
    }
    return out;
  }

  /** An institution's lifecycle (design 1F): the events in which it takes a role its type lists, in date order. */
  lifecycle(
    wiki: string,
    ref: string,
  ): { event: string; name: string; stage: string; date: string | null }[] {
    const w = this.wiki(wiki);
    const e = this.entityRow(w, ref);
    const stages = this.store.typeDef(w.id, e.type_key)?.lifecycle ?? [];
    const say = describer(this.store, w.id);
    return this.db
      .prepare<[number], { event_id: number; role: string }>(
        "SELECT f.subject_id AS event_id, f.role FROM facts f JOIN entities ev ON ev.id = f.subject_id WHERE f.value_entity = ? AND f.property = 'participant' AND f.deleted = 0 AND ev.type_key = 'event' AND ev.deleted = 0",
      )
      .all(e.id)
      .filter((r) => r.role !== null && stages.includes(r.role))
      .map((r) => {
        const date = this.db
          .prepare<[number], { value_date: string; value_lo: number }>(
            "SELECT value_date, value_lo FROM facts WHERE subject_id = ? AND property = 'date' AND deleted = 0 LIMIT 1",
          )
          .get(r.event_id);
        return {
          event: this.store.uidOf('entity', r.event_id),
          name: this.store.entity(r.event_id).display_name,
          stage: r.role ?? '',
          date: date ? say.date(JSON.parse(date.value_date) as DateSpec) : null,
          at: date?.value_lo ?? POS_MAX,
        };
      })
      .sort((a, b) => a.at - b.at || stages.indexOf(a.stage) - stages.indexOf(b.stage))
      .map(({ at: _at, ...r }) => r);
  }

  impact(uid: string, o: { depth?: number; limit?: number } = {}): Impact {
    return impactOf(this.store, uid, o);
  }

  /**
   * FB-146 (issue #271): a revision's loose ends again, in full, as things stand now: its corrections (from what it
   * changed), then what still says the old value and what depends on it. None for a revert, or a revision reverted since.
   */
  looseEnds(wiki: string, revision: string): LooseEnds & { revision: string; reverted: boolean } {
    const r = this.revisionOf(wiki, revision);
    const reverted =
      r.reverts !== null || this.db.prepare<[number, number]>(REVERTED_BY_SQL).get(r.id, r.id) !== undefined;
    if (reverted || (r.state !== 'applied' && r.state !== 'verified'))
      return { revision, reverted, ...EMPTY_LOOSE_ENDS };
    const l = looseEndsOfRevision(this.store, r);
    const kept = new Map(
      this.db
        .prepare<[number], { uid: string; item_kind: 'block' | 'fact'; item_id: number }>(
          `SELECT f.uid, f.item_kind, f.item_id FROM findings f JOIN finding_revisions fr ON fr.finding_id = f.id
            WHERE fr.revision_id = ? AND f.kind = 'loose_end' AND f.state = 'open'`,
        )
        .all(r.id)
        .map((f) => [`${f.item_kind}:${this.store.uidOf(f.item_kind, f.item_id)}`, f.uid]),
    );
    return {
      revision,
      reverted,
      ...l.ends,
      saysOld: l.ends.saysOld.map((e) => {
        const f = kept.get(`${e.item.kind}:${e.item.uid}`);
        return f ? { ...e, finding: f } : e;
      }),
    };
  }

  /** W2b (amendment C): an entity's full impact, its incarnations and documents included, with what it covered. */
  entityImpact(uid: string, o: { depth?: number; limit?: number; textLimit?: number } = {}): EntityImpact {
    return entityImpact(this.store, uid, o);
  }

  /**
   * Full-text search (design 4E): passages, and facts (every name an entity has ever had, earlier ones labelled
   * "formerly"). Each hit points at the exact block or fact.
   */
  /**
   * W3b (ADR 0114): an entity with no prose of its own yet (no block in any of its documents, its person's for a life):
   * a stub, as the names check makes them.
   */
  isStub(entityId: number): boolean {
    return !this.db
      .prepare<[number, number, number], { x: number }>(
        // R2.2 (ADR 0152): its own documents count too (a life's description makes it no stub), and its person's.
        `SELECT 1 AS x FROM documents d JOIN blocks b ON b.document_id = d.id
          WHERE d.entity_id IN (?, COALESCE((SELECT person_id FROM entities WHERE id = ?), ?))
            AND d.deleted = 0 AND b.deleted = 0 AND (d.kind <> 'description' OR b.text <> '') LIMIT 1`,
      )
      .get(entityId, entityId, entityId);
  }

  /**
   * W5a (FB-008): the entities of one type, by name, paged: what a type-wide pass works through. `after` is the last uid
   * of the page before.
   */
  listOfType(
    wiki: string,
    type: string,
    o: {
      limit?: number;
      after?: string;
      continuation?: string;
      stubs?: boolean;
      missing?: string;
      showGaps?: boolean;
    } = {},
  ): {
    entities: {
      uid: string;
      name: string;
      stub?: true;
      description?: string;
      gaps?: { uid: string; name: string; ordinal?: number }[];
    }[];
    continuation?: string;
    gapTest?: string;
    total: number;
    next: string | null;
  } {
    const w = this.wiki(wiki);
    const def = this.store.typeDef(w.id, type);
    if (!def)
      throw new WikiError('NOT_FOUND', `No type “${type}” in this wiki; wiki_guide topic types lists them.`);
    let filter = '';
    const params = [type];
    let lives = '',
      gapTest = '';
    if (o.showGaps && !o.missing) throw new WikiError('INVALID', 'Give showGaps with missing.');
    if (o.missing !== undefined) {
      const field = fieldOf(def, o.missing);
      if (!field) {
        const keys = [...commonFields(def), ...def.fields].map((f) => f.key);
        throw new WikiError(
          'NOT_A_FIELD',
          `“${o.missing}” is not a field of “${type}”. Its fields are ${keys.join(', ')}.`,
        );
      }
      // EXISTS keeps a person with several incomplete lives on the list just once.
      const byLife = def.incarnations && field.level === 'incarnation';
      const absent = `NOT EXISTS (SELECT 1 FROM facts f WHERE f.subject_id = ${byLife ? 'life' : 'e'}.id
                       AND f.property = ? AND f.deleted = 0 AND f.end_date IS NULL)`;
      if (o.showGaps) {
        gapTest =
          field.label + ' — no unretracted entry without an end date. Investigate before adding facts.';
        if (byLife) lives = absent;
      }
      filter = byLife
        ? `AND EXISTS (SELECT 1 FROM entities life WHERE life.person_id = e.id AND life.deleted = 0 AND ${absent})`
        : `AND ${absent}`;
      params.push(field.key);
    }
    const limit = o.limit ?? 50;
    if (o.stubs === false)
      filter += ` AND EXISTS (SELECT 1 FROM documents d JOIN blocks b ON b.document_id=d.id
      WHERE d.entity_id IN (e.id, COALESCE(e.person_id,e.id)) AND d.deleted=0 AND b.deleted=0 AND (d.kind <> 'description' OR b.text <> ''))`;
    const source = `FROM entities e WHERE wiki_id=? AND type_key=? AND deleted=0 ${filter}`;
    const scope = JSON.stringify([w.id, wiki, type, o.missing, o.stubs !== false]);
    const restart = new WikiError(
      'INVALID',
      'Cannot use that cursor. Restart the search without after or continuation.',
    );
    let anchor: { display_name: string; uid: string } | undefined;
    if (o.after || o.continuation) {
      if (o.continuation && o.after) throw restart;
      let uid = o.after,
        name: string | undefined;
      if (o.continuation) {
        let a: unknown;
        try {
          a = JSON.parse(Buffer.from(o.continuation, 'base64url').toString());
        } catch {
          throw restart;
        }
        if (!Array.isArray(a) || a[0] !== scope || typeof a[1] !== 'string' || typeof a[2] !== 'string')
          throw restart;
        name = a[1];
        uid = a[2];
      }
      const row = this.db
        .prepare<[number, string, string], { display_name: string; uid: string }>(
          'SELECT display_name,uid FROM entities WHERE wiki_id=? AND type_key=? AND uid=? AND deleted=0',
        )
        .get(w.id, type, uid!);
      if (!row) throw restart;
      anchor = { ...row, display_name: name ?? row.display_name };
    }
    const total = this.db
      .prepare<(string | number)[], { n: number }>(`SELECT count(*) n ${source}`)
      .get(w.id, ...params)!.n;
    const page = this.db
      .prepare<(string | number)[], { id: number; uid: string; display_name: string }>(
        `SELECT id,uid,display_name ${source}
 ${anchor ? 'AND (display_name COLLATE NOCASE,uid) > (?,?)' : ''} ORDER BY display_name COLLATE NOCASE,uid LIMIT ?`,
      )
      .all(w.id, ...params, ...(anchor ? [anchor.display_name, anchor.uid] : []), limit + 1);
    const more = page.length > limit;
    if (more) page.pop();
    const last = page.at(-1);
    const gaps = new Map<number, { uid: string; name: string; ordinal: number }[]>();
    if (lives && page.length) {
      const subjects = this.db
        .prepare<[string, string], { person_id: number; uid: string; name: string; ordinal: number }>(
          `SELECT person_id,uid,display_name name,ordinal FROM entities life WHERE life.person_id IN (SELECT value FROM json_each(?)) AND life.deleted=0 AND ${lives} ORDER BY ordinal`,
        )
        .all(JSON.stringify(page.map((r) => r.id)), o.missing!);
      for (const { person_id, ...life } of subjects) {
        const list = gaps.get(person_id) ?? [];
        list.push(life);
        gaps.set(person_id, list);
      }
    }
    // R2.2 (ADR 0152, part 6): each one's description, short.
    const short = this.shortDescriptions(page.map((r) => r.id));
    return {
      entities: page.map((r) => ({
        uid: r.uid,
        name: r.display_name,
        ...(o.stubs !== false && this.isStub(r.id) ? { stub: true as const } : {}),
        ...(gapTest ? { gaps: lives ? gaps.get(r.id)! : [{ uid: r.uid, name: r.display_name }] } : {}),
        ...(short.has(r.id) ? { description: short.get(r.id)! } : {}),
      })),
      total,
      ...(gapTest ? { gapTest } : {}),
      next: more ? last!.uid : null,
      ...(more
        ? {
            continuation: Buffer.from(JSON.stringify([scope, last!.display_name, last!.uid])).toString(
              'base64url',
            ),
          }
        : {}),
    };
  }

  /**
   * DASH-10: one kind of search hit, a page at a time, with how many there are in all (the reader's “Show more”), in the
   * order `search` ranks them: `passages` (blocks), `facts` (other than names), `names` (name and alias facts, the best
   * of each entity's) or `features` (map features). `type` keeps an entity's only; `marks` mark the words found in a
   * passage's snippet (the reader's are characters prose can't hold, so brackets in it stay as written).
   */
  searchPage(
    wiki: string,
    text: string,
    kind: 'passages' | 'facts' | 'names' | 'features' | 'points',
    o: {
      type?: string;
      offset?: number;
      limit?: number;
      marks?: readonly [string, string];
      /** Names and facts: only these subjects' (entity ids). */
      among?: readonly number[];
    } = {},
  ): { total: number; rows: SearchPageRow[] } {
    const w = this.wiki(wiki);
    const q = ftsQuery(text);
    if (!q) return { total: 0, rows: [] };
    const offset = Math.max(0, o.offset ?? 0);
    const limit = Math.min(200, Math.max(1, o.limit ?? 20));
    const type = o.type ?? null;
    const params = {
      q,
      wiki: w.id,
      type,
      open: o.marks?.[0] ?? '[',
      close: o.marks?.[1] ?? ']',
      among: o.among ? JSON.stringify(o.among) : null,
    };
    const count = (sql: string) =>
      (this.db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get(params) as { n: number }).n;
    const page = `LIMIT ${limit} OFFSET ${offset}`;
    if (kind === 'passages') {
      const from = `FROM blocks_fts JOIN blocks b ON b.id = blocks_fts.rowid
           JOIN documents d ON d.id = b.document_id LEFT JOIN entities e ON e.id = d.entity_id
          WHERE blocks_fts MATCH @q AND d.wiki_id = @wiki AND b.deleted = 0 AND d.deleted = 0
            AND (@type IS NULL OR e.type_key = @type)`;
      const rows = this.db
        .prepare(
          `SELECT b.uid AS buid, d.uid AS duid, d.name AS dname, e.uid AS euid, e.display_name AS ename,
                  snippet(blocks_fts, 0, @open, @close, '…', 12) AS snip ${from} ORDER BY rank ${page}`,
        )
        .all(params) as {
        buid: string;
        duid: string;
        dname: string;
        euid: string | null;
        ename: string | null;
        snip: string;
      }[];
      return {
        total: count(`SELECT 1 ${from}`),
        rows: rows.map((r) => ({
          kind: 'passage' as const,
          block: r.buid,
          document: r.duid,
          documentName: r.dname,
          entity: r.euid,
          entityName: r.ename,
          snippet: r.snip,
        })),
      };
    }
    if (kind === 'features') {
      // W5c.1 (ADR 0142): a feature has no type of its own to filter by: none when a type is asked for.
      const from = `FROM map_features_fts JOIN map_features f ON f.id = map_features_fts.rowid
           JOIN maps m ON m.entity_id = f.map_id JOIN entities me ON me.id = m.entity_id
           LEFT JOIN entities e ON e.id = f.entity_id
          WHERE map_features_fts MATCH @q AND f.wiki_id = @wiki AND f.deleted = 0 AND m.deleted = 0
            AND me.deleted = 0 AND @type IS NULL`;
      const rows = this.db
        .prepare(
          `SELECT f.uid, f.name, f.type, me.uid AS muid, me.display_name AS mname, e.uid AS euid ${from}
            ORDER BY rank ${page}`,
        )
        .all(params) as {
        uid: string;
        name: string;
        type: string;
        muid: string;
        mname: string;
        euid: string | null;
      }[];
      return {
        total: count(`SELECT 1 ${from}`),
        rows: rows.map((r) => ({
          kind: 'feature' as const,
          feature: r.uid,
          name: r.name,
          type: r.type,
          map: r.muid,
          mapName: r.mname,
          entity: r.euid,
        })),
      };
    }
    if (kind === 'points') {
      // FB-149 (ADR 0168): open unresolved points whose words match; `type` keeps an entity's only.
      const from = `FROM points_fts JOIN points p ON p.id = points_fts.rowid JOIN entities e ON e.id = p.entity_id
          WHERE points_fts MATCH @q AND p.wiki_id = @wiki AND p.state = 'open' AND e.deleted = 0
            AND (@type IS NULL OR e.type_key = @type)`;
      const rows = this.db
        .prepare(
          `SELECT p.uid AS puid, e.uid AS euid, e.display_name AS ename,
                  snippet(points_fts, 0, @open, @close, '…', 12) AS snip ${from} ORDER BY rank, p.id ${page}`,
        )
        .all(params) as { puid: string; euid: string; ename: string; snip: string }[];
      return {
        total: count(`SELECT 1 ${from}`),
        rows: rows.map((r) => ({
          kind: 'point' as const,
          point: r.puid,
          entity: r.euid,
          entityName: r.ename,
          snippet: r.snip,
        })),
      };
    }
    const say = describer(this.store, w.id);
    const row = (f: FactRow, match: FactMatch): SearchPageRow => {
      const current = this.store.entity(f.subject_id).display_name;
      return {
        kind: 'fact' as const,
        row: f,
        ...this.factView(f, say),
        ...match,
        entityName: current,
        ...nameReading(this.db, f, current),
        ...(f.property === 'name' && f.role === 'retrospective' ? { retrospective: true as const } : {}),
        ...(this.isStub(f.subject_id) ? { stub: true } : {}),
      };
    };
    if (kind === 'facts') {
      // FB-149 (ADR 0168): a fact's value, note or role, artwork's last. A name's own words are the names list's; a
      // name whose note or role matched is a fact hit here.
      const where = `AND (@type IS NULL OR e.type_key = @type)
         AND (@among IS NULL OR f.subject_id IN (SELECT value FROM json_each(@among)))
         AND (f.property NOT IN ('name', 'alias') OR h.m <> 'value')`;
      const factParams = { ...params, ...factQueries(q) };
      const hits = this.db.prepare(`${factHitSql(where)} ${page}`).all(factParams) as FactHitRow[];
      return {
        total: (this.db.prepare(factHitSql(where, true)).get(factParams) as { n: number }).n,
        rows: hits.map((r) => {
          const { row: f, match } = factMatch(this.db, r, factParams);
          return row(f, match);
        }),
      };
    }
    // Names: each entity once, by its best-ranked name.
    const from = `FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid JOIN entities e ON e.id = f.subject_id
          WHERE facts_fts MATCH @q AND f.wiki_id = @wiki AND f.deleted = 0 AND e.deleted = 0
            AND (@type IS NULL OR e.type_key = @type)
            AND f.property IN ('name', 'alias')
            AND (@among IS NULL OR f.subject_id IN (SELECT value FROM json_each(@among)))`;
    const ranked = `SELECT f.id, f.subject_id, MIN(rank) AS r ${from} GROUP BY f.subject_id`;
    const ids = this.db.prepare(`SELECT id FROM (${ranked}) ORDER BY r, id ${page}`).all(params) as {
      id: number;
    }[];
    return {
      total: count(ranked),
      rows: ids.map(({ id }) => row(this.store.fact(id), { matchedIn: ['value'] })),
    };
  }

  search(
    wiki: string,
    text: string,
    o: { limit?: number; offset?: number; stubs?: boolean } = {},
  ): SearchHit {
    const w = this.wiki(wiki);
    const q = ftsQuery(text);
    if (!q) return { blocks: [], facts: [] };
    const limit = o.limit ?? 20;
    const offset = o.offset ?? 0;
    // FB-149: each kind fetches one row past the page, so a list cut at the limit says so (`more`), and skips `offset`
    // rows in the same order (ties broken by id, so pages never overlap).
    const more: Partial<Record<'blocks' | 'facts' | 'points' | 'scopes' | 'mapFeatures', true>> = {};
    const cut = <T>(kind: keyof typeof more, rows: T[]): T[] => {
      if (rows.length <= limit) return rows;
      more[kind] = true;
      return rows.slice(0, limit);
    };
    const blocks = cut(
      'blocks',
      this.db
        .prepare<
          [string, number, number, number],
          {
            buid: string;
            duid: string;
            dname: string;
            euid: string | null;
            ename: string | null;
            snip: string;
          }
        >(
          `SELECT b.uid AS buid, d.uid AS duid, d.name AS dname, e.uid AS euid, e.display_name AS ename,
                snippet(blocks_fts, 0, '[', ']', '…', 12) AS snip
           FROM blocks_fts JOIN blocks b ON b.id = blocks_fts.rowid
           JOIN documents d ON d.id = b.document_id LEFT JOIN entities e ON e.id = d.entity_id
          WHERE blocks_fts MATCH ? AND d.wiki_id = ? AND b.deleted = 0 AND d.deleted = 0
          ORDER BY rank, b.id LIMIT ? OFFSET ?`,
        )
        .all(q, w.id, limit + 1, offset),
    ).map((r) => ({
      block: r.buid,
      document: r.duid,
      documentName: r.dname,
      entity: r.euid,
      entityName: r.ename,
      snippet: r.snip,
    }));
    const say = describer(this.store, w.id);
    // W4h (ADR 0147, FB-065): a deleted or merged entity's facts are not live (merged is deleted, redirected).
    // FB-149 (ADR 0168): a fact's value, note or role; artwork's facts after all others.
    const factSql = factHitSql();
    const factParams = { ...factQueries(q), wiki: w.id };
    const marks = { ...factParams, open: '[', close: ']' };
    let kept: { f: FactRow; match: FactMatch; stub: boolean }[];
    if (o.stubs !== false)
      kept = this.db
        .prepare<[typeof factParams & { limit: number; offset: number }], FactHitRow>(
          `${factSql} LIMIT @limit OFFSET @offset`,
        )
        .all({ ...factParams, limit: limit + 1, offset })
        .map((r) => {
          const { row: f, match } = factMatch(this.db, r, marks);
          return { f, match, stub: this.isStub(f.subject_id) };
        });
    else {
      // W3b: stubs left out of browsing on request. FB-149: read in rank order until the page and one more are found,
      // so the offset and the cut count the facts kept, however many stubs come between.
      kept = [];
      let skipped = 0;
      for (const r of this.db.prepare<[typeof factParams], FactHitRow>(factSql).iterate(factParams)) {
        if (this.isStub(r.subject_id)) continue;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        const { row: f, match } = factMatch(this.db, r, marks);
        kept.push({ f, match, stub: false });
        if (kept.length > limit) break;
      }
    }
    const facts = cut('facts', kept).map(({ f, match, stub }) => ({
      ...this.factView(f, say),
      ...match,
      entityName: this.store.entity(f.subject_id).display_name,
      ...nameReading(this.db, f, this.store.entity(f.subject_id).display_name),
      ...(f.property === 'name' && f.role === 'retrospective' ? { retrospective: true as const } : {}),
      ...(stub ? { stub: true } : {}),
    }));
    // FB-149 (ADR 0168): open unresolved points whose words match (never settled or withdrawn ones: the index holds
    // open points only), on live entities.
    const points = cut(
      'points',
      this.db
        .prepare<
          [string, number, number, number],
          { puid: string; euid: string; ename: string; snip: string }
        >(
          `SELECT p.uid AS puid, e.uid AS euid, e.display_name AS ename,
                snippet(points_fts, 0, '[', ']', '…', 12) AS snip
           FROM points_fts JOIN points p ON p.id = points_fts.rowid JOIN entities e ON e.id = p.entity_id
          WHERE points_fts MATCH ? AND p.wiki_id = ? AND p.state = 'open' AND e.deleted = 0
          ORDER BY rank, p.id LIMIT ? OFFSET ?`,
        )
        .all(q, w.id, limit + 1, offset),
    ).map((r) => ({ point: r.puid, entity: r.euid, entityName: r.ename, snippet: r.snip }));
    // FB-035: a scope is a few lines per document, not indexed: every word searched for, in any of its lines.
    // DASH-10: case and accents ignored, by the one fold.
    const words = foldName(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((x) => x.length > 1);
    const scopes = words.length
      ? cut(
          'scopes',
          this.db
            .prepare<
              [number],
              { duid: string; dname: string; scope: string; euid: string | null; ename: string | null }
            >(
              `SELECT d.uid AS duid, d.name AS dname, d.scope, e.uid AS euid, e.display_name AS ename
               FROM documents d LEFT JOIN entities e ON e.id = d.entity_id
              WHERE d.wiki_id = ? AND d.deleted = 0 AND d.scope <> '[]' ORDER BY d.id`,
            )
            .all(w.id)
            .filter((d) => {
              const lower = foldName((JSON.parse(d.scope) as string[]).join(' '));
              return words.every((x) => lower.includes(x));
            })
            .slice(offset, offset + limit + 1),
        ).map((d) => ({
          document: d.duid,
          documentName: d.dname,
          entity: d.euid,
          entityName: d.ename,
          scope: JSON.parse(d.scope) as string[],
        }))
      : [];
    // W5c.1 (ADR 0142): map features by name (never a deleted map's). Agents never get hidden ones (ADR 0143: the
    // editor only); the owner's reader search is searchPage.
    const mapFeatures = cut(
      'mapFeatures',
      this.db
        .prepare<
          [string, number, number, number],
          { uid: string; name: string; type: string; muid: string; mname: string; euid: string | null }
        >(
          `SELECT f.uid, f.name, f.type, me.uid AS muid, me.display_name AS mname, e.uid AS euid
           FROM map_features_fts JOIN map_features f ON f.id = map_features_fts.rowid
           JOIN maps m ON m.entity_id = f.map_id JOIN entities me ON me.id = m.entity_id
           LEFT JOIN entities e ON e.id = f.entity_id
          WHERE map_features_fts MATCH ? AND f.wiki_id = ? AND f.deleted = 0 AND f.hidden = 0 AND m.deleted = 0
            AND me.deleted = 0
          ORDER BY rank, f.id LIMIT ? OFFSET ?`,
        )
        .all(q, w.id, limit + 1, offset),
    ).map((r) => ({
      feature: r.uid,
      name: r.name,
      type: r.type,
      map: r.muid,
      mapName: r.mname,
      entity: r.euid,
    }));
    return {
      blocks,
      facts,
      ...(points.length ? { points } : {}),
      ...(scopes.length ? { scopes } : {}),
      ...(mapFeatures.length ? { mapFeatures } : {}),
      ...(Object.keys(more).length ? { more } : {}),
    };
  }

  /** A record's history: every change, oldest first, with the revision that made it. */
  history(
    uid: string,
  ): { revision: string; author: string; appliedAt: number | null; before: unknown; after: unknown }[] {
    const kind: ItemKind | null = uid.startsWith('e_')
      ? 'entity'
      : uid.startsWith('f_')
        ? 'fact'
        : uid.startsWith('d_')
          ? 'document'
          : uid.startsWith('b_')
            ? 'block'
            : null;
    if (!kind)
      throw new WikiError('INVALID', `${uid} has no history (entities, facts, documents and blocks do).`);
    const id =
      kind === 'entity'
        ? this.store.entity(uid).id
        : kind === 'fact'
          ? this.store.fact(uid).id
          : kind === 'document'
            ? this.store.document(uid).id
            : this.store.block(uid).id;
    return this.db
      .prepare<
        [string, number],
        { uid: string; author: string; applied_at: number | null; before: string | null; after: string }
      >(
        'SELECT r.uid, r.author, r.applied_at, c.before, c.after FROM changes c JOIN revisions r ON r.id = c.revision_id WHERE c.item_kind = ? AND c.item_id = ? ORDER BY c.id',
      )
      .all(kind, id)
      .map((c) => ({
        revision: c.uid,
        author: c.author,
        appliedAt: c.applied_at,
        before: c.before ? (JSON.parse(c.before) as unknown) : null,
        after: JSON.parse(c.after) as unknown,
      }));
  }

  /** Why a fact stands (design 5D's `why`): the rulings it cites, the facts a deduction follows from, its history. */
  why(uid: string) {
    const f = this.store.fact(uid);
    const s = this.store.factState(f);
    // WRITE-4 (ADR 0169): a withdrawn ruling still cited says so.
    const rulings = s.rulings.map((r) => {
      const row = this.db
        .prepare<[string], { uid: string; decided_on: string; summary: string; words: string }>(
          'SELECT uid, decided_on, summary, words FROM rulings WHERE uid = ?',
        )
        .get(r)!;
      const w = this.store.rulingWithdrawal(r);
      return { ...row, ...(w ? { withdrawn: withdrawnRuling(w) } : {}) };
    });
    return {
      fact: this.factView(f),
      rulings,
      sources: s.sources.map((x) => this.factView(this.store.fact(x))),
      history: this.history(uid),
    };
  }

  /**
   * An entity's typed links (W2a, ADR 0105; W2a.2, ADR 0107): the pages its source said it depends on and is related
   * to, and the ones that say so of it. Structure, not facts: they carry no dates and no canon status. A link points at
   * an entity, at one of its documents where the source named it, or at a wiki-level document (a guide) alone.
   */
  links(
    wiki: string,
    ref: string,
  ): {
    outgoing: LinkView[];
    incoming: LinkView[];
  } {
    const w = this.wiki(wiki);
    const e = this.entityRow(w, ref);
    type Row = {
      rel: 'depends_on' | 'related';
      uid: string | null;
      display_name: string | null;
      type_key: string | null;
      doc_uid: string | null;
      doc_name: string | null;
      doc_kind: string | null;
      to_view: WikiView | null;
    };
    const out = this.db
      .prepare<[number, number], Row>(
        `SELECT l.rel, e.uid, e.display_name, e.type_key, d.uid AS doc_uid, d.name AS doc_name, d.kind AS doc_kind, l.to_view
           FROM links l LEFT JOIN entities e ON e.id = l.to_entity LEFT JOIN documents d ON d.id = l.to_document
          WHERE l.wiki_id = ? AND l.from_entity = ? AND (e.id IS NULL OR e.deleted = 0) AND (d.id IS NULL OR d.deleted = 0)
          ORDER BY l.rel, ifnull(e.display_name, d.name), d.name`,
      )
      .all(w.id, e.id);
    const inc = this.db
      .prepare<[number, number], Row>(
        `SELECT l.rel, e.uid, e.display_name, e.type_key, d.uid AS doc_uid, d.name AS doc_name, d.kind AS doc_kind, NULL AS to_view
           FROM links l JOIN entities e ON e.id = l.from_entity LEFT JOIN documents d ON d.id = l.to_document
          WHERE l.wiki_id = ? AND l.to_entity = ? AND e.deleted = 0
          ORDER BY l.rel, e.display_name`,
      )
      .all(w.id, e.id);
    const view = (r: Row, incoming: boolean): LinkView => ({
      rel: r.rel,
      ...(r.uid ? { uid: r.uid, name: r.display_name ?? '', type: r.type_key ?? '' } : {}),
      ...(!incoming && r.doc_uid
        ? { document: { uid: r.doc_uid, name: r.doc_name ?? '', kind: r.doc_kind ?? 'entity' } }
        : {}),
      ...(!incoming && r.to_view ? { view: { name: r.to_view, href: viewHref(r.to_view) } } : {}),
    });
    return { outgoing: out.map((r) => view(r, false)), incoming: inc.map((r) => view(r, true)) };
  }

  /**
   * W2b (ADR 0108, part 4 item 3): the wiki's generated chronology (`wiki:view/chronology`): every dated event in date
   * order, with its participants, paged; events with no date or an unknown one listed beside it.
   */
  chronologyView(wiki: string, o: { offset?: number; limit?: number } = {}): ChronologyView {
    const w = this.wiki(wiki);
    const say = describer(this.store, w.id);
    const offset = Math.max(0, o.offset ?? 0);
    const limit = Math.min(500, Math.max(1, o.limit ?? 100));
    const dated = `FROM entities ev JOIN facts d ON d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0
       WHERE ev.wiki_id = ? AND ev.type_key = 'event' AND ev.deleted = 0 AND d.value_lo IS NOT NULL
         AND json_extract(d.value_date, '$.kind') <> 'unknown'`;
    const total = (
      this.db.prepare<[number], { n: number }>(`SELECT COUNT(*) AS n ${dated}`).get(w.id) ?? { n: 0 }
    ).n;
    const sequence = eventSequence(this.store, w.id);
    const rows = this.db
      .prepare<[number], { id: number; uid: string; display_name: string; value_date: string; lo: number }>(
        `SELECT ev.id, ev.uid, ev.display_name, d.value_date,d.value_lo lo ${dated} ORDER BY ev.id,d.id`,
      )
      .all(w.id)
      .map((r) => ({ ...r, ...sequence.info(r.uid) }))
      .sort((a, b) => (a.sequencePos ?? a.lo) - (b.sequencePos ?? b.lo) || a.sequence - b.sequence)
      .slice(offset, offset + limit);
    const parts = this.db.prepare<[number], { display_name: string }>(
      `SELECT e.display_name FROM facts f JOIN entities e ON e.id = f.value_entity
        WHERE f.subject_id = ? AND f.property = 'participant' AND f.deleted = 0 AND e.deleted = 0 ORDER BY e.display_name`,
    );
    const undated = this.db
      .prepare<[number], { display_name: string }>(
        `SELECT ev.display_name FROM entities ev WHERE ev.wiki_id = ? AND ev.type_key = 'event' AND ev.deleted = 0
           AND NOT EXISTS (SELECT 1 FROM facts d WHERE d.subject_id = ev.id AND d.property = 'date' AND d.deleted = 0
                           AND d.value_lo IS NOT NULL AND json_extract(d.value_date, '$.kind') <> 'unknown')
         ORDER BY ev.id`,
      )
      .all(w.id)
      .map((r) => r.display_name);
    return {
      view: 'chronology',
      href: viewHref('chronology'),
      total,
      offset,
      events: rows.map((r) => {
        const d = JSON.parse(r.value_date) as DateSpec;
        return {
          uid: r.uid,
          name: r.display_name,
          date: say.date(d),
          participants: parts.all(r.id).map((p) => p.display_name),
          ...(isSpan(d) ? { lasts: true as const } : {}),
        };
      }),
      undated: { count: undated.length, names: undated.slice(0, 50) },
    };
  }

  /** An entity's free tags (W2a.2: themes, motifs, favourites; tags that facts or the type give are generated). */
  tags(wiki: string, ref: string): string[] {
    const w = this.wiki(wiki);
    const e = this.entityRow(w, ref);
    return this.db
      .prepare<[number, number], { tag: string }>(
        'SELECT tag FROM tags WHERE wiki_id = ? AND entity_id = ? ORDER BY tag COLLATE NOCASE',
      )
      .all(w.id, e.id)
      .map((r) => r.tag);
  }

  /** The wiki-level documents (W2a: the governance pages), in order. */
  governance(wiki: string): { uid: string; name: string }[] {
    return this.wikiDocuments(wiki, 'governance').map(({ uid, name }) => ({ uid, name }));
  }

  /**
   * The wiki-level documents (W2a.2, ADR 0107): governance, guides (material for agents) and narrative planning pages,
   * each with its place and order; of one kind, or all.
   */
  wikiDocuments(
    wiki: string,
    kind?: WikiDocumentKind,
  ): { uid: string; name: string; kind: WikiDocumentKind; folder: string; position: number | null }[] {
    const w = this.wiki(wiki);
    return this.db
      .prepare<
        [number, string | null, string | null],
        { uid: string; name: string; kind: WikiDocumentKind; folder: string; position: number | null }
      >(
        `SELECT uid, name, kind, folder, position FROM documents
          WHERE wiki_id = ? AND entity_id IS NULL AND deleted = 0 AND (? IS NULL OR kind = ?)
          ORDER BY kind, position IS NULL, position, folder, id`,
      )
      .all(w.id, kind ?? null, kind ?? null);
  }

  /**
   * W2a.2 (ADR 0107): every entity a reference could mean, labelled by type: by uid or address one; by name, every
   * entity that has (or had) exactly that name, and every entity whose current name is that name qualified
   * (`Shenxia - Imperial State` for `Shenxia`). Two entities can share a name (the continent and the state that rules
   * it): a lookup returns both. W3b.2 (ADR 0117): exact names win (`nameTiers`): what a lower tier finds, and an entity
   * whose name only begins with it, comes back as `also`, never as an ambiguity.
   */
  matches(
    wiki: string,
    ref: string,
  ): {
    uid: string;
    type: string;
    name: string;
    address: string;
    how: 'exact' | 'former' | 'alias' | 'qualified' | 'also';
  }[] {
    const w = this.wiki(wiki);
    type How = 'exact' | 'former' | 'alias' | 'qualified' | 'also';
    const one = (e: EntityRow, how: How) => ({
      uid: e.uid,
      type: e.type_key,
      name: e.display_name,
      address: e.slug,
      how,
    });
    if (/^e_[0-9a-z]{16}$/.test(ref)) return [one(this.entityRow(w, ref), 'exact')];
    const at = this.store.entityByAddress(w.id, ref);
    const byAddress = at ? this.store.follow(at) : null;
    if (byAddress && !byAddress.deleted) return [one(byAddress, 'exact')];
    const out = new Map<string, ReturnType<typeof one>>();
    const tiers = this.nameTiers(w, ref);
    for (const m of tiers.hits) {
      const e = this.store.entity(m.uid);
      out.set(
        e.uid,
        one(e, tiers.tier === 2 ? 'alias' : normName(e.display_name) === normName(ref) ? 'exact' : 'former'),
      );
    }
    const exactly = out.size > 0;
    for (const m of tiers.others) if (!out.has(m.uid)) out.set(m.uid, one(this.store.entity(m.uid), 'also'));
    for (const m of this.findQualified(w, ref))
      if (!out.has(m.uid)) out.set(m.uid, one(m, exactly ? 'also' : 'qualified'));
    // W4d.2 (ADR 0129, BR-016): an image answers a name only when the name is exactly its title and no other entity
    // bears it; one whose title only begins with the name, or once had it, is “also”, never the answer.
    const all = [...out.values()];
    const others = all.some((m) => m.how !== 'also' && m.type !== 'image');
    return all.map((m) =>
      m.type === 'image' && m.how !== 'also' && (others || m.how !== 'exact')
        ? { ...m, how: 'also' as const }
        : m,
    );
  }

  /**
   * W3b.2 (ADR 0117): what became of an entity that is no longer there (folded in, merged, or deleted, with or without a
   * redirect), and the revision that did it; null while it stands. Read from the revision's own operations.
   */
  whereabouts(
    wiki: string,
    uid: string,
  ): {
    uid: string;
    name: string;
    how: 'folded' | 'merged' | 'deleted';
    into: { uid: string; name: string } | null;
    revision: string | null;
    words: string;
  } | null {
    const w = this.wiki(wiki);
    if (!/^e_[0-9a-z]{16}$/.test(uid)) return null;
    let e: EntityRow;
    try {
      e = this.store.entity(uid);
    } catch {
      return null;
    }
    if (e.wiki_id !== w.id || !e.deleted) return null;
    const target = e.redirect_id !== null ? this.store.follow(e) : null;
    const into = target && !target.deleted ? { uid: target.uid, name: target.display_name } : null;
    const rev = this.db
      .prepare<[number], { uid: string; ops: string; result: string | null }>(
        `SELECT r.uid, r.ops, r.result FROM changes c JOIN revisions r ON r.id = c.revision_id
          WHERE c.item_kind = 'entity' AND c.item_id = ? ORDER BY c.id DESC LIMIT 1`,
      )
      .get(e.id);
    let how: 'folded' | 'merged' | 'deleted' = 'deleted';
    if (rev) {
      const refs = rev.result
        ? ((JSON.parse(rev.result) as { refs?: Record<string, string> }).refs ?? {})
        : {};
      const isIt = (x: unknown) => typeof x === 'string' && (x === uid || refs[x] === uid);
      for (const op of JSON.parse(rev.ops) as { op: string; from?: string; entity?: string }[]) {
        if (op.op === 'fold_entity' && isIt(op.from)) how = 'folded';
        else if (op.op === 'merge_entities' && isIt(op.from)) how = 'merged';
      }
    }
    const by = rev ? ` by ${rev.uid}` : '';
    const words =
      how === 'folded' && into
        ? `${e.display_name} (${uid}) was folded into ${into.name}${by}: its uid and addresses lead to ${into.name} (${into.uid}).`
        : how === 'merged' && into
          ? `${e.display_name} (${uid}) was merged into ${into.name}${by}: its uid and addresses lead to ${into.name} (${into.uid}).`
          : into
            ? `${e.display_name} (${uid}) was deleted${by}; its uid redirects to ${into.name} (${into.uid}).`
            : `${e.display_name} (${uid}) was deleted${by}.`;
    return { uid, name: e.display_name, how, into, revision: rev?.uid ?? null, words };
  }

  /** Entities whose current name is `name - <qualifier>` or `name (<qualifier>)`. */
  private findQualified(w: WikiRow, name: string): EntityRow[] {
    const q = ftsPhrase(name);
    if (!q) return [];
    const want = normName(name);
    return this.db
      .prepare<[string, number], EntityRow>(
        `SELECT DISTINCT e.* FROM facts_fts JOIN facts f ON f.id = facts_fts.rowid JOIN entities e ON e.id = f.subject_id
          WHERE facts_fts MATCH ? AND f.property = 'name' AND f.deleted = 0 AND e.deleted = 0 AND f.wiki_id = ? AND e.person_id IS NULL
          LIMIT 200`,
      )
      .all(q, w.id)
      .filter((e) => {
        const n = normName(e.display_name);
        return n.startsWith(`${want} - `) || n.startsWith(`${want} (`);
      });
  }

  /** The wiki's calendar (for reading a date written as text). */
  calendar(wiki: string): WikiCalendar {
    return this.store.calendar(this.wiki(wiki).id);
  }

  /** The open questions for the owner (W4c.6, ADR 0127: never an unresolved point; those are `points`). */
  openQuestions(wiki: string): { question: string; kind: string; text: string; items: string[] }[] {
    const w = this.wiki(wiki);
    return this.db
      .prepare<[number], { id: number; uid: string; kind: string; text: string }>(
        // W4h (ADR 0147, FB-062): a withdrawn question is not open.
        `SELECT id, uid, kind, text FROM questions q WHERE wiki_id = ? AND ${OPEN_QUESTION} ORDER BY id`,
      )
      .all(w.id)
      .map((q) => ({
        question: q.uid,
        kind: q.kind,
        text: q.text,
        // The records it names, and the unresolved facts attached to it (design 3A).
        items: this.db
          .prepare<[number, number], { item_kind: 'entity' | 'fact' | 'block'; item_id: number }>(
            `SELECT item_kind, item_id FROM question_items WHERE question_id = ?
             UNION SELECT 'fact', f.id FROM facts f JOIN questions q2 ON q2.point_id = f.point_id WHERE q2.id = ? AND f.deleted = 0`,
          )
          .all(q.id, q.id)
          .map((i) => this.store.uidOf(i.item_kind, i.item_id)),
      }));
  }

  private questionAuthors(wikiId: number) {
    return this.db
      .prepare<[number], { author: string }>(
        'SELECT DISTINCT v.author FROM questions q JOIN revisions v ON v.id=q.created_rev WHERE q.wiki_id=? AND q.became_point IS NULL',
      )
      .all(wikiId)
      .map(({ author }) => ({ author, connection: whoOf(author, false).connection }));
  }

  questionFacets(wiki: string) {
    const id = this.wiki(wiki).id;
    return {
      connections: [...new Set(this.questionAuthors(id).map((a) => a.connection))].sort(),
      workstreams: this.db
        .prepare<[number], { uid: string; title: string }>(
          'SELECT DISTINCT w.uid,w.title FROM questions q JOIN workstreams w ON w.id=q.workstream_id WHERE q.wiki_id=? AND q.became_point IS NULL ORDER BY w.title',
        )
        .all(id),
    };
  }

  /**
   * W3b (ADR 0114; W3 part 9): the wiki's questions for the owner, every kind (an agent's `wiki_ask`, a revert's overlap,
   * a date the calendar could not keep), open first then the latest answered, each with its sides and context, the
   * records it names, and its answer and the ruling the answer became.
   */
  questions(
    wiki: string,
    o: QuestionOptions & { dashboard?: boolean } = {},
  ): { total: number; questions: QuestionView[] } {
    const w = this.wiki(wiki);
    const state = o.state ?? 'open';
    // W4c.6 (ADR 0127): the import's questions that became unresolved points are not questions.
    // W5b.3 (ADR 0144): to_carry_out is the queue of answers not yet carried out, oldest first.
    const queue = state === 'to_carry_out';
    const filter =
      state === 'open'
        ? OPEN_QUESTION
        : state === 'answered'
          ? "q.state = 'answered' AND q.became_point IS NULL"
          : 'q.became_point IS NULL';
    const clauses = [queue ? TO_CARRY_OUT : filter];
    const params: (string | number)[] = [w.id];
    const add = (condition: string, ...args: (string | number)[]) => {
      clauses.push(condition);
      params.push(...args);
    };
    if (o.uid) add('q.uid=?', o.uid);
    if (o.answeredFrom !== undefined) add('q.answered_at >= ?', o.answeredFrom);
    if (o.answeredBefore !== undefined) add('q.answered_at < ?', o.answeredBefore);
    if (o.text) add('(instr(lower(q.text),lower(?)) OR instr(lower(q.answer),lower(?)))', o.text, o.text);
    if (o.connection) {
      const authors = this.questionAuthors(w.id)
        .filter((a) => a.connection === o.connection)
        .map((a) => a.author);
      add('v.author IN (SELECT value FROM json_each(?))', JSON.stringify(authors));
    }
    if (o.workstream) add('ws.uid=?', o.workstream);
    if (o.entity)
      add(
        'EXISTS (SELECT 1 FROM question_entities i JOIN entities e ON e.id=i.entity_id WHERE i.question_id=q.id AND (e.uid=? OR (? AND e.deleted=0 AND e.person_id=(SELECT id FROM entities WHERE uid=?))))',
        o.entity,
        Number(o.includeLives === true),
        o.entity,
      );
    if (o.carryOut === 'to_carry_out') add(TO_CARRY_OUT);
    else if (o.carryOut)
      add(
        `${CARRIES_OUT} AND EXISTS (SELECT 1 FROM answer_outcomes a WHERE a.question_id=q.id AND a.answered_at=q.answered_at AND a.answered_rev IS q.answered_rev AND a.outcome=?)`,
        o.carryOut,
      );
    const source =
      'FROM questions q LEFT JOIN revisions v ON v.id=q.created_rev LEFT JOIN workstreams ws ON ws.id=q.workstream_id';
    const where = ' AND ' + clauses.join(' AND ');
    const direction = (o.direction ?? (queue ? 'asc' : 'desc')) === 'asc' ? 'ASC' : 'DESC';
    const date =
      o.sort === 'asked' || state === 'open'
        ? 'q.created_at'
        : state === 'all'
          ? 'COALESCE(q.answered_at,q.created_at)'
          : 'q.answered_at';
    const first = state === 'all' ? "q.state = 'open' AND qw.question_id IS NULL DESC, " : '';
    const total = this.db
      .prepare<(string | number)[], { n: number }>(
        `SELECT COUNT(*) AS n ${source} WHERE q.wiki_id = ?${where}`,
      )
      .get(...params)!.n;
    const rows = this.db
      .prepare<
        (string | number)[],
        {
          id: number;
          uid: string;
          kind: string;
          text: string;
          details: string;
          state: 'open' | 'answered';
          answer: string | null;
          answered_at: number | null;
          answered_rev: number | null;
          version: string;
          created_at: number;
          ruling: string | null;
          ruling_withdrawn_by: string | null;
          author: string | null;
          point: string | null;
          point_text: string | null;
          point_state: PointView['state'] | null;
          stream: string | null;
          title: string | null;
          withdrawn_by: string | null;
          withdrawn_at: number | null;
        }
      >(
        `SELECT q.id, q.uid, q.kind, q.text, q.details, q.state, q.answer, q.answered_at, q.answered_rev, q.created_at,
                COALESCE((SELECT uid FROM revisions WHERE id=q.answered_rev),'legacy:'||q.id||':'||q.answered_at) AS version,
                r.uid AS ruling, (SELECT x.uid FROM ruling_withdrawals rw JOIN revisions x ON x.id = rw.revision_id
                                   WHERE rw.ruling_id = r.id) AS ruling_withdrawn_by,
                v.author, p.uid AS point, p.text AS point_text, p.state AS point_state,
                wr.uid AS withdrawn_by, qw.withdrawn_at, ws.uid AS stream, ws.title
           ${source} LEFT JOIN rulings r ON r.id = q.ruling_id
                LEFT JOIN points p ON p.id = q.point_id
                LEFT JOIN question_withdrawals qw ON qw.question_id = q.id LEFT JOIN revisions wr ON wr.id = qw.revision_id
          WHERE q.wiki_id = ?${where}
          ORDER BY ${first}${date} ${direction}, q.id ${direction} LIMIT ? OFFSET ?`,
      )
      .all(...params, Math.min(Math.max(1, o.limit ?? 50), 200), Math.max(0, o.offset ?? 0));
    const ids = JSON.stringify(rows.map((q) => q.id));
    const items = byParent(
      this.db
        .prepare<
          [string, number, number, number],
          {
            parent: number;
            uid: string | null;
            deleted: number | null;
            item_kind: string;
            passage: string | null;
          }
        >(
          `
 WITH page AS (SELECT value id FROM json_each(?)), refs AS (
 SELECT question_id,item_kind,item_id FROM question_items WHERE question_id IN (SELECT id FROM page)
 UNION SELECT q.id,'fact',f.id FROM questions q JOIN facts f ON f.point_id=q.point_id WHERE q.id IN (SELECT id FROM page) AND f.deleted=0)
 SELECT question_id parent,item_kind,COALESCE(e.uid,f.uid,b.uid,d.uid) uid,e.deleted,
 CASE WHEN ? AND b.deleted=0 AND bd.deleted=0 AND bd.wiki_id=?
           AND (bd.entity_id IS NULL OR bo.deleted=0)
 THEN substr(b.text,1,300) || CASE WHEN length(b.text)>300 THEN '…' ELSE '' END END passage
 FROM refs
 LEFT JOIN entities e ON item_kind='entity' AND e.id=item_id
 LEFT JOIN facts f ON item_kind='fact' AND f.id=item_id
 LEFT JOIN blocks b ON item_kind='block' AND b.id=item_id
 LEFT JOIN documents bd ON bd.id=b.document_id
 LEFT JOIN entities bo ON bo.id=bd.entity_id AND bo.wiki_id=bd.wiki_id
 LEFT JOIN documents d ON item_kind='document' AND d.id=item_id AND d.wiki_id=?
 ORDER BY question_id,item_kind,item_id`,
        )
        .all(ids, Number(!!o.dashboard), w.id, w.id),
    );
    const records = byParent(
      this.db
        .prepare<
          [string, number, number],
          {
            parent: number;
            type: string;
            owner: string | null;
            document: number;
            uid: string;
            name: string;
            deleted: number;
          }
        >(
          `
 WITH page AS (SELECT value id FROM json_each(?))
 SELECT i.question_id parent,0 document,e.uid,e.display_name name,e.deleted,e.type_key type,NULL owner FROM question_entities i
 JOIN entities e ON e.id=i.entity_id AND e.wiki_id=? WHERE i.question_id IN (SELECT id FROM page)
 UNION SELECT i.question_id,1,d.uid,COALESCE(e.display_name || ' › ','') || d.name,
 d.deleted OR (d.entity_id IS NOT NULL AND COALESCE(e.deleted,1)),d.kind,e.uid FROM question_items i
 LEFT JOIN blocks b ON i.item_kind='block' AND b.id=i.item_id
 JOIN documents d ON d.id=CASE WHEN i.item_kind='document' THEN i.item_id ELSE b.document_id END
 LEFT JOIN entities e ON e.id=d.entity_id AND e.wiki_id=d.wiki_id
 WHERE i.question_id IN (SELECT id FROM page) AND d.wiki_id=?
 AND (i.item_kind='document' OR d.entity_id IS NULL) ORDER BY name`,
        )
        .all(ids, w.id, w.id),
    );
    const answers = new Answers(this.store).forPage(rows);
    return {
      total,
      questions: rows.map((q) => {
        const d = JSON.parse(q.details) as { sides?: string[]; context?: string; withdrawalReason?: string };
        const refs = items.get(q.id) ?? [];
        const deletedItems = refs.flatMap((i) => (i.deleted && i.uid ? [i.uid] : []));
        const missingDocuments = refs.filter((i) => i.item_kind === 'document' && !i.uid).length;
        const passages = refs.flatMap((i) => (i.uid && i.passage ? [{ uid: i.uid, text: i.passage }] : []));
        const carryOut = answers.outcome(q);
        const history = answers.history(q.id);
        const named = (records.get(q.id) ?? []).map(({ owner, type, ...r }) => ({
          ...r,
          ...(owner ? { owner } : {}),
          ...(r.document || o.dashboard ? { type } : {}),
        }));
        return {
          question: q.uid,
          kind: q.kind,
          text: q.text,
          ...(d.sides?.length ? { sides: d.sides } : {}),
          ...(d.context ? { context: d.context } : {}),
          ...(deletedItems.length ? { deletedItems } : {}),
          items: refs.flatMap((i) => (i.uid ? [i.uid] : [])),
          ...(missingDocuments ? { missingDocuments } : {}),
          ...(passages.length ? { passages } : {}),
          state: q.state,
          askedBy: q.author,
          createdAt: q.created_at,
          ...(q.answer !== null ? { answer: q.answer } : {}),
          ...(q.answered_at !== null ? { answeredAt: q.answered_at, answerVersion: q.version } : {}),
          ...(q.ruling ? { ruling: q.ruling } : {}),
          // WRITE-4 (ADR 0169): its ruling was withdrawn (the answer reverted, and the question answered again).
          ...(q.ruling && q.ruling_withdrawn_by ? { rulingWithdrawnBy: q.ruling_withdrawn_by } : {}),
          ...(q.point ? { point: { uid: q.point, text: q.point_text!, state: q.point_state! } } : {}),
          ...(carryOut ? { carryOut } : {}),
          ...(history.length ? { history } : {}),
          ...(named.length ? { records: named } : {}),
          ...(q.author ? { connection: whoOf(q.author, false).connection } : {}),
          ...(q.stream ? { workstream: { uid: q.stream, title: q.title! } } : {}),
          ...(q.withdrawn_by
            ? {
                withdrawn: {
                  revision: q.withdrawn_by,
                  at: q.withdrawn_at!,
                  ...(d.withdrawalReason ? { reason: d.withdrawalReason } : {}),
                },
              }
            : {}),
        };
      }),
    };
  }

  /**
   * W5b.3 (ADR 0144): an agent records that an answer has been carried out (with the revisions that did it) or that
   * there is nothing to change (with the reason). Not a revision: a record about canon, which the owner can set back.
   */
  markAnswer(
    wiki: string,
    question: string,
    o: {
      answerVersion: string;
      outcome: 'carried_out' | 'nothing_to_change';
      revisions?: readonly string[];
      reason?: string;
      author?: string;
    },
  ): QuestionView {
    const w = this.wiki(wiki);
    new Answers(this.store).mark(w.id, question, {
      answerVersion: o.answerVersion,
      outcome: o.outcome,
      revisions: o.revisions ?? [],
      ...(o.reason !== undefined ? { reason: o.reason } : {}),
      author: o.author ?? 'mcp',
    });
    const scope = new RevisionScope(this.store);
    scope.tryRead(() => scope.question(this.store.question(question).id));
    wikiChanged({ wiki, change: 'question', scope: scope.result });
    return this.questionView(wiki, question);
  }

  /** W5b.3 (ADR 0144): the owner sets an answer back to carry out (on the Questions page). */
  answerToCarryOut(wiki: string, question: string, reason: string, decisionVersion: string): QuestionView {
    const w = this.wiki(wiki);
    new Answers(this.store).setBack(w.id, question, reason, decisionVersion);
    const scope = new RevisionScope(this.store);
    scope.tryRead(() => scope.question(this.store.question(question).id));
    wikiChanged({ wiki, change: 'question', scope: scope.result });
    return this.questionView(wiki, question);
  }

  /** One question as the questions list shows it. */
  private questionView(wiki: string, question: string): QuestionView {
    const found = this.questions(wiki, { state: 'all', uid: question }).questions[0];
    if (!found) throw new WikiError('NOT_FOUND', `No question ${question}.`);
    return found;
  }

  /**
   * W4c.6 (ADR 0127): the wiki's unresolved points: open ones first, then settled, newest first; of one entity (or
   * several, a person and its lives) when given. Withdrawn points (their recording reverted) only with state `all`.
   */
  points(
    wiki: string,
    o: {
      entities?: readonly string[];
      state?: 'open' | 'settled' | 'current' | 'all';
      offset?: number;
      limit?: number;
    } = {},
  ): { total: number; points: PointView[] } {
    const w = this.wiki(wiki);
    const state = o.state ?? 'current';
    const conds = ['p.wiki_id = ?'];
    const params: (string | number)[] = [w.id];
    if (state === 'open' || state === 'settled') {
      conds.push('p.state = ?');
      params.push(state);
    } else if (state === 'current') conds.push("p.state <> 'withdrawn'");
    if (o.entities) {
      const ids = o.entities.map((e) => this.store.entity(e).id);
      if (!ids.length) return { total: 0, points: [] };
      conds.push(`p.entity_id IN (${ids.map(() => '?').join(', ')})`);
      params.push(...ids);
    }
    const where = conds.join(' AND ');
    const total = this.db
      .prepare<(string | number)[], { n: number }>(`SELECT COUNT(*) AS n FROM points p WHERE ${where}`)
      .get(...params)!.n;
    const rows = this.db
      .prepare<
        (string | number)[],
        {
          id: number;
          uid: string;
          entity_id: number;
          text: string;
          state: PointView['state'];
          settlement: string | null;
          settled_at: number | null;
          created_at: number;
          created: string | null;
          author: string | null;
          settled: string | null;
          narrowed: string | null;
          withdrawn: string | null;
          ruling: string | null;
        }
      >(
        `SELECT p.id, p.uid, p.entity_id, p.text, p.state, p.settlement, p.settled_at, p.created_at,
                c.uid AS created, c.author, s.uid AS settled, r.uid AS ruling, n.uid AS narrowed,
                CASE WHEN p.state='withdrawn' THEN (
                  SELECT w.uid FROM side_effects fx JOIN revisions w ON w.id=fx.revision_id
                   WHERE json_extract(fx.do_stmt,'$.sql') = 'UPDATE points SET state = ''withdrawn'' WHERE id = ?'
                     AND json_extract(fx.do_stmt,'$.params[0]') = +p.id
                   ORDER BY w.application_seq DESC LIMIT 1
                ) END AS withdrawn
           FROM points p LEFT JOIN revisions c ON c.id = p.created_rev LEFT JOIN revisions s ON s.id = p.settled_rev
                LEFT JOIN revisions n ON n.id=p.narrowed_rev
                LEFT JOIN rulings r ON r.id = p.ruling_id
          WHERE ${where}
          ORDER BY p.state = 'open' DESC, COALESCE(p.settled_at, p.created_at) DESC, p.id DESC LIMIT ? OFFSET ?`,
      )
      .all(...params, Math.min(Math.max(1, o.limit ?? 200), 1000), Math.max(0, o.offset ?? 0));
    const items = this.db.prepare<[number, number], { item_kind: 'fact' | 'block'; item_id: number }>(
      `SELECT item_kind, item_id FROM point_items WHERE point_id = ?
       UNION SELECT 'fact', id FROM facts WHERE point_id = ? AND deleted = 0`,
    );
    const questions = this.db.prepare<[number], { uid: string; text: string; state: string }>(
      `SELECT uid, text, state FROM questions q WHERE point_id = ? AND became_point IS NULL AND ${NOT_WITHDRAWN}
        ORDER BY state = 'open' DESC, id`,
    );
    // W4e (ADR 0132): a point keeps a block of a retired document among its items; that block is listed as retired.
    const retiredBlock = this.db.prepare<[number], { n: number }>(
      'SELECT 1 AS n FROM blocks b JOIN documents d ON d.id = b.document_id WHERE b.id = ? AND d.deleted = 1',
    );
    const pointItems = (rows: readonly { item_kind: 'fact' | 'block'; item_id: number }[]) => {
      const retired = rows
        .filter((i) => i.item_kind === 'block' && retiredBlock.get(i.item_id))
        .map((i) => this.store.uidOf('block', i.item_id));
      return {
        items: rows.map((i) => this.store.uidOf(i.item_kind, i.item_id)),
        ...(retired.length ? { retired } : {}),
      };
    };
    return {
      total,
      points: rows.map((p) => {
        const e = this.store.entity(p.entity_id);
        return {
          point: p.uid,
          entity: { uid: e.uid, name: e.display_name },
          text: p.text,
          state: p.state,
          ...pointItems(items.all(p.id, p.id)),
          recordedBy: p.author,
          recordedIn: p.created,
          recordedAt: p.created_at,
          ...(p.settlement !== null ? { settlement: p.settlement } : {}),
          ...(p.narrowed ? { narrowedIn: p.narrowed } : {}),
          ...(p.withdrawn ? { withdrawnIn: p.withdrawn } : {}),
          ...(p.settled ? { settledIn: p.settled } : {}),
          ...(p.settled_at !== null ? { settledAt: p.settled_at } : {}),
          ...(p.ruling ? { ruling: p.ruling } : {}),
          questions: questions.all(p.id).map((q) => ({ question: q.uid, text: q.text, state: q.state })),
        };
      }),
    };
  }

  /**
   * W3b (ADR 0114; W3 part 9): the owner answers a question, in their own words. When they say the answer settles canon
   * it becomes a ruling as well: the owner's words, the summary they give, today's date, and the question's entities and
   * facts as its scope. One revision by the owner; reverting it opens the question again.
   */
  answerQuestion(
    wiki: string,
    question: string,
    o: {
      answer: string;
      ruling?: { summary: string };
      /** W4c.6 (ADR 0127): the answer settles the unresolved point the question is about. */
      settles?: boolean;
      author?: string;
      today?: string;
    },
  ): ApplyResult & { ruling?: string } {
    const w = this.wiki(wiki);
    const q = this.db
      .prepare<[string, number], { id: number; state: string; kind: string; withdrawn: string | null }>(
        `SELECT id, state, kind, (SELECT r.uid FROM question_withdrawals qw JOIN revisions r ON r.id = qw.revision_id
                                   WHERE qw.question_id = questions.id) AS withdrawn
           FROM questions WHERE uid = ? AND wiki_id = ? AND became_point IS NULL`,
      )
      .get(question, w.id);
    if (!q) throw new WikiError('NOT_FOUND', `No question ${question}.`);
    // W4h (ADR 0147, FB-062): a withdrawn question takes no answer.
    if (q.withdrawn)
      throw new WikiError('REVISION_STATE', `Question ${question} was withdrawn by ${q.withdrawn}.`);
    if (q.state !== 'open')
      throw new WikiError('REVISION_STATE', `Question ${question} is already answered.`);
    const answer = o.answer.trim();
    if (!answer) throw new WikiError('INVALID', 'An answer needs words.');
    const scope = this.db
      .prepare<[number, number], { item_kind: 'entity' | 'fact'; item_id: number }>(
        `SELECT item_kind, item_id FROM question_items WHERE question_id = ? AND item_kind IN ('entity', 'fact')
         UNION SELECT 'fact', f.id FROM facts f JOIN questions q2 ON q2.point_id = f.point_id WHERE q2.id = ? AND f.deleted = 0`,
      )
      .all(q.id, q.id)
      .map((i) => this.store.uidOf(i.item_kind, i.item_id));
    const ops: unknown[] = [];
    if (o.ruling)
      ops.push({
        op: 'create_ruling',
        ref: '$ruling',
        summary: o.ruling.summary.trim() || answer.slice(0, 120),
        words: answer,
        decidedOn: o.today ?? new Date(this.store.now()).toISOString().slice(0, 10),
        ...(scope.length ? { scope } : {}),
      });
    ops.push({
      op: 'answer_question',
      question,
      answer,
      ...(o.ruling ? { ruling: '$ruling' } : {}),
      ...(o.settles ? { settles: true } : {}),
    });
    const r = this.edit(
      wiki,
      {
        author: o.author ?? 'owner',
        summary: `${o.ruling ? 'Ruling: answered' : 'Answered'} ${question}`,
      },
      ops,
    );
    return { ...r, ...(r.refs.$ruling ? { ruling: r.refs.$ruling } : {}) };
  }

  // --------------------------------------------------------------------------------------------- writing

  workstream(wiki: string, title: string, author = 'owner', dashes?: Dashes) {
    return openWorkstream(this, wiki, title, author, dashes);
  }
  changeWorkstream(wiki: string, uid: string, action: WorkstreamAction, author: string) {
    return changeWorkstream(this, wiki, uid, action, author);
  }
  workstreams(wiki: string, options?: Parameters<typeof listWorkstreams>[2]) {
    return listWorkstreams(this, wiki, options);
  }
  workstreamView(wiki: string, uid: string, page?: Parameters<typeof workstreamView>[3]) {
    return workstreamView(this, wiki, uid, page);
  }

  /** W4g.2 (ADR 0138, 2g): what converting a text field to entities would map each value to (nothing changes). */
  previewConvertField(wiki: string, type: string, field: string, types: readonly string[]): ConvertPreview {
    return previewConvert(this.store, this.wiki(wiki).id, type, field, types);
  }

  openRevision(wiki: string, o: Authorship): string {
    const uid = this.revisions.open(this.wiki(wiki).id, o);
    if (o.workstream) workstreamChanged(wiki, o.workstream);
    return uid;
  }

  /**
   * Adds operations to a draft. W3b amendment: checked as they are added (`validate`, the default for an open draft):
   * uids chosen now, a name created twice refused, the draft so far tried. A revision applied at once (edit) and the
   * import skip it: applying checks the same things.
   */
  addOperations(
    revision: string,
    ops: readonly unknown[],
    /** WRITE-6 (issue #304): `guardTypes`, an agent's: a heading swapped for a passage, or back, by mistake is refused. */
    o: { validate?: boolean; principalId?: string | undefined; guardTypes?: boolean } = {},
  ) {
    return this.revisions.add(revision, ops, { ...o, validate: o.validate ?? true });
  }

  /** W3b amendment: takes operation `index` (from 1) out of a draft, or replaces it with others. */
  changeOperation(
    wiki: string,
    revision: string,
    index: number,
    replacement: readonly unknown[] | null,
    principalId?: string,
    guardTypes = false,
  ) {
    this.revisionOf(wiki, revision);
    return this.revisions.change(revision, index, replacement, principalId, guardTypes);
  }

  /**
   * W3b amendment: what a draft creates, so later calls in the same draft can name it: each `$ref` with its operation,
   * and for an entity or document its type and name.
   */
  /** W4d.1 (ADR 0128, item 4): every local ref a draft's operations make or use (`$…`), to plan new ones beside them. */
  draftRefsUsed(revision: string): Set<string> {
    return refsIn(JSON.parse(this.revisions.revision(revision).ops) as unknown[]);
  }

  draftRefs(
    revision: string,
  ): { ref: string; kind: 'entity' | 'document' | 'other'; name?: string; type?: string }[] {
    const ops = JSON.parse(this.revisions.revision(revision).ops) as Op[];
    const out: { ref: string; kind: 'entity' | 'document' | 'other'; name?: string; type?: string }[] = [];
    for (const op of ops) {
      const r = (op as { ref?: string }).ref;
      if (op.op === 'create_entity') {
        if (r) out.push({ ref: r, kind: 'entity', name: op.name, type: op.type });
        if (op.firstLife) out.push({ ref: op.firstLife, kind: 'entity', name: op.name, type: 'incarnation' });
      } else if (op.op === 'create_document') {
        if (r) out.push({ ref: r, kind: 'document', name: op.name });
      } else if (r) out.push({ ref: r, kind: 'other' });
    }
    return out;
  }

  /** W3b amendment: a draft's operations in words. */
  operationsInWords(revision: string): string[] {
    const rev = this.revisions.revision(revision);
    const ops = JSON.parse(rev.ops) as Op[];
    const refs = localRefs(ops);
    const local = (r: string) => (r.startsWith('$') ? (refs[r] ? `${refs[r]} (${r})` : r) : null);
    const safe = (fn: () => string, r: string) => {
      try {
        return fn();
      } catch {
        return r;
      }
    };
    // FB-090. A tab can also be named “Description”. Only the flag or
    // stored kind identifies the entity's short description.
    const names = this.sayer(rev.wiki_id);
    let holders: NameDictionary | undefined;
    const say: OpNamer = {
      descriptionOwner: (ref) => names.descriptionOwner(ref),
      entity: (r) => local(r) ?? safe(() => `“${this.store.follow(this.store.entity(r)).display_name}”`, r),
      document: (r) =>
        local(r) ??
        safe(() => {
          const d = this.store.document(r);
          if (d.kind === 'description' && d.entity_id !== null)
            return `the description of ${this.store.entity(d.entity_id).display_name}`;
          return `document “${d.name}”${d.entity_id !== null ? ` of ${this.store.entity(d.entity_id).display_name}` : ''}`;
        }, r),
      fact: (r) =>
        local(r) ??
        safe(() => {
          const f = this.store.fact(r);
          return `${this.store.entity(this.store.uidOf('entity', f.subject_id)).display_name}’s ${f.property} (${r})`;
        }, r),
      block: (r) =>
        local(r) ??
        safe(() => {
          const b = this.store.block(r);
          const t = b.text.length > 50 ? `${b.text.slice(0, 49)}…` : b.text;
          return `block ${r} (“${t}”)`;
        }, r),
      other: (r) => local(r) ?? r,
      nameHolder: (name) => {
        const h = (holders ??= new NameDictionary(this.db, rev.wiki_id)).holders(name)[0];
        return h ? `“${h.name}” (${h.uid})` : undefined;
      },
    };
    for (const op of ops) {
      if (op.op === 'create_document' && op.description && op.entity && op.ref)
        refs[op.ref] = `the description of ${say.entity(op.entity)}`;
    }
    return ops.map((op, i) => `${i + 1}. ${operationWords(op, say)}`);
  }

  preview(revision: string) {
    return this.revisions.preview(revision);
  }

  /** W3a: a revision of this wiki (refused when it belongs to another). */
  revisionOf(wiki: string, revision: string) {
    const r = this.revisions.revision(revision);
    if (r.wiki_id !== this.wiki(wiki).id)
      throw new WikiError('NOT_FOUND', `No revision ${revision} in this wiki.`);
    return r;
  }

  /** W3a: gives up a draft (nothing of it was ever applied). */
  abandon(wiki: string, revision: string): void {
    const r = this.revisionOf(wiki, revision);
    if (r.state !== 'draft')
      throw new WikiError('REVISION_STATE', `Revision ${revision} is ${r.state}, not a draft.`);
    this.db.prepare("UPDATE revisions SET state = 'abandoned' WHERE id = ?").run(r.id);
    if (r.workstream_id !== null) {
      const ws = this.db
        .prepare<[number], { uid: string }>('SELECT uid FROM workstreams WHERE id=?')
        .get(r.workstream_id);
      if (ws) workstreamChanged(wiki, ws.uid);
    }
  }

  /**
   * W3a (design 5D): a draft's preview for its author: what it would change, in words (facts as sentences, prose as
   * word-level changes), whether the store would count it housekeeping, and what depends on what it changes. Nothing
   * is kept.
   */
  previewInWords(revision: string): RevisionInWords & { result: ApplyResult; retirements?: RetirePreview[] } {
    const rev = this.revisions.revision(revision);
    // W4e (ADR 0132): each document the draft retires, as it stands now: what moves, what is re-pointed, what stays.
    const retirements: RetirePreview[] = [];
    for (const op of JSON.parse(rev.ops) as Op[])
      if (op.op === 'retire_document' && !op.document.startsWith('$'))
        try {
          retirements.push(
            previewRetire(this.store, rev.wiki_id, {
              document: op.document,
              ...(op.redirect && !op.redirect.startsWith('$') ? { redirect: op.redirect } : {}),
              ...(op.facts && !op.facts.to.startsWith('$') ? { factsTo: op.facts.to } : {}),
            }),
          );
        } catch {
          // The preview of the revision below says why it does not apply.
        }
    let hk = false;
    let p: ReturnType<Revisions['preview']>;
    let toLink: SplitFollowUp[] = [];
    let stored: { block: string; markdown: string }[] = [];
    try {
      p = this.revisions.preview(revision, (changes) => {
        const one = collapseChanges(changes as RecordChange[]);
        hk = isHousekeeping(one);
        // W4g (FB-047): the changed blocks read back from what was stored, before the preview rolls back.
        const ctx = this.markdownContext();
        stored = one
          .filter((c) => c.kind === 'block' && !(c.after as { deleted?: boolean }).deleted)
          .map((c) => {
            const b = this.store.block(c.uid);
            return {
              block: b.uid,
              markdown: blockMarkdown({ uid: b.uid, content: JSON.parse(b.content) as BlockContent }, ctx)
                .markdown,
            };
          });
        // W3b.2: what a split leaves to link, while the new entity is there.
        toLink = this.splitFollowUp(rev.wiki_id, one);
        const say = this.sayer(rev.wiki_id);
        return [
          ...describeChanges(one, say),
          ...this.pointEdits(rev.id),
          ...this.rulingEdits(rev.id),
          ...this.tagEdits(rev.id),
        ];
      });
    } catch (e) {
      // W3b amendment: a conflict reads the same as at apply, with what the record says now.
      throw this.explainConflict(e);
    }
    const touched = collapseChanges(p.changes as RecordChange[]).filter((c) => c.before !== null);
    return {
      revision,
      author: rev.author,
      summary: rev.summary,
      state: rev.state,
      housekeeping: hk,
      operations: this.operationsInWords(revision),
      changes: p.words ?? [],
      impact: this.impactOf(touched),
      ...(toLink.length ? { toLink } : {}),
      ...(stored.length ? { stored } : {}),
      ...(retirements.length ? { retirements } : {}),
      result: p.result,
    };
  }

  /** FB-151: the rulings a revision recorded, with or without a `ref`, each by uid and summary. */
  rulingEdits(rev: number): string[] {
    return this.db
      .prepare<[number], { uid: string; summary: string }>(
        'SELECT uid, summary FROM rulings WHERE created_rev = ? ORDER BY id',
      )
      .all(rev)
      .map((r) => rulingWords(r.uid, r.summary));
  }

  /**
   * FB-151: the owner's rulings whose scope holds one of these entities (an entity and its lives), newest first, each
   * with its summary, the owner's words (clipped), when it was decided, the revision that recorded it, and the later
   * ruling that supersedes it, if one does. At most `limit` (default 20); `more` counts the rest.
   */
  rulingsAbout(
    wiki: string,
    entities: readonly string[],
    o: { limit?: number } = {},
  ): {
    rulings: {
      ruling: string;
      summary: string;
      words: string;
      decidedOn: string;
      recordedIn: string | null;
      supersededBy?: string;
      /** WRITE-4 (ADR 0169): withdrawn by reverting the revision that made it; kept, never cited again. */
      withdrawn?: { by: string; on: string; note: string };
    }[];
    more?: number;
  } {
    const w = this.wiki(wiki);
    const ids = [...new Set(entities.map((e) => this.store.entity(e).id))];
    if (!ids.length) return { rulings: [] };
    const marks = ids.map(() => '?').join(', ');
    const from = `FROM rulings r WHERE r.wiki_id = ? AND EXISTS (SELECT 1 FROM ruling_scope s WHERE s.ruling_id = r.id
       AND s.item_kind = 'entity' AND s.item_id IN (${marks}))`;
    const total = this.db
      .prepare<number[], { n: number }>(`SELECT COUNT(*) AS n ${from}`)
      .get(w.id, ...ids)!.n;
    const limit = Math.min(Math.max(1, o.limit ?? 20), 200);
    const rows = this.db
      .prepare<
        number[],
        {
          uid: string;
          summary: string;
          words: string;
          decided_on: string;
          recorded: string | null;
          superseded_by: string | null;
          withdrawn_by: string | null;
          withdrawn_at: number | null;
        }
      >(
        `SELECT r.uid, r.summary, r.words, r.decided_on,
                (SELECT v.uid FROM revisions v WHERE v.id = r.created_rev) AS recorded,
                (SELECT l.uid FROM rulings l WHERE l.supersedes = r.id AND ${rulingStands(this.db, 'l')}
                  ORDER BY l.id DESC LIMIT 1) AS superseded_by,
                x.uid AS withdrawn_by, rw0.withdrawn_at
         ${from.replace('FROM rulings r', 'FROM rulings r LEFT JOIN ruling_withdrawals rw0 ON rw0.ruling_id = r.id LEFT JOIN revisions x ON x.id = rw0.revision_id')}
         ORDER BY r.decided_on DESC, r.id DESC LIMIT ?`,
      )
      .all(w.id, ...ids, limit);
    return {
      rulings: rows.map((r) => ({
        ruling: r.uid,
        summary: r.summary,
        words: r.words.length > 200 ? r.words.slice(0, 199) + '…' : r.words,
        decidedOn: r.decided_on,
        recordedIn: r.recorded,
        ...(r.superseded_by ? { supersededBy: r.superseded_by } : {}),
        ...(r.withdrawn_by !== null && r.withdrawn_at !== null
          ? { withdrawn: withdrawnRuling({ revision: r.withdrawn_by, at: r.withdrawn_at }) }
          : {}),
      })),
      ...(total > rows.length ? { more: total - rows.length } : {}),
    };
  }

  tagEdits(rev: number) {
    return this.db
      .prepare<[number], { words: string }>(
        `SELECT json_extract(do_stmt,'$.tagChange') words FROM side_effects WHERE revision_id=? AND json_extract(do_stmt,'$.tagChange') IS NOT NULL ORDER BY seq`,
      )
      .all(rev)
      .map((r) => r.words);
  }
  /** FB-081. Point wording is recorded as reversible side effects. Read both
   * ends of the recorded edit, even if another revision has since changed it. */
  pointEdits(rev: number): string[] {
    // record_point inserts the words before opening the point. The first guard
    // keeps that wording even if the same revision edits it. Older journals
    // have no guards, so use the operation with the matching permanent uid.
    // A revert can reopen the point, but only its creating revision records it.
    const creations = this.db
      .prepare<[number], { uid: string; text: string | null }>(
        `SELECT p.uid, COALESCE(json_extract(s.do_stmt,'$.guard.before[0].text'),
          (SELECT json_extract(op.value,'$.text') FROM revisions r, json_each(r.ops) op
           WHERE r.id=s.revision_id AND json_extract(op.value,'$.op')='record_point'
             AND json_extract(op.value,'$.uid')=p.uid)) AS text
         FROM side_effects s JOIN points p ON p.id=json_extract(s.do_stmt,'$.params[0]')
           AND p.created_rev=s.revision_id
         WHERE s.revision_id=? AND json_extract(s.do_stmt,'$.sql')='UPDATE points SET state = ''open'' WHERE id = ?'
         ORDER BY s.seq`,
      )
      .all(rev)
      .flatMap((p) => (p.text === null ? [] : [`Recorded point ${p.uid} “${p.text.trim()}”.`]));

    const withdrawals = this.db
      .prepare<[number], { uid: string; text: string }>(
        `SELECT json_extract(do_stmt,'$.withdrawnPoint.uid') uid, json_extract(do_stmt,'$.withdrawnPoint.text') text
       FROM side_effects WHERE revision_id=? AND json_extract(do_stmt,'$.withdrawnPoint') IS NOT NULL ORDER BY seq`,
      )
      .all(rev)
      .map((p) => `Withdrew point ${p.uid} “${p.text}” because its entity was deleted.`);
    const edits = this.db
      .prepare<[number], { uid: string; was: string; now: string }>(
        `
      SELECT p.uid,json_extract(s.undo_stmt,'$.params[0]') was,json_extract(s.do_stmt,'$.params[0]') now
      FROM side_effects s JOIN points p ON p.id=json_extract(s.do_stmt,'$.params[1]')
      WHERE s.revision_id=? AND json_extract(s.do_stmt,'$.sql')='UPDATE points SET text = ? WHERE id = ?'
      ORDER BY s.seq`,
      )
      .all(rev)
      .map((p) => `Point ${p.uid} changed from “${p.was}” to “${p.now}”.`);
    return [...creations, ...edits, ...withdrawals];
  }

  /** W4e (ADR 0132): what retiring a document would do (nothing is changed). */
  retirePreview(wiki: string, input: RetireInput): RetirePreview {
    return previewRetire(this.store, this.wiki(wiki).id, input);
  }

  /** W3b.2: an applied revision's split follow-up (see `SplitFollowUp`), from its recorded changes. */
  splitFollowUpOf(revision: string): SplitFollowUp[] {
    const rev = this.revisions.revision(revision);
    const rows = this.db
      .prepare<[number], { item_kind: ItemKind; item_id: number; before: string | null; after: string }>(
        "SELECT item_kind, item_id, before, after FROM changes WHERE revision_id = ? AND item_kind IN ('entity', 'document') ORDER BY id",
      )
      .all(rev.id)
      .map((c) => ({
        kind: c.item_kind,
        uid: this.store.uidOf(c.item_kind, c.item_id),
        before: c.before ? (JSON.parse(c.before) as ItemState) : null,
        after: JSON.parse(c.after) as ItemState,
      }));
    return this.splitFollowUp(rev.wiki_id, collapseChanges(rows));
  }

  private splitFollowUp(wikiId: number, changes: readonly RecordChange[]): SplitFollowUp[] {
    const created = new Set(
      changes.filter((c) => c.kind === 'entity' && c.before === null).map((c) => c.uid),
    );
    const pairs = new Map<string, Set<string>>();
    for (const c of changes) {
      if (c.kind !== 'document' || c.before === null) continue;
      const b = c.before as DocumentState;
      const a = c.after as DocumentState;
      if (!b.entity || !a.entity || a.entity === b.entity || !created.has(a.entity)) continue;
      pairs.set(a.entity, (pairs.get(a.entity) ?? new Set()).add(b.entity));
    }
    const out: SplitFollowUp[] = [];
    const mentionsOf = this.db.prepare<[number], { from_id: number }>(
      "SELECT DISTINCT from_id FROM refs WHERE from_kind = 'block' AND to_kind = 'entity' AND rel = 'mention' AND to_id = ?",
    );
    for (const [to, froms] of pairs) {
      const e = this.store.entity(to);
      if (e.deleted) continue;
      const names = this.db
        .prepare<[number], { value_text: string }>(
          "SELECT DISTINCT value_text FROM facts WHERE subject_id = ? AND property IN ('name', 'alias') AND deleted = 0 AND value_text IS NOT NULL",
        )
        .all(e.id)
        .map((r) => r.value_text)
        .filter((n) => !isPlaceholderName(n));
      const norms = names.map(normName).filter(Boolean);
      const namesIt = (words: string) => norms.some((n) => ` ${normName(words)} `.includes(` ${n} `));
      for (const fromUid of froms) {
        const from = this.store.entity(fromUid);
        const mentions: { block: string; document: string; words: string }[] = [];
        for (const { from_id } of mentionsOf.all(from.id)) {
          const b = this.store.block(from_id);
          if (b.deleted) continue;
          const content = JSON.parse(b.content) as BlockContent;
          for (const run of runsOf(content))
            for (const i of run)
              if (i.type === 'mention' && i.entity === from.uid && namesIt(i.words))
                mentions.push({
                  block: b.uid,
                  document: this.store.uidOf('document', b.document_id),
                  words: i.words,
                });
          if (mentions.length >= 30) break;
        }
        // Blocks listed as mentions are not listed again as unlinked text.
        const linked = new Set([
          ...mentionsOf.all(e.id).map((r) => r.from_id),
          ...mentions.map((x) => this.store.block(x.block).id),
        ]);
        const text = unlinkedText(this.store, wikiId, names, { except: [e.id], linked, limit: 20 });
        out.push({
          entity: e.uid,
          name: e.display_name,
          left: { uid: from.uid, name: from.display_name },
          mentions,
          unlinkedText: text.blocks.map((x) => ({
            block: x.block,
            document: x.document,
            entityName: x.entityName,
            snippet: x.snippet,
          })),
          truncated: text.truncated,
        });
      }
    }
    return out;
  }

  /** An applied (or any) revision in words, from its recorded changes, for the owner's Review page. */
  revisionInWords(
    revision: string,
    o: { limit?: number } = {},
  ): RevisionInWords & {
    reverts: string | null;
    revertsTogether?: string[];
    appliedAt: number | null;
    more?: number;
  } {
    const rev = this.revisions.revision(revision);
    // A large revision (an import) is described by its first records only; `more` says how many are left unsaid.
    const limit = o.limit ?? Number.MAX_SAFE_INTEGER;
    const rows = this.db
      .prepare<
        [number, number],
        { item_kind: ItemKind; item_id: number; before: string | null; after: string }
      >('SELECT item_kind, item_id, before, after FROM changes WHERE revision_id = ? ORDER BY id LIMIT ?')
      .all(rev.id, Math.min(limit * 4, Number.MAX_SAFE_INTEGER))
      .map((c) => ({
        kind: c.item_kind,
        uid: this.store.uidOf(c.item_kind, c.item_id),
        before: c.before ? (JSON.parse(c.before) as ItemState) : null,
        after: JSON.parse(c.after) as ItemState,
      }));
    const all = collapseChanges(rows);
    const one = all.slice(0, limit);
    const total =
      o.limit === undefined
        ? all.length
        : this.db
            .prepare<[number], { n: number }>(
              'SELECT COUNT(*) AS n FROM (SELECT DISTINCT item_kind, item_id FROM changes WHERE revision_id = ?)',
            )
            .get(rev.id)!.n;
    const say = this.sayer(rev.wiki_id);
    // W4c.3 (ADR 0124): collections keep their own changes; said after the records'.
    const changes = [
      ...replacementWords(rev.result),
      ...describeChanges(one, say),
      ...this.pointEdits(rev.id),
      ...this.rulingEdits(rev.id),
      ...this.tagEdits(rev.id),
      ...collectionChangeWords(this.store, rev.id, (uid) => {
        try {
          return this.store.follow(this.store.entity(uid)).display_name;
        } catch {
          return uid;
        }
      }),
      // W4f (ADR 0135): type changes keep their own records too.
      ...typeChangeWords(this.store, rev.id),
      // W5c.1 (ADR 0142): maps and features keep their own records.
      ...mapChangeWords(this.store, rev.id, (uid) => {
        try {
          return this.store.follow(this.store.entity(uid)).display_name;
        } catch {
          return uid;
        }
      }),
      // W5b.1 (ADR 0140): and saved timelines.
      ...timelineChangeWords(this.store, rev.id),
    ];
    return {
      revision,
      author: rev.author,
      summary: rev.summary,
      state: rev.state,
      housekeeping: rev.housekeeping === 1,
      ...(rev.state === 'draft' || rev.state === 'abandoned'
        ? { operations: this.operationsInWords(revision) }
        : {}),
      changes,
      ...(total > one.length ? { more: total - one.length } : {}),
      impact: [],
      reverts:
        rev.reverts !== null
          ? (this.db
              .prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id = ?')
              .get(rev.reverts)?.uid ?? null)
          : null,
      ...(() => {
        const all = this.revisions.targetsOf(rev);
        return all.length > 1 ? { revertsTogether: all.map((id) => this.revisions.byId(id).uid) } : {};
      })(),
      appliedAt: rev.applied_at,
    };
  }

  /**
   * W3a (design 5D): the Wiki review page: a wiki's revisions, newest first, each with its author, summary, changes in
   * words (the first `changes` of them), state, what it reverts and what reverted it, and whether it can be reverted.
   * W3b: each with the findings its live checks found, open first.
   */
  reviewPage(
    wiki: string,
    o: { offset?: number; limit?: number; changes?: number } = {},
  ): { total: number; offset: number; revisions: ReviewRevision[] } {
    const w = this.wiki(wiki);
    const offset = Math.max(0, o.offset ?? 0);
    const limit = Math.min(Math.max(1, o.limit ?? 50), 200);
    const total = this.db
      .prepare<[number], { n: number }>('SELECT COUNT(*) AS n FROM revisions WHERE wiki_id = ?')
      .get(w.id)!.n;
    const rows = this.db
      .prepare<[number, number, number], { id: number; uid: string; created_at: number }>(
        'SELECT id, uid, created_at FROM revisions WHERE wiki_id = ? ORDER BY COALESCE(applied_at,created_at) DESC, application_seq DESC, id DESC LIMIT ? OFFSET ?',
      )
      .all(w.id, limit, offset);
    const revertedBy = this.db.prepare<[number, number], { uid: string }>(REVERTED_BY_SQL);
    const revisions = rows.map((r) => {
      const v = this.revisionInWords(r.uid, { limit: o.changes ?? 30 });
      return {
        ...v,
        createdAt: r.created_at,
        revertedBy: revertedBy.all(r.id, r.id).map((x) => x.uid),
        findings: new Findings(this.store).ofRevision(r.id).map((f) => this.findingView(f)),
        canRevert: v.state === 'applied' || v.state === 'verified',
      };
    });
    return { total, offset, revisions };
  }

  /** W3b (ADR 0114): a finding in words, with its records named by uid. */
  findingView(f: FindingRow): FindingView {
    const revUid = (id: number | null) =>
      id === null
        ? null
        : (this.db.prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE id = ?').get(id)
            ?.uid ?? null);
    const e = f.entity_id !== null ? this.store.entity(f.entity_id) : null;
    const resolvedBy = f.state === 'resolved' ? revUid(f.closed_rev) : null;
    const different = f.state === 'resolved' ? new Findings(this.store).different(f) : null;
    const occasion = occasionOf(f);
    return {
      finding: f.uid,
      ...(f.kind === 'prose' && /^prose:d_[^:]+:design-history$/u.test(f.key)
        ? { designHistory: true as const }
        : {}),
      kind: f.kind,
      state: f.state,
      text: f.text,
      entity: e?.uid ?? null,
      entityName: e?.display_name ?? null,
      item:
        f.item_kind !== null && f.item_id !== null
          ? {
              kind: f.item_kind,
              uid:
                f.item_kind === 'feature'
                  ? (this.db
                      .prepare<[number], { uid: string }>('SELECT uid FROM map_features WHERE id = ?')
                      .get(f.item_id)?.uid ?? '')
                  : this.store.uidOf(f.item_kind, f.item_id),
            }
          : null,
      raisedBy: revUid(f.revision_id),
      ...(resolvedBy
        ? { resolvedBy }
        : f.kind === 'sweep' && f.state === 'resolved'
          ? { resolvedWithoutRevision: true as const }
          : {}),
      ...(f.reason &&
      (f.state === 'dismissed' || f.kind === 'sweep' || f.kind === 'same_event' || f.kind === 'loose_end')
        ? { reason: f.reason }
        : {}),
      ...(different ? { different: { by: different.author, at: different.at } } : {}),
      ...(occasion ? { occasion } : {}),
      createdAt: f.created_at,
    };
  }

  /**
   * W3b (ADR 0114; W3 part 7f): a wiki's findings (open by default), newest first, by entity (uid or any name), kind or
   * the revision whose checks found them. Paged.
   */
  findings(
    wiki: string,
    o: {
      entity?: string;
      kind?: FindingKind;
      /** FB-146 (issue #272): every kind but this one. */
      notKind?: FindingKind;
      revision?: string;
      state?: 'open' | 'resolved' | 'dismissed' | 'all';
      different?: boolean;
      group?: 'pairs' | 'occasions';
      offset?: number;
      limit?: number;
    } = {},
  ): { total: number; findings: FindingView[] } {
    const w = this.wiki(wiki);
    const entity = o.entity !== undefined ? this.entityRow(w, o.entity).id : undefined;
    const revision = o.revision !== undefined ? this.revisionOf(wiki, o.revision).id : undefined;
    const r = new Findings(this.store).list(w.id, {
      ...(entity !== undefined ? { entity } : {}),
      ...(o.kind ? { kind: o.kind } : {}),
      ...(o.notKind ? { notKind: o.notKind } : {}),
      ...(revision !== undefined ? { revision } : {}),
      ...(o.state ? { state: o.state } : {}),
      ...(o.different ? { different: true } : {}),
      ...(o.group ? { group: o.group } : {}),
      ...(o.offset !== undefined ? { offset: o.offset } : {}),
      ...(o.limit !== undefined ? { limit: o.limit } : {}),
    });
    // TOOL-8: a finding on one of the person's lives says which life.
    return {
      total: r.total,
      findings: r.findings.map((f) => {
        const v = this.findingView(f);
        return entity !== undefined && f.entity_id !== null && f.entity_id !== entity
          ? { ...v, life: v.entity! }
          : v;
      }),
    };
  }

  /**
   * W3b: the owner dismisses a finding, with a reason. Remembered: the same finding is never raised again. A revision
   * none of whose findings is still open becomes verified.
   */
  dismissFinding(wiki: string, finding: string, reason: string): FindingView {
    const w = this.wiki(wiki);
    const f = new Findings(this.store).finding(finding);
    if (f.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No finding ${finding} in this wiki.`);
    const out = this.findingView(new Findings(this.store).dismiss(w.id, finding, reason));
    wikiChanged({
      wiki,
      change: 'finding',
      scope: { findings: [finding], entities: out.entity ? [out.entity] : [] },
    });
    return out;
  }

  /**
   * W4g.2 (ADR 0138, FB-053): an agent resolves a sweep finding with a reason and the revisions (applied, of this wiki)
   * that put it right. Only a sweep finding; dismissing stays the owner's.
   */
  resolveFinding(
    wiki: string,
    finding: string,
    reason: string,
    revisions: readonly string[],
    author = 'mcp',
  ): FindingView {
    const w = this.wiki(wiki);
    // W5b.2 (ADR 0141): a likely duplicate pair the agent found to be different events: no revision puts it right.
    const fr = new Findings(this.store).finding(finding);
    if (fr.wiki_id === w.id && fr.kind === 'same_event') {
      if (!DIFFERENT_EVENTS.test(reason.trim()))
        throw new WikiError(
          'INVALID',
          `The reason must begin “different events:” and explain how the events differ. You gave “${reason}”. ` +
            (occasionOf(fr)
              ? `Finding ${finding} is an occasion. Merge any duplicates with wiki_merge, then resolve the remaining events together.`
              : `Finding ${finding} pairs two events. If they are one, merge them with wiki_merge and the finding closes automatically.`),
        );
      const out = this.findingView(new Findings(this.store).resolveDifferent(w.id, finding, reason, author));
      wikiChanged({
        wiki,
        change: 'finding',
        scope: { findings: [finding], entities: out.entity ? [out.entity] : [] },
      });
      return out;
    }
    // FB-146 (issue #271): a loose end whose words are right as they are: closed with the reason, never raised again.
    if (fr.wiki_id === w.id && fr.kind === 'loose_end') {
      const out = this.findingView(new Findings(this.store).resolveLooseEnd(w.id, finding, reason));
      wikiChanged({
        wiki,
        change: 'finding',
        scope: { findings: [finding], entities: out.entity ? [out.entity] : [] },
      });
      return out;
    }
    const ids = revisions.map((uid) => {
      const r = this.db
        .prepare<[string], { id: number; wiki_id: number; state: string; reverts: number | null }>(
          'SELECT id, wiki_id, state, reverts FROM revisions WHERE uid = ?',
        )
        .get(uid);
      if (!r || r.wiki_id !== w.id) throw new WikiError('NOT_FOUND', `No revision ${uid} in this wiki.`);
      if (r.state !== 'applied' && r.state !== 'verified')
        throw new WikiError(
          'INVALID',
          `Revision ${uid} is ${r.state === 'draft' ? 'a draft' : r.state}: name an applied revision.`,
        );
      const undone = this.db.prepare<[number, number]>(REVERTED_BY_SQL).get(r.id, r.id);
      if (undone) throw new WikiError('INVALID', `Revision ${uid} has been reverted: it puts nothing right.`);
      return r.id;
    });
    const out = this.findingView(new Findings(this.store).resolveSweep(w.id, finding, reason, ids));
    wikiChanged({
      wiki,
      change: 'finding',
      scope: { findings: [finding], entities: out.entity ? [out.entity] : [] },
    });
    return out;
  }

  /**
   * W5b.2 (ADR 0141): the owner reopens a pair an agent resolved as different events. The pair is forgotten, and the two
   * events are checked again at once: the finding stays open if they are still alike, and resolves if not.
   */
  reopenFinding(wiki: string, finding: string): FindingView {
    const w = this.wiki(wiki);
    const findings = new Findings(this.store);
    const f = this.db.transaction(() => {
      const f = findings.reopenDifferent(w.id, finding);
      const events = ((JSON.parse(f.details) as { events?: string[] }).events ?? []).flatMap((u) => {
        const e = this.db.prepare<[string], { id: number }>('SELECT id FROM entities WHERE uid = ?').get(u);
        return e ? [e.id] : [];
      });
      reconcileSameEvents(this.store, w.id, null, events);
      return findings.finding(finding);
    })();
    const out = this.findingView(f);
    wikiChanged({
      wiki,
      change: 'finding',
      scope: { findings: [finding], entities: out.entity ? [out.entity] : [] },
    });
    return out;
  }

  /**
   * W3a: the questions a revert left open where a later edit changed the same thing: each with both versions in words
   * (what the revert would put back, and what stands now), and whether the earlier version can be put back here.
   */
  overlapQuestions(wiki: string): OverlapQuestion[] {
    const w = this.wiki(wiki);
    const say = this.sayer(w.id);
    return this.db
      .prepare<[number], { uid: string; text: string; details: string; created_at: number }>(
        `SELECT uid, text, details, created_at FROM questions q WHERE wiki_id = ? AND kind = 'revert_overlap' AND ${OPEN_QUESTION} ORDER BY id DESC`,
      )
      .all(w.id)
      .map((q) => {
        const d = JSON.parse(q.details) as {
          reverting: string;
          kind: ItemKind;
          uid: string;
          before?: ItemState | null;
          current?: ItemState;
        };
        const hasBoth = d.current !== undefined && 'before' in d;
        // WRITE-4 (ADR 0169): what stands now is read now, so the button never overwrites an edit it doesn't show.
        const live = this.liveState(d.kind, d.uid);
        const now = live ?? d.current;
        return {
          question: q.uid,
          text: q.text,
          reverting: d.reverting,
          kind: d.kind,
          uid: d.uid,
          createdAt: q.created_at,
          earlier: hasBoth ? stateWords(d.kind, d.before ?? null, say) : null,
          now: now !== undefined ? stateWords(d.kind, now, say) : null,
          canPutBack: hasBoth && d.kind === 'block',
          ...(hasBoth && d.kind === 'block' && live ? { nowVersion: overlapVersion(live) } : {}),
        };
      });
  }

  /**
   * W3a: the owner settles an overlap question: `keep` leaves what stands now; `put_back` restores the earlier version
   * (a block only: its words as they were before the reverted revision). Either way the question is answered, in one
   * revision by the owner.
   */
  settleOverlap(
    wiki: string,
    question: string,
    choice: 'keep' | 'put_back',
    author = 'owner',
    /** WRITE-4 (ADR 0169): the `nowVersion` the owner saw; without it, the record as the revert left it. */
    seen?: string,
  ): ApplyResult {
    const w = this.wiki(wiki);
    const q = this.db
      .prepare<[string, number], { details: string; state: string; kind: string }>(
        `SELECT details, state, kind FROM questions q WHERE uid = ? AND wiki_id = ? AND ${NOT_WITHDRAWN}`,
      )
      .get(question, w.id);
    if (!q || q.kind !== 'revert_overlap')
      throw new WikiError('NOT_FOUND', `No overlap question ${question}.`);
    if (q.state !== 'open')
      throw new WikiError('REVISION_STATE', `Question ${question} is already answered.`);
    const d = JSON.parse(q.details) as {
      kind: ItemKind;
      uid: string;
      before?: BlockState | null;
      current?: ItemState;
    };
    const ops: unknown[] = [];
    if (choice === 'put_back') {
      if (d.kind !== 'block' || !('before' in d))
        throw new WikiError('INVALID', `Only a block can be put back from here; change ${d.uid} by hand.`);
      // WRITE-4 (ADR 0169): refused if the passage changed since it was shown, with the passage as it is now.
      const live = this.liveState('block', d.uid);
      const shown = seen ?? (d.current !== undefined ? overlapVersion(d.current) : undefined);
      if (live && shown !== undefined && overlapVersion(live) !== shown)
        throw new WikiError(
          'CONFLICT',
          `The passage ${d.uid} has changed since it was shown, so the earlier version was not put back. It now reads: ${stateWords('block', live, this.sayer(w.id))}`,
          { now: stateWords('block', live, this.sayer(w.id)), nowVersion: overlapVersion(live) },
        );
      const before = d.before ?? null;
      ops.push(
        before === null || before.deleted
          ? { op: 'delete_block', block: d.uid }
          : { op: 'edit_block', block: d.uid, content: before.content },
      );
    }
    ops.push({
      op: 'answer_question',
      question,
      answer: choice === 'keep' ? 'Kept the later edit.' : 'Put the earlier version back.',
    });
    return this.edit(
      wiki,
      {
        author,
        summary:
          choice === 'keep'
            ? `Kept the later edit of ${d.uid} (question ${question})`
            : `Put back ${d.uid} as it was (question ${question})`,
      },
      ops,
    );
  }

  /** WRITE-4: a record's state as it stands, by uid (null if there is no such record). */
  private liveState(kind: string, uid: string): ItemState | null {
    if (kind !== 'block' && kind !== 'fact' && kind !== 'document' && kind !== 'entity') return null;
    try {
      const id =
        kind === 'block'
          ? this.store.block(uid).id
          : kind === 'fact'
            ? this.store.fact(uid).id
            : kind === 'document'
              ? this.store.document(uid).id
              : this.store.entity(uid).id;
      return this.store.stateOf(kind, id);
    } catch (e) {
      if (e instanceof WikiError && e.code === 'NOT_FOUND') return null;
      throw e;
    }
  }

  /** What depends on the existing records a revision changes (W1's impact), compactly. */
  private impactOf(
    changes: readonly RecordChange[],
  ): { item: string; dependents: number; typedLinks?: number; examples: string[] }[] {
    const out: { item: string; dependents: number; typedLinks?: number; examples: string[] }[] = [];
    // W3b amendment: a document that changes owner counts for the entity it leaves (what refers to that entity).
    const items = new Set<string>();
    for (const c of changes.slice(0, 50)) {
      if (c.kind === 'fact' || c.kind === 'entity') items.add(c.uid);
      if (c.kind === 'document') {
        const b = c.before as { entity?: string | null } | null;
        const a = c.after as { entity?: string | null };
        if (b?.entity && b.entity !== a.entity) items.add(b.entity);
      }
    }
    // W3b.2: typed links (Dependencies, Related Sources) to an entity or its documents depend on it too.
    const linksTo = this.db.prepare<[number, number], { from_entity: number; rel: string }>(
      `SELECT l.from_entity, l.rel FROM links l JOIN entities f ON f.id = l.from_entity AND f.deleted = 0
        WHERE l.to_entity = ? OR l.to_document IN (SELECT id FROM documents WHERE entity_id = ? AND deleted = 0)
        ORDER BY l.id`,
    );
    for (const uid of items) {
      let i: Impact;
      try {
        i = impactOf(this.store, uid, { depth: 2, limit: 100 });
      } catch {
        continue;
      }
      const e = uid.startsWith('e_') ? this.store.entity(uid) : null;
      const links = e ? linksTo.all(e.id, e.id) : [];
      if (i.entries.length === 0 && links.length === 0) continue;
      const examples = i.entries.slice(0, 5).map((x) => `${x.kind} ${x.uid} of ${x.entityName} (${x.rel})`);
      for (const l of links.slice(0, Math.max(0, 5 - examples.length)))
        examples.push(
          `typed link from ${this.store.entity(l.from_entity).display_name} (${this.store.uidOf('entity', l.from_entity)}, ${l.rel})`,
        );
      out.push({
        item: e ? `${e.display_name} (${uid})` : uid,
        dependents: i.entries.length + links.length,
        ...(links.length ? { typedLinks: links.length } : {}),
        examples,
      });
    }
    return out;
  }

  /** How changes are said: names, dates in the wiki's calendar, documents, and a block's words (facts as values). */
  sayer(wikiId: number): Sayer {
    const d = describer(this.store, wikiId);
    const ctx = this.markdownContext();
    // Most changes to prose name the same document repeatedly.
    let last: DocumentRow | undefined;
    const document = (ref: string | number) => {
      if (last && (last.uid === ref || last.id === ref)) return last;
      try {
        const row = this.store.document(ref);
        if (row.wiki_id === wikiId) {
          last = row;
          return row;
        }
      } catch {
        /* Fall back to the uid when a historical record is unavailable. */
      }
      return undefined;
    };
    return {
      entityName: (uid) => {
        try {
          return this.store.entity(uid).display_name;
        } catch {
          return uid;
        }
      },
      date: (x) => d.date(x),
      recurring: (r) => d.recurring(r),
      documentName: (uid) => document(uid)?.name ?? uid,
      descriptionOwner: (ref) => {
        if (ref.startsWith('$')) return undefined;
        try {
          const doc = document(ref.startsWith('b_') ? this.store.block(ref).document_id : ref);
          if (doc?.kind === 'description' && doc.entity_id !== null)
            return this.store.entity(doc.entity_id).display_name;
        } catch {
          // An invalid draft can still be shown by its references.
        }
        return undefined;
      },
      factText: (uid) =>
        this.db
          .prepare<[string], { v: string | null }>('SELECT value_text AS v FROM facts WHERE uid = ?')
          .get(uid)?.v ?? uid,
      blockText: (c) =>
        // FB-140 (ADR 0162): an image deleted for good is said by its name, never by its file.
        c.type === 'image' && c.file && deletedImageName(this.db, c.file) !== null
          ? `Deleted image: ${deletedImageName(this.db, c.file)}`
          : c.type === 'image' || c.type === 'code' || c.type === 'rule' || c.type === 'map'
            ? plainText(c) || `(${c.type})`
            : runsOf(c)
                .map((run) =>
                  run
                    .map((i) =>
                      i.type === 'text'
                        ? i.text
                        : i.type === 'mention'
                          ? i.words
                          : i.type === 'fact'
                            ? ctx.factText(i.fact)
                            : ' ',
                    )
                    .join(''),
                )
                .join(' / '),
    };
  }

  apply(revision: string, principalId?: string, guardTypes = false): ApplyResult {
    try {
      return this.revisions.apply(revision, principalId, guardTypes);
    } catch (e) {
      throw this.explainConflict(e);
    }
  }

  /**
   * W3a: a conflict names each block or fact changed since the revision read it and shows how it stands now (a block
   * as annotated Markdown, a fact in words), so the agent can read it again and redo its change.
   */
  private explainConflict(e: unknown): unknown {
    if (!(e instanceof WikiError) || e.code !== 'CONFLICT') return e;
    const conflicts = (
      e.details as { conflicts?: { kind: ItemKind; uid: string; based: number; now: number | null }[] }
    )?.conflicts;
    if (!conflicts?.length) return e;
    // WRITE-1 (ADR 0164): a passage is shown as it is now with the mark of this moment, to send back with a redone edit.
    const mark = this.readMark();
    const ctx = { ...this.markdownContext(), readMark: mark };
    const now = conflicts.map((c) => {
      let current = '';
      try {
        const kind = c.kind as string;
        if (kind === 'point') {
          const p = this.store.point(c.uid);
          current = `${c.uid}@${mark} (${p.state}): ${p.text}`;
        } else if (kind === 'passages' || kind === 'facts') {
          // WRITE-1: a draft retiring a document or deleting an entity that gained passages or facts since.
          const name = c.uid.startsWith('d_')
            ? `document “${this.store.document(c.uid).name}”`
            : `“${this.store.entity(c.uid).display_name}”`;
          current = `${name} has gained ${kind} since the operation was added: read it again (wiki_entity, wiki_read) before retiring or deleting it.`;
        } else if (c.kind === 'block') {
          const b = this.store.block(c.uid);
          current = b.deleted
            ? '(deleted)'
            : blockMarkdown({ uid: b.uid, content: JSON.parse(b.content) as BlockContent }, ctx).markdown;
        } else if (c.kind === 'fact') {
          const f = this.store.fact(c.uid);
          const v = this.factView(f);
          current = f.deleted
            ? `(retracted) ${c.uid}@${mark}`
            : `${this.store.entity(this.store.uidOf('entity', f.subject_id)).display_name}’s ${f.property}: ${ctx.factText(c.uid)}${v.start ? `, from ${v.start}` : ''}${v.end ? ` until ${v.end}` : ''} (${c.uid}@${mark})`;
        } else if (c.kind === 'entity') {
          const x = this.store.entity(c.uid);
          current = x.deleted ? '(deleted)' : `${x.type_key} “${x.display_name}”`;
        } else if (c.kind === 'document') {
          const x = this.store.document(c.uid);
          current = x.deleted ? '(deleted)' : `document “${x.name}”`;
        }
      } catch {
        current = '(not found)';
      }
      return { ...c, current, mark };
    });
    const whyOf = (c: object) => (c as { why?: ConflictWhy }).why;
    const text = now
      .map(
        (c) =>
          `${c.kind} ${c.uid}${whyOf(c) ? ` ${CONFLICT_WHY[whyOf(c)!]}; it` : ''} now reads:\n${c.current}`,
      )
      .join('\n\n');
    const read = now.some(whyOf)
      ? 'this text was read'
      : `this revision read ${now.length === 1 ? 'it' : 'them'}`;
    return new WikiError(
      'CONFLICT',
      `Another change has touched ${now.map((c) => `${c.kind} ${c.uid}`).join(', ')} since ${read}; nothing was applied. ${text}\n\nRead it again and redo the change on what it says now, sending it back with the mark shown.`,
      { conflicts: now },
    );
  }

  /** A change wrapped in a revision of its own, applied at once (design 5D: "a single edit is wrapped automatically"). */
  edit(
    wiki: string,
    o: Authorship,
    ops: readonly unknown[],
    /** WRITE-6 (issue #304): an agent's edit: a heading swapped for a passage, or back, by mistake is refused. */
    guardTypes = false,
  ): ApplyResult {
    // A single edit announces its applied revision, without a separate draft event.
    const rev = this.revisions.open(this.wiki(wiki).id, o);
    try {
      this.addOperations(rev, ops, { validate: false, principalId: o.principalId });
      return this.apply(rev, o.principalId, guardTypes);
    } catch (e) {
      this.db.prepare("UPDATE revisions SET state = 'abandoned' WHERE uid = ? AND state = 'draft'").run(rev);
      throw e;
    }
  }

  /**
   * TOOL-10 (brief #343): whether these operations, applied now, would change nothing (nothing created, no change kept,
   * no side write, every kept state the same). They are applied and read back as Review reads them, then rolled back, quietly: nothing is kept
   * and nothing announced.
   */
  changesNothing(wiki: string, o: Authorship, ops: readonly unknown[]): boolean {
    const rollback = new Error('changes nothing?');
    let nothing = false;
    const n = this.store.typeWrites;
    try {
      quietly(() =>
        this.db.transaction(() => {
          const rev = this.revisions.open(this.wiki(wiki).id, o);
          this.addOperations(rev, ops, { validate: false, principalId: o.principalId });
          const r = this.revisions.apply(rev, o.principalId);
          const id = this.revisions.revision(rev).id;
          // Each kept state before and after, compared as stored (a version number aside): a write of the same state
          // still counts a version and keeps a change, so neither those nor Review's words can say "nothing".
          const unchanged = (table: string) =>
            this.db
              .prepare<[number], { before: string | null; after: string | null }>(
                `SELECT before, after FROM ${table} WHERE revision_id = ?`,
              )
              .all(id)
              .every((c) => c.before !== null && c.after !== null && sameState(c.before, c.after));
          nothing =
            !Object.keys(r.refs).length &&
            changedBy(this.store, id).length === 0 &&
            // A side write (a name remembered as not an entity, or forgotten) is a change too; an unchanged statement
            // is never recorded (SideEffects.apply), so an empty link still counts as nothing.
            !this.db.prepare('SELECT 1 FROM side_effects WHERE revision_id = ?').get(id) &&
            ['collection_changes', 'timeline_changes', 'map_changes', 'type_changes'].every(unchanged);
          throw rollback;
        })(),
      );
    } catch (e) {
      if (e !== rollback) throw e;
    } finally {
      if (this.store.typeWrites !== n) this.store.forgetTypes();
    }
    return nothing;
  }

  /**
   * TOOL-1 (brief #334): what these operations would change if they were applied now, in words, keeping nothing: the
   * draft they are previewed in is rolled back with everything else, so not even an abandoned revision is left.
   */
  previewEdit(
    wiki: string,
    o: Authorship,
    ops: readonly unknown[],
  ): ReturnType<WikiService['previewInWords']> {
    const rollback = new Error('preview');
    let out: ReturnType<WikiService['previewInWords']> | undefined;
    const n = this.store.typeWrites;
    try {
      this.db.transaction(() => {
        const rev = this.revisions.open(this.wiki(wiki).id, o);
        this.addOperations(rev, ops, { principalId: o.principalId });
        out = this.previewInWords(rev);
        throw rollback;
      })();
    } catch (e) {
      if (e !== rollback) throw e;
    } finally {
      if (this.store.typeWrites !== n) this.store.forgetTypes();
    }
    return out!;
  }

  revert(wiki: string, revision: string, o: Authorship): ApplyResult {
    return this.revisions.revert(this.wiki(wiki).id, revision, o);
  }

  /**
   * W3b amendment: reverts several revisions together, all or none, newest first (so a later revision that depends on
   * an earlier one is undone before it). W4a (ADR 0119, L3): as one revision, which shows once on Review and reverts as
   * a unit.
   */
  revertTogether(wiki: string, revisions: readonly string[], o: Authorship): ApplyResult {
    // W4a (ADR 0119, L3): one revision for them all, not one per reverted revision.
    for (const r of revisions) this.revisionOf(wiki, r);
    return this.revisions.revertTogether(this.wiki(wiki).id, revisions, o);
  }

  /**
   * W3b amendment: what a revert restored, in a sentence: the entities brought back (with their documents and open
   * questions) and the redirects removed, the records put back, and what it left as questions.
   */
  revertInWords(result: ApplyResult): string | null {
    const r = result.revert;
    if (!r) return null;
    const parts: string[] = [];
    const rows = this.db
      .prepare<[string], { item_kind: ItemKind; item_id: number; before: string | null; after: string }>(
        'SELECT c.item_kind, c.item_id, c.before, c.after FROM changes c JOIN revisions v ON v.id = c.revision_id WHERE v.uid = ? ORDER BY c.id',
      )
      .all(result.revision);
    const say = (uid: string) => {
      try {
        return this.store.entity(uid).display_name;
      } catch {
        return uid;
      }
    };
    for (const c of rows) {
      if (c.item_kind !== 'entity' || !c.before) continue;
      const b = JSON.parse(c.before) as { deleted: boolean; redirect?: string; displayName: string };
      const a = JSON.parse(c.after) as {
        deleted: boolean;
        redirect?: string;
        displayName: string;
        type?: string;
      };
      if (b.deleted && !a.deleted) {
        const id = c.item_id;
        const docs = this.db
          .prepare<[number], { n: number }>(
            "SELECT COUNT(*) AS n FROM documents WHERE entity_id = ? AND deleted = 0 AND kind = 'entity'",
          )
          .get(id)!.n;
        const qs = this.store.openQuestionsNaming([id]).length;
        const withs = [
          docs ? `${docs} document${docs === 1 ? '' : 's'}` : null,
          qs ? `${qs} open question${qs === 1 ? '' : 's'}` : null,
        ].filter(Boolean);
        parts.push(
          `restored the entity “${a.displayName}”${withs.length ? ` with its ${withs.join(' and ')}` : ''}${b.redirect ? `; removed its redirect to ${say(b.redirect)}` : ''}`,
        );
      } else if (!b.deleted && a.deleted)
        parts.push(`removed “${b.displayName}”, which the reverted revision created`);
    }
    const counts = new Map<string, number>();
    for (const x of r.restored) if (x.kind !== 'entity') counts.set(x.kind, (counts.get(x.kind) ?? 0) + 1);
    const rest = [...counts].map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`);
    if (rest.length) parts.push(`put back ${rest.join(', ')} as they were`);
    // WRITE-2: a document put back on the page its own was merged into.
    for (const x of r.restored)
      if (x.onto)
        parts.push(
          `put the document ${x.uid} on ${say(x.onto)}, which its page was merged into${x.name ? `, as “${x.name}”` : ''}`,
        );
    if (r.questions.length)
      parts.push(
        `left ${r.questions.length} question${r.questions.length === 1 ? '' : 's'} where later work changed the same thing${r.questions.some((q) => q.later?.length) ? ` (in the way: ${[...new Set(r.questions.flatMap((q) => q.later ?? []))].join(', ')})` : ''}`,
      );
    // W4h (ADR 0147, FB-062): the questions the reverted revision asked.
    if (r.withdrawn?.length)
      parts.push(
        `withdrew ${r.withdrawn.length === 1 ? 'the question' : `${r.withdrawn.length} questions`} it asked (${r.withdrawn.join(', ')})`,
      );
    if (r.notWithdrawn?.length)
      parts.push(
        `kept ${r.notWithdrawn.map((q) => q.question).join(', ')}, which the owner has answered (a new question can correct it)`,
      );
    // WRITE-4 (ADR 0169): rulings withdrawn, contests opened again or settled, and what could not go back.
    for (const x of r.rulings ?? [])
      parts.push(
        `withdrew the ruling ${x.ruling} (“${x.summary}”), which it recorded: it can't be cited again${x.restingOnIt.length ? `; ${x.restingOnIt.join(', ')} still ${x.restingOnIt.length === 1 ? 'cites' : 'cite'} it, and ${x.restingOnIt.length === 1 ? 'stays' : 'stay'} for you to look at` : ''}`,
      );
    // WRITE-4b (issue #423): rulings the reverted revision had withdrawn, standing again.
    for (const x of r.standAgain ?? [])
      parts.push(`put back the ruling ${x.ruling} (“${x.summary}”), which it had withdrawn: it stands again`);
    for (const c of r.contests ?? [])
      parts.push(
        c.state === 'open'
          ? `opened the contest ${c.contest} again`
          : `settled the contest ${c.contest}, which it opened`,
      );
    if (r.notRestored?.length)
      parts.push(
        `could not put back ${r.notRestored.map((x) => `${x.kind} ${x.uid}`).join(', ')}, whose old ${r.notRestored.length === 1 ? 'value no longer fits' : 'values no longer fit'} (${r.notRestored.map((x) => x.question).join(', ')} ${r.notRestored.length === 1 ? 'asks' : 'ask'} what ${r.notRestored.length === 1 ? 'it' : 'they'} should be)`,
      );
    if (r.notRestored?.length)
      return `Reverting ${r.reverted} (partly: not everything could go back): ${parts.join('; ')}.`;
    return parts.length
      ? `Reverting ${r.reverted}: ${parts.join('; ')}.`
      : `Reverting ${r.reverted}: nothing needed putting back.`;
  }
}

/**
 * A name fact is a former name when its end is written (a later name took over) or, undated, when it is not the name
 * the entity goes by now (W2a: a rename recorded without in-world dates; ADR 0105).
 */
export function isFormerName(
  f: Pick<FactRow, 'property' | 'end_date' | 'value_text'> & { role?: string | null },
  current: string,
): boolean {
  // W5a (ADR 0133, FB-001): a retrospective name was never lived under, so it is never “formerly”.
  if (f.role === 'retrospective') return false;
  return f.property === 'name' && (f.end_date !== null || f.value_text !== current);
}

/**
 * W4f (ADR 0135, FB-028): how a name fact reads in search: `formerly`, or (among names in an order, one with neither a
 * date nor a place in it) `alsoKnownAs`. Not a name: neither.
 */
export function nameReading(
  db: Db,
  f: Pick<FactRow, 'id' | 'subject_id' | 'property' | 'end_date' | 'value_text' | 'role'>,
  current: string,
): { formerly: boolean; alsoKnownAs?: true } {
  if (f.property === 'name' && f.role !== 'retrospective') {
    const order = nameOrder(db, f.subject_id);
    if (order.ordered) {
      const st = order.standing.get(f.id);
      if (st) return st === 'aka' ? { formerly: false, alsoKnownAs: true } : { formerly: st === 'former' };
    }
  }
  return { formerly: isFormerName(f, current) };
}

/**
 * W5a (ADR 0133, FB-001): how a name an entity has had stands: `retrospective` (given later, in use from its start),
 * `former`, or `current`; null when the entity never had it. Case and accents ignored.
 */
export function nameStanding(
  db: Db,
  entityId: number,
  name: string,
  current: string,
): { standing: 'retrospective' | 'former' | 'current' | 'aka'; start: string | null } | null {
  const norm = foldName;
  const want = norm(name);
  const rows = db
    .prepare<[number], Pick<FactRow, 'property' | 'end_date' | 'value_text' | 'role' | 'start_date'>>(
      "SELECT property, end_date, value_text, role, start_date FROM facts WHERE subject_id = ? AND property = 'name' AND deleted = 0 ORDER BY start_lo, id",
    )
    .all(entityId)
    .filter((f) => norm(f.value_text ?? '') === want);
  if (!rows.length) return null;
  // W4f (ADR 0135, FB-028): names in an order stand by it.
  const order = nameOrder(db, entityId);
  if (order.ordered) {
    const lived = order.sequence.filter((r) => norm(r.value_text ?? '') === want);
    const by = (k: OrderStanding) => lived.some((r) => order.standing.get(r.id) === k);
    if (by('current')) return { standing: 'current', start: null };
    if (by('former')) return { standing: 'former', start: null };
    if (by('aka')) return { standing: 'aka', start: null };
  }
  const now = rows.find((f) => !isFormerName(f, current) && f.role !== 'retrospective');
  if (now) return { standing: 'current', start: null };
  const retro = rows.find((f) => f.role === 'retrospective');
  if (retro && rows.every((f) => f.role === 'retrospective'))
    return { standing: 'retrospective', start: retro.start_date };
  return { standing: 'former', start: null };
}

/** W4d.1 (ADR 0128, item 4): every `$ref` string anywhere in some operations (made or used). */
export function refsIn(ops: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  const walk = (x: unknown): void => {
    if (typeof x === 'string') {
      if (/^\$[A-Za-z0-9_.:-]+$/.test(x)) out.add(x);
    } else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(ops);
  return out;
}

/**
 * A user's words as an FTS5 query: each word quoted (no operators), the last one a prefix. DASH-10: each word in each
 * of its spellings (`ftsSpellings`: the index keeps the dotless ı as it is).
 */
export function ftsQuery(text: string): string | null {
  const words = text.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  // The last word may be unfinished, so it matches as a prefix, from three letters: a one- or two-letter prefix
  // matches most of the wiki and ranking that many blocks broke the search budget (ADR 0104, the harness).
  return (
    words
      .map((w, i) => {
        const star = i === words.length - 1 && [...w].length >= 3 ? '*' : '';
        const ways = ftsSpellings(w, 8).map((x) => `"${x}"${star}`);
        return ways.length === 1 ? ways[0]! : `(${ways.join(' OR ')})`;
      })
      // FTS5 reads a bare group beside a phrase as a syntax error: the words are joined by AND, as they were implicitly.
      .join(' AND ')
  );
}

/** FB-149 (ADR 0168): a search's query against the value index, and against a note or a role alone. */
function factQueries(q: string): { q: string; qn: string; qr: string } {
  return { q, qn: `note : (${q})`, qr: `role : (${q})` };
}

/**
 * FB-149 (ADR 0168): fact hits from the value index (`facts_fts`) and the note-and-role index (`facts_extra_fts`, each
 * column searched on its own, so a hit says where its words were), each fact once at its best rank, facts about
 * artwork (image entities) after all others, ties by id; or, with `count`, how many facts that is. Parameters: those
 * of `factQueries` and `@wiki`. `where` narrows each hit, by its fact (f), entity (e) and place (h.m).
 */
function factHitSql(where = '', count = false): string {
  const hits = `WITH hits (id, r, m) AS (
      SELECT rowid, rank, 'value' FROM facts_fts WHERE facts_fts MATCH @q
      UNION ALL SELECT rowid, rank, 'note' FROM facts_extra_fts WHERE facts_extra_fts MATCH @qn
      UNION ALL SELECT rowid, rank, 'role' FROM facts_extra_fts WHERE facts_extra_fts MATCH @qr)`;
  // The hits first (CROSS JOIN keeps the order): left to itself, the planner reads every fact of the wiki and looks
  // each up among the hits, 50 ms on the 3x world where the hits alone take under one.
  const from = `FROM hits h CROSS JOIN facts f ON f.id = h.id CROSS JOIN entities e ON e.id = f.subject_id
     WHERE f.wiki_id = @wiki AND f.deleted = 0 AND e.deleted = 0 ${where}`;
  if (count) return `${hits} SELECT COUNT(DISTINCT h.id) AS n ${from}`;
  return `${hits}
    SELECT f.*, MIN(h.r) AS hit_rank, json_group_array(h.m) AS hit_in, e.type_key = 'image' AS hit_art ${from}
     GROUP BY f.id ORDER BY hit_art, hit_rank, f.id`;
}

const MATCH_PLACES = ['value', 'note', 'role'] as const;

/**
 * FB-149 (ADR 0168): a fact-hit row as the fact it is, and where its words were found; a note's or role's snippet
 * (the note first) made for this row alone, so a search makes snippets for its page only.
 */
function factMatch(
  db: Db,
  r: FactHitRow,
  p: { qn: string; qr: string; open: string; close: string },
): { row: FactRow; match: FactMatch } {
  const { hit_rank: _r, hit_art: _a, hit_in, ...row } = r;
  const found = JSON.parse(hit_in) as (typeof MATCH_PLACES)[number][];
  const matchedIn = MATCH_PLACES.filter((m) => found.includes(m));
  const place = matchedIn.find((m) => m !== 'value');
  const snippet = place
    ? db
        .prepare<[{ q: string; id: number; open: string; close: string }], { s: string }>(
          `SELECT snippet(facts_extra_fts, ${place === 'note' ? 0 : 1}, @open, @close, '…', 12) AS s
             FROM facts_extra_fts WHERE facts_extra_fts MATCH @q AND rowid = @id`,
        )
        .get({ q: place === 'note' ? p.qn : p.qr, id: row.id, open: p.open, close: p.close })?.s
    : undefined;
  return { row, match: { matchedIn, ...(snippet ? { snippet } : {}) } };
}

/** A name as an FTS5 phrase (exact words in order), in each of its spellings (DASH-10, `ftsSpellings`). */
function ftsPhrase(text: string): string | null {
  const words = text.normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return null;
  const ways = ftsSpellings(words.join(' '), 16).map((x) => `"${x}"`);
  return ways.length === 1 ? ways[0]! : `(${ways.join(' OR ')})`;
}

export { POS_MAX, POS_MIN };

/** W5b.3 (ADR 0144): an occasion's events and pairs, from its finding's details (undefined: not an occasion). */
function occasionOf(f: FindingRow): FindingView['occasion'] {
  if (f.kind !== 'same_event') return undefined;
  const d = JSON.parse(f.details) as {
    occasion?: boolean;
    events?: string[];
    names?: string[];
    dates?: string[];
    participants?: string[][];
    pairs?: unknown[];
    similar?: [string, string][];
  };
  if (!d.occasion) return undefined;
  return {
    events: (d.events ?? []).map((uid, i) => ({
      uid,
      name: d.names?.[i] ?? uid,
      date: d.dates?.[i] ?? '',
      participants: d.participants?.[i] ?? [],
    })),
    pairs: d.pairs?.length ?? 0,
    similar: d.similar ?? [],
  };
}

/** TOOL-10: two kept states the same, a version number aside. */
function sameState(a: string, b: string): boolean {
  const strip = (s: string) => {
    const v = JSON.parse(s) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) delete (v as { version?: unknown }).version;
    return canonical(v);
  };
  return strip(a) === strip(b);
}
