/**
 * I1 (ADR 0094): inconsistencies in free prose.
 *
 * - **Part 1, retired descriptions** (`retiredItems`, the nightly audits' `retired_descriptions` category): the owner's
 *   declarations (./store.ts) and every sentence governed by the subject that still uses a retired term
 *   (./retired.ts, arkona_consistency's attribution). Free: the consistency world and the full-text index.
 * - **Part 2, agents' reports and sweeps** (`queue`, `context`, `report`, `markChecked`, `agentDecisions`): agents read
 *   a subject's authority pages and every passage that mentions it, report one inconsistency from that evidence, and
 *   mark the subject checked. No LegendKeeper request, no budget. No agent can fix or decide anything.
 * - **Part 3, the Inconsistencies pane** (`items`, `decide`, `reopen`, `fix`): the consistency findings, the retired-
 *   description findings and the agents' reports in one list; Fix is one job the owner confirms (./fix.ts), Intentional
 *   and Dismiss are recorded and suppress re-reports. Every decision is audited.
 *
 * I1.1 (ADR 0096): the sweeps no longer hold the event loop. The world and the subjects are kept per project while
 * nothing they depend on changes (the consistency world's stamp, the declarations, the scope); each subject's passages
 * are cached by a fingerprint of what they depend on (its names, the pages holding them, each page's content and scope),
 * bounded by INCONSISTENCY_CACHE_MAX_PASSAGES; each subject's digest is stored (migration 5720) and precomputed in the
 * background after the full-text index changes, so the queue compares stored digests with the checks. The work is steps
 * run by `runSliced` (never a stretch much past SLICE_MS), and one inconsistency computation runs per project at a time.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../db/open.js';
import type { EditDraft, OwnerBlockEdit } from '../text/block-write.js';
import { pageUnits } from '../appraisal/fts.js';
import { FullText } from '../appraisal/fts.js';
import type { TextUnit } from '../appraisal/extract.js';
import type { Consistency, World } from '../consistency/service.js';
import { MAIN } from '../consistency/service.js';
import { isNonCurrent, type MatchedAs, type NameIndex } from '../consistency/extract.js';
import { nameKeyOf } from '../packs/naming/namesakes.js';
import { textKey } from '../packs/engine/text.js';
import { drain, runSliced, Slicer, type Steps } from '../observability/slices.js';
import { ProjectLock, WeighedCache } from './cache.js';
import type { AuditStore } from '../audits/store.js';
import type { Finding } from '../audits/types.js';
import {
  findNames,
  findTerms,
  folded,
  phraseKey,
  isRetirementStatement,
  mayHoldTerms,
  retiredMentions,
  type MentionKind,
  withoutNegatedClause,
} from './retired.js';
import { normHash, normText, reportMatchKey, retiredMatchKey } from './text.js';
import {
  CONTEXT_MAX_CHARS,
  EXPLANATION_MAX_CHARS,
  isDropIn,
  QUESTION_MAX_CHARS,
  REPLACEMENT_TERM_MAX_CHARS,
  REPLACEMENT_TERM_MAX_WORDS,
  RETIRED_TERM_MAX_CHARS,
  sentenceCount,
} from './limits.js';
import { topBlockOf, viewBlock } from './blocks-view.js';
import { nameKey as treeNameKey } from '../tree/classify.js';
import {
  changedAtIn,
  normalisedHistory,
  type NormState,
  changeKey,
  datesOf,
  identityIndex,
  possibleTotal,
  namesIn,
  resolveIdentity,
  type ChangedAt,
  type HistoryState,
  type PieceHistory,
  type Rename,
} from './evidence.js';
import {
  DEFAULT_LEGACY_ERA_MAP,
  isSharedOffice,
  parseEraMapSafe,
  type EraMapEntry,
} from '../config/canon-defaults.js';
import { effectiveList } from '../config/layered-lists.js';
import {
  InconsistencyError,
  InconsistencyStore,
  type Basis,
  type Decision,
  type DeclarationInput,
  type ReportKind,
  type ReportPassage,
  type RetiredDeclaration,
  type ReportAnswer,
  type StoredCorrection,
  type StoredDecision,
  type StoredDigest,
  type StoredReport,
} from './store.js';

type Obj = Record<string, unknown>;

export const RETIRED_CODES = ['retired_description', 'retired_description_negated'] as const;
export type RetiredCode = (typeof RETIRED_CODES)[number];
/** `INCONSISTENCY_REPORTS_PER_RUN_MAX`' default. */
export const DEFAULT_REPORTS_PER_RUN = 20;
/** `INCONSISTENCY_QUESTIONS_PER_RUN_MAX`' default (I1.2, ADR 0097). */
export const DEFAULT_QUESTIONS_PER_RUN = 10;
/** `RETIRED_TERM_MIN_LENGTH`' default. */
export const DEFAULT_RETIRED_TERM_MIN_LENGTH = 4;
export const QUEUE_MAX = 50;
export const CONTEXT_MAX = 500;
export const MARK_MAX = 50;
/** The most terms one declaration holds. */
export const TERMS_MAX = 20;
/** I1.1: `INCONSISTENCY_CACHE_MAX_PASSAGES`' default (about 25 MB of cached passages). */
export const DEFAULT_CACHE_MAX_PASSAGES = 50_000;
/**
 * I1.1: the version of the passages' computation, part of every generation and fingerprint (a change here recomputes the
 * stored digests; the digests themselves are computed as before, so the agents' checks stay valid).
 */
const PASSAGES_VERSION = 2;
/**
 * I1.2 (ADR 0097): how a stored digest is made. I1.2 changes some digests on purpose (part 1: a placeholder is never a
 * name), so a stored digest is trusted only under this scheme: a row of an earlier one (I1.1's are scheme 1) is worked
 * out again, never served. Part of every generation and fingerprint too. Bump it with any change that alters digests.
 */
export const DIGEST_SCHEME = 3;
/** I1.1: passages handled between two places a sliced pass may stop. */
const STEP_PASSAGES = 32;

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex');
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A passage's stable id: its page, its place (document and block, or sidebar field) and its text. */
export function passageId(
  projectId: string,
  pageId: string,
  documentId: string | null,
  blockId: string | null,
  field: string | null,
  text: string,
): string {
  return `ps_${sha1([projectId, pageId, documentId ?? '', blockId ?? '', field ?? '', tidy(text)].join('\u0001')).slice(0, 16)}`;
}

/**
 * A text's sentences, each with its closing punctuation (as it reads on the page; the Fix finds it there again). The
 * same breaks as arkona_consistency's `sentences` (a "c." or "ca." never ends one).
 */
export function passageSentences(text: string): string[] {
  return text
    .split(/(?<!\b(?:c|ca|approx|St|Dr|Mr|Mrs|Ms)[.!?]+["”’)]*)(?<=[.!?]+["”’)]*)\s+(?=\S)/u)
    .map(tidy)
    .filter((s) => s !== '');
}

/** One passage: a sentence of a block, or a sidebar field's value. */
export interface Passage {
  readonly id: string;
  readonly pageId: string;
  readonly pageName: string;
  readonly lifecycle: string | null;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly section: string | null;
  readonly text: string;
  /** On one of the subject's authority pages. */
  readonly authority: boolean;
  /** Names the subject (by one of its names). */
  readonly mentions: boolean;
}

/** Why a page or passage is left out (as arkona_consistency leaves them out). */
export type Exclusion = 'archived' | 'legacy' | 'design' | 'pre-rewrite' | 'narrative' | 'other continuity';
export const INCLUDABLE = ['archived', 'legacy', 'design', 'pre-rewrite'] as const;
export type Includable = (typeof INCLUDABLE)[number];

/**
 * A subject: a current character (by its identity page), a subject of a retired description that is none, or (I1.4,
 * ADR 0103, part 5) a current owner page that is no character's: a polity, place, institution, event or conflict
 * (`owner:<pageId>`).
 */
export interface Subject {
  readonly key: string;
  readonly name: string;
  readonly identityPageId: string | null;
  /** The texts of its names (full names, aliases, and the given name when no one else of its continuity has it). */
  readonly names: readonly string[];
  /** The keys a mention may be governed by. */
  readonly keys: ReadonlySet<string>;
  /** Keys that count only on its own pages (a given name another character shares, a title). */
  readonly ownOnly: ReadonlySet<string>;
  readonly authorityPageIds: ReadonlySet<string>;
  readonly declarations: readonly RetiredDeclaration[];
}

/**
 * I1.4 (ADR 0103, part 6): a page's text citing another page by a title it no longer has, as the audits receive it
 * (`stale_page_name`): where it stands, the old title as the text has it, and the page's current title (the Fix).
 */
export interface StaleNameAuditItem {
  readonly code: 'stale_page_name';
  readonly key: string;
  readonly pageId: string;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly message: string;
  /** The old title as the text has it, the current title, and which of the old title's matches in the block it is. */
  readonly from: string;
  readonly to: string;
  readonly occurrence: number;
  readonly evidence: Readonly<Record<string, unknown>>;
}

/** One finding of Part 1, as the audits receive it. */
export interface RetiredAuditItem {
  readonly code: RetiredCode;
  readonly key: string;
  readonly pageId: string;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly message: string;
  readonly evidence: Readonly<Record<string, unknown>>;
}

/** One item of the Inconsistencies pane. */
export interface PaneItem {
  readonly key: string;
  readonly source: 'rule' | 'agent';
  readonly kind: 'consistency' | 'retired' | 'report';
  readonly subject: string;
  readonly subjectKey: string;
  readonly state: PaneState;
  readonly summary: string;
  readonly code: string | null;
  readonly findingId: number | null;
  readonly reportId: string | null;
  readonly authority: { readonly id: string; readonly name: string } | null;
  /** The passages involved, side by side (a stale one carries its suggested correction). */
  readonly passages: readonly (Obj & { readonly role: 'authority' | 'stale' | 'side' })[];
  readonly reasoning: string | null;
  readonly agent: string | null;
  readonly decision: StoredDecision | null;
  /** I1.2 (ADR 0097, 0a): the last Fix's error, when it failed (the item is open again). */
  readonly fixError?: string | null;
  /** What the pane offers: `fix` (Fix), `pick` (arkona_consistency's "Pick the right value"). */
  readonly fix: 'fix' | 'pick' | null;
  readonly negated?: boolean;
  readonly createdAt: string | null;
  /** I1.2 (ADR 0097, part 3): a report's kind, its basis, a question and its answer, whether the owner flipped it. */
  readonly reportKind?: ReportKind;
  readonly basis?: Basis | null;
  readonly question?: string | null;
  /** I1.4 (ADR 0103, part 11): a question's context. */
  readonly context?: string;
  readonly answer?: unknown;
  readonly flipped?: boolean;
  /**
   * I1.2 (ADR 0097, part 3): a figure on one side that is a multiple or a sum of the other side's (Aurelia's 48,000 =
   * 2 × 24,000): the two may count different things. Shown as a warning before Fix.
   */
  readonly sums?: string;
  /**
   * I1.3 (ADR 0102): each losing passage of a decided report, with its own correction and its own write (pending,
   * fixing, corrected, or changed on the page by other means). The item closes when every one is corrected or changed.
   */
  readonly corrections?: readonly Obj[];
  /**
   * I1.4 (ADR 0103, part 2): how far its corrections are: `done` (corrected or changed) of `total` losing passages.
   * "Fixed" only when every one is: the item stays open showing "2 of 5" until then.
   */
  readonly progress?: { readonly done: number; readonly total: number };
  /** I1.3: the answered item this report acts on (the sweep filing the owner's answer), or null. */
  readonly linked?: { readonly key: string; readonly summary: string } | null;
  /** I1.3: the follow-up reports filed for this answered item. */
  readonly followUps?: readonly string[];
}

/**
 * I1.3 (ADR 0102): the pane's states. `answered`: the owner answered a question and it awaits its corrections (or the
 * sweep acting on the owner's words); `not_now`: closed, raised again once its passages change; `intentional` is shown
 * as "Not a conflict" (and `dismissed`, from before I1.3, with it).
 */
export type PaneState = 'open' | Decision;

/** I1.3 (ADR 0102): the owner's answer to a question, as the pane sends it. */
export type OwnerAnswer =
  | { readonly kind: 'side'; readonly decided: readonly string[]; readonly note?: string }
  | { readonly kind: 'both'; readonly note?: string }
  | { readonly kind: 'other'; readonly text: string };

/**
 * How a Fix's job (or the proposal standing for it) ended. I1.3 (ADR 0102, part 5): a failed one names the block
 * LegendKeeper refused, when a block's write failed, and the error's code and status.
 */
export interface FixOutcome {
  readonly state: 'running' | 'succeeded' | 'failed';
  readonly error?: string | null;
  readonly code?: string;
  readonly status?: number;
  readonly blockId?: string;
}

/** What a Fix does (./fix.ts, set by the runtime with the tool layer). */
export type InconsistencyFixer = (
  projectId: string,
  target: {
    readonly pageId: string;
    readonly pageName: string;
    readonly documentId: string | null;
    readonly blockId: string | null;
    readonly field: string | null;
    readonly before: string;
    readonly after: string;
    readonly title: string;
  },
) => Promise<{ readonly jobId?: string; readonly proposalId?: string; readonly summary: string | null }>;

/** C1.1 (ADR 0099): the Edit and apply of a stale passage's block (./fix.ts, set by the runtime with the tool layer). */
export interface InconsistencyEditor {
  draft(
    projectId: string,
    t: {
      readonly pageId: string;
      readonly pageName: string;
      readonly documentId: string;
      readonly blockId: string;
      readonly before: string;
      readonly after: string;
    },
  ): Promise<EditDraft>;
  edit(
    projectId: string,
    e: {
      readonly pageId: string;
      readonly pageName: string;
      readonly documentId: string;
      readonly blocks: readonly OwnerBlockEdit[];
      readonly title: string;
    },
  ): Promise<{ readonly jobId?: string; readonly proposalId?: string }>;
}

/** I1.1: what a page's entry in the overlay says of its content (the hashes of its pieces). */
interface PageContent {
  readonly resourceSha?: string | null;
  readonly sidebarSha?: string | null;
  readonly documents?: readonly { readonly sha256?: string }[];
}

export interface InconsistencyDeps {
  readonly db: Db;
  readonly consistency: Pick<Consistency, 'world'> & {
    /**
     * I1.1: what the consistency world is built from, brought up to date (the index caught up); null when it cannot be
     * built or is not to be kept. Absent: the world is built for every call.
     */
    readonly worldStamp?: (projectId: string) => Promise<string | null>;
    /** A3: runs `fn` as one run of the project, the world's stamp quicker within it. Absent: `fn` alone. */
    readonly stampRun?: <T>(projectId: string, fn: () => Promise<T>) => Promise<T>;
    readonly d: {
      readonly appraisal: {
        readonly index: {
          pages(projectId: string): ReadonlyMap<string, unknown>;
          /** The index's state: its build time is part of every fingerprint. */
          state?(projectId: string): { readonly builtAt: number } | null;
        };
      };
    };
  };
  readonly audits?: () => { readonly store: AuditStore } | null;
  readonly reportsPerRunMax: () => number;
  /** I1.2 (ADR 0097): the settings the sweep reads at each call. */
  readonly questionsPerRunMax?: () => number;
  readonly eraMap?: () => string;
  /** C1.2 (ADR 0100): the effective stoplist (`effectiveList`), read on each use. */
  readonly retiredStoplist?: () => readonly string[];
  readonly retiredMinLength?: () => number;
  /** I1.2 (ADR 0097, part 2a): a page piece's snapshot history (newest first), for each passage's changedAt. */
  readonly pieceHistory?: PieceHistory;
  /** I1.1: INCONSISTENCY_CACHE_MAX_PASSAGES (read on each use). Absent: the default. */
  readonly cacheMaxPassages?: () => number;
  /** P1 (ADR 0095): whether background work may run for the project (not for a sandbox project). Absent: yes. */
  readonly runsFor?: (projectId: string) => boolean;
  readonly now: () => number;
  /**
   * I1.2 (ADR 0097, 0a): how a Fix's job (or the proposal standing for it) ended: `running` while it runs, `succeeded`
   * once it finished and verified, `failed` (or cancelled) with its error. Absent: a Fix is settled as fixed at once.
   */
  readonly fixOutcome?: (
    projectId: string,
    ref: { readonly jobId: string | null; readonly proposalId: string | null },
  ) => FixOutcome;
  readonly audit?: (
    actor: string,
    action: string,
    target: string | null,
    before?: unknown,
    after?: unknown,
  ) => void;
}

/** I1.1: a subject's passages and what was left out (one scope), cached by the subject's fingerprint. */
interface SubjectResult {
  readonly passages: readonly Passage[];
  readonly excluded: Partial<Record<Exclusion, number>>;
  /** The passages as the context lists them (authority pages first, then by page), made once. */
  sorted?: readonly Passage[];
  /** C1.1 (ADR 0099, addendum 10): each listed passage's changedAt, worked out once. */
  changed?: Map<string, ChangedAt>;
}

/** The context's paging and its C1.1 filters (one page, the authority pages or the rest, a word or phrase). */
export interface ContextOptions {
  readonly limit: number;
  readonly offset: number;
  readonly include?: readonly Includable[];
  readonly page?: string;
  readonly where?: 'authority' | 'elsewhere';
  readonly term?: string;
}

/** C1.1 (ADR 0099, addendum 10): how many page pieces' normalised histories are kept. */
const HISTORY_CACHE_PIECES = 400;

/** I1.1: one passage of a page as the sweeps read it (cached per page content), with its text folded in lower case. */
interface PagePassage {
  readonly unit: TextUnit;
  readonly text: string;
  readonly id: string;
  readonly nonCurrent: boolean;
  readonly lower: string;
}

/** I1.1: a subject's digest and passage count (the default scope); I1.2: with its authority pages' own digest. */
interface SubjectDigest {
  readonly digest: string;
  readonly passages: number;
  readonly authorityDigest: string;
}

/**
 * I1.1: everything a sweep works from while nothing it depends on changes: the consistency world, the subjects and the
 * scope, with what was learnt of them (each subject's candidate pages, fingerprint and digest).
 */
interface Generation {
  /** What it was built from (the world's stamp, the declarations, the scope); unique when it cannot be kept. */
  readonly key: string;
  /** I1.4: the key without the owner pages (a new owner subject keeps the world, and builds the subjects again). */
  readonly baseKey: string;
  /** I1.4 (ADR 0103, part 5): owner subjects made for a tool call in this generation (by page id). */
  readonly owners: Map<string, Subject>;
  readonly kept: boolean;
  readonly w: World;
  readonly subjects: readonly Subject[];
  readonly inScope: ReadonlyMap<string, unknown>;
  /** What every fingerprint shares: the computation's version, the index's build, the pre-rewrite rule. */
  readonly env: string;
  readonly candidates: Map<string, readonly string[]>;
  readonly fingerprints: Map<string, string>;
  readonly digests: Map<string, SubjectDigest>;
  /** Each page's full-text rows (first, last, count), read once. */
  readonly rows: Map<string, string>;
  /** I1.3 (ADR 0102): every in-scope passage's page, by passage id (built on the first citation from elsewhere). */
  passageIndex?: Map<string, string>;
  /** I1.4 (ADR 0103, part 3): the world's proper names by first word (page names, their Subjects, people's names). */
  properNames?: Map<string, string[]>;
}

/** A principal reporting or marking (from the connection's token). */
export interface Reporter {
  readonly principalId: string;
  readonly label: string;
}

/** A passage's role as an agent gives it: the decided side, the losing side, or a question's side. */
export type InputRole = 'decided' | 'losing' | 'authority' | 'stale' | 'side';

export interface ReportInput {
  readonly subject: string;
  readonly aspect: string;
  readonly conflict: string;
  readonly reasoning: string;
  /** A stale report's authority page (the other kinds: the decided side's page). */
  readonly authorityPageId?: string | undefined;
  readonly passages: readonly {
    readonly passageId: string;
    readonly role: InputRole;
    readonly correction?: string | undefined;
    /**
     * I1.3 (ADR 0102): the page the passage is on, when it is not one of the subject's own passages (a page that
     * withdraws or decides, wherever it is). Optional: any current-canon passage id is found without it.
     */
    readonly pageId?: string | undefined;
    /** I1.3: a question's side the passage belongs to (passages with one label are one side; default: its own). */
    readonly side?: string | undefined;
  }[];
  readonly run?: string;
  /**
   * I1.3 (ADR 0102): the answered item (`ir:…`) this report acts on: the owner's answer decides it (basis `owner`), and
   * its corrections are the answer's awaited corrections.
   */
  readonly answering?: string | undefined;
  /** I1.2 (ADR 0097, part 3). Default `stale`. */
  readonly kind?: ReportKind | undefined;
  /** What decided it. Default for `stale`: `owner` (the authority page). */
  readonly basis?: Basis | undefined;
  /** A question's question for the owner (I1.4: one sentence, at most QUESTION_MAX_CHARS). */
  readonly question?: string | undefined;
  /** I1.4 (ADR 0103, part 11): what the owner needs to know to answer (at most CONTEXT_MAX_CHARS). */
  readonly context?: string | undefined;
  /** The two names a name conflict sets against each other (refused when they are one person). */
  readonly names?: readonly [string, string] | undefined;
  /** The figures count the same thing (no total and its parts). */
  readonly notATotal?: boolean | undefined;
}

const encodeCursor = (o: Obj) => Buffer.from(JSON.stringify(o)).toString('base64url');
const decodeCursor = (s: string): { b?: number; n: string; k: string } => {
  try {
    const o = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as {
      b?: unknown;
      n?: unknown;
      k?: unknown;
    };
    if (typeof o.n === 'string' && typeof o.k === 'string')
      return { ...(typeof o.b === 'number' ? { b: o.b } : {}), n: o.n, k: o.k };
  } catch {
    // fall through
  }
  throw new InconsistencyError(
    400,
    'INVALID_CURSOR',
    'That cursor is not one the sweep queue gave; start again without one.',
  );
};

/** The run a report or a check belongs to: the agent's own label, or the principal and today's date. */
export const runOf = (r: Reporter, run: string | undefined, now: number): string =>
  run && run.trim() !== ''
    ? run.trim().slice(0, 64)
    : `${r.principalId}:${new Date(now).toISOString().slice(0, 10)}`;

/** The pane's item key of a retired-description finding (from its evidence). */
const retiredItemKey = (key: string) => `rd:${key}`;

export class Inconsistencies {
  readonly store: InconsistencyStore;
  private readonly fts: FullText;
  private fixer: InconsistencyFixer | null = null;
  private editor: InconsistencyEditor | null = null;
  /**
   * C1.1 (ADR 0099, addendum 10): each page piece's history, normalised once (bounded; emptied with each new generation,
   * as a new snapshot makes one).
   */
  private readonly histories = new Map<string, NormState[]>();
  /** C1.1 (ADR 0099, part 4): told when an item is decided or its fix starts (the clean-up drops its twin finding). */
  private readonly resolvedListeners: ((projectId: string, key: string) => void)[] = [];
  /** I1.1: one inconsistency computation per project at a time. */
  private readonly lock = new ProjectLock();
  /** I1.1: each project's current generation. */
  private readonly generations = new Map<string, Generation>();
  /** I1.1: subjects' passages by fingerprint and scope, bounded by INCONSISTENCY_CACHE_MAX_PASSAGES. */
  private readonly results: WeighedCache<SubjectResult | readonly PagePassage[]>;
  private readonly scopeKeys = new WeakMap<object, string>();
  /** I1.2: each generation's identity index, with the renames it was made with. */
  private readonly identities = new WeakMap<
    Generation,
    { readonly key: string; readonly index: ReturnType<typeof identityIndex> }
  >();
  private scheduler: ((projectId: string) => void) | null = null;
  private unitsReader: ReturnType<typeof pageUnits> | null = null;
  private rowsQuery: { get(...args: unknown[]): unknown } | null = null;
  /** How many subjects' passages were worked out (not found in the cache): the precompute's account. */
  private workedOut = 0;

  constructor(readonly d: InconsistencyDeps) {
    this.store = new InconsistencyStore(d.db, d.now);
    this.fts = new FullText(d.db);
    this.results = new WeighedCache(() => d.cacheMaxPassages?.() ?? DEFAULT_CACHE_MAX_PASSAGES);
    // A declaration names subjects and their pages: the generation goes, and the digests are worked out again.
    this.store.onDeclarationsChanged = (projectId) => {
      this.generations.delete(projectId);
      this.schedulePrecompute(projectId);
    };
  }

  /** I1.1: who runs the background precompute (the runtime's background runner, debounced). */
  setScheduler(fn: ((projectId: string) => void) | null): void {
    this.scheduler = fn;
  }

  /** I1.1: the background precompute asked for (after the full-text index changed); nothing without a scheduler. */
  schedulePrecompute(projectId: string): void {
    if (this.d.runsFor?.(projectId) === false) return;
    this.scheduler?.(projectId);
  }

  /** I1.1: what is cached now (the measurements and the tests). */
  cacheStats(): { readonly results: number; readonly passages: number; readonly generations: number } {
    return { results: this.results.size, passages: this.results.weight, generations: this.generations.size };
  }

  setEditor(e: InconsistencyEditor): void {
    this.editor = e;
  }

  setFixer(f: InconsistencyFixer): void {
    this.fixer = f;
  }

  // ============================================================================================ subjects

  /** The name index `resolveName` reads: every character's names and given names, and the declarations' own subjects. */
  private nameIndex(w: World, extra: readonly Subject[]): NameIndex {
    const more = new Set<string>();
    // I1.4: an owner page's names are no retired-description subject's (they never govern a retired mention).
    for (const s of extra) if (s.key.startsWith('name:')) for (const k of s.keys) more.add(k);
    return {
      lookup: (k: string): MatchedAs | null =>
        w.names.has(k) || more.has(k) ? 'name' : w.given.has(k) ? 'given' : null,
    };
  }

  /**
   * Every subject: the current characters of Main CANON, each declaration's subject that is no character, and (I1.4)
   * the owner pages given (those prioritised or reported).
   */
  subjects(w: World, decls: readonly RetiredDeclaration[], ownerPages: readonly string[] = []): Subject[] {
    const byIdentity = new Map<string, RetiredDeclaration[]>();
    const others = new Map<string, RetiredDeclaration[]>();
    for (const d of decls) {
      // Stored without one (before the pack's rules were approved): resolved as a new declaration is.
      const named = w.nameValue(d.subject) ? [...(w.names.get(nameKeyOf(d.subject)) ?? [])] : [];
      const id =
        d.identityPageId ??
        d.authorityPageIds.map((p) => w.ownerOf(p)).find((x): x is string => typeof x === 'string') ??
        (named.length === 1 ? named[0]! : null);
      if (id && w.byIdentity.has(id)) byIdentity.set(id, [...(byIdentity.get(id) ?? []), d]);
      else {
        const k = nameKeyOf(d.subject);
        others.set(k, [...(others.get(k) ?? []), d]);
      }
    }
    const out: Subject[] = [];
    for (const c of w.characters) {
      const id = c.identity.id;
      if (w.continuityOf(id) !== MAIN) continue;
      const keys = new Set<string>();
      const ownOnly = new Set<string>();
      const names: string[] = [];
      const add = (t: string | null | undefined, only = false) => {
        // I1.2 (ADR 0097, part 1): a never-value or placeholder ("Unknown", "None", "—") is never a name.
        if (!t || !w.nameValue(t)) return;
        const k = nameKeyOf(t);
        if (k === '') return;
        const sharing = new Set([...(w.names.get(k) ?? []), ...(w.given.get(k) ?? [])]);
        keys.add(k);
        if (only || sharing.size > 1 || w.titleLike(k) || isSharedOffice(t)) ownOnly.add(k);
        else if (!names.includes(t)) names.push(t);
      };
      for (const n of [...c.names.full, ...c.names.aliases]) add(n);
      if (c.names.given && c.names.surname && w.nameValue(c.names.given) && w.nameValue(c.names.surname)) {
        add(`${c.names.given} ${c.names.surname}`);
        add(`${c.names.surname} ${c.names.given}`);
      }
      // I1 (ADR 0094 decision 3): a given name alone counts on another page only when no one else of the continuity has
      // it (arkona_consistency counts it on the character's own pages only); a declaration's terms are the owner's.
      add(c.names.given);
      const ds = byIdentity.get(id) ?? [];
      // I1 (ADR 0094 decision 3): the names a declaration lists are the owner's word that they mean this subject, on
      // every page, even one another character shares (Mehrana I and II share "Mehrana" and "Mehrana al-Khalid").
      for (const a of ds.flatMap((d) => d.aliases)) {
        const k = nameKeyOf(a);
        if (k === '' || !w.nameValue(a)) continue;
        keys.add(k);
        ownOnly.delete(k);
        if (!names.includes(a)) names.push(a);
      }
      out.push({
        key: `page:${id}`,
        name: c.subject && w.nameValue(c.subject) ? c.subject : c.identity.name,
        identityPageId: id,
        names,
        keys,
        ownOnly,
        authorityPageIds: new Set([id, ...ds.flatMap((d) => d.authorityPageIds)]),
        declarations: ds,
      });
    }
    for (const [k, ds] of others) {
      const keys = new Set<string>();
      const ownOnly = new Set<string>();
      const names: string[] = [];
      for (const n of [ds[0]!.subject, ...ds.flatMap((d) => d.aliases)]) {
        const nk = nameKeyOf(n);
        if (nk === '' || !w.nameValue(n)) continue;
        keys.add(nk);
        // A name a character has counts only on the subject's own (authority) pages.
        if (w.names.has(nk) || w.given.has(nk)) ownOnly.add(nk);
        else if (!names.includes(n)) names.push(n);
      }
      // I1.2 (ADR 0097, part 1): a subject whose every name is a placeholder has nothing to be found by.
      if (keys.size === 0) continue;
      out.push({
        key: `name:${k}`,
        name: ds[0]!.subject,
        identityPageId: null,
        names,
        keys,
        ownOnly,
        authorityPageIds: new Set(ds.flatMap((d) => d.authorityPageIds)),
        declarations: ds,
      });
    }
    for (const id of ownerPages) {
      const o = this.ownerSubject(w, id);
      if (o) out.push(o);
    }
    return out.sort((a, b) => textKey(a.name).localeCompare(textKey(b.name)) || a.key.localeCompare(b.key));
  }

  /**
   * I1.4 (ADR 0103, part 5): an owner page as a subject (`owner:<pageId>`): a current-canon page that is no character's
   * (a polity, place, institution, event or conflict), found by its name (the Subject part of a templated title, its
   * prefix left out: "[BSRC] Velara - Polity Reference" is "Velara") and with itself as its authority page. Null for a
   * page that is not current canon, or is in a character's set.
   */
  ownerSubject(w: World, pageId: string): Subject | null {
    if (w.ownerOf(pageId) !== null || w.byIdentity.has(pageId)) return null;
    if (!this.inCurrentCanon(w, pageId)) return null;
    const full = w
      .page(pageId)
      .name.replace(/^\[[A-Z]+\]\s*/u, '')
      .trim();
    const dash = full.indexOf(' - ');
    const name = dash > 0 ? full.slice(0, dash).trim() : full;
    const keys = new Set<string>();
    const ownOnly = new Set<string>();
    const names: string[] = [];
    for (const n of [name, full]) {
      const k = nameKeyOf(n);
      if (k === '' || !w.nameValue(n) || keys.has(k)) continue;
      keys.add(k);
      // A name a character has counts only on the page itself.
      if (w.names.has(k) || w.given.has(k)) ownOnly.add(k);
      else names.push(n);
    }
    if (keys.size === 0) return null;
    return {
      key: `owner:${pageId}`,
      name,
      identityPageId: null,
      names,
      keys,
      ownOnly,
      authorityPageIds: new Set([pageId]),
      declarations: [],
    };
  }

  /**
   * I1.4 (ADR 0103, part 5): the subject a caller named, owner pages too: a character or retired-description subject
   * first (`resolveSubject`); else a current owner page, by its id, `owner:<id>` or its name (refused when several
   * pages have it). A page of a character's set names that character. Made once per generation.
   */
  private subjectFor(g: Generation, q: string): Subject {
    try {
      return this.resolveSubject(g.subjects, q);
    } catch (e) {
      if (!(e instanceof InconsistencyError) || e.code !== 'SUBJECT_NOT_FOUND') throw e;
      const t = q.trim();
      const id = t.startsWith('owner:') ? t.slice('owner:'.length) : t;
      let ids: string[];
      if (g.inScope.has(id)) ids = [id];
      else {
        const k = textKey(t);
        ids = [...g.inScope.keys()].filter((pid) => {
          const full = g.w
            .page(pid)
            .name.replace(/^\[[A-Z]+\]\s*/u, '')
            .trim();
          const dash = full.indexOf(' - ');
          return (
            textKey(g.w.page(pid).name) === k ||
            textKey(full) === k ||
            (dash > 0 && textKey(full.slice(0, dash)) === k)
          );
        });
        ids = ids.filter((pid) => this.inCurrentCanon(g.w, pid, g.inScope));
      }
      if (ids.length === 1) {
        const pid = ids[0]!;
        const owner = g.w.ownerOf(pid);
        if (owner) {
          const c = g.subjects.find((s) => s.identityPageId === owner);
          if (c) return c;
        }
        const kept = g.owners.get(pid) ?? g.subjects.find((s) => s.key === `owner:${pid}`);
        if (kept) return kept;
        const made = this.ownerSubject(g.w, pid);
        if (made) {
          g.owners.set(pid, made);
          return made;
        }
      }
      if (ids.length > 1)
        throw new InconsistencyError(409, 'SUBJECT_AMBIGUOUS', `“${q}” names several pages: pass one’s id.`, {
          candidates: ids.slice(0, 20).map((pid) => ({ key: `owner:${pid}`, name: g.w.page(pid).name })),
        });
      throw e;
    }
  }

  /** The subject a caller named: an identity page id, `page:<id>`, `name:<key>`, or a name (refused when ambiguous). */
  resolveSubject(subjects: readonly Subject[], q: string): Subject {
    const t = q.trim();
    const exact = subjects.find((s) => s.key === t || s.identityPageId === t || s.key === `page:${t}`);
    if (exact) return exact;
    // C1.1 (ADR 0099, addendum 9): an office several people hold names no one subject.
    if (isSharedOffice(t))
      throw new InconsistencyError(
        409,
        'OFFICE_NOT_A_PERSON',
        `“${t}” is an office several people hold, so it names no one subject: name the person.`,
      );
    const k = nameKeyOf(t);
    const hits = subjects.filter((s) => s.keys.has(k) && !s.ownOnly.has(k));
    const loose = hits.length > 0 ? hits : subjects.filter((s) => s.keys.has(k));
    if (loose.length === 1) return loose[0]!;
    if (loose.length > 1)
      throw new InconsistencyError(
        409,
        'SUBJECT_AMBIGUOUS',
        `“${q}” names several subjects: pass one’s key.`,
        {
          candidates: loose.slice(0, 20).map((s) => ({ key: s.key, name: s.name })),
        },
      );
    throw new InconsistencyError(
      404,
      'SUBJECT_NOT_FOUND',
      `No current Main CANON character, current owner page or retired-description subject is named “${q}”.`,
    );
  }

  /** Whether a mention governed by `key` on `pageId` is the subject's. */
  private acceptor(w: World, s: Subject, pageId: string): (key: string, as: MatchedAs) => boolean {
    const own =
      s.authorityPageIds.has(pageId) || (s.identityPageId !== null && w.ownerOf(pageId) === s.identityPageId);
    return (key) => s.keys.has(key) && (own || !s.ownOnly.has(key));
  }

  /** A page's own subject is this subject (its sidebar facts describe it). */
  private ownPage(w: World, s: Subject, pageId: string): boolean {
    return (
      s.authorityPageIds.has(pageId) || (s.identityPageId !== null && w.ownerOf(pageId) === s.identityPageId)
    );
  }

  // ============================================================================================ scope and passages

  /** Why a page is left out, or null. Working pages stay in (labelled), as arkona_consistency keeps them. */
  private pageExclusion(w: World, inScope: ReadonlyMap<string, unknown>, pageId: string): Exclusion | null {
    if (!inScope.has(pageId)) return 'narrative';
    const p = w.page(pageId);
    if (p.area === 'legacy') return 'legacy';
    if (p.area === 'design') return 'design';
    if (p.lifecycle === 'Archived') return 'archived';
    if (w.continuityOf(pageId) !== MAIN) return 'other continuity';
    return null;
  }

  /**
   * I1.2 (ADR 0097, parts 6 and 8): a page of current canon: in scope, Authoritative, outside the Legacy Canon Archive,
   * the Design References and the repository's governance pages (the pack's `retag.excludedAreas`).
   */
  inCurrentCanon(w: World, pageId: string, inScope?: ReadonlyMap<string, unknown>): boolean {
    const scope = inScope ?? this.d.consistency.d.appraisal.index.pages(w.projectId);
    if (this.pageExclusion(w, scope, pageId)) return false;
    const p = w.page(pageId);
    if (p.lifecycle !== 'Authoritative') return false;
    const governed = (w.pack.retag?.excludedAreas ?? []).map(textKey);
    const path = p.path.split(/\s*[/>]\s*/u).map((x) => textKey(x.replace(/^\[[A-Z]+\]\s*/u, '')));
    return !path.some((x) => governed.includes(x));
  }

  private leaveOutPreRewrite(w: World): boolean {
    return w.rules.nonCurrent?.exclude === true;
  }

  /** A page's passages: each sentence of its text blocks, and each sidebar field. */
  passagesOf(
    w: World,
    units: readonly TextUnit[],
    pageId: string,
  ): { unit: TextUnit; text: string; id: string; nonCurrent: boolean }[] {
    const out: { unit: TextUnit; text: string; id: string; nonCurrent: boolean }[] = [];
    for (const u of units) {
      if (u.unit !== 'text' && u.unit !== 'fact') continue;
      const nonCurrent = isNonCurrent(u.section, w.compiled.nonCurrent);
      const texts = u.unit === 'fact' ? [tidy(u.text)] : passageSentences(u.text);
      for (const text of texts) {
        if (text === '') continue;
        out.push({
          unit: u,
          text,
          id: passageId(
            w.projectId,
            pageId,
            u.documentId,
            u.blockId,
            u.unit === 'fact' ? u.field : null,
            text,
          ),
          nonCurrent,
        });
      }
    }
    return out;
  }

  /** The pages whose text holds any of the phrases (the full-text index; a phrase's words in order). */
  *pagesHolding(projectId: string, phrases: readonly string[]): Steps<Set<string>> {
    const out = new Set<string>();
    for (const p of phrases) {
      const value = p
        .split(/[\s\p{Pd}]+/u)
        .filter((x) => x !== '')
        .join(' ');
      if (value === '') continue;
      // One query at a time, its rows read whole: a turn between two never leaves a statement open.
      for (const id of this.fts.pagesFor(projectId, { value, phrase: true }).keys()) out.add(id);
      yield;
    }
    return out;
  }

  /**
   * I1.4 (ADR 0103, part 3): the world's proper names that start with a word (folded, lower case, words joined by a
   * space): every in-scope page's name and the Subject part of a templated name ("Azar-Shahr - Polity" gives
   * "azar shahr"), and every current character's names. Made once per generation.
   */
  private longerNames(g: Generation): (firstWord: string) => readonly string[] {
    if (!g.properNames) {
      const m = new Map<string, Set<string>>();
      const add = (n: string | null | undefined) => {
        if (!n) return;
        const k = phraseKey(n.replace(/^\[[A-Z]+\]\s*/u, ''));
        if (!k.includes(' ')) return;
        const first = k.split(' ')[0]!;
        m.set(first, (m.get(first) ?? new Set<string>()).add(k));
      };
      for (const id of g.inScope.keys()) {
        const name = g.w.page(id).name;
        add(name);
        const dash = name.indexOf(' - ');
        if (dash > 0) add(name.slice(0, dash));
      }
      for (const c of g.w.characters) for (const n of [...c.names.full, ...c.names.aliases]) add(n);
      g.properNames = new Map([...m].map(([k, v]) => [k, [...v]]));
    }
    const names = g.properNames;
    return (first) => names.get(first) ?? [];
  }

  /** The texts a subject is found by: its names, and on its own pages the names it shares too. */
  private nameTexts(s: Subject): string[] {
    return [...new Set([...s.names, ...[...s.keys].filter((k) => s.ownOnly.has(k))])];
  }

  /** The pages that may hold a subject's passages (holding one of its names, and its authority pages), in order. */
  private *candidatePages(g: Generation, s: Subject): Steps<readonly string[]> {
    const hit = g.candidates.get(s.key);
    if (hit) return hit;
    const pages = yield* this.pagesHolding(g.w.projectId, [...s.names, ...this.nameTexts(s)]);
    for (const id of s.authorityPageIds) pages.add(id);
    const sorted = [...pages].sort();
    g.candidates.set(s.key, sorted);
    return sorted;
  }

  /** A page's full-text rows (first, last and count): they change whenever the page is indexed again. */
  private pageRows(g: Generation, pageId: string): string {
    let r = g.rows.get(pageId);
    if (r === undefined) {
      this.rowsQuery ??= this.d.db.prepare(
        `SELECT MIN(fts_rowid) AS lo, MAX(fts_rowid) AS hi, COUNT(*) AS n FROM appraisal_fts_rows
         WHERE project_id = ? AND page_id = ?`,
      );
      const x = this.rowsQuery.get(g.w.projectId, pageId) as {
        lo: number | null;
        hi: number | null;
        n: number;
      };
      r = `${x.lo ?? ''}-${x.hi ?? ''}-${x.n}`;
      g.rows.set(pageId, r);
    }
    return r;
  }

  /** What a page's passages are made from: its pieces' hashes in the overlay and its rows in the full-text index. */
  private contentOf(g: Generation, pageId: string): string {
    const c = g.inScope.get(pageId) as PageContent | undefined;
    const pieces = c
      ? `${c.resourceSha ?? ''}/${c.sidebarSha ?? ''}/${(c.documents ?? []).map((d) => d.sha256 ?? '').join(',')}`
      : '';
    return `${pieces}|${this.pageRows(g, pageId)}`;
  }

  /**
   * I1.1: a page's passages (its sentences and sidebar fields, with their ids), worked out once per content and shared by
   * every subject the page names (kept in the passages' cache, by the page's content).
   */
  private pagePassages(g: Generation, pageId: string): readonly PagePassage[] {
    const key = `page|${g.env}|${g.w.projectId}|${pageId}|${this.contentOf(g, pageId)}`;
    const hit = this.results.get(key);
    if (hit) return hit as readonly PagePassage[];
    this.unitsReader ??= pageUnits(this.d.db, 'indexed');
    const units = this.unitsReader(g.w.projectId, pageId);
    const out: PagePassage[] = this.passagesOf(g.w, units, pageId).map((p) => ({
      ...p,
      lower: folded(p.text).flat.toLowerCase(),
    }));
    this.results.set(key, out, Math.max(1, out.length));
    return out;
  }

  /**
   * I1.1: the fingerprint of everything a subject's passages depend on: its names and keys, its authority pages, and
   * each page that may hold them with its scope (why it is left out), whether it is the subject's own, its name and
   * lifecycle, and its content; with the computation's version, the index's build and the pre-rewrite rule. Equal
   * fingerprints, equal passages: a change elsewhere in the world leaves the subject's cached passages and digest valid.
   */
  private *fingerprintSteps(g: Generation, s: Subject): Steps<string> {
    const hit = g.fingerprints.get(s.key);
    if (hit) return hit;
    const pages = yield* this.candidatePages(g, s);
    const rows: unknown[] = [];
    let n = 0;
    for (const pageId of pages) {
      if (++n % 64 === 0) yield;
      const info = g.w.page(pageId);
      rows.push([
        pageId,
        this.pageExclusion(g.w, g.inScope, pageId),
        this.ownPage(g.w, s, pageId),
        s.authorityPageIds.has(pageId),
        info.name,
        info.lifecycle,
        this.contentOf(g, pageId),
      ]);
    }
    const fp = sha1(
      JSON.stringify([
        g.env,
        s.key,
        s.names,
        [...s.keys].sort(),
        [...s.ownOnly].sort(),
        [...s.authorityPageIds].sort(),
        rows,
      ]),
    ).slice(0, 24);
    g.fingerprints.set(s.key, fp);
    return fp;
  }

  /**
   * Every passage of a subject: on its authority pages (and its own pages) every passage, elsewhere every sentence that
   * names it; with what was left out, by reason. As steps: a page at a time, and within a long page every few passages.
   */
  private *passageSteps(
    g: Generation,
    s: Subject,
    include: ReadonlySet<Includable>,
  ): Steps<{ passages: Passage[]; excluded: Partial<Record<Exclusion, number>> }> {
    const w = g.w;
    const nameTexts = this.nameTexts(s);
    const longer = this.longerNames(g);
    const pages = yield* this.candidatePages(g, s);
    const excluded: Partial<Record<Exclusion, number>> = {};
    const passages: Passage[] = [];
    for (const pageId of pages) {
      const why = this.pageExclusion(w, g.inScope, pageId);
      if (why && !(include as ReadonlySet<string>).has(why)) {
        excluded[why] = (excluded[why] ?? 0) + 1;
        continue;
      }
      const own = this.ownPage(w, s, pageId);
      const authority = s.authorityPageIds.has(pageId);
      const accept = this.acceptor(w, s, pageId);
      const info = w.page(pageId);
      const names = own ? nameTexts : s.names;
      let n = 0;
      // The page's units are read whole (`all`): a turn inside the loop never leaves a statement open.
      for (const p of this.pagePassages(g, pageId)) {
        if (++n % STEP_PASSAGES === 0) yield;
        // A quick test first (no name's first word in it: no mention), then the names' patterns. I1.4 (ADR 0103, part
        // 3): never inside a hyphenated compound or a longer proper name ("Azar" in "Azar-Shahr").
        const mentions =
          mayHoldTerms(p.lower, names) &&
          findNames(p.text, names, longer, nameTexts).some((m) => accept(nameKeyOf(m.text), 'name'));
        if (!own && !mentions) continue;
        if (p.nonCurrent && this.leaveOutPreRewrite(w) && !include.has('pre-rewrite')) {
          excluded['pre-rewrite'] = (excluded['pre-rewrite'] ?? 0) + 1;
          continue;
        }
        passages.push({
          id: p.id,
          pageId,
          pageName: info.name,
          lifecycle: info.lifecycle,
          documentId: p.unit.documentId,
          blockId: p.unit.blockId,
          field: p.unit.unit === 'fact' ? p.unit.field : null,
          section: p.unit.section,
          text: p.text,
          authority,
          mentions,
        });
      }
      yield;
    }
    return { passages, excluded };
  }

  /**
   * I1.3 (ADR 0102, part 2): passages cited from anywhere in scope (a page that withdraws or decides, wherever it is),
   * found by their ids: on the page named with it, else through every in-scope page's passages (indexed once per
   * generation). Those not on a current-canon page (Authoritative, outside the archives and governance pages, not a
   * pre-rewrite section) come back in `notCanon`.
   */
  private *citedSteps(
    g: Generation,
    s: Subject,
    wanted: readonly { readonly passageId: string; readonly pageId?: string | undefined }[],
  ): Steps<{ found: Map<string, Passage>; notCanon: string[] }> {
    const found = new Map<string, Passage>();
    const notCanon: string[] = [];
    const take = (pageId: string, ids: ReadonlySet<string>) => {
      const info = g.w.page(pageId);
      const canon = this.inCurrentCanon(g.w, pageId, g.inScope);
      for (const p of this.pagePassages(g, pageId)) {
        if (!ids.has(p.id) || found.has(p.id)) continue;
        if (!canon || p.nonCurrent) {
          notCanon.push(p.id);
          continue;
        }
        found.set(p.id, {
          id: p.id,
          pageId,
          pageName: info.name,
          lifecycle: info.lifecycle,
          documentId: p.unit.documentId,
          blockId: p.unit.blockId,
          field: p.unit.unit === 'fact' ? p.unit.field : null,
          section: p.unit.section,
          text: p.text,
          authority: s.authorityPageIds.has(pageId),
          mentions: false,
        });
      }
    };
    const group = (xs: readonly { passageId: string; pageId: string | undefined }[]) => {
      const byPage = new Map<string, Set<string>>();
      for (const x of xs) {
        if (!x.pageId || !g.inScope.has(x.pageId)) continue;
        const set = byPage.get(x.pageId) ?? new Set<string>();
        set.add(x.passageId);
        byPage.set(x.pageId, set);
      }
      return byPage;
    };
    for (const [pageId, ids] of group(wanted.map((x) => ({ passageId: x.passageId, pageId: x.pageId })))) {
      take(pageId, ids);
      yield;
    }
    const rest = wanted.filter((x) => !found.has(x.passageId) && !notCanon.includes(x.passageId));
    if (rest.length === 0) return { found, notCanon };
    if (!g.passageIndex) {
      const index = new Map<string, string>();
      let n = 0;
      for (const pageId of g.inScope.keys()) {
        for (const p of this.pagePassages(g, pageId)) index.set(p.id, pageId);
        if (++n % 20 === 0) yield;
      }
      g.passageIndex = index;
    }
    const indexed = g.passageIndex;
    for (const [pageId, ids] of group(
      rest.map((x) => ({ passageId: x.passageId, pageId: indexed.get(x.passageId) })),
    )) {
      take(pageId, ids);
      yield;
    }
    return { found, notCanon };
  }

  /** A subject's passages in a scope: from the cache when its fingerprint is unchanged, else worked out (and kept). */
  private *resultSteps(g: Generation, s: Subject, include: ReadonlySet<Includable>): Steps<SubjectResult> {
    const fp = yield* this.fingerprintSteps(g, s);
    const key = `subject|${fp}|${[...include].sort().join(',')}`;
    let r = this.results.get(key) as SubjectResult | undefined;
    if (!r) {
      r = yield* this.passageSteps(g, s, include);
      this.workedOut++;
      this.results.set(key, r, Math.max(1, r.passages.length));
    }
    if (include.size === 0 && !g.digests.has(s.key)) {
      const d: SubjectDigest = {
        digest: Inconsistencies.digestOf(r.passages),
        passages: r.passages.length,
        authorityDigest: Inconsistencies.authorityDigestOf(r.passages),
      };
      g.digests.set(s.key, d);
      this.store.saveDigest(g.w.projectId, {
        subjectKey: s.key,
        generation: g.key,
        fingerprint: fp,
        scheme: DIGEST_SCHEME,
        ...d,
      });
    }
    return r;
  }

  /**
   * I1.1: a subject's digest (the default scope): known in this generation, stored for it, stored at an unchanged
   * fingerprint, or worked out (and stored).
   */
  private *digestSteps(
    g: Generation,
    s: Subject,
    stored: ReadonlyMap<string, StoredDigest>,
  ): Steps<SubjectDigest> {
    const known = g.digests.get(s.key);
    if (known) return known;
    // I1.2 (ADR 0097): a row of another digest scheme (or without its authority digest) is never served.
    const found = stored.get(s.key);
    const row =
      found && found.scheme === DIGEST_SCHEME && found.authorityDigest !== null
        ? { ...found, authorityDigest: found.authorityDigest }
        : null;
    if (row && g.kept && row.generation === g.key) {
      const d = { digest: row.digest, passages: row.passages, authorityDigest: row.authorityDigest };
      g.digests.set(s.key, d);
      return d;
    }
    const fp = yield* this.fingerprintSteps(g, s);
    if (row && row.fingerprint === fp) {
      const d = { digest: row.digest, passages: row.passages, authorityDigest: row.authorityDigest };
      g.digests.set(s.key, d);
      if (g.kept)
        this.store.saveDigest(g.w.projectId, {
          subjectKey: s.key,
          generation: g.key,
          fingerprint: fp,
          scheme: DIGEST_SCHEME,
          ...d,
        });
      return d;
    }
    yield* this.resultSteps(g, s, new Set());
    return g.digests.get(s.key)!;
  }

  /**
   * I1.2: one subject's passages (the default scope) on a given world, worked out whole and kept nowhere: for a world the
   * sweeps do not keep (the tests set one subject's naming against another's). The sweeps use their generation.
   */
  passagesOfSubject(w: World, s: Subject): Passage[] {
    const index = this.d.consistency.d.appraisal.index;
    const once = `once:${randomUUID()}`;
    const g: Generation = {
      key: once,
      baseKey: once,
      owners: new Map(),
      kept: false,
      w,
      subjects: [s],
      inScope: index.pages(w.projectId),
      env: `once:${randomUUID()}`,
      candidates: new Map(),
      fingerprints: new Map(),
      digests: new Map(),
      rows: new Map(),
    };
    return drain(this.passageSteps(g, s, new Set())).passages;
  }

  /** The digest of a subject's passages: it changes when a passage changes, comes or goes. */
  static digestOf(passages: readonly Passage[]): string {
    return sha1(
      passages
        .map((p) => p.id)
        .sort()
        .join(','),
    ).slice(0, 16);
  }

  // ============================================================================================ Part 1: retired

  /** The owner's retired descriptions, with each one's subject as it resolves now. */
  declarations(projectId: string): RetiredDeclaration[] {
    return this.store.declarations(projectId);
  }

  /** Checks and normalises a declaration (the owner's dashboard input). */
  checkDeclaration(d: DeclarationInput): DeclarationInput {
    const terms = [...new Set(d.terms.map(tidy).filter((t) => t !== ''))];
    if (terms.length === 0)
      throw new InconsistencyError(400, 'NO_TERMS', 'Name at least one retired term (for example “blonde”).');
    if (terms.length > TERMS_MAX)
      throw new InconsistencyError(
        400,
        'TOO_MANY_TERMS',
        `At most ${TERMS_MAX} terms in one retired description.`,
      );
    const bad = terms.filter((t) => !/[\p{L}\p{N}]/u.test(t));
    if (bad.length > 0)
      throw new InconsistencyError(
        400,
        'INVALID_TERM',
        `${bad.join(', ')}: a term needs a letter or a digit.`,
      );
    const authorityPageIds = [...new Set(d.authorityPageIds.map((x) => x.trim()).filter((x) => x !== ''))];
    if (authorityPageIds.length === 0)
      throw new InconsistencyError(
        400,
        'NO_AUTHORITY',
        'Name at least one authority page: a page that says the description is retired.',
      );
    if (tidy(d.subject) === '') throw new InconsistencyError(400, 'NO_SUBJECT', 'Name the subject.');
    const long = terms.filter((t) => t.length > RETIRED_TERM_MAX_CHARS);
    if (long.length > 0)
      throw new InconsistencyError(
        400,
        'TERM_TOO_LONG',
        `${long.map((t) => `“${t.slice(0, 40)}…”`).join(', ')}: a retired term is at most ${RETIRED_TERM_MAX_CHARS} characters (the words themselves, “blonde”, not a description of them).`,
      );
    // I1.4 (ADR 0103, part 1): a drop-in replacement term, and an explanation that is never pasted into prose.
    const replacementTerm = tidy(d.replacementTerm ?? '');
    const explanation = (d.explanation ?? '').replace(/\s+/gu, ' ').trim();
    if (replacementTerm !== '' && !isDropIn(replacementTerm))
      throw new InconsistencyError(
        400,
        'NOT_A_DROP_IN',
        `“${replacementTerm.slice(0, 60)}${replacementTerm.length > 60 ? '…' : ''}” cannot stand where the retired term stood: a replacement term is a short name-like phrase (at most ${REPLACEMENT_TERM_MAX_WORDS} words and ${REPLACEMENT_TERM_MAX_CHARS} characters, no sentence punctuation), such as “Mehrana al-Azraq” or “Qishen”. Put a longer account in explanation, and leave replacementTerm empty when nothing can stand in the term’s place.`,
      );
    if (explanation.length > EXPLANATION_MAX_CHARS)
      throw new InconsistencyError(
        400,
        'EXPLANATION_TOO_LONG',
        `The explanation is ${explanation.length} characters, more than ${EXPLANATION_MAX_CHARS}: say what replaced the terms in a sentence or two, and leave the detail on the authority pages.`,
      );
    return {
      ...d,
      subject: tidy(d.subject),
      terms,
      authorityPageIds,
      replacementTerm,
      explanation,
      aliases: [...new Set((d.aliases ?? []).map(tidy).filter((x) => x !== ''))],
      note: (d.note ?? '').trim(),
    };
  }

  /**
   * I1.4 (ADR 0103, part 1): the declared terms that are the name or an alias of an existing current page (a page's
   * title, its display name, an alias, its Canonical Display Name, the Subject part of a templated name, or a current
   * character's name): retiring one would flag every mention of a living page ("Kamil al-Sahra"). Free: the tree and
   * the consistency world.
   */
  async termsNamingPages(
    projectId: string,
    terms: readonly string[],
  ): Promise<{ readonly term: string; readonly pages: readonly { id: string; name: string }[] }[]> {
    if (terms.length === 0) return [];
    let g: { w: World; inScope: ReadonlyMap<string, unknown> } | null = null;
    try {
      g = await this.withGeneration(projectId, (x) => ({ w: x.w, inScope: x.inScope }));
    } catch {
      g = null; // the pack's consistency rules are not approved yet: the tree alone answers
    }
    const wanted = new Map<string, string>();
    for (const t of terms) {
      const k = treeNameKey(tidy(t));
      if (k !== '') wanted.set(k, t);
    }
    const hits = new Map<string, Map<string, string>>();
    const hit = (term: string, id: string, name: string) => {
      if (g && !this.inCurrentCanon(g.w, id, g.inScope)) return;
      const m = hits.get(term) ?? new Map<string, string>();
      m.set(id, name);
      hits.set(term, m);
    };
    let rows: { node_id: string; name: string; field: string; display: string | null }[] = [];
    try {
      rows = this.d.db
        .prepare(
          `SELECT m.node_id, m.name, m.field, n.display_name AS display FROM tree_names m
           JOIN tree_nodes n ON n.project_id = m.project_id AND n.id = m.node_id
           WHERE m.project_id = ?`,
        )
        .all(projectId) as typeof rows;
    } catch {
      rows = [];
    }
    for (const r of rows) {
      const forms = [r.name];
      // A templated name's Subject: "Azar-Shahr - Polity" names Azar-Shahr.
      const dash = r.name.indexOf(' - ');
      if (r.field !== 'alias' && dash > 0) forms.push(r.name.slice(0, dash));
      for (const f of forms) {
        const term = wanted.get(treeNameKey(f.replace(/^\[[A-Z]+\]\s*/u, '').trim()));
        if (term) hit(term, r.node_id, r.display ?? r.name);
      }
    }
    if (g)
      for (const t of terms) {
        for (const id of g.w.names.get(nameKeyOf(t)) ?? []) hit(t, id, g.w.page(id).name);
      }
    return [...hits].map(([term, pages]) => ({
      term,
      pages: [...pages].map(([id, name]) => ({ id, name })).slice(0, 10),
    }));
  }

  /** I1.4 (ADR 0103, part 1): refuses a declaration whose terms name a current page, unless the owner said so. */
  async refuseNameTerms(projectId: string, terms: readonly string[], allow: boolean): Promise<void> {
    if (allow) return;
    const named = await this.termsNamingPages(projectId, terms);
    if (named.length === 0) return;
    throw new InconsistencyError(
      409,
      'TERM_IS_A_NAME',
      `${named
        .map((n) => `“${n.term}” is the name of ${n.pages.map((p) => p.name).join(', ')}`)
        .join(
          '; ',
        )}: retiring it would flag every mention of a current page. Retire the description itself, or rename the page first.`,
      { terms: named },
    );
  }

  /**
   * The subject a new declaration names: the character whose identity page or set holds an authority page (its own
   * subject), else a character of that name, else the name itself (with its aliases).
   */
  async resolveDeclarationSubject(
    projectId: string,
    d: DeclarationInput,
  ): Promise<{ subject: string; identityPageId: string | null }> {
    let w: World;
    try {
      w = (await this.lock.run(projectId, () => this.generation(projectId))).w;
    } catch {
      // The pack's consistency rules are not approved yet: kept as the owner wrote it, resolved when the audit reads it.
      return { subject: d.subject, identityPageId: d.identityPageId ?? null };
    }
    if (d.identityPageId && w.byIdentity.has(d.identityPageId))
      return { subject: d.subject, identityPageId: d.identityPageId };
    for (const p of d.authorityPageIds) {
      const owner = w.ownerOf(p);
      if (owner) return { subject: d.subject, identityPageId: owner };
    }
    const k = nameKeyOf(d.subject);
    const ids = [...(w.names.get(k) ?? [])];
    return { subject: d.subject, identityPageId: ids.length === 1 ? ids[0]! : null };
  }

  /**
   * I1.4 (ADR 0103, part 6): the titles pages no longer have (the tree's recorded name changes, the lifecycle's
   * previous names, the owner renames of templated titles), each with its page's current title. A title counts only while
   * no page has it now (by its name, its name without the prefix, or its Subject part), and only when it is at least two
   * words: a lone word is a name, never a citation of a title.
   */
  formerTitles(projectId: string): { pageId: string; old: string; current: string }[] {
    const strip = (n: string) => n.replace(/^\[[A-Z]+\]\s*/u, '').trim();
    const db = this.d.db;
    const rows: { pageId: string; old: string }[] = [];
    const read = <T>(sql: string, ...args: unknown[]): T[] => {
      try {
        return db.prepare(sql).all(...args) as T[];
      } catch {
        return []; // a table this bridge does not have yet
      }
    };
    for (const r of read<{ node_id: string; old_value: string | null }>(
      `SELECT node_id, old_value FROM tree_log WHERE project_id = ? AND change = 'updated' AND field = 'name'`,
      projectId,
    )) {
      try {
        const v = r.old_value ? (JSON.parse(r.old_value) as unknown) : null;
        if (typeof v === 'string') rows.push({ pageId: r.node_id, old: v });
      } catch {
        // not JSON: left out
      }
    }
    for (const r of read<{ page_id: string; previous_name: string }>(
      'SELECT page_id, previous_name FROM lifecycle_records WHERE project_id = ?',
      projectId,
    ))
      rows.push({ pageId: r.page_id, old: r.previous_name });
    for (const r of read<{ subject_id: string; old_name: string }>(
      `SELECT subject_id, old_name FROM pack_renames WHERE project_id = ? AND state = 'done' AND subject_kind = 'owner'`,
      projectId,
    ))
      if (r.old_name.includes(' - ')) rows.push({ pageId: r.subject_id, old: r.old_name });
    const nodes = read<{ id: string; raw_name: string; display_name: string }>(
      'SELECT id, raw_name, display_name FROM tree_nodes WHERE project_id = ?',
      projectId,
    );
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const taken = new Set<string>();
    for (const n of nodes)
      for (const x of [n.raw_name, n.display_name, strip(n.raw_name)]) {
        taken.add(textKey(x));
        const dash = x.indexOf(' - ');
        if (dash > 0) taken.add(textKey(x.slice(0, dash)));
      }
    const out = new Map<string, { pageId: string; old: string; current: string }>();
    for (const r of rows) {
      const old = strip(r.old);
      const node = byId.get(r.pageId);
      if (!node) continue; // the page is gone: nothing to cite it by now
      const current = node.display_name;
      if (old === '' || textKey(old) === textKey(current) || taken.has(textKey(old))) continue;
      if (old.split(/\s+/u).length < 2) continue;
      out.set(`${r.pageId}\u0001${textKey(old)}`, { pageId: r.pageId, old, current });
    }
    return [...out.values()].sort((a, b) => a.old.localeCompare(b.old) || a.pageId.localeCompare(b.pageId));
  }

  /**
   * I1.4 (ADR 0103, part 6): every current-canon passage that cites a page by a title it no longer has (the audit's
   * `stale_page_name`), with the current title as its Fix. Found through the full-text index (the old title as a
   * phrase), then in each block or field: never where the text says it is a former title ("formerly …", "renamed
   * from …"), never inside a longer title that is current, never in a pre-rewrite section. Free.
   */
  async stalePageNameItems(projectId: string): Promise<StaleNameAuditItem[] | null> {
    const former = this.formerTitles(projectId);
    if (former.length === 0) return [];
    return this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const w = g.w;
      const read = pageUnits(this.d.db, 'indexed');
      const slicer = new Slicer();
      const out: StaleNameAuditItem[] = [];
      const seen = new Set<string>();
      const FORMER =
        /\b(?:formerly|previously|once|old(?:er)?\s+(?:name|title)|renamed\s+from|was\s+called|then\s+called)\b[^.;]{0,40}$/iu;
      for (const t of former) {
        const holding = await runSliced(this.pagesHolding(projectId, [t.old]), slicer);
        const pattern = new RegExp(
          `(?<![\\p{L}\\p{N}])${t.old.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')}(?![\\p{L}\\p{N}])`,
          'giu',
        );
        for (const pageId of [...holding].sort()) {
          if (slicer.due()) await slicer.turn();
          if (!this.inCurrentCanon(w, pageId, g.inScope)) continue;
          const units = read(projectId, pageId);
          const nonCurrent = new Set(
            this.passagesOf(w, units, pageId)
              .filter((p) => p.nonCurrent)
              .map((p) => p.unit),
          );
          const info = w.page(pageId);
          for (const u of units) {
            if (nonCurrent.has(u)) continue;
            let n = -1;
            for (const m of u.text.matchAll(pattern)) {
              n++;
              const at = m.index;
              // The current title starting here (the old one is its beginning): no citation of the old one.
              if (u.text.slice(at, at + t.current.length).toLowerCase() === t.current.toLowerCase()) continue;
              if (FORMER.test(u.text.slice(Math.max(0, at - 60), at))) continue;
              const where = u.unit === 'fact' ? `field:${u.field ?? ''}` : `block:${u.blockId ?? ''}`;
              const key = `${pageId}:${where}:${textKey(t.old)}:${n}`;
              if (seen.has(key)) continue;
              seen.add(key);
              out.push({
                code: 'stale_page_name',
                key,
                pageId,
                documentId: u.unit === 'fact' ? null : u.documentId,
                blockId: u.unit === 'fact' ? null : u.blockId,
                field: u.unit === 'fact' ? u.field : null,
                message: `${info.name} cites “${m[0]}”, a title ${t.pageId === pageId ? 'this page' : w.page(t.pageId).name || t.current} no longer has: it is now “${t.current}”.`,
                from: m[0],
                to: t.current,
                occurrence: n,
                evidence: {
                  oldTitle: t.old,
                  currentTitle: t.current,
                  citedPageId: t.pageId,
                  excerpt: clip(u.text, 400),
                  ...(u.section ? { section: u.section } : {}),
                },
              });
            }
          }
        }
      }
      return out;
    });
  }

  /** Part 1: every finding of the active declarations (the audit's `retired_descriptions` category). Free. */
  async retiredItems(projectId: string): Promise<RetiredAuditItem[] | null> {
    if (this.store.declarations(projectId, { activeOnly: true }).length === 0) return [];
    return this.lock.run(projectId, () => this.retiredItemsOf(projectId));
  }

  private async retiredItemsOf(projectId: string): Promise<RetiredAuditItem[]> {
    // I1.1: the generation the sweeps keep (the world, the subjects of the active declarations, the scope).
    const { w, subjects, inScope } = await this.generation(projectId);
    const names = this.nameIndex(w, subjects);
    const suppressed = this.store.suppressed(projectId);
    // I1.2 (ADR 0097, 0b): a decision also holds by the passage's words, so it survives the passage moving or a new id.
    const matches = this.store.suppressedMatches(projectId);
    const read = pageUnits(this.d.db, 'indexed');
    const slicer = new Slicer();
    const out: RetiredAuditItem[] = [];
    const seen = new Set<string>();
    for (const s of subjects) {
      for (const decl of s.declarations) {
        const authorities = decl.authorityPageIds.map((id) => ({ id, name: w.page(id).name }));
        const holding = await runSliced(this.pagesHolding(projectId, decl.terms), slicer);
        for (const pageId of [...holding].sort()) {
          if (slicer.due()) await slicer.turn();
          if (this.pageExclusion(w, inScope, pageId)) continue;
          const own = this.ownPage(w, s, pageId);
          const authority = s.authorityPageIds.has(pageId);
          const accept = this.acceptor(w, s, pageId);
          const info = w.page(pageId);
          // The page's units are read whole (`all`): a turn inside the loop never leaves a statement open.
          for (const p of this.passagesOf(w, read(projectId, pageId), pageId)) {
            if (slicer.due()) await slicer.turn();
            if (p.nonCurrent && this.leaveOutPreRewrite(w)) continue;
            const found: { term: string; text: string; kind: MentionKind; start: number }[] =
              p.unit.unit === 'fact'
                ? // A sidebar field describes the page's own subject: on the subject's own pages only.
                  own
                  ? findTerms(p.text, decl.terms).map((m) => ({
                      ...m,
                      kind:
                        isRetirementStatement(p.text) || isRetirementStatement(p.unit.field ?? '')
                          ? ('retirement' as const)
                          : /\b(?:not|never|no longer)\b[^,;]{0,30}$/iu.test(p.text.slice(0, m.start))
                            ? ('negated' as const)
                            : ('plain' as const),
                    }))
                  : []
                : retiredMentions(p.text, decl.terms, names, accept, w.compiled.words);
            for (const m of found) {
              // The authority pages' own statements that the term is retired are what the declaration rests on.
              if (authority && m.kind === 'retirement') continue;
              const key = `${decl.id}:${p.id}:${textKey(m.term)}`;
              if (
                seen.has(key) ||
                suppressed.has(retiredItemKey(key)) ||
                matches.has(retiredMatchKey(decl.id, m.term, p.text))
              )
                continue;
              seen.add(key);
              const code: RetiredCode =
                m.kind === 'plain' ? 'retired_description' : 'retired_description_negated';
              const where = p.unit.section
                ? ` (${p.unit.section})`
                : p.unit.field
                  ? ` (${p.unit.field})`
                  : '';
              const how =
                m.kind === 'negated'
                  ? ' (negated: check that the sentence still reads right)'
                  : m.kind === 'retirement'
                    ? ' (it says the term is retired: check whether this page should)'
                    : '';
              out.push({
                code,
                key,
                pageId,
                documentId: p.unit.documentId,
                blockId: p.unit.blockId,
                message: `${info.name}${where} describes ${s.name} as “${m.text}”, a retired description${decl.replacementTerm ? ` (now: ${decl.replacementTerm})` : decl.explanation ? ` (${clip(decl.explanation, 120)})` : ''}${how}: “${clip(p.text, 200)}”`,
                evidence: {
                  itemKey: retiredItemKey(key),
                  matchKey: retiredMatchKey(decl.id, m.term, p.text),
                  declarationId: decl.id,
                  subject: s.name,
                  subjectKey: s.key,
                  term: m.term,
                  text: m.text,
                  kind: m.kind,
                  passageId: p.id,
                  excerpt: clip(p.text, 1000),
                  section: p.unit.section,
                  field: p.unit.unit === 'fact' ? p.unit.field : null,
                  lifecycle: info.lifecycle,
                  pageName: info.name,
                  authorityPages: authorities,
                  // I1.4 (ADR 0103, part 1): only the drop-in is ever substituted; the explanation is for reading.
                  replacementTerm: decl.replacementTerm,
                  explanation: decl.explanation,
                  onAuthorityPage: authority,
                },
              });
            }
          }
        }
      }
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------- I1.1: generations

  /**
   * I1.2 (ADR 0097): runs `fn` on the project's current generation (its cached consistency world, subjects and scope),
   * holding the project's lock: the legacy-date and clean-up scans, the declarations and the priorities read the same
   * world the sweeps do, never a build of their own. The generation is immutable: what `fn` returns may be read after.
   */
  async withGeneration<T>(
    projectId: string,
    fn: (g: {
      readonly w: World;
      readonly subjects: readonly Subject[];
      readonly inScope: ReadonlyMap<string, unknown>;
    }) => T | Promise<T>,
  ): Promise<T> {
    return this.lock.run(projectId, async () => fn(await this.generation(projectId)));
  }

  /**
   * A3: runs `fn` as one run of the project (a scan calling {@link withGeneration} page by page): the world's stamp,
   * worked out on every call, is quicker within it, and the same (Consistency.stampRun).
   */
  async scanRun<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const c = this.d.consistency;
    return c.stampRun ? c.stampRun(projectId, fn) : fn();
  }

  /** I1.2 (part 2c): the identity index of a generation (every name each subject goes by), made once per generation. */
  private identityOf(g: Generation): ReturnType<typeof identityIndex> {
    const renames = this.renames(g.w.projectId);
    const key = sha1(JSON.stringify(renames)).slice(0, 16);
    const kept = this.identities.get(g);
    if (kept && kept.key === key) return kept.index;
    const index = identityIndex(g.w, renames);
    this.identities.set(g, { key, index });
    return index;
  }

  /** The key of a scope (the pages in scope), made once per map. */
  private scopeKey(inScope: ReadonlyMap<string, unknown>): string {
    let k = this.scopeKeys.get(inScope);
    if (k === undefined) {
      k = sha1([...inScope.keys()].join(',')).slice(0, 16);
      this.scopeKeys.set(inScope, k);
    }
    return k;
  }

  /** The digest of a subject's passages on its authority pages only (I1.2, part 5: "its authority changed"). */
  static authorityDigestOf(passages: readonly Passage[]): string {
    return Inconsistencies.digestOf(passages.filter((p) => p.authority));
  }

  /**
   * The project's generation: kept while the consistency world's stamp, the active declarations and the scope are
   * unchanged, else built again (the world, then the subjects). Called holding the project's lock.
   */
  private async generation(projectId: string): Promise<Generation> {
    const stamp = this.d.consistency.worldStamp ? await this.d.consistency.worldStamp(projectId) : null;
    const decls = this.store.declarations(projectId, { activeOnly: true });
    const index = this.d.consistency.d.appraisal.index;
    const inScope = index.pages(projectId);
    const baseKey =
      stamp === null
        ? `once:${randomUUID()}`
        : sha1(
            [
              PASSAGES_VERSION,
              DIGEST_SCHEME,
              stamp,
              sha1(JSON.stringify(decls)),
              this.scopeKey(inScope),
            ].join('\u0001'),
          ).slice(0, 24);
    // I1.4 (ADR 0103, part 5): the owner pages that are subjects (prioritised or reported) are part of the key; a change
    // to them alone keeps the world and its scope.
    const ownerPages = this.store.ownerSubjectPages(projectId);
    const key = stamp === null ? baseKey : `${baseKey}:${sha1(ownerPages.join(',')).slice(0, 12)}`;
    const kept = this.generations.get(projectId);
    if (kept && kept.key === key) return kept;
    const w = kept && kept.baseKey === baseKey ? kept.w : await this.d.consistency.world(projectId);
    const subjects = this.subjects(w, decls, ownerPages);
    const g: Generation = {
      key,
      baseKey,
      owners: new Map(),
      kept: stamp !== null,
      w,
      subjects,
      inScope,
      env: sha1(
        JSON.stringify([
          PASSAGES_VERSION,
          DIGEST_SCHEME,
          index.state?.(projectId)?.builtAt ?? null,
          this.leaveOutPreRewrite(w),
          w.compiled.nonCurrent,
        ]),
      ).slice(0, 16),
      candidates: new Map(),
      fingerprints: new Map(),
      digests: new Map(),
      rows: new Map(),
    };
    if (g.kept) {
      // A new generation (a new snapshot among its causes): the page pieces' histories are read again.
      if (this.generations.get(projectId)?.key !== g.key)
        for (const k of [...this.histories.keys()])
          if (k.startsWith(`${projectId}:`)) this.histories.delete(k);
      this.generations.set(projectId, g);
    } else this.generations.delete(projectId);
    return g;
  }

  /**
   * I1.1: every subject's digest worked out and stored, in the background after the full-text index changed (or a
   * declaration did): a subject at a time, each holding the project's lock only for itself (a tool call waits for one
   * subject at most), sliced. A subject whose fingerprint is unchanged keeps its stored digest. Stops when `signal` is
   * aborted. Never for a sandbox project.
   */
  async precompute(
    projectId: string,
    o: { readonly signal?: AbortSignal } = {},
  ): Promise<{
    readonly subjects: number;
    /** Subjects whose passages were worked out (the others kept their digest: fingerprint unchanged, or cached). */
    readonly computed: number;
    readonly ms: number;
  } | null> {
    if (this.d.runsFor?.(projectId) === false) return null;
    const t0 = Date.now();
    let keys: string[];
    try {
      keys = await this.lock.run(projectId, async () =>
        (await this.generation(projectId)).subjects.map((s) => s.key),
      );
    } catch {
      // No world (no snapshot yet, the pack's consistency rules not approved): nothing to work out.
      return null;
    }
    let computed = 0;
    const slicer = new Slicer();
    for (const key of keys) {
      if (o.signal?.aborted) break;
      await this.lock.run(projectId, async () => {
        const g = await this.generation(projectId);
        const s = g.subjects.find((x) => x.key === key);
        if (!s || g.digests.has(s.key)) return;
        const before = this.workedOut;
        await runSliced(this.digestSteps(g, s, this.store.digests(projectId)), slicer);
        computed += this.workedOut - before;
      });
    }
    if (!o.signal?.aborted)
      await this.lock.run(projectId, async () => {
        const g = await this.generation(projectId);
        this.store.pruneDigests(projectId, new Set(g.subjects.map((s) => s.key)));
      });
    return { subjects: keys.length, computed, ms: Date.now() - t0 };
  }

  // ============================================================================================ Part 2: sweeps

  /**
   * The next subjects due, I1.2 (ADR 0097, part 5) in priority order: those put at the front (the owner's pane or
   * `inconsistency_prioritise`), then those whose authority pages changed since they were checked, then those never
   * checked, then those whose passages changed elsewhere. By name within each; the cursor holds the place.
   */
  async queue(projectId: string, o: { readonly limit: number; readonly cursor?: string }): Promise<Obj> {
    // P1 (ADR 0095): a sandbox project has no sweep queue, even while the owner has made it visible to agents.
    if (this.d.runsFor?.(projectId) === false)
      return {
        subjects: [],
        nextCursor: null,
        scanned: 0,
        totalSubjects: 0,
        note: 'This project is a sandbox kept in the background: it has no sweep queue.',
      };
    const after = o.cursor ? decodeCursor(o.cursor) : null;
    return this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const subjects = g.subjects;
      const checks = this.store.checks(projectId);
      const priorities = this.store.priorities(projectId);
      // I1.1: the stored digests (worked out in the background) compared with the checks; one missing, outdated or of
      // another digest scheme is worked out here, sliced. I1.2: each with its authority pages' own digest.
      const stored = this.store.digests(projectId);
      const slicer = new Slicer();
      const digestOf = (s: Subject) => runSliced(this.digestSteps(g, s, stored), slicer);
      // The buckets: 0 prioritised, 1 authority changed, 2 never checked, 3 changed elsewhere (the rest are not due).
      const ranked: { s: Subject; b: number }[] = [];
      for (const s of subjects) {
        if (slicer.due()) await slicer.turn();
        const c = checks.get(s.key);
        if (priorities.has(s.key)) ranked.push({ s, b: 0 });
        else if (!c) ranked.push({ s, b: 2 });
        else {
          const d = await digestOf(s);
          if (c.authorityDigest !== null && d.authorityDigest !== c.authorityDigest) ranked.push({ s, b: 1 });
          else if (d.digest !== c.digest) ranked.push({ s, b: 3 });
        }
      }
      const order = (x: { s: Subject; b: number }) => `${x.b}\u0001${textKey(x.s.name)}\u0001${x.s.key}`;
      ranked.sort((a, b) => order(a).localeCompare(order(b)));
      const from = after
        ? ranked.findIndex(
            (x) => order(x).localeCompare(`${after.b ?? 0}\u0001${after.n}\u0001${after.k}`) > 0,
          )
        : 0;
      const due: Obj[] = [];
      let last: { s: Subject; b: number } | null = null;
      let scanned = 0;
      const rest = from < 0 ? [] : ranked.slice(from);
      for (const x of rest) {
        if (due.length >= o.limit) break;
        if (slicer.due()) await slicer.turn();
        last = x;
        scanned++;
        const s = x.s;
        const { digest, passages } = await digestOf(s);
        const c = checks.get(s.key);
        const p = priorities.get(s.key);
        due.push({
          subject: s.name,
          key: s.key,
          ...(s.identityPageId ? { identityPageId: s.identityPageId } : {}),
          digest,
          passages,
          retiredDescriptions: s.declarations.length,
          why:
            x.b === 0
              ? `put at the front by ${p!.by}${p!.reason ? `: ${p!.reason}` : ''}`
              : x.b === 1
                ? 'its authority pages changed since it was checked'
                : x.b === 2
                  ? 'never checked'
                  : 'its passages changed elsewhere since it was checked',
          ...(c ? { lastChecked: { at: c.checkedAt, by: c.principalLabel, run: c.run } } : {}),
        });
      }
      const more = last !== null && rest.indexOf(last) < rest.length - 1;
      return {
        subjects: due,
        nextCursor: more && last ? encodeCursor({ b: last.b, n: textKey(last.s.name), k: last.s.key }) : null,
        scanned,
        totalSubjects: subjects.length,
        note:
          due.length === 0
            ? more
              ? 'None due in this stretch: call again with nextCursor.'
              : 'Nothing is due: every subject was checked since its passages last changed.'
            : 'Read each with inconsistency_subject_context, report only from evidence, then inconsistency_mark_checked with the digest you read.',
      };
    });
  }

  /** I1.2 (ADR 0097, part 5): puts subjects at the front of the queue (until they are next marked checked). Audited. */
  async prioritise(
    projectId: string,
    list: readonly string[],
    reason: string,
    by: { readonly principalId: string; readonly label: string },
  ): Promise<Obj[]> {
    // I1.4 (ADR 0103, part 5): an owner page too (a polity, place, institution, event or conflict).
    const subjectsOf = await this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      return list.map((q) => this.subjectFor(g, q));
    });
    const out: Obj[] = [];
    for (const s of subjectsOf) {
      this.store.prioritise(projectId, s.key, reason.trim(), by.label);
      out.push({ subject: s.name, key: s.key });
    }
    this.d.audit?.(by.principalId, 'inconsistency.prioritise', null, undefined, {
      projectId,
      subjects: out.map((x) => x.key),
      reason: reason.trim(),
    });
    return out;
  }

  /** A subject's whole context for a sweep: authority pages, every passage that mentions it, the owner's decisions. */
  async context(projectId: string, q: string, o: ContextOptions): Promise<Obj> {
    return this.lock.run(projectId, () => this.contextOf(projectId, q, o));
  }

  private async contextOf(projectId: string, q: string, o: ContextOptions): Promise<Obj> {
    const g = await this.generation(projectId);
    const w = g.w;
    const s = this.subjectFor(g, q);
    const include = new Set(o.include ?? []);
    const slicer = new Slicer();
    // I1.1: each page of offset paging reads the cached passages, worked out once per fingerprint and scope.
    const r = await runSliced(this.resultSteps(g, s, include), slicer);
    const { passages, excluded } = r;
    // The digest is always of the default scope (what the queue compares), whatever `include` asked for.
    const { digest } = await runSliced(this.digestSteps(g, s, this.store.digests(projectId)), slicer);
    r.sorted ??= [...passages].sort(
      (a, b) => Number(b.authority) - Number(a.authority) || a.pageName.localeCompare(b.pageName),
    );
    // C1.1 (ADR 0099, addendum 10): narrowed by page, by authority or elsewhere, or by a word or phrase.
    const term = o.term ? normText(o.term) : '';
    const filtered =
      o.page || o.where || term
        ? r.sorted.filter(
            (p) =>
              (!o.page || p.pageId === o.page || textKey(p.pageName) === textKey(o.page)) &&
              (!o.where || (o.where === 'authority') === p.authority) &&
              (!term || ` ${normText(p.text)} `.includes(` ${term} `)),
          )
        : r.sorted;
    const page = filtered.slice(o.offset, o.offset + o.limit);
    // I1.2 (ADR 0097, part 2): each passage's evidence: when it changed (the snapshots), its dates, the people it names.
    // The identity index is kept with the generation; the evidence is worked out a passage at a time, sliced. C1.1: the
    // changedAt of a passage already listed comes from the subject's cached passages.
    const changed = await this.changedAts(projectId, page, (r.changed ??= new Map()));
    const map = this.eraMap();
    const index = this.identityOf(g);
    const evidence = new Map<string, Obj>();
    for (const p of page) {
      if (slicer.due()) await slicer.turn();
      const dates = datesOf(w, p.text, map);
      const people = namesIn(index, p.text).map((n) => ({
        name: n.name,
        resolvesTo: n.resolvesTo.map((h) => ({ key: h.subjectKey, subject: h.subject, via: h.via })),
      }));
      evidence.set(p.id, {
        ...(this.d.pieceHistory ? changedView(changed.get(p.id)) : {}),
        ...(dates.length > 0 ? { dates } : {}),
        ...(people.length > 0 ? { people } : {}),
      });
    }
    this.settleFixes(projectId);
    const decisions = this.store.decisions(projectId, { subjectKey: s.key });
    const reports = this.store.reports(projectId, { subjectKey: s.key });
    // I1.3 (ADR 0102): the owner's answers about this subject still awaiting corrections or action.
    const ownerAnswers = decisions
      .filter((d) => d.decision === 'answered')
      .map((d) => this.answerView(projectId, d.itemKey))
      .filter((x) => Object.keys(x).length > 0);
    return {
      subject: {
        key: s.key,
        name: s.name,
        ...(s.identityPageId ? { identityPageId: s.identityPageId } : {}),
        names: s.names,
        // I1.2 (part 2c): every name the subject goes by (names, aliases, display name, titled aliases, renames).
        identity: [
          ...new Map(
            [...index]
              .filter(([, hits]) => hits.some((h) => h.subjectKey === s.key))
              .map(([k, hits]) => [
                k,
                {
                  key: k,
                  via: hits.find((h) => h.subjectKey === s.key)!.via,
                  // C1.1 (ADR 0099, addendum 9): an office several people hold is always shared.
                  shared: hits.length > 1 || isSharedOffice(k),
                  ...(isSharedOffice(k) ? { office: true } : {}),
                },
              ]),
          ).values(),
        ].slice(0, 100),
      },
      digest,
      authorityPages: [...s.authorityPageIds].map((id) => {
        const p = w.page(id);
        return {
          id,
          name: p.name,
          lifecycle: p.lifecycle,
          why: id === s.identityPageId ? 'identity page' : 'declared in a retired description',
        };
      }),
      retiredDescriptions: s.declarations.map((d) => ({
        id: d.id,
        terms: d.terms,
        replacementTerm: d.replacementTerm,
        explanation: d.explanation,
        authorityPageIds: d.authorityPageIds,
        note: d.note,
      })),
      passages: page.map((p) => ({
        passageId: p.id,
        page: { id: p.pageId, name: p.pageName },
        lifecycle: p.lifecycle,
        ...(p.section ? { section: p.section } : {}),
        ...(p.field ? { field: p.field } : {}),
        excerpt: p.text,
        ...(p.authority ? { authority: true } : {}),
        ...(!p.mentions ? { namesSubject: false } : {}),
        ...evidence.get(p.id),
      })),
      total: filtered.length,
      ...(filtered !== r.sorted
        ? {
            filter: {
              ...(o.page ? { page: o.page } : {}),
              ...(o.where ? { where: o.where } : {}),
              ...(o.term ? { term: o.term } : {}),
            },
            unfiltered: passages.length,
          }
        : {}),
      nextOffset: o.offset + page.length < filtered.length ? o.offset + page.length : null,
      excluded,
      ...(ownerAnswers.length > 0 ? { ownerAnswers } : {}),
      ownerDecisions: decisions.map(decisionView),
      reports: reports.map((r) => ({
        id: r.id,
        state: r.state,
        kind: r.kind,
        ...(r.basis ? { basis: r.basis } : {}),
        aspect: r.aspect,
        conflict: r.conflict,
        passages: r.passages.map((p) => ({ passageId: p.passageId, role: p.role })),
        ...(r.answer ? { answer: r.answer } : {}),
        ...(r.linkedItem ? { answering: r.linkedItem } : {}),
      })),
      rules:
        'The owner’s answers (ownerAnswers) beat every other rule: file the corrections they await first (answering). Then decide in order: identity (two names of one person are no conflict) → valid dates (a date the calendar refuses loses) → established over legacy (a current date over an archive era) → newer (by changedAt) → consensus (two or more Authoritative pages) → otherwise ask a question. Check sums (48,000 may be 2 × 24,000). Report only from these passages; cite a passage from any current-canon page when it is what decides (the page that withdraws or decides, with its pageId); never a side without a passage; never edit pages; mark the subject checked with this digest when done.',
    };
  }

  /**
   * Part 2, as I1.2 (ADR 0097, part 3) widened it: one agent's report, with its kind, its decided side and the basis it
   * was decided on, checked and deduplicated, recorded for the owner. Never changes a page.
   *
   * - `stale`: a passage behind the subject's authority page (the decided side is on it; basis `owner` by default).
   * - `authority_outdated`: the authority page itself is behind (the decided side elsewhere).
   * - `internal`: one page against itself. `unowned`: a subject with no authority page.
   * - `question`: no side decided; the owner answers on the pane (its own cap).
   *
   * The bridge checks the passages, the basis (`newer` by the snapshots' changedAt, `valid` by the calendar,
   * `canon_date`, `consensus` by the pages, `owner` by the authority pages and the owner's answers), refuses two names
   * of one person as two sides, and a figure that may be a total of the other side's (unless `notATotal`).
   */
  async report(projectId: string, who: Reporter, i: ReportInput): Promise<StoredReport> {
    const now = this.d.now();
    const run = runOf(who, i.run, now);
    const kind: ReportKind = i.kind ?? 'stale';
    const question = kind === 'question';
    const max = question
      ? (this.d.questionsPerRunMax?.() ?? DEFAULT_QUESTIONS_PER_RUN)
      : this.d.reportsPerRunMax();
    const used = this.store.countInRun(projectId, who.principalId, run, { questions: question });
    if (used >= max)
      throw new InconsistencyError(
        429,
        question ? 'QUESTION_CAP_REACHED' : 'REPORT_CAP_REACHED',
        question
          ? `This run (${run}) has asked ${used} questions, the most one run may ask (INCONSISTENCY_QUESTIONS_PER_RUN_MAX, ${max}). Nothing was recorded.`
          : `This run (${run}) has made ${used} reports, the most one run may make (INCONSISTENCY_REPORTS_PER_RUN_MAX, ${max}). Nothing was recorded: stop reporting and mark what you checked.`,
        { run, max },
      );
    const aspect = tidy(i.aspect);
    const conflict = tidy(i.conflict);
    const reasoning = i.reasoning.trim();
    if (aspect === '' || conflict === '' || reasoning === '')
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A report needs its aspect, the conflict and the reasoning.',
      );
    const questionText = tidy(i.question ?? '');
    if (question && questionText === '')
      throw new InconsistencyError(
        400,
        'NO_QUESTION',
        'A question asks the owner something: write it (question).',
      );
    // I1.4 (ADR 0103, part 11): a question the owner can read at a glance; the sides are its options.
    if (question && (questionText.length > QUESTION_MAX_CHARS || sentenceCount(questionText) > 1))
      throw new InconsistencyError(
        400,
        'QUESTION_TOO_LONG',
        `The question is ${questionText.length > QUESTION_MAX_CHARS ? `${questionText.length} characters` : `${sentenceCount(questionText)} sentences`}: ask it in one sentence of at most ${QUESTION_MAX_CHARS} characters, naming only what the owner chooses between (the sides are the options: never list them in it). Put what the owner needs to know in context (at most ${CONTEXT_MAX_CHARS} characters) and your reasoning in reasoning. Nothing was recorded.`,
        { length: questionText.length, max: QUESTION_MAX_CHARS },
      );
    const contextText = tidy(i.context ?? '');
    if (contextText.length > CONTEXT_MAX_CHARS)
      throw new InconsistencyError(
        400,
        'CONTEXT_TOO_LONG',
        `The context is ${contextText.length} characters: keep it to at most ${CONTEXT_MAX_CHARS}, only what the owner needs to know to answer (each side's passage is shown with it, whole). Put the rest in reasoning. Nothing was recorded.`,
        { length: contextText.length, max: CONTEXT_MAX_CHARS },
      );
    const { g, w, s, passages, cited } = await this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const s = this.subjectFor(g, i.subject);
      const r = await runSliced(this.resultSteps(g, s, new Set()));
      // I1.3 (ADR 0102, part 2): a passage that is not the subject's own (the page that withdraws or decides,
      // wherever it is) is found by its id anywhere in current canon.
      const own = new Set(r.passages.map((p) => p.id));
      const elsewhere = i.passages.filter((p) => !own.has(p.passageId));
      const cited =
        elsewhere.length > 0
          ? await runSliced(this.citedSteps(g, s, elsewhere))
          : { found: new Map<string, Passage>(), notCanon: [] as string[] };
      return { g, w: g.w, s, passages: r.passages, cited };
    });
    const byId = new Map(passages.map((p) => [p.id, p]));
    for (const [id, p] of cited.found) byId.set(id, p);
    if (cited.notCanon.length > 0)
      throw new InconsistencyError(
        409,
        'PASSAGE_NOT_CANON',
        `${cited.notCanon.join(', ')}: not on a current-canon page (Authoritative, outside the archives and the governance pages, not a pre-rewrite section). Nothing was recorded.`,
        { notCanon: cited.notCanon },
      );
    const missing = i.passages.filter((p) => !byId.has(p.passageId)).map((p) => p.passageId);
    if (missing.length > 0)
      throw new InconsistencyError(
        409,
        'PASSAGE_NOT_FOUND',
        `${missing.join(', ')}: not a current passage of ${s.name}, nor of any current-canon page (a page changed, or it is out of scope). Nothing was recorded: read inconsistency_subject_context again.`,
        { missing },
      );
    const ids = i.passages.map((p) => p.passageId);
    if (new Set(ids).size !== ids.length)
      throw new InconsistencyError(400, 'INVALID_REPORT', 'A passage is named twice.');
    // The roles: the decided side ("authority", or "decided"), the losing side ("stale", or "losing"), a question's sides.
    const roleOf = (r: InputRole): 'authority' | 'stale' | 'side' =>
      r === 'decided' || r === 'authority' ? 'authority' : r === 'losing' || r === 'stale' ? 'stale' : 'side';
    const roled = i.passages.map((p) => ({ ...p, role: roleOf(p.role) }));
    const authority = roled.filter((p) => p.role === 'authority');
    const stale = roled.filter((p) => p.role === 'stale');
    const sides = roled.filter((p) => p.role === 'side');
    if (question) {
      const sideCount = new Set(sides.map((p) => p.side?.trim() || p.passageId)).size;
      if (authority.length > 0 || stale.length > 0 || sides.length < 2 || sideCount < 2)
        throw new InconsistencyError(
          400,
          'INVALID_REPORT',
          'A question decides no side: name at least two passages, each with role "side" (passages with one `side` label are one side; at least two sides).',
        );
    } else if (authority.length === 0 || stale.length === 0 || sides.length > 0)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A report names its decided side (role "decided" or "authority") and its losing side (role "losing" or "stale"), at least one passage each, from evidence. Ask a question (kind "question") when you cannot decide.',
      );
    // I1.3 (ADR 0102): a report acting on the owner's answer to a question (`answering`): the answer decides it.
    const parent = i.answering ? this.answeredParent(projectId, i.answering, s, question) : null;
    const basis: Basis | null = parent
      ? 'owner'
      : question
        ? null
        : (i.basis ?? (kind === 'stale' ? 'owner' : null));
    if (!question && !basis)
      throw new InconsistencyError(
        400,
        'NO_BASIS',
        'Say what decided it (basis): newer, valid, canon_date, consensus or owner.',
      );
    const authorityPageId =
      i.authorityPageId ??
      (kind === 'stale' ? null : byId.get((authority[0] ?? sides[0])!.passageId)!.pageId);
    if (!authorityPageId)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A stale report names its authority page (authorityPageId).',
      );
    if (kind === 'stale') {
      const wrongPage = authority.filter((p) => byId.get(p.passageId)!.pageId !== authorityPageId);
      if (wrongPage.length > 0)
        throw new InconsistencyError(
          400,
          'AUTHORITY_MISMATCH',
          `${wrongPage.map((p) => p.passageId).join(', ')}: an authority passage is on the authority page only (${authorityPageId}).`,
        );
      const authorityInfo = w.page(authorityPageId);
      if (authorityInfo.lifecycle !== null && authorityInfo.lifecycle !== 'Authoritative')
        throw new InconsistencyError(
          400,
          'AUTHORITY_NOT_CANON',
          `${authorityInfo.name} is ${authorityInfo.lifecycle}: an authority page is Authoritative.`,
        );
    }
    if (kind === 'authority_outdated' && !stale.some((p) => byId.get(p.passageId)!.authority))
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'authority_outdated: the losing side is on one of the subject’s authority pages.',
      );
    if (kind === 'internal' && new Set(roled.map((p) => byId.get(p.passageId)!.pageId)).size !== 1)
      throw new InconsistencyError(400, 'INVALID_REPORT', 'internal: every passage is on the same page.');
    if (kind === 'unowned' && s.identityPageId !== null)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        `unowned: ${s.name} has an identity page; report it as stale or authority_outdated.`,
      );
    if (parent && parent.answer.kind !== 'other') {
      const awaiting = parent.rows.filter((r) => r.state === 'pending');
      const off = stale.filter(
        (p) =>
          !awaiting.some(
            (r) => r.passageId === p.passageId || normHash(r.text) === normHash(byId.get(p.passageId)!.text),
          ),
      );
      if (off.length > 0)
        throw new InconsistencyError(
          409,
          'NOT_AWAITING',
          `${off.map((p) => p.passageId).join(', ')}: not a losing passage of ${parent.key} still awaiting its correction (${awaiting.map((r) => r.passageId).join(', ') || 'none'}). Nothing was recorded.`,
          { awaiting: awaiting.map((r) => r.passageId) },
        );
    }
    for (const p of sides)
      if (p.correction !== undefined && tidy(p.correction) === tidy(byId.get(p.passageId)!.text))
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: the correction is the passage as it stands.`,
        );
    for (const p of stale) {
      const text = byId.get(p.passageId)!.text;
      if (p.correction === undefined || tidy(p.correction) === '')
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: a losing passage carries its suggested correction (the passage rewritten).`,
        );
      if (tidy(p.correction) === tidy(text))
        throw new InconsistencyError(
          400,
          'NO_CORRECTION',
          `${p.passageId}: the correction is the passage as it stands.`,
        );
    }
    // I1.2 (part 2c): two names of one person are no conflict.
    if (i.names) {
      const index = this.identityOf(g);
      const [a, b] = i.names.map((n) => resolveIdentity(index, n));
      const same = a!.find((x) => b!.some((y) => y.subjectKey === x.subjectKey));
      if (same && a!.length === 1 && b!.length === 1)
        throw new InconsistencyError(
          409,
          'SAME_PERSON',
          `“${i.names[0]}” and “${i.names[1]}” are both ${same.subject} (${a![0]!.via}; ${b![0]!.via}): one person, not two. Nothing was recorded.`,
          { subject: same.subjectKey, names: i.names },
        );
    }
    const text = (xs: readonly { passageId: string }[]) => xs.map((p) => byId.get(p.passageId)!.text);
    // I1.2 (part 3): a figure that may be a total of the other side's is not a contradiction until it is checked.
    if (!i.notATotal) {
      const sum = question
        ? possibleTotal(text(sides.slice(0, 1)), text(sides.slice(1)))
        : possibleTotal(text(authority), text(stale));
      if (sum)
        throw new InconsistencyError(
          409,
          'POSSIBLE_TOTAL',
          `${sum.how}: one side may count a total the other counts in parts. Check that both count the same thing; pass notATotal: true if they do. Nothing was recorded.`,
          sum,
        );
    }
    let evidence: Obj = {};
    if (basis && !parent)
      evidence = await this.checkBasis(
        w,
        s,
        basis,
        authority.map((p) => byId.get(p.passageId)!),
        stale.map((p) => byId.get(p.passageId)!),
      );
    const aspectKey = textKey(aspect);
    const staleIds = (question ? sides : stale).map((p) => p.passageId).sort();
    const dedupeKey = sha1([s.key, aspectKey, ...staleIds].join('\u0001')).slice(0, 24);
    // Deduplicated by the passages and the conflict: the same stale passage reported for the same aspect, open,
    // intentional or dismissed, is refused. I1.2 (ADR 0097, 0b): also by the passages' normalised words.
    const staleHashes = new Set(staleIds.map((id) => normHash(byId.get(id)!.text)));
    const standing = this.store
      .reports(projectId, { subjectKey: s.key, states: ['open', 'intentional', 'dismissed', 'not_now'] })
      .find(
        (r) =>
          r.id !== parent?.report.id &&
          (r.dedupeKey === dedupeKey ||
            (textKey(r.aspect) === aspectKey &&
              r.passages.some(
                (p) =>
                  (p.role === 'stale' || p.role === 'side') &&
                  (staleIds.includes(p.passageId) || staleHashes.has(normHash(p.text))),
              ))),
      );
    if (standing)
      throw new InconsistencyError(
        409,
        'DUPLICATE_REPORT',
        this.store.decision(projectId, `ir:${standing.id}`)?.decision === 'answered'
          ? `This matches report ${standing.id}, which the owner answered: file its corrections with answering: "ir:${standing.id}" (basis owner). Nothing was recorded.`
          : `This matches report ${standing.id} (${standing.state === 'not_now' ? 'closed for now by the owner, until its passages change' : standing.state}${standing.state === 'open' ? ', awaiting the owner' : standing.state === 'not_now' ? '' : ', decided by the owner'}): nothing was recorded.`,
        { report: standing.id, state: standing.state },
      );
    // A retired-description item on the same passage: the rule already reports it, or the owner decided it.
    const ruleKeys = [...this.store.suppressed(projectId)].filter((k) => k.startsWith('rd:'));
    const matchKeys = [...this.store.suppressedMatches(projectId)];
    const ruleHit = parent
      ? undefined
      : (staleIds.find((id) => ruleKeys.some((k) => k.includes(`:${id}:`))) ??
        staleIds.find((id) => {
          const h = normHash(byId.get(id)!.text);
          return matchKeys.some(
            (k) =>
              (k.startsWith('rd:') && k.endsWith(`:h:${h}`)) ||
              k === reportMatchKey(s.key, aspect, byId.get(id)!.text),
          );
        }));
    if (ruleHit)
      throw new InconsistencyError(
        409,
        'DECIDED_BY_OWNER',
        `${ruleHit}: the owner marked a finding on this passage (or the same words elsewhere) intentional or dismissed; nothing was recorded.`,
      );
    const auditStore = this.d.audits?.()?.store;
    if (auditStore) {
      const open = auditStore.list(projectId, {
        code: [...RETIRED_CODES],
        state: 'open',
        acknowledged: 'include',
        limit: 1000,
      }).findings;
      const dup = open.find(
        (f) => typeof f.evidence.passageId === 'string' && staleIds.includes(f.evidence.passageId),
      );
      if (dup)
        throw new InconsistencyError(
          409,
          'DUPLICATE_OF_RULE',
          `The retired-description check already reports ${String(dup.evidence.passageId)} (finding ${dup.id}): nothing was recorded.`,
        );
    }
    const stored: ReportPassage[] = roled.map((x): ReportPassage => {
      const p = byId.get(x.passageId)!;
      const ev = (evidence.passages as Record<string, Obj> | undefined)?.[p.id];
      return {
        passageId: p.id,
        role: x.role,
        pageId: p.pageId,
        pageName: p.pageName,
        lifecycle: p.lifecycle,
        documentId: p.documentId,
        blockId: p.blockId,
        field: p.field,
        section: p.section,
        text: p.text,
        ...((x.role === 'stale' || x.role === 'side') && x.correction
          ? { correction: x.correction.trim() }
          : {}),
        ...(x.role === 'side' && x.side?.trim() ? { side: x.side.trim().slice(0, 80) } : {}),
        ...(typeof ev?.changedAt === 'string' ? { changedAt: ev.changedAt } : {}),
      };
    });
    // I1.4 (ADR 0103, part 11): each side of a question carries its passage's block as the owner reads it.
    if (question) {
      const pages = new Map<string, Awaited<ReturnType<World['reader']['load']>>>();
      for (let n = 0; n < stored.length; n++) {
        const p = stored[n]!;
        if (p.role !== 'side' || !p.blockId) continue;
        if (!pages.has(p.pageId)) {
          try {
            pages.set(p.pageId, await w.reader.load(p.pageId));
          } catch {
            pages.set(p.pageId, null);
          }
        }
        const body = pages.get(p.pageId)?.body;
        if (!body || body.documentId !== p.documentId) continue;
        const top = topBlockOf(body.blocks, p.blockId);
        if (top) stored[n] = { ...p, blocks: [viewBlock(top)] };
      }
    }
    const r = this.store.addReport(projectId, {
      subject: s.name,
      subjectKey: s.key,
      aspect,
      conflict,
      reasoning,
      authorityPageId,
      passages: stored,
      dedupeKey,
      principalId: who.principalId,
      principalLabel: who.label,
      run,
      kind,
      basis,
      question: question ? questionText : null,
      linkedItem: parent?.key ?? null,
      context: contextText,
    });
    // I1.3: the corrections it carries are the answer's awaited corrections (each losing passage's own row).
    if (parent && parent.answer.kind !== 'other')
      for (const p of stale) {
        const row = parent.rows.find(
          (x) =>
            x.state === 'pending' &&
            (x.passageId === p.passageId || normHash(x.text) === normHash(byId.get(p.passageId)!.text)),
        )!;
        this.store.suggestCorrection(projectId, parent.key, row.passageId, {
          correction: p.correction!.trim(),
          by: who.label,
          reportId: r.id,
        });
      }
    this.d.audit?.(who.principalId, 'inconsistency.report', r.id, undefined, {
      projectId,
      subject: s.key,
      aspect,
      kind,
      basis,
      passages: staleIds,
      run,
      ...(parent ? { answering: parent.key } : {}),
    });
    return r;
  }

  /** I1.3 (ADR 0102): the answered item a report acts on, checked (answered, awaiting, the same subject). */
  private answeredParent(
    projectId: string,
    ref: string,
    s: Subject,
    question: boolean,
  ): { key: string; report: StoredReport; answer: ReportAnswer; rows: StoredCorrection[] } {
    const key = ref.startsWith('ir:') ? ref : `ir:${ref}`;
    const report = this.store.report(projectId, key.slice(3));
    const d = this.store.decision(projectId, key);
    if (!report || !report.answer || d?.decision !== 'answered')
      throw new InconsistencyError(
        409,
        'NOT_ANSWERED',
        `${key} is not a question the owner answered that still awaits its corrections (read ownerAnswers in inconsistency_subject_context). Nothing was recorded.`,
      );
    if (report.subjectKey !== s.key)
      throw new InconsistencyError(
        400,
        'OTHER_SUBJECT',
        `${key} is about ${report.subject}, not ${s.name}. Nothing was recorded.`,
      );
    if (question)
      throw new InconsistencyError(
        400,
        'INVALID_REPORT',
        'A report acting on the owner’s answer decides: it is not a question. Nothing was recorded.',
      );
    return { key, report, answer: report.answer, rows: this.store.corrections(projectId, key) };
  }

  /** The recorded renames of characters (done), as the identity index reads them. */
  private renames(projectId: string): Rename[] {
    try {
      return (
        this.d.db
          .prepare(
            `SELECT subject_id, old_name, new_name FROM pack_renames WHERE project_id = ? AND state = 'done' AND subject_kind = 'character'`,
          )
          .all(projectId) as { subject_id: string; old_name: string; new_name: string }[]
      ).map((r) => ({ subjectId: r.subject_id, oldName: r.old_name, newName: r.new_name }));
    } catch {
      return [];
    }
  }

  /** The passages' changedAt (from the snapshots), by passage id; memoised per page piece. */
  private async changedAts(
    projectId: string,
    list: readonly Passage[],
    known?: Map<string, ChangedAt>,
  ): Promise<Map<string, ChangedAt>> {
    const out = new Map<string, ChangedAt>();
    const h = this.d.pieceHistory;
    if (!h) return out;
    const slicer = new Slicer();
    for (const p of list) {
      if (slicer.due()) await slicer.turn();
      // C1.1 (ADR 0099, addendum 10): a passage's changedAt is kept with the subject's cached passages.
      const had = known?.get(p.id);
      if (had) {
        out.set(p.id, had);
        continue;
      }
      const k = `${projectId}:${p.pageId}:${p.field !== null ? '' : (p.documentId ?? '')}`;
      let s = this.histories.get(k);
      if (!s) {
        let raw: readonly HistoryState[];
        try {
          raw = await h(projectId, p.pageId, { documentId: p.field !== null ? null : p.documentId });
        } catch {
          raw = [];
        }
        s = normalisedHistory(raw);
        this.histories.set(k, s);
        // Bounded: the oldest piece's history goes first.
        while (this.histories.size > HISTORY_CACHE_PIECES)
          this.histories.delete(this.histories.keys().next().value!);
      }
      const c = changedAtIn(p.text, s);
      known?.set(p.id, c);
      out.set(p.id, c);
    }
    return out;
  }

  /** Checks a report's basis against the evidence; refused with what is missing. Returns the evidence it read. */
  private async checkBasis(
    w: World,
    s: Subject,
    basis: Basis,
    decided: readonly Passage[],
    losing: readonly Passage[],
  ): Promise<Obj> {
    const map = this.eraMap();
    if (basis === 'newer') {
      const c = await this.changedAts(w.projectId, [...decided, ...losing]);
      const key = (p: Passage) => changeKey(c.get(p.id) ?? { changedAt: null, noHistory: true });
      const dk = decided.map(key);
      const lk = losing.map(key);
      if (dk.some((x) => x === null) || lk.some((x) => x === null))
        throw new InconsistencyError(
          409,
          'NEWER_UNPROVEN',
          'The snapshots do not show when each passage changed (no history of a page): “newer” cannot be checked. Decide on another basis, or ask a question.',
        );
      const oldestDecided = Math.min(...(dk as number[]));
      const newestLosing = Math.max(...(lk as number[]));
      if (!(oldestDecided > newestLosing))
        throw new InconsistencyError(
          409,
          'NEWER_UNPROVEN',
          'The decided side is not newer than the losing side by the snapshots (read each passage’s changedAt in the context): decide on another basis, or ask a question.',
          {
            changedAt: Object.fromEntries([...c].map(([k, v]) => [k, v])),
          },
        );
      return { passages: Object.fromEntries([...c].map(([k, v]) => [k, v])) };
    }
    if (basis === 'valid' || basis === 'canon_date') {
      const marks = (p: Passage) => datesOf(w, p.text, map);
      const dv = decided.flatMap(marks);
      const lv = losing.flatMap(marks);
      if (basis === 'valid') {
        // I1.4: a partial date (day and month, no year) is neither read nor refused: it proves nothing either way.
        const refused = (m: { status: string }) => m.status === 'invalid' || m.status === 'legacy';
        if (!dv.some((m) => m.status === 'valid') || dv.some(refused) || !lv.some(refused))
          throw new InconsistencyError(
            409,
            'VALID_UNPROVEN',
            '“valid”: every date of the decided side is one the calendar reads, and the losing side holds a date it refuses or a legacy one. That is not so here.',
            { decided: dv, losing: lv },
          );
      } else if (!dv.some((m) => m.status === 'valid') || lv.length === 0)
        throw new InconsistencyError(
          409,
          'CANON_DATE_UNPROVEN',
          '“canon_date”: the decided side states a date the calendar reads, and the losing side a different one.',
          { decided: dv, losing: lv },
        );
      return {};
    }
    if (basis === 'consensus') {
      const pagesOf = (xs: readonly Passage[]) =>
        new Set(xs.filter((p) => w.page(p.pageId).lifecycle === 'Authoritative').map((p) => p.pageId));
      const d = pagesOf(decided);
      const l = new Set(losing.map((p) => p.pageId));
      if (d.size < 2 || d.size <= l.size)
        throw new InconsistencyError(
          409,
          'CONSENSUS_UNPROVEN',
          `“consensus”: the decided side stands on at least two Authoritative pages, more than the losing side (here ${d.size} against ${l.size}).`,
        );
      return {};
    }
    // owner: the decided side is on the subject's authority pages (the owner's own), or the owner answered it before.
    const answered = this.store
      .reports(w.projectId, { subjectKey: s.key })
      .some(
        (r) =>
          r.answer &&
          r.passages.some(
            (p) => p.role === 'authority' && decided.some((x) => normHash(x.text) === normHash(p.text)),
          ),
      );
    if (!decided.every((p) => s.authorityPageIds.has(p.pageId)) && !answered)
      throw new InconsistencyError(
        409,
        'OWNER_UNPROVEN',
        '“owner”: the decided side is on the subject’s authority pages (its identity page, or a page the owner named), or the owner answered it before.',
      );
    return {};
  }

  private eraMap(): EraMapEntry[] {
    return (
      parseEraMapSafe(this.d.eraMap?.() ?? DEFAULT_LEGACY_ERA_MAP) ?? parseEraMapSafe(DEFAULT_LEGACY_ERA_MAP)!
    );
  }

  /** Part 2: marks subjects checked at the digest the agent read (a later change makes them due again). */
  async markChecked(
    projectId: string,
    who: Reporter,
    list: readonly { readonly subject: string; readonly digest?: string | undefined }[],
    runIn?: string,
  ): Promise<Obj[]> {
    const run = runOf(who, runIn, this.d.now());
    const out = await this.lock.run(projectId, async () => {
      const g = await this.generation(projectId);
      const stored = this.store.digests(projectId);
      const slicer = new Slicer();
      const marked: Obj[] = [];
      for (const x of list) {
        const s = this.subjectFor(g, x.subject);
        const now = await runSliced(this.digestSteps(g, s, stored), slicer);
        const digest = x.digest ?? now.digest;
        // I1.2 (part 5): the authority pages' own digest, so a later change to them puts the subject first.
        this.store.markChecked(
          projectId,
          s.key,
          digest,
          { principalId: who.principalId, label: who.label, run },
          digest === now.digest ? now.authorityDigest : null,
        );
        marked.push({
          subject: s.name,
          key: s.key,
          digest,
          ...(digest !== now.digest
            ? { dueAgain: true, why: 'its passages changed after you read them: it stays in the queue' }
            : {}),
        });
      }
      return marked;
    });
    this.d.audit?.(who.principalId, 'inconsistency.mark_checked', null, undefined, {
      projectId,
      run,
      subjects: out.map((o) => o.key),
    });
    return out;
  }

  /** The owner's decisions, as agents read them (intentional and dismissed items are never reported again). */
  agentDecisions(projectId: string, o: { readonly subject?: string; readonly decision?: Decision }): Obj {
    this.settleFixes(projectId);
    const want: Decision[] | null = o.decision
      ? o.decision === 'intentional' || o.decision === 'dismissed'
        ? ['intentional', 'dismissed']
        : [o.decision]
      : null;
    const list = this.store.decisions(projectId, { ...(want ? { decisions: want } : {}) });
    const filtered = o.subject
      ? list.filter(
          (d) =>
            d.subjectKey === o.subject ||
            textKey(d.subject) === textKey(o.subject!) ||
            d.subjectKey === `page:${o.subject}`,
        )
      : list;
    return {
      decisions: filtered.slice(0, 500).map((d) => ({
        ...decisionView(d),
        ...(d.decision === 'answered' ? this.answerView(projectId, d.itemKey) : {}),
      })),
      total: filtered.length,
    };
  }

  /**
   * I1.3 (ADR 0102): an answered question as agents read it: the owner's answer in their own words, the side decided,
   * and the losing passages still awaiting their corrections (file them with inconsistency_report's `answering`).
   */
  private answerView(projectId: string, itemKey: string): Obj {
    const r = this.store.report(projectId, itemKey.slice(3));
    if (!r?.answer) return {};
    const rows = this.store.corrections(projectId, itemKey);
    const kind = r.answer.kind ?? 'side';
    return {
      item: itemKey,
      question: r.question ?? `${r.aspect}: ${r.conflict}`,
      answer: {
        kind,
        ...(kind === 'other' ? { ownerWords: r.answer.note } : r.answer.note ? { note: r.answer.note } : {}),
        by: r.answer.by,
        at: r.answer.at,
      },
      ...(kind === 'side'
        ? {
            decided: r.passages
              .filter((p) => p.role === 'authority')
              .map((p) => ({
                passageId: p.passageId,
                page: { id: p.pageId, name: p.pageName },
                excerpt: p.text,
              })),
            awaitingCorrection: rows
              .filter((c) => c.state === 'pending')
              .map((c) => ({
                passageId: c.passageId,
                page: { id: c.pageId, name: c.pageName },
                excerpt: c.text,
                ...(c.correction ? { correctionFiled: c.correction } : {}),
              })),
          }
        : {}),
      ...(kind === 'other'
        ? {
            sides: r.passages.map((p) => ({
              passageId: p.passageId,
              page: { id: p.pageId, name: p.pageName },
              excerpt: p.text,
            })),
            followUps: this.store.linkedReports(projectId, itemKey).map((x) => `ir:${x.id}`),
          }
        : {}),
      instruction:
        kind === 'side'
          ? 'The owner decided this. Report each losing passage still awaiting its correction as kind "stale", answering this item (basis owner), the decided passages as the decided side, each losing passage with its correction. Never argue the answer.'
          : 'The owner’s words decide this: act on them before any other rule. Report what they make stale (answering this item, basis owner), each losing passage with its correction; cite the page that decides wherever it is.',
    };
  }

  // ============================================================================================ I1.2: decided sides

  /**
   * I1.2 (ADR 0097, part 3): the owner flips a report's decided side: the losing passages become the decided side and
   * the decided ones lose (each needs a correction before its Fix; the pane asks). Basis `owner`. Audited.
   */
  flip(projectId: string, key: string, actor: string): StoredReport {
    const r = this.openReport(projectId, key);
    if (r.kind === 'question')
      throw new InconsistencyError(409, 'IS_A_QUESTION', 'A question has no decided side: answer it.');
    const passages = r.passages.map((p) => {
      const { correction: _c, ...rest } = p;
      void _c;
      return { ...rest, role: p.role === 'authority' ? ('stale' as const) : ('authority' as const) };
    });
    this.store.setReportSide(projectId, r.id, { passages, basis: 'owner', flipped: !r.flipped });
    // I1.3 (ADR 0102): the new losing side, each passage its own correction (none yet: the owner writes it, or the
    // next sweep files it).
    this.store.setCorrections(projectId, `ir:${r.id}`, this.rowsOf(r, passages));
    this.d.audit?.(actor, 'inconsistency.flip', key, { basis: r.basis }, { projectId, flipped: !r.flipped });
    return this.store.report(projectId, r.id)!;
  }

  /**
   * I1.2 (ADR 0097, part 3), as I1.3 (ADR 0102, part 1) widened it: the owner answers a question (or overrules a
   * report). Every answer is an owner decision the sweep reads, with the owner's words:
   *
   * - `side` ("This side is right"): the passages named are the decided side, every other passage loses, each its own
   *   correction row (pre-filled with the agent's correction when it gave one) with its own Fix or Edit and apply. The
   *   item is `answered` (awaiting corrections) until every losing passage is corrected or changed; the subject goes to
   *   the front of the sweep queue, and the next sweep files the missing corrections (`answering`).
   * - `both` ("Both stand: not a conflict"): Not a conflict, with the owner's note.
   * - `other` ("Something else"): the owner's own words, which the next sweep acts on as its deciding instruction; the
   *   item is `answered` until the reports filed for it are settled.
   *
   * Audited.
   */
  answer(projectId: string, key: string, a: OwnerAnswer, actor: string): StoredReport {
    const r = this.openReport(projectId, key);
    const itemKey = `ir:${r.id}`;
    const at = new Date(this.d.now()).toISOString();
    const summary = `${r.aspect}: ${r.conflict}`;
    if (a.kind === 'both') {
      const note = (a.note ?? '').trim();
      this.store.setReportSide(projectId, r.id, {
        passages: r.passages,
        basis: r.basis,
        answer: { kind: 'both', side: [], note, by: actor, at },
      });
      this.decide(projectId, itemKey, 'intentional', note || 'Both stand: not a conflict.', actor);
      return this.store.report(projectId, r.id)!;
    }
    if (a.kind === 'other') {
      const text = a.text.trim();
      if (text === '')
        throw new InconsistencyError(400, 'SAY_WHAT', 'Say what is right (your words decide it).');
      this.store.setReportSide(projectId, r.id, {
        passages: r.passages,
        basis: r.basis,
        answer: { kind: 'other', side: [], note: text, by: actor, at },
      });
      this.store.setCorrections(projectId, itemKey, []);
      this.store.decide(projectId, {
        itemKey,
        source: 'agent',
        decision: 'answered',
        subject: r.subject,
        subjectKey: r.subjectKey,
        summary,
        note: text,
        matchKeys: this.matchKeysOfReport(r),
        by: actor,
      });
      this.store.prioritise(
        projectId,
        r.subjectKey,
        `The owner answered ${itemKey}: ${clip(text, 200)}`,
        actor,
      );
      this.d.audit?.(actor, 'inconsistency.answer', itemKey, undefined, { projectId, kind: 'other', text });
      this.resolved(projectId, itemKey);
      return this.store.report(projectId, r.id)!;
    }
    const ids = new Set(a.decided);
    if (ids.size === 0 || ![...ids].every((id) => r.passages.some((p) => p.passageId === id)))
      throw new InconsistencyError(400, 'NAME_THE_SIDE', 'Name the passage (or passages) that are right.');
    if (ids.size === r.passages.length)
      throw new InconsistencyError(
        400,
        'NAME_THE_SIDE',
        'Every passage is right: answer “Both stand: not a conflict” instead.',
      );
    const note = (a.note ?? '').trim();
    const passages = r.passages.map((p) => ({
      ...p,
      role: ids.has(p.passageId) ? ('authority' as const) : ('stale' as const),
    }));
    this.store.setReportSide(projectId, r.id, {
      passages,
      basis: 'owner',
      answer: { kind: 'side', side: [...ids], note, by: actor, at },
    });
    this.store.setCorrections(projectId, itemKey, this.rowsOf(r, passages));
    const decided = passages.filter((p) => p.role === 'authority');
    const words = `This side is right: ${decided.map((p) => `“${clip(p.text, 160)}” (${p.pageName})`).join('; ')}${note ? `. ${note}` : ''}`;
    this.store.decide(projectId, {
      itemKey,
      source: 'agent',
      decision: 'answered',
      subject: r.subject,
      subjectKey: r.subjectKey,
      summary,
      note: words,
      matchKeys: this.matchKeysOfReport(r),
      by: actor,
    });
    this.store.prioritise(
      projectId,
      r.subjectKey,
      `The owner answered ${itemKey}: ${passages.length - decided.length} losing passage(s) await their corrections.`,
      actor,
    );
    this.d.audit?.(actor, 'inconsistency.answer', itemKey, undefined, {
      projectId,
      kind: 'side',
      decided: [...ids],
      note,
    });
    this.resolved(projectId, itemKey);
    this.settleFixes(projectId);
    return this.store.report(projectId, r.id)!;
  }

  /** I1.3 (ADR 0102): a report's losing passages as correction rows (with the agent's correction, if it gave one). */
  private rowsOf(r: StoredReport, passages: readonly ReportPassage[] = r.passages) {
    return passages
      .filter((p) => p.role === 'stale')
      .map((p) => ({
        passageId: p.passageId,
        pageId: p.pageId,
        pageName: p.pageName,
        lifecycle: p.lifecycle,
        documentId: p.documentId,
        blockId: p.blockId,
        field: p.field,
        section: p.section,
        text: p.text,
        correction: p.correction ?? null,
        correctionBy: p.correction ? r.principalLabel : null,
      }));
  }

  private openReport(projectId: string, key: string): StoredReport {
    const id = key.startsWith('ir:') ? key.slice(3) : key;
    const r = this.store.report(projectId, id);
    if (!r) throw new InconsistencyError(404, 'ITEM_NOT_FOUND', `No report ${key}.`);
    const d = this.store.decision(projectId, `ir:${r.id}`);
    if (r.state !== 'open' || (d && d.decision !== 'fix_failed'))
      throw new InconsistencyError(409, 'NOT_OPEN', `This report is ${d?.decision ?? r.state}.`);
    return r;
  }

  // ============================================================================================ I1.2: agents' declarations

  /** The terms a declaration may hold: not on the stoplist, long enough (RETIRED_TERM_STOPLIST, RETIRED_TERM_MIN_LENGTH). */
  checkTerms(terms: readonly string[]): void {
    const stop = new Set(
      (this.d.retiredStoplist?.() ?? effectiveList('RETIRED_TERM_STOPLIST', null)).map((t) => normText(t)),
    );
    const min = this.d.retiredMinLength?.() ?? DEFAULT_RETIRED_TERM_MIN_LENGTH;
    const bad = terms
      .map((t) => tidy(t))
      .filter((t) => stop.has(normText(t)) || normText(t).replace(/ /g, '').length < min);
    if (bad.length > 0)
      throw new InconsistencyError(
        400,
        'TERM_TOO_GENERIC',
        `${bad.map((t) => `“${t}”`).join(', ')}: too generic to retire (on the stoplist, or shorter than ${min} letters). Retire the description itself (“blonde”, “blue-violet eyes”).`,
        { terms: bad, minLength: min },
      );
  }

  /**
   * I1.2 (ADR 0097, part 4): an agent declares a retired description it found (or made, rewriting): the subject, the
   * terms, what replaces them, and its basis (the authority pages that say so, and what changed on them). Recorded with
   * the agent; the nightly audit finds what still uses the terms; the owner lists, edits, disables or removes it.
   */
  async declareRetired(
    projectId: string,
    who: Reporter,
    i: {
      readonly subject: string;
      readonly terms: readonly string[];
      /** I1.4 (ADR 0103, part 1): a drop-in that can stand where the term stood, or nothing. */
      readonly replacementTerm?: string;
      /** I1.4: what replaced the terms, for people and agents. */
      readonly explanation?: string;
      /** Before I1.4: one field for both. Read as the explanation, and as the term too when it is a drop-in. */
      readonly replacement?: string;
      readonly basis: { readonly pages: readonly string[]; readonly change: string };
      readonly aliases?: readonly string[];
    },
  ): Promise<RetiredDeclaration> {
    this.checkTerms(i.terms);
    await this.refuseNameTerms(projectId, i.terms, false);
    if (tidy(i.basis.change) === '')
      throw new InconsistencyError(400, 'NO_BASIS', 'Say what changed on the basis pages (basis.change).');
    const { w, subjects } = await this.withGeneration(projectId, (g) => g);
    for (const id of i.basis.pages) {
      const p = w.page(id);
      if (p.lifecycle !== 'Authoritative' || p.area !== null)
        throw new InconsistencyError(
          400,
          'BASIS_NOT_CANON',
          `${p.name}: a basis page is an Authoritative page of current canon (it is ${p.area ?? p.lifecycle ?? 'not indexed'}).`,
        );
    }
    let identityPageId: string | null;
    try {
      identityPageId = this.resolveSubject(subjects, i.subject).identityPageId;
    } catch {
      identityPageId = null; // a subject that is no character: kept by its name
    }
    const input = this.checkDeclaration({
      subject: i.subject,
      identityPageId,
      authorityPageIds: i.basis.pages,
      terms: i.terms,
      replacementTerm:
        i.replacementTerm ?? (i.replacement !== undefined && isDropIn(i.replacement) ? i.replacement : ''),
      explanation: i.explanation ?? i.replacement ?? '',
      aliases: i.aliases ?? [],
      note: `Declared by ${who.label}: ${tidy(i.basis.change)}`,
      origin: 'agent',
      principalId: who.principalId,
      basis: { pages: [...i.basis.pages], change: tidy(i.basis.change) },
    });
    const resolved = await this.resolveDeclarationSubject(projectId, input);
    const d = this.store.addDeclaration(projectId, { ...input, ...resolved }, who.principalId);
    this.d.audit?.(who.principalId, 'inconsistency.declare_retired', d.id, undefined, {
      projectId,
      subject: d.subject,
      terms: d.terms,
      basis: d.basis,
    });
    return d;
  }

  /**
   * I1.2 (ADR 0097, part 4): candidates for a retired description: the words an earlier snapshot of the subject's
   * authority pages used that they no longer use (sentences gone, and their words not elsewhere on the pages now),
   * past the stoplist and the minimum length. Free: the snapshots and the index.
   */
  async retiredCandidates(projectId: string, q: string, o: { readonly since?: string } = {}): Promise<Obj> {
    const h = this.d.pieceHistory;
    if (!h)
      throw new InconsistencyError(503, 'NO_HISTORY', 'The snapshots are not available on this bridge.');
    const { w, subjects } = await this.withGeneration(projectId, (g) => g);
    const s = this.resolveSubject(subjects, q);
    const sinceMs = o.since ? Date.parse(o.since) : Number.NaN;
    const stop = new Set(
      (this.d.retiredStoplist?.() ?? effectiveList('RETIRED_TERM_STOPLIST', null)).map((t) => normText(t)),
    );
    const min = this.d.retiredMinLength?.() ?? DEFAULT_RETIRED_TERM_MIN_LENGTH;
    const read = pageUnits(this.d.db, 'indexed');
    const nameWords = new Set(s.names.flatMap((n) => normText(n).split(' ')));
    const out: Obj[] = [];
    const slicer = new Slicer();
    for (const pageId of s.authorityPageIds) {
      if (slicer.due()) await slicer.turn();
      const units = read(projectId, pageId).filter((u) => u.unit === 'text' || u.unit === 'heading');
      const nowText = units.map((u) => u.text).join('\n');
      const nowWords = new Set(normText(nowText).split(' '));
      const nowSentences = new Set(units.flatMap((u) => passageSentences(u.text)).map(normHash));
      for (const documentId of [
        ...new Set(units.map((u) => u.documentId).filter((x): x is string => x !== null)),
      ]) {
        const states = await h(projectId, pageId, { documentId });
        const then = Number.isNaN(sinceMs)
          ? states[states.length - 1]
          : (states.find((x) => x.takenAt <= sinceMs) ?? states[states.length - 1]);
        if (!then?.text) continue;
        const gone = passageSentences(then.text.replace(/\n+/g, '. ')).filter(
          (x) => !nowSentences.has(normHash(x)),
        );
        for (const sentence of gone) {
          const words = [...new Set(normText(sentence).split(' '))].filter(
            (x) =>
              x.length >= min && !stop.has(x) && !nowWords.has(x) && !nameWords.has(x) && !/^\d+$/u.test(x),
          );
          if (words.length === 0) continue;
          out.push({
            page: { id: pageId, name: w.page(pageId).name },
            snapshotAt: new Date(then.takenAt).toISOString(),
            sentence: clip(sentence, 400),
            terms: words.slice(0, 12),
          });
        }
      }
    }
    return {
      subject: { key: s.key, name: s.name },
      authorityPages: [...s.authorityPageIds].map((id) => ({ id, name: w.page(id).name })),
      candidates: out.slice(0, 200),
      note:
        out.length === 0
          ? 'No words of an earlier snapshot of its authority pages are gone from them.'
          : 'Words the authority pages used then and no longer use. Declare those that were retired (inconsistency_declare_retired), with what replaced them; ignore the rest.',
    };
  }

  // ============================================================================================ Part 3: the pane

  private findings(projectId: string, categories: string[]): Finding[] {
    const s = this.d.audits?.()?.store;
    if (!s) return [];
    return s.list(projectId, {
      category: categories,
      state: 'open',
      acknowledged: 'include',
      limit: 5000,
    }).findings;
  }

  /** Every item: the consistency findings, the retired-description findings and the agents' reports. */
  items(
    projectId: string,
    f: {
      readonly subject?: string;
      readonly source?: 'rule' | 'agent';
      readonly state?: 'open' | Decision | 'all';
      readonly limit: number;
      readonly offset: number;
    },
  ): { items: PaneItem[]; total: number; counts: Obj; subjects: { key: string; name: string }[] } {
    this.settleFixes(projectId);
    const decisions = new Map(this.store.decisions(projectId).map((d) => [d.itemKey, d]));
    const all: PaneItem[] = [];
    for (const x of this.findings(projectId, ['consistency'])) {
      const cid = typeof x.evidence.consistencyId === 'string' ? x.evidence.consistencyId : null;
      if (!cid) continue;
      const key = `cf:${cid}`;
      const d = decisions.get(key) ?? null;
      const ref = x.evidence.reference as Obj | undefined;
      const rest = (x.evidence.restatements as Obj[] | undefined) ?? [];
      const subject = typeof x.evidence.subject === 'string' ? x.evidence.subject : (x.pageName ?? '');
      all.push({
        key,
        source: 'rule',
        kind: 'consistency',
        subject,
        subjectKey: x.pageId ? `page:${x.pageId}` : '',
        state: stateOf(d),
        fixError: failedWith(d),
        summary: x.message,
        code: x.code,
        findingId: x.id,
        reportId: null,
        authority: ref && typeof ref.page === 'object' ? (ref.page as { id: string; name: string }) : null,
        passages: [
          ...(ref ? [{ ...ref, role: 'authority' as const }] : []),
          ...rest.map((r) => ({ ...r, role: 'stale' as const })),
        ],
        reasoning: null,
        agent: null,
        decision: d,
        fix: 'pick',
        createdAt: new Date(x.firstSeenAt).toISOString(),
      });
    }
    // I1.4 (ADR 0103, part 1): a sweep's correction of a passage a retired-description finding names (a stale report
    // filing the rewritten sentence) is the finding's suggestion when the declaration has no drop-in term.
    const filed = new Map<string, { correction: string; by: string }>();
    for (const r of this.store.reports(projectId, { states: ['open'] }))
      for (const p of r.passages)
        if (p.role === 'stale' && p.correction && !filed.has(p.passageId))
          filed.set(p.passageId, { correction: p.correction, by: r.principalLabel });
    for (const x of this.findings(projectId, ['retired_descriptions'])) {
      const e = x.evidence;
      const key = typeof e.itemKey === 'string' ? e.itemKey : `rd:${x.fingerprint}`;
      const d = decisions.get(key) ?? null;
      const excerpt = typeof e.excerpt === 'string' ? e.excerpt : '';
      // I1.4 (ADR 0103, part 1): only a drop-in term is substituted. A finding stored before I1.4 carries `replacement`
      // (possibly an explanation): it is read, never pasted.
      const term = typeof e.replacementTerm === 'string' ? e.replacementTerm : '';
      const explanation =
        typeof e.explanation === 'string'
          ? e.explanation
          : typeof e.replacement === 'string'
            ? e.replacement
            : '';
      const authorities = (e.authorityPages as { id: string; name: string }[] | undefined) ?? [];
      all.push({
        key,
        source: 'rule',
        kind: 'retired',
        subject: typeof e.subject === 'string' ? e.subject : '',
        subjectKey: typeof e.subjectKey === 'string' ? e.subjectKey : '',
        state: stateOf(d),
        fixError: failedWith(d),
        summary: x.message,
        code: x.code,
        findingId: x.id,
        reportId: null,
        authority: authorities[0] ?? null,
        passages: [
          ...authorities.map((a) => ({ page: a, role: 'authority' as const, excerpt: '' })),
          {
            role: 'stale' as const,
            passageId: e.passageId,
            page: { id: x.pageId, name: e.pageName ?? x.pageName },
            lifecycle: e.lifecycle ?? null,
            section: e.section ?? null,
            field: e.field ?? null,
            documentId: x.documentId,
            blockId: x.blockId,
            excerpt,
            term: e.text ?? e.term,
            ...(term === '' && typeof e.passageId === 'string' && filed.has(e.passageId)
              ? {
                  correction: filed.get(e.passageId)!.correction,
                  correctionBy: filed.get(e.passageId)!.by,
                }
              : term === '' && e.kind === 'plain'
                ? // I1.4 (ADR 0103, part 1): nothing can stand in the term's place: no correction until the sweep files
                  // one (or the owner writes it in Edit and apply).
                  {}
                : {
                    correction: suggestCorrection(
                      excerpt,
                      typeof e.text === 'string' ? e.text : typeof e.term === 'string' ? e.term : '',
                      term,
                      e.kind as MentionKind,
                    ),
                  }),
            // No drop-in: Fix has nothing to substitute; Edit and apply, or a sweep's correction, rewrites it.
            ...(term === '' && e.kind === 'plain' ? { noDropIn: true } : {}),
          },
        ],
        reasoning: term
          ? `Retired; now: ${term}.${explanation && explanation !== term ? ` ${explanation}` : ''}`
          : explanation
            ? `Retired. ${explanation} (No drop-in term: rewrite the sentence with Edit and apply, or let a sweep file its correction.)`
            : 'Retired.',
        agent: null,
        decision: d,
        fix: 'fix',
        negated: e.kind !== 'plain',
        createdAt: new Date(x.firstSeenAt).toISOString(),
      });
    }
    const reports = this.store.reports(projectId);
    const reportsById = new Map(reports.map((r) => [r.id, r]));
    const corrections = this.store.allCorrections(projectId);
    for (const r of reports) {
      const key = `ir:${r.id}`;
      const d = decisions.get(key) ?? null;
      // I1.3 (ADR 0102): a report filed for an answered question's corrections is shown in its question's item.
      const parent = r.linkedItem ? reportsById.get(r.linkedItem.slice(3)) : undefined;
      if (parent && parent.answer?.kind !== 'other') continue;
      const rows = corrections.get(key) ?? [];
      const rowOf = new Map(rows.map((c) => [c.passageId, c]));
      const followUps = reports.filter((x) => x.linkedItem === key).map((x) => `ir:${x.id}`);
      all.push({
        key,
        source: 'agent',
        kind: 'report',
        subject: r.subject,
        subjectKey: r.subjectKey,
        state: reportState(r, d, rows),
        fixError: failedWith(d) ?? rows.find((c) => c.state === 'pending' && c.error)?.error ?? null,
        summary: `${r.aspect}: ${r.conflict}`,
        code: null,
        findingId: null,
        reportId: r.id,
        authority: {
          id: r.authorityPageId,
          name: r.passages.find((p) => p.pageId === r.authorityPageId)?.pageName ?? r.authorityPageId,
        },
        // I1.2 (part 3): the decided side first, then the losing side (a question's sides as asked).
        passages: [...r.passages]
          .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])
          .map((p) => {
            const c = p.role === 'stale' ? rowOf.get(p.passageId) : undefined;
            const correction = c?.correction ?? p.correction;
            return {
              role: p.role,
              passageId: p.passageId,
              page: { id: p.pageId, name: p.pageName },
              lifecycle: p.lifecycle,
              section: p.section,
              field: p.field,
              documentId: p.documentId,
              blockId: p.blockId,
              excerpt: p.text,
              ...(correction ? { correction } : {}),
              ...(c
                ? { correctionState: c.state, ...(c.correctionBy ? { correctionBy: c.correctionBy } : {}) }
                : {}),
              ...(c?.error && c.state === 'pending' ? { error: c.error } : {}),
              ...(p.side ? { side: p.side } : {}),
              ...(p.blocks && p.blocks.length > 0 ? { blocks: p.blocks } : {}),
              ...(p.changedAt ? { changedAt: p.changedAt } : {}),
            };
          }),
        reasoning: r.reasoning,
        agent: r.principalLabel,
        decision: d,
        // A question has no losing side to fix until the owner answers it (I1.3: with a side).
        fix:
          r.kind === 'question' && (!r.answer || r.answer.kind === 'other' || r.answer.kind === 'both')
            ? null
            : 'fix',
        createdAt: r.createdAt,
        reportKind: r.kind,
        basis: r.basis,
        question: r.question,
        ...(r.context ? { context: r.context } : {}),
        ...(r.answer ? { answer: r.answer } : {}),
        flipped: r.flipped,
        ...(rows.length > 0 ? { corrections: rows.map(correctionView) } : {}),
        ...(rows.length > 1
          ? {
              progress: {
                done: rows.filter((c) => c.state === 'corrected' || c.state === 'changed').length,
                total: rows.length,
              },
            }
          : {}),
        ...(r.linkedItem
          ? {
              linked: {
                key: r.linkedItem,
                summary: parent ? `${parent.aspect}: ${parent.conflict}` : r.linkedItem,
              },
            }
          : {}),
        ...(followUps.length > 0 ? { followUps } : {}),
        ...sumsOf(r.passages),
      });
    }
    // A rule's item the owner decided whose finding is gone since (the nightly run no longer reports it: suppressed,
    // or fixed): kept from the decision, so it can be read and reopened.
    const listed = new Set(all.map((i) => i.key));
    for (const d of decisions.values()) {
      if (listed.has(d.itemKey) || d.source !== 'rule') continue;
      all.push({
        key: d.itemKey,
        source: 'rule',
        kind: d.itemKey.startsWith('cf:') ? 'consistency' : 'retired',
        subject: d.subject,
        subjectKey: d.subjectKey,
        state: stateOf(d),
        fixError: failedWith(d),
        summary: d.summary,
        code: null,
        findingId: null,
        reportId: null,
        authority: null,
        passages: [],
        reasoning: null,
        agent: null,
        decision: d,
        fix: null,
        createdAt: d.decidedAt,
      });
    }
    const subjects = new Map<string, string>();
    for (const i of all) if (i.subjectKey) subjects.set(i.subjectKey, i.subject);
    const want = f.state ?? 'open';
    const q = f.subject ? textKey(f.subject) : null;
    // I1.3 (ADR 0102): "open" lists what needs the owner, answered questions awaiting corrections with it.
    const filtered = all.filter(
      (i) =>
        (want === 'all' || i.state === want || (want === 'open' && i.state === 'answered')) &&
        (!f.source || i.source === f.source) &&
        (!q || i.subjectKey === f.subject || textKey(i.subject).includes(q)),
    );
    const counts: Obj = {
      open: 0,
      answered: 0,
      intentional: 0,
      not_now: 0,
      fixing: 0,
      fixed: 0,
      rule: 0,
      agent: 0,
    };
    for (const i of all) {
      counts[i.state] = Number(counts[i.state] ?? 0) + 1;
      if (i.state === 'open' || i.state === 'answered') counts[i.source] = Number(counts[i.source]) + 1;
    }
    return {
      items: filtered.slice(f.offset, f.offset + f.limit),
      total: filtered.length,
      counts,
      subjects: [...subjects]
        .map(([key, name]) => ({ key, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /** One item by its key (any state). */
  item(projectId: string, key: string): PaneItem {
    const all = this.items(projectId, { state: 'all', limit: 100_000, offset: 0 }).items;
    let found = all.find((i) => i.key === key);
    // I1.3: a report filed for an answered question's corrections is shown (and acted on) in its question's item.
    if (!found && key.startsWith('ir:')) {
      const linked = this.store.report(projectId, key.slice(3))?.linkedItem;
      if (linked) found = all.find((i) => i.key === linked);
    }
    if (!found)
      throw new InconsistencyError(404, 'ITEM_NOT_FOUND', `No inconsistency ${key} (it may be gone since).`);
    return found;
  }

  /**
   * I1.3 (ADR 0102, part 4): "Not a conflict" (`intentional`, with an optional note: both stand, never raised again for
   * these passages) or "Not now" (`not_now`: closed, raised again once its passages change). `dismissed`, from before
   * I1.3, is recorded as Not a conflict, which is what it meant. Audited.
   */
  decide(
    projectId: string,
    key: string,
    decision: 'intentional' | 'not_now' | 'dismissed',
    note: string,
    actor: string,
  ): StoredDecision {
    const as: 'intentional' | 'not_now' = decision === 'not_now' ? 'not_now' : 'intentional';
    const i = this.item(projectId, key);
    const before = this.store.decision(projectId, key);
    if (
      before?.decision === 'fixing' ||
      (i.kind === 'report' && this.store.corrections(projectId, key).some((c) => c.state === 'fixing'))
    )
      throw new InconsistencyError(409, 'FIX_RUNNING', 'Its Fix is still running: wait for it to finish.');
    const d = this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision: as,
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: note.trim(),
      matchKeys: this.matchKeysOf(projectId, i),
      by: actor,
    });
    if (i.reportId) this.store.setReportState(projectId, i.reportId, as);
    this.resolved(projectId, key);
    // The Audits page hides a rule finding the owner decided (its acknowledgement), as the pane does.
    if (i.findingId !== null)
      this.d
        .audits?.()
        ?.store.acknowledge(
          projectId,
          i.findingId,
          `${as === 'intentional' ? 'Not a conflict' : 'Not now'} on the Inconsistencies page${note.trim() ? `: ${note.trim()}` : ''}`,
          actor,
        );
    this.d.audit?.(actor, `inconsistency.${as}`, key, before, {
      projectId,
      note: note.trim(),
    });
    return d;
  }

  /** C1.1 (ADR 0099, part 4): `f` is told when an item is decided, or a fix of it starts. */
  onResolved(f: (projectId: string, key: string) => void): void {
    this.resolvedListeners.push(f);
  }

  private resolved(projectId: string, key: string): void {
    for (const f of this.resolvedListeners) f(projectId, key);
  }

  /**
   * C1.1 (ADR 0099, part 4): an item resolved from the clean-up pane (one underlying item): the clean-up's write of its
   * passage (`fixing` on its job, settled as a Fix) or the owner's "Not design history" there (`intentional`). Quiet
   * when the item is no longer open.
   */
  resolvedElsewhere(
    projectId: string,
    key: string,
    how:
      | { readonly kind: 'written'; readonly jobId: string | null; readonly proposalId: string | null }
      | { readonly kind: 'intentional'; readonly note: string },
    actor: string,
  ): void {
    let i: PaneItem;
    try {
      i = this.item(projectId, key);
    } catch {
      return;
    }
    if (i.state !== 'open') return;
    if (how.kind === 'intentional') {
      this.decide(projectId, key, 'intentional', how.note, actor);
      return;
    }
    // I1.4 (ADR 0103, part 2): a report is never closed whole by one write: its passages settle on their own rows (the
    // one the clean-up removed reads "changed" once the page is indexed again).
    if (i.kind === 'report') {
      this.settleFixes(projectId);
      return;
    }
    this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision: 'fixing',
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: 'removed by the current-canon clean-up',
      jobId: how.jobId,
      proposalId: how.proposalId,
      matchKeys: this.matchKeysOf(projectId, i),
      by: actor,
    });
    this.d.audit?.(actor, 'inconsistency.resolved_by_cleanup', key, undefined, {
      projectId,
      jobId: how.jobId,
      proposalId: how.proposalId,
    });
    this.settleFixes(projectId);
  }

  /** Undoes Intentional or Dismiss: the item is open again. */
  reopen(projectId: string, key: string, actor: string): void {
    const i = this.item(projectId, key);
    const before = this.store.decision(projectId, key);
    if (
      !before ||
      (before.decision !== 'intentional' && before.decision !== 'dismissed' && before.decision !== 'not_now')
    )
      throw new InconsistencyError(
        409,
        'NOT_DECIDED',
        'Only an item marked “Not a conflict” or “Not now” can be reopened.',
      );
    this.store.undecide(projectId, key);
    if (i.reportId) this.store.setReportState(projectId, i.reportId, 'open');
    if (i.findingId !== null) this.d.audits?.()?.store.unacknowledge(projectId, i.findingId);
    this.d.audit?.(actor, 'inconsistency.reopen', key, before, { projectId });
  }

  /** Fix: one job editing the stale passage to the owner's text (confirmed on the dashboard). */
  async fix(
    projectId: string,
    key: string,
    o: { readonly passageId?: string; readonly text: string },
    actor: string,
  ): Promise<Obj> {
    if (!this.fixer)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const i = this.item(projectId, key);
    if (i.fix !== 'fix')
      throw new InconsistencyError(
        409,
        'NOT_FIXABLE_HERE',
        'A consistency finding is fixed with “Pick the right value”.',
      );
    if (i.kind === 'report') return this.writeCorrection(projectId, i, { kind: 'fix', ...o }, actor);
    if (i.state !== 'open') throw new InconsistencyError(409, 'NOT_OPEN', `This item is ${i.state}.`);
    const stale = i.passages.filter((p) => p.role === 'stale');
    const p = o.passageId
      ? stale.find((x) => x.passageId === o.passageId)
      : stale.length === 1
        ? stale[0]
        : undefined;
    if (!p)
      throw new InconsistencyError(
        400,
        'NAME_THE_PASSAGE',
        'Name the stale passage to fix (this item has several).',
      );
    const before = typeof p.excerpt === 'string' ? p.excerpt : '';
    const after = o.text.replace(/\s+/g, ' ').trim();
    if (after === '' || after === tidy(before))
      throw new InconsistencyError(400, 'NOTHING_TO_CHANGE', 'The new text is the passage as it stands.');
    const page = p.page as { id: string; name: string };
    const r = await this.fixer(projectId, {
      pageId: page.id,
      pageName: page.name,
      documentId: (p.documentId as string | null | undefined) ?? null,
      blockId: (p.blockId as string | null | undefined) ?? null,
      field: (p.field as string | null | undefined) ?? null,
      before,
      after,
      title: `Inconsistencies: ${i.subject}: ${page.name}`,
    });
    const jobId = r.jobId ?? null;
    const proposalId = r.proposalId ?? null;
    // I1.2 (ADR 0097, 0a): `fixing` while the job runs; `fixed` only once it finished and verified (settleFixes).
    this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision: 'fixing',
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: `“${clip(before, 300)}” → “${clip(after, 300)}”`,
      jobId,
      proposalId,
      matchKeys: this.matchKeysOf(projectId, i),
      by: actor,
    });
    this.d.audit?.(
      actor,
      'inconsistency.fix',
      key,
      { text: before },
      { projectId, text: after, jobId, proposalId },
    );
    this.resolved(projectId, key);
    this.settleFixes(projectId);
    const now = this.store.decision(projectId, key);
    return {
      ...r,
      item: key,
      state: now ? stateOf(now) : 'fixing',
      ...(now?.decision === 'fix_failed' ? { error: now.error } : {}),
    };
  }

  /** C1.1 (ADR 0099): the stale passage an action on an item edits (named, or the only one). */
  private stalePassage(i: PaneItem, passageId?: string): Obj & { role: string } {
    const stale = i.passages.filter((p) => p.role === 'stale');
    const p = passageId
      ? stale.find((x) => x.passageId === passageId)
      : stale.length === 1
        ? stale[0]
        : undefined;
    if (!p)
      throw new InconsistencyError(
        400,
        'NAME_THE_PASSAGE',
        'Name the stale passage (this item has several).',
      );
    return p;
  }

  /**
   * C1.1 (ADR 0099): Edit and apply's draft for an item: the stale passage's block as Markdown, the suggested text (or
   * `text`, the owner's) applied as far as it can be, and why an automatic Fix would stop (empty when it would not).
   */
  async draft(
    projectId: string,
    key: string,
    o: { readonly passageId?: string; readonly text?: string; readonly remove?: boolean } = {},
  ): Promise<EditDraft> {
    if (!this.editor)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const i = this.item(projectId, key);
    const p = this.stalePassage(i, o.passageId);
    const page = p.page as { id: string; name: string };
    const documentId = (p.documentId as string | null | undefined) ?? null;
    const blockId = (p.blockId as string | null | undefined) ?? null;
    if (!documentId || !blockId)
      throw new InconsistencyError(
        400,
        'NOT_A_BLOCK',
        'This passage is in the sidebar: edit it with Fix (the field’s text).',
      );
    const before = typeof p.excerpt === 'string' ? p.excerpt : '';
    if (o.remove && !i.negated)
      throw new InconsistencyError(
        400,
        'NOT_NEGATED',
        'Remove is for a negated mention of a retired description; use Fix for this one.',
      );
    // C1.1 (ADR 0099, part 4): Remove takes out the negated clause, or the whole sentence when nothing else stands.
    const removed = o.remove ? withoutNegatedClause(before, typeof p.term === 'string' ? p.term : '') : null;
    const suggested =
      removed !== null
        ? removed
        : typeof p.suggested === 'string'
          ? p.suggested
          : typeof p.correction === 'string'
            ? p.correction
            : before;
    return this.editor.draft(projectId, {
      pageId: page.id,
      pageName: page.name,
      documentId,
      blockId,
      before,
      after: (removed !== null ? removed : (o.text ?? suggested)).replace(/\s+/g, ' ').trim(),
    });
  }

  /**
   * C1.1 (ADR 0099): Edit and apply: the owner's own text for the passage's block(s), one job with the owner's
   * confirmation; the item is `fixing` while it runs, `fixed` once it finished (as a Fix). Audited.
   */
  async editApply(
    projectId: string,
    key: string,
    e: {
      readonly passageId?: string;
      readonly documentId?: string;
      readonly blocks: readonly OwnerBlockEdit[];
    },
    actor: string,
  ): Promise<Obj> {
    if (!this.editor)
      throw new InconsistencyError(503, 'FIX_UNAVAILABLE', 'The fix is not available in this bridge build.');
    const i = this.item(projectId, key);
    if (i.kind === 'report') return this.writeCorrection(projectId, i, { kind: 'edit', ...e }, actor);
    if (i.state !== 'open') throw new InconsistencyError(409, 'NOT_OPEN', `This item is ${i.state}.`);
    const p = this.stalePassage(i, e.passageId);
    const page = p.page as { id: string; name: string };
    const documentId = e.documentId ?? (p.documentId as string | null | undefined) ?? null;
    if (!documentId)
      throw new InconsistencyError(400, 'NOT_A_BLOCK', 'This passage is in the sidebar: edit it with Fix.');
    const r = await this.editor.edit(projectId, {
      pageId: page.id,
      pageName: page.name,
      documentId,
      blocks: e.blocks,
      title: `Inconsistencies (edited): ${i.subject}: ${page.name}`,
    });
    const jobId = r.jobId ?? null;
    const proposalId = r.proposalId ?? null;
    this.store.decide(projectId, {
      itemKey: key,
      source: i.source,
      decision: 'fixing',
      subject: i.subject,
      subjectKey: i.subjectKey,
      summary: i.summary,
      note: `edited and applied: ${e.blocks.map((b) => `“${clip(b.markdown, 200)}”`).join('; ')}`,
      jobId,
      proposalId,
      matchKeys: this.matchKeysOf(projectId, i),
      by: actor,
    });
    this.d.audit?.(actor, 'inconsistency.edit_apply', key, undefined, { projectId, jobId, proposalId });
    this.resolved(projectId, key);
    this.settleFixes(projectId);
    const now = this.store.decision(projectId, key);
    return { ...r, item: key, state: now ? stateOf(now) : 'fixing' };
  }

  /**
   * I1.3 (ADR 0102, part 3): a report's losing passage written: its Fix (the corrected text) or its Edit and apply (the
   * owner's blocks), one job with the owner's confirmation each. The passage is `fixing` while it runs and `corrected`
   * once it finished; the item stays open (or answered) until every losing passage is corrected or changed, then it is
   * fixed. Audited.
   */
  private async writeCorrection(
    projectId: string,
    i: PaneItem,
    w:
      | { readonly kind: 'fix'; readonly passageId?: string; readonly text: string }
      | {
          readonly kind: 'edit';
          readonly passageId?: string;
          readonly documentId?: string;
          readonly blocks: readonly OwnerBlockEdit[];
        },
    actor: string,
  ): Promise<Obj> {
    if (i.state !== 'open' && i.state !== 'answered')
      throw new InconsistencyError(409, 'NOT_OPEN', `This item is ${i.state}.`);
    if (i.fix !== 'fix')
      throw new InconsistencyError(
        409,
        'ANSWER_FIRST',
        'This question has no losing side yet: answer it (“This side is right”) first.',
      );
    const rows = this.store.corrections(projectId, i.key);
    const pending = rows.filter((c) => c.state === 'pending');
    const row = w.passageId
      ? rows.find((c) => c.passageId === w.passageId)
      : pending.length === 1
        ? pending[0]
        : undefined;
    if (!row)
      throw new InconsistencyError(
        400,
        'NAME_THE_PASSAGE',
        'Name the losing passage to correct (this item has several).',
      );
    if (row.state !== 'pending')
      throw new InconsistencyError(
        409,
        'NOT_PENDING',
        `This passage is ${row.state === 'fixing' ? 'being written' : row.state}.`,
      );
    let res: { readonly jobId?: string; readonly proposalId?: string; readonly summary?: string | null };
    let note: string;
    if (w.kind === 'fix') {
      if (!this.fixer)
        throw new InconsistencyError(
          503,
          'FIX_UNAVAILABLE',
          'The fix is not available in this bridge build.',
        );
      const after = w.text.replace(/\s+/g, ' ').trim();
      if (after === '' || after === tidy(row.text))
        throw new InconsistencyError(400, 'NOTHING_TO_CHANGE', 'The new text is the passage as it stands.');
      res = await this.fixer(projectId, {
        pageId: row.pageId,
        pageName: row.pageName,
        documentId: row.documentId,
        blockId: row.blockId,
        field: row.field,
        before: row.text,
        after,
        title: `Inconsistencies: ${i.subject}: ${row.pageName}`,
      });
      note = `“${clip(row.text, 300)}” → “${clip(after, 300)}”`;
    } else {
      if (!this.editor)
        throw new InconsistencyError(
          503,
          'FIX_UNAVAILABLE',
          'The fix is not available in this bridge build.',
        );
      const documentId = w.documentId ?? row.documentId;
      if (!documentId)
        throw new InconsistencyError(400, 'NOT_A_BLOCK', 'This passage is in the sidebar: edit it with Fix.');
      res = await this.editor.edit(projectId, {
        pageId: row.pageId,
        pageName: row.pageName,
        documentId,
        blocks: w.blocks,
        title: `Inconsistencies (edited): ${i.subject}: ${row.pageName}`,
      });
      note = `edited and applied: ${w.blocks.map((b) => `“${clip(b.markdown, 200)}”`).join('; ')}`;
    }
    const jobId = res.jobId ?? null;
    const proposalId = res.proposalId ?? null;
    this.store.setCorrectionState(projectId, i.key, row.passageId, {
      state: 'fixing',
      jobId,
      proposalId,
      error: null,
    });
    this.d.audit?.(
      actor,
      w.kind === 'fix' ? 'inconsistency.fix' : 'inconsistency.edit_apply',
      i.key,
      { text: row.text },
      { projectId, passageId: row.passageId, pageId: row.pageId, note, jobId, proposalId },
    );
    this.resolved(projectId, i.key);
    this.settleFixes(projectId);
    const now = this.item(projectId, i.key);
    const after = this.store.corrections(projectId, i.key).find((c) => c.passageId === row.passageId);
    return {
      ...res,
      item: i.key,
      passageId: row.passageId,
      state: now.state,
      passage: after?.state ?? 'fixing',
      ...(after?.error ? { error: after.error } : {}),
    };
  }

  /**
   * I1.3 (ADR 0102, part 1): the corrections' writes settled from their jobs (`corrected`, or `pending` again with the
   * error), every open report given its losing passages' rows, a losing passage whose text changed on its page by other
   * means marked `changed`, and an item closed (`fixed`) once every losing passage is corrected or changed; an answer in
   * the owner's own words once the reports filed for it are settled.
   */
  private settleCorrections(projectId?: string): number {
    let settled = 0;
    const touched = new Set<string>(projectId ? [projectId] : []);
    for (const c of this.store.correctionsFixing(projectId)) {
      const o = this.d.fixOutcome
        ? this.d.fixOutcome(c.projectId, { jobId: c.jobId, proposalId: c.proposalId })
        : { state: 'succeeded' as const };
      if (o.state === 'running') continue;
      const ok = o.state === 'succeeded';
      // I1.3 (ADR 0102, part 5): never a dead end: pending again with the reason and the block refused.
      const error = ok
        ? null
        : `${o.error ?? 'The fix did not finish.'}${o.blockId ? ` (LegendKeeper refused block ${o.blockId}: Edit and apply it)` : ''}`;
      this.store.setCorrectionState(c.projectId, c.itemKey, c.passageId, {
        state: ok ? 'corrected' : 'pending',
        error,
      });
      this.d.audit?.(
        'system',
        ok ? 'inconsistency.corrected' : 'inconsistency.fix_failed',
        c.itemKey,
        { passageId: c.passageId, state: 'fixing' },
        { projectId: c.projectId, jobId: c.jobId, ...(error ? { error } : {}) },
      );
      touched.add(c.projectId);
      settled++;
    }
    for (const pid of touched) settled += this.closeCorrected(pid);
    return settled;
  }

  /** One project's corrections brought up to date and its corrected items closed (see settleCorrections). */
  private closeCorrected(projectId: string): number {
    let closed = 0;
    const decisions = new Map(this.store.decisions(projectId).map((d) => [d.itemKey, d]));
    const finished = (d: StoredDecision | undefined) =>
      !!d &&
      (d.decision === 'intentional' ||
        d.decision === 'dismissed' ||
        d.decision === 'not_now' ||
        d.decision === 'fixed' ||
        d.decision === 'fixing');
    let rows = this.store.allCorrections(projectId);
    // Every open report's losing passages get their rows (a report from before I1.3, or a new one).
    for (const r of this.store.reports(projectId, { states: ['open'] })) {
      const key = `ir:${r.id}`;
      if (rows.has(key) || finished(decisions.get(key))) continue;
      if (r.kind === 'question' && r.answer?.kind !== 'side') continue;
      if (r.linkedItem && this.store.report(projectId, r.linkedItem.slice(3))?.answer?.kind !== 'other')
        continue;
      const own = this.rowsOf(r);
      if (own.length > 0) this.store.setCorrections(projectId, key, own);
    }
    rows = this.store.allCorrections(projectId);
    const units = new Map<string, Set<string> | null>();
    const standing = (pageId: string): Set<string> | null => {
      if (units.has(pageId)) return units.get(pageId)!;
      this.unitsReader ??= pageUnits(this.d.db, 'indexed');
      const ids = new Set<string>();
      for (const u of this.unitsReader(projectId, pageId)) {
        if (u.unit !== 'text' && u.unit !== 'fact') continue;
        for (const text of u.unit === 'fact' ? [tidy(u.text)] : passageSentences(u.text))
          if (text !== '')
            ids.add(
              passageId(projectId, pageId, u.documentId, u.blockId, u.unit === 'fact' ? u.field : null, text),
            );
      }
      const out = ids.size > 0 ? ids : null;
      units.set(pageId, out);
      return out;
    };
    for (const [key, list] of rows) {
      if (finished(decisions.get(key))) continue;
      const r = this.store.report(projectId, key.slice(3));
      if (!r || r.state !== 'open') continue;
      for (const c of list) {
        if (c.state !== 'pending') continue;
        // Its text is no longer on the page (the owner edited it in the app, or another write): changed.
        const ids = standing(c.pageId);
        if (ids && !ids.has(c.passageId)) {
          this.store.setCorrectionState(projectId, key, c.passageId, { state: 'changed', error: null });
          this.d.audit?.('system', 'inconsistency.passage_changed', key, undefined, {
            projectId,
            passageId: c.passageId,
            pageId: c.pageId,
          });
        }
      }
      const now = this.store.corrections(projectId, key);
      if (now.length > 0 && now.every((c) => c.state === 'corrected' || c.state === 'changed')) {
        this.closeItem(projectId, r, now);
        closed++;
      }
    }
    // An answer in the owner's own words: closed once the reports filed for it are settled.
    for (const d of decisions.values()) {
      if (d.decision !== 'answered') continue;
      const r = this.store.report(projectId, d.itemKey.slice(3));
      if (!r || r.answer?.kind !== 'other' || r.state !== 'open') continue;
      const linked = this.store.linkedReports(projectId, d.itemKey);
      const done = (x: StoredReport) => {
        if (x.state !== 'open') return true;
        const xd = this.store.decision(projectId, `ir:${x.id}`);
        return !!xd && xd.decision !== 'fix_failed' && xd.decision !== 'answered' && xd.decision !== 'fixing';
      };
      if (linked.length > 0 && linked.every(done)) {
        this.closeItem(projectId, r, []);
        closed++;
      }
    }
    return closed;
  }

  /** An item every losing passage of which is corrected or changed: fixed (with the reports filed for it). Audited. */
  private closeItem(projectId: string, r: StoredReport, rows: readonly StoredCorrection[]): void {
    const key = `ir:${r.id}`;
    this.store.decide(projectId, {
      itemKey: key,
      source: 'agent',
      decision: 'fixed',
      subject: r.subject,
      subjectKey: r.subjectKey,
      summary: `${r.aspect}: ${r.conflict}`,
      note:
        rows.length > 0
          ? `Every losing passage corrected (${rows.filter((c) => c.state === 'corrected').length}) or changed on its page (${rows.filter((c) => c.state === 'changed').length}).`
          : 'The reports filed for the owner’s answer are settled.',
      matchKeys: this.matchKeysOfReport(r),
      by: 'system',
    });
    this.store.setReportState(projectId, r.id, 'fixed');
    for (const x of this.store.linkedReports(projectId, key))
      if (x.state === 'open' && r.answer?.kind !== 'other')
        this.store.setReportState(projectId, x.id, 'fixed');
    this.d.audit?.('system', 'inconsistency.fixed', key, undefined, {
      projectId,
      corrections: rows.map((c) => ({ passageId: c.passageId, state: c.state })),
    });
  }

  /**
   * I1.2 (ADR 0097, 0a): the Fixes still running, settled from their jobs: `fixed` once the job finished (its verify
   * step passed), back to open with the error when it failed or was cancelled. Run when the pane reads and on a timer.
   * I1.3 (ADR 0102): with each losing passage's own correction (settleCorrections).
   */
  settleFixes(projectId?: string): number {
    let settled = this.settleCorrections(projectId);
    for (const d of this.store.fixing(projectId)) {
      const pid = (d as StoredDecision & { projectId?: string }).projectId ?? projectId;
      if (!pid) continue;
      const o = this.d.fixOutcome
        ? this.d.fixOutcome(pid, { jobId: d.jobId, proposalId: d.proposalId })
        : { state: 'succeeded' as const };
      if (o.state === 'running') continue;
      const outcome = o.state === 'succeeded' ? 'fixed' : 'fix_failed';
      const error = o.state === 'failed' ? (o.error ?? 'The fix did not finish.') : null;
      // I1.4 (ADR 0103, part 2): a whole-item Fix of a report with several losing passages (from before I1.3) settles
      // one passage only: the item opens again and its rows settle the rest (the written one reads "changed").
      const r = d.itemKey.startsWith('ir:') ? this.store.report(pid, d.itemKey.slice(3)) : null;
      if (r && outcome === 'fixed' && r.passages.filter((p) => p.role === 'stale').length > 1) {
        this.store.undecide(pid, d.itemKey);
        this.d.audit?.(
          'system',
          'inconsistency.passage_written',
          d.itemKey,
          { decision: 'fixing' },
          {
            projectId: pid,
            jobId: d.jobId,
            note: 'one of several losing passages written; the item stays open until each is corrected or changed',
          },
        );
        settled++;
        continue;
      }
      this.store.settleFix(pid, d.itemKey, outcome, error);
      if (d.itemKey.startsWith('ir:') && outcome === 'fixed')
        this.store.setReportState(pid, d.itemKey.slice(3), 'fixed');
      this.d.audit?.(
        'system',
        `inconsistency.${outcome}`,
        d.itemKey,
        { decision: 'fixing' },
        {
          projectId: pid,
          jobId: d.jobId,
          ...(error ? { error } : {}),
        },
      );
      settled++;
    }
    return settled;
  }

  /** I1.2 (ADR 0097, 0b): the normalised-text keys a decision on this item is matched by. */
  private matchKeysOf(projectId: string, i: PaneItem): string[] {
    if (i.kind === 'retired') {
      const f = i.findingId !== null ? this.d.audits?.()?.store.get(projectId, i.findingId) : null;
      const k = f && typeof f.evidence.matchKey === 'string' ? f.evidence.matchKey : null;
      return k ? [k] : [];
    }
    if (i.kind === 'report' && i.reportId) {
      const r = this.store.report(projectId, i.reportId);
      return r ? this.matchKeysOfReport(r) : [];
    }
    return [];
  }

  /** A report's match keys: its losing passages' (a question's: every side's) normalised words. */
  private matchKeysOfReport(r: StoredReport): string[] {
    return r.passages
      .filter((p) => p.role === 'stale' || p.role === 'side')
      .map((p) => reportMatchKey(r.subjectKey, r.aspect, p.text));
  }
}

const ROLE_ORDER: Readonly<Record<'authority' | 'stale' | 'side', number>> = {
  authority: 0,
  stale: 1,
  side: 2,
};

/** A passage's changedAt as the context shows it. */
function changedView(c: ChangedAt | undefined): Obj {
  if (!c || c.noHistory) return { changedAt: null, history: 'no snapshot of this page' };
  if (c.afterSnapshots) return { changedAt: null, newerThanSnapshots: true };
  if (c.changedAt) return { changedAt: c.changedAt };
  return { changedAt: null, earliestSnapshot: c.earliestSnapshot };
}

/** The pane's state of a decided item: a failed Fix is open again (with its error). */
const stateOf = (d: StoredDecision | null): PaneState =>
  !d || d.decision === 'fix_failed' ? 'open' : d.decision === 'dismissed' ? 'intentional' : d.decision;

/**
 * I1.3 (ADR 0102): a report's state on the pane: the owner's decision (Not a conflict, Not now, fixed), else from its
 * losing passages: `fixing` while every one not yet corrected is being written, `answered` while an answered question
 * awaits corrections, `open` otherwise.
 */
function reportState(
  r: StoredReport,
  d: StoredDecision | null,
  rows: readonly StoredCorrection[],
): PaneState {
  if (d && d.decision !== 'fix_failed' && d.decision !== 'answered') return stateOf(d);
  if (r.state !== 'open') return r.state === 'dismissed' ? 'intentional' : r.state;
  const pending = rows.filter((c) => c.state === 'pending');
  if (rows.length > 0 && pending.length === 0 && rows.some((c) => c.state === 'fixing')) return 'fixing';
  return d?.decision === 'answered' ? 'answered' : 'open';
}

/** I1.3: a losing passage's correction as the pane and agents read it. */
function correctionView(c: StoredCorrection): Obj {
  return {
    passageId: c.passageId,
    page: { id: c.pageId, name: c.pageName },
    lifecycle: c.lifecycle,
    ...(c.section ? { section: c.section } : {}),
    ...(c.field ? { field: c.field } : {}),
    documentId: c.documentId,
    blockId: c.blockId,
    excerpt: c.text,
    ...(c.correction ? { correction: c.correction } : {}),
    ...(c.correctionBy ? { correctionBy: c.correctionBy } : {}),
    ...(c.reportId ? { report: `ir:${c.reportId}` } : {}),
    state: c.state,
    ...(c.error && c.state === 'pending' ? { error: c.error } : {}),
    ...(c.jobId ? { jobId: c.jobId } : {}),
  };
}
const failedWith = (d: StoredDecision | null): string | null =>
  d?.decision === 'fix_failed' ? (d.error ?? 'The fix did not finish.') : null;

/** I1.3 (ADR 0102): what each decision means to an agent. */
const DECISION_MEANING: Readonly<Partial<Record<Decision, string>>> = {
  intentional: 'Not a conflict: both stand. Never report these passages again.',
  not_now: 'Closed for now: report it again only once its passages change.',
  answered: 'The owner answered: their words decide it, above every other rule.',
  fixed: 'Fixed.',
};

/** A decision as agents and the pane read it. */
export function decisionView(d: StoredDecision): Obj {
  const decision = d.decision === 'dismissed' ? 'intentional' : d.decision;
  return {
    item: d.itemKey,
    source: d.source,
    decision,
    ...(DECISION_MEANING[decision] ? { meaning: DECISION_MEANING[decision] } : {}),
    subject: d.subject,
    summary: d.summary,
    ...(d.note ? { note: d.note } : {}),
    ...(d.decision === 'fix_failed' && d.error ? { error: d.error } : {}),
    decidedAt: d.decidedAt,
  };
}

/**
 * The pane's pre-filled correction of a retired-description finding: the term replaced by the declaration's drop-in
 * replacement term (plain mentions only; I1.4: never an explanation, so with none the sentence is left as it reads).
 */
export function suggestCorrection(
  sentence: string,
  term: string,
  replacement: string,
  kind: MentionKind,
): string {
  if (!replacement || kind !== 'plain' || term === '') return sentence;
  const i = sentence.indexOf(term);
  return i < 0 ? sentence : `${sentence.slice(0, i)}${replacement}${sentence.slice(i + term.length)}`;
}

/** The sums warning of a report's sides (part 3), or nothing. */
function sumsOf(passages: readonly { readonly role: string; readonly text: string }[]): { sums?: string } {
  const decided = passages.filter((p) => p.role === 'authority').map((p) => p.text);
  const losing = passages.filter((p) => p.role !== 'authority').map((p) => p.text);
  const t =
    decided.length > 0 && losing.length > 0
      ? possibleTotal(decided, losing)
      : passages.length > 1
        ? possibleTotal(
            [passages[0]!.text],
            passages.slice(1).map((p) => p.text),
          )
        : null;
  return t
    ? {
        sums: `${t.how}: one side may count a total the other counts in parts. Check that both count the same thing before you fix.`,
      }
    : {};
}
