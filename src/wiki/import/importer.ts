/**
 * W2a (ADR 0105): the structural import. It reads the bridge's snapshots and stores (read-only, src/wiki/import/source.ts)
 * and writes only the wiki's database, as revisions authored by the importer. It makes no LegendKeeper request.
 *
 * Passes:
 * 1. **Plan.** Every page of the laid-over world is classified (its prefix, its lifecycle and area, its Reference Type,
 *    the registry, the index structure and its Subject fact; never its place in the tree alone) and given a
 *    disposition: canon (into an entity's documents), working (an unapplied draft in a workstream named after the
 *    page), governance (wiki-level documents), or not imported with its reason (archived, Legacy Canon Archive, Design
 *    References, navigation, generated, the root). Only each page's sidebar is read here.
 * 2. **Entities.** Every subject's entity (and each timeline event's) that the wiki does not have is created, in
 *    batched revisions, with uids derived from LegendKeeper's ids: the same snapshot always gives the same uids.
 * 3. **Content and facts.** Each subject, a batch at a time (never the whole world in memory): its pages' documents
 *    converted (src/wiki/import/blocks.ts), its sidebar facts mapped (src/wiki/import/mapping.ts), its names and life
 *    dates, compared with what the wiki holds; one revision writes the difference, or nothing when there is none.
 * 4. **Rulings, retired descriptions, workstreams.**
 *
 * Idempotent: each subject's target state is fingerprinted (`import_keys.source`); a re-run over the same snapshot finds
 * every fingerprint unchanged and writes nothing. A change snapshot re-imports only the subjects whose pages it took.
 * Nothing is dropped silently: whatever is not imported is in the report with its reason.
 */
import { createHash } from 'node:crypto';
import type { SnapshotSource } from '../../audits/reader.js';
import { isHiddenDocument } from '../../documents/hidden.js';
import { lifecycleFrom } from '../../lifecycle/settings.js';
import { labelContext, labelsOf, type Lifecycle } from '../../appraisal/scope.js';
import type { Working } from '../../appraisal/overlay.js';
import { schemaField } from '../../config/registry.js';
import { classifyName } from '../../tree/classify.js';
import { blockContentSchema, plainText, type BlockContent } from '../content.js';
import { IMPORTED_WITHOUT_DATES, WikiCalendar, type DatePoint, type DateSpec } from '../dates.js';
import type { WikiService } from '../service.js';
import { WikiError } from '../store.js';
import { parseNarrativeName } from '../../narrative/names.js';
import type { NarrativeRules } from '../../packs/types.js';
import {
  convertBlocks,
  derivedUid,
  newStats,
  type CollectionJudge,
  type ConvertStats,
  type LocalImageOf,
  type Resolver,
} from './blocks.js';
import { cleanTextDate, eventDate, readingDate, textPoint, textDate } from './dates.js';
import { ImagePass, type AuthorityRuling } from './images.js';
import { unresolvedItems } from './questions.js';
import {
  gateWords,
  oldToolsNamed,
  shapeOf,
  SUPERSEDED_NOTE,
  type ChainNode,
  type NarrativeShape,
} from './narrative.js';
import { nameOf, narrativeJson, storyFolder, type Narrative, type Superseded } from '../narrative.js';
import type { WikiView } from '../views.js';
import {
  effectiveRulings,
  pageMatcher,
  parseAliases,
  recordRulings,
  subjectName,
  type IdentityRuling,
  type OwnerRuling,
  type StoredRuling,
} from './rulings.js';
import { DEFAULT_IMPORT_LIMITS, importLimits, WikiImageFiles } from '../images/store.js';
import {
  fieldTarget,
  IMPORT_TYPES,
  normKey,
  REFERENCE_TYPE_CATEGORIES,
  typeOfReferenceType,
  type FieldTarget,
} from './mapping.js';
import {
  countPage,
  DEFAULT_GUARD,
  emptyPlan,
  governanceClaim,
  implausible,
  type GovernanceClaim,
  type GuardThresholds,
} from './plan.js';
import { checkCalendar, pairChronologyRows, type ChronologyDoc } from './chronology.js';
import {
  isPlaceholderName,
  MONONYM_SURNAME,
  mononymOf,
  UNRESOLVED_SURNAME,
  readIdentityCopies,
  vocabulary,
  type CopyInput,
  type Vocabulary,
} from './identity-copies.js';
import { Findings, type Found } from '../checks/findings.js';
import { emptyReport, finishReport, type ImportReport } from './report.js';
import { layWorld, type BridgeReader, type ProjectInfo, type World } from './source.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

export const IMPORTER = 'importer';
/** Bumped when the mapping changes, so a re-run re-imports everything once. */
/** The disposition reason of a [NAV] index (W2b, part 4 item 4, resolves mentions of one). */
const NAV_REASON = 'a [NAV] index';

/** W2b (part 4 item 2): the identity fields a relationship page copies from its participants. */
const IDENTITY_COPY = new Set(['culture', 'surname', 'given_name']);
/** W3b.2: the fact fields that hold a name: a placeholder in one is no name. */
const NAME_FIELDS = new Set(['surname', 'given_name']);
/** W3b.2: a name field's names, its placeholders (“None established”) set aside. */
const nameValues = (text: string) => parseAliases(text).filter((a) => !isPlaceholderName(a.name));

/** W3b.2 (ADR 0117): placeholders in name fields make no fact (W3b.1, ADR 0116, set w3b-2 too). */
/**
 * W4b.1 (ADR 0120): narrative pages as structured narrative documents, guides naming old tools marked superseded, and
 * the mononym ruling (a surname “None established (mononym)” is unresolved, not a settled absence).
 */
export const IMPORT_VERSION = 'w4b-1';
const NOTE = IMPORTED_WITHOUT_DATES;
const PLACEHOLDERS = new Set([
  'unestablished',
  'unknown',
  'unrecorded',
  'tbd',
  'tbc',
  'todo',
  'n/a',
  'na',
  '?',
  '??',
  '-',
  '--',
  '…',
  '...',
  'none',
]);

export interface ImportOptions {
  /** The wiki's slug (created when missing, with LegendKeeper's calendar). Default: the project's name. */
  readonly wiki?: string;
  readonly wikiName?: string;
  /** The bridge project (name or id); default the bridge's default project. */
  readonly project?: string;
  /** Pages per batch in the content pass (default 100). */
  readonly batch?: number;
  /** Lay the change snapshots over only up to this one. */
  readonly upTo?: string;
  /** Write only the subjects with one of these pages (a change snapshot's pages); everything else is planned only. */
  readonly only?: ReadonlySet<string>;
  /** Plan and compare only: write nothing (the drift check). */
  readonly dryRun?: boolean;
  readonly kind?: 'full' | 'change' | 'check';
  /** W2a.1: classify only (the plan): write nothing at all, not even the run's record. */
  readonly planOnly?: boolean;
  /** W2a.1: the sanity guard's thresholds (default DEFAULT_GUARD); false: no guard (tests only). */
  readonly guard?: GuardThresholds | false;
  readonly log?: (message: string) => void;
  /**
   * W2b: the wiki's image directory (WIKI_IMAGE_DIR). Absent: no image pass, and images stay awaiting download (the
   * W2a behaviour; tests of other parts only).
   */
  readonly imageDir?: string;
  /** W2b: conversions at once (WIKI_IMAGE_CONCURRENCY, default 2). */
  readonly imageConcurrency?: number;
  /** W2b: the converter's pixel, frame and time limits (IMAGE_MAX_PIXELS, IMAGE_MAX_FRAMES, IMAGE_CONVERT_TIMEOUT_MS). */
  readonly imageLimits?: {
    readonly maxPixels: number;
    readonly maxFrames: number;
    readonly timeoutMs: number;
  };
  /** W2b: the governed fetch of an image no snapshot holds (the running bridge's); absent: it stays missing. */
  readonly fetchImage?: (url: string) => Promise<Uint8Array | null>;
  /** W2b: the owner's rulings from a rulings file, recorded in the wiki and obeyed (src/wiki/import/rulings.ts). */
  readonly rulings?: readonly OwnerRuling[];
  /**
   * OPS1 (ADR 0111): what the run is doing, as it goes: its phase, the pages written of those it will write, and the
   * images settled of those it holds. Called often; cheap work only.
   */
  readonly onProgress?: (p: ImportProgress) => void;
  /**
   * W3b (ADR 0114): write into a wiki that is primary (the canon) all the same, laying LegendKeeper over it. The CLI's
   * `--rebuild`, given only with the owner's confirmation; without it a writing import into a primary wiki is refused.
   */
  readonly rebuild?: boolean;
}

/**
 * OPS1 (ADR 0111): a run's progress (ImportOptions.onProgress). OPS3 (ADR 0115): creating the entities the wiki does
 * not have yet is a phase of its own with its own count (a first import of Arkona creates 2,403 of them in batches,
 * and its subjects' count sat at 0 meanwhile).
 */
export interface ImportProgress {
  readonly phase: 'reading' | 'planning' | 'entities' | 'images' | 'pages' | 'finishing';
  readonly entities: { readonly done: number; readonly total: number };
  readonly pages: { readonly done: number; readonly total: number };
  readonly images: { readonly done: number; readonly total: number };
}

/** OPS3: the phases of each kind of run, in order, as the import lists them when it starts. */
export const IMPORT_PHASES = {
  write: [
    'reading the snapshots',
    'planning the pages',
    'creating the entities the wiki does not have yet',
    'settling the images',
    'writing the subjects (their pages)',
    'finishing (documents, links, tags and rulings)',
  ],
  check: [
    'reading the snapshots',
    'planning the pages',
    'settling the images',
    'comparing the subjects with the wiki (nothing is written)',
    'finishing',
  ],
  plan: ['reading the snapshots', 'planning the pages (nothing is written)'],
} as const;

const n = (x: number) => x.toLocaleString('en-GB');

// ------------------------------------------------------------------------------------------------- the plan

interface Row {
  readonly key: string;
  readonly text: string;
  readonly runs: unknown[];
  readonly mentions: string[];
}

interface PagePlan {
  readonly id: string;
  readonly rawName: string;
  readonly display: string;
  readonly kind: string;
  disposition: string;
  reason: string;
  readonly parentId: string | null;
  readonly referenceType: string | null;
  /** W2b.1: the page's lifecycle (its prefix, else the Working or Archived area it sits in), for page-type rulings. */
  readonly lifecycle: Lifecycle | null;
  readonly scope: string | null;
  readonly subjectText: string | null;
  readonly subjectMentions: string[];
  readonly canonicalName: string | null;
  readonly rows: Row[];
  /** Sidebar properties other than PROPERTIES and the link collections, by kind (images listed for W2b). */
  readonly otherSidebar: { kind: string; title: string | null; url?: string }[];
  /** W2a.2: the sidebar's link collections (Dependencies, Related Sources…), each with its items. */
  readonly collections: SidebarCollection[];
  /** W2a.2: the page's tags (from the tree, else the snapshot's copy of the page), and where they were read. */
  tags: string[];
  tagSource: 'tree' | 'snapshot' | null;
  /** W2a.2: a wiki-level document page's place (the indexes it sat under) and its order key. */
  folder?: string;
  order?: (string | number)[];
  /** W4b.1 (ADR 0120): a page under Narratives, the indexes from its continuity down to it (the page last). */
  narrativeChain?: ChainNode[];
  type: string | null;
  subject: string | null;
  docName: string;
  /** W2a.1: what claimed the page for governance (governance pages only). */
  claim?: GovernanceClaim;
}

interface SidebarCollection {
  readonly title: string;
  readonly kind: string;
  readonly items: { resourceId: string; documentId: string | null }[];
  readonly filtered: boolean;
}

/** W2a.2: a wiki-level document the import makes (a governance, guide or narrative document), from one tab. */
interface WikiDocPlan {
  readonly lkDoc: string;
  readonly uid: string;
  readonly kind: 'governance' | 'guide' | 'narrative';
  readonly name: string;
  readonly tab: string | null;
  readonly folder: string;
  readonly position: number | null;
  /** W4b.1 (ADR 0120): what a story's page is (its role, story and numbers); absent: an unstructured document. */
  readonly shape?: NarrativeShape;
  /** W4b.1: the page it came from (its sidebar gives the narrative fields). */
  readonly page: string;
}

interface Subject {
  readonly key: string;
  type: string;
  name: string;
  readonly pages: string[];
  /** The page it is anchored on (the subject index, or the page itself). */
  readonly anchor: string;
  readonly participants: string[];
  /**
   * W2b (ADR 0108): an owner's identity ruling: the person's incarnations, in order (the first is the person's first
   * life), and the ruling's record uid. Only a ruling makes incarnations; nothing infers them.
   */
  identity?: { key: string; uid: string; incarnations: IdentityRuling['incarnations'] };
  /** W2b.2 (ADR 0110): an owner's grouping ruling made this entity (its name, type and other names stand). */
  grouping?: { key: string; uid: string; names: string[] };
  /** W2b: page id → the incarnation it belongs to (its index in `identity.incarnations`); absent: the person. */
  lifeOf?: Map<string, number>;
  /** A timeline event's source (or, `row`, a chronology table row with no timeline event). */
  event?: {
    doc: string;
    id: string;
    date: DateSpec | null;
    uri: string | null;
    why?: string;
    note?: string;
    row?: boolean;
  };
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Sorted-keys JSON (for fingerprints and comparisons). */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    isObj(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
}

const runsText = (runs: unknown[]): string =>
  runs
    .map((r) =>
      isObj(r)
        ? (str(r.text) ??
          (isObj(r.mention) ? (str(r.mention.text) ?? str(r.mention.name) ?? '') : r.break ? ' ' : ''))
        : '',
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

function readSidebar(
  piece: unknown,
  propertiesName: string,
): Pick<PagePlan, 'rows' | 'otherSidebar' | 'collections'> {
  const rows: Row[] = [];
  const otherSidebar: PagePlan['otherSidebar'] = [];
  const collections: SidebarCollection[] = [];
  const props = isObj(piece) && Array.isArray(piece.properties) ? (piece.properties as unknown[]) : [];
  for (const p of props) {
    if (!isObj(p)) continue;
    const kind = str(p.kind) ?? 'unknown';
    const title = str(p.title);
    if (kind === 'keyValue' && title !== null && normKey(title) === normKey(propertiesName)) {
      const list = (Array.isArray(p.rows) ? (p.rows as unknown[]) : []).filter(isObj);
      list.sort((a, b) => ((str(a.rank) ?? '') < (str(b.rank) ?? '') ? -1 : 1));
      for (const r of list) {
        const runs = Array.isArray(r.content) ? (r.content as unknown[]) : [];
        rows.push({
          key: str(r.key) ?? '',
          text: runsText(runs),
          runs,
          mentions: runs
            .map((x) => (isObj(x) && isObj(x.mention) ? str(x.mention.resourceId) : null))
            .filter((x): x is string => x !== null),
        });
      }
    } else if (kind === 'resourceCollection' || kind === 'resourceLink') {
      // W2a.2 (ADR 0107): Dependencies and Related Sources are link collections of their own, not PROPERTIES rows.
      const items =
        kind === 'resourceLink'
          ? [{ resourceId: str(p.resourceId), documentId: str(p.documentId) }]
          : (Array.isArray(p.items) ? (p.items as unknown[]) : [])
              .filter(isObj)
              .sort((a, b) => ((str(a.rank) ?? '') < (str(b.rank) ?? '') ? -1 : 1))
              .map((i) => ({ resourceId: str(i.resourceId), documentId: str(i.documentId) }));
      collections.push({
        title: title ?? '',
        kind,
        items: items.filter(
          (i): i is { resourceId: string; documentId: string | null } =>
            i.resourceId !== null && i.resourceId !== '',
        ),
        filtered: p.filter !== undefined && p.filter !== null,
      });
    } else {
      otherSidebar.push({
        kind,
        title,
        ...(kind === 'image' && isObj(p.image) && str(p.image.url) ? { url: str(p.image.url)! } : {}),
        ...(kind === 'image' && str(p.url) ? { url: str(p.url)! } : {}),
      });
    }
  }
  return { rows, otherSidebar, collections };
}

const rowOf = (rows: readonly Row[], key: string): Row | undefined =>
  rows.find((r) => normKey(r.key) === normKey(key));

/**
 * `<Subject> - <Role>`: the templated name's two parts (any dash, spaced), split at the LAST dash (W2a.2: a subject's
 * own name can hold one, as `Shenxia - Imperial State - Polity Reference` does).
 */
function templated(display: string): { subject: string; role: string } | null {
  const m = /^(.+)\s+[-–—]\s+(.+?)$/u.exec(display);
  return m ? { subject: m[1]!.trim(), role: m[2]!.trim() } : null;
}

/** W2a.2: the role of a page named `<subject> - <role>` for this subject (at whichever dash the subject ends), or null. */
function roleAfter(display: string, subject: string): string | null {
  const want = normKey(subject);
  for (const m of display.matchAll(/\s+[-–—]\s+/gu)) {
    if (normKey(display.slice(0, m.index)) === want) {
      const role = display.slice(m.index + m[0].length).trim();
      return role === '' ? null : role;
    }
  }
  return null;
}

/** Order keys compared element by element (numbers as numbers, text as text; a shorter key first). */
function compareOrder(a: readonly (string | number)[], b: readonly (string | number)[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * W2b.2 (ADR 0110): a relationship Subject's parts, split on “&”, “and”, “;” and a list's commas outside brackets; each
 * with its names to try: the part with its bracketed notes and descriptor dropped, then any “later X” or “formerly X”
 * written in a bracket.
 */
export function participantParts(text: string): { text: string; names: string[] }[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  const flush = () => {
    if (cur.trim()) parts.push(cur.trim());
    cur = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    if (depth === 0) {
      if (ch === ';' || ch === ',' || ch === '&') {
        flush();
        continue;
      }
      const and = /^\s+and\s+/iu.exec(text.slice(i));
      if (and && /\s/u.test(ch)) {
        flush();
        i += and[0].length - 1;
        continue;
      }
    }
    cur += ch;
  }
  flush();
  return parts.map((part) => {
    const extra: string[] = [];
    const bare = part.replace(/\s*[([{]([^()[\]{}]*)[)\]}]/gu, (_m, inner: string) => {
      const later = /\b(?:later|formerly|n[ée]e|born)\s+(.+)$/iu.exec(inner.trim());
      if (later) extra.push(later[1]!.trim());
      return ' ';
    });
    const name = subjectName(bare.replace(/\s+/gu, ' ').trim());
    return { text: part, names: [name, ...extra].filter((x) => x !== '') };
  });
}

// ------------------------------------------------------------------------------------------------- the import

export class Importer {
  private readonly report: ImportReport;
  private readonly wiki: string;
  private world!: World;
  private project!: ProjectInfo;
  private plans = new Map<string, PagePlan>();
  private subjects = new Map<string, Subject>();
  /** Page id → the entity uid its mentions resolve to. */
  private pageEntity = new Map<string, string>();
  /** W3b amendment: places already counted in the containment report (factsOf may run more than once for a subject). */
  private readonly containmentCounted = new Set<string>();
  private presentPoint: DatePoint | null = null;
  /** Page id → its child pages' ids. */
  private children = new Map<string, string[]>();
  /** W2a.2: page id → the wiki-level documents it becomes (governance, guide, narrative), in order. */
  private wikiDocs = new Map<string, WikiDocPlan[]>();
  private categories = new Map<string, string>();
  private roleOfType = new Map<string, string>();
  private margin = 5;
  private eraMap: string | null = null;

  constructor(
    private readonly svc: WikiService,
    private readonly bridge: BridgeReader,
    private readonly source: SnapshotSource,
    private readonly o: ImportOptions = {},
  ) {
    this.wiki = o.wiki ?? 'arkona';
    this.report = emptyReport(this.wiki, o.kind ?? (o.dryRun ? 'check' : o.only ? 'change' : 'full'));
  }

  private log(m: string) {
    this.o.log?.(m);
  }

  /** OPS1: the progress reported so far (ImportOptions.onProgress). */
  private readonly progress: {
    phase: ImportProgress['phase'];
    entities: { done: number; total: number };
    pages: { done: number; total: number };
    images: { done: number; total: number };
  } = {
    phase: 'reading',
    entities: { done: 0, total: 0 },
    pages: { done: 0, total: 0 },
    images: { done: 0, total: 0 },
  };

  private tell(change: Partial<ImportProgress> = {}) {
    if (!this.o.onProgress) return;
    if (change.phase) this.progress.phase = change.phase;
    if (change.entities) this.progress.entities = { ...change.entities };
    if (change.pages) this.progress.pages = { ...change.pages };
    if (change.images) this.progress.images = { ...change.images };
    this.o.onProgress({
      phase: this.progress.phase,
      entities: { ...this.progress.entities },
      pages: { ...this.progress.pages },
      images: { ...this.progress.images },
    });
  }

  /** OPS3: the phases this run goes through, and which one it is in (said as each starts). */
  private phases: readonly string[] = [];
  private phaseLog(i: number, detail = '') {
    const name = this.phases[i];
    if (name) this.log(`Phase ${i + 1} of ${this.phases.length}: ${name}${detail ? ` (${detail})` : ''} ...`);
  }

  async run(): Promise<ImportReport> {
    const t0 = Date.now();
    this.project = this.bridge.project(this.o.project);
    this.report.project = this.project.name;
    if (!this.o.dryRun && !this.o.planOnly && !this.o.rebuild) this.refuseIfPrimary();
    // OPS3 (ADR 0115): the phases, listed at the start, then each named as it begins with its own count.
    this.phases = this.o.planOnly
      ? IMPORT_PHASES.plan
      : this.o.dryRun
        ? IMPORT_PHASES.check
        : IMPORT_PHASES.write;
    this.log(
      `This ${this.o.planOnly ? 'plan' : this.o.dryRun ? 'check' : 'import'} goes through ${this.phases.length} phases: ${this.phases
        .map((p, i) => `${i + 1}. ${p}`)
        .join('; ')}.`,
    );
    this.phaseLog(0);
    this.tell({ phase: 'reading' });
    const world = await layWorld(this.source, this.project.id, this.o.upTo ? { upTo: this.o.upTo } : {});
    if (!world)
      throw new WikiError(
        'NOT_FOUND',
        `The bridge has no complete full snapshot of ${this.project.name} yet.`,
      );
    this.world = world;
    this.report.snapshot = {
      base: world.base.id,
      newest: world.newest.id,
      changes: world.changes.length,
      takenAt: new Date(world.newest.takenAt).toISOString(),
    };
    this.readPack();
    // W2b (ADR 0108): the owner's rulings the import obeys (those recorded in the wiki, with the file's laid over).
    this.rulings = effectiveRulings(this.svc, this.wiki, this.o.rulings ?? []);
    // The plan comes first, and writes nothing: its calendar is the wiki's when there is one, else the bridge's.
    this.planCal = this.svcCal() ?? this.bridgeCal();
    this.phaseLog(1);
    this.tell({ phase: 'planning' });
    await this.plan();
    await this.planWikiDocs();
    this.pairEvents();
    this.report.pages.total = this.plans.size;
    this.summarisePlan();
    const problems =
      this.o.guard === false ? [] : implausible(this.report.plan!, this.o.guard ?? guardFrom(this.bridge));
    if (this.o.planOnly) {
      this.report.refused = problems;
      finishReport(this.report, Date.now() - t0);
      return this.report;
    }
    if (problems.length && !this.o.dryRun) {
      // The sanity guard: an implausible plan writes nothing (not even the wiki or the run's record).
      this.report.refused = problems;
      finishReport(this.report, Date.now() - t0);
      return this.report;
    }
    if (problems.length) this.report.warnings.push(...problems.map((p) => `Implausible plan: ${p}.`));
    if (!this.o.dryRun) {
      this.ensureWiki();
      this.planCal = this.svcCal() ?? this.planCal;
    } else if (this.wikiExists()) this.presentPoint = this.svc.present(this.wiki)?.date ?? null;
    if (!this.o.dryRun) {
      this.ensureTypes();
      await this.ensureEntities();
      this.recordOwnerRulings();
      // W2b: images before content, so image blocks are written pointing at the wiki's own files.
      this.phaseLog(3);
      await this.writeImages();
      await this.writeSubjects();
      this.phaseLog(5);
      this.tell({ phase: 'finishing' });
      await this.writeWikiDocuments();
      await this.writeWorking();
      this.writeLinks();
      this.writeTags();
      this.writeRulings();
      this.writeRetired();
      this.recordPages();
    } else {
      this.phaseLog(2);
      await this.writeImages();
      this.phaseLog(3);
      this.tell({ phase: 'pages' });
      await this.compareOnly();
      this.phaseLog(4);
      this.tell({ phase: 'finishing' });
    }
    this.checkIdentityCopies();
    finishReport(this.report, Date.now() - t0);
    if (!this.o.dryRun || this.wikiExists()) this.recordRun();
    return this.report;
  }

  // ----------------------------------------------------------------------------------------- set-up

  private readPack() {
    const rules = this.project.pack?.rules ?? {};
    const rt = isObj(rules.referenceTypes) ? rules.referenceTypes : null;
    for (const c of Array.isArray(rt?.categories) ? (rt.categories as unknown[]) : [])
      if (isObj(c) && typeof c.category === 'string')
        for (const t of Array.isArray(c.types) ? (c.types as unknown[]) : [])
          if (isObj(t) && typeof t.name === 'string') {
            this.categories.set(normKey(t.name), c.category);
            if (typeof t.role === 'string') this.roleOfType.set(normKey(t.name), t.role);
          }
    const cons = isObj(rules.consistency) ? rules.consistency : null;
    if (typeof cons?.approxMargin === 'number') this.margin = cons.approxMargin;
    const em = this.bridge.setting('LEGACY_ERA_MAP');
    this.eraMap = typeof em === 'string' ? em : null;
  }

  private ensureWiki() {
    let exists = true;
    try {
      this.svc.wiki(this.wiki);
    } catch {
      exists = false;
    }
    if (!exists) {
      const cal = this.bridge.calendar(this.project.id);
      if (!cal?.definition)
        throw new WikiError(
          'NOT_FOUND',
          'The bridge holds no LegendKeeper calendar yet (chronology_calendars): the wiki needs one.',
        );
      this.svc.createWiki(
        this.wiki,
        this.o.wikiName ?? this.project.name.replace(/^./, (c) => c.toUpperCase()),
        cal.definition,
      );
      this.report.createdWiki = true;
    }
    const rules = this.project.pack?.rules ?? {};
    const cons = isObj(rules.consistency) ? rules.consistency : null;
    const present = str(cons?.present);
    if (present) {
      const p = textPoint(this.svc.store.calendar(this.svc.wiki(this.wiki).id), present);
      if ('date' in p) {
        this.presentPoint = p.date;
        const cur = this.svc.present(this.wiki);
        if (canonical(cur?.date ?? null) !== canonical(p.date)) this.svc.setPresent(this.wiki, p.date);
      } else this.report.warnings.push(`The pack's present (“${present}”) cannot be read: ${p.why}`);
    } else
      this.report.warnings.push('The pack names no present: facts imported without dates have no “by” date.');
  }

  private ensureTypes() {
    const w = this.svc.wiki(this.wiki);
    for (const [key, def] of Object.entries(IMPORT_TYPES)) {
      const cur = this.svc.store.typeDef(w.id, key);
      if (cur && canonical(cur) === canonical(def)) continue;
      const approved = this.svc.db
        .prepare('SELECT 1 FROM types WHERE wiki_id = ? AND key = ? AND approved = 1')
        .get(w.id, key);
      this.svc.store.defineType(w.id, key, def, false);
      this.report.types.push(
        `${key}: a draft version${cur ? ' with the fields the import needs' : ''}${approved ? ' (an approved version exists and still applies: approve the draft for its fields to be used)' : ''}`,
      );
    }
  }

  // ----------------------------------------------------------------------------------------- the plan

  private pathOf(id: string): { ids: string[]; names: string[]; kinds: string[] } {
    const ids: string[] = [];
    const names: string[] = [];
    const kinds: string[] = [];
    let cur: string | null = id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const p = this.world.pages.get(cur);
      if (!p) break;
      const c = classifyName(p.name);
      ids.unshift(cur);
      names.unshift(c.displayName);
      kinds.unshift(cur === this.world.rootId ? 'root' : c.kind);
      cur = p.parentId;
    }
    return { ids, names, kinds };
  }

  private async plan() {
    const settings = this.project.settings;
    const propertiesName = str(settings.treePropertiesName) ?? 'PROPERTIES';
    const ctx = labelContext(this.world.rootId, lifecycleFrom(settings));
    // W2a.1 (ADR 0106): the pack's governance pages, each with the tabs it names. On Arkona every source sits on the
    // AI REPOSITORY root, so nothing may inherit governance from a listed page through the root, an area index or a
    // page that holds canon pages (`barrier`).
    const listed = new Map<string, Set<string>>();
    for (const g of this.project.pack?.governance ?? []) {
      const id = str(g.resourceId);
      if (!id) continue;
      const project = str(g.project);
      if (project && normKey(project) !== normKey(this.project.name)) continue;
      const tabs = listed.get(id) ?? new Set<string>();
      const doc = str(g.documentId);
      if (doc) tabs.add(doc);
      listed.set(id, tabs);
    }
    const holdsCanon = new Set<string>();
    for (const p of this.world.pages.values()) {
      const k = classifyName(p.name).kind;
      if (k !== 'bsrc' && k !== 'bwrk') continue;
      const seen = new Set<string>();
      for (let cur = p.parentId; cur && !seen.has(cur); cur = this.world.pages.get(cur)?.parentId ?? null) {
        seen.add(cur);
        holdsCanon.add(cur);
      }
    }
    const barrier = (id: string): boolean => {
      if (id === this.world.rootId || holdsCanon.has(id)) return true;
      const w = this.world.pages.get(id);
      if (!w || classifyName(w.name).kind !== 'index') return false;
      if (w.parentId === this.world.rootId) return true; // an area index (Main CANON and the like)
      const l = labelsOf(this.pathOf(id), ctx);
      return l.area !== null || l.lifecycle !== null;
    };
    const chronology = isObj(settings.chronology) ? settings.chronology : null;
    const chronologyId = str(chronology?.resourceId);
    const registryRoots = new Map(
      this.bridge
        .registryTypes(this.project.id)
        .filter((t) => t.rootIndexId)
        .map((t) => [t.rootIndexId!, t.singular]),
    );
    const children = new Map<string, string[]>();
    for (const p of this.world.pages.values())
      if (p.parentId) children.set(p.parentId, [...(children.get(p.parentId) ?? []), p.id]);
    this.children = children;
    // W2a.2 (ADR 0107): the narrative planning pages (under Narratives, or named as the narrative tools name them) and
    // the tags the tree holds for each page.
    const narrativesName = normKey(this.narrativeRules.indexes?.narratives ?? 'Narratives');
    const narrativesIdx = [...this.world.pages.values()].filter((w) => {
      const c = classifyName(w.name);
      return c.kind === 'index' && normKey(c.displayName) === narrativesName;
    });
    const narrativesId = narrativesIdx.length === 1 ? narrativesIdx[0]!.id : null;
    if (narrativesIdx.length > 1)
      this.report.warnings.push(
        `${narrativesIdx.length} indexes are named “${this.narrativeRules.indexes?.narratives ?? 'Narratives'}”: none is taken as Narratives (pages are found as narrative by their names alone).`,
      );
    const treeTags = this.bridge.treeTags(this.project.id);

    // Each page's classification and sidebar.
    for (const p of this.world.pages.values()) {
      const c = classifyName(p.name);
      const path = this.pathOf(p.id);
      const labels = labelsOf(path, ctx);
      const sidebar = p.sidebarSha
        ? readSidebar(await this.source.piece(p.sidebarSha), propertiesName)
        : { rows: [], otherSidebar: [], collections: [] };
      const rt = rowOf(sidebar.rows, str(settings.treeReferenceTypeRow) ?? 'Reference Type')?.text || null;
      const subj = rowOf(sidebar.rows, 'Subject');
      let tags: string[] = [];
      let tagSource: PagePlan['tagSource'] = null;
      const fromTree = treeTags.get(p.id);
      if (fromTree) {
        tags = fromTree;
        tagSource = 'tree';
      } else if (p.resourceSha) {
        const res = await this.source.piece(p.resourceSha);
        if (isObj(res) && Array.isArray(res.tags)) {
          tags = (res.tags as unknown[]).filter((t): t is string => typeof t === 'string');
          tagSource = 'snapshot';
        }
      }
      const plan: PagePlan = {
        id: p.id,
        rawName: p.name,
        display: c.displayName,
        kind: p.id === this.world.rootId ? 'root' : c.kind,
        disposition: 'canon',
        reason: '',
        parentId: p.parentId,
        referenceType: rt,
        lifecycle: labels.lifecycle,
        scope:
          rowOf(sidebar.rows, str(settings.treeScopeRow) ?? 'Scope')?.text ||
          rowOf(sidebar.rows, 'Index Scope')?.text ||
          null,
        subjectText: subj?.text || null,
        subjectMentions: subj?.mentions ?? [],
        canonicalName: rowOf(sidebar.rows, 'Canonical Display Name')?.text || null,
        rows: sidebar.rows,
        otherSidebar: sidebar.otherSidebar,
        collections: sidebar.collections,
        tags,
        tagSource,
        type: null,
        subject: null,
        docName: c.displayName,
      };
      const claim = governanceClaim({ path, listed, barrier, rootId: this.world.rootId });
      const kids = children.get(p.id) ?? [];
      if (claim) {
        plan.claim = claim;
        this.dispose(
          plan,
          'governance',
          claim.how === 'itself'
            ? claim.tabs
              ? `a governance page of the pack's: only the tabs it names (${claim.tabs.join(', ')})`
              : "a governance page of the pack's"
            : claim.how === 'index'
              ? `under the Repository Governance index (${claim.id})`
              : `under the pack's governance page ${claim.name} (${claim.id})`,
        );
      } else if (plan.kind === 'root') this.dispose(plan, 'root', 'the AI REPOSITORY’s root: navigation');
      else if (chronologyId && p.id === chronologyId)
        this.dispose(
          plan,
          'generated',
          'the confirmed Universal Chronology: its tables are generated from the timelines, not imported (its timeline events are, and any table row with no timeline event)',
        );
      else if (labels.area === 'legacy') this.dispose(plan, 'legacy', 'in the Legacy Canon Archive');
      else if (labels.lifecycle !== 'Archived' && this.narrativePlace(plan, c.kind, path.ids, narrativesId)) {
        // W2a.2: disposed inside (a narrative document, or a Narratives index as navigation).
      } else if (labels.area === 'design') {
        if (c.kind === 'index')
          this.dispose(plan, 'navigation', 'a Design References index (its pages are guides)');
        else {
          plan.folder = '';
          this.dispose(plan, 'guide', 'in the Design References: material for agents, a wiki-level guide');
        }
      } else if (labels.lifecycle === 'Archived') this.dispose(plan, 'archived', 'Archived');
      else if (c.kind === 'index' && c.role === 'nav') this.dispose(plan, 'navigation', NAV_REASON);
      else if (c.kind === 'index' && labels.lifecycle === 'Working')
        this.dispose(plan, 'navigation', 'the Working area’s index');
      else if (c.kind === 'index') {
        const pageKids = kids.filter((k) => classifyName(this.world.pages.get(k)!.name).kind !== 'index');
        if (pageKids.length === 0 || registryRoots.has(p.id))
          this.dispose(
            plan,
            'navigation',
            registryRoots.has(p.id)
              ? `the root index of the registry type ${registryRoots.get(p.id)}`
              : 'an index that only groups other indexes',
          );
        else plan.disposition = 'index';
      } else if (labels.lifecycle === 'Working') plan.disposition = 'working';
      else {
        const t = rt ? typeOfReferenceType(rt, this.categories) : null;
        if (t === 'generated')
          this.dispose(
            plan,
            'generated',
            `a ${rt}: generated from the chronology, not imported (its timeline events are)`,
          );
        else plan.type = t;
        if (rt && t === null)
          this.report.unknownReferenceTypes.set(rt, (this.report.unknownReferenceTypes.get(rt) ?? 0) + 1);
      }
      this.plans.set(p.id, plan);
    }

    // Subjects: a subject index and the pages that belong to it; every other canon page its own subject.
    const registryTypeOf = (id: string): string | null => {
      for (const anc of this.pathOf(id).ids) {
        const singular = registryRoots.get(anc);
        if (singular) return typeOfReferenceType(singular, new Map([[normKey(singular), singular]]));
      }
      return null;
    };
    // W2b (amendment A): an index's names: its own, and those its own pages give it (a page whose name is the index's
    // with a role after it, or whose Subject or Canonical Display Name is the index's): their canonical display names,
    // aliases (split on top-level separators only) and former names.
    const namesCache = new Map<string, Set<string>>();
    const indexNames = (index: PagePlan): Set<string> => {
      let set = namesCache.get(index.id);
      if (set) return set;
      set = new Set([normKey(index.display)]);
      const want = normKey(index.display);
      for (const k of this.children.get(index.id) ?? []) {
        const c = this.plans.get(k);
        if (!c || c.disposition === 'index') continue;
        const strong =
          roleAfter(c.display, index.display) !== null ||
          (c.subjectText !== null && normKey(subjectName(c.subjectText)) === want) ||
          (c.canonicalName !== null && normKey(c.canonicalName) === want) ||
          c.subjectMentions.includes(index.id);
        if (!strong) continue;
        if (c.canonicalName) set.add(normKey(c.canonicalName));
        for (const key of ['Aliases', 'Former Names', 'Former Name', 'Previous Names'])
          for (const a of nameValues(rowOf(c.rows, key)?.text ?? '')) set.add(normKey(a.name));
      }
      namesCache.set(index.id, set);
      return set;
    };
    // W2b.1: an index's type: its registry type, else the type most of the pages that plainly belong to it share (a
    // page named for it with a role after its name, or whose whole Subject or Canonical Display Name is its name);
    // null when that does not settle it.
    const typeCache = new Map<string, string | null>();
    const indexType = (index: PagePlan): string | null => {
      if (typeCache.has(index.id)) return typeCache.get(index.id)!;
      let t = registryTypeOf(index.id);
      if (!t) {
        const want = normKey(index.display);
        const counts = new Map<string, number>();
        for (const k of this.children.get(index.id) ?? []) {
          const c = this.plans.get(k);
          if (!c?.type || c.type === 'generated' || c.disposition === 'index') continue;
          const plain =
            normKey(c.subjectText ?? '') === want ||
            normKey(c.canonicalName ?? '') === want ||
            c.subjectMentions.includes(index.id);
          if (plain) counts.set(c.type, (counts.get(c.type) ?? 0) + 1);
        }
        const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        t = ranked.length && (ranked.length === 1 || ranked[0]![1] > ranked[1]![1]) ? ranked[0]![0] : null;
      }
      typeCache.set(index.id, t);
      return t;
    };
    // W2b.1: a page joins its subject only when the page's mapped type is the subject's (a Polity Constitution
    // Reference joins its polity; an Institution Reference named for the polity stays an institution of its own).
    const typeClash = (plan: PagePlan, index: PagePlan): string | null => {
      if (!plan.type || plan.type === 'generated') return null;
      const t = indexType(index);
      return t && t !== plan.type ? t : null;
    };
    const clashes = new Map<
      string,
      { page: string; subject: string; pageType: string; subjectType: string }
    >();
    const belongs = (plan: PagePlan): string | null => {
      // The Subject fact first: a mention of the page (or index) the page is about.
      for (const m of plan.subjectMentions) {
        const t = this.plans.get(m);
        if (!t) continue;
        const idx =
          t.disposition === 'index'
            ? t
            : t.parentId && this.plans.get(t.parentId)?.disposition === 'index'
              ? this.plans.get(t.parentId)!
              : null;
        if (!idx) continue;
        const clash = typeClash(plan, idx);
        if (clash) {
          clashes.set(plan.id, {
            page: plan.rawName,
            subject: idx.display,
            pageType: plan.type!,
            subjectType: clash,
          });
          return null;
        }
        return idx.id;
      }
      const parent = plan.parentId ? this.plans.get(plan.parentId) : undefined;
      if (parent?.disposition !== 'index') return null;
      // W2b (ADR 0108, amendment A): a Subject is resolved, never compared whole: its descriptor (after a dash, a colon
      // or a bracket) is dropped, and the name left is matched against the index's names (its own, and the canonical
      // display names, aliases and former names its pages give it).
      const names = indexNames(parent);
      const subj = plan.subjectText ? normKey(subjectName(plan.subjectText)) : null;
      // W2a.2: a page whose own Subject names something else is about that, not about the index it sits under, even
      // when its name begins with the index's (`Shenxia - Imperial State` under the continent `Shenxia`).
      if (subj !== null && subj !== '' && !names.has(subj)) return null;
      const clash = typeClash(plan, parent);
      if (clash) {
        const named =
          (subj !== null && names.has(subj)) ||
          roleAfter(plan.display, parent.display) !== null ||
          names.has(normKey(plan.display)) ||
          (plan.canonicalName !== null && normKey(plan.canonicalName) === normKey(parent.display));
        if (named)
          clashes.set(plan.id, {
            page: plan.rawName,
            subject: parent.display,
            pageType: plan.type!,
            subjectType: clash,
          });
        return null;
      }
      if (subj !== null && names.has(subj) && normKey(plan.subjectText!) !== normKey(parent.display))
        // W2b: listed where W2a.2's whole-string comparison made the page an entity of its own.
        this.rejoined.set(plan.id, {
          page: plan.rawName,
          subject: plan.subjectText!,
          joined: parent.display,
          how:
            subj === normKey(parent.display)
              ? 'its Subject with the descriptor dropped is the index’s name'
              : 'its Subject (descriptor dropped) is a name the index’s own pages give it (canonical display name, alias or former name)',
        });
      if (roleAfter(plan.display, parent.display) !== null) return parent.id;
      if (subj !== null && names.has(subj)) return parent.id;
      if (plan.canonicalName && normKey(plan.canonicalName) === normKey(parent.display)) return parent.id;
      if (names.has(normKey(plan.display))) return parent.id;
      return null;
    };
    // An index is a subject index only when a page confirms it belongs there (its name, its Subject or its Canonical
    // Display Name): an index whose pages are each about their own subject only groups them (navigation).
    const confirmed = new Set<string>();
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'canon' && plan.disposition !== 'working') continue;
      if (plan.type === 'relationship' || plan.type === 'event') continue;
      const into = belongs(plan);
      if (into) confirmed.add(into);
    }
    for (const plan of this.plans.values())
      if (plan.disposition === 'index' && !confirmed.has(plan.id))
        this.dispose(plan, 'navigation', 'an index none of whose pages says it is about it (it groups them)');
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'index') continue;
      const s: Subject = {
        key: plan.id,
        type: registryTypeOf(plan.id) ?? '',
        name: plan.display,
        pages: [plan.id],
        anchor: plan.id,
        participants: [],
      };
      this.subjects.set(plan.id, s);
      plan.subject = plan.id;
      plan.docName = 'Index';
    }
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'canon' && plan.disposition !== 'working') continue;
      const isOwnEntity = plan.type === 'relationship' || plan.type === 'event';
      const into = isOwnEntity ? null : belongs(plan);
      const tpl = templated(plan.display);
      plan.docName =
        (into ? roleAfter(plan.display, this.plans.get(into)!.display) : null) ??
        (plan.referenceType
          ? (this.roleOfType.get(normKey(plan.referenceType)) ?? plan.referenceType)
          : null) ??
        plan.display;
      if (plan.disposition === 'working') {
        plan.subject = into;
        continue;
      }
      if (into) {
        plan.subject = into;
        const s = this.subjects.get(into)!;
        s.pages.push(plan.id);
        if (!s.type && plan.type) s.type = plan.type;
      } else {
        const parent = plan.parentId ? this.plans.get(plan.parentId) : undefined;
        const clash = clashes.get(plan.id);
        if (clash)
          this.report.enrichment.push({
            subject: plan.display,
            why: `its Subject or name says it is about “${clash.subject}”, but it is a ${clash.pageType} page and “${clash.subject}” a ${clash.subjectType}: imported as its own ${clash.pageType}`,
          });
        else if (parent?.disposition === 'index' && !isOwnEntity)
          this.report.enrichment.push({
            subject: plan.display,
            why: `under the index “${parent.display}” but neither its name nor its Subject says it is about “${parent.display}”: imported as its own entity`,
          });
        const s: Subject = {
          key: plan.id,
          type: plan.type ?? registryTypeOf(plan.id) ?? '',
          name:
            plan.canonicalName ??
            (isOwnEntity
              ? (plan.subjectText ?? tpl?.subject ?? plan.display)
              : (tpl?.subject ?? plan.display)),
          pages: [plan.id],
          anchor: plan.id,
          participants: [],
        };
        this.subjects.set(plan.id, s);
        plan.subject = plan.id;
        if (isOwnEntity)
          plan.docName = plan.referenceType
            ? (this.roleOfType.get(normKey(plan.referenceType)) ?? plan.referenceType)
            : plan.display;
      }
    }
    // W2b.2 (ADR 0110): the owner's grouping rulings and the generic grouping rules G1, G3 and G2.
    this.groupPages(clashes);
    // W2b (ADR 0108): the owner's identity rulings, before names and entities are settled.
    this.applyIdentityRulings();
    // Names, types and participants.
    for (const s of this.subjects.values()) {
      const pages = s.pages.map((id) => this.plans.get(id)!);
      const core = pages.find((p) => p.canonicalName) ?? null;
      if (core?.canonicalName && !s.identity && !s.grouping) s.name = core.canonicalName;
      if (!s.type) {
        const t = pages.map((p) => p.type).find((x) => x);
        s.type = t ?? '';
      }
      const kinds = new Set(pages.map((p) => p.type).filter((x): x is string => !!x && x !== 'generated'));
      if (kinds.size > 1 && !s.grouping)
        this.report.enrichment.push({
          subject: s.name,
          why: `its pages' Reference Types are of several types (${[...kinds].sort().join(', ')}): imported as one ${s.type || 'entity'}, for the owner to check`,
        });
      if (!s.type || !(s.type in IMPORT_TYPES)) {
        this.report.unclassified.push({
          page: this.plans.get(s.anchor)!.rawName,
          why: pages.some((p) => p.referenceType)
            ? `its Reference Type (${pages
                .map((p) => p.referenceType)
                .filter(Boolean)
                .join(', ')}) is not in the mapping`
            : 'no Reference Type, and no registry type above it',
        });
        s.type = 'unclassified';
      }
      if (
        s.type === 'character' &&
        !s.identity &&
        pages.some((p) =>
          /\b(first|second|third|previous|former)\s+(life|incarnation)\b/i.test(
            p.rows.map((r) => r.text).join(' '),
          ),
        )
      )
        this.report.enrichment.push({
          subject: s.name,
          why: 'its Temporal Scope or Life State names more than one life: imported as one person with one incarnation, for the owner to split',
        });
      for (const id of s.pages) this.pageEntity.set(id, derivedUid('e', `${this.wiki}|subject:${s.key}`));
      // W2b: an incarnation's pages are about the incarnation (a mention of one resolves to it).
      for (const [id, life] of s.lifeOf ?? []) this.pageEntity.set(id, this.lifeUid(s.key, life));
      // W2b.1: what each entity id the import makes stands for, so a failure can name it.
      this.uidOrigin.set(
        this.entityUid(s.key),
        `${s.name} (${s.type || 'entity'}, from ${this.plans.get(s.anchor)!.rawName})`,
      );
      s.identity?.incarnations.forEach((inc, i) =>
        this.uidOrigin.set(
          this.lifeUid(s.key, i),
          `${inc.name} (incarnation ${i + 1} of ${s.name}, by the owner's ruling “${s.identity!.key}”)`,
        ),
      );
    }
    this.identityCandidates();
    this.likelySplits();
    this.report.grouping.rejoined = [...this.rejoined.values()].sort((a, b) => a.page.localeCompare(b.page));
    // Relationship participants (after every page's entity is known).
    this.resolveParticipants();
    // Timeline events (from canon and generated pages' time documents), and the chronology tables' rows that have no
    // timeline event (W2a.1: an age table's undated or unsynchronised row would otherwise be lost with the table).
    const cal = this.planCal;
    const links = this.bridge.chronologyLinks(this.project.id);
    for (const plan of this.plans.values()) {
      if (!['canon', 'generated', 'index'].includes(plan.disposition)) continue;
      const w = this.world.pages.get(plan.id)!;
      for (const d of w.docs.values()) {
        if (d.type !== 'time') continue;
        const piece = await this.source.piece(d.sha256);
        const list =
          isObj(piece) && Array.isArray(piece.events) ? (piece.events as unknown[]).filter(isObj) : [];
        for (const ev of list) {
          const id = str(ev.id);
          if (!id) continue;
          const type = str(ev.type);
          if (type === 'placeholder' || type === 'invisible-placeholder') {
            this.report.events.placeholders++;
            continue;
          }
          const start = typeof ev.start === 'number' ? ev.start : null;
          let date: DateSpec | null = null;
          let why: string | undefined;
          if (start === null) why = 'no date';
          else if (!cal) why = 'the bridge holds no calendar to read it by';
          else
            try {
              date = eventDate(
                cal,
                start,
                typeof ev.end === 'number' ? ev.end : null,
                typeof ev.detail === 'number' ? ev.detail : 3,
              );
            } catch (e) {
              why = e instanceof Error ? e.message : String(e);
            }
          const key = `event:${d.id}:${id}`;
          const name = str(ev.name)?.trim() || `Event ${id}`;
          this.subjects.set(key, {
            key,
            type: 'event',
            name,
            pages: [],
            anchor: plan.id,
            participants: [],
            event: { doc: d.id, id, date, uri: str(ev.uri), ...(why ? { why } : {}) },
          });
        }
      }
      if (plan.disposition !== 'generated') continue;
      // The age tables (W2b.2, ADR 0110): each row paired with its timeline event by the chronology check's own code
      // (src/wiki/import/chronology.ts), so the import and the check never disagree; a row the check pairs with no
      // event is an event of its own, dated by its Date cell where the calendar reads it.
      const tabs: ChronologyDoc[] = [];
      for (const d of w.docs.values())
        tabs.push({ id: d.id, name: d.name ?? '', type: d.type, piece: await this.source.piece(d.sha256) });
      const pairing = await pairChronologyRows({
        pageId: plan.id,
        docs: tabs,
        settings: chronology,
        calendar: checkCalendar(this.bridge.calendar(this.project.id)?.definition ?? null),
        links,
        tableOnly: this.bridge.tableOnlyMarks(this.project.id),
      });
      if (pairing.tableRows > 0)
        this.report.events.tableRows = {
          rows: (this.report.events.tableRows?.rows ?? 0) + pairing.tableRows,
          paired: (this.report.events.tableRows?.paired ?? 0) + pairing.paired,
          pairedBy: Object.fromEntries(
            [
              ...new Set([
                ...Object.keys(this.report.events.tableRows?.pairedBy ?? {}),
                ...Object.keys(pairing.pairedBy),
              ]),
            ]
              .sort()
              .map((k) => [k, (this.report.events.tableRows?.pairedBy[k] ?? 0) + (pairing.pairedBy[k] ?? 0)]),
          ),
        };
      const rows = pairing.unpaired;
      if (rows.length === 0) continue;
      // Rows the timelines should hold but no event matched mean the matching failed: then no row is made an event,
      // and each such row is named.
      if (rows.length > Math.max(0, pairing.tableRows - pairing.events)) {
        this.report.warnings.push(
          `${plan.rawName}: ${rows.length} of its ${pairing.tableRows} chronology table rows match no timeline event, more than the ${Math.max(0, pairing.tableRows - pairing.events)} its ${pairing.events} events leave: the rows are not imported as events of their own (chronology_links may be out of date; run the chronology check). The rows: ${rows
            .map(
              (r) =>
                `${tabs.find((t) => t.id === r.doc)?.name ?? r.doc} (${r.doc}) row ${r.id}: “${r.name}”, date “${r.dateText}”`,
            )
            .join('; ')}.`,
        );
        continue;
      }
      for (const r of rows) {
        let date: DateSpec | null = null;
        let why: string | undefined;
        let note: string | undefined;
        if (r.dateText === '' || PLACEHOLDERS.has(r.dateText.toLowerCase())) why = 'no date in its table row';
        else if (!cal) why = 'the bridge holds no calendar to read it by';
        else {
          const tp = textDate(cal, r.dateText, this.eraMap);
          if ('date' in tp) {
            date = tp.date;
            note = tp.legacy
              ? `from its chronology table row; converted from a legacy date: ${tp.legacy}`
              : 'from its chronology table row (no timeline event)';
          } else why = `its table row's date “${r.dateText}” cannot be read: ${tp.why}`;
        }
        const key = `row:${r.doc}:${r.id}`;
        this.subjects.set(key, {
          key,
          type: 'event',
          name: r.name,
          pages: [],
          anchor: plan.id,
          participants: [],
          event: {
            doc: r.doc,
            id: r.id,
            date,
            uri: r.page ? `lk://resources/${r.page}` : null,
            row: true,
            ...(why ? { why } : {}),
            ...(note ? { note } : {}),
          },
        });
        this.report.events.fromTableRows++;
      }
    }
    for (const plan of this.plans.values())
      this.report.pages.byDisposition[plan.disposition] =
        (this.report.pages.byDisposition[plan.disposition] ?? 0) + 1;
  }

  /** W2a.2: the pack's narrative rules (the narrative tools' names), or the narrative tools' own defaults. */
  private get narrativeRules(): Partial<NarrativeRules> & Pick<NarrativeRules, 'names'> {
    const rules = this.project.pack?.rules ?? {};
    const n = isObj(rules.narrative) ? rules.narrative : null;
    if (n && isObj(n.names) && typeof n.names.storyMap === 'string') return n as unknown as NarrativeRules;
    return {
      indexes: { narratives: 'Narratives', continuities: 'Continuities', main: 'Main CANON' },
      names: {
        storyMap: 'Story Map',
        actMap: 'Act {n} Map',
        chapterPlan: 'Chapter {n} Plan',
        act: 'Act {n} - {Title}',
        chapter: 'Chapter {n} - {Title}',
        chronologyMap: ['Life or Chronology Map', 'Chronology Map', 'Life Map'],
      },
    };
  }

  /**
   * W2a.2 (ADR 0107): a narrative planning page, as the bridge classifies one: any page under Narratives (an index
   * there is navigation; a page with a lifecycle prefix is canon filed there, as the narrative tools hold), or an
   * unprefixed page named as a narrative page (a Story Map, an Act Map, a Chapter Plan, a chapter). Its folder is the
   * indexes between Narratives (or the root) and the page; its order the narrative tools' (maps first, then acts and
   * chapters by number, the rest by LegendKeeper's order). True when it disposed the page.
   */
  private narrativePlace(
    plan: PagePlan,
    kind: string,
    ids: readonly string[],
    narrativesId: string | null,
  ): boolean {
    const rules = this.narrativeRules as NarrativeRules;
    const at = narrativesId ? ids.indexOf(narrativesId) : -1;
    const under = at >= 0 && at < ids.length - 1;
    if (under && kind === 'index') {
      this.dispose(
        plan,
        'navigation',
        'a Narratives index (a continuity, story or act): its order is kept on the narrative documents',
      );
      return true;
    }
    if (kind !== 'unclassified') return false;
    if (!under && !parseNarrativeName(rules, plan.display, false)) return false;
    const base = under ? at + 1 : ids[0] === this.world.rootId ? 1 : 0;
    const chain = ids.slice(base);
    const order: (string | number)[] = [];
    const names: string[] = [];
    if (under)
      plan.narrativeChain = chain.map((id) => {
        const w = this.world.pages.get(id)!;
        const c = classifyName(w.name);
        return { id, display: c.displayName, isIndex: c.kind === 'index' };
      });
    for (const id of chain) {
      const w = this.world.pages.get(id)!;
      const c = classifyName(w.name);
      const parsed = parseNarrativeName(rules, c.displayName, c.kind === 'index');
      const r: [number, number] = !parsed
        ? [3, 0]
        : parsed.kind === 'storyMap' || parsed.kind === 'chronologyMap'
          ? [0, 0]
          : parsed.kind === 'act' || parsed.kind === 'actMap'
            ? [1, parsed.n ?? 0]
            : [2, parsed.n ?? 0];
      order.push(...r, w.rank ?? '', c.displayName);
      if (id !== plan.id) names.push(c.displayName);
    }
    plan.folder = names.join(' › ');
    plan.order = order;
    this.dispose(
      plan,
      'narrative',
      under
        ? 'under Narratives: a narrative planning page, a wiki-level narrative document'
        : 'named as a narrative planning page: a wiki-level narrative document',
    );
    return true;
  }

  private svcCal(): WikiCalendar | null {
    try {
      return this.svc.store.calendar(this.svc.wiki(this.wiki).id);
    } catch {
      return null;
    }
  }

  /** The calendar the wiki would be created with (the bridge's copy of LegendKeeper's), for a plan before any wiki. */
  private bridgeCal(): WikiCalendar | null {
    const cal = this.bridge.calendar(this.project.id);
    if (!cal?.definition) return null;
    try {
      return new WikiCalendar(0, cal.definition);
    } catch {
      return null;
    }
  }

  /** The calendar of the plan and of the dates: the wiki's, else the bridge's. */
  private planCal: WikiCalendar | null = null;
  private cal(): WikiCalendar | null {
    return this.svcCal() ?? this.planCal;
  }

  /** W2a.1: the plan in counts, before anything is written (`--plan` prints it; the sanity guard reads it). */
  private summarisePlan() {
    const p = emptyPlan();
    for (const plan of this.plans.values()) {
      countPage(p, plan.disposition, this.pageType(plan), plan.rawName);
      if (plan.claim) p.governance.push({ page: plan.rawName, id: plan.id, claimedBy: plan.claim });
    }
    p.governance.sort((a, b) => a.page.localeCompare(b.page));
    for (const s of this.subjects.values()) {
      if (s.event) {
        p.events.total++;
        if (s.event.date) p.events.dated++;
        if (s.event.row) p.events.fromTableRows++;
        continue;
      }
      p.entities.total++;
      p.entities.byType[s.type] = (p.entities.byType[s.type] ?? 0) + 1;
    }
    p.events.placeholders = this.report.events.placeholders;
    this.report.plan = p;
  }

  /** A page's type in the plan: its entity's for a canon or index page, else what its Reference Type maps to. */
  private pageType(plan: PagePlan): string {
    if ((plan.disposition === 'canon' || plan.disposition === 'index') && plan.subject)
      return this.subjects.get(plan.subject)?.type || 'unclassified';
    if (plan.referenceType) return typeOfReferenceType(plan.referenceType, this.categories) ?? 'unmapped';
    return 'none';
  }

  private dispose(plan: PagePlan, disposition: string, reason: string) {
    plan.disposition = disposition;
    plan.reason = reason;
  }

  /**
   * W3b amendment: the place a place's page sat under in LegendKeeper: the index of another place (a continent, realm
   * or realmship, or any place) directly above its own index or page, or above one "… Regions" or "… Settlements &
   * Locations" folder there. Under anything else (a polity's index, a navigation index, another folder): none.
   */
  private containerOf(s: Subject): { uid: string; name: string } | null {
    let cur = this.plans.get(s.anchor)?.parentId ?? null;
    for (let hop = 0; cur && hop < 2; hop++) {
      const p = this.plans.get(cur);
      if (!p) return null;
      // A continent's "… Regions" or "… Settlements & Locations" folder (often an index of its own) is passed through.
      if (hop === 0 && /(?:^|\s)(?:Regions|Settlements\s*&\s*Locations)$/iu.test(p.display.trim())) {
        cur = p.parentId;
        continue;
      }
      const owner = p.subject ? this.subjects.get(p.subject) : undefined;
      if (owner && owner.anchor === p.id && owner.key !== s.key) {
        const uid = owner.type === 'place' ? this.pageEntity.get(owner.anchor) : undefined;
        return uid ? { uid, name: owner.name } : null;
      }
      return null;
    }
    return null;
  }

  private entityUid(subjectKey: string) {
    return derivedUid('e', `${this.wiki}|subject:${subjectKey}`);
  }

  /**
   * Mentions resolve by the page they point at: to the entity the page belongs to, or (W2a.2) to the wiki-level
   * document the page (or the named tab) became. Never by name, so two entities sharing a name stay apart.
   */
  private resolver(): Resolver {
    return (resourceId, documentId) => {
      if (documentId) {
        const wd = this.wikiDocByLk.get(documentId);
        if (wd) return { document: wd.uid, name: wd.name };
      }
      const e = this.pageEntity.get(resourceId);
      if (e) {
        const s = this.subjects.get(this.plans.get(resourceId)?.subject ?? '');
        return { entity: e, name: s?.name ?? '' };
      }
      // W2b (part 4 item 3): the generated Universal Chronology (and the pages generated from it) is the wiki's own
      // generated chronology view: the words kept, linked to wiki:view/chronology.
      const g = this.plans.get(resourceId);
      if (g?.disposition === 'generated')
        return { view: 'chronology' as const, name: classifyName(g.rawName).displayName };
      // W2b (part 4 item 4): a [NAV] page that plainly belongs to one subject stands for that subject's entity.
      if (g && g.disposition === 'navigation' && g.reason === NAV_REASON) {
        const n = this.navSubject(resourceId);
        if ('entity' in n) return { entity: n.entity, name: this.subjects.get(n.subject)?.name ?? '' };
      }
      const wd = resourceId !== this.world.rootId ? this.wikiDocs.get(resourceId)?.[0] : undefined;
      return wd ? { document: wd.uid, name: wd.name } : null;
    };
  }

  /**
   * W2b (ADR 0108, part 4 item 4): the one subject a [NAV] page plainly belongs to: every imported page under it (at
   * any depth) is part of the same entity. Otherwise, why not (none under it, or several subjects), for the report.
   */
  private navSubject(pageId: string): { entity: string; subject: string } | { why: string } {
    const hit = this.navCache.get(pageId);
    if (hit) return hit;
    const subjects = new Set<string>();
    const walk = (id: string, depth: number) => {
      if (depth > 6) return;
      for (const k of this.children.get(id) ?? []) {
        const plan = this.plans.get(k);
        if (plan?.subject && this.pageEntity.has(k)) subjects.add(plan.subject);
        walk(k, depth + 1);
      }
    };
    walk(pageId, 0);
    // Or it is named for one subject (“[NAV] Mehrana al-Khalid”), and nothing under it belongs to another.
    if (subjects.size === 0) {
      const want = normKey(subjectName(classifyName(this.plans.get(pageId)!.rawName).displayName));
      const named = [...this.subjects.values()].filter((x) => !x.event && normKey(x.name) === want);
      if (named.length === 1 && this.pageEntity.size) subjects.add(named[0]!.key);
    }
    const out: { entity: string; subject: string } | { why: string } =
      subjects.size === 1
        ? { entity: this.entityUid([...subjects][0]!), subject: [...subjects][0]! }
        : {
            why:
              subjects.size === 0
                ? 'a [NAV] page with no imported page under it, named for no one subject: its words are kept as text'
                : `a [NAV] page grouping ${subjects.size} subjects, not one: its words are kept as text`,
          };
    this.navCache.set(pageId, out);
    return out;
  }
  private readonly navCache = new Map<string, { entity: string; subject: string } | { why: string }>();

  /** W2a.2: LegendKeeper document id → the wiki-level document it became. */
  private wikiDocByLk = new Map<string, WikiDocPlan>();

  /**
   * W2a.2 (ADR 0107): a body collection that is LegendKeeper's automatic list of the page's children is navigation.
   * The evidence: a filtered collection whose filter names the parent (LegendKeeper computes its items), or a
   * collection listing exactly the page's children, each once. Anything else is a set of pages, converted.
   */
  private judgeFor(pageId: string): CollectionJudge {
    return ({ items, filter }) => {
      const kids = new Set(this.children.get(pageId) ?? []);
      if (items.length === 0 && filter !== null && /parent/i.test(JSON.stringify(filter)))
        return { navigation: 'a filtered collection of the page’s children (LegendKeeper computes it)' };
      if (
        items.length > 0 &&
        kids.size === items.length &&
        new Set(items).size === items.length &&
        items.every((i) => kids.has(i))
      )
        return {
          navigation: 'it lists exactly the page’s children, each once (LegendKeeper’s list of children)',
        };
      return null;
    };
  }

  /**
   * W2a.2 (ADR 0107): the wiki-level documents each governance, guide and narrative page becomes, tab by tab, in
   * LegendKeeper's tab order. A listed barrier (Arkona's root) gives governance only for the tabs the pack names; its
   * other tabs are guides (a tab named as a narrative planning page is narrative). Names are unique within their kind
   * and folder; narrative documents keep the narrative order.
   */
  private async planWikiDocs() {
    const rules = this.narrativeRules as NarrativeRules;
    const narrative = [...this.plans.values()]
      .filter((p) => p.disposition === 'narrative')
      .sort((a, b) => compareOrder(a.order ?? [], b.order ?? []));
    const pageRank = new Map(narrative.map((p, i) => [p.id, i]));
    // W4b.1 (ADR 0120): a story's pages become structured narrative documents, in the folder `<continuity> › <story>`;
    // a page whose story has no Story Map stays as it was (an unstructured narrative document, reported).
    const shapes = new Map<string, NarrativeShape>();
    for (const p of narrative) {
      const sh = p.narrativeChain ? shapeOf(rules, p.narrativeChain) : null;
      if (sh) shapes.set(p.id, sh);
    }
    const storyKey = (sh: NarrativeShape) => `${normKey(sh.continuity)}\u0000${normKey(sh.story ?? '')}`;
    const withMap = new Set([...shapes.values()].filter((x) => x.role === 'story').map(storyKey));
    const nar = (this.report.narrative ??= {
      stories: 0,
      acts: 0,
      plans: 0,
      chapters: 0,
      lifeMaps: 0,
      unstructured: [],
    });
    for (const [id, sh] of shapes)
      if (sh.role !== 'lifeMap' && !withMap.has(storyKey(sh))) {
        shapes.delete(id);
        this.report.warnings.push(
          `${this.plans.get(id)!.rawName}: its story “${sh.story}” has no Story Map, so it is kept as an unstructured narrative document.`,
        );
      }
    const used = new Set<string>();
    const unique = (kind: string, folder: string, name: string) => {
      let x = name;
      for (let i = 2; used.has(`${kind}\u0000${folder}\u0000${normKey(x)}`); i++) x = `${name} (${i})`;
      used.add(`${kind}\u0000${folder}\u0000${normKey(x)}`);
      return x;
    };
    const pages = [...this.plans.values()]
      .filter((p) => ['governance', 'guide', 'narrative'].includes(p.disposition))
      .sort((a, b) =>
        a.disposition === 'narrative' && b.disposition === 'narrative'
          ? pageRank.get(a.id)! - pageRank.get(b.id)!
          : a.rawName.localeCompare(b.rawName),
      );
    for (const plan of pages) {
      const page = this.world.pages.get(plan.id)!;
      const tabs = plan.claim?.tabs ? new Set(plan.claim.tabs) : null;
      const docs = await this.orderDocs(
        [...page.docs.values()].filter((d) => d.type === 'page' && !isHiddenDocument(d.name)),
      );
      const out: WikiDocPlan[] = [];
      docs.forEach((d, i) => {
        let kind: WikiDocPlan['kind'] =
          plan.disposition === 'governance' ? 'governance' : (plan.disposition as WikiDocPlan['kind']);
        const tab = d.entry.name;
        let name: string;
        if (plan.disposition === 'governance' && tabs) {
          if (!tabs.has(d.entry.id)) {
            // A tab of the root the pack does not name: material for agents (a guide), or plainly a narrative page.
            kind = tab && parseNarrativeName(rules, tab, false) ? 'narrative' : 'guide';
            this.report.unlistedTabs.push({ name: tab ?? d.entry.id, kind });
          }
          name = tab ?? plan.display;
        } else if (plan.disposition === 'governance') name = tab && docs.length > 1 ? tab : plan.display;
        else name = i > 0 && tab ? `${plan.display}: ${tab}` : plan.display;
        const shape = kind === 'narrative' && i === 0 ? shapes.get(plan.id) : undefined;
        let folder = kind === 'narrative' ? (plan.folder ?? '') : '';
        if (shape) {
          folder =
            shape.role === 'lifeMap'
              ? shape.title
                ? storyFolder(shape.continuity, shape.title)
                : shape.continuity
              : storyFolder(shape.continuity, shape.story!);
          name =
            shape.role === 'lifeMap'
              ? name
              : nameOf({
                  role: shape.role,
                  ...(shape.act !== undefined ? { act: shape.act } : {}),
                  ...(shape.number !== undefined ? { number: shape.number } : {}),
                  ...(shape.title !== undefined ? { title: shape.title } : {}),
                })!;
          const counts = {
            story: 'stories',
            act: 'acts',
            plan: 'plans',
            chapter: 'chapters',
            lifeMap: 'lifeMaps',
          } as const;
          nar[counts[shape.role]]++;
        } else if (kind === 'narrative') nar.unstructured.push(folder ? `${folder} › ${name}` : name);
        const wd: WikiDocPlan = {
          lkDoc: d.entry.id,
          uid: derivedUid('d', `${this.wiki}|doc:${d.entry.id}`),
          kind,
          name: unique(kind, folder, name),
          tab: tab ?? null,
          folder,
          position: kind === 'narrative' && pageRank.has(plan.id) ? pageRank.get(plan.id)! * 100 + i : null,
          page: plan.id,
          ...(shape ? { shape } : {}),
        };
        out.push(wd);
        this.wikiDocByLk.set(d.entry.id, wd);
        this.report.wikiDocuments.push({
          kind: wd.kind,
          name: wd.name,
          folder: wd.folder,
          page: plan.rawName,
          tab: wd.tab,
        });
      });
      this.wikiDocs.set(plan.id, out);
    }
  }

  /**
   * W2a.2 (ADR 0107): event pages and timeline events that are likely the same event: the same name, or the event
   * page's date (its Temporal Scope or Date row, read by the calendar) the same as a timeline event's. Usually the same
   * event, not always: never merged, only listed for enrichment.
   */
  private pairEvents() {
    const cal = this.planCal;
    const byName = new Map<string, Subject[]>();
    const byDate = new Map<string, Subject[]>();
    for (const s of this.subjects.values()) {
      if (!s.event) continue;
      const k = normKey(s.name);
      byName.set(k, [...(byName.get(k) ?? []), s]);
      if (s.event.date) {
        const d = canonical(s.event.date);
        byDate.set(d, [...(byDate.get(d) ?? []), s]);
      }
    }
    for (const s of this.subjects.values()) {
      if (s.event || s.type !== 'event') continue;
      const found = new Map<string, string>();
      for (const e of byName.get(normKey(s.name)) ?? []) found.set(e.key, 'the same name');
      if (cal)
        for (const pageId of s.pages) {
          const plan = this.plans.get(pageId)!;
          const text = (rowOf(plan.rows, 'Temporal Scope') ?? rowOf(plan.rows, 'Date'))?.text ?? '';
          if (text === '' || PLACEHOLDERS.has(text.toLowerCase())) continue;
          const tp = textDate(cal, text, this.eraMap);
          if (!('date' in tp)) continue;
          const same = byDate.get(canonical(tp.date)) ?? [];
          if (same.length > 3) continue; // a date many events share says nothing of which one
          for (const e of same) if (!found.has(e.key)) found.set(e.key, `the same date (${text})`);
        }
      for (const [key, why] of found)
        this.report.eventPairs.push({
          eventPage: this.plans.get(s.anchor)!.rawName,
          timelineEvent: this.subjects.get(key)!.name,
          why,
        });
    }
  }

  // ----------------------------------------------------------------------------------------- entities

  private wanted(s: Subject): boolean {
    if (!this.o.only) return true;
    if (s.pages.some((p) => this.o.only!.has(p))) return true;
    return s.event !== undefined && this.o.only.has(s.anchor);
  }

  private async ensureEntities() {
    const missing = [...this.subjects.values()].filter(
      (s) => this.svc.store.versionOf('entity', this.entityUid(s.key)) === null,
    );
    // OPS3 (ADR 0115): its own phase and count, reported after each batch (and the event loop let go between them).
    const total = missing.length;
    let done = 0;
    this.phaseLog(2, total ? `${n(total)} to create, in batches of 400` : 'none to create');
    this.tell({ phase: 'entities', entities: { done: 0, total } });
    const ops: unknown[] = [];
    let opsEntities = 0;
    const flush = () => {
      if (!ops.length) return;
      this.svc.edit(
        this.wiki,
        { author: IMPORTER, summary: `Import: ${ops.length} entities from snapshot ${this.world.newest.id}` },
        ops.splice(0),
      );
      this.report.revisions++;
      if (opsEntities) {
        done += opsEntities;
        opsEntities = 0;
        this.log(`… creating entities: ${n(done)} of ${n(total)}`);
        this.tell({ entities: { done, total } });
      }
    };
    const yieldNow = () => new Promise((r) => setImmediate(r));
    const keys: [string, string][] = [];
    for (const s of missing) {
      const uid = this.entityUid(s.key);
      ops.push({
        op: 'create_entity',
        type: s.type,
        name: s.name,
        uid,
        nameUid: derivedUid('f', `${this.wiki}|name:${s.key}`),
        ...(this.presentPoint ? { nameStart: { kind: 'unknown', by: this.presentPoint } } : {}),
        nameNote: NOTE,
        ...(IMPORT_TYPES[s.type]?.incarnations
          ? {
              firstLifeUid: derivedUid('e', `${this.wiki}|life:${s.key}`),
              firstLifeNameUid: derivedUid('f', `${this.wiki}|lifename:${s.key}`),
            }
          : {}),
      });
      keys.push([`subject:${s.key}`, uid]);
      this.report.entities.created++;
      this.report.entities.byType[s.type] = (this.report.entities.byType[s.type] ?? 0) + 1;
      opsEntities++;
      if (ops.length >= 400) {
        flush();
        await yieldNow();
      }
    }
    flush();
    // W2b.1: an identity ruling's later incarnations, before any subject is written: another subject's mention of an
    // incarnation's page refers to it, and it must exist whichever subject is written first. (The first incarnation is
    // made with the person, above.)
    for (const s of this.subjects.values()) {
      if (!s.identity || !IMPORT_TYPES[s.type]?.incarnations) continue;
      const person = this.entityUid(s.key);
      if (this.svc.store.versionOf('entity', person) === null) continue;
      for (const [i, inc] of s.identity.incarnations.entries()) {
        if (i === 0) continue;
        const uid = this.lifeUid(s.key, i);
        if (this.svc.store.versionOf('entity', uid) !== null) continue;
        ops.push({
          op: 'create_entity',
          type: 'incarnation',
          name: inc.name,
          person,
          uid,
          nameUid: derivedUid('f', `${this.wiki}|lifename:${s.key}:${i}`),
          ...(this.presentPoint ? { nameStart: { kind: 'unknown', by: this.presentPoint } } : {}),
          nameNote: NOTE,
        });
        if (ops.length >= 400) flush();
      }
    }
    flush();
    const w = this.svc.wiki(this.wiki).id;
    const put = this.svc.db.prepare(
      "INSERT OR IGNORE INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'entity', ?, '')",
    );
    this.svc.db.transaction(() => {
      for (const [k, u] of keys) put.run(w, k, u);
    })();
  }

  // ----------------------------------------------------------------------------------------- identity (W2b)

  private rulings: StoredRuling[] = [];
  /** W2b: pages W2a.2's literal Subject comparison split from their index, joined again by resolving the Subject. */
  private rejoined = new Map<string, { page: string; subject: string; joined: string; how: string }>();
  /** W2b.1: entity ids of subjects merged away (by an identity ruling), and the entity each now means. */
  private redirects = new Map<string, { to: string; why: string }>();
  /** W2b.1: what each entity id the import derives stands for (named in a failure). */
  private uidOrigin = new Map<string, string>();

  // ----------------------------------------------------------------------------------------- grouping (W2b.2)

  /** W2b.2: page id → the name of the subject the type guard kept it apart from (it is named by its own page name). */
  private guarded = new Map<string, string>();
  /** W2b.2: pages an owner's grouping ruling gathered (no generic rule moves them again). */
  private ruled = new Set<string>();

  /** A subject's type as far as it is known while grouping (its own, else its first typed page's). */
  private typeOfSubject(s: Subject): string {
    if (s.type) return s.type;
    for (const id of s.pages) {
      const t = this.plans.get(id)?.type;
      if (t && t !== 'generated') return t;
    }
    return '';
  }

  /** A page that holds a character's identity (the pack's identity Reference Types: Core, Compact Character Reference). */
  private isIdentityPage(p: PagePlan): boolean {
    return p.referenceType !== null && this.identityTypes.has(normKey(p.referenceType));
  }

  private get identityTypes(): Set<string> {
    const rules = this.project.pack?.rules ?? {};
    const rt =
      isObj(rules.retag) && Array.isArray(rules.retag.identityReferenceTypes)
        ? (rules.retag.identityReferenceTypes as unknown[]).filter((x): x is string => typeof x === 'string')
        : ['Character Core', 'Compact Character Reference'];
    return new Set(rt.map(normKey));
  }

  /** A subject made of one canon page standing on its own (no index, nothing joined to it, no ruling). */
  private isLone(s: Subject): boolean {
    if (s.event || s.grouping || s.pages.length !== 1 || s.anchor !== s.pages[0]) return false;
    const p = this.plans.get(s.anchor);
    return !!p && p.disposition === 'canon' && p.type !== 'relationship' && p.type !== 'event';
  }

  /**
   * Every name an entity goes by while grouping: its name, its index's name, its pages' Canonical Display Names, the
   * aliases and former names of the pages that name it (its anchor and any page with a Canonical Display Name), and an
   * owner's grouping ruling's names.
   */
  private namesOfSubject(s: Subject): Set<string> {
    const out = new Set<string>([normKey(s.name)]);
    const anchor = this.plans.get(s.anchor);
    if (anchor) out.add(normKey(anchor.display));
    for (const n of s.grouping?.names ?? []) out.add(normKey(n));
    for (const id of s.pages) {
      const p = this.plans.get(id);
      if (!p) continue;
      if (p.canonicalName) out.add(normKey(p.canonicalName));
      const naming =
        id === s.anchor ||
        p.canonicalName !== null ||
        (anchor?.disposition === 'index' &&
          (normKey(subjectName(p.subjectText ?? '')) === normKey(anchor.display) ||
            roleAfter(p.display, anchor.display) !== null));
      if (!naming) continue;
      for (const key of ['Aliases', 'Former Names', 'Former Name', 'Previous Names'])
        for (const a of nameValues(rowOf(p.rows, key)?.text ?? '')) out.add(normKey(a.name));
    }
    out.delete('');
    return out;
  }

  /** The document name a page joining an entity takes: its role after one of the entity's names, else its type's role. */
  private docNameIn(p: PagePlan, s: Subject, rest?: string): string {
    for (const n of [s.name, ...(s.grouping?.names ?? []), this.plans.get(s.anchor)?.display ?? ''])
      if (n) {
        const r = roleAfter(p.display, n);
        if (!r) continue;
        // “Vulniras - Historical Territorial Geography - Region” in Vulniras: the document is the geography, not “… - Region”.
        const tpl = templated(r);
        return tpl && this.typeSuffixes(p).has(normKey(tpl.role)) ? tpl.subject : r;
      }
    if (rest) return rest;
    return p.referenceType ? (this.roleOfType.get(normKey(p.referenceType)) ?? p.referenceType) : p.display;
  }

  /** Moves a page (and, when it is its subject's anchor, the whole subject) into another subject. */
  private joinInto(pageId: string, into: Subject, docName?: string) {
    const p = this.plans.get(pageId)!;
    const from = p.subject ? this.subjects.get(p.subject) : undefined;
    const moving = from && from.anchor === pageId ? [...from.pages] : [pageId];
    for (const id of moving) {
      const q = this.plans.get(id)!;
      if (from) {
        const i = from.pages.indexOf(id);
        if (i >= 0) from.pages.splice(i, 1);
      }
      q.subject = into.key;
      if (!into.pages.includes(id)) into.pages.push(id);
      if (q.disposition === 'index' && id !== into.anchor) q.docName = q.display;
    }
    if (docName) p.docName = docName;
    if (from && from.pages.length === 0) this.subjects.delete(from.key);
  }

  /**
   * W2b.2 (ADR 0110): the owner's grouping rulings, then the generic rules G1 (the same Subject and type in the same
   * place), G3 (a Subject that is the entity's name with more words, inside its subtree) and G2 (a Subject that names
   * exactly one entity of the page's type), with the Reference Types classified in between (G2 joins through a dropped
   * descriptor only a page of a document type). Never across types, never two entities that each have an index, never a
   * character's identity page into another entity.
   */
  private groupPages(clashes: ReadonlyMap<string, { subject: string }>) {
    for (const [id, c] of clashes) this.guarded.set(id, c.subject);
    const g = this.report.grouping;
    this.applyGroupingRulings();
    this.groupSamePlace();
    this.groupSubtrees();
    this.classifyTypes();
    this.groupBySubjectName();
    // A page kept apart by the type guard is named by its own page name, never by the subject it clashed with.
    for (const [id, clash] of this.guarded) {
      const p = this.plans.get(id)!;
      const s = p.subject ? this.subjects.get(p.subject) : undefined;
      if (!s || s.anchor !== id || p.canonicalName || s.grouping) continue;
      s.name = this.ownPageName(p, clash);
    }
    // Two documents of one entity never share a name: a later one takes its page's own name.
    for (const s of this.subjects.values()) {
      if (s.event || s.pages.length < 2) continue;
      const seen = new Set<string>();
      for (const id of s.pages) {
        const p = this.plans.get(id)!;
        if (p.disposition === 'working') continue;
        if (seen.has(normKey(p.docName))) p.docName = p.display;
        seen.add(normKey(p.docName));
      }
    }
    g.joins.sort((a, b) => a.rule.localeCompare(b.rule) || a.page.localeCompare(b.page));
    g.declined.sort((a, b) => a.rule.localeCompare(b.rule) || a.page.localeCompare(b.page));
  }

  /** A page's own name: its display name with the type suffix removed, unless that leaves the clashing subject's name. */
  private ownPageName(p: PagePlan, clash: string): string {
    const tpl = templated(p.display);
    if (!tpl) return p.display;
    const cut = this.typeSuffixes(p).has(normKey(tpl.role)) ? tpl.subject : p.display;
    return normKey(cut) === normKey(clash) ? p.display : cut;
  }

  /** The words a page's name may end in to say its type: its Reference Type (with and without “Reference”), role, type. */
  private typeSuffixes(p: PagePlan): Set<string> {
    const rt = p.referenceType ? normKey(p.referenceType) : null;
    return new Set(
      [
        rt,
        rt?.replace(/ reference$/u, ''),
        rt ? normKey(this.roleOfType.get(rt) ?? '') : null,
        p.type,
        p.type ? normKey(IMPORT_TYPES[p.type]?.label ?? '') : null,
      ].filter((x): x is string => !!x),
    );
  }

  /** The owner's grouping rulings: each gathers its pages into one entity of its type, beating every generic rule. */
  private applyGroupingRulings() {
    for (const r of this.rulings) {
      if (r.ruling.kind !== 'grouping') continue;
      const ru = r.ruling;
      if (!IMPORT_TYPES[ru.entity.type]) {
        this.report.warnings.push(
          `The owner's grouping ruling “${r.key}”: “${ru.entity.type}” is not a wiki type (${Object.keys(IMPORT_TYPES).sort().join(', ')}); it is not applied.`,
        );
        this.report.grouping.rulings.push({
          ruling: r.key,
          entity: ru.entity.name,
          type: ru.entity.type,
          applied: false,
          how: 'its type is not a wiki type',
          pages: [],
          unmatched: [],
        });
        continue;
      }
      const unmatched: string[] = [];
      const gathered: string[] = [];
      let root: string | null = null;
      const add = (id: string) => {
        const p = this.plans.get(id);
        if (!p || gathered.includes(id)) return;
        if (!['canon', 'index', 'working'].includes(p.disposition) && id !== root) return;
        gathered.push(id);
      };
      for (const sel of ru.gathers.subtrees ?? []) {
        const indexes = [...this.plans.values()].filter(
          (p) => p.kind === 'index' && !['archived', 'legacy', 'governance'].includes(p.disposition),
        );
        const byId = sel.id ? indexes.find((p) => p.id === sel.id) : undefined;
        const byName = indexes.filter((p) => normKey(p.display) === normKey(sel.index));
        const hit = byId ?? (byName.length === 1 ? byName[0] : undefined);
        if (sel.id && !byId && hit)
          this.report.warnings.push(
            `The owner's grouping ruling “${r.key}”: no index has the id ${sel.id}; the index named “${sel.index}” (${hit.id}) is used.`,
          );
        if (!hit) {
          unmatched.push(
            byName.length > 1 ? `${sel.index} (${byName.length} indexes have that name)` : sel.index,
          );
          continue;
        }
        root ??= hit.id;
        const stack = [hit.id];
        while (stack.length) {
          const id = stack.pop()!;
          add(id);
          stack.push(...(this.children.get(id) ?? []));
        }
      }
      for (const sel of ru.gathers.pages ?? []) {
        const m = pageMatcher(sel);
        const hits = [...this.plans.values()].filter(
          (p) => ['canon', 'index', 'working'].includes(p.disposition) && m(p),
        );
        if (!hits.length) unmatched.push(sel);
        for (const h of hits) add(h.id);
      }
      const names = [ru.entity.name, ...(ru.entity.otherNames ?? [])];
      const wanted = new Set(names.map(normKey));
      let target: Subject | undefined;
      let how: string;
      if (root) {
        const idx = this.plans.get(root)!;
        target = idx.subject ? this.subjects.get(idx.subject) : undefined;
        if (!target || target.anchor !== root) {
          // The index becomes the entity's own (a navigation index the ruling says is the entity's).
          if (idx.disposition !== 'index') {
            this.report.pages.byDisposition[idx.disposition] =
              (this.report.pages.byDisposition[idx.disposition] ?? 0) - 1;
            idx.disposition = 'index';
            idx.reason = `the index of ${ru.entity.name}, by the owner's grouping ruling “${r.key}”`;
          }
          target = {
            key: root,
            type: ru.entity.type,
            name: ru.entity.name,
            pages: [root],
            anchor: root,
            participants: [],
          };
          this.subjects.set(root, target);
          idx.subject = root;
          idx.docName = 'Index';
        }
        how = `the subtree of the index “${idx.display}”`;
      } else {
        const named = [...this.subjects.values()].filter(
          (s) =>
            !s.event &&
            this.typeOfSubject(s) === ru.entity.type &&
            !gathered.includes(s.anchor) &&
            [...this.namesOfSubject(s)].some((n) => wanted.has(n)),
        );
        if (named.length === 1) {
          target = named[0]!;
          how = `the ${ru.entity.type} “${target.name}”`;
        } else {
          const first = gathered
            .map((id) => this.plans.get(id)!.subject)
            .find((k) => k && this.subjects.has(k));
          target = first ? this.subjects.get(first) : undefined;
          how = 'its own pages';
          if (target) {
            const others = [...this.subjects.values()].filter(
              (s) => !s.event && [...this.namesOfSubject(s)].some((n) => wanted.has(n)) && s !== target,
            );
            this.report.warnings.push(
              `The owner's grouping ruling “${r.key}”: ${named.length > 1 ? `${named.length} entities of type ${ru.entity.type} carry its names` : `no ${ru.entity.type} is named ${ru.entity.name}`}${others.length && named.length === 0 ? ` (${others.map((s) => `${s.name}, a ${this.typeOfSubject(s) || 'entity'}`).join('; ')} carries one of its names)` : ''}: its pages are made one entity of their own.`,
            );
          }
        }
      }
      if (!target) {
        this.report.grouping.rulings.push({
          ruling: r.key,
          entity: ru.entity.name,
          type: ru.entity.type,
          applied: false,
          how: 'none of its pages is imported',
          pages: [],
          unmatched,
        });
        continue;
      }
      for (const id of gathered) {
        const p = this.plans.get(id)!;
        if (p.disposition === 'working') {
          p.subject = target.key;
          continue;
        }
        if (p.subject === target.key) {
          this.ruled.add(id);
          continue;
        }
        const named = { ...target, name: ru.entity.name, grouping: { key: r.key, uid: r.uid, names } };
        this.joinInto(id, target, this.docNameIn(p, named));
        this.ruled.add(id);
      }
      for (const id of target.pages) this.ruled.add(id);
      target.type = ru.entity.type;
      target.name = ru.entity.name;
      target.grouping = { key: r.key, uid: r.uid, names };
      this.report.grouping.rulings.push({
        ruling: r.key,
        entity: ru.entity.name,
        type: ru.entity.type,
        applied: true,
        how,
        pages: target.pages.map((id) => this.plans.get(id)!.rawName).sort(),
        unmatched,
      });
    }
  }

  /** Records a join for the report. */
  private joined(rule: 'G1' | 'G2' | 'G3', p: PagePlan, into: Subject, how: string) {
    this.report.grouping.joins.push({
      rule,
      page: p.rawName,
      entity: into.name,
      type: this.typeOfSubject(into),
      how,
    });
  }

  private declined(rule: 'G1' | 'G2' | 'G3', p: PagePlan, why: string) {
    this.report.grouping.declined.push({ rule, page: p.rawName, why });
    this.report.enrichment.push({ subject: p.display, why: `${rule} declined to join it: ${why}` });
  }

  /**
   * The page's whole Subject, normalised, or null when it has none. G1 compares the whole Subject (the amendment to
   * W2b.2): pages under one parent sharing only a prefix (“Falkenreich - Imperial Diet”, “Falkenreich - Imperial High
   * Court”) are distinct entities. Dropping a descriptor stays only where G2 allows it.
   */
  private wholeSubject(p: PagePlan): string | null {
    if (!p.subjectText) return null;
    const b = normKey(p.subjectText);
    return b === '' ? null : b;
  }

  /**
   * G1: pages with the same whole Subject and the same type in the same place are one entity: the same parent (a folder
   * or a page), or nested under a page with that Subject and type.
   */
  private groupSamePlace() {
    const free = (p: PagePlan) => {
      const s = p.subject ? this.subjects.get(p.subject) : undefined;
      return !!s && this.isLone(s) && !this.ruled.has(p.id) && !!p.type && p.type !== 'generated';
    };
    // Nested under a page with that Subject and type (the nearest such page above, through pages only).
    const ordered = [...this.plans.values()].sort(
      (a, b) => this.pathOf(a.id).ids.length - this.pathOf(b.id).ids.length,
    );
    for (const p of ordered) {
      if (!free(p)) continue;
      const base = this.wholeSubject(p);
      if (!base) continue;
      for (let cur = p.parentId; cur; cur = this.plans.get(cur)?.parentId ?? null) {
        const q = this.plans.get(cur);
        if (!q || q.kind === 'index' || q.kind === 'root' || q.disposition !== 'canon') break;
        if (this.wholeSubject(q) !== base) continue;
        const into = q.subject ? this.subjects.get(q.subject) : undefined;
        if (!into || into.event) break;
        if (q.type !== p.type) {
          this.guarded.set(p.id, into.name);
          this.report.enrichment.push({
            subject: p.display,
            why: `nested under “${q.display}”, whose Subject is its own, but it is a ${p.type} page and that a ${q.type}: imported as its own ${p.type}`,
          });
          break;
        }
        if (this.isIdentityPage(p)) {
          this.declined(
            'G1',
            p,
            `a character identity page (${p.referenceType}) is never folded into another entity`,
          );
          break;
        }
        this.joinInto(p.id, into, this.docNameIn(p, into));
        this.joined('G1', p, into, `nested under “${q.display}”, with the same Subject and type`);
        break;
      }
    }
    // The same parent.
    const groups = new Map<string, PagePlan[]>();
    for (const p of this.plans.values()) {
      if (!free(p) || !p.parentId) continue;
      const base = this.wholeSubject(p);
      if (!base) continue;
      const k = `${p.parentId}\u0000${p.type}\u0000${base}`;
      groups.set(k, [...(groups.get(k) ?? []), p]);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const ids = list.filter((p) => this.isIdentityPage(p));
      if (ids.length > 1) {
        for (const p of list)
          this.declined(
            'G1',
            p,
            `${ids.length} character identity pages share its Subject and place: never folded together`,
          );
        continue;
      }
      // The anchor: the identity page, else a page whose Reference Type the pack says defines the entity, else the first.
      const sorted = [...list].sort((a, b) => a.rawName.localeCompare(b.rawName));
      const anchor =
        ids[0] ?? sorted.find((p) => this.packDefines(p.referenceType)?.defines === true) ?? sorted[0]!;
      const into = this.subjects.get(anchor.subject!)!;
      for (const p of sorted) {
        if (p === anchor) continue;
        this.joinInto(p.id, into, this.docNameIn(p, into));
        this.joined(
          'G1',
          p,
          into,
          `the same Subject (“${p.subjectText!.trim()}”) and type as “${anchor.display}”, under the same parent`,
        );
      }
      anchor.docName = this.docNameIn(anchor, into);
    }
  }

  /**
   * G3: within an entity's own subtree (through navigation folders, stopping at any other entity), a page of the same type
   * whose Subject is the entity's name followed by more words (not a descriptor after a dash, a colon or a bracket) is
   * one of its documents.
   */
  private groupSubtrees() {
    for (const p of [...this.plans.values()]) {
      const own = p.subject ? this.subjects.get(p.subject) : undefined;
      if (!own || !this.isLone(own) || this.ruled.has(p.id) || !p.type || !p.subjectText) continue;
      if (this.isIdentityPage(p)) continue;
      const subj = normKey(p.subjectText);
      for (let cur = p.parentId; cur; cur = this.plans.get(cur)?.parentId ?? null) {
        const a = this.plans.get(cur);
        if (!a || a.kind === 'root') break;
        const s = a.subject ? this.subjects.get(a.subject) : undefined;
        if (!s || s.event || s === own) continue; // a navigation folder: on up
        if (this.typeOfSubject(s) !== p.type) {
          const named = [...this.namesOfSubject(s)].find((n) => subj.startsWith(`${n} `));
          if (named) {
            this.guarded.set(p.id, s.name);
            this.declined(
              'G3',
              p,
              `its Subject begins with the name of “${s.name}”, above it, but it is a ${p.type} page and that a ${this.typeOfSubject(s) || 'entity'}`,
            );
          }
          break;
        }
        const name = [...this.namesOfSubject(s)]
          .filter((n) => subj.startsWith(`${n} `) && /^[\p{L}\p{N}]/u.test(subj.slice(n.length + 1)))
          .sort((x, y) => y.length - x.length)[0];
        if (name) {
          const rest = p.subjectText.trim().slice(name.length).trim();
          this.joinInto(p.id, s, this.docNameIn(p, s, rest || undefined));
          this.joined(
            'G3',
            p,
            s,
            `inside the subtree of “${a.display}”; its Subject is the entity's name “${name}” with more words`,
          );
        }
        break;
      }
    }
  }

  /**
   * What the pack says about a Reference Type: whether its pages define an entity of their own, or null when it says
   * nothing (then the import decides). The identity types define; the other types of their category are a character's
   * documents; a type whose role names its category, or a kind the pack's owner table gives the category (Region,
   * Continent, Settlement…; a race's own Reference Types), defines.
   */
  private packDefines(referenceType: string | null): { defines: boolean; why: string } | null {
    if (!referenceType) return null;
    const k = normKey(referenceType);
    if (this.identityTypes.has(k))
      return { defines: true, why: 'the pack: a character identity Reference Type' };
    const cat = this.categories.get(k);
    if (!cat) return null;
    const identityCats = new Set([...this.identityTypes].map((t) => this.categories.get(t)).filter(Boolean));
    if (identityCats.has(cat))
      return {
        defines: false,
        why: `the pack: a ${cat}'s document (only its identity Reference Types define one)`,
      };
    const role = normKey(this.roleOfType.get(k) ?? k.replace(/ reference$/u, ''));
    if (role === normKey(cat) || role === normKey(REFERENCE_TYPE_CATEGORIES[cat] ?? ''))
      return {
        defines: true,
        why: `the pack: its role (${this.roleOfType.get(k) ?? referenceType}) names its category`,
      };
    const rules = this.project.pack?.rules ?? {};
    const owners =
      isObj(rules.owners) && Array.isArray(rules.owners.types) ? (rules.owners.types as unknown[]) : [];
    for (const o of owners) {
      if (!isObj(o) || typeof o.primary !== 'string' || normKey(o.primary) !== normKey(cat)) continue;
      const words = (Array.isArray(o.specialist) ? (o.specialist as unknown[]) : []).filter(
        (x): x is string => typeof x === 'string',
      );
      if (words.some((w) => normKey(w) === role))
        return {
          defines: true,
          why: `the pack: its role (${this.roleOfType.get(k)}) is a kind of ${cat} the owner table names`,
        };
      const kinds = isObj(o.kinds) ? Object.values(o.kinds) : [];
      if (
        kinds.some((x) => isObj(x) && typeof x.referenceType === 'string' && normKey(x.referenceType) === k)
      )
        return {
          defines: true,
          why: `the pack: the Reference Type of a kind of ${cat} the owner table names`,
        };
    }
    return null;
  }

  /** W2b.2: each Reference Type's classification (defines an entity, or is an entity's document), and why. */
  private typeClass = new Map<string, boolean>();

  /**
   * Classifies every Reference Type in use: by the pack where it says (packDefines), else from the import so far: a type
   * whose pages more often stand as an entity's own page (a page alone, or the page others joined) than as a further
   * document of an entity anchored elsewhere defines entities; a tie defines (so G2 declines rather than guesses).
   */
  private classifyTypes() {
    const counts = new Map<string, { name: string; own: number; joined: number }>();
    for (const s of this.subjects.values()) {
      if (s.event) continue;
      const pages = s.pages.map((id) => this.plans.get(id)!).filter((p) => p.disposition === 'canon');
      for (const p of pages) {
        if (!p.referenceType || !p.type || p.type === 'relationship' || p.type === 'event') continue;
        const k = normKey(p.referenceType);
        const c = counts.get(k) ?? { name: p.referenceType, own: 0, joined: 0 };
        if (p.id === s.anchor || pages.length === 1) c.own++;
        else c.joined++;
        counts.set(k, c);
      }
    }
    const out: ImportReport['grouping']['types'] = [];
    for (const [k, c] of [...counts.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
      const pack = this.packDefines(c.name);
      const defines = pack ? pack.defines : c.own >= c.joined;
      this.typeClass.set(k, defines);
      out.push({
        referenceType: c.name,
        defines,
        source: pack ? 'pack' : 'import',
        why:
          pack?.why ??
          `the import: ${c.own} of its ${c.own + c.joined} pages stand as an entity's own page, ${c.joined} are further documents of an entity`,
      });
    }
    this.report.grouping.types = out;
  }

  /**
   * G2: a page standing alone whose Subject names exactly one entity of its own type (by its name, canonical display
   * name, an alias, a former name or a grouping ruling's name) joins it wherever the page sits; through a dropped
   * descriptor only when the page's Reference Type is a document type. Never a name several entities of the type carry,
   * a name shared across types, another lone page, or a character identity page.
   */
  private groupBySubjectName() {
    const byName = new Map<string, Set<Subject>>();
    for (const s of this.subjects.values()) {
      if (s.event || this.typeOfSubject(s) === 'relationship' || this.typeOfSubject(s) === 'event') continue;
      for (const n of this.namesOfSubject(s)) byName.set(n, (byName.get(n) ?? new Set()).add(s));
    }
    for (const p of [...this.plans.values()]) {
      const own = p.subject ? this.subjects.get(p.subject) : undefined;
      if (
        !own ||
        !this.isLone(own) ||
        this.ruled.has(p.id) ||
        !p.type ||
        p.type === 'generated' ||
        !p.subjectText
      )
        continue;
      const whole = normKey(p.subjectText);
      const base = normKey(subjectName(p.subjectText));
      // An entity carrying the name: not this page's own, and not another lone page of a document type (a candidate to
      // join, like this one, rather than an entity).
      const carrying = (n: string) =>
        [...(byName.get(n) ?? [])].filter(
          (s) =>
            s !== own &&
            this.subjects.has(s.key) &&
            !(
              this.isLone(s) &&
              this.typeClass.get(normKey(this.plans.get(s.anchor)?.referenceType ?? '')) === false
            ),
        );
      let descriptor = false;
      let hits = carrying(whole);
      if (!hits.length && base !== whole && base !== '') {
        hits = carrying(base);
        descriptor = true;
      }
      if (!hits.length) continue;
      const via = descriptor ? subjectName(p.subjectText) : p.subjectText.trim();
      const same = hits.filter((s) => this.typeOfSubject(s) === p.type);
      const other = hits.filter((s) => this.typeOfSubject(s) !== p.type);
      if (other.length) {
        // Kept apart either way, and named by its own page name, never by the name it shares with them.
        if (!this.guarded.has(p.id)) this.guarded.set(p.id, (same[0] ?? other[0])!.name);
        if (same.length)
          this.declined(
            'G2',
            p,
            `“${via}” names entities of several types (${[...new Set(hits.map((s) => this.typeOfSubject(s) || 'entity'))].sort().join(', ')}): it names none of them`,
          );
        continue;
      }
      if (same.length > 1) {
        this.declined(
          'G2',
          p,
          `${same.length} ${p.type} entities carry the name “${via}” (${same
            .map((s) => s.name)
            .sort()
            .join('; ')})`,
        );
        continue;
      }
      const into = same[0]!;
      if (this.isIdentityPage(p)) {
        this.declined(
          'G2',
          p,
          `its Subject names ${into.name}, but a character identity page (${p.referenceType}) is never folded into another entity`,
        );
        continue;
      }
      if (this.isLone(into)) {
        this.declined(
          'G2',
          p,
          `it and “${this.plans.get(into.anchor)!.display}” are two pages standing alone with the name “${via}”, in different places`,
        );
        continue;
      }
      if (descriptor && this.typeClass.get(normKey(p.referenceType ?? '')) !== false) {
        this.declined(
          'G2',
          p,
          `its Subject names ${into.name} only once its descriptor is dropped, and its Reference Type (${p.referenceType ?? 'none'}) defines an entity of its own`,
        );
        continue;
      }
      this.joinInto(p.id, into, this.docNameIn(p, into));
      this.joined(
        'G2',
        p,
        into,
        descriptor
          ? `its Subject “${p.subjectText}” names ${into.name} once its descriptor is dropped (a ${p.referenceType}: a document type)`
          : `its Subject “${p.subjectText}” is a name of ${into.name}`,
      );
    }
  }

  /**
   * W2b.2 (ADR 0110): a relationship's participants. Its Subject's mentions first; then its Subject's parts (split on
   * “&”, “and”, “;” and a list's commas, outside brackets), each with its descriptor and bracketed note dropped (a
   * “later X” or “formerly X” in the bracket kept as another name), matched against every name an entity has; a name an
   * identity ruling's pages carry resolves to that incarnation. When the Subject leaves a side unresolved, the page's own
   * name is tried too. Never guessed: a part matching no entity, or several, stays unresolved and is reported.
   */
  private resolveParticipants() {
    const general = new Map<string, Set<string>>();
    const lives = new Map<string, Set<string>>();
    const put = (m: Map<string, Set<string>>, name: string, uid: string) => {
      const k = normKey(name);
      if (k) m.set(k, (m.get(k) ?? new Set()).add(uid));
    };
    for (const s of this.subjects.values()) {
      if (s.event || s.type === 'relationship' || s.type === 'unclassified') continue;
      const uid = this.entityUid(s.key);
      for (const n of this.namesOfSubject(s)) put(general, n, uid);
      for (const n of this.formerNames(s)) put(general, n, uid);
      if (!s.identity) continue;
      s.identity.incarnations.forEach((inc, i) => {
        const life = this.lifeUid(s.key, i);
        put(lives, inc.name, life);
        for (const a of inc.aliases ?? []) put(lives, a, life);
      });
      for (const [id, i] of s.lifeOf ?? []) {
        const p = this.plans.get(id)!;
        const life = this.lifeUid(s.key, i);
        const tpl = templated(p.display);
        if (tpl) put(lives, tpl.subject, life);
        if (p.subjectText) put(lives, subjectName(p.subjectText), life);
        if (p.canonicalName) put(lives, p.canonicalName, life);
      }
    }
    const lookup = (name: string): Set<string> => {
      const k = normKey(name);
      const l = lives.get(k);
      if (l?.size === 1) return l;
      return general.get(k) ?? l ?? new Set();
    };
    this.report.relationships = { short: [] };
    for (const s of this.subjects.values()) {
      if (s.type !== 'relationship') continue;
      const anchor = this.plans.get(s.anchor)!;
      const self = this.entityUid(s.key);
      const found = new Set<string>();
      for (const m of anchor.subjectMentions) {
        const e = this.pageEntity.get(m);
        if (e && e !== self) found.add(e);
      }
      const unresolved: string[] = [];
      const tryText = (text: string, from: string) => {
        for (const part of participantParts(text)) {
          let hit: string | null = null;
          let several = false;
          for (const name of part.names) {
            const uids = [...lookup(name)].filter((u) => u !== self);
            if (uids.length === 1) {
              hit = uids[0]!;
              break;
            }
            if (uids.length > 1) several = true;
          }
          if (hit) found.add(hit);
          else
            unresolved.push(
              `“${part.text}” (${from}: ${several ? 'several entities carry the name' : 'no entity has the name'})`,
            );
        }
      };
      if (found.size < 2 && anchor.subjectText) tryText(anchor.subjectText, 'its Subject');
      if (found.size < 2) {
        const own = templated(anchor.display)?.subject ?? anchor.display;
        if (!anchor.subjectText || normKey(own) !== normKey(anchor.subjectText))
          tryText(own, 'its page name');
      }
      s.participants.push(...found);
      if (found.size < 2) {
        this.report.relationships.short.push({
          relationship: s.name,
          page: anchor.rawName,
          found: found.size,
          unresolved,
        });
        this.report.enrichment.push({
          subject: s.name,
          why: `a relationship whose participants could be found for ${found.size} of its sides (from its Subject and its name)${unresolved.length ? `; not resolved: ${unresolved.join('; ')}` : ''}`,
        });
      }
    }
  }

  /**
   * W2b (part 4, item 6): a standing list of likely splits, for the owner (never merged): two entities of one type whose
   * names are equal apart from a role suffix (after a dash, a colon or a bracket), or one of which is the other's name
   * with more words after it (“X” and “X al-Y”).
   */
  private likelySplits() {
    const byType = new Map<string, { name: string; key: string }[]>();
    for (const s of this.subjects.values()) {
      if (s.event || s.type === 'unclassified') continue;
      byType.set(s.type, [...(byType.get(s.type) ?? []), { name: s.name, key: normKey(s.name) }]);
    }
    const out: { type: string; names: [string, string]; why: string }[] = [];
    for (const [type, list] of byType) {
      const sorted = [...list].sort((a, b) => a.key.length - b.key.length || a.key.localeCompare(b.key));
      const byBase = new Map<string, string[]>();
      for (const x of sorted) {
        const base = normKey(subjectName(x.name));
        byBase.set(base, [...(byBase.get(base) ?? []), x.name]);
      }
      for (const [, names] of byBase)
        for (let i = 1; i < names.length; i++)
          out.push({ type, names: [names[0]!, names[i]!], why: 'the same name apart from a role suffix' });
      for (let i = 0; i < sorted.length; i++)
        for (let j = i + 1; j < sorted.length; j++) {
          const a = sorted[i]!;
          const b = sorted[j]!;
          if (a.key.length < 3 || b.key === a.key) continue;
          if (b.key.startsWith(`${a.key} `) && normKey(subjectName(b.name)) !== a.key)
            out.push({
              type,
              names: [a.name, b.name],
              why: 'one name is the other’s with more words after it',
            });
        }
    }
    this.report.grouping.likelySplits = out.sort(
      (x, y) =>
        x.type.localeCompare(y.type) ||
        x.names[0].localeCompare(y.names[0]) ||
        x.names[1].localeCompare(y.names[1]),
    );
  }

  /** W2b: records the rulings file's rulings in the wiki (once each version), after the entities they name exist. */
  private recordOwnerRulings() {
    const file = this.o.rulings ?? [];
    if (!file.length) return;
    const r = recordRulings(this.svc, this.wiki, file, IMPORTER, (x: OwnerRuling) => {
      if (x.kind === 'identity') {
        const s = [...this.subjects.values()].find((y) => y.identity?.key === x.key);
        return s ? [this.entityUid(s.key)] : [];
      }
      if (x.kind === 'grouping') {
        const s = [...this.subjects.values()].find((y) => y.grouping?.key === x.key);
        return s ? [this.entityUid(s.key)] : [];
      }
      if (x.pageType) {
        const pt = x.pageType;
        const out = new Set<string>();
        for (const p of this.plans.values())
          if (this.ofPageType(p, pt)) {
            const e = this.pageEntity.get(p.id);
            if (e) out.add(e);
          }
        return [...out].sort();
      }
      const e = x.depicts ? this.resolveRulingEntity(x.depicts) : null;
      return e ? [e] : [];
    });
    this.report.identity.recorded = r.recorded;
  }

  /** An incarnation's entity: the first is the person's first life (made with the person), the others by the ruling. */
  private lifeUid(key: string, life: number): string {
    return derivedUid('e', life === 0 ? `${this.wiki}|life:${key}` : `${this.wiki}|life:${key}:${life}`);
  }

  /**
   * W2b (ADR 0108, amendment B): the owner's identity rulings. Every page a ruling names joins one person (the subject
   * of its first person page), and each incarnation's pages are assigned to that incarnation; the rest of the person's
   * pages belong to the person. A subject left with no pages is gone (merged), and listed.
   */
  private applyIdentityRulings() {
    for (const r of this.rulings) {
      if (r.ruling.kind !== 'identity') continue;
      const ru = r.ruling;
      const eligible = [...this.plans.values()].filter((p) =>
        ['canon', 'working', 'index'].includes(p.disposition),
      );
      const unmatched: string[] = [];
      const select = (sels: readonly string[]) => {
        const out = new Set<string>();
        for (const sel of sels) {
          const m = pageMatcher(sel);
          const hits = eligible.filter((p) => m(p));
          if (!hits.length) unmatched.push(sel);
          for (const h of hits) out.add(h.id);
        }
        return out;
      };
      const personPages = select(ru.person.pages);
      const incPages = ru.incarnations.map((i) => select(i.pages));
      const all = [...new Set([...personPages, ...incPages.flatMap((x) => [...x])])];
      const subjOf = (id: string) => {
        const k = this.plans.get(id)?.subject ?? null;
        return k && this.subjects.has(k) ? k : null;
      };
      const target =
        [...personPages].map(subjOf).find((k): k is string => k !== null) ??
        all.map(subjOf).find((k): k is string => k !== null) ??
        null;
      if (!target) {
        this.report.identity.rulings.push({
          ruling: r.key,
          person: ru.person.name,
          applied: false,
          why: 'none of the pages it names is imported as part of an entity',
          incarnations: [],
          merged: [],
          unmatched,
        });
        continue;
      }
      const t = this.subjects.get(target)!;
      const merged: string[] = [];
      for (const id of all) {
        const plan = this.plans.get(id)!;
        if (plan.disposition === 'working') {
          plan.subject = target;
          continue;
        }
        const from = plan.subject;
        if (from === target) continue;
        const fs = from ? this.subjects.get(from) : undefined;
        if (fs) {
          const i = fs.pages.indexOf(id);
          if (i >= 0) fs.pages.splice(i, 1);
          if (fs.pages.length === 0) {
            this.subjects.delete(fs.key);
            merged.push(fs.name);
            // W2b.1: every reference to the merged subject's entity goes to the person's from now on.
            this.redirects.set(this.entityUid(fs.key), {
              to: this.entityUid(target),
              why: `${fs.name} merged into ${ru.person.name} by the owner's ruling “${r.key}”`,
            });
          }
        }
        plan.subject = target;
        if (!t.pages.includes(id)) t.pages.push(id);
      }
      t.type = 'character';
      t.name = ru.person.name;
      t.identity = { key: r.key, uid: r.uid, incarnations: ru.incarnations };
      t.lifeOf = new Map();
      incPages.forEach((set, i) => {
        for (const id of set) if (!personPages.has(id) && !t.lifeOf!.has(id)) t.lifeOf!.set(id, i);
      });
      this.report.identity.rulings.push({
        ruling: r.key,
        person: ru.person.name,
        applied: true,
        why: '',
        incarnations: ru.incarnations.map((inc, i) => ({
          name: inc.name,
          pages: [...t.lifeOf!.entries()]
            .filter(([, l]) => l === i)
            .map(([id]) => this.plans.get(id)!.rawName)
            .sort(),
        })),
        person_pages: t.pages
          .filter((id) => !t.lifeOf!.has(id))
          .map((id) => this.plans.get(id)!.rawName)
          .sort(),
        merged: merged.sort(),
        unmatched,
      });
    }
  }

  /**
   * W2b (amendment B): characters with the pattern an identity ruling settled for Mehrana, listed as candidates (never
   * ruled): pages with regnal numerals beside the plain name, an alias noted as a regnal name or an incarnation, a page
   * about an incarnation, or a Temporal Scope or Life State naming more than one life.
   */
  private identityCandidates() {
    const regnal = /^(.+?)\s+(?:I|II|III|IV|V|VI|VII|VIII|IX|X)\s+(.+)$/u;
    for (const s of this.subjects.values()) {
      if (s.type !== 'character' || s.identity || s.event) continue;
      const pages = s.pages.map((id) => this.plans.get(id)!);
      const why: string[] = [];
      const numbered = pages.filter((p) => {
        const name = templated(p.display)?.subject ?? p.display;
        const m = regnal.exec(name);
        return m !== null && normKey(`${m[1]} ${m[2]}`) === normKey(s.name);
      });
      if (numbered.length) why.push(`pages with a regnal numeral beside the plain name (${numbered.length})`);
      const noted = pages.flatMap((p) =>
        nameValues(rowOf(p.rows, 'Aliases')?.text ?? '').filter(
          (a) => a.note && /\bregnal name\b|\bincarnation\b|\breborn\b|\brebirth\b/i.test(a.note),
        ),
      );
      if (noted.length)
        why.push(`aliases noted as regnal names or incarnations (${noted.map((a) => a.name).join('; ')})`);
      if (pages.some((p) => /\bincarnation\b/i.test(p.display))) why.push('a page about an incarnation');
      if (
        pages.some((p) =>
          /\b(first|second|third|previous|former)\s+(life|incarnation)\b/i.test(
            p.rows.map((r) => r.text).join(' '),
          ),
        )
      )
        why.push('its Temporal Scope or Life State names more than one life');
      if (why.length)
        this.report.identity.candidates.push({
          subject: s.name,
          why: why.join('; '),
          pages: pages.map((p) => p.rawName).sort(),
        });
    }
  }

  // ----------------------------------------------------------------------------------------- images (W2b)

  /** W2b (part 4 item 2): relationship pages' copies of a participant's identity, by page, key and value. */
  private readonly identityCopies = new Map<
    string,
    { page: string; key: string; property: string; value: string; participants: string[] }
  >();
  private imagePass: ImagePass | null = null;
  private readonly localOf: LocalImageOf = (url) => this.imagePass?.localOf(url) ?? null;

  /** W2b (ADR 0108): every image held locally, as image entities with their facts (src/wiki/import/images.ts). */
  private async writeImages() {
    if (!this.o.imageDir) return;
    if (this.o.dryRun && !this.wikiExists()) return;
    const files = new WikiImageFiles(
      this.svc.db,
      this.o.imageDir,
      this.o.imageLimits ? importLimits(this.o.imageLimits) : DEFAULT_IMPORT_LIMITS,
    );
    const cal = this.planCal;
    const periods = new Map<string, { text: string; date: DateSpec | null }>();
    const pass = new ImagePass({
      svc: this.svc,
      wiki: this.wiki,
      author: IMPORTER,
      importVersion: IMPORT_VERSION,
      world: this.world,
      source: this.source,
      files,
      concurrency: this.o.imageConcurrency ?? 2,
      ...(this.o.fetchImage ? { fetch: this.o.fetchImage } : {}),
      ...(this.o.only ? { fetchOnly: new Set(this.o.only) } : {}),
      pageInfo: (id) => {
        const plan = this.plans.get(id);
        if (!plan) return null;
        const entity = this.pageEntity.get(id) ?? null;
        const s = plan.subject ? this.subjects.get(plan.subject) : undefined;
        let depicts: string[] = [];
        if (entity && s?.type === 'relationship') depicts = [entity, ...s.participants];
        else if (entity && this.isArtPage(plan)) depicts = [entity];
        let period = periods.get(id) ?? null;
        if (!period && depicts.length) {
          const row = rowOf(plan.rows, 'Visual State / Period');
          if (row && row.text !== '' && !PLACEHOLDERS.has(row.text.toLowerCase())) {
            period = { text: row.text, date: cal ? cleanTextDate(cal, row.text) : null };
            periods.set(id, period);
          }
        }
        return { name: plan.rawName, depicts, period };
      },
      rulings: this.authorityRulings(),
      ...(this.o.dryRun ? { dryRun: true } : {}),
      log: (m) => this.log(m),
      ...(this.o.onProgress
        ? {
            progress: (done: number, total: number) =>
              this.tell({ phase: 'images', images: { done, total } }),
          }
        : {}),
    });
    this.imagePass = pass;
    this.report.imagePass = await pass.run();
    for (const [id, p] of periods)
      if (!p.date)
        this.report.imagePass.period.undated.push({ page: this.plans.get(id)!.rawName, text: p.text });
  }

  /** A Character Art page: its Reference Type is Character Art (or the pack gives it that role). */
  private isArtPage(plan: PagePlan): boolean {
    if (!plan.referenceType) return false;
    const k = normKey(plan.referenceType);
    return k === 'character art' || normKey(this.roleOfType.get(k) ?? '') === 'character art';
  }

  /**
   * W2b.1 (ADR 0109): whether a page is of a page-type ruling's class: its Reference Type (or the type the pack gives
   * that role) and its lifecycle.
   */
  private ofPageType(plan: PagePlan, pt: { referenceType: string; lifecycle: string }): boolean {
    if (!plan.referenceType || plan.lifecycle !== pt.lifecycle) return false;
    const want = normKey(pt.referenceType);
    const k = normKey(plan.referenceType);
    return k === want || normKey(this.roleOfType.get(k) ?? '') === want;
  }

  /** The owner's rulings approving a collection's authority (ruling_instructions); none is ever inferred. */
  private authorityRulings(): AuthorityRuling[] {
    const out: AuthorityRuling[] = [];
    for (const r of this.rulings) {
      const b = r.ruling;
      if (b.kind !== 'image_authority') continue;
      const restrict = {
        within: this.withinOf(b.within ?? []),
        assets: b.assets ?? [],
        authority: b.authority,
        decidedOn: b.decidedOn,
      };
      if (b.pageType) {
        // The page-type form: every image on a page of the class; the depicted entity is the page's own.
        const pt = b.pageType;
        const pages = [...this.plans.values()]
          .filter((p) => this.pageEntity.has(p.id) && this.ofPageType(p, pt))
          .map((p) => p.id)
          .sort();
        if (pages.length === 0)
          this.report.warnings.push(
            `The owner's image ruling “${r.key}” covers ${pt.lifecycle} ${pt.referenceType} pages, and the import has none.`,
          );
        out.push({ key: r.key, rulingUid: r.uid, depicts: null, pages, ...restrict });
        continue;
      }
      const depicts = b.depicts ? this.resolveRulingEntity(b.depicts) : null;
      if (!depicts) {
        this.report.warnings.push(
          `The owner's image ruling “${r.key}” names “${b.depicts}”, which is not one imported entity: not applied.`,
        );
        continue;
      }
      out.push({ key: r.key, rulingUid: r.uid, depicts, pages: null, ...restrict });
    }
    return out;
  }

  /** A ruling's `within`: pages (by id or name) or LegendKeeper document ids, with the page ids the names match. */
  private withinOf(selectors: readonly string[]): string[] {
    const within = new Set<string>();
    for (const sel of selectors) {
      within.add(sel);
      const m = pageMatcher(sel);
      for (const p of this.plans.values()) if (m(p)) within.add(p.id);
    }
    return [...within];
  }

  /** An entity a ruling names: an entity uid, a page id, or a subject's exact name (one only). */
  private resolveRulingEntity(name: string): string | null {
    if (/^e_/.test(name)) return name;
    const byPage = this.pageEntity.get(name);
    if (byPage) return byPage;
    const hits = [...this.subjects.values()].filter((s) => !s.event && normKey(s.name) === normKey(name));
    return hits.length === 1 ? this.entityUid(hits[0]!.key) : null;
  }

  // ----------------------------------------------------------------------------------------- content and facts

  private async writeSubjects() {
    const batch = this.o.batch ?? 100;
    const list = [...this.subjects.values()].filter((s) => this.wanted(s));
    let pagesInBatch = 0;
    const failed: Subject[] = [];
    // OPS1: the pages this run writes (or finds unchanged by their fingerprint), for the progress it reports.
    const pagesTotal = list.reduce((x, s) => x + Math.max(1, s.pages.length), 0);
    let pagesDone = 0;
    let subjectsDone = 0;
    this.phaseLog(4, `${n(list.length)} subjects, ${n(pagesTotal)} pages`);
    this.tell({ phase: 'pages', pages: { done: 0, total: pagesTotal } });
    for (const s of list) {
      const before = this.report.failures.length;
      await this.writeSubject(s);
      if (this.report.failures.length > before) failed.push(s);
      subjectsDone++;
      pagesDone += Math.max(1, s.pages.length);
      this.tell({ pages: { done: pagesDone, total: pagesTotal } });
      pagesInBatch += Math.max(1, s.pages.length);
      if (pagesInBatch >= batch) {
        pagesInBatch = 0;
        // OPS3 (ADR 0115): every subject handled counts (written for the first time, updated or unchanged); the count
        // before counted only updated and unchanged ones, so a first import's sat at 0.
        this.log(
          `… writing subjects: ${n(subjectsDone)} of ${n(list.length)} (${n(pagesDone)} of ${n(pagesTotal)} pages)`,
        );
        await new Promise((r) => setImmediate(r));
      }
    }
    // W2b.1: a subject that failed is tried once more after the others (what it refers to may have been written
    // since). One that fails again stays in the report with every page it leaves out of the wiki: never silently.
    for (const s of failed) {
      const mark = this.report.failures.length;
      const i = this.report.failures.findIndex((f) => f.subject === s.name);
      const first = i >= 0 ? this.report.failures.splice(i, 1)[0]! : null;
      await this.writeSubject(s);
      if (this.report.failures.length >= mark) {
        const again = this.report.failures.pop() ?? first!;
        this.report.failures.push({
          ...again,
          pages: s.pages.map((id) => this.plans.get(id)!.rawName).sort(),
        });
      } else this.report.retried.push(s.name);
    }
  }

  /**
   * W2b.1: an edit's references to entities, checked before it is sent. A reference to a subject merged away is
   * redirected to the entity it was merged into; a reference to an entity that does not exist (and is not made by the
   * edit itself) is named, with what the id stands for, so the failure says what went wrong.
   */
  private redirectReferences(ops: unknown[]): { ops: unknown[]; unknown: string[] } {
    const made = new Set<string>();
    for (const o of ops)
      if (isObj(o) && o.op === 'create_entity' && typeof o.uid === 'string') made.add(o.uid);
    const unknown = new Set<string>();
    const walk = (v: unknown): unknown => {
      if (typeof v === 'string') {
        if (!/^e_[a-z0-9]{8,}$/.test(v)) return v;
        let u = v;
        for (let n = 0; n < 8 && this.redirects.has(u); n++) u = this.redirects.get(u)!.to;
        if (u !== v) this.report.redirected++;
        if (!made.has(u) && this.svc.store.versionOf('entity', u) === null) unknown.add(u);
        return u;
      }
      if (Array.isArray(v)) return v.map(walk);
      if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    const out = ops.map(walk);
    return { ops: out, unknown: [...unknown] };
  }

  /** W2b.1: an entity id, with what it stands for when the import derived it. */
  private describeUid(uid: string): string {
    const o = this.uidOrigin.get(uid);
    const r = this.redirects.get(uid);
    return o ? `${uid} (${o})` : r ? `${uid} (${r.why})` : `${uid} (not an id this import derives)`;
  }

  /** The target state of one subject: its documents (blocks) and facts. */
  private async targetOf(s: Subject) {
    const resolve = this.resolver();
    const documents: {
      key: string;
      uid: string;
      name: string;
      scope: string[];
      blocks: {
        uid: string;
        key: string;
        content: BlockContent;
        parts: readonly { key: string; path: string }[];
      }[];
      lkDoc: string;
      page: string;
      /** W4a.1: made from a LegendKeeper [INDEX] page: routing for the old repository, not a source of facts. */
      routing: boolean;
    }[] = [];
    const names = new Set<string>();
    const uniqueName = (n: string) => {
      let x = n;
      for (let i = 2; names.has(normKey(x)); i++) x = `${n} (${i})`;
      names.add(normKey(x));
      return x;
    };
    for (const pageId of s.pages) {
      const plan = this.plans.get(pageId)!;
      const w = this.world.pages.get(pageId)!;
      const docs = [...w.docs.values()].filter((d) => {
        if (isHiddenDocument(d.name)) {
          this.notImportedContent(plan, 'hidden document', "the bridge's own hidden document");
          return false;
        }
        if (d.type === 'page') return true;
        if (d.type === 'time') return false; // its events are entities
        this.notImportedContent(
          plan,
          `${d.type} document`,
          d.type === 'map'
            ? 'a map tab: maps arrive in W5'
            : `a ${d.type} document: the wiki has no such document yet`,
        );
        return false;
      });
      docs.sort((a, b) => (a.id < b.id ? -1 : 1));
      const ordered = await this.orderDocs(docs);
      for (const [i, d] of ordered.entries()) {
        const piece = d.piece;
        const blocks = isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : null;
        if (blocks === null) {
          if (d.unreadable)
            this.report.warnings.push(
              `${plan.rawName}: document ${d.entry.id} could not be read from the store (${d.unreadable}).`,
            );
        }
        const stats = this.statsOf(plan);
        const converted = convertBlocks(
          blocks ?? [],
          resolve,
          stats,
          (u) => this.world.assets.get(u) ?? null,
          this.judgeFor(pageId),
          this.localOf,
        );
        const tab =
          d.entry.name && ordered.length > 1 && i > 0 ? `${plan.docName}: ${d.entry.name}` : plan.docName;
        const docUid = derivedUid('d', `${this.wiki}|doc:${d.entry.id}`);
        const used = new Set<string>();
        documents.push({
          key: d.entry.id,
          uid: docUid,
          name: uniqueName(tab),
          scope: plan.scope ? [plan.scope] : [],
          lkDoc: d.entry.id,
          page: pageId,
          routing: plan.disposition === 'index',
          blocks: converted.map((b) => {
            let uid = derivedUid('b', `${this.wiki}|${d.entry.id}|${b.key}`);
            for (let n = 2; used.has(uid); n++)
              uid = derivedUid('b', `${this.wiki}|${d.entry.id}|${b.key}|${n}`);
            used.add(uid);
            return { uid, key: b.key, content: blockContentSchema.parse(b.content), parts: b.parts };
          }),
        });
      }
      this.noteSidebar(plan);
    }
    const f = this.factsOf(s);
    return { documents, facts: f.facts };
  }

  private async orderDocs(docs: { id: string; type: string; name: string | null; sha256: string }[]) {
    const out: { entry: (typeof docs)[number]; piece: unknown; rank: string; unreadable?: string }[] = [];
    for (const d of docs) {
      const piece = await this.source.piece(d.sha256);
      const settings = isObj(piece) && isObj(piece.settings) ? piece.settings : {};
      out.push({
        entry: d,
        piece,
        rank: str(settings.rank) ?? '',
        ...(piece === null ? { unreadable: 'missing or damaged' } : {}),
      });
    }
    return out.sort((a, b) =>
      a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.entry.id < b.entry.id ? -1 : 1,
    );
  }

  private statsOf(plan: PagePlan): ConvertStats {
    let st = this.pageStats.get(plan.id);
    if (!st) {
      st = newStats();
      this.pageStats.set(plan.id, st);
    }
    return st;
  }
  private pageStats = new Map<string, ConvertStats>();

  private notImportedContent(plan: PagePlan, kind: string, reason: string) {
    const st = this.statsOf(plan);
    const had = st.notImported.get(kind);
    st.notImported.set(kind, { reason, count: (had?.count ?? 0) + 1 });
  }

  private noteSidebar(plan: PagePlan) {
    for (const o of plan.otherSidebar) {
      if (o.kind === 'image')
        this.report.sidebarImages.push({
          page: plan.rawName,
          asset: o.url ? (this.world.assets.get(o.url) ?? null) : null,
          // W2b: never the address itself (no LegendKeeper image address stays in the wiki's records).
          local: o.url ? this.localOf(o.url) !== null : false,
        });
      else if (o.kind === 'unsupported')
        // W2a.2: the sidebar's TAGS block is LegendKeeper's tag property, which the API cannot read; the page's tags
        // are read from the tree instead (writeTags). Expected, and nothing is lost.
        this.notImportedContent(
          plan,
          'sidebar tags (unsupported)',
          'LegendKeeper’s tag property (the TAGS block), which the API cannot read: the tags are read from the tree instead',
        );
      else
        this.notImportedContent(
          plan,
          `sidebar ${o.kind}`,
          `a sidebar ${o.kind}: only the PROPERTIES block's rows are facts`,
        );
    }
  }

  /**
   * W2b (part 4 item 2), W3b.1 (ADR 0116): the relationship pages' identity copies, each counted as a dropped duplicate,
   * read on positive evidence (src/wiki/import/identity-copies.ts): one finding per participant and field where pages
   * give them a term of the field's vocabulary that is not theirs, and enrichment notes for earlier or adopted values
   * their facts do not record.
   */
  private checkIdentityCopies() {
    const out = this.report.facts.identityCopies;
    out.dropped = this.identityCopies.size;
    out.disagree = [];
    out.placeholders = 0;
    out.deferrals = 0;
    out.grouped = [];
    out.enrichment = [];
    if (!this.wikiExists()) return;
    const wikiId = this.svc.wiki(this.wiki).id;
    const theirs = this.svc.db.prepare<
      [string, string, string],
      { value_text: string | null; former: number }
    >(
      `SELECT DISTINCT f.value_text, f.end_date IS NOT NULL AS former FROM facts f JOIN entities s ON s.id = f.subject_id
        WHERE f.property = ? AND f.deleted = 0 AND s.deleted = 0 AND f.status <> 'unresolved'
          AND (s.uid = ? OR s.person_id = (SELECT id FROM entities WHERE uid = ?))`,
    );
    const valuesOf = (property: string, uid: string) => {
      const rows = theirs.all(property, uid, uid).filter((r) => r.value_text !== null);
      const now = [...new Set(rows.filter((r) => !r.former).map((r) => r.value_text!))];
      return {
        now,
        former: [...new Set(rows.filter((r) => r.former).map((r) => r.value_text!))].filter(
          (v) => !now.includes(v),
        ),
      };
    };
    // W3b.1: each field's vocabulary: every value the wiki's facts give it; for naming cultures, a culture entity's
    // names join its terms as aliases.
    const vocabs = new Map<string, Vocabulary>();
    const vocabOf = (property: string): Vocabulary => {
      let v = vocabs.get(property);
      if (v) return v;
      const values = this.svc.db
        .prepare<[number, string], { value_text: string }>(
          `SELECT DISTINCT f.value_text FROM facts f JOIN entities s ON s.id = f.subject_id
            WHERE s.wiki_id = ? AND f.property = ? AND f.deleted = 0 AND s.deleted = 0 AND f.value_text IS NOT NULL
              AND f.status <> 'unresolved'`,
        )
        .all(wikiId, property)
        .map((r) => r.value_text)
        // W4a (ADR 0119, L2): a mononym's “no surname” is a settled absence, never a surname of the vocabulary.
        .filter((t) => t !== MONONYM_SURNAME);
      const groups: string[][] = [];
      if (property === 'culture') {
        const aliases = this.svc.db.prepare<[number], { value_text: string }>(
          "SELECT value_text FROM facts WHERE subject_id = ? AND property = 'alias' AND deleted = 0 AND value_text IS NOT NULL",
        );
        for (const e of this.svc.db
          .prepare<[number], { id: number; display_name: string }>(
            "SELECT id, display_name FROM entities WHERE wiki_id = ? AND type_key = 'culture' AND deleted = 0",
          )
          .all(wikiId))
          groups.push([e.display_name, ...aliases.all(e.id).map((a) => a.value_text)]);
      }
      v = vocabulary(values, groups);
      vocabs.set(property, v);
      return v;
    };
    out.notCompared = [];
    // W2b.2 (ADR 0110): every name a participant goes by (display name, aliases, given name), for attribution.
    const namesOf = (uid: string, display: string): string[] => {
      const given = theirs.all('given_name', uid, uid).map((r) => r.value_text);
      const aliases = theirs.all('alias', uid, uid).map((r) => r.value_text);
      const out = [display, ...aliases, ...given].filter((v): v is string => !!v);
      if (!given.some(Boolean) && /\s/u.test(display.trim())) out.push(display.trim().split(/\s+/u)[0]!);
      return out;
    };
    const examined = new Set<string>();
    const ids = new Map<string, number>();
    const inputs: CopyInput[] = [...this.identityCopies.values()].map((c) => ({
      page: c.page,
      key: c.key,
      property: c.property,
      value: c.value,
      participants: c.participants.map((uid) => {
        let name = uid;
        try {
          const e = this.svc.store.entity(uid);
          name = e.display_name;
          ids.set(uid, e.id);
          examined.add(`entity:${e.id}`);
        } catch {
          // not written (a dry run before the first import): its uid stands
        }
        const v = valuesOf(c.property, uid);
        return { id: uid, participant: name, names: namesOf(uid, name), values: v.now, former: v.former };
      }),
    }));
    const read = readIdentityCopies(inputs, vocabOf);
    for (const { copy, reading } of read.readings) {
      const shown = copy.participants.map((p) => ({
        participant: p.participant,
        values: [...p.values, ...(p.former ?? []).map((f) => `${f} (former)`)],
      }));
      if (reading.kind === 'placeholder') out.placeholders++;
      else if (reading.kind === 'deferral') out.deferrals++;
      else if (reading.kind === 'not_compared')
        out.notCompared.push({
          page: copy.page,
          key: copy.key,
          value: copy.value,
          why: reading.why,
          participants: shown,
        });
      else if (reading.disagree.length)
        out.disagree.push({
          page: copy.page,
          key: copy.key,
          value: copy.value,
          participants: shown,
          disagreeing: reading.disagree.map((d) => d.participant),
        });
    }
    out.grouped = read.findings.map((f) => ({
      participant: f.participant,
      key: f.key,
      property: f.property,
      terms: f.terms.map((t) => (t.mark ? `${t.term} (${t.mark})` : t.term)),
      own: [...f.values, ...f.former.map((x) => `${x} (former)`)],
      pages: f.pages.map((p) => ({ page: p.page, value: p.copy, ...(p.support ? { support: true } : {}) })),
      text: f.text,
    }));
    out.enrichment = read.notes.map((n) => ({
      participant: n.participant,
      key: n.key,
      property: n.property,
      value: n.value,
      kind: n.mark,
      pages: n.pages,
      text: n.text,
    }));
    out.notCompared.sort((a, b) => a.page.localeCompare(b.page) || a.key.localeCompare(b.key));
    out.disagree.sort((a, b) => a.page.localeCompare(b.page) || a.key.localeCompare(b.key));
    if (this.o.dryRun) return;
    // W3b: each finding is open on the participant, on import and on every re-import; one no longer found is resolved,
    // and one the owner dismissed is never raised again. W3b.1: one per participant and field (the key names no page).
    const found: Found[] = [];
    for (const f of read.findings) {
      const entity = ids.get(f.id);
      if (entity === undefined) continue;
      found.push({
        kind: 'identity_copy',
        key: `identity_copy:${f.id}:${f.property}`,
        entity,
        item: null,
        text: f.text,
        details: {
          key: f.key,
          property: f.property,
          terms: f.terms.map((t) => ({ term: t.term, mark: t.mark })),
          pages: f.pages,
          values: f.values,
          former: f.former,
        },
      });
    }
    // Every open identity-copy finding is in the scope: the import examines every copy each time.
    for (const r of this.svc.db
      .prepare<[number], { entity_id: number }>(
        "SELECT DISTINCT entity_id FROM findings WHERE wiki_id = ? AND kind = 'identity_copy' AND state = 'open' AND entity_id IS NOT NULL",
      )
      .all(wikiId))
      examined.add(`entity:${r.entity_id}`);
    const r = new Findings(this.svc.store).reconcile(
      wikiId,
      null,
      { kinds: ['identity_copy'], items: examined },
      found,
    );
    out.findings = {
      raised: r.raised.length,
      open: r.raised.length + r.again.length,
      resolved: r.resolved.length,
    };
  }

  /** A subject's facts: sidebar rows mapped by the table, life dates, former names; a timeline event's date and participants. */
  private factsOf(s: Subject) {
    const facts = new Map<
      string,
      {
        property: string;
        subject: 'entity' | 'life';
        /** W2b: which incarnation (an owner's identity ruling's order; 0, the first, by default). */
        life?: number;
        value: unknown;
        start?: DateSpec;
        end?: DateSpec;
        note?: string;
        rulings?: string[];
        /** W4b.1 (ADR 0120): an unresolved fact: the open question the import attaches it to (its text). */
        unresolved?: string;
      }
    >();
    // W2b (amendment A): an alias with the note written in brackets after it.
    const aliases = new Map<string, string | null>();
    let curLife = 0;
    const isPerson = IMPORT_TYPES[s.type]?.incarnations === true;
    const def = IMPORT_TYPES[s.type]!;
    const undated = () => ({
      ...(this.presentPoint ? { start: { kind: 'unknown', by: this.presentPoint } as DateSpec } : {}),
      note: NOTE,
    });
    const add = (
      property: string,
      value: unknown,
      extra: Partial<{
        start: DateSpec;
        end: DateSpec;
        note: string;
        rulings: string[];
        unresolved: string;
      }> = {},
      life = curLife,
    ) => {
      const field = def.fields.find((f) => f.key === property);
      const where: 'entity' | 'life' = isPerson && field?.level === 'incarnation' ? 'life' : 'entity';
      const onLife = where === 'life' && life > 0;
      facts.set(`${property}:${sha(canonical(value)).slice(0, 16)}${onLife ? `@${life}` : ''}`, {
        property,
        subject: where,
        ...(onLife ? { life } : {}),
        value,
        ...extra,
      });
    };
    if (s.event) {
      if (s.event.date) add('date', { date: s.event.date }, s.event.note ? { note: s.event.note } : {});
      else this.report.events.undated.push({ event: s.name, why: s.event.why ?? 'no date' });
      const page = this.pageOfUri(s.event.uri);
      const p = page ? this.pageEntity.get(page) : undefined;
      if (p) add('participant', { entity: p });
      return { facts, aliases };
    }
    for (const p of s.participants) add('participant', { entity: p }, undated());
    for (const pageId of s.pages) {
      const plan = this.plans.get(pageId)!;
      curLife = s.lifeOf?.get(pageId) ?? 0;
      for (const r of plan.rows) {
        if (r.key.trim() === '') continue;
        const t: FieldTarget | null = fieldTarget(r.key);
        if (!t) {
          const u = this.report.facts.unknownFields.get(r.key) ?? { count: 0, pages: [] as string[] };
          u.count++;
          if (u.pages.length < 5) u.pages.push(plan.rawName);
          this.report.facts.unknownFields.set(r.key, u);
          continue;
        }
        if (t.as === 'drop') {
          this.report.facts.dropped.set(r.key, (this.report.facts.dropped.get(r.key) ?? 0) + 1);
          continue;
        }
        if (
          t.as === 'subject' ||
          t.as === 'type' ||
          t.as === 'scope' ||
          t.as === 'name' ||
          t.as === 'dates' ||
          // W2b: the period of the page's images, written by the image pass (ADR 0108).
          t.as === 'image_period'
        ) {
          this.report.facts.structure++;
          continue;
        }
        if (r.text === '' || PLACEHOLDERS.has(r.text.toLowerCase())) {
          this.report.facts.unestablished++;
          continue;
        }
        if (t.as === 'alias') {
          // W2b (amendment A): top-level separators only; a bracketed note is a note on its name. W3b.2: a placeholder
          // (“None established”) is no name: no fact, counted in the report.
          for (const a of parseAliases(r.text)) {
            if (isPlaceholderName(a.name)) {
              this.countPlaceholderName(s, a.name);
              continue;
            }
            if (!aliases.has(a.name)) aliases.set(a.name, a.note);
          }
          continue;
        }
        // A Dependencies or Related Sources row: a typed link, written by the links pass (W2a.2, `linksOf`).
        if (t.as === 'link') continue;
        // W2b (ADR 0108, part 4 item 2): a relationship page's copy of a participant's identity (Naming Culture, Family /
        // Surname, Personal / Given Name) is a duplicate of the participant's own fact: dropped as such, and checked
        // against the participants' own facts after the run (identityCopies).
        if (s.type === 'relationship' && IDENTITY_COPY.has(t.property)) {
          const k = `${plan.id}|${r.key}|${r.text}`;
          if (!this.identityCopies.has(k))
            this.identityCopies.set(k, {
              page: plan.rawName,
              key: r.key,
              property: t.property,
              value: r.text,
              participants: [...s.participants],
            });
          continue;
        }
        if (!def.fields.some((f) => f.key === t.property)) {
          this.report.facts.unmapped.push({
            page: plan.rawName,
            key: r.key,
            value: r.text,
            why: `a ${s.type} has no “${t.property}” field`,
          });
          continue;
        }
        if (t.value === 'entity') {
          const es = r.mentions.map((m) => this.pageEntity.get(m)).filter((x): x is string => !!x);
          if (es.length === 0) {
            this.report.facts.unmapped.push({
              page: plan.rawName,
              key: r.key,
              value: r.text,
              why: 'it names no imported page (an entity fact needs one)',
            });
            continue;
          }
          for (const e of es) add(t.property, { entity: e }, undated());
        } else if (t.property === 'surname' && mononymOf(r.text)) {
          // W4a (ADR 0119, L2): “None established (mononym)” is a settled absence, not an unknown: an established fact
          // that the person has no surname, the source's further words its note.
          const m = mononymOf(r.text)!;
          if (m.settled) {
            add(
              'surname',
              { text: MONONYM_SURNAME },
              { ...undated(), ...(m.note ? { note: `${m.note} (${NOTE})` } : {}) },
            );
            this.countMononym(s, r.text);
          } else {
            // W4b.1 (ADR 0120; the owner's ruling of 14 December 2026): “None established (mononym)” is not a settled
            // absence: the surname is unresolved, its words the note, with a question enrichment settles.
            add(
              'surname',
              { text: UNRESOLVED_SURNAME },
              {
                ...undated(),
                note: `${m.note} (${NOTE})`,
                unresolved: `What is ${s.name}’s surname? The source says “${r.text}”: none is established yet (a mononym, or a surname still to settle).`,
              },
            );
            this.countUnresolvedSurname(s, r.text);
          }
        } else if (NAME_FIELDS.has(t.property) && isPlaceholderName(r.text)) {
          // W3b.2: a surname or given name of “None established” is no name.
          this.countPlaceholderName(s, r.text);
          continue;
        } else add(t.property, { text: r.text }, undated());
        this.report.facts.mapped++;
      }
    }
    curLife = 0;
    // W3b amendment (ADR 0114): a place's physical containment from where its page sat in LegendKeeper, where its own
    // sidebar does not say. Undated, as every imported fact; never control or sovereignty.
    if (s.type === 'place') {
      const given = [...facts.values()].some((f) => f.property === 'contained_in');
      const within = given ? null : this.containerOf(s);
      const c = (this.report.containment ??= { derived: 0, given: 0, examples: [] });
      if (!this.containmentCounted.has(s.key)) {
        this.containmentCounted.add(s.key);
        if (given) c.given++;
        else if (within) {
          c.derived++;
          if (c.examples.length < 5) c.examples.push(`${s.name} in ${within.name}`);
        }
      }
      if (within)
        add(
          'contained_in',
          { entity: within.uid },
          { ...undated(), note: `${NOTE}; from the LegendKeeper hierarchy` },
        );
    }
    for (const [a, note] of aliases)
      add('alias', { text: a }, { ...undated(), ...(note ? { note: `${note} (${NOTE})` } : {}) });
    // W2b.2 (ADR 0110): an owner's grouping ruling: the entity's other names, citing the ruling.
    if (s.grouping)
      for (const a of s.grouping.names.slice(1))
        if (!aliases.has(a) && normKey(a) !== normKey(s.name))
          add('alias', { text: a }, { rulings: [s.grouping.uid], note: "from the owner's grouping ruling" });
    // W2b (ADR 0108): an owner's identity ruling: each incarnation's aliases, and its birth where the ruling gives one
    // that reads as a date, citing the ruling.
    if (s.identity)
      for (const [i, inc] of s.identity.incarnations.entries()) {
        for (const a of inc.aliases ?? [])
          add(
            'alias',
            { text: a },
            { rulings: [s.identity.uid], note: "from the owner's identity ruling" },
            i,
          );
        if (inc.born) {
          const cal = this.cal();
          const d = cal ? cleanTextDate(cal, inc.born) : null;
          if (d) add('born', { date: d }, { rulings: [s.identity.uid] }, i);
          else
            this.report.warnings.push(
              `The owner's identity ruling for ${s.name} gives ${inc.name} the birth “${inc.born}”, which does not read as a date: not written.`,
            );
        }
      }
    // Life dates (the consistency check's readings of this subject's own pages).
    if (isPerson) {
      const cal = this.cal();
      const lives = s.identity ? s.identity.incarnations.length : 1;
      for (let life = 0; life < lives; life++)
        for (const kind of ['birth', 'death'] as const) {
          if (!cal) break;
          // W2b: under an identity ruling, a reading belongs to the incarnation its page does.
          const rs = (this.lifeDates.get(s.key) ?? []).filter(
            (r) => r.kind === kind && (s.lifeOf?.get(r.pageId) ?? 0) === life,
          );
          if (rs.length === 0) continue;
          curLife = life;
          const dates = new Map<string, { date: DateSpec; text: string; legacy?: string }>();
          const bad: string[] = [];
          for (const r of rs) {
            if (r.unreadable || r.start === null) {
              // A legacy era date (1E–4E) the check left unread: converted through LEGACY_ERA_MAP, to the year (the
              // conversion's precision), and recorded as converted. Anything else is listed as unreadable.
              const l = textPoint(cal, r.valueText, this.eraMap);
              if ('date' in l && l.legacy) {
                dates.set(canonical(l.date), { date: l.date, text: r.valueText, legacy: l.legacy });
                this.report.lifeDates.legacy.push({ subject: s.name, kind, converted: l.legacy });
              } else bad.push(`“${r.valueText}”: ${r.unreadable ?? 'no date was read'}`);
              continue;
            }
            const d = readingDate(cal, r, this.margin);
            if ('why' in d) bad.push(`“${r.valueText}”: ${d.why}`);
            else dates.set(canonical(d.date), { date: d.date, text: r.valueText });
          }
          for (const b of bad) this.report.lifeDates.unreadable.push({ subject: s.name, kind, value: b });
          if (dates.size === 1) {
            const only = [...dates.values()][0]!;
            add(
              kind === 'birth' ? 'born' : 'died',
              { date: only.date },
              only.legacy ? { note: `converted from a legacy date: ${only.legacy}` } : {},
            );
            this.report.lifeDates.imported++;
          } else if (dates.size > 1)
            this.report.lifeDates.conflicting.push({
              subject: s.name,
              kind,
              values: [...dates.values()].map((d) => d.text),
            });
        }
    }
    // Former names (renames carry real-world times, never in-world dates: undated, ended by the present).
    for (const old of this.formerNames(s)) {
      if (isPlaceholderName(old)) {
        this.countPlaceholderName(s, old);
        continue;
      }
      add(
        'name',
        { text: old },
        {
          start: { kind: 'unknown' },
          ...(this.presentPoint ? { end: { kind: 'unknown', by: this.presentPoint } as DateSpec } : {}),
          note: NOTE,
        },
      );
      this.report.names.former++;
    }
    return { facts, aliases };
  }

  /**
   * The page an `lk://` link names: `lk://resources/<page>`, `lk://resources/<page>/docs/<document>`, or (W2a.1)
   * `lk://documents/<document>`, the page that holds that document.
   */
  private pageOfUri(uri: string | null): string | null {
    if (!uri) return null;
    const r = /^lk:\/\/resources?\/([A-Za-z0-9_-]+)/i.exec(uri);
    if (r) return r[1]!;
    const d = /^lk:\/\/documents?\/([A-Za-z0-9_-]+)/i.exec(uri);
    if (d) {
      if (!this.docPage) {
        this.docPage = new Map();
        for (const w of this.world.pages.values()) for (const id of w.docs.keys()) this.docPage.set(id, w.id);
      }
      return this.docPage.get(d[1]!) ?? null;
    }
    return /^lk:\/\/([A-Za-z0-9_-]+)$/i.exec(uri)?.[1] ?? null;
  }
  private docPage: Map<string, string> | null = null;

  /** W4b.1 (ADR 0120): a surname not yet established (the mononym ruling), counted per subject. */
  private readonly unresolvedSurnameSubjects = new Set<string>();
  private countUnresolvedSurname(s: Subject, value: string): void {
    if (this.unresolvedSurnameSubjects.has(s.key)) return;
    this.unresolvedSurnameSubjects.add(s.key);
    const m = (this.report.names.unresolvedSurnames ??= { entities: 0, examples: [] });
    m.entities++;
    if (m.examples.length < 10) m.examples.push(`${s.name}: “${value}”`);
  }

  /** W4a (ADR 0119, L2): a mononym's surname, counted per subject. */
  private readonly mononymSubjects = new Set<string>();
  private countMononym(s: Subject, value: string): void {
    if (this.mononymSubjects.has(s.key)) return;
    this.mononymSubjects.add(s.key);
    const m = (this.report.names.mononyms ??= { entities: 0, examples: [] });
    m.entities++;
    if (m.examples.length < 10) m.examples.push(`${s.name}: “${value}”`);
  }

  /** W3b.2: a placeholder in a name field (an alias, a former name, a surname, a given name), counted per subject. */
  private readonly placeholderSubjects = new Set<string>();
  private countPlaceholderName(s: Subject, value: string): void {
    const p = (this.report.names.placeholders ??= { values: 0, entities: 0, examples: [] });
    p.values++;
    if (!this.placeholderSubjects.has(s.key)) {
      this.placeholderSubjects.add(s.key);
      p.entities++;
      if (p.examples.length < 10) p.examples.push(`${s.name}: “${value}”`);
    }
  }

  private renamesByName: Map<string, string[]> | null = null;
  private formerNames(s: Subject): string[] {
    if (!this.renamesByName) {
      this.renamesByName = new Map();
      for (const r of this.bridge.renames(this.project.id)) {
        const to = normKey(classifyName(r.to).displayName);
        const from = classifyName(r.from).displayName;
        this.renamesByName.set(to, [...(this.renamesByName.get(to) ?? []), from]);
      }
    }
    const current = new Set([
      normKey(s.name),
      ...s.pages.map((p) => normKey(this.plans.get(p)!.display)),
      ...s.pages.map((p) => normKey(templated(this.plans.get(p)!.display)?.subject ?? '')),
    ]);
    const roles = new Set(
      s.pages.map((p) => normKey(templated(this.plans.get(p)!.display)?.role ?? '')).filter((r) => r !== ''),
    );
    const out = new Set<string>();
    const queue = [...current];
    const seen = new Set(queue);
    while (queue.length) {
      const n = queue.shift()!;
      for (const old of this.renamesByName.get(n) ?? []) {
        // A templated former name (`<Subject> - <Role>`) gave the subject's former name when its role is one of the
        // subject's pages' roles (or the subject has several pages); otherwise it is kept whole.
        const tpl = templated(old);
        const name = tpl && (s.pages.length > 1 || roles.has(normKey(tpl.role))) ? tpl.subject : old;
        if (!current.has(normKey(name))) out.add(name);
        if (!seen.has(normKey(old))) {
          seen.add(normKey(old));
          queue.push(normKey(old));
        }
      }
    }
    return [...out].sort();
  }

  private lifeDatesCache: Map<string, ReturnType<BridgeReader['lifeDates']>> | null = null;
  private get lifeDates() {
    if (!this.lifeDatesCache) {
      this.lifeDatesCache = new Map();
      for (const r of this.bridge.lifeDates(this.project.id)) {
        if (r.matchedAs !== 'page') continue;
        // A gap ("born: unestablished") is the consistency check's note of a missing date, not a reading.
        if (r.gap) {
          this.report.lifeDates.gaps++;
          continue;
        }
        const subject = this.plans.get(r.pageId)?.subject;
        if (!subject) continue;
        this.lifeDatesCache.set(subject, [...(this.lifeDatesCache.get(subject) ?? []), r]);
      }
    }
    return this.lifeDatesCache;
  }

  /** What a subject's records are made from; the same for the write and for the drift check. */
  private fingerprintOf(s: Subject, target: Awaited<ReturnType<Importer['targetOf']>>): string {
    return sha(
      canonical({
        v: IMPORT_VERSION,
        name: s.name,
        type: s.type,
        d: target.documents.map((d) => [
          d.uid,
          d.name,
          d.scope,
          d.routing,
          d.blocks.map((b) => [b.uid, b.content]),
        ]),
        f: [...target.facts.entries()].sort(),
        ...(s.identity ? { i: [s.identity.uid, [...(s.lifeOf ?? [])].sort()] } : {}),
      }),
    );
  }

  private async writeSubject(s: Subject) {
    const target = await this.targetOf(s);
    const fp = this.fingerprintOf(s, target);
    const w = this.svc.wiki(this.wiki).id;
    const key = `subject:${s.key}`;
    const had = this.svc.db
      .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
      .get(w, key) as { source: string } | undefined;
    this.countContent(s, target);
    if (had?.source === fp) {
      this.report.entities.unchanged++;
      return;
    }
    const entity = this.entityUid(s.key);
    const life = IMPORT_TYPES[s.type]?.incarnations ? derivedUid('e', `${this.wiki}|life:${s.key}`) : null;
    const ops: unknown[] = [];
    const blockMap: [string, string, string, string][] = [];
    // The entity's name and type.
    const row = this.svc.store.entity(entity);
    if (row.deleted)
      this.report.warnings.push(
        `${s.name}: its entity was deleted in the wiki; the import does not bring it back.`,
      );
    if (row.display_name !== s.name) {
      const nameUid = derivedUid('f', `${this.wiki}|name:${s.key}`);
      if (this.svc.store.versionOf('fact', nameUid) !== null)
        ops.push({ op: 'set_fact', fact: nameUid, value: { text: s.name } });
    }
    // W2b (ADR 0108): an owner's identity ruling's incarnations: the first is the person's first life (named as the
    // ruling names it), the others made here, each an incarnation of the person.
    if (s.identity && life) {
      for (const [i, inc] of s.identity.incarnations.entries()) {
        const uid = this.lifeUid(s.key, i);
        const nameUid = derivedUid(
          'f',
          i === 0 ? `${this.wiki}|lifename:${s.key}` : `${this.wiki}|lifename:${s.key}:${i}`,
        );
        if (this.svc.store.versionOf('entity', uid) === null)
          ops.push({
            op: 'create_entity',
            type: 'incarnation',
            name: inc.name,
            person: entity,
            uid,
            nameUid,
            ...(this.presentPoint ? { nameStart: { kind: 'unknown', by: this.presentPoint } } : {}),
            nameNote: NOTE,
          });
        else if (
          this.svc.store.entity(uid).display_name !== inc.name &&
          this.svc.store.versionOf('fact', nameUid) !== null
        )
          ops.push({ op: 'set_fact', fact: nameUid, value: { text: inc.name }, rulings: [s.identity.uid] });
      }
    }
    // Documents.
    const keep = new Set<string>();
    for (const d of target.documents) {
      keep.add(d.uid);
      const exists = this.svc.store.versionOf('document', d.uid) !== null;
      const docRef = exists ? d.uid : `$d${ops.length}`;
      // W2b: an incarnation's page's documents belong to the incarnation.
      const owner = s.lifeOf?.has(d.page) ? this.lifeUid(s.key, s.lifeOf.get(d.page)!) : entity;
      if (!exists)
        ops.push({
          op: 'create_document',
          ref: docRef,
          entity: owner,
          name: d.name,
          scope: d.scope,
          uid: d.uid,
        });
      else {
        const cur = this.svc.store.documentState(this.svc.store.document(d.uid));
        if (cur.name !== d.name || canonical(cur.scope) !== canonical(d.scope) || cur.deleted)
          ops.push({ op: 'update_document', document: d.uid, name: d.name, scope: d.scope, deleted: false });
      }
      ops.push(...this.blockOps(docRef, exists, d.blocks));
      for (const b of d.blocks) {
        blockMap.push([d.lkDoc, b.key, b.uid, '']);
        for (const p of b.parts) blockMap.push([d.lkDoc, p.key, b.uid, p.path]);
      }
    }
    // Documents imported before whose LegendKeeper document is gone.
    const prior = this.svc.db
      .prepare(
        "SELECT item_uid FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = 'document'",
      )
      .all(w, `doc:${s.key}:`, `doc:${s.key};`) as { item_uid: string }[];
    for (const p of prior)
      if (
        !keep.has(p.item_uid) &&
        this.svc.store.versionOf('document', p.item_uid) !== null &&
        !this.svc.store.document(p.item_uid).deleted
      ) {
        ops.push({ op: 'update_document', document: p.item_uid, deleted: true });
        this.report.documents.deleted++;
      }
    // Facts.
    const priorFacts = new Map(
      (
        this.svc.db
          .prepare(
            "SELECT key, item_uid, source FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = 'fact'",
          )
          .all(w, `fact:${s.key}:`, `fact:${s.key};`) as { key: string; item_uid: string; source: string }[]
      ).map((r) => [r.key, r]),
    );
    const factKeys: [string, string, string][] = [];
    for (const [k, f] of target.facts) {
      const fkey = `fact:${s.key}:${k}`;
      const uid = derivedUid('f', `${this.wiki}|${fkey}`);
      const src = sha(canonical(f));
      factKeys.push([fkey, uid, src]);
      const prev = priorFacts.get(fkey);
      priorFacts.delete(fkey);
      const subject = f.subject === 'life' && life ? (f.life ? this.lifeUid(s.key, f.life) : life) : entity;
      // W4b.1 (ADR 0120): an unresolved fact waits on the owner's answer, made once (its uids derived from the fact's).
      // W4c.6 (ADR 0127): it cites an unresolved point (what is not established); the import's own question (the
      // mononym surname's) stays a question, about that point. Before W4c.6 the question alone was made: its point is
      // the one the migration gave it.
      let point: string | null = null;
      if (f.unresolved) {
        const question = derivedUid('w', `${this.wiki}|question:${fkey}`).replace(/^w_/, 'q_');
        const had = this.svc.db
          .prepare<[string], { point: string | null }>(
            'SELECT p.uid AS point FROM questions q LEFT JOIN points p ON p.id = q.point_id WHERE q.uid = ?',
          )
          .get(question);
        if (had?.point) point = had.point;
        else {
          point = derivedUid('w', `${this.wiki}|point:${fkey}`).replace(/^w_/, 'u_');
          if (!this.svc.db.prepare('SELECT 1 FROM points WHERE uid = ?').get(point)) {
            ops.push({ op: 'record_point', entity: subject, text: f.unresolved, uid: point });
            this.report.points.created++;
          }
          if (!had) {
            ops.push({ op: 'open_question', text: f.unresolved, items: [subject], uid: question, point });
            this.report.questions.created++;
          }
        }
      }
      const body = {
        value: f.value,
        start: f.start ?? null,
        end: f.end ?? null,
        note: f.note ?? null,
        ...(f.rulings ? { rulings: f.rulings } : {}),
        ...(point ? { status: 'unresolved', point } : {}),
      };
      if (!prev || this.svc.store.versionOf('fact', uid) === null) {
        ops.push({
          op: 'set_fact',
          subject,
          property: f.property,
          ...body,
          uid,
          ...(f.note ? { note: f.note } : { note: undefined }),
        });
        this.report.facts.written++;
      } else if (prev.source !== src) {
        ops.push({ op: 'set_fact', fact: uid, ...body });
        this.report.facts.written++;
      }
    }
    for (const gone of priorFacts.values())
      if (
        this.svc.store.versionOf('fact', gone.item_uid) !== null &&
        !this.svc.store.fact(gone.item_uid).deleted
      )
        ops.push({ op: 'retract_fact', fact: gone.item_uid });
    // W2b (ADR 0108, amendment D): each item of a page's "Unresolved Material" section, worded as written, with no fact
    // link yet. W4c.6 (ADR 0127): an unresolved point on the page's entity, not a question. Never deleted by a re-run;
    // one the import made as a question before W4c.6 became a point (its question uid is still found).
    for (const d of target.documents) {
      const owner = s.lifeOf?.has(d.page) ? this.lifeUid(s.key, s.lifeOf.get(d.page)!) : entity;
      for (const text of unresolvedItems(d.blocks.map((b) => b.content))) {
        const key = `${d.lkDoc}:${sha(text)}`;
        const quid = derivedUid('w', `${this.wiki}|question:${key}`).replace(/^w_/, 'q_');
        const puid = derivedUid('w', `${this.wiki}|point:${key}`).replace(/^w_/, 'u_');
        if (this.svc.db.prepare('SELECT 1 FROM questions WHERE uid = ?').get(quid)) continue;
        if (this.svc.db.prepare('SELECT 1 FROM points WHERE uid = ?').get(puid)) continue;
        ops.push({ op: 'record_point', entity: owner, text, uid: puid });
        this.report.points.created++;
        const page = this.plans.get(d.page)!.rawName;
        const had = this.report.points.pages.find((x) => x.page === page);
        if (had) had.count++;
        else this.report.points.pages.push({ page, count: 1 });
      }
    }
    const checked = this.redirectReferences(ops.map((o) => JSON.parse(JSON.stringify(o)) as unknown));
    const clean = checked.ops;
    if (clean.length) {
      try {
        this.svc.edit(
          this.wiki,
          { author: IMPORTER, summary: `Import: ${s.name} from snapshot ${this.world.newest.id}` },
          clean,
        );
        this.report.revisions++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const ids = [...new Set([...checked.unknown, ...(msg.match(/\be_[a-z0-9]{8,}\b/g) ?? [])])];
        this.report.failures.push({
          subject: s.name,
          why: ids.length ? `${msg} Entity ids: ${ids.map((u) => this.describeUid(u)).join('; ')}.` : msg,
        });
        return;
      }
    }
    // The import's own records: keys, the block map, links.
    const db = this.svc.db;
    db.transaction(() => {
      db.prepare(
        "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'entity', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET source = excluded.source",
      ).run(w, key, entity, fp);
      for (const d of target.documents) {
        db.prepare(
          "INSERT OR REPLACE INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'document', ?, '')",
        ).run(w, `doc:${s.key}:${d.key}`, d.uid);
        // W4a.1: the page each document came from, and whether it was an [INDEX] page (the reader shows those last).
        db.prepare(
          'INSERT OR REPLACE INTO import_documents (wiki_id, document_uid, page_id, routing) VALUES (?, ?, ?, ?)',
        ).run(w, d.uid, d.page, d.routing ? 1 : 0);
      }
      db.prepare('DELETE FROM import_keys WHERE wiki_id = ? AND key >= ? AND key < ? AND item_kind = ?').run(
        w,
        `fact:${s.key}:`,
        `fact:${s.key};`,
        'fact',
      );
      const putFact = db.prepare(
        "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'fact', ?, ?)",
      );
      for (const [k, u, src] of factKeys) putFact.run(w, k, u, src);
      for (const d of target.documents)
        db.prepare('DELETE FROM import_blocks WHERE wiki_id = ? AND lk_document = ?').run(w, d.lkDoc);
      const putBlock = db.prepare(
        'INSERT OR REPLACE INTO import_blocks (wiki_id, lk_document, lk_block, block_uid, path) VALUES (?, ?, ?, ?, ?)',
      );
      for (const [doc, k, u, p] of blockMap) putBlock.run(w, doc, k, u, p);
    })();
    // An entity this run created has an import key with no fingerprint yet: its first write, not an update (W2a.2: the
    // first real import read “2,375 created, 2,375 updated”).
    if (had && had.source !== '') this.report.entities.updated++;
    else this.report.entities.written++;
  }

  private countContent(s: Subject, target: Awaited<ReturnType<Importer['targetOf']>>) {
    if (s.event) {
      this.report.events.total++;
      if (s.event.date) this.report.events.dated++;
      return;
    }
    this.report.documents.total += target.documents.length;
    for (const d of target.documents) this.report.blocks.total += d.blocks.length;
  }

  /** The operations that make a document's blocks the target's, in order (insert, edit, delete, move). */
  private blockOps(
    doc: string,
    exists: boolean,
    target: { uid: string; content: BlockContent }[],
  ): unknown[] {
    const ops: unknown[] = [];
    const cur = exists
      ? (this.svc.db
          .prepare(
            'SELECT b.uid, b.content FROM blocks b JOIN documents d ON d.id = b.document_id WHERE d.uid = ? AND b.deleted = 0 ORDER BY b.position',
          )
          .all(doc) as { uid: string; content: string }[])
      : [];
    const curBy = new Map(cur.map((c) => [c.uid, c.content]));
    const want = new Set(target.map((t) => t.uid));
    for (const c of cur) if (!want.has(c.uid)) ops.push({ op: 'delete_block', block: c.uid });
    // Kept blocks out of order are moved after their predecessor; new ones inserted after theirs.
    const keptOrder = cur.map((c) => c.uid).filter((u) => want.has(u));
    const targetKept = target.map((t) => t.uid).filter((u) => curBy.has(u));
    const inOrder = keptOrder.join() === targetKept.join();
    let prev: string | null = null;
    let n = 0;
    for (const t of target) {
      const had = curBy.get(t.uid);
      if (had === undefined) {
        const gone = this.svc.store.versionOf('block', t.uid) !== null;
        const ref = `$${doc.replace(/^\$/, '')}_b${n++}`;
        if (gone) {
          // A block deleted before whose LegendKeeper block is back: a fresh uid (a uid is never reused).
          this.report.blocks.reborn++;
        }
        ops.push({
          op: 'insert_block',
          ref,
          document: doc,
          ...(prev ? { after: prev } : { after: null }),
          content: t.content,
          ...(gone ? {} : { uid: t.uid }),
        });
        prev = ref;
        this.report.blocks.written++;
        continue;
      }
      if (canonical(JSON.parse(had)) !== canonical(t.content)) {
        ops.push({ op: 'edit_block', block: t.uid, content: t.content });
        this.report.blocks.written++;
      }
      if (!inOrder)
        ops.push({ op: 'move_block', block: t.uid, ...(prev ? { after: prev } : { after: null }) });
      prev = t.uid;
    }
    return ops;
  }

  // ----------------------------------------------------------------------------------------- governance and working

  /**
   * The wiki-level documents (W2a: governance; W2a.2: guides and narrative planning pages), each from one tab as
   * `planWikiDocs` planned it. Belong to no entity and hold no facts.
   */
  /**
   * W4b.1 (ADR 0120): a story's page as narrative fields: its role and numbers from where it sat, the story it belongs
   * to, the link between a plan and its chapter (the same number in the same story), and its old sidebar's fields
   * (dates read by the calendar, the POV and the collections as entities, the Question Gate and the statuses as
   * written). A field that does not read is left out and counted.
   */
  private narrativeOf(p: WikiDocPlan, all: readonly WikiDocPlan[]): Narrative | null {
    const sh = p.shape;
    if (!sh) return null;
    const key = (x: NarrativeShape) => `${normKey(x.continuity)}\u0000${normKey(x.story ?? '')}`;
    const story =
      sh.role === 'story' || sh.role === 'lifeMap'
        ? null
        : all.find((x) => x.shape?.role === 'story' && key(x.shape) === key(sh));
    if (sh.role !== 'story' && sh.role !== 'lifeMap' && !story) return null;
    const plan = this.plans.get(p.page)!;
    const nar = this.report.narrative!;
    const row = (...keys: string[]) => {
      for (const k of keys) {
        const r = rowOf(plan.rows, k);
        if (r && r.text !== '' && !PLACEHOLDERS.has(r.text.toLowerCase())) return r;
      }
      return undefined;
    };
    const cal = this.cal();
    const date = (...keys: string[]) => {
      const r = row(...keys);
      if (!r || !cal) return undefined;
      const d = textDate(cal, r.text, this.eraMap);
      if ('date' in d) return d.date;
      nar.unreadableDates = (nar.unreadableDates ?? 0) + 1;
      return undefined;
    };
    const entitiesOf = (ids: readonly string[]) => [
      ...new Set(ids.map((m) => this.pageEntity.get(m)).filter((x): x is string => !!x)),
    ];
    const collection = (title: string) => {
      const c = plan.collections.find((x) => normKey(x.title) === normKey(title));
      const r = rowOf(plan.rows, title);
      return entitiesOf([...(c?.items.map((i) => i.resourceId) ?? []), ...(r?.mentions ?? [])]);
    };
    const pov = (() => {
      const r = row('POV');
      return r ? entitiesOf(r.mentions)[0] : undefined;
    })();
    const sameNumber = (role: 'plan' | 'chapter') =>
      all.find((x) => x.shape?.role === role && key(x.shape) === key(sh) && x.shape.number === sh.number);
    const actTitle = (): string | undefined => {
      if (sh.role !== 'act' || !sh.storyIndex) return undefined;
      for (const w of this.world.pages.values()) {
        if (w.parentId !== sh.storyIndex) continue;
        const c = classifyName(w.name);
        const parsed = parseNarrativeName(
          this.narrativeRules as NarrativeRules,
          c.displayName,
          c.kind === 'index',
        );
        if (parsed?.kind === 'act' && parsed.n === sh.act && parsed.title) return parsed.title;
      }
      return undefined;
    };
    const n: Record<string, unknown> = { role: sh.role };
    if (story) n.story = story.uid;
    if (sh.role === 'story') Object.assign(n, { continuity: sh.continuity, title: sh.story });
    if (sh.role === 'lifeMap') {
      n.continuity = sh.continuity;
      if (sh.title) {
        n.title = sh.title;
        const m = this.svc.matches(this.wiki, sh.title).filter((x) => x.type === 'character');
        if (m.length === 1) n.subject = m[0]!.uid;
      }
    }
    if (sh.act !== undefined) n.act = sh.act;
    if (sh.number !== undefined) n.number = sh.number;
    if (sh.role === 'chapter' && sh.title) n.title = sh.title;
    const at = actTitle();
    if (at) n.title = at;
    const d =
      sh.role === 'chapter'
        ? date('In-world Date', 'In-World Date')
        : sh.role === 'plan'
          ? date('Planned Date')
          : sh.role === 'act'
            ? date('Act Span')
            : sh.role === 'story'
              ? date('Story Span')
              : undefined;
    if (d) n.date = d;
    if (pov) n.pov = pov;
    if (sh.role === 'chapter') {
      const present = collection('Characters Present');
      const locations = collection('Locations');
      if (present.length) n.present = present;
      if (locations.length) n.locations = locations;
      const pl = sameNumber('plan');
      if (pl) n.plan = pl.uid;
    }
    if (sh.role === 'story') {
      const principal = collection('Principal Characters');
      if (principal.length) n.principal = principal;
    }
    if (sh.role === 'plan') {
      const ch = sameNumber('chapter');
      if (ch) n.chapter = ch.uid;
      const g = row('Question Gate');
      const gate = g ? gateWords(g.text) : null;
      if (gate) {
        n.gate = gate;
        nar.gates = nar.gates ?? { open: 0, closed: 0 };
        nar.gates[gate]++;
      }
    }
    const status = row(sh.role === 'chapter' ? 'Draft Status' : 'Planning Status');
    if (status) n.status = status.text.slice(0, 100);
    return n as Narrative;
  }

  private async writeWikiDocuments() {
    const w = this.svc.wiki(this.wiki).id;
    const resolve = this.resolver();
    const allWikiDocs = [...this.wikiDocs.values()].flat();
    for (const plan of this.plans.values()) {
      const planned = this.wikiDocs.get(plan.id);
      if (!planned) continue;
      if (this.o.only && !this.o.only.has(plan.id)) continue;
      const page = this.world.pages.get(plan.id)!;
      for (const p of planned) {
        const entry = page.docs.get(p.lkDoc);
        if (!entry) continue;
        const piece = await this.source.piece(entry.sha256);
        const blocks = isObj(piece) && Array.isArray(piece.blocks) ? (piece.blocks as unknown[]) : [];
        const converted = convertBlocks(
          blocks,
          resolve,
          this.statsOf(plan),
          (u) => this.world.assets.get(u) ?? null,
          this.judgeFor(plan.id),
          this.localOf,
        );
        const target = converted.map((b) => ({
          uid: derivedUid('b', `${this.wiki}|${p.lkDoc}|${b.key}`),
          content: blockContentSchema.parse(b.content),
        }));
        // W4b.1 (ADR 0120): a story's page as narrative fields; a guide naming old tools marked superseded.
        const narrative = p.kind === 'narrative' ? this.narrativeOf(p, allWikiDocs) : null;
        const oldTools =
          p.kind === 'guide' ? oldToolsNamed(target.map((b) => plainText(b.content)).join('\n')) : [];
        const superseded: Superseded | null = oldTools.length
          ? { note: SUPERSEDED_NOTE, tools: oldTools }
          : null;
        if (superseded) (this.report.supersededGuides ??= []).push({ name: p.name, tools: oldTools });
        const fp = sha(
          canonical({
            v: IMPORT_VERSION,
            name: p.name,
            kind: p.kind,
            folder: p.folder,
            position: p.position,
            target,
            narrative,
            superseded,
          }),
        );
        // `gov:` keeps W2a's key for a governance document; the others are `wdoc:`.
        const key = p.kind === 'governance' ? `gov:${p.lkDoc}` : `wdoc:${p.lkDoc}`;
        const had = this.svc.db
          .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
          .get(w, key) as { source: string } | undefined;
        if (p.kind === 'governance') this.report.governance.push(p.name);
        this.report.blocks.total += target.length;
        if (had?.source === fp) continue;
        const exists = this.svc.store.versionOf('document', p.uid) !== null;
        let docName = p.name;
        const clash = this.svc.db.prepare(
          'SELECT 1 FROM documents WHERE wiki_id = ? AND entity_id IS NULL AND kind = ? AND folder = ? AND name = ? AND deleted = 0 AND uid != ?',
        );
        for (let i = 2; clash.get(w, p.kind, p.folder, docName, p.uid); i++) docName = `${p.name} (${i})`;
        const ops: unknown[] = [];
        if (!exists)
          ops.push({
            op: 'create_document',
            ref: '$wd',
            kind: p.kind,
            name: docName,
            uid: p.uid,
            ...(p.folder ? { folder: p.folder } : {}),
            ...(p.position !== null ? { position: p.position } : {}),
            ...(narrative ? { narrative } : {}),
            ...(superseded ? { superseded } : {}),
          });
        else {
          const cur = this.svc.store.document(p.uid);
          if (
            cur.name !== docName ||
            cur.kind !== p.kind ||
            cur.folder !== p.folder ||
            cur.position !== p.position ||
            (cur.narrative ?? null) !== (narrative ? narrativeJson(narrative) : null) ||
            (cur.superseded ?? null) !== (superseded ? narrativeJson(superseded) : null) ||
            cur.deleted
          ) {
            if (cur.kind !== p.kind) {
              // A document whose kind changed (a page once governance, now a guide): the old one is retired, a new
              // one made under a fresh uid would break links, so the kind is recorded in the report instead.
              this.report.warnings.push(
                `${p.name}: imported before as a ${cur.kind} document; now planned as ${p.kind}. Kept as ${cur.kind} (delete the wiki file and import afresh to change it).`,
              );
            }
            ops.push({
              op: 'update_document',
              document: p.uid,
              name: docName,
              folder: p.folder,
              position: p.position,
              narrative,
              superseded,
              deleted: false,
            });
          }
        }
        ops.push(...this.blockOps(exists ? p.uid : '$wd', exists, target));
        if (ops.length) {
          try {
            this.svc.edit(this.wiki, { author: IMPORTER, summary: `Import: ${p.kind} “${p.name}”` }, ops);
            this.report.revisions++;
          } catch (e) {
            this.report.failures.push({ subject: p.name, why: e instanceof Error ? e.message : String(e) });
            continue;
          }
        }
        this.svc.db
          .prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'document', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET source = excluded.source",
          )
          .run(w, key, p.uid, fp);
      }
    }
  }

  /** W2a.2: what a sidebar link collection's title means: the pack's Dependencies or Related Sources, or nothing. */
  private relOfCollection(title: string): 'depends_on' | 'related' | null {
    const rules = this.project.pack?.rules ?? {};
    const sb = isObj(rules.sidebar) ? rules.sidebar : {};
    const k = normKey(title);
    if (k === normKey(str(sb.dependencies) ?? 'Dependencies')) return 'depends_on';
    if (k === normKey(str(sb.related) ?? 'Related Sources')) return 'related';
    const t = fieldTarget(title);
    return t?.as === 'link' ? t.rel : null;
  }

  /**
   * W2a.2 (ADR 0107): a subject's typed links, from its pages' sidebar link collections (Dependencies → depends_on,
   * Related Sources → related: ADR 0105 keeps them apart) and any PROPERTIES row of those names. Each item points at the
   * page's entity, at the document it names where that is the target (an entity's document, or a wiki-level one), or
   * at the wiki-level document a page became. A title the mapping does not know is listed, never guessed.
   */
  private linksOf(
    s: Subject,
  ): { rel: 'depends_on' | 'related'; entity: string | null; document: string | null; view?: WikiView }[] {
    const own = this.entityUid(s.key);
    const out = new Map<
      string,
      { rel: 'depends_on' | 'related'; entity: string | null; document: string | null; view?: WikiView }
    >();
    const tl = this.report.typedLinks;
    const add = (
      plan: PagePlan,
      title: string,
      rel: 'depends_on' | 'related',
      item: { resourceId: string; documentId: string | null },
    ) => {
      tl.items++;
      let entity: string | null = null;
      let document: string | null = null;
      const wd = item.documentId ? this.wikiDocByLk.get(item.documentId) : undefined;
      if (wd) document = wd.uid;
      else {
        entity = this.pageEntity.get(item.resourceId) ?? null;
        if (entity && item.documentId) {
          // The item names one of the target's documents: the link points at it, when the import made it.
          const holder = this.docPageOf(item.documentId);
          if (holder && this.pageEntity.get(holder) === entity)
            document = derivedUid('d', `${this.wiki}|doc:${item.documentId}`);
        }
        if (!entity) {
          const first =
            item.resourceId !== this.world.rootId ? this.wikiDocs.get(item.resourceId)?.[0] : undefined;
          if (first) document = first.uid;
        }
      }
      if (!entity && !document && this.plans.get(item.resourceId)?.disposition === 'generated') {
        // W2b (part 4 item 3): a link to the generated Universal Chronology points at the wiki's chronology view.
        tl.toView++;
        const k = `${rel}|view:chronology`;
        if (out.has(k)) tl.duplicates++;
        else out.set(k, { rel, entity: null, document: null, view: 'chronology' });
        return;
      }
      if (!entity && !document) {
        const t = this.plans.get(item.resourceId);
        tl.unresolved.push({
          page: plan.rawName,
          collection: title,
          target: t ? t.rawName : item.resourceId,
          why: t ? `not imported (${t.disposition})` : 'missing: the page is not in the snapshots',
        });
        return;
      }
      if (entity === own && !document) {
        tl.self++;
        return;
      }
      const k = `${rel}|${entity ?? ''}|${document ?? ''}`;
      if (out.has(k)) {
        tl.duplicates++;
        return;
      }
      out.set(k, { rel, entity, document });
    };
    for (const pageId of s.pages) {
      const plan = this.plans.get(pageId)!;
      for (const c of plan.collections) {
        const rel = this.relOfCollection(c.title);
        if (!rel) {
          const u = tl.unknownTitles.get(c.title) ?? { collections: 0, items: 0, pages: [] as string[] };
          u.collections++;
          u.items += c.items.length;
          if (u.pages.length < 5) u.pages.push(plan.rawName);
          tl.unknownTitles.set(c.title, u);
          continue;
        }
        tl.collections++;
        if (c.filtered && c.items.length === 0)
          tl.unresolved.push({
            page: plan.rawName,
            collection: c.title,
            target: '(filtered)',
            why: 'a filtered collection whose items LegendKeeper computes (the snapshot holds none)',
          });
        for (const it of c.items) add(plan, c.title, rel, it);
      }
      for (const r of plan.rows) {
        const t = r.key.trim() === '' ? null : fieldTarget(r.key);
        if (t?.as !== 'link') continue;
        tl.collections++;
        if (r.mentions.length === 0 && r.text !== '' && !PLACEHOLDERS.has(r.text.toLowerCase()))
          tl.unresolved.push({
            page: plan.rawName,
            collection: r.key,
            target: r.text,
            why: 'no page is linked (only text)',
          });
        for (const m of r.mentions) add(plan, r.key, t.rel, { resourceId: m, documentId: null });
      }
    }
    const list = [...out.values()];
    for (const l of list) {
      tl.byRel[l.rel] = (tl.byRel[l.rel] ?? 0) + 1;
      if (l.document) tl.toDocuments++;
    }
    return list;
  }

  private docPageOf(documentId: string): string | null {
    if (!this.docPage) {
      this.docPage = new Map();
      for (const w of this.world.pages.values()) for (const id of w.docs.keys()) this.docPage.set(id, w.id);
    }
    return this.docPage.get(documentId) ?? null;
  }

  /** W2a.2: every wanted subject's typed links, rebuilt (after every entity and document exists). `write` false: count only. */
  private writeLinks(write = true) {
    const w = this.wikiExists() ? this.svc.wiki(this.wiki).id : null;
    const db = this.svc.db;
    const docId = (uid: string | null): number | null =>
      uid && this.svc.store.versionOf('document', uid) !== null ? this.svc.store.document(uid).id : null;
    const entId = (uid: string | null): number | null =>
      uid && this.svc.store.versionOf('entity', uid) !== null ? this.svc.store.entity(uid).id : null;
    const all: [Subject, ReturnType<Importer['linksOf']>][] = [];
    for (const s of this.subjects.values()) if (!s.event && this.wanted(s)) all.push([s, this.linksOf(s)]);
    if (!write || w === null) {
      this.report.links = all.reduce((a, [, l]) => a + l.length, 0);
      return;
    }
    let n = 0;
    db.transaction(() => {
      const del = db.prepare('DELETE FROM links WHERE wiki_id = ? AND from_entity = ?');
      const put = db.prepare(
        'INSERT OR IGNORE INTO links (wiki_id, from_entity, rel, to_entity, to_document, to_view) VALUES (?, ?, ?, ?, ?, ?)',
      );
      for (const [s, links] of all) {
        const from = entId(this.entityUid(s.key));
        if (from === null) continue;
        del.run(w, from);
        for (const l of links) {
          const te = entId(l.entity);
          const td = docId(l.document);
          if (te === null && td === null && !l.view) continue;
          put.run(w, from, l.rel, te, td, l.view ?? null);
          n++;
        }
      }
    })();
    this.report.links = n;
  }

  /**
   * W2a.2 (ADR 0107): each subject's free tags, from its pages' tags as the tree holds them. Dropped, by group:
   * lifecycle and continuity tags (CANON, Working, Archived, AU), the never-tags (Unknown, Unestablished, None), and
   * tags the facts or the type give, which the wiki generates (race and naming culture tokens, the primary category).
   * Everything else is a free tag. `write` false: count only.
   */
  private writeTags(write = true) {
    const rules = this.project.pack?.rules ?? {};
    const pt = isObj(rules.tags) ? rules.tags : {};
    const lc = lifecycleFrom(this.project.settings);
    const set = (xs: unknown[]) => new Set(xs.filter((x): x is string => typeof x === 'string').map(normKey));
    const values = (o: unknown) => (isObj(o) ? Object.values(o) : []);
    const lifecycle = set([
      pt.authoritative,
      pt.working,
      isObj(pt.au) ? pt.au.tag : null,
      isObj(pt.au) ? pt.au.continuityType : null,
      ...values(lc.tags),
      ...values(lc.continuityTypes),
      'CANON',
      'Working',
      'Archived',
      'AU',
    ]);
    const never = set(Array.isArray(pt.never) ? pt.never : ['Unknown', 'Unestablished', 'None']);
    const raceMap = isObj(pt.race) ? pt.race : {};
    const cultureMap = isObj(pt.culture) ? pt.culture : {};
    const race = set([
      ...values(raceMap),
      ...(Array.isArray(pt.exceptional) ? (pt.exceptional as unknown[]) : []),
    ]);
    const culture = set(values(cultureMap));
    const owners = isObj(rules.owners) && Array.isArray(rules.owners.types) ? rules.owners.types : [];
    const typeTags = new Map<string, string>();
    for (const c of new Set(this.categories.values()))
      typeTags.set(normKey(c), REFERENCE_TYPE_CATEGORIES[c] ?? normKey(c));
    for (const o of owners)
      if (isObj(o) && typeof o.primary === 'string' && !typeTags.has(normKey(o.primary)))
        typeTags.set(normKey(o.primary), normKey(o.primary));
    const token = (m: Obj, v: string): string => {
      const hit = Object.entries(m).find(([k]) => normKey(k) === normKey(v));
      return normKey(typeof hit?.[1] === 'string' ? hit[1] : v);
    };
    const t = this.report.tags;
    const bump = (group: string, tag: string) => {
      const g = (t.groups[group] ??= {});
      g[tag] = (g[tag] ?? 0) + 1;
    };
    for (const plan of this.plans.values()) {
      if (plan.tagSource) t.source[plan.tagSource]++;
      if (plan.tags.length && !(plan.disposition === 'canon' || plan.disposition === 'index'))
        t.skippedPages++;
    }
    const w = write && this.wikiExists() ? this.svc.wiki(this.wiki).id : null;
    const out: [string, string[]][] = [];
    for (const s of this.subjects.values()) {
      if (s.event || !this.wanted(s)) continue;
      const pages = s.pages.map((id) => this.plans.get(id)!);
      const tags = new Map<string, string>();
      for (const p of pages) for (const x of p.tags) if (x.trim()) tags.set(normKey(x), x.trim());
      const species = pages.map((p) => rowOf(p.rows, 'Race / Species')?.text).filter((x): x is string => !!x);
      const cultures = pages
        .map((p) => rowOf(p.rows, 'Naming Culture')?.text)
        .filter((x): x is string => !!x);
      const free: string[] = [];
      for (const [k, tag] of tags) {
        let group: string;
        if (lifecycle.has(k)) group = 'lifecycle';
        else if (never.has(k)) group = 'placeholder';
        else if (race.has(k) || culture.has(k)) {
          const byRace = species.some((v) => token(raceMap, v) === k || normKey(v) === k);
          const byCulture = cultures.some((v) => token(cultureMap, v) === k || normKey(v) === k);
          group = byRace ? 'race' : byCulture ? 'culture' : race.has(k) ? 'race' : 'culture';
          if (!byRace && !byCulture) t.notBackedByFact.push({ subject: s.name, tag, group });
        } else if (typeTags.has(k)) {
          group = 'type';
          const ty = typeTags.get(k)!;
          if (ty !== s.type && s.type !== 'unclassified')
            t.typeDisagrees.push({ subject: s.name, tag, type: s.type });
        } else group = 'free';
        bump(group, tag);
        if (group === 'free') free.push(tag);
      }
      if (free.length) {
        t.imported += free.length;
        t.entities++;
      }
      out.push([this.entityUid(s.key), free]);
    }
    if (w === null) return;
    const db = this.svc.db;
    db.transaction(() => {
      const del = db.prepare('DELETE FROM tags WHERE wiki_id = ? AND entity_id = ?');
      const put = db.prepare('INSERT OR IGNORE INTO tags (wiki_id, entity_id, tag) VALUES (?, ?, ?)');
      for (const [uid, free] of out) {
        if (this.svc.store.versionOf('entity', uid) === null) continue;
        const id = this.svc.store.entity(uid).id;
        del.run(w, id);
        for (const tag of free) put.run(w, id, tag);
      }
    })();
  }

  private async writeWorking() {
    const w = this.svc.wiki(this.wiki).id;
    const resolve = this.resolver();
    for (const plan of this.plans.values()) {
      if (plan.disposition !== 'working') continue;
      if (this.o.only && !this.o.only.has(plan.id)) continue;
      const page = this.world.pages.get(plan.id)!;
      const docs = await this.orderDocs(
        [...page.docs.values()].filter((d) => d.type === 'page' && !isHiddenDocument(d.name)),
      );
      const converted = docs.map((d) => ({
        d,
        blocks: convertBlocks(
          isObj(d.piece) && Array.isArray(d.piece.blocks) ? (d.piece.blocks as unknown[]) : [],
          resolve,
          this.statsOf(plan),
          (u) => this.world.assets.get(u) ?? null,
          this.judgeFor(plan.id),
          this.localOf,
        ),
      }));
      const fp = sha(
        canonical({
          v: IMPORT_VERSION,
          n: plan.rawName,
          s: plan.subject,
          c: converted.map((c) => [c.d.entry.id, c.blocks.map((b) => b.content)]),
        }),
      );
      const wkey = `work:${plan.id}`;
      const dkey = `draft:${plan.id}`;
      const ws = this.svc.db
        .prepare('SELECT item_uid FROM import_keys WHERE wiki_id = ? AND key = ?')
        .get(w, wkey) as { item_uid: string } | undefined;
      const draft = this.svc.db
        .prepare('SELECT item_uid, source FROM import_keys WHERE wiki_id = ? AND key = ?')
        .get(w, dkey) as { item_uid: string; source: string } | undefined;
      this.report.working.push({
        page: plan.rawName,
        subject: plan.subject ? (this.subjects.get(plan.subject)?.name ?? null) : null,
      });
      if (draft?.source === fp) continue;
      const workstream = ws?.item_uid ?? this.svc.workstream(this.wiki, plan.display);
      if (!ws)
        this.svc.db
          .prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid) VALUES (?, ?, 'workstream', ?)",
          )
          .run(w, wkey, workstream);
      if (draft)
        this.svc.db
          .prepare("UPDATE revisions SET state = 'abandoned' WHERE uid = ? AND state = 'draft'")
          .run(draft.item_uid);
      const ops: unknown[] = [];
      const subjectUid = plan.subject ? this.entityUid(plan.subject) : null;
      let entityRef: string;
      if (subjectUid && this.svc.store.versionOf('entity', subjectUid) !== null) entityRef = subjectUid;
      else {
        const t = plan.referenceType ? typeOfReferenceType(plan.referenceType, this.categories) : null;
        ops.push({
          op: 'create_entity',
          ref: '$e',
          type: t && t in IMPORT_TYPES ? t : 'unclassified',
          name: templated(plan.display)?.subject ?? plan.display,
        });
        entityRef = '$e';
      }
      converted.forEach((c, i) => {
        const ref = `$d${i}`;
        ops.push({
          op: 'create_document',
          ref,
          entity: entityRef,
          name: `${plan.docName}${c.d.entry.name && converted.length > 1 && i > 0 ? `: ${c.d.entry.name}` : ''} (working)`,
        });
        let prev: string | null = null;
        c.blocks.forEach((b, j) => {
          const bref = `$b${i}_${j}`;
          ops.push({ op: 'insert_block', ref: bref, document: ref, after: prev, content: b.content });
          prev = bref;
        });
      });
      try {
        const rev = this.svc.openRevision(this.wiki, {
          author: IMPORTER,
          summary: `Working page “${plan.display}” (unapplied)`,
          workstream,
        });
        this.svc.addOperations(rev, ops, { validate: false });
        this.svc.db
          .prepare(
            "INSERT INTO import_keys (wiki_id, key, item_kind, item_uid, source) VALUES (?, ?, 'revision', ?, ?) ON CONFLICT (wiki_id, key) DO UPDATE SET item_uid = excluded.item_uid, source = excluded.source",
          )
          .run(w, dkey, rev, fp);
        this.report.drafts++;
      } catch (e) {
        this.report.failures.push({ subject: plan.rawName, why: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  // ----------------------------------------------------------------------------------------- rulings and retired descriptions

  /** The one entity of that name (W2a.2: none when two share it, as Shenxia's place and polity do). */
  private entityByName(name: string): string | null {
    const k = normKey(name);
    const hits = [...this.subjects.values()].filter((s) => !s.event && normKey(s.name) === k);
    return hits.length === 1 ? this.entityUid(hits[0]!.key) : null;
  }

  private writeRulings() {
    if (this.o.only) return;
    const w = this.svc.wiki(this.wiki).id;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const items: { key: string; summary: string; words: string; at: number; subject: string }[] = [];
    for (const r of this.bridge.answers(this.project.id)) {
      const a = (() => {
        try {
          return JSON.parse(String(r.answer)) as Obj;
        } catch {
          return {};
        }
      })();
      const note = str(a.note)?.trim();
      const words =
        note || [str(r.question), str(a.side) ? `Answer: ${str(a.side)}` : null].filter(Boolean).join(' — ');
      if (!words) {
        this.report.rulings.skipped.push({ item: String(r.id), why: 'an answer with no words' });
        continue;
      }
      const at = typeof a.at === 'number' ? a.at : Date.parse(str(a.at) ?? '') || Number(r.created_at);
      items.push({
        key: `ruling:report:${String(r.id)}`,
        summary: `${String(r.subject)}: ${String(r.aspect)}`,
        words,
        at,
        subject: String(r.subject),
      });
    }
    for (const d of this.bridge.decisions(this.project.id)) {
      const note = str(d.note)?.trim();
      if (!note) {
        this.report.rulings.skipped.push({
          item: String(d.item_key),
          why: `a decision (${String(d.decision)}) with no words of the owner's`,
        });
        continue;
      }
      items.push({
        key: `ruling:decision:${String(d.item_key)}`,
        summary: `${String(d.subject) || String(d.item_key)}: ${String(d.decision)}${str(d.summary) ? ` (${str(d.summary)})` : ''}`,
        words: note,
        at: Number(d.decided_at),
        subject: String(d.subject),
      });
    }
    const ops: unknown[] = [];
    const keys: [string, string][] = [];
    for (const it of items) {
      const uid = derivedUid('w', `${this.wiki}|${it.key}`).replace(/^w_/, 'ru_');
      if (this.svc.db.prepare('SELECT 1 FROM rulings WHERE uid = ?').get(uid)) continue;
      const scope = it.subject ? this.entityByName(it.subject) : null;
      ops.push({
        op: 'create_ruling',
        summary: it.summary.slice(0, 500),
        words: it.words,
        decidedOn: day(it.at),
        uid,
        ...(scope ? { scope: [scope] } : {}),
      });
      keys.push([it.key, uid]);
    }
    if (ops.length) {
      this.svc.edit(
        this.wiki,
        { author: IMPORTER, summary: `Import: ${ops.length} rulings (the owner's answers and decisions)` },
        ops,
      );
      this.report.revisions++;
      const put = this.svc.db.prepare(
        "INSERT OR IGNORE INTO import_keys (wiki_id, key, item_kind, item_uid) VALUES (?, ?, 'ruling', ?)",
      );
      for (const [k, u] of keys) put.run(w, k, u);
    }
    this.report.rulings.imported = items.length;
  }

  private writeRetired() {
    if (this.o.only) return;
    const w = this.svc.wiki(this.wiki).id;
    const put = this.svc.db.prepare(
      `INSERT INTO retired_descriptions (wiki_id, source_id, subject, entity_id, terms, aliases, replacement_term, explanation, note, active, origin, created_at)
       VALUES (@w, @id, @subject, @entity, @terms, @aliases, @replacement, @explanation, @note, @active, @origin, @at)
       ON CONFLICT (wiki_id, source_id) DO UPDATE SET subject = excluded.subject, entity_id = excluded.entity_id, terms = excluded.terms,
         aliases = excluded.aliases, replacement_term = excluded.replacement_term, explanation = excluded.explanation, note = excluded.note,
         active = excluded.active, origin = excluded.origin`,
    );
    let n = 0;
    this.svc.db.transaction(() => {
      for (const r of this.bridge.retiredDescriptions(this.project.id)) {
        const page = str(r.identity_page_id);
        const e = page ? this.pageEntity.get(page) : this.entityByName(String(r.subject));
        put.run({
          w,
          id: String(r.id),
          subject: String(r.subject),
          entity: e && this.svc.store.versionOf('entity', e) !== null ? this.svc.store.entity(e).id : null,
          terms: str(r.terms) || '[]',
          aliases: str(r.aliases) || '[]',
          replacement: str(r.replacement_term) || str(r.replacement) || null,
          explanation: str(r.explanation) || null,
          note: str(r.note) ?? '',
          active: r.active === 0 ? 0 : 1,
          origin: str(r.origin) || 'owner',
          at: Number(r.created_at),
        });
        n++;
      }
    })();
    this.report.retired = n;
  }

  // ----------------------------------------------------------------------------------------- the record

  private recordPages() {
    const w = this.svc.wiki(this.wiki).id;
    const now = Date.now();
    const put = this.svc.db.prepare(
      `INSERT INTO import_pages (wiki_id, page_id, name, disposition, reason, entity_id, fingerprint, snapshot_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (wiki_id, page_id) DO UPDATE SET name = excluded.name, disposition = excluded.disposition, reason = excluded.reason,
         entity_id = excluded.entity_id, fingerprint = excluded.fingerprint, snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at
       WHERE import_pages.fingerprint != excluded.fingerprint OR import_pages.disposition != excluded.disposition
         OR import_pages.entity_id IS NOT excluded.entity_id`,
    );
    this.svc.db.transaction(() => {
      for (const p of this.plans.values()) {
        const wk: Working = this.world.pages.get(p.id)!;
        const fp = sha(
          canonical([
            wk.name,
            wk.resourceSha,
            wk.sidebarSha,
            [...wk.docs.values()].map((d) => d.sha256).sort(),
          ]),
        );
        // W2b (part 4 item 4): a [NAV] page that plainly belongs to one subject records that subject's entity (what
        // its mentions became), so the shadow comparison can follow a collection listing it.
        const nav =
          p.disposition === 'navigation' && p.reason === NAV_REASON && this.pageEntity.size
            ? this.navSubject(p.id)
            : null;
        const e =
          p.subject && (p.disposition === 'canon' || p.disposition === 'index')
            ? this.entityUid(p.subject)
            : nav && 'entity' in nav
              ? nav.entity
              : null;
        const eid = e && this.svc.store.versionOf('entity', e) !== null ? this.svc.store.entity(e).id : null;
        put.run(w, p.id, p.rawName, p.disposition, p.reason, eid, fp, wk.sourceSnapshotId, now);
      }
      for (const [id, d] of this.world.deleted)
        put.run(
          w,
          id,
          d.name,
          'deleted',
          `deleted in LegendKeeper (snapshot ${d.snapshotId})`,
          null,
          'deleted',
          d.snapshotId,
          now,
        );
    })();
    this.collectReport();
  }

  private collectReport() {
    // One row per disposition and reason (each page under its own reason).
    const notImported = new Map<string, { disposition: string; reason: string; pages: string[] }>();
    for (const p of this.plans.values()) {
      if (['canon', 'index', 'working', 'governance'].includes(p.disposition)) continue;
      const k = `${p.disposition}\u0000${p.reason}`;
      const had = notImported.get(k) ?? { disposition: p.disposition, reason: p.reason, pages: [] };
      had.pages.push(p.rawName);
      notImported.set(k, had);
    }
    this.report.notImported = [...notImported.values()]
      .sort((a, b) => a.disposition.localeCompare(b.disposition) || a.reason.localeCompare(b.reason))
      .map((v) => ({
        disposition: v.disposition,
        reason: v.reason,
        count: v.pages.length,
        pages: v.pages.sort(),
      }));
    for (const [id, st] of this.pageStats) {
      const plan = this.plans.get(id)!;
      for (const [kind, v] of st.notImported)
        this.report.content.notImported.push({ page: plan.rawName, kind, reason: v.reason, count: v.count });
      for (const [k, n] of st.droppedMarks)
        this.report.content.droppedMarks[k] = (this.report.content.droppedMarks[k] ?? 0) + n;
      for (const [k, n] of st.flattened)
        this.report.content.flattened[k] = (this.report.content.flattened[k] ?? 0) + n;
      this.report.content.mergedCells += st.mergedCells;
      this.report.content.images += st.images;
      this.report.content.links += st.links;
      this.report.content.pageLinks += st.pageLinks;
      this.report.content.viewLinks += st.viewLinks;
      this.report.content.proseAddresses += st.proseAddresses;
      this.report.mentions.total += st.mentions;
      this.report.mentions.resolved += st.mentionsResolved;
      for (const u of st.unresolved) {
        const t = this.plans.get(u.resourceId);
        this.report.mentions.unresolved.push({
          page: plan.rawName,
          words: u.words,
          target: t ? `${t.rawName} (${t.disposition})` : `${u.resourceId} (not in the snapshot)`,
          why: !t
            ? 'target missing (not in the snapshots)'
            : t.disposition === 'navigation' && t.reason === NAV_REASON
              ? (() => {
                  const n = this.navSubject(u.resourceId);
                  return 'why' in n ? n.why : `target not imported (${t.disposition})`;
                })()
              : `target not imported (${t.disposition})`,
        });
      }
      this.report.collections.converted += st.collections.converted;
      this.report.collections.items += st.collections.items;
      for (const [k, n] of st.collections.navigation)
        this.report.collections.navigation[k] = (this.report.collections.navigation[k] ?? 0) + n;
    }
    this.report.images = {
      inDocuments: this.report.content.images,
      inSidebars: this.report.sidebarImages.length,
      library: this.world.libraryAssets,
    };
    this.report.lifeDates.other = this.bridge.otherConsistencyFacts(this.project.id);
  }

  /** W3b: a primary wiki is the canon: the import (and so the shadow sync) writes into it only when told to rebuild. */
  private refuseIfPrimary() {
    const row = this.svc.db
      .prepare<[string], { primary_since: number | null }>('SELECT primary_since FROM wikis WHERE slug = ?')
      .get(this.wiki);
    if (row?.primary_since == null) return;
    throw new WikiError(
      'WIKI_PRIMARY',
      `The wiki ${this.wiki} has been primary since ${new Date(row.primary_since).toISOString()}: it is the canon, so ` +
        'the import will not write into it. To lay LegendKeeper over it all the same, run the import with --rebuild ' +
        'and the owner’s confirmation (see docs/runbook-wiki-switch-over.md).',
      { since: row.primary_since },
    );
  }

  private wikiExists(): boolean {
    try {
      this.svc.wiki(this.wiki);
      return true;
    } catch {
      return false;
    }
  }

  private recordRun() {
    const w = this.svc.wiki(this.wiki).id;
    this.svc.db
      .prepare(
        'INSERT INTO import_runs (wiki_id, project_id, kind, base_snapshot, last_snapshot, started_at, finished_at, revisions, pages, report) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        w,
        this.project.id,
        this.report.kind,
        this.world.base.id,
        this.world.newest.id,
        Date.parse(this.report.startedAt),
        Date.now(),
        this.report.revisions,
        this.report.pages.total,
        JSON.stringify(this.report),
      );
  }

  /** The drift check: what the import would write, without writing (each subject's fingerprint against the wiki's). */
  private async compareOnly() {
    const w = (() => {
      try {
        return this.svc.wiki(this.wiki).id;
      } catch {
        return null;
      }
    })();
    for (const s of this.subjects.values()) {
      if (!this.wanted(s)) continue;
      const target = await this.targetOf(s);
      const fp = this.fingerprintOf(s, target);
      this.countContent(s, target);
      const had =
        w === null
          ? undefined
          : (this.svc.db
              .prepare('SELECT source FROM import_keys WHERE wiki_id = ? AND key = ?')
              .get(w, `subject:${s.key}`) as { source: string } | undefined);
      if (had?.source === fp) this.report.entities.unchanged++;
      else
        this.report.drift.push({
          subject: s.name,
          why: had ? 'its pages changed since the wiki was imported' : 'not in the wiki yet',
        });
    }
    this.writeLinks(false);
    this.writeTags(false);
    this.collectReport();
  }
}

/**
 * The sanity guard's thresholds as the bridge would use them (the Settings page's value, else the environment's, else
 * the default), each read by its schema field: a value out of range falls back to the default.
 */
export function guardFrom(bridge: Pick<BridgeReader, 'setting'>): GuardThresholds {
  const read = (key: string, dflt: number): number => {
    const raw = bridge.setting(key);
    const field = schemaField('tools', key);
    const text = typeof raw === 'string' ? raw : typeof raw === 'number' ? String(raw) : null;
    if (text === null || !field) return dflt;
    const r = field.safeParse(text);
    return r.success && typeof r.data === 'number' ? r.data : dflt;
  };
  return {
    minPages: read('WIKI_IMPORT_GUARD_MIN_PAGES', DEFAULT_GUARD.minPages),
    maxGovernanceShare: read('WIKI_IMPORT_MAX_GOVERNANCE_SHARE', DEFAULT_GUARD.maxGovernanceShare),
    maxDispositionShare: read('WIKI_IMPORT_MAX_DISPOSITION_SHARE', DEFAULT_GUARD.maxDispositionShare),
  };
}

/** Runs the import (see the module comment). */
export async function runImport(
  svc: WikiService,
  bridge: BridgeReader,
  source: SnapshotSource,
  o: ImportOptions = {},
): Promise<ImportReport> {
  return new Importer(svc, bridge, source, o).run();
}
