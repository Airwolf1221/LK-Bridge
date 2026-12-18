/**
 * Chronology sync (v2 D1, PLAN-v2 4.9, ADR 0038): the per-project settings (found by naming convention, confirmed by the
 * owner), the calendar the chronology's timelines use (cached, so `calendar_date` costs nothing), the record of each
 * chronology change (a change that stopped part-way is resumed, never replayed), the links between the bridge's own rows
 * and events, the checks inside the lock that the timeline tools' jobs run, and the chronology check.
 *
 * The table is the authority; the timeline is a derived view. The check reports, it never repairs (PLAN-v2 4.12).
 */
import type { Db } from '../db/open.js';
import {
  BudgetExhaustedError,
  LkOperationError,
  SYSTEM_PRINCIPAL,
  type JobEngine,
  type JobOrigin,
  type JobView,
  type OpParams,
  type PriorityClass,
  type StepView,
} from '../jobs/index.js';
import { createCalendar, CalendarError, type Calendar, type Era } from '../calendar/index.js';
import type { TreeNode, TreeService } from '../tree/index.js';
import { nameKey } from '../tree/index.js';
import { chronologyCheckers, DOCUMENT_RANKS_CHECKER, documentRanksChecker } from './checkers.js';
import { PART_FIX_TOOL, planPartMove } from './part-move.js';
import { LABEL_FIX_TOOL, planLabelFix } from './label-fix.js';
import { TAB_FIX_TOOL, planTabFix } from './tab-fix.js';
import { planSplit, SplitError, SPLIT_TOOL, type SplitPlan } from './split.js';
import {
  journalPlan,
  runSplit,
  SplitStore,
  type SplitPhase,
  type SplitRecord,
  type SplitRunDeps,
} from './split-run.js';
import {
  documentBytes,
  isSplit,
  partView,
  viewPart,
  partOfDocument,
  readAgeParts,
  rowDocument,
  partMainLabel,
  partsFromNames,
  partsOf,
  partTableName,
  readTableName,
  tableDocumentIds,
} from './parts.js';
import { runCheck, type CheckReader } from './check.js';
import { buildJob, rowKey, type WriteContext } from './plan.js';
import { planSync, SYNC_TOOL } from './sync.js';
import { COUNT_FIX_TOOL, planCountFix } from './count.js';
import { ORPHAN_TOOL, planOrphanDelete } from './orphan.js';
import { planKcyFix, planOrderFix, planStyleFix, planUriFix } from './repairs.js';
import type { TextChange } from '../jobs/text-change.js';
import {
  chronologyConfigFrom,
  normaliseAge,
  chronologySchema,
  DEFAULT_CHRONOLOGY,
  storedFrom,
  type AgeConfig,
  type ChronologyConfig,
  type StoredChronology,
} from './settings.js';
import {
  ChronologyStore,
  type ChronologyTarget,
  type ChronologyTool,
  type TableOnlyMark,
  type TargetWrite,
} from './store.js';
import {
  detectStyle,
  noTableMessage,
  readAgeTable,
  readMainTable,
  type AgeTable,
  type DetectedStyle,
} from './table.js';

export * from './settings.js';
export * from './store.js';
export * from './table.js';
export * from './checkers.js';
export { runCheck, type CheckReader, type CheckReport } from './check.js';
export * from './sync.js';
export { COUNT_FIX_TOOL, planCountFix, type CountFixPlan, type CountFixResult } from './count.js';
export * from './repairs.js';
export * from './orphan.js';
export {
  matchRowsAndEvents,
  nearestRows,
  openingWords,
  shapeChange,
  type MismatchBy,
  type PairHow,
  type Pairing,
} from './check.js';

type Obj = Record<string, unknown>;

export class ChronologyError extends Error {
  override readonly name = 'ChronologyError';
  constructor(
    readonly code: string,
    message: string,
    readonly details: Obj = {},
  ) {
    super(message);
  }
}

export interface ChronologyDeps {
  readonly db: Db;
  readonly engine: JobEngine;
  readonly tree: Pick<TreeService, 'queries'>;
  readonly settings: (projectId: string) => Readonly<Record<string, unknown>> | undefined;
  readonly setSetting: (projectId: string, key: string, value: unknown) => void;
  readonly audit: (
    actor: string,
    action: string,
    target: string | null,
    before?: unknown,
    after?: unknown,
  ) => void;
  readonly now: () => number;
  /** Whether agents' work (P1 or P2) is queued for the project: the check gives way. */
  readonly busy?: (projectId: string) => boolean;
  /** Test seam: a sleep the signal ends at once (default: a timer the signal clears). */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly log?: { warn(obj: Obj, msg: string): void };
  /**
   * v3 F15 (ADR 0090): the table sizes (the registry's settings, read live): a table past `warnBytes` is reported, one
   * past `splitBytes` is due to be split, and a split plan aims for parts of `targetRows` rows or `targetBytes`.
   */
  readonly sizes?: () => {
    readonly warnBytes: number;
    readonly splitBytes: number;
    readonly targetBytes: number;
    readonly targetRows: number;
  };
}

/** v3 F15 (tests): the split runner's batch size, and a hook after each of its phases (a test stops a split there). */
export interface SplitHooks {
  batch?: number;
  afterPhase?: (phase: SplitPhase) => void;
}

/** v3 F15 (ADR 0090): the default sizes (the registry's defaults). */
export const DEFAULT_TABLE_SIZES = {
  warnBytes: 409_600,
  splitBytes: 512_000,
  targetBytes: 307_200,
  targetRows: 350,
} as const;

/** A document of the chronology resource as the tree knows it. */
export interface DocRef {
  readonly id: string;
  readonly name: string;
  readonly type: string | null;
}

/** What a lookup by name finds in the tree (free: no LegendKeeper request). */
export interface FindView {
  readonly resource:
    | { readonly status: 'found'; readonly id: string; readonly name: string; readonly path: string }
    | { readonly status: 'missing'; readonly name: string }
    | {
        readonly status: 'ambiguous';
        readonly name: string;
        readonly candidates: readonly { id: string; name: string; path: string }[];
      };
  readonly main: DocRef | null;
  readonly ages: readonly {
    readonly name: string;
    /** The age's first table document (its only one when never split). */
    readonly table: DocRef | null;
    readonly timeline: DocRef | null;
    /**
     * v3 F15 (ADR 0090): every table document of the age as named: `<Age> - Table` (range null) and
     * `<Age> - Table (<range>)` (a part of a split age), in the order found.
     */
    readonly tables: readonly { readonly doc: DocRef; readonly range: string | null }[];
  }[];
  readonly problems: readonly string[];
}

/** What reading the chronology finds (the dashboard's "Read the chronology"): everything the owner confirms. */
export interface LookupView extends FindView {
  readonly requests: number;
  readonly calendar: {
    readonly id: string;
    readonly name: string;
    readonly eras: readonly { id: string; name: string; abbr: string }[];
  } | null;
  readonly mainTable: {
    readonly tableId: string | null;
    readonly rows: readonly {
      id: string | null;
      age: string;
      count: string;
      table: string | null;
      timeline: string | null;
    }[];
  } | null;
  readonly found: readonly (AgeConfig & {
    readonly era: string;
    readonly rows: number;
    readonly count: string;
    readonly problems: readonly string[];
    /** v3 F15 (ADR 0090): each part as found (one for an age never split): its range, rows and Main count. */
    readonly partsFound: readonly {
      readonly tableDocumentId: string;
      readonly name: string;
      readonly range: string | null;
      readonly rows: number;
      readonly count: string;
      readonly bytes: number | null;
    }[];
  })[];
  readonly style: DetectedStyle | null;
  /** The settings to confirm, or null when something is missing (see `problems`). */
  readonly proposed: StoredChronology | null;
}

/** How `loadCalendar` reads (see there). */
export interface CalendarLoadOptions {
  readonly calendar?: string;
  readonly read?: (op: string, params: Obj) => Promise<unknown>;
  readonly priority?: PriorityClass;
}

/** What `loadCalendar` found: the calendar and where it came from, or why none (with the project's calendars). */
export type CalendarLoad =
  | { readonly ok: true; readonly calendar: Calendar; readonly source: 'cached' | 'read now' }
  | {
      readonly ok: false;
      readonly code: 'CALENDAR_NOT_FOUND' | 'CALENDAR_AMBIGUOUS';
      readonly message: string;
      readonly calendars: readonly { readonly id: unknown; readonly name: unknown }[];
    };

/** The chronology as confirmed, checked against the tree now, or the refusal the tools give. */
export type Readiness =
  | { readonly ok: true; readonly config: ChronologyConfig; readonly resource: TreeNode }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface Chronology {
  readonly store: ChronologyStore;
  config(projectId: string): ChronologyConfig;
  find(projectId: string): FindView;
  /** Reads the calendar, the Main table, every age table and every age timeline's lanes (about 3 per age). */
  lookup(projectId: string, priority?: PriorityClass): Promise<LookupView>;
  /**
   * The owner's confirmation (or `null`: back to the defaults, unconfirmed). Audited `project.set_chronology`. v3 F14
   * (ADR 0084, E1): `rowIds` gives the row ids each NEW table document holds (read by `tableRowIds`): an age whose table
   * document changed has its links and table-only marks moved to the new one, in the same transaction, and `moved`
   * hears how many moved and how many had no row there.
   */
  update(
    actor: string,
    projectId: string,
    settings: StoredChronology | null,
    o?: {
      readonly rowIds?: ReadonlyMap<string, ReadonlySet<string>>;
      readonly moved?: (m: readonly TableMove[]) => void;
    },
  ): ChronologyConfig;
  /** v3 F14 (E1): the row ids of these table documents, read live (P1); null for a document that cannot be read. */
  tableRowIds(
    projectId: string,
    documentIds: readonly string[],
  ): Promise<Map<string, ReadonlySet<string> | null>>;
  /**
   * v3 F14 (ADR 0084, E3): "This is row N's event": the rows an event without a row could be (owner only, on the
   * Chronology page), nearest first by date and by name (shared distinctive words; a name that is a prefix of the row's
   * description, with or without its "…"). Reads the table and the event live (P1).
   */
  eventRowCandidates(
    projectId: string,
    o: { readonly age: string; readonly eventId: string },
  ): Promise<{ readonly event: Obj; readonly candidates: readonly EventRowCandidate[] }>;
  /**
   * v3 F14 (E3): the owner's "This is row N's event": the chronology link is recorded (the next check pairs them; a date
   * that differs is then the date-mismatch fix's). Audited `chronology.link_event`.
   */
  linkEventToRow(
    actor: string,
    projectId: string,
    o: {
      readonly age: string;
      readonly eventId: string;
      readonly rowId: string;
      /** v3 F15 (ADR 0090): the part holding the row (default: whichever of the age's parts holds it). */
      readonly tableDocumentId?: string;
    },
  ): Promise<void>;
  readiness(projectId: string): Readiness;
  /** v3 F15 (ADR 0090): the journal of table splits. */
  readonly splits: SplitStore;
  /** v3 F15: for tests only (empty in service): the split runner's batch size and a hook after each phase. */
  readonly splitHooks: SplitHooks;
  /** v3 F15: the ages whose split is running or stopped (their automation and row tools wait). */
  splitting(projectId: string): ReadonlySet<string>;
  /**
   * v3 F15: the split plan of one part of an age (default its largest): one read of the table and one of its events
   * (P1), nothing written. `cuts`: the owner's cut years; none, the plan's own.
   */
  planSplit(
    projectId: string,
    o: {
      readonly age: string;
      readonly tableDocumentId?: string;
      readonly cuts?: readonly (string | number)[];
    },
  ): Promise<SplitPlan>;
  /**
   * v3 F15: the owner's approval of a split plan: planned again from the same cuts (refused when the table changed since:
   * `planKey`), journalled, and run in the background (`runSplit`). Audited `chronology.split`.
   */
  startSplit(
    actor: string,
    projectId: string,
    o: {
      readonly age: string;
      readonly tableDocumentId?: string;
      readonly cuts: readonly (string | number)[];
      readonly planKey: string;
    },
  ): Promise<SplitRecord>;
  /** v3 F15: a stopped split run again from where it stopped (every phase checks what is there first). */
  resumeSplit(actor: string, projectId: string, id: number): Promise<SplitRecord>;
  /**
   * v3 F15: a stopped split given up, only before anything outside its new documents changed (its `create`, `fill` and
   * `verify` phases); its new documents are left for the owner to delete. Audited.
   */
  cancelSplit(actor: string, projectId: string, id: number): SplitRecord;
  /** The calendar the bridge last read for a project (no request), or null. */
  calendar(projectId: string, calendarId?: string): Calendar | null;
  /** Stores a calendar definition just read (from `listCalendars`) and gives its engine. */
  remember(projectId: string, definition: Obj): Calendar;
  /**
   * ADR 0064 amendment 2 (v3 F4.1): THE calendar loader (`calendar_date` and every tool that reads dates use it). The
   * chronology's calendar as the bridge keeps it (no request), else read now (one `listCalendars`) and kept. `calendar`:
   * another calendar by name or id (always read). With no calendar confirmed, the project's only calendar. `read`: the
   * caller's governed read (a tool's, at P1); without one, the chronology's own at `priority` (default P1). Throws
   * what the read throws, and a definition the engine refuses.
   */
  loadCalendar(projectId: string, o?: CalendarLoadOptions): Promise<CalendarLoad>;
  /** The era of an age of the configured calendar. */
  eraOf(calendar: Calendar, age: AgeConfig): Era | null;
  /** The owner's "mark resolved" of a stopped change. Audited. */
  resolve(actor: string, projectId: string, recordId: number): void;
  /**
   * The chronology check of one project (the maintenance job, the dashboard's button, the check after an edit). Never
   * repairs. At P3 a budget refusal is waited out, abortably (the chronology's stop, or `signal`: the check after an
   * edit passes the background runner's) and only up to `CHECK_BUDGET_MAX_WAIT_MS` in all; past it the check stops.
   */
  check(
    projectId: string,
    trigger: string,
    priority?: PriorityClass,
    o?: { readonly signal?: AbortSignal },
  ): Promise<{ summary: string; changed: boolean; skipped?: boolean }>;
  /**
   * v2 D1.1 (ADR 0039): the dashboard's "Propose a fix" for one finding (a row without an event, or a row and its event
   * disagreeing about the date): plans `sync_timeline_event` for that row and captures it as ONE proposal for the owner
   * to approve as normal, whatever the caller. Nothing is written until the owner approves. Audited
   * `chronology.propose_fix`. Throws `ChronologyError` with the refusal (an ambiguous pairing, a change that stopped
   * part-way, a row that is gone).
   *
   * v2 E5 hotfix: `kind: 'count'` is the fix of a `count_mismatch`: the age's Event count cell in the Main table set to
   * the age table's row count, both re-read live (src/chronology/count.ts), as ONE proposal in the same way. A count that
   * already matches answers `nothing_to_do`; a Main table with no row for the age has no fix (`MAIN_ROW_NOT_FOUND`).
   */
  proposeFix(
    actor: string,
    projectId: string,
    fix: ChronologyFix,
    /**
     * v3 F12 (ADR 0081): `ownerConfirmed`, the owner's "Apply fix" confirmed on the dashboard: the fix runs at once as
     * one job (`job_submitted`), no proposal.
     */
    o?: { readonly ownerConfirmed?: boolean },
  ): Promise<
    | { readonly status: 'proposal_captured'; readonly proposalId: string; readonly summary: string | null }
    | { readonly status: 'job_submitted'; readonly jobId: string; readonly summary: string | null }
    | { readonly status: 'nothing_to_do'; readonly message: string }
  >;
  /**
   * v3 F10 (ADR 0078, C1 and C2): the automation's repair of one finding, planned exactly as `proposeFix` plans it (its
   * reads at P3, as the Automation principal's `origin`; R4 A1-02: a budget refusal of one of them is thrown at once,
   * for the automation's own pacing to decide, ADR 0068 amendment 4). `mode: 'propose'` captures ONE proposal;
   * `mode: 'apply'` submits the job (every guard still judging it), EXCEPT when the plan names a `guard` (a sync
   * changing the event's shape, a qualified date, a lapsed table-only mark): then it is proposed, with the reason in
   * its summary. Refusals throw `ChronologyError` as `proposeFix`'s do (an ambiguous pairing, a current table-only
   * mark, a date that cannot be read, an order that is not strict).
   */
  repair(
    actor: string,
    projectId: string,
    fix: ChronologyFix,
    o: { readonly mode: 'propose' | 'apply'; readonly origin: JobOrigin },
  ): Promise<
    | {
        readonly status: 'proposal_captured';
        readonly proposalId: string;
        readonly summary: string | null;
        readonly guard: { readonly code: string; readonly reason: string } | null;
      }
    | {
        readonly status: 'job_submitted';
        readonly jobId: string;
        readonly summary: string | null;
        readonly guard: null | { readonly code: string; readonly reason: string };
      }
    | { readonly status: 'nothing_to_do'; readonly message: string }
  >;
  /**
   * v2 E6 (ADR 0048): marks a row of an age table table-only (the owner never wants it on the timeline). The table is
   * read once (the row's cells as they are now are kept with the mark); the mark hides the row from the check while
   * they are unchanged. Audited `chronology.table_only`.
   */
  markTableOnly(
    actor: string,
    projectId: string,
    o: { readonly age: string; readonly rowId: string; readonly reason?: string | null },
  ): Promise<TableOnlyMark>;
  /** Clears a row's table-only mark (no request). Audited `chronology.table_only`. */
  unmarkTableOnly(
    actor: string,
    projectId: string,
    o: { readonly age: string; readonly rowId: string },
  ): void;
  attach(): () => void;
  stop(): void;
}

/** v3 F14 (ADR 0084, E1): what moved with an age's replaced table document. */
export interface TableMove {
  readonly age: string;
  readonly from: string;
  readonly to: string;
  readonly links: number;
  readonly tableOnly: number;
  readonly noRow: number;
  readonly kept: number;
  /** The new document could not be read: nothing moved. */
  readonly unread?: true;
}

/** v3 F14 (E3): a row an event without a row could be. */
export interface EventRowCandidate {
  readonly rowId: string;
  readonly index: number;
  readonly date: string;
  readonly description: string;
  /** Days between the row's date and the event's (null: the row's date cannot be read). */
  readonly days: number | null;
  readonly sharedWords: readonly string[];
  readonly namePrefix: boolean;
  readonly linked: boolean;
  /** v3 F15 (ADR 0090): the part holding the row, for a split age. */
  readonly tableDocumentId?: string;
  readonly part?: string;
}

/**
 * What "Propose a fix" fixes: a table row's timeline event (the default), an age's Main count (v2 E5 hotfix), or (v2
 * E6) an event without a row, deleted.
 */
export type ChronologyFix =
  | {
      readonly kind?: 'sync';
      readonly age: string;
      readonly rowId: string;
      /** v2 E6 (ADR 0048): a repair that changes the event's shape (`range → single day`) needs this. */
      readonly confirmShapeChange?: boolean;
      /**
       * v3 F2.1: "Use this event" (a refused, ambiguous pairing) or "Pair with this row" (an event in a tie): the row is
       * paired with this event; one that already agrees is linked (a bridge-side record, still a proposal).
       */
      readonly eventId?: string;
      /** v3 F2.1: "Make a new event": the row's event is created although candidates exist. Never with `eventId`. */
      readonly createNew?: boolean;
    }
  /** v3 F15 (ADR 0090): of a split age, the part's Main count (`tableDocumentId`; default its first part). */
  | { readonly kind: 'count'; readonly age: string; readonly tableDocumentId?: string }
  | { readonly kind: 'orphan'; readonly age: string; readonly eventId: string }
  /** v3 F10 (ADR 0078, C2): a row's KCY cell from the calendar engine (`wrong_kcy`). */
  | { readonly kind: 'kcy'; readonly age: string; readonly rowId: string }
  /** v3 F10: a row's Date and KCY cells in the confirmed style (`date_text_differs`). */
  | { readonly kind: 'style'; readonly age: string; readonly rowId: string }
  /** v3 F10: an event's link set to its age's table (`wrong_uri`). */
  | { readonly kind: 'uri'; readonly age: string; readonly eventId: string }
  /** v3 F10: the age's rows moved into calendar order, when the order is strict (`row_out_of_order`). */
  /** v3 F15 (ADR 0090): of a split age, the part's rows (`tableDocumentId`; default the first part out of order). */
  | { readonly kind: 'order'; readonly age: string; readonly tableDocumentId?: string }
  /** v3 F15 (ADR 0090): a row moved to the part its start year belongs to (`row_in_wrong_part`). */
  | { readonly kind: 'part'; readonly age: string; readonly rowId: string }
  /** v3 F15.1: the age's Main links given their documents' names as labels (`main_link_label`). */
  | { readonly kind: 'label'; readonly age: string }
  /** v3 F15.1: the age's part documents put in range order after its first part (`parts_out_of_order`). */
  | { readonly kind: 'tabs'; readonly age: string };

/** What `capture` submits: a plan of any of the chronology's fixes. */
interface CapturePlan {
  readonly target: ChronologyTarget;
  readonly writes: readonly TargetWrite[];
  readonly ctx: WriteContext;
  readonly requestKey: string;
  readonly summary: string;
  readonly head: Obj;
  readonly markdown: { readonly before: string; readonly after: string };
  readonly textChanges?: readonly TextChange[];
}

const nodeView = (n: TreeNode) => ({ id: n.id, name: n.rawName, path: n.path.names.join(' / ') });

/**
 * R4 A1-02: how long the chronology's own reader waits out budget refusals in all (one check, or one plan of a fix)
 * before the refusal is thrown. **Chosen** as the automation's longest budget wait was (ten minutes; the automation and
 * its setting went in W7a.4): a day-tier wait, hours long, is never slept through; the next check starts afresh.
 */
export const CHECK_BUDGET_MAX_WAIT_MS = 600_000;

/** A sleep the signal ends at once. */
const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });

export function createChronology(d: ChronologyDeps): Chronology {
  const store = new ChronologyStore(d.db, d.now);
  const sleep = d.sleep ?? abortableSleep;
  const stopper = new AbortController();
  const calendars = new Map<string, { version: string | null; fetchedAt: number; cal: Calendar }>();

  const config = (projectId: string): ChronologyConfig => {
    const s = d.settings(projectId) ?? {};
    const c = chronologyConfigFrom(s.chronology);
    const legacy = typeof s.chronologyResourceId === 'string' ? s.chronologyResourceId : null;
    return c.resourceId === null && legacy ? { ...c, resourceId: legacy } : c;
  };

  const node = (projectId: string, id: string): TreeNode | null => {
    try {
      return d.tree.queries.node(projectId, id).data;
    } catch {
      return null;
    }
  };

  const docsOf = (n: TreeNode): DocRef[] =>
    n.documents
      .filter((x) => typeof x.id === 'string')
      .map((x) => ({ id: x.id, name: x.name ?? '', type: x.type }));

  // ------------------------------------------------------------------------------------------ the lookup by name

  const find = (projectId: string): FindView => {
    const c = config(projectId);
    const problems: string[] = [];
    let resourceNode: TreeNode | null = null;
    let resource: FindView['resource'];
    if (c.resourceId) {
      resourceNode = node(projectId, c.resourceId);
      resource = resourceNode
        ? { status: 'found', ...nodeView(resourceNode) }
        : { status: 'missing', name: `${c.names.resource} (${c.resourceId})` };
    } else {
      let hits: TreeNode[];
      try {
        hits = d.tree.queries
          .findByDisplayName(projectId, c.names.resource)
          .data.map((m) => m.node)
          .filter((n) => n.kind !== 'root');
      } catch {
        hits = [];
      }
      // Several pages of that name (an index and the chronology page itself): the one holding the chronology's
      // documents (its Main page and at least one age table).
      if (hits.length > 1) {
        const holds = hits.filter((n) => {
          const ds = docsOf(n);
          return (
            ds.some((x) => nameKey(x.name) === nameKey(c.names.mainDocument) && x.type === 'page') &&
            ds.some((x) => x.name.toLowerCase().endsWith(c.names.tableSuffix.toLowerCase()))
          );
        });
        if (holds.length === 1) hits = holds;
      }
      if (hits.length === 1) {
        resourceNode = hits[0]!;
        resource = { status: 'found', ...nodeView(resourceNode) };
      } else if (hits.length === 0) resource = { status: 'missing', name: c.names.resource };
      else resource = { status: 'ambiguous', name: c.names.resource, candidates: hits.map(nodeView) };
    }
    if (!resourceNode) {
      problems.push(
        resource.status === 'ambiguous'
          ? `More than one page is named “${c.names.resource}”; set the chronology resource on the Projects page.`
          : `No page named “${c.names.resource}” is in the repository tree (or the configured one is gone).`,
      );
      return { resource, main: null, ages: [], problems };
    }
    const docs = docsOf(resourceNode);
    const mains = docs.filter((x) => nameKey(x.name) === nameKey(c.names.mainDocument) && x.type === 'page');
    if (mains.length !== 1)
      problems.push(`The chronology has ${mains.length} page documents named “${c.names.mainDocument}”.`);
    const ages = new Map<
      string,
      {
        name: string;
        table: DocRef | null;
        timeline: DocRef | null;
        tables: { doc: DocRef; range: string | null }[];
      }
    >();
    const suffix = (name: string, s: string) =>
      name.toLowerCase().endsWith(s.toLowerCase()) ? name.slice(0, name.length - s.length).trim() : null;
    for (const x of docs) {
      // v3 F15 (ADR 0090): `<Age> - Table (<range>)` is a part of a split age.
      const t = readTableName(x.name, c.names.tableSuffix);
      const l = t ? null : suffix(x.name, c.names.timelineSuffix);
      const age = t?.age ?? l;
      if (!age) continue;
      const k = nameKey(age);
      const e = ages.get(k) ?? { name: age, table: null, timeline: null, tables: [] };
      if (t) {
        if (x.type !== 'page') problems.push(`“${x.name}” is a ${x.type ?? 'blank'} document, not a page.`);
        else if (e.tables.some((y) => nameKey(y.doc.name) === nameKey(x.name)))
          problems.push(`Two documents are named “${x.name}”.`);
        else e.tables.push({ doc: x, range: t.range });
      } else {
        if (x.type !== 'time')
          problems.push(`“${x.name}” is a ${x.type ?? 'blank'} document, not a timeline.`);
        else if (e.timeline) problems.push(`Two documents are named “${x.name}”.`);
        else e.timeline = x;
      }
      ages.set(k, e);
    }
    for (const a of ages.values()) {
      // The age's own table (`<Age> - Table`) is its first; a split age whose first part was renamed has none.
      a.table = a.tables.find((y) => y.range === null)?.doc ?? a.tables[0]?.doc ?? null;
      if (a.tables.length === 0)
        problems.push(`The age “${a.name}” has no “${a.name}${c.names.tableSuffix}” page document.`);
      if (!a.timeline)
        problems.push(`The age “${a.name}” has no “${a.name}${c.names.timelineSuffix}” timeline.`);
    }
    return { resource, main: mains.length === 1 ? mains[0]! : null, ages: [...ages.values()], problems };
  };

  // ------------------------------------------------------------------------------------------ reads

  /**
   * The chronology's governed reads (a page or document that is gone answers undefined). At P3 a budget refusal is
   * waited out (R4 A1-02): abortably (the chronology's stop, or the caller's `signal`, ends the wait at once) and only
   * up to CHECK_BUDGET_MAX_WAIT_MS in all, past which the refusal is thrown. `rethrowBudget` (the automation's repairs,
   * ADR 0068 amendment 4): every refusal is thrown at once, so the automation's pacing decides (its wait limit, the day
   * tier, the run's time limit, Pause all automation and a stop).
   */
  const reader = (
    projectId: string,
    priority: PriorityClass,
    counter: { n: number },
    o: { readonly signal?: AbortSignal; readonly rethrowBudget?: boolean } = {},
  ) => {
    const signal = o.signal ? AbortSignal.any([stopper.signal, o.signal]) : stopper.signal;
    let waited = 0;
    return async (op: string, params: OpParams): Promise<unknown> => {
      for (;;) {
        if (signal.aborted) throw new Error('the bridge is stopping');
        try {
          counter.n++;
          return await d.engine.internalRead(projectId, op, params, {
            priority,
            notFoundIsAnswer: true,
            signal,
          });
        } catch (e) {
          if (e instanceof LkOperationError && (e.lk.status === 404 || e.lkCode === 'NOT_FOUND'))
            return undefined;
          if (e instanceof BudgetExhaustedError && priority === 'P3' && o.rethrowBudget !== true) {
            const ms = Math.max(1000, e.retryAtMs - d.now());
            if (waited + ms > CHECK_BUDGET_MAX_WAIT_MS) throw e;
            waited += ms;
            await sleep(ms, signal);
            continue;
          }
          throw e;
        }
      }
    };
  };

  const remember = (projectId: string, def: Obj): Calendar => {
    const cal = createCalendar(def);
    store.cacheCalendar(
      projectId,
      { id: cal.engine.id, name: cal.engine.name, version: def.version as string | undefined },
      def,
    );
    calendars.set(`${projectId}:${cal.engine.id}`, {
      version: typeof def.version === 'string' ? def.version : null,
      fetchedAt: d.now(),
      cal,
    });
    return cal;
  };

  const calendar = (projectId: string, calendarId?: string): Calendar | null => {
    const id = calendarId ?? config(projectId).calendarId;
    if (!id) return null;
    const key = `${projectId}:${id}`;
    const cached = store.cachedCalendar(projectId, id);
    if (!cached) return null;
    const mem = calendars.get(key);
    if (mem && mem.version === cached.version && mem.fetchedAt >= cached.fetchedAt) return mem.cal;
    try {
      const cal = createCalendar(cached.definition);
      calendars.set(key, { version: cached.version, fetchedAt: cached.fetchedAt, cal });
      return cal;
    } catch {
      return null;
    }
  };

  const loadCalendar = async (projectId: string, o: CalendarLoadOptions = {}): Promise<CalendarLoad> => {
    const want = o.calendar ?? config(projectId).calendarId ?? null;
    if (o.calendar === undefined && want) {
      const cached = calendar(projectId, want);
      if (cached) return { ok: true, calendar: cached, source: 'cached' };
    }
    const read = o.read ?? reader(projectId, o.priority ?? 'P1', { n: 0 });
    const list = (await read('listCalendars', {})) as { data?: unknown } | undefined;
    const all = Array.isArray(list?.data) ? (list.data as Obj[]) : [];
    const hits = want
      ? all.filter((c) => c.id === want || (typeof c.name === 'string' && nameKey(c.name) === nameKey(want)))
      : all;
    if (hits.length !== 1)
      return {
        ok: false,
        code: hits.length === 0 ? 'CALENDAR_NOT_FOUND' : 'CALENDAR_AMBIGUOUS',
        message: want
          ? `${hits.length === 0 ? 'No' : 'More than one'} calendar is named or numbered “${want}”.`
          : 'The chronology is not confirmed and the project has several calendars: pass `calendar`.',
        calendars: all.map((c) => ({ id: c.id, name: c.name })),
      };
    return { ok: true, calendar: remember(projectId, hits[0]!), source: 'read now' };
  };

  const eraOf = (cal: Calendar, age: AgeConfig): Era | null =>
    cal.engine.eras.find((e) => e.id === age.eraId) ??
    cal.engine.eras.find((e) => nameKey(e.name) === nameKey(age.name)) ??
    null;

  const lookup = async (projectId: string, priority: PriorityClass = 'P2'): Promise<LookupView> => {
    const f = find(projectId);
    const c = config(projectId);
    const counter = { n: 0 };
    const read = reader(projectId, priority, counter);
    const problems = [...f.problems];
    const base = {
      ...f,
      requests: 0,
      calendar: null,
      mainTable: null,
      found: [],
      style: null,
      proposed: null,
    };
    if (f.resource.status !== 'found' || !f.main) return { ...base, problems };
    const resourceId = f.resource.id;
    // The calendar: the one the age timelines use (each must use the same).
    const calIds = new Set<string>();
    const lanes = new Map<string, Obj[]>();
    for (const a of f.ages) {
      if (!a.timeline) continue;
      const doc = (await read('getDocument', { path: { resourceId, documentId: a.timeline.id } })) as
        Obj | undefined;
      if (typeof doc?.calendarId === 'string') calIds.add(doc.calendarId);
      else problems.push(`“${a.timeline.name}” has no calendar.`);
      const l = (await read('listLanes', { path: { resourceId, documentId: a.timeline.id } })) as
        { data?: Obj[] } | undefined;
      lanes.set(a.timeline.id, Array.isArray(l?.data) ? l.data : []);
    }
    if (calIds.size > 1)
      problems.push(`The age timelines use ${calIds.size} different calendars (${[...calIds].join(', ')}).`);
    let cal: Calendar | null = null;
    const calId = [...calIds][0] ?? c.calendarId;
    if (calId) {
      const list = (await read('listCalendars', {})) as { data?: Obj[] } | undefined;
      const def = (list?.data ?? []).find((x) => x.id === calId);
      if (!def) problems.push(`The calendar ${calId} was not found.`);
      else {
        try {
          cal = remember(projectId, def);
        } catch (e) {
          problems.push(e instanceof CalendarError ? e.message : String(e));
        }
      }
    }
    // The Main table.
    const mainDoc = (await read('getDocumentBlocks', { path: { resourceId, documentId: f.main.id } })) as
      { blocks?: unknown[] } | undefined;
    const main = readMainTable(mainDoc?.blocks ?? [], c.columns);
    if (!main)
      problems.push(
        `The Main document has no table with the columns ${[c.columns.age, c.columns.count, c.columns.table, c.columns.timeline].join(' | ')}.`,
      );
    // Each age: its era, its Main row, its lane, its table.
    const tables: AgeTable[] = [];
    const found: LookupView['found'][number][] = [];
    for (const a of f.ages) {
      const ap: string[] = [];
      if (!a.table || !a.timeline) continue;
      const era = cal ? cal.engine.eras.find((e) => nameKey(e.name) === nameKey(a.name)) : null;
      if (cal && !era) ap.push(`No era of the calendar “${cal.engine.name}” is named “${a.name}”.`);
      // v3 F15 (ADR 0090): the age's parts from its table documents' names, in calendar order.
      const parts = cal ? partsFromNames(cal, era ?? null, a.tables, c, ap) : null;
      const ps = parts ?? [{ doc: a.table, range: null, fromKcy: null, toKcy: null, plain: true }];
      const ls = lanes.get(a.timeline.id) ?? [];
      const lane = ls.length === 1 ? ls[0]! : null;
      if (ls.length !== 1)
        ap.push(`“${a.timeline.name}” has ${ls.length} lanes; an age timeline has exactly one.`);
      const found1: {
        tableDocumentId: string;
        name: string;
        range: string | null;
        rows: number;
        count: string;
        bytes: number | null;
        mainRowId: string;
        fromKcy: number | null;
        toKcy: number | null;
      }[] = [];
      for (const p of ps) {
        const label = partMainLabel(a.name, p);
        const row =
          main?.rows.find((r) => nameKey(r.age) === nameKey(label)) ??
          (p.plain ? main?.rows.find((r) => nameKey(r.age) === nameKey(a.name)) : undefined);
        if (main && !row) ap.push(`The Main table has no row for “${label}”.`);
        if (row && row.table && (row.table.documentId !== p.doc.id || row.table.resourceId !== resourceId))
          ap.push(
            `The Main row's table link points to ${row.table.documentId ?? row.table.resourceId}, not “${p.doc.name}”.`,
          );
        if (
          row &&
          row.timeline &&
          (row.timeline.documentId !== a.timeline.id || row.timeline.resourceId !== resourceId)
        )
          ap.push(
            `The Main row's timeline link points to ${row.timeline.documentId ?? row.timeline.resourceId}, not “${a.timeline.name}”.`,
          );
        if (row && row.count === null) ap.push(`The Main row's count “${row.countText}” is not a number.`);
        if (row && !row.id) ap.push(`The Main row of “${label}” has no block id.`);
        let rows = 0;
        let bytes: number | null = null;
        if (cal) {
          const blocks = (await read('getDocumentBlocks', { path: { resourceId, documentId: p.doc.id } })) as
            { blocks?: unknown[] } | undefined;
          if (blocks && Array.isArray(blocks.blocks)) bytes = documentBytes(blocks.blocks);
          const t = readAgeTable(blocks?.blocks ?? [], cal.parser, c.style.date, c.columns);
          if (!t)
            ap.push(
              blocks && Array.isArray(blocks.blocks)
                ? `“${p.doc.name}” has no table with the columns ${c.columns.event} | ${c.columns.date} | ${c.columns.kcy}.`
                : noTableMessage(label, p.doc.id, blocks, c.columns),
            );
          else {
            tables.push(t);
            rows = t.rows.length;
          }
        }
        found1.push({
          tableDocumentId: p.doc.id,
          name: p.doc.name,
          range: p.range,
          rows,
          count: row?.countText ?? '',
          bytes,
          mainRowId: row?.id ?? '',
          fromKcy: p.fromKcy,
          toKcy: p.toKcy,
        });
      }
      const first = found1[0]!;
      found.push({
        name: a.name,
        eraId: era?.id ?? '',
        era: era ? `${era.name} (${era.abbr})` : '(none)',
        tableDocumentId: first.tableDocumentId,
        timelineDocumentId: a.timeline.id,
        laneId: typeof lane?.id === 'string' ? lane.id : '',
        laneName: typeof lane?.name === 'string' ? lane.name : '',
        mainRowId: first.mainRowId,
        ...(found1.length > 1
          ? {
              parts: found1.map((p) => ({
                tableDocumentId: p.tableDocumentId,
                mainRowId: p.mainRowId,
                fromKcy: p.fromKcy,
                toKcy: p.toKcy,
                range: p.range,
              })),
            }
          : {}),
        rows: found1.reduce((n, p) => n + p.rows, 0),
        count:
          found1.length > 1
            ? String(found1.reduce((n, p) => n + (parseInt(p.count.replace(/,/g, ''), 10) || 0), 0))
            : first.count,
        partsFound: found1.map(({ tableDocumentId, name, range, rows, count, bytes }) => ({
          tableDocumentId,
          name,
          range,
          rows,
          count,
          bytes,
        })),
        problems: ap,
      });
      problems.push(...ap.map((p) => `${a.name}: ${p}`));
    }
    const style = tables.length > 0 ? detectStyle(tables) : null;
    const complete = problems.length === 0 && cal !== null && main !== null && found.length > 0;
    return {
      ...f,
      problems,
      requests: counter.n,
      calendar: cal
        ? {
            id: cal.engine.id,
            name: cal.engine.name,
            eras: cal.engine.eras.map((e) => ({ id: e.id, name: e.name, abbr: e.abbr })),
          }
        : null,
      mainTable: main
        ? {
            tableId: main.table.id,
            rows: main.rows.map((r) => ({
              id: r.id,
              age: r.age,
              count: r.countText,
              table: r.table?.documentId ?? null,
              timeline: r.timeline?.documentId ?? null,
            })),
          }
        : null,
      found,
      style,
      proposed:
        complete && cal
          ? storedFrom({
              ...DEFAULT_CHRONOLOGY,
              ...c,
              resourceId,
              calendarId: cal.engine.id,
              mainDocumentId: f.main.id,
              ages: found.map(({ era: _e, rows: _r, count: _c, problems: _p, partsFound: _f, ...a }) => a),
              style: style ? style.proposed : c.style,
              confirmed: false,
              confirmedAt: null,
            })
          : null,
    };
  };

  // ------------------------------------------------------------------------------------------ confirmation

  const readiness = (projectId: string): Readiness => {
    const c = config(projectId);
    const how = 'The owner reads and confirms the chronology on the dashboard (Chronology page).';
    if (c.problem) return { ok: false, code: 'CHRONOLOGY_NOT_CONFIGURED', message: `${c.problem} ${how}` };
    if (!c.confirmed || !c.resourceId || !c.mainDocumentId || !c.calendarId || c.ages.length === 0)
      return {
        ok: false,
        code: 'CHRONOLOGY_NOT_CONFIGURED',
        message: `The chronology is not confirmed yet; the chronology tools refuse until it is. ${how}`,
      };
    const res = node(projectId, c.resourceId);
    if (!res)
      return {
        ok: false,
        code: 'CHRONOLOGY_CHANGED',
        message: `The confirmed chronology resource (${c.resourceId}) is no longer in the repository tree. ${how}`,
      };
    const docs = new Map(docsOf(res).map((x) => [x.id, x]));
    // v3 F15 (ADR 0090): every part's table document by its name (`<Age> - Table (<range>)`). The first part may still
    // carry the age's plain name (a split renames it last).
    const want: [string, string[], string][] = [[c.mainDocumentId, [c.names.mainDocument], 'page']];
    // A split renames its source last: until then (running or stopped) any table name of the age is accepted.
    const open = splits.ages(projectId);
    const lenient = new Set<string>();
    for (const a of c.ages) {
      if (open.has(a.name))
        for (const p of partsOf(a)) lenient.add(`${p.tableDocumentId}\u0000${nameKey(a.name)}`);
      partsOf(a).forEach((p, i) => {
        const name = partTableName(c, a.name, p);
        const plain = `${a.name}${c.names.tableSuffix}`;
        want.push([p.tableDocumentId, i === 0 && name !== plain ? [name, plain] : [name], 'page']);
      });
      want.push([a.timelineDocumentId, [`${a.name}${c.names.timelineSuffix}`], 'time']);
    }
    for (const [id, names, type] of want) {
      const name = names[0]!;
      const x = docs.get(id);
      if (!x)
        return {
          ok: false,
          code: 'CHRONOLOGY_CHANGED',
          message: `The confirmed document “${name}” (${id}) is no longer on the chronology. ${how}`,
        };
      const ofAge = readTableName(x.name, c.names.tableSuffix);
      const allowed = ofAge !== null && lenient.has(`${id}\u0000${nameKey(ofAge.age)}`);
      if ((!allowed && !names.some((n) => nameKey(x.name) === nameKey(n))) || x.type !== type)
        return {
          ok: false,
          code: 'CHRONOLOGY_CHANGED',
          message: `The confirmed document ${id} is now “${x.name}” (${x.type ?? 'blank'}), not “${name}”. ${how}`,
        };
    }
    return { ok: true, config: c, resource: res };
  };

  const update: Chronology['update'] = (actor, projectId, settings, o = {}) => {
    const before = d.settings(projectId)?.chronology ?? null;
    if (settings === null) {
      d.setSetting(projectId, 'chronology', null);
      d.audit(actor, 'project.set_chronology', projectId, before, null);
      return config(projectId);
    }
    const parsed = chronologySchema.safeParse(settings);
    if (!parsed.success)
      throw new ChronologyError(
        'INVALID_SETTINGS',
        `The chronology settings are not valid: ${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}.`,
      );
    const s = parsed.data;
    const next: StoredChronology = { ...s, confirmed: true, confirmedAt: d.now() };
    const stored = before;
    const was = config(projectId);
    const moves: TableMove[] = [];
    d.db.transaction(() => {
      d.setSetting(projectId, 'chronology', next);
      const ready = readiness(projectId);
      if (!ready.ok) {
        d.setSetting(projectId, 'chronology', stored);
        throw new ChronologyError(ready.code, ready.message);
      }
      const ages = new Set<string>();
      for (const a of s.ages ?? []) {
        if (ages.has(nameKey(a.name))) {
          d.setSetting(projectId, 'chronology', stored);
          throw new ChronologyError('INVALID_SETTINGS', `The age “${a.name}” is listed twice.`);
        }
        ages.add(nameKey(a.name));
      }
      // v3 F14 (ADR 0084, E1): an age whose table document changed (a copied or replaced table): its links and
      // table-only marks follow it, for every row id the new document holds, in this same transaction.
      // v3 F15 (ADR 0090): per part. A table document no longer among the age's parts hands its records to the new
      // documents that hold their rows (a part replaced, or the owner confirming a split made by hand).
      for (const a of (s.ages ?? []).map((x) => normaliseAge(x))) {
        const old = was.ages.find((x) => nameKey(x.name) === nameKey(a.name));
        if (!old) continue;
        const now = new Set(tableDocumentIds(a));
        const then = new Set(tableDocumentIds(old));
        const gone = [...then].filter((x) => !now.has(x));
        const added = [...now].filter((x) => !then.has(x));
        if (gone.length === 0 || added.length === 0) continue;
        for (const from of gone) {
          const read = added.filter((x) => o.rowIds?.has(x));
          if (read.length === 0) {
            moves.push({
              age: a.name,
              from,
              to: added[0]!,
              links: 0,
              tableOnly: 0,
              noRow: 0,
              kept: 0,
              unread: true,
            });
            continue;
          }
          for (const [i, to] of read.entries()) {
            const m = store.moveToDocument(projectId, from, to, o.rowIds!.get(to)!);
            // Only the last pass's rows held by no new document are left behind.
            moves.push({ age: a.name, from, to, ...m, noRow: i === read.length - 1 ? m.noRow : 0 });
          }
        }
      }
    })();
    d.audit(actor, 'project.set_chronology', projectId, before, next);
    if (moves.length > 0) {
      d.audit(actor, 'chronology.records_moved', projectId, null, { moves });
      o.moved?.(moves);
    }
    return config(projectId);
  };

  const tableRowIds: Chronology['tableRowIds'] = async (projectId, documentIds) => {
    const c = config(projectId);
    const read = reader(projectId, 'P1', { n: 0 });
    const out = new Map<string, ReadonlySet<string> | null>();
    for (const id of documentIds) {
      const b = (await read('getDocumentBlocks', {
        path: { resourceId: c.resourceId ?? '', documentId: id },
      })) as { blocks?: unknown[] } | undefined;
      if (!b || !Array.isArray(b.blocks)) {
        out.set(id, null);
        continue;
      }
      const ids = new Set<string>();
      const walk = (v: unknown, depth: number) => {
        if (depth > 64 || v === null || typeof v !== 'object') return;
        if (Array.isArray(v)) {
          for (const x of v) walk(x, depth + 1);
          return;
        }
        const o = v as Obj;
        if (o.kind === 'tableRow' && typeof o.id === 'string') ids.add(o.id);
        if (Array.isArray(o.children)) walk(o.children, depth + 1);
      };
      walk(b.blocks, 0);
      out.set(id, ids);
    }
    return out;
  };

  // v3 F14 (ADR 0084, E3): "This is row N's event".
  const STOP = new Set([
    'the',
    'and',
    'of',
    'in',
    'on',
    'at',
    'to',
    'a',
    'an',
    'is',
    'are',
    'by',
    'for',
    'with',
    'from',
    'its',
    'his',
    'her',
    'their',
  ]);
  const wordsOfText = (s: string) =>
    new Set(
      s
        .normalize('NFKC')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)),
    );
  const eventRowCandidates: Chronology['eventRowCandidates'] = async (projectId, o) => {
    const age = ageNamed(projectId, o.age);
    const c = config(projectId);
    const read = reader(projectId, 'P1', { n: 0 });
    const cal = calendar(projectId);
    if (!cal)
      throw new ChronologyError(
        'CALENDAR_NOT_FOUND',
        'The chronology’s calendar is not kept yet: run the check once.',
      );
    const ev = (await read('getEvent', {
      path: { resourceId: c.resourceId!, documentId: age.timelineDocumentId, eventId: o.eventId },
    })) as Obj | undefined;
    if (!ev)
      throw new ChronologyError('EVENT_NOT_FOUND', `The ${age.name} timeline has no event ${o.eventId}.`);
    // v3 F15 (ADR 0090): every part's rows.
    const all = await readAgeParts({
      read,
      resourceId: c.resourceId!,
      age,
      parser: cal.parser,
      style: c.style.date,
      columns: c.columns,
    });
    const bad = all.parts.find((p) => p.problem);
    if (bad) throw new ChronologyError('CHRONOLOGY_CHANGED', bad.problem!);
    const t = { rows: all.rows };
    const name = typeof ev.name === 'string' ? ev.name : '';
    const start = typeof ev.start === 'number' ? ev.start : NaN;
    const evWords = wordsOfText(name);
    const cut = name
      .replace(/(\.\.\.|…)\s*$/u, '')
      .trim()
      .toLowerCase();
    const linked = new Set(
      tableDocumentIds(age).flatMap((doc) => store.links(projectId, doc).map((l) => rowKey(doc, l.rowId))),
    );
    const day = cal.engine.minutesPerDay;
    const candidates: EventRowCandidate[] = t.rows
      .filter((r) => r.id !== null)
      .map((r) => {
        const shared = [...wordsOfText(r.description)].filter((w) => evWords.has(w));
        const prefix = cut.length > 0 && r.description.trim().toLowerCase().startsWith(cut);
        const days =
          r.eventDate && Number.isFinite(start)
            ? Math.round(Math.abs(r.eventDate.start - start) / day)
            : null;
        const part = partOfDocument(age, rowDocument(age, r))?.part ?? null;
        return {
          rowId: r.id!,
          index: r.index,
          date: r.dateText,
          description: r.description,
          days,
          sharedWords: shared,
          namePrefix: prefix,
          linked: linked.has(rowKey(rowDocument(age, r), r.id!)),
          ...(part?.range ? { tableDocumentId: part.tableDocumentId, part: part.range } : {}),
        };
      })
      .filter((x) => x.namePrefix || x.sharedWords.length > 0 || (x.days !== null && x.days <= 366))
      .sort(
        (a, b) =>
          Number(b.namePrefix) - Number(a.namePrefix) ||
          b.sharedWords.length - a.sharedWords.length ||
          (a.days ?? Infinity) - (b.days ?? Infinity) ||
          (a.part ?? '').localeCompare(b.part ?? '') ||
          a.index - b.index,
      )
      .slice(0, 10);
    return { event: { id: o.eventId, name, start, formattedStart: ev.formattedStart ?? null }, candidates };
  };

  const linkEventToRow: Chronology['linkEventToRow'] = async (actor, projectId, o) => {
    if (actor !== 'owner')
      throw new ChronologyError('NOT_OWNER', 'Only the owner pairs an event with a row.');
    const age = ageNamed(projectId, o.age);
    const { event, candidates } = await eventRowCandidates(projectId, { age: o.age, eventId: o.eventId });
    // v3 F15 (ADR 0090): the row is in one of the age's parts (the one named, else the one holding it).
    const docs = o.tableDocumentId ? [o.tableDocumentId] : tableDocumentIds(age);
    if (o.tableDocumentId && !tableDocumentIds(age).includes(o.tableDocumentId))
      throw new ChronologyError(
        'ROW_NOT_FOUND',
        `${o.tableDocumentId} is not one of the ${age.name} tables.`,
      );
    const all = await tableRowIds(projectId, docs);
    const doc = docs.find((x) => all.get(x)?.has(o.rowId));
    if (!doc) throw new ChronologyError('ROW_NOT_FOUND', `The ${age.name} table has no row ${o.rowId}.`);
    const before = store.links(projectId, doc).find((l) => l.rowId === o.rowId) ?? null;
    store.link(projectId, {
      age: age.name,
      tableDocumentId: doc,
      rowId: o.rowId,
      timelineDocumentId: age.timelineDocumentId,
      eventId: o.eventId,
    });
    d.audit(
      actor,
      'chronology.link_event',
      projectId,
      before ? { rowId: before.rowId, eventId: before.eventId } : null,
      {
        age: age.name,
        rowId: o.rowId,
        eventId: o.eventId,
        event: String(event.name).slice(0, 120),
        candidate: candidates.some((c) => c.rowId === o.rowId),
      },
    );
  };

  const resolve = (actor: string, projectId: string, recordId: number) => {
    const rec = store.get(projectId, recordId);
    if (!rec) throw new ChronologyError('NOT_FOUND', `No chronology change ${recordId}.`);
    if (rec.state !== 'incomplete')
      throw new ChronologyError('NOT_INCOMPLETE', `Change ${recordId} is ${rec.state}.`);
    store.resolve(projectId, recordId, actor);
    d.audit(
      actor,
      'chronology.resolve',
      projectId,
      { recordId, state: rec.state },
      { recordId, state: 'resolved' },
    );
  };

  // ------------------------------------------------------------------------------------------ the record

  const recordHandler = (job: JobView, _step: StepView, params: OpParams): unknown => {
    const body = (params.body ?? {}) as { action?: unknown; record?: unknown };
    if (body.action === 'begin') {
      const r = (body.record ?? {}) as {
        tool?: ChronologyTool;
        requestKey?: string;
        ages?: string[];
        summary?: string;
        target?: ChronologyTarget;
        resumeOf?: number;
        detail?: Obj;
      };
      if (!r.tool || !r.requestKey || !r.target)
        throw new ChronologyError(
          'INVALID_RECORD',
          'The chronology record of this job is not valid; nothing was written.',
        );
      // The counts the job's own check found inside the lock (before and after), for resuming.
      const steps = d.engine.stepResults(job.projectId, job.id) ?? [];
      let counts: Record<string, { before: number; after: number }> = {};
      for (const s of steps) {
        const observed = (
          s.value as {
            observed?: Record<string, { counts?: Record<string, { before: number; after: number }> }>;
          } | null
        )?.observed;
        for (const o of Object.values(observed ?? {})) if (o?.counts) counts = { ...counts, ...o.counts };
      }
      const origin = job.origin as { approval?: { proposalId?: unknown } };
      const rec = store.begin(job.projectId, {
        tool: r.tool,
        requestKey: r.requestKey,
        ages: r.ages ?? [],
        summary: r.summary ?? r.tool,
        target: r.target,
        observed: { counts },
        principalId: job.principalId,
        approver: job.approvedBy ?? null,
        jobId: job.id,
        proposalId: typeof origin.approval?.proposalId === 'string' ? origin.approval.proposalId : null,
        ...(typeof r.resumeOf === 'number' ? { resumeOf: r.resumeOf } : {}),
        ...(r.detail ? { detail: r.detail } : {}),
      });
      return { recordId: rec.id, state: rec.state };
    }
    if (body.action === 'complete') {
      const rec = store.byJob(job.projectId, job.id);
      if (!rec) throw new ChronologyError('NO_RECORD', 'This job wrote no chronology record to complete.');
      const steps = d.engine.stepResults(job.projectId, job.id) ?? [];
      const verification = steps
        .map((s) => (s.value as { verification?: { status?: unknown } } | null)?.verification)
        .find((v) => v !== undefined);
      if (rec.target.unlink)
        store.unlink(
          job.projectId,
          rec.target.unlink.tableDocumentId,
          rec.target.unlink.rowId,
          rec.target.unlink.eventId,
        );
      if (rec.target.link) store.link(job.projectId, rec.target.link);
      const done = store.complete(job.projectId, rec.id, {
        ...(verification
          ? { verified: verification.status === 'verified', verification: verification.status }
          : {}),
      });
      return { recordId: rec.id, state: done?.state ?? 'complete' };
    }
    throw new ChronologyError('INVALID_RECORD', 'A bridge.record step is begin or complete.');
  };

  // ------------------------------------------------------------------------------------------ the check

  const check: Chronology['check'] = async (projectId, trigger, priority = 'P3', o = {}) => {
    const ready = readiness(projectId);
    if (!ready.ok) return { skipped: true, changed: false, summary: `Skipped: ${ready.message}` };
    if (store.runningCheck(projectId)) store.closeStaleChecks(projectId);
    const run = store.startCheck(projectId, trigger);
    const counter = { n: 0 };
    // R4 A1-02: the caller's signal (the check after an edit: the background runner's) ends its waits at once.
    const read = reader(projectId, priority, counter, o.signal ? { signal: o.signal } : {});
    const stop = o.signal ? AbortSignal.any([stopper.signal, o.signal]) : stopper.signal;
    const paced: CheckReader = async (op, params) => {
      // Agents' work first: wait while P1 or P2 work is queued for the project.
      if (priority === 'P3')
        for (let i = 0; i < 240 && d.busy?.(projectId) && !stop.aborted; i++) await sleep(250, stop);
      return read(op, params);
    };
    try {
      const list = (await paced('listCalendars', {})) as { data?: Obj[] } | undefined;
      const def = (list?.data ?? []).find((x) => x.id === ready.config.calendarId);
      if (!def)
        throw new ChronologyError(
          'CALENDAR_NOT_FOUND',
          `The calendar ${ready.config.calendarId} was not found.`,
        );
      const cal = remember(projectId, def);
      const report = await runCheck({
        projectId,
        config: ready.config,
        calendar: cal,
        read: paced,
        links: store.links(projectId),
        tableOnly: store.tableOnly(projectId),
        // v3 F15 (ADR 0090): the size findings, and the ages a split is working on (left alone until it ends).
        sizes: sizes(),
        splitting: splits.ages(projectId),
      });
      const done = store.finishCheck(projectId, run.id, {
        state: 'succeeded',
        requests: counter.n,
        summary: report.summary,
        findings: report.findings,
        ages: report.ages,
      });
      return { summary: done?.summary ?? report.summary, changed: report.findings.length > 0 };
    } catch (e) {
      store.finishCheck(projectId, run.id, {
        state: 'failed',
        requests: counter.n,
        summary: 'The check stopped.',
        findings: [],
        ages: [],
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  };

  // ------------------------------------------------------------------------------------------ propose a fix

  /**
   * v3 F10 (ADR 0078): one fix planned from a live read, as "Propose a fix" and the automation both use it. The guard
   * names why a repair is never applied directly (only ever proposed): a sync that changes the event's shape (the
   * owner's approval is the confirmation), a row whose date is qualified (read by its anchor), a row whose table-only
   * mark has lapsed (its cells changed since the owner marked it).
   */
  type Planned =
    | { readonly nothing: string }
    | {
        readonly nothing?: undefined;
        readonly tool: ChronologyTool;
        readonly config: ChronologyConfig;
        readonly age: AgeConfig;
        readonly page: { readonly id: string; readonly name: string };
        readonly plan: CapturePlan;
        readonly audit: Obj;
        readonly shapeChange: string | null;
        readonly guard: { readonly code: string; readonly reason: string } | null;
      };

  const planFix = async (
    projectId: string,
    fix: ChronologyFix,
    priority: PriorityClass,
    o: { readonly rethrowBudget?: boolean } = {},
  ): Promise<Planned> => {
    const ready = readiness(projectId);
    if (!ready.ok) throw new ChronologyError(ready.code, ready.message);
    const c = ready.config;
    const age = c.ages.find((a) => nameKey(a.name) === nameKey(fix.age));
    if (!age) throw new ChronologyError('AGE_NOT_FOUND', `No age of the chronology is named “${fix.age}”.`);
    if (splits.ages(projectId).has(age.name))
      throw new ChronologyError(
        'CHRONOLOGY_SPLITTING',
        `The ${age.name} table is being split into parts; its repairs wait until the split has finished. Nothing was proposed.`,
      );
    const open = store
      .incomplete(projectId)
      .filter((r) => r.ages.some((a) => nameKey(a) === nameKey(age.name)));
    // v3 F15.2: a relabel that stopped part-way has nothing to finish: what it left is read from the Main table again, and
    // the links already labelled are skipped. A new relabel of the age supersedes it (below) instead of waiting for the
    // owner to mark it resolved.
    const superseded = fix.kind === 'label' ? open.filter((r) => r.tool === LABEL_FIX_TOOL) : [];
    const stopped = open.find((r) => !superseded.includes(r));
    if (stopped)
      throw new ChronologyError(
        'CHRONOLOGY_INCOMPLETE',
        `A chronology change of ${stopped.ages.join(' and ')} stopped part-way (change ${stopped.id}: ${stopped.summary}). Finish it (repeat the same request) or mark it resolved first. Nothing was proposed.`,
        { recordId: stopped.id },
      );
    const read = reader(projectId, priority, { n: 0 }, o);
    const list = (await read('listCalendars', {})) as { data?: Obj[] } | undefined;
    const def = (list?.data ?? []).find((x) => x.id === c.calendarId);
    if (!def)
      throw new ChronologyError('CALENDAR_NOT_FOUND', `The calendar ${String(c.calendarId)} was not found.`);
    const cal = remember(projectId, def);
    const page = { id: c.resourceId!, name: ready.resource.rawName };
    const common = { config: c, age, page, shapeChange: null, guard: null };
    // v3 F15 (ADR 0090): the part a fix writes, named by its table document (one of the age's).
    const partNamed = (doc: string | undefined): AgeConfig => {
      if (!doc) return partView(age, partsOf(age)[0]!);
      const hit = partOfDocument(age, doc);
      if (!hit)
        throw new ChronologyError('PART_NOT_FOUND', `${doc} is not one of the ${age.name} tables.`, {
          tableDocumentId: doc,
        });
      return partView(age, hit.part);
    };
    // The part holding a row (one read a part; none for an age never split).
    const partWithRow = async (rowId: string): Promise<AgeConfig> => {
      if (!isSplit(age)) return age;
      const ids = await tableRowIds(projectId, tableDocumentIds(age));
      const doc = tableDocumentIds(age).find((x) => ids.get(x)?.has(rowId));
      return partNamed(doc);
    };
    if (fix.kind === 'part') {
      const plan = await planPartMove({
        config: c,
        calendar: cal,
        read,
        age,
        rowId: fix.rowId,
        links: store.links(projectId),
        tableOnly: store.tableOnly(projectId),
      });
      if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
      if (plan.action === 'nothing')
        return { nothing: `${plan.summary}: nothing to fix, and nothing was proposed.` };
      return { ...common, age: plan.age, tool: PART_FIX_TOOL, plan, audit: { kind: 'part', ...plan.head } };
    }
    if (fix.kind === 'label') {
      const plan = await planLabelFix({ config: c, read, age });
      if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
      for (const r of superseded) {
        store.resolve(projectId, r.id, 'superseded by a new relabel');
        d.audit(
          'system',
          'chronology.resolve',
          projectId,
          { recordId: r.id, state: r.state },
          { recordId: r.id, state: 'resolved', supersededBy: 'chronology_label_fix' },
        );
      }
      if (plan.action === 'nothing')
        return { nothing: `${plan.summary}: nothing to fix, and nothing was proposed.` };
      return { ...common, tool: LABEL_FIX_TOOL, plan, audit: { kind: 'label', ...plan.head } };
    }
    if (fix.kind === 'tabs') {
      const plan = await planTabFix({ config: c, read, age });
      if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
      if (plan.action === 'nothing')
        return { nothing: `${plan.summary}: nothing to fix, and nothing was proposed.` };
      return { ...common, tool: TAB_FIX_TOOL, plan, audit: { kind: 'tabs', ...plan.head } };
    }
    if (fix.kind === 'count') {
      const view = partNamed(fix.tableDocumentId);
      const plan = await planCountFix({ config: c, calendar: cal, read, age: view });
      if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
      if (plan.action === 'nothing')
        return {
          nothing: `The ${partMainLabel(age.name, viewPart(view))} count on the Main table already matches its table (${plan.main.text.trim()}; table rows ${plan.rows}): nothing to fix, and nothing was proposed.`,
        };
      return {
        ...common,
        age: view,
        tool: COUNT_FIX_TOOL,
        plan,
        audit: { kind: 'count', from: plan.main.value, to: plan.rows, events: plan.events },
      };
    }
    if (fix.kind === 'orphan') {
      // v2 E6 (ADR 0048): an event without a row, deleted (only the event; no row, no count change).
      const plan = await planOrphanDelete({
        config: c,
        calendar: cal,
        read,
        links: store.links(projectId),
        tableOnly: store.tableOnly(projectId),
        ref: { eventId: fix.eventId, age: age.name },
      });
      if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
      return {
        ...common,
        tool: ORPHAN_TOOL,
        plan,
        audit: { kind: 'orphan', eventId: fix.eventId, nearest: plan.nearest.map((n) => n.rowId) },
      };
    }
    if (fix.kind === 'kcy' || fix.kind === 'style' || fix.kind === 'uri' || fix.kind === 'order') {
      // v3 F10 (ADR 0078, C2): the four deterministic repairs. v3 F15 (ADR 0090): each on the part it writes.
      const orderPlan = async () => {
        if (fix.kind !== 'order') throw new Error('unreachable');
        const views = fix.tableDocumentId
          ? [partNamed(fix.tableDocumentId)]
          : partsOf(age).map((p) => partView(age, p));
        let last: Awaited<ReturnType<typeof planOrderFix>> | null = null;
        for (const view of views) {
          last = await planOrderFix({ config: c, calendar: cal, read, age: view, pageName: page.name });
          if (!last.ok || last.action !== 'nothing') return last;
        }
        return last!;
      };
      const plan =
        fix.kind === 'kcy'
          ? await planKcyFix({
              config: c,
              calendar: cal,
              read,
              age: await partWithRow(fix.rowId),
              rowId: fix.rowId,
              pageName: page.name,
            })
          : fix.kind === 'style'
            ? await planStyleFix({
                config: c,
                calendar: cal,
                read,
                age: await partWithRow(fix.rowId),
                rowId: fix.rowId,
                pageName: page.name,
              })
            : fix.kind === 'uri'
              ? await planUriFix({
                  config: c,
                  calendar: cal,
                  read,
                  age,
                  eventId: fix.eventId,
                  pageName: page.name,
                  links: store.links(projectId),
                })
              : await orderPlan();
      if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
      if (plan.action === 'nothing')
        return { nothing: `${plan.summary}: nothing to fix, and nothing was proposed.` };
      return {
        ...common,
        age: plan.age,
        tool: plan.tool,
        plan,
        audit: { kind: fix.kind, ...plan.head },
      };
    }
    const tableOnly = store.tableOnly(projectId);
    const plan = await planSync({
      config: c,
      calendar: cal,
      read,
      links: store.links(projectId),
      tableOnly,
      ref: {
        rowId: fix.rowId,
        age: age.name,
        ...(fix.eventId !== undefined ? { eventId: fix.eventId } : {}),
        ...(fix.createNew === true ? { createNew: true } : {}),
      },
    });
    if (!plan.ok) throw new ChronologyError(plan.code, plan.message, plan.details);
    if (plan.action === 'nothing')
      return { nothing: 'The row and its timeline event already agree; nothing was proposed.' };
    const lapsed = tableOnly.find(
      (m) => m.tableDocumentId === plan.age.tableDocumentId && m.rowId === fix.rowId,
    );
    const guard = plan.shapeChange
      ? {
          code: 'SHAPE_CHANGE',
          reason: `the fix changes the event's shape (${plan.shapeChange}): your approval confirms it`,
        }
      : plan.row.reading
        ? {
            code: 'QUALIFIED_DATE',
            reason: `the row's date “${plan.row.dateText}” is qualified (its event takes the date's anchor)`,
          }
        : lapsed
          ? {
              code: 'TABLE_ONLY_LAPSED',
              reason: `you marked this row table-only, and its cells have changed since (it was “${lapsed.texts.date}”)`,
            }
          : null;
    return {
      ...common,
      age: plan.age,
      tool: SYNC_TOOL,
      plan,
      shapeChange: plan.shapeChange,
      guard,
      audit: {
        rowId: fix.rowId,
        action: plan.action,
        ...(fix.eventId !== undefined ? { eventId: fix.eventId, chosen: true } : {}),
        ...(plan.passedOver.length > 0
          ? { createNew: true, passedOver: plan.passedOver.map((p) => p.eventId) }
          : {}),
        ...(plan.shapeChange ? { shapeChange: plan.shapeChange, confirmed: true } : {}),
      },
    };
  };

  const proposeFix: Chronology['proposeFix'] = async (actor, projectId, fix, opts) => {
    const p = await planFix(projectId, fix, 'P1');
    if (p.nothing !== undefined) return { status: 'nothing_to_do', message: p.nothing };
    // v2 E6 (ADR 0048): a repair that turns a range into a single date (or the reverse) is never one click.
    if (
      p.shapeChange &&
      (fix.kind ?? 'sync') === 'sync' &&
      (fix as { confirmShapeChange?: boolean }).confirmShapeChange !== true
    ) {
      const plan = p.plan as Extract<Awaited<ReturnType<typeof planSync>>, { ok: true }>;
      throw new ChronologyError(
        'SHAPE_CHANGE_UNCONFIRMED',
        `This fix would change the ${p.age.name} event “${plan.event?.name.slice(0, 80) ?? ''}”: ${plan.shapeChange} (the row says “${plan.row.dateText}”). Check that the row and the event are the same chronology event, then confirm the change. Nothing was proposed.`,
        { shapeChange: plan.shapeChange, rowId: plan.row.id, eventId: plan.event?.id ?? null },
      );
    }
    if (opts?.ownerConfirmed === true) {
      const r = await capture(actor, projectId, {
        ...p,
        proposed: false,
        origin: {
          kind: 'ui',
          client: 'owner',
          tool: 'chronology_apply_fix',
          principal: SYSTEM_PRINCIPAL,
          ownerConfirmed: true,
        },
      });
      if (r.status !== 'job_submitted')
        throw new ChronologyError('NOT_SUBMITTED', 'The fix did not run; nothing was done.');
      return r;
    }
    const r = await capture(actor, projectId, { ...p, proposed: true });
    if (r.status !== 'proposal_captured')
      throw new ChronologyError('NOT_PROPOSED', 'The fix was not captured as a proposal; nothing was done.');
    return r;
  };

  const repair: Chronology['repair'] = async (actor, projectId, fix, o) => {
    // R4 A1-02 (ADR 0068 amendment 4): a budget refusal is the automation's to pace (thrown at once, never slept here).
    const p = await planFix(projectId, fix, 'P3', { rethrowBudget: true });
    if (p.nothing !== undefined) return { status: 'nothing_to_do', message: p.nothing };
    const proposed = o.mode === 'propose' || p.guard !== null;
    const r = await capture(actor, projectId, {
      ...p,
      proposed,
      origin: o.origin,
      priority: 'P3',
      ...(p.guard ? { note: `Proposed, not applied: ${p.guard.reason}.` } : {}),
    });
    return { ...r, guard: p.guard };
  };

  // ------------------------------------------------------------------------------------------ table-only marks

  const ageNamed = (projectId: string, name: string): AgeConfig => {
    const ready = readiness(projectId);
    if (!ready.ok) throw new ChronologyError(ready.code, ready.message);
    const age = ready.config.ages.find((a) => nameKey(a.name) === nameKey(name));
    if (!age) throw new ChronologyError('AGE_NOT_FOUND', `No age of the chronology is named “${name}”.`);
    return age;
  };

  const markTableOnly: Chronology['markTableOnly'] = async (actor, projectId, o) => {
    const age = ageNamed(projectId, o.age);
    const c = config(projectId);
    const read = reader(projectId, 'P1', { n: 0 });
    const list = (await read('listCalendars', {})) as { data?: Obj[] } | undefined;
    const def = (list?.data ?? []).find((x) => x.id === c.calendarId);
    if (!def)
      throw new ChronologyError('CALENDAR_NOT_FOUND', `The calendar ${String(c.calendarId)} was not found.`);
    const cal = remember(projectId, def);
    const b = (await read('getDocumentBlocks', {
      path: { resourceId: c.resourceId!, documentId: age.tableDocumentId },
    })) as { blocks?: unknown[] } | undefined;
    const t = readAgeTable(b?.blocks ?? [], cal.parser, c.style.date, c.columns);
    const row = t?.rows.find((r) => r.id === o.rowId);
    if (!row) throw new ChronologyError('ROW_NOT_FOUND', `The ${age.name} table has no row ${o.rowId}.`);
    const before = store.tableOnlyMark(projectId, age.tableDocumentId, o.rowId);
    const reason = o.reason?.trim() ? o.reason.trim().slice(0, 500) : null;
    const mark = store.markTableOnly(projectId, {
      tableDocumentId: age.tableDocumentId,
      rowId: o.rowId,
      age: age.name,
      texts: { description: row.description, date: row.dateText, kcy: row.kcyText },
      reason,
      by: actor,
    });
    d.audit(
      actor,
      'chronology.table_only',
      projectId,
      before ? { age: age.name, rowId: o.rowId, tableOnly: true, date: before.texts.date } : null,
      { age: age.name, rowId: o.rowId, tableOnly: true, date: row.dateText, reason },
    );
    return mark;
  };

  const unmarkTableOnly: Chronology['unmarkTableOnly'] = (actor, projectId, o) => {
    const age = ageNamed(projectId, o.age);
    const before = store.unmarkTableOnly(projectId, age.tableDocumentId, o.rowId);
    if (!before)
      throw new ChronologyError('NOT_FOUND', `The ${age.name} row ${o.rowId} is not marked table-only.`);
    d.audit(
      actor,
      'chronology.table_only',
      projectId,
      { age: age.name, rowId: o.rowId, tableOnly: true, date: before.texts.date, reason: before.reason },
      { age: age.name, rowId: o.rowId, tableOnly: false },
    );
  };

  /**
   * One planned chronology change captured as ONE proposal, whatever the caller (`forceProposal`; the policy gate and
   * the write guard still run, a deny still denies), proposed by the dashboard. Nothing is written until the owner
   * approves it; approving runs the ordinary chronology job (src/chronology/plan.ts). Audited `chronology.propose_fix`.
   */
  const capture = async (
    actor: string,
    projectId: string,
    o: {
      readonly tool: ChronologyTool;
      readonly config: ChronologyConfig;
      readonly age: AgeConfig;
      readonly page: { readonly id: string; readonly name: string };
      readonly plan: CapturePlan;
      readonly audit: Obj;
      /** True: ONE proposal whatever the caller (`forceProposal`). False (v3 F10, the automation's Apply): a job. */
      readonly proposed: boolean;
      /** v3 F10: the automation's origin (default: the owner's dashboard). */
      readonly origin?: JobOrigin;
      readonly priority?: PriorityClass;
      /** v3 F10: why a repair the owner set to Apply was proposed (shown in the proposal's summary). */
      readonly note?: string;
    },
  ): Promise<
    | { status: 'proposal_captured'; proposalId: string; summary: string | null }
    | { status: 'job_submitted'; jobId: string; summary: string | null }
  > => {
    const { plan, page, tool } = o;
    const built = buildJob({
      tool,
      config: o.config,
      target: plan.target,
      writes: plan.writes,
      ctx: plan.ctx,
      record: { requestKey: plan.requestKey, ages: [o.age.name], summary: plan.summary },
      // The count fix sets a count: a Main document changed since the proposal conflicts at approval, as usual.
      ...(tool === COUNT_FIX_TOOL ? { captureMainVersion: true } : {}),
    });
    const parts = built.labels.filter((l) => !['check', 'record', 'verify', 'record complete'].includes(l));
    // v3 F10 (ADR 0078): the before and after text per cell or row (F7.1a's display), where the plan gives them.
    const textChanges = 'textChanges' in plan && Array.isArray(plan.textChanges) ? plan.textChanges : [];
    const summary = o.note ? `${plan.summary}. ${o.note}` : plan.summary;
    const r = await d.engine.submit({
      kind: 'batch_ops',
      project: projectId,
      steps: built.steps,
      onError: 'stop',
      priority: o.priority ?? 'P1',
      origin: o.origin ?? { kind: 'ui', client: 'owner', tool: 'chronology_propose_fix' },
      title: summary.slice(0, 300),
      holdDocuments: built.holdDocuments,
      internal: true,
      ...(o.proposed ? { forceProposal: true } : {}),
      proposal: {
        operation: {
          tool,
          page,
          before: plan.markdown.before,
          after: plan.markdown.after,
          chronology: plan.head,
          ...(textChanges.length > 0 ? { textChanges } : {}),
        },
        operations: [
          {
            tool,
            page,
            pageParts: parts,
            summaryLabel: summary,
            chronology: plan.head,
            ...(textChanges.length > 0 ? { textChanges } : {}),
          },
        ],
        summary,
      },
    });
    if ('proposalId' in r && typeof r.proposalId === 'string') {
      d.audit(actor, 'chronology.propose_fix', projectId, null, {
        age: o.age.name,
        ...o.audit,
        proposalId: r.proposalId,
      });
      return { status: 'proposal_captured', proposalId: r.proposalId, summary: r.summary ?? null };
    }
    if (!o.proposed && 'jobId' in r && typeof r.jobId === 'string') {
      d.audit(actor, 'chronology.repair', projectId, null, { age: o.age.name, ...o.audit, jobId: r.jobId });
      return { status: 'job_submitted', jobId: r.jobId, summary };
    }
    throw new ChronologyError('NOT_PROPOSED', 'The fix was not captured as a proposal; nothing was done.');
  };

  // ------------------------------------------------------------------------------------------ v3 F15: splits

  const sizes = () => d.sizes?.() ?? DEFAULT_TABLE_SIZES;
  const splits = new SplitStore(d.db, d.now);
  const splitHooks: SplitHooks = {};
  const running = new Map<string, Promise<SplitRecord>>();

  const splitPart = (c: ChronologyConfig, ageName: string, doc?: string) => {
    const age = c.ages.find((a) => nameKey(a.name) === nameKey(ageName));
    if (!age) throw new ChronologyError('AGE_NOT_FOUND', `No age of the chronology is named “${ageName}”.`);
    const ps = partsOf(age);
    const part = doc ? ps.find((p) => p.tableDocumentId === doc) : undefined;
    if (doc && !part)
      throw new ChronologyError('PART_NOT_FOUND', `${doc} is not one of the ${age.name} tables.`);
    return { age, part };
  };

  const planSplitFor = async (
    projectId: string,
    o: {
      readonly age: string;
      readonly tableDocumentId?: string;
      readonly cuts?: readonly (string | number)[];
    },
  ): Promise<SplitPlan> => {
    const ready = readiness(projectId);
    if (!ready.ok) throw new ChronologyError(ready.code, ready.message);
    const c = ready.config;
    const { age, part: named } = splitPart(c, o.age, o.tableDocumentId);
    const open = splits.open(projectId).find((r) => r.age === age.name);
    if (open)
      throw new ChronologyError(
        'SPLIT_IN_PROGRESS',
        `A split of ${age.name} is ${open.state} (split ${open.id}, at its ${open.phase} step): finish or cancel it first.`,
        { splitId: open.id },
      );
    const read = reader(projectId, 'P1', { n: 0 });
    const load = await loadCalendar(projectId, { read, priority: 'P1' });
    if (!load.ok) throw new ChronologyError(load.code, load.message);
    const cal = load.calendar;
    // The part to split: the one named, else the largest (one read each when the age has several).
    let part = named ?? partsOf(age)[0]!;
    let blocks: unknown = await read('getDocumentBlocks', {
      path: { resourceId: c.resourceId!, documentId: part.tableDocumentId },
    });
    if (!named && isSplit(age)) {
      let best = documentBytes((blocks as { blocks?: unknown[] } | undefined)?.blocks ?? []);
      for (const p of partsOf(age).slice(1)) {
        const b = await read('getDocumentBlocks', {
          path: { resourceId: c.resourceId!, documentId: p.tableDocumentId },
        });
        const n = documentBytes((b as { blocks?: unknown[] } | undefined)?.blocks ?? []);
        if (n > best) {
          best = n;
          part = p;
          blocks = b;
        }
      }
    }
    const linked = new Set(store.links(projectId, part.tableDocumentId).map((l) => l.rowId));
    const s = sizes();
    try {
      return planSplit({
        config: c,
        calendar: cal,
        age,
        part,
        read: blocks,
        sizes: { splitBytes: s.splitBytes, targetBytes: s.targetBytes, targetRows: s.targetRows },
        ...(o.cuts ? { cuts: o.cuts } : {}),
        pairedRows: linked,
      });
    } catch (e) {
      if (e instanceof SplitError) throw new ChronologyError(e.code, e.message, e.details);
      throw e;
    }
  };

  const splitDeps = (projectId: string, actor: string): SplitRunDeps => {
    const read = reader(projectId, 'P1', { n: 0 });
    const cal = calendar(projectId);
    if (!cal)
      throw new ChronologyError(
        'CALENDAR_NOT_FOUND',
        'The chronology’s calendar is not kept yet: run the check once.',
      );
    return {
      projectId,
      actor,
      read: (op, params) => read(op, params),
      write: async (o) => {
        const r = await d.engine.submit({
          kind: 'batch_ops',
          project: projectId,
          steps: o.steps,
          onError: 'stop',
          priority: 'P1',
          origin: {
            kind: 'ui',
            client: 'owner',
            tool: SPLIT_TOOL,
            principal: SYSTEM_PRINCIPAL,
            ownerConfirmed: true,
          },
          title: o.title.slice(0, 300),
          ...(o.holdDocuments.length > 0 ? { holdDocuments: [...o.holdDocuments].sort() } : {}),
          internal: true,
        });
        if (!('jobId' in r) || typeof r.jobId !== 'string')
          return { ok: false, jobId: null, message: 'the write was not submitted as a job' };
        let job = await d.engine.wait(projectId, r.jobId, 25_000);
        for (let i = 0; i < 240 && !['succeeded', 'failed', 'cancelled'].includes(job.status); i++)
          job = await d.engine.wait(projectId, r.jobId, 25_000);
        const steps = d.engine.stepResults(projectId, r.jobId) ?? [];
        if (job.status !== 'succeeded') {
          const err = steps.find((x) => x.error)?.error as { message?: unknown } | null | undefined;
          return {
            ok: false,
            jobId: r.jobId,
            message: `job ${r.jobId} ${job.status === 'failed' || job.status === 'cancelled' ? job.status : `is still ${job.status}`}${typeof err?.message === 'string' ? ` (${err.message})` : ''}`,
          };
        }
        return { ok: true, jobId: r.jobId, results: steps.map((x) => x.value) };
      },
      calendar: cal,
      config: () => {
        const r = readiness(projectId);
        return r.ok ? r.config : config(projectId);
      },
      saveAge: (age) => {
        const before = d.settings(projectId)?.chronology ?? null;
        const c = config(projectId);
        const next = storedFrom({
          ...c,
          ages: c.ages.map((a) => (a.name === age.name ? normaliseAge(age) : a)),
        });
        d.setSetting(projectId, 'chronology', next);
        d.audit(actor, 'project.set_chronology', projectId, before, next);
      },
      links: () => store.links(projectId),
      tableOnly: () => store.tableOnly(projectId),
      moveRecords: (from, to, rowIds) => {
        const m = store.moveToDocument(projectId, from, to, rowIds);
        if (m.links + m.tableOnly > 0)
          d.audit(actor, 'chronology.records_moved', projectId, null, {
            moves: [{ from, to, ...m, split: true }],
          });
      },
      store: splits,
      ...(splitHooks.batch !== undefined ? { batch: splitHooks.batch } : {}),
      ...(splitHooks.afterPhase ? { afterPhase: splitHooks.afterPhase } : {}),
    };
  };

  const launch = (projectId: string, actor: string, id: number): Promise<SplitRecord> => {
    const key = `${projectId}:${id}`;
    const cur = running.get(key);
    if (cur) return cur;
    const p = runSplit(splitDeps(projectId, actor), id)
      .then((rec) => {
        d.audit(actor, 'chronology.split_progress', projectId, null, {
          splitId: id,
          age: rec.age,
          state: rec.state,
          phase: rec.phase,
          ...(rec.error ? { error: rec.error } : {}),
        });
        return rec;
      })
      .finally(() => running.delete(key));
    running.set(key, p);
    return p;
  };

  const startSplit: Chronology['startSplit'] = async (actor, projectId, o) => {
    if (actor !== 'owner') throw new ChronologyError('NOT_OWNER', 'Only the owner approves a split.');
    const plan = await planSplitFor(projectId, o);
    if (plan.planKey !== o.planKey)
      throw new ChronologyError(
        'PLAN_CHANGED',
        'The table changed since this plan was made (or its cuts differ): plan the split again and review it. Nothing was done.',
      );
    if (plan.problems.length > 0)
      throw new ChronologyError('PLAN_REFUSED', `The plan cannot run: ${plan.problems.join(' ')}`, {
        problems: plan.problems,
      });
    const c = config(projectId);
    const { part } = splitPart(c, plan.age, plan.source.tableDocumentId);
    const rec = splits.begin(
      projectId,
      actor,
      journalPlan(
        plan,
        part!,
        plan.cuts.map((x) => x.kcy),
      ),
    );
    d.audit(actor, 'chronology.split', projectId, null, {
      splitId: rec.id,
      age: plan.age,
      source: plan.source.tableDocumentId,
      parts: plan.parts.map((p) => ({ range: p.range, rows: p.rows, bytes: p.bytes })),
      estimate: plan.estimate,
    });
    void launch(projectId, actor, rec.id).catch((e: unknown) =>
      d.log?.warn({ err: e, splitId: rec.id }, 'chronology split stopped by an unexpected error'),
    );
    return rec;
  };

  // Not async: a refusal throws at once (the dashboard answers it), the run itself is the promise.
  const resumeSplit: Chronology['resumeSplit'] = (actor, projectId, id) => {
    if (actor !== 'owner') throw new ChronologyError('NOT_OWNER', 'Only the owner resumes a split.');
    const rec = splits.get(projectId, id);
    if (!rec) throw new ChronologyError('NOT_FOUND', `No split ${id}.`);
    if (rec.state !== 'stopped' && rec.state !== 'running')
      throw new ChronologyError('NOT_STOPPED', `Split ${id} is ${rec.state}.`);
    d.audit(actor, 'chronology.split_resume', projectId, null, { splitId: id, phase: rec.phase });
    return launch(projectId, actor, id);
  };

  const cancelSplit: Chronology['cancelSplit'] = (actor, projectId, id) => {
    if (actor !== 'owner') throw new ChronologyError('NOT_OWNER', 'Only the owner cancels a split.');
    const rec = splits.get(projectId, id);
    if (!rec) throw new ChronologyError('NOT_FOUND', `No split ${id}.`);
    if (rec.state !== 'stopped')
      throw new ChronologyError(
        'NOT_STOPPED',
        `Split ${id} is ${rec.state}: only a stopped split can be cancelled.`,
      );
    if (!['create', 'fill', 'verify'].includes(rec.phase))
      throw new ChronologyError(
        'SPLIT_PAST_RETURN',
        `Split ${id} has already pointed timeline events (or more) at its new parts: resume it to finish it. Nothing was changed.`,
      );
    const done = splits.update(projectId, id, { state: 'cancelled' });
    d.audit(
      actor,
      'chronology.split_cancel',
      projectId,
      { state: rec.state, phase: rec.phase },
      {
        state: 'cancelled',
        documents: rec.progress.documents ?? {},
      },
    );
    return done;
  };

  return {
    store,
    config,
    find,
    lookup,
    update,
    tableRowIds,
    eventRowCandidates,
    linkEventToRow,
    readiness,
    splits,
    splitHooks,
    splitting: (projectId) => splits.ages(projectId),
    planSplit: planSplitFor,
    startSplit,
    resumeSplit,
    cancelSplit,
    calendar,
    remember,
    loadCalendar,
    eraOf,
    resolve,
    check,
    proposeFix,
    repair,
    markTableOnly,
    unmarkTableOnly,
    attach() {
      const offRecord = d.engine.registerRecordHandler(recordHandler, 'chronology');
      const checkers = chronologyCheckers((projectId) => calendar(projectId));
      const offs = Object.entries(checkers).map(([name, fn]) => d.engine.registerChecker(name, fn));
      offs.push(d.engine.registerAsyncChecker(DOCUMENT_RANKS_CHECKER, documentRanksChecker));
      return () => {
        offRecord();
        for (const off of offs) off();
      };
    },
    stop: () => stopper.abort(),
  };
}
