/**
 * The audit service (v2 E2, ADR 0044): runs the audits, keeps the owner's rules, and tracks findings across runs.
 *
 * A run reads the snapshots (never LegendKeeper), builds the context, runs every check, and commits the findings
 * (new, still present, gone). Runs happen after each nightly full snapshot completes, on demand from the dashboard, and
 * from the maintenance job. Findings are never fixed here: "Propose a fix" and "Re-check now" (src/audits/fixes.ts) are
 * the only two things that read LegendKeeper live, each on the owner's request.
 */
import { isHiddenDocument } from '../documents/hidden.js';
import { IdentityRulings, type IdentityRuling } from './identity-rulings.js';
import { indexTaxonomyCheck } from './checks/index-taxonomy.js';
import { mapsCheck, type MapAuditInput } from './checks/maps.js';
import { isMapPage } from '../maps/pages.js';
import { compareSiblingsNav } from '../registry/ordering.js';
import type { IndexTaxonomyAuditInput } from '../packs/indextax/service.js';
import { loggedTask } from '../maintenance/task-log.js';
import type { Db } from '../db/open.js';
import type { Chronology } from '../chronology/index.js';
import type { JobEngine, JobOrigin } from '../jobs/index.js';
import { lifecycleFrom } from '../lifecycle/settings.js';
import type { LifecycleTagRules } from '../lifecycle/tags.js';
import type { Registry } from '../registry/index.js';
import type { SnapshotService } from '../snapshots/service.js';
import { treeSettingsFrom } from '../tree/classify.js';
import type { ProjectSettings } from '../projects/settings.js';
import { auditConfigInputSchema, effectiveRules, type AuditConfig, type AuditRule } from './config.js';
import { chronologyCheck, keepRegionsCheck, lifecycleCheck } from './checks/lifecycle.js';
import { duplicateFoldersCheck, type AssetLibrary } from './checks/assets.js';
import { artLayoutCheck, auditLibraryView, characterFolders, type ArtPageText } from './checks/art-layout.js';
import type { OutfitRecord } from '../art/store.js';
import {
  governanceCheck,
  governanceSteps,
  type GovernanceAuditInput,
  type GovernanceDocument,
  type KnownNames,
} from './checks/governance.js';
import type { GovernanceAuditRules } from '../packs/types.js';
import { orderingCheck, referencesCheck, unclassifiedCheck } from './checks/references.js';
import { rulesCheck, rulesSteps, tagDefinitionOf } from './checks/rules.js';
import { factsCheck, taxonomyCheck, taxonomySteps } from './checks/taxonomy.js';
import {
  makeContext,
  pathOf,
  snapshotSource,
  type AuditContext,
  type Check,
  type IncompleteRecord,
  type NarrativeAuditInput,
  type RetagAuditHook,
} from './context.js';
import { narrativeCompare } from '../narrative/names.js';
import { AuditError } from './errors.js';
import {
  proposeFix as proposeFixVia,
  type CoreUpgrader,
  type FixResult,
  type TemplatedRenamer,
  type TerritoryCategoryCreator,
  type ProseFixer,
} from './fixes.js';
import type { NationAuditInput } from '../packs/nations/service.js';
import { nationTaxonomyCheck } from './checks/nation-taxonomy.js';
import {
  templatedNamesCheck,
  templatedNamesReport,
  type TemplatedNamesAuditInput,
} from './checks/templated-names.js';
import type { TemplatedRow } from '../packs/names/template.js';
import {
  extractResource,
  extractSidebar,
  scanDocument,
  type AuditPage,
  type DocumentInfo,
  type DocumentScan,
  type Ref,
} from './model.js';
import {
  buildModel,
  mapTabOf,
  sortMapTabs,
  sourceOf,
  type AuditModel,
  type MapTabPiece,
  type SnapshotSource,
} from './reader.js';
import { documentPieceOf } from '../snapshots/capture.js';
import { isNotFound } from '../jobs/lk-call.js';
import { LkOperationError } from '../jobs/errors.js';
import {
  CHECK_LABEL,
  MODEL_CHECKS,
  involvedPages,
  overCapReason,
  recheckSpecOf,
  recheckViewOf,
  type RecheckCheck,
  type RecheckView,
  type TreeLookup,
} from './recheck.js';
import { sidebarPiece } from '../snapshots/canonical.js';
import { classifyName } from '../tree/classify.js';
import {
  AuditStore,
  evidenceHashOf,
  fingerprintOf,
  type CommitRows,
  type FindingFilter,
  type StoredDraft,
} from './store.js';
import { consistencyCheck } from './checks/consistency.js';
import { chronologyProseCheck } from './checks/chronology-prose.js';
import { stalePageNameCheck } from './checks/stale-page-names.js';
import { retiredDescriptionCheck } from './checks/retired-descriptions.js';
import type { RetiredAuditItem, StaleNameAuditItem } from '../inconsistencies/service.js';
import type { ProseItem } from '../chronology/prose.js';
import { narrativeCheck } from './checks/narrative.js';
import { writesCheck } from './checks/writes.js';
import {
  referenceTypeCategoryOf,
  referenceTypesCheck,
  referenceTypesSteps,
} from './checks/reference-types.js';
import { runSliced, Slicer, type Steps } from '../observability/slices.js';
import type { ReferenceTypeAuditInput } from '../packs/reftypes/service.js';
import type { UnknownWriteItem } from '../jobs/reconcile.js';
import type { ConsistencyAuditItem } from './context.js';
import {
  CODES,
  type AuditRun,
  type Finding,
  type FindingDraft,
  type FindingSource,
  type RunCounts,
} from './types.js';

/** v3 F7.1 (ADR 0072): the pages whose blocks the `core_compact_wording` check reads (a Core and an Art page). */
const CORE_OR_ART_PAGE = /\s-\sCharacter (Core|Art)\s*$/i;

/** The checks, in the order the dashboard lists their categories. */
/**
 * The checks, in order. R4 B12 (A8-01): a long one also comes as `steps` (a generator yielding once a page or so),
 * which the run drives in slices (src/observability/slices.ts), giving the event loop a turn every few milliseconds;
 * `run` is the same check run through without a turn (the tests, a re-check).
 */
export const CHECKS: readonly {
  readonly id: string;
  readonly run: Check;
  readonly steps?: (ctx: AuditContext) => Steps<FindingDraft[]>;
}[] = [
  { id: 'rules', run: rulesCheck, steps: rulesSteps },
  { id: 'references', run: referencesCheck },
  { id: 'unclassified', run: unclassifiedCheck },
  { id: 'ordering', run: orderingCheck },
  { id: 'taxonomy', run: taxonomyCheck, steps: taxonomySteps },
  // v3 F6a (ADR 0076): the Reference Type vocabulary (category taxonomy; the noncanonical fix is the owner's mapping).
  { id: 'reference-types', run: referenceTypesCheck, steps: referenceTypesSteps },
  // v3 F6b (ADR 0079): approved index classifications not yet carried out (index_prefix, index_tags).
  { id: 'index-taxonomy', run: indexTaxonomyCheck },
  // v3 F6c (ADR 0080): territories, nations and their subindexes (each of the three switchable per project).
  { id: 'nation-taxonomy', run: nationTaxonomyCheck },
  // v3 F6d (ADR 0082): templated source names (switchable per project; the report is built once per run).
  { id: 'templated-names', run: templatedNamesCheck },
  { id: 'facts', run: factsCheck },
  { id: 'lifecycle', run: lifecycleCheck },
  { id: 'keep-regions', run: keepRegionsCheck },
  { id: 'chronology', run: chronologyCheck },
  { id: 'assets', run: duplicateFoldersCheck },
  // v3 F7 (ADR 0070, G7): the art layout (read-only; every fix a proposal).
  { id: 'art-layout', run: artLayoutCheck },
  // v3 F4a (ADR 0063): the governance documents against the bridge (report only).
  { id: 'governance', run: governanceCheck, steps: governanceSteps },
  // v3 F4b (ADR 0064): dates and identity facts restated differently on Authoritative pages (Contradictory only).
  { id: 'consistency', run: consistencyCheck },
  // v3 F4c (ADR 0065): Narratives' layout, numbering, plans and chapters, datelines (report only; mechanical fixes).
  { id: 'narrative', run: narrativeCheck },
  // v3 F5a (ADR 0067, H10): the bridge's own writes whose outcome is still unknown (report only).
  { id: 'writes', run: writesCheck },
  // v3 F14 (ADR 0084): dates and KCYs in Main CANON prose, against the calendar engine and the migration map.
  { id: 'chronology-prose', run: chronologyProseCheck },
  // I1 (ADR 0094): retired descriptions (computed by the inconsistencies service from the full-text index).
  { id: 'retired-descriptions', run: retiredDescriptionCheck },
  // I1.4 (ADR 0103, part 6): citations of a page by a title it no longer has (the inconsistencies service's, free).
  { id: 'stale-page-names', run: stalePageNameCheck },
  // M1 (ADR 0093): map pages and their tabs (report only).
  { id: 'maps', run: mapsCheck },
];

/**
 * v3 F4a (ADR 0063): what the governance check needs of the bridge for one project: the drift rules of the pack that
 * governs it, the pages its governance sources sit on in this project (the governance root, whose tabs are read from the
 * snapshots), and the names the bridge knows.
 */
export interface GovernanceAuditHook {
  readonly rules: GovernanceAuditRules;
  readonly packName: string;
  readonly roots: readonly string[];
  readonly known: KnownNames;
}

export interface AuditDeps {
  /** P1 (ADR 0095): whether background work may run for the project (a sandbox project is never audited). Absent: yes. */
  readonly runsFor?: (projectId: string) => boolean;
  readonly hidden?: (name: unknown) => boolean;
  readonly hidesDocument?: (projectId: string, pageId: string, documentId: string) => boolean;
  readonly db: Db;
  readonly snapshots: SnapshotService;
  readonly registry: Pick<Registry, 'forProject'>;
  readonly chronology: Pick<Chronology, 'config' | 'readiness' | 'store' | 'proposeFix'> &
    Partial<Pick<Chronology, 'check'>>;
  readonly tree: {
    readonly queries: {
      tombstone(projectId: string, id: string): { observedAt: number; reason: string } | null;
      /** v3 F7 (G7): a character's repository index by its name, and the pages under it (their blocks are kept). */
      findByDisplayName?(
        projectId: string,
        name: string,
      ): { data: readonly { node: { id: string; kind: string } }[] };
      subtree?(projectId: string, id: string): { data: { entries: readonly { node: { id: string } }[] } };
      /** A1 (ADR 0101): where a page sits, for the findings API's re-check estimate (absent: its own page only). */
      node?(projectId: string, id: string): { data: { readonly parentId: string | null } | null };
      children?(projectId: string, id: string): { data: readonly { readonly id: string }[] };
    };
  };
  readonly engine: Pick<JobEngine, 'internalRead' | 'submit' | 'queries' | 'wait'>;
  readonly projectSettings: (projectId: string) => Readonly<ProjectSettings>;
  readonly audit: (
    actor: string,
    action: string,
    target: string | null,
    before?: unknown,
    after?: unknown,
  ) => void;
  readonly now: () => number;
  readonly log?: {
    warn(obj: Record<string, unknown>, msg: string): void;
    info?(obj: Record<string, unknown>, msg: string): void;
  };
  /** v3 F2: the asset library from the bridge's asset tree (null when it is not built), for duplicate folders. */
  readonly assetLibrary?: (projectId: string) => AssetLibrary | null;
  /** v3 F7 (ADR 0070, G7): a character folder's outfit record, for the art layout check. */
  readonly outfits?: { forCharacter(projectId: string, characterFolderId: string): readonly OutfitRecord[] };
  /** v3 F3d (ADR 0053): a project's lifecycle tag rules (`Packs.lifecycleRules`); absent: the defaults. */
  readonly lifecycleTags?: (projectId: string) => LifecycleTagRules;
  /** v3 F3f (ADR 0060): the retag engine's hook for a project (null: its approved pack has no retag rules). */
  readonly retag?: (projectId: string) => RetagAuditHook | null;
  /** v3 F4a (ADR 0063): the governance check's hook for a project (null: no pack's drift rules govern it). */
  readonly governance?: (projectId: string) => GovernanceAuditHook | null;
  /**
   * v3 F4b (ADR 0064): the consistency check's Contradictory findings for a project (null: the consistency rules do not
   * apply here). Free: the consistency service's facts index over the same snapshots.
   */
  readonly consistency?: (projectId: string) => Promise<readonly ConsistencyAuditItem[] | null>;
  /**
   * v3 F14 (ADR 0084): the chronology prose check of a project (the prose service's run: its findings and its coverage
   * summary), or null when it does not apply. Free: the full-text index and the stored migration map.
   */
  readonly commitWithUndated?: (project: string, runId: string, rows: CommitRows) => Promise<RunCounts>;
  readonly chronologyProse?: (
    projectId: string,
  ) => Promise<{ readonly items: readonly ProseItem[]; readonly summary: string } | null>;
  /** I1 (ADR 0094): the retired-description findings of a project (null: none declared, or not available). Free. */
  readonly retiredDescriptions?: (projectId: string) => Promise<readonly RetiredAuditItem[] | null>;
  /** I1.4 (ADR 0103, part 6): the stale title citations of a project (null: not available). Free. */
  readonly stalePageNames?: (projectId: string) => Promise<readonly StaleNameAuditItem[] | null>;
  /**
   * I1.2 (ADR 0097): the canon scans that ride the audit (the legacy era dates, then the current-canon clean-up's
   * detection). Free: the index, the calendar and the patterns. Their findings live on their own panes.
   */
  readonly canonScans?: (projectId: string) => Promise<void>;
  /** v3 F5a (ADR 0067, H10): the writes whose outcome the reconciler could not settle (the `writes` category). */
  readonly unknownWrites?: (projectId: string) => readonly UnknownWriteItem[];
  /**
   * v3 F4c (ADR 0065): the narrative rules of the project's approved pack and the chronology's calendar (null: no
   * narrative audit; Narratives is then ordinary content).
   */
  readonly narrative?: (projectId: string) => NarrativeAuditInput | null;
  /** v3 F6a (ADR 0076): the Reference Type vocabulary and the owner's decisions for a project (null: none approved). */
  readonly referenceTypes?: (projectId: string) => ReferenceTypeAuditInput | null;
  /** M1 (ADR 0093): the approved pack's map-page rules and the chronology's calendar (null: no map pages). */
  readonly maps?: (projectId: string) => MapAuditInput | null;
  /** v3 F6b (ADR 0079): the approved index taxonomy and rows. */
  readonly indexTaxonomy?: (projectId: string) => IndexTaxonomyAuditInput | null;
  /** v3 F6c (ADR 0080): territories, nations and their subindexes (the three checks). */
  readonly nationTaxonomy?: (projectId: string) => Promise<NationAuditInput | null>;
  /** v3 F6c: a nation subindex decision as it stands now, for the rename fix (null: undone). */
  readonly nationSubindexDecision?: (
    projectId: string,
    pageId: string,
  ) => { readonly id: string; readonly action: string; readonly role: string | null } | null;
  /** R4 A1-14: the owner's Index Classification decision as it stands now, for the index fixes (null: none). */
  readonly indexClassification?: (
    projectId: string,
    pageId: string,
  ) => { readonly role: string; readonly subject: string | null } | null;
  /** v3 F6a: a decision as it stands now, for the `reference_type` fix (null: undone). */
  readonly referenceTypeDecision?: (
    projectId: string,
    id: string,
  ) => { readonly action: string; readonly target: string | null; readonly conflict: string | null } | null;
  /**
   * v3 F6d (ADR 0082): templated source names' input for a project (null: the approved pack carries none). The pages
   * under a character's repository index are added by the run.
   */
  readonly templatedNames?: (projectId: string) => Omit<TemplatedNamesAuditInput, 'characterPages'> | null;
  /** v3 F6d: where each run's Templated Names report goes (the Templated Names page reads it). */
  readonly templatedNamesSink?: (
    projectId: string,
    meta: {
      readonly runId: string;
      readonly snapshotId: string;
      readonly takenAt: number;
      readonly excluded: Readonly<Record<string, number>>;
    },
    rows: readonly TemplatedRow[],
  ) => void;
  /** A1 (ADR 0101): AUDIT_RECHECK_MAX_PAGES, read on each use (absent: 25). */
  readonly recheckMaxPages?: () => number;
  /**
   * A1: the pages the bridge itself wrote since `since` (ms), newest first, from its write journal: "Run this check now"
   * reads them live (at most AUDIT_RECHECK_MAX_PAGES) over the snapshot.
   */
  readonly recentlyChanged?: (projectId: string, since: number) => readonly string[];
  /** A1: the undated-events scan run again (it commits its own category), for "Run this check now". */
  readonly undatedScan?: (projectId: string) => Promise<unknown>;
  /** Test seam: a snapshot source other than the service's own. */
  readonly source?: (projectId: string) => SnapshotSource;
}

/** I1.3 (ADR 0102, part 7): the most listing reads "Run this check now" makes to find the pages updated since. */
export const RECHECK_LIST_PAGES = 30;

export interface AuditOutcome {
  readonly runId: string;
  readonly state: AuditRun['state'];
  readonly summary: string;
  readonly changed: boolean;
  readonly skipped?: boolean;
}

/** A1 (ADR 0101): the default of AUDIT_RECHECK_MAX_PAGES. */
export const DEFAULT_RECHECK_MAX_PAGES = 25;

/** What a re-check did (the dashboard shows `message`). */
export interface RecheckResult {
  /** `started`: the chronology check runs in the background, and the finding is updated when it ends. */
  readonly status: 'still_present' | 'gone' | 'started';
  readonly mode: 'pages' | 'check';
  readonly finding: Finding | null;
  /** Requests made to LegendKeeper. */
  readonly reads: number;
  /** Pages read live. */
  readonly pages: number;
  /** The check that ran, as the owner reads it. */
  readonly check: string;
  readonly message: string;
}

/** A re-check's model as it is being read live. */
interface LiveState {
  readonly pages: Map<string, AuditPage>;
  readonly blocks: Map<string, readonly unknown[]>;
  readonly maps: Map<string, readonly MapTabPiece[]>;
  readonly deleted: Map<
    string,
    { readonly takenAt: number; readonly snapshotId: string; readonly name: string }
  >;
  /** Pages read live so far. */
  readonly read: Set<string>;
  reads: number;
}

/** What a re-check starts from. */
interface RecheckPrep {
  readonly model: AuditModel;
  readonly settings: Readonly<ProjectSettings>;
  readonly cfg: AuditConfig;
  readonly types: ReturnType<ReturnType<Registry['forProject']>['store']['listTypes']>;
  readonly treeSettings: ReturnType<typeof treeSettingsFrom>;
  readonly governance: GovernanceAuditHook | null;
  readonly characterPages: Set<string>;
  readonly mapsIn: MapAuditInput | null;
  readonly keepBlocks: (p: { readonly id: string; readonly name: string }) => boolean;
  readonly keepMaps: ((p: { name: string; referenceType: string | null }) => boolean) | null;
}

/** A LegendKeeper 404, as the engine's internal read throws it. */
const notFound = (e: unknown): boolean =>
  isNotFound(e) || (e instanceof LkOperationError && isNotFound(e.lk));

/** A page's children in the model, by id. */
function childrenIn(pages: ReadonlyMap<string, AuditPage>, id: string): string[] {
  const out: string[] = [];
  for (const p of pages.values()) if (p.parentId === id) out.push(p.id);
  return out;
}

export class Audits {
  readonly store: AuditStore;
  private readonly running = new Set<string>();
  private readonly background = new Set<Promise<void>>();

  /** R4 B8: the owner's "Keeps its own identity" rulings (owner_identity_copy_drift). */
  readonly identityRulings: IdentityRulings;
  constructor(readonly d: AuditDeps) {
    this.store = new AuditStore(d.db, d.now, d.hidesDocument);
    this.identityRulings = new IdentityRulings(d.db, d.now);
  }

  /** v3 F7.1 (ADR 0072): the `core_upgrade` fix's planner, set by the runtime once the tool layer exists. */
  private coreUpgrader: CoreUpgrader | null = null;
  setCoreUpgrader(u: CoreUpgrader | null): void {
    this.coreUpgrader = u;
  }

  /** v3 F6d (ADR 0082): the `templated_name` fix's renamer (the rename engine's page mode), set by the runtime. */
  private templatedRenamer: TemplatedRenamer | null = null;
  setTemplatedRenamer(r: TemplatedRenamer | null): void {
    this.templatedRenamer = r;
  }

  /** v3 F6c (ADR 0080): the `territory_category` fix's creator (create_index's role form), set by the runtime. */
  private territoryCreator: TerritoryCategoryCreator | null = null;
  setTerritoryCategoryCreator(c: TerritoryCategoryCreator | null): void {
    this.territoryCreator = c;
  }

  /** v3 F14 (ADR 0084): the `chronology_prose` fix (planProseFix), set by the runtime once the tool layer exists. */
  private proseFixer: ProseFixer | null = null;
  setProseFixer(f: ProseFixer | null): void {
    this.proseFixer = f;
  }

  /** Closes a run a restart interrupted. */
  start(): void {
    this.store.closeStaleRuns();
  }

  // ============================================================================================ config

  config(
    projectId: string,
  ): AuditConfig & { readonly effectiveRules: AuditRule[]; readonly seeded: boolean } {
    const cfg = this.store.config(projectId);
    const types = this.d.registry.forProject(projectId).store.listTypes();
    return { ...cfg, effectiveRules: effectiveRules(cfg, types), seeded: cfg.rules === null };
  }

  /** The owner's edit of the rules, the tag source or the settings. Audited. */
  setConfig(actor: string, projectId: string, input: unknown): ReturnType<Audits['config']> {
    const parsed = auditConfigInputSchema.safeParse(input ?? {});
    if (!parsed.success)
      throw new AuditError(
        'INVALID_INPUT',
        parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '),
      );
    const { before, after } = this.store.setConfig(projectId, parsed.data, actor);
    this.d.audit(actor, 'audits.set_config', projectId, summaryOf(before), summaryOf(after));
    return this.config(projectId);
  }

  // ============================================================================================ acknowledging

  acknowledge(actor: string, projectId: string, findingId: number, reason: string): Finding {
    const why = reason.trim();
    if (why === '') throw new AuditError('REASON_REQUIRED', 'An acknowledgement needs a reason.');
    const f = this.store.acknowledge(projectId, findingId, why.slice(0, 1000), actor);
    if (!f) throw new AuditError('NOT_FOUND', `No finding ${findingId}.`);
    this.d.audit(actor, 'audits.acknowledge', projectId, null, {
      finding: findingId,
      code: f.code,
      page: f.pageName,
      reason: why.slice(0, 200),
    });
    return f;
  }

  /**
   * "Acknowledge all shown": every open, unacknowledged finding the filter matches (not just the page the owner is on),
   * with one reason, in one transaction. `expected` is the count the owner confirmed: if the filter matches another
   * number now (a run finished meanwhile), nothing is acknowledged and the owner confirms again. Audited as one entry.
   */
  acknowledgeShown(
    actor: string,
    projectId: string,
    filter: Omit<FindingFilter, 'acknowledged' | 'state' | 'limit' | 'offset'>,
    reason: string,
    expected: number,
  ): { readonly acknowledged: number } {
    const why = reason.trim();
    if (why === '') throw new AuditError('REASON_REQUIRED', 'An acknowledgement needs a reason.');
    const f: FindingFilter = { ...filter, acknowledged: 'hide', state: 'open' };
    const ids: number[] = [];
    for (let offset = 0; ; offset += 1000) {
      const page = this.store.list(projectId, { ...f, limit: 1000, offset });
      ids.push(...page.findings.map((x) => x.id));
      if (page.findings.length < 1000 || ids.length >= page.total) break;
    }
    if (ids.length !== expected)
      throw new AuditError(
        'COUNT_CHANGED',
        `${ids.length} findings match now, not the ${expected} you confirmed: nothing was acknowledged. Review the list and confirm again.`,
        { count: ids.length, expected },
      );
    const n = this.store.acknowledgeMany(projectId, ids, why.slice(0, 1000), actor);
    this.d.audit(actor, 'audits.acknowledge_shown', projectId, null, {
      count: n,
      filter: { ...filter },
      reason: why.slice(0, 200),
    });
    return { acknowledged: n };
  }

  unacknowledge(actor: string, projectId: string, findingId: number): Finding {
    const f = this.store.unacknowledge(projectId, findingId);
    if (!f) throw new AuditError('NOT_FOUND', `No finding ${findingId}.`);
    this.d.audit(actor, 'audits.unacknowledge', projectId, { finding: findingId, code: f.code }, null);
    return f;
  }

  /**
   * v3 F4a (ADR 0063): the owner allows the skill a `governance_external_name` finding names (a real skill used
   * elsewhere): the name joins the audit settings' allowed names, the governance check never reports it again, and its
   * open findings go now. Audited (`audits.allow_name`). Withdrawn by removing it from the allowed names in the audit
   * settings.
   */
  allowName(
    actor: string,
    projectId: string,
    findingId: number,
  ): { readonly finding: Finding | null; readonly name: string; readonly allowed: readonly string[] } {
    const f = this.store.get(projectId, findingId);
    if (!f) throw new AuditError('NOT_FOUND', `No finding ${findingId}.`);
    if (f.code !== 'governance_external_name')
      throw new AuditError(
        'NOT_ALLOWABLE',
        'Only an external skill name (governance_external_name) can be allowed; acknowledge any other finding instead.',
      );
    const name = typeof f.evidence.name === 'string' ? f.evidence.name.trim() : '';
    if (name === '') throw new AuditError('NOT_ALLOWABLE', 'This finding names no skill.');
    const had = this.store.config(projectId).settings.governanceAllowedNames;
    const known = had.some((n) => n.toLowerCase() === name.toLowerCase());
    const allowed = known ? had : [...had, name];
    if (!known)
      this.store.setConfig(projectId, { settings: { governanceAllowedNames: [...allowed] } }, actor);
    const runId = `allow:${this.d.now()}`;
    for (const x of this.store.list(projectId, {
      code: ['governance_external_name'],
      acknowledged: 'include',
      limit: 1000,
    }).findings)
      if (typeof x.evidence.name === 'string' && x.evidence.name.toLowerCase() === name.toLowerCase())
        this.store.markGone(projectId, x.id, runId);
    this.d.audit(actor, 'audits.allow_name', projectId, known ? { name } : null, {
      finding: findingId,
      name,
      allowed: allowed.length,
    });
    return { finding: this.store.get(projectId, findingId), name, allowed };
  }

  /**
   * R4 B8: "Keeps its own identity" on an `owner_identity_copy_drift` finding: the page differs from its identity page on
   * purpose (Mehrana al-Khalid's two incarnations). The finding goes now, and the check is silent for the page while both
   * pages' copyable identity rows are as the finding saw them (its `state`); once either changes, it reports the page
   * again. Owner only; a reason is required. Audited `audits.keep_identity`. Changes nothing in LegendKeeper.
   */
  keepIdentity(
    actor: string,
    projectId: string,
    findingId: number,
    reason: string,
  ): { readonly finding: Finding | null; readonly ruling: IdentityRuling } {
    if (actor !== 'owner')
      throw new AuditError('NOT_OWNER', 'Only the owner rules that a page keeps its own identity.');
    const why = reason.trim();
    if (why === '') throw new AuditError('REASON_REQUIRED', '“Keeps its own identity” needs a reason.');
    const f = this.store.get(projectId, findingId);
    if (!f) throw new AuditError('NOT_FOUND', `No finding ${findingId}.`);
    const ev = f.evidence as { state?: unknown; identity?: { id?: unknown } };
    if (f.code !== 'owner_identity_copy_drift' || !f.pageId || typeof ev.state !== 'string')
      throw new AuditError(
        'NOT_KEEPABLE',
        'Only a page whose identity copies differ from its identity page (owner_identity_copy_drift, from an audit since R4) can keep its own identity; acknowledge any other finding instead.',
      );
    const ruling = this.identityRulings.keep(projectId, actor, {
      pageId: f.pageId,
      pageName: f.pageName ?? f.pageId,
      identityId: typeof ev.identity?.id === 'string' ? ev.identity.id : '',
      stateHash: ev.state,
      reason: why,
    });
    this.store.markGone(projectId, findingId, `keep-identity:${this.d.now()}`);
    this.d.audit(actor, 'audits.keep_identity', projectId, null, {
      finding: findingId,
      page: { id: f.pageId, name: f.pageName },
      reason: why.slice(0, 200),
    });
    return { finding: this.store.get(projectId, findingId), ruling };
  }

  // ============================================================================================ reading

  list(projectId: string, f: FindingFilter = {}) {
    return this.store.list(projectId, f);
  }

  // ============================================================================================ running

  /** After a full snapshot completes (the snapshot service's hook): an audit of it, in the background. */
  afterFullSnapshot(projectId: string): void {
    // CR-2026-11-R3 (R3-65): background work: its start and finish in the log, with the memory.
    const log = this.d.log;
    const p = loggedTask(
      log?.info ? { info: (obj, msg) => log.info!(obj, msg) } : undefined,
      'audit after the full snapshot',
      { project: projectId },
      () => this.run(projectId, 'snapshot'),
    )
      .catch((e: unknown) =>
        this.d.log?.warn({ err: e, projectId }, 'the audit after the full snapshot failed'),
      )
      .then(() => undefined)
      .finally(() => this.background.delete(p));
    this.background.add(p);
  }

  /**
   * v3 F7 (ADR 0070, G7): the pages whose blocks the art layout check reads: every page under each character's
   * repository index (an index named as a character folder of the asset library), the index included.
   */
  private async characterPageIds(projectId: string, slicer: Slicer = new Slicer()): Promise<Set<string>> {
    const out = new Set<string>();
    const q = this.d.tree.queries;
    let lib: AssetLibrary | null;
    try {
      lib = this.d.assetLibrary?.(projectId) ?? null;
    } catch {
      lib = null;
    }
    if (!lib || !q.findByDisplayName || !q.subtree) return out;
    const view = auditLibraryView(lib);
    for (const id of characterFolders(lib, view)) {
      // R4 B12: a character folder at a time (one tree query each), with a turn every slice.
      if (slicer.due()) await slicer.turn();
      const name = view.folder(id)?.name;
      if (!name) continue;
      for (const m of q.findByDisplayName(projectId, name).data) {
        if (m.node.kind !== 'index') continue;
        out.add(m.node.id);
        for (const e of q.subtree(projectId, m.node.id).data.entries) out.add(e.node.id);
      }
    }
    return out;
  }

  /** v3 F9 (ADR 0074, B5): whether an audit of the project is running now. */
  isRunning(projectId: string): boolean {
    return this.running.has(projectId);
  }

  /** Waits for the audits started after full snapshots (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.background.size > 0) await Promise.allSettled([...this.background]);
  }

  /** One audit run. Reads the snapshot store and the bridge's own database; never LegendKeeper. */
  async run(projectId: string, trigger: 'snapshot' | 'manual' | 'schedule'): Promise<AuditOutcome> {
    if (this.d.runsFor?.(projectId) === false)
      return {
        runId: '',
        state: 'skipped',
        summary: 'Skipped: this is a sandbox project, kept in the background, so it is never audited.',
        changed: false,
        skipped: true,
      };
    if (this.running.has(projectId))
      return {
        runId: this.store.runningRun(projectId)?.id ?? '',
        state: 'skipped',
        summary: 'Skipped: an audit of this project is already running.',
        changed: false,
        skipped: true,
      };
    this.running.add(projectId);
    const run = this.store.startRun(projectId, trigger);
    // R4 B12 (A8-01): the run gives the event loop a turn every slice, between its phases and inside the long ones, so a
    // request made during an audit waits a slice at most, not a phase.
    const slicer = new Slicer();
    try {
      const startedAt = run.startedAt;
      const settings = this.d.projectSettings(projectId);
      const cfg = this.store.config(projectId);
      const registry = this.d.registry.forProject(projectId).store;
      const types = registry.listTypes();
      const treeSettings = treeSettingsFrom(settings);
      const source = this.d.source ? this.d.source(projectId) : sourceOf(this.d.snapshots);
      // v3 F4a (ADR 0063): the governance root's tabs are kept whole for the governance check (only those pages).
      const governance = this.governanceHook(projectId);
      await slicer.turn();
      const characterPages = await this.characterPageIds(projectId, slicer);
      await slicer.turn();
      const mapsIn = this.mapsInput(projectId);
      const built = await buildModel(source, projectId, {
        // M1 (ADR 0093): the map pages' map documents (their images and features) for the map check.
        ...(mapsIn
          ? {
              keepMapsWhere: (p: { name: string; referenceType: string | null }) =>
                isMapPage(mapsIn.rules, {
                  displayName: classifyName(p.name).displayName,
                  referenceType: p.referenceType,
                }),
            }
          : {}),
        hidden: this.d.hidden ?? isHiddenDocument,
        propertiesName: treeSettings.propertiesName,
        tagSource: cfg.tagSource,
        ...(governance ? { keepBlocksOf: new Set(governance.roots) } : {}),
        // v3 F7 (G7): every page under each character's repository index, whose lines may name asset folders.
        keepBlocksWhere: (p) => characterPages.has(p.id) || CORE_OR_ART_PAGE.test(p.name),
      });
      if (!built.ok) {
        const summary =
          'Skipped: there is no complete full snapshot to audit yet (the first nightly snapshot makes one).';
        this.store.finishRun(run.id, { state: 'skipped', summary });
        return { runId: run.id, state: 'skipped', summary, changed: false, skipped: true };
      }
      const model = built.model;
      await slicer.turn();
      const governanceIn = governance ? governanceInput(governance, model, cfg) : null;
      await slicer.turn();
      const consistency = await this.consistencyItems(projectId);
      await slicer.turn();
      const nations = await this.nationTaxonomyInput(projectId);
      await slicer.turn();
      const templated = this.templatedNamesInput(projectId, characterPages);
      await slicer.turn();
      const prose = await this.proseItems(projectId);
      await slicer.turn();
      const retired = await this.retiredItems(projectId);
      await slicer.turn();
      const staleNames = await this.staleNameItems(projectId);
      await slicer.turn();
      await this.runCanonScans(projectId);
      await slicer.turn();
      const ctxBase = this.context(
        projectId,
        model,
        cfg,
        types,
        treeSettings,
        settings,
        governanceIn,
        consistency,
        nations,
        templated,
      );
      const ctx0: AuditContext = prose ? { ...ctxBase, chronologyProse: prose.items } : ctxBase;
      const ctx1: AuditContext = retired ? { ...ctx0, retiredDescriptions: retired } : ctx0;
      const ctx2: AuditContext = staleNames ? { ...ctx1, stalePageNames: staleNames } : ctx1;
      const ctx: AuditContext = mapsIn ? { ...ctx2, maps: mapsIn } : ctx2;
      const drafts: FindingDraft[] = [];
      for (const c of CHECKS) {
        // v3 F6a.1 (ADR 0076 amendment 1): the run yields to the event loop between the checks; R4 B12 (A8-01): and
        // inside a long one, which comes as steps, every slice.
        await slicer.turn();
        try {
          drafts.push(...(c.steps ? await runSliced(c.steps(ctx), slicer) : c.run(ctx)));
        } catch (e) {
          throw new AuditError(
            'CHECK_FAILED',
            `The ${c.id} check failed: ${e instanceof Error ? e.message : String(e)}. Nothing was committed; the earlier findings stand.`,
          );
        }
      }
      const ageMs = Math.max(0, startedAt - model.base.takenAt);
      const stale = ageMs > cfg.settings.maxSnapshotAgeHours * 3_600_000;
      if (stale)
        drafts.push({
          code: 'stale_snapshot',
          message: `The newest complete full snapshot is ${Math.round(ageMs / 3_600_000)} hours old (the audit allows ${cfg.settings.maxSnapshotAgeHours}); everything below is as of then, plus ${model.changes.length} later change snapshot${model.changes.length === 1 ? '' : 's'}. Edits made in the LegendKeeper app since are not seen until the next full snapshot.`,
          evidence: {
            snapshot: model.base.id,
            takenAt: new Date(model.base.takenAt).toISOString(),
            maxHours: cfg.settings.maxSnapshotAgeHours,
          },
          sourceKind: 'bridge',
        });
      await slicer.turn();
      const stored: StoredDraft[] = [];
      for (const d of drafts) {
        if (slicer.due()) await slicer.turn();
        stored.push(this.stored(ctx, d));
      }
      // R4 B12 (A8-01): each finding's row (its serialised evidence and hash) is made in slices before the commit, whose
      // transaction then only writes (a transaction is never split by a turn: it stays all or nothing).
      const rows = await runSliced(this.store.commitRows(projectId, run.id, stored), slicer);
      await slicer.turn();
      const counts = this.d.commitWithUndated
        ? await this.d.commitWithUndated(projectId, run.id, rows)
        : this.store.commitPrepared(projectId, run.id, rows);
      await slicer.turn();
      // v3 F6d (ADR 0082): the Templated Names report the run worked out (once, memoised), for the dashboard.
      const names = this.d.templatedNamesSink ? templatedNamesReport(ctx) : null;
      if (names)
        try {
          this.d.templatedNamesSink!(
            projectId,
            {
              runId: run.id,
              snapshotId: model.newest.id,
              takenAt: model.newest.takenAt,
              excluded: names.excluded,
            },
            names.rows,
          );
        } catch (e) {
          this.d.log?.warn({ err: e, projectId }, 'the Templated Names report could not be stored');
        }
      const summary =
        `${counts.open} open finding${counts.open === 1 ? '' : 's'} (${counts.new} new, ${counts.still} still present, ${counts.gone} gone` +
        `${counts.acknowledged > 0 ? `, ${counts.acknowledged} acknowledged` : ''}) across ${model.pages.size} pages, from ${model.base.id}` +
        `${model.changes.length > 0 ? ` plus ${model.changes.length} change snapshot${model.changes.length === 1 ? '' : 's'}` : ''}` +
        `, ${Math.round(ageMs / 60_000)} minutes old${stale ? ' (stale)' : ''}.` +
        // v3 F14 (ADR 0084, D5): the prose check's coverage, never "clean" without it.
        (prose ? ` Chronology prose: ${prose.summary}` : '');
      this.store.finishRun(run.id, {
        state: 'succeeded',
        snapshotId: model.base.id,
        snapshotTakenAt: model.base.takenAt,
        snapshotAgeMs: ageMs,
        changeSnapshots: model.changes.length,
        newestSnapshotId: model.newest.id,
        stale,
        pages: model.pages.size,
        counts,
        summary,
      });
      return { runId: run.id, state: 'succeeded', summary, changed: counts.new > 0 || counts.gone > 0 };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.store.finishRun(run.id, { state: 'failed', summary: 'The audit stopped.', error });
      throw e;
    } finally {
      this.running.delete(projectId);
    }
  }

  // ============================================================================================ propose a fix

  /**
   * "Propose a fix" for one finding: re-reads its target live (P1), then creates an ordinary proposal through the
   * machinery of an existing tool, with every guard. Nothing is applied; the owner approves it. Audited. v3 F12 (ADR
   * 0081): the owner's own "Apply fix" (`origin.ownerConfirmed`, confirmed in its dialog) runs it at once as one job.
   */
  async proposeFix(
    actor: string,
    projectId: string,
    findingId: number,
    opts: {
      readonly confirmShapeChange?: boolean;
      /** v3 F2.1: "Use this event" on a refused, ambiguous sync fix. */
      readonly eventId?: string;
      /** v3 F2.1: "Make a new event" on a refused, ambiguous sync fix. */
      readonly createNew?: boolean;
      /** v3 F2.1: "Pair with this row" on an event in a tie: which candidate row. */
      readonly rowId?: string;
      /**
       * v3 F3c (ADR 0054): an agent's `arkona_appraisal_fix` handing sibling order or tags over to this fix: the
       * proposal is the agent's own. Absent: the owner's, from the dashboard.
       */
      readonly origin?: JobOrigin;
      /**
       * v3 F5b (ADR 0068): the automation engine plans the fix through these instead of the engine's own (its reads at
       * P3, and the planned job captured rather than submitted, so the engine can apply it or gather it into one
       * proposal). Bridge code only.
       */
      readonly engine?: {
        internalRead(
          projectId: string,
          op: string,
          params: Record<string, unknown>,
          o: object,
        ): Promise<unknown>;
        submit(req: Record<string, unknown>): Promise<Record<string, unknown>>;
      };
      /** v3 F7.1 (ADR 0072): the automation's Apply of a code allowing it: submitted as a job (guards judging it). */
      readonly direct?: boolean;
      /** v3 F14 (ADR 0084): a prose fix covers only the page's findings of these codes (the automation's, per code). */
      readonly codes?: readonly string[];
    } = {},
  ): Promise<FixResult> {
    const f = this.store.get(projectId, findingId);
    if (!f) throw new AuditError('NOT_FOUND', `No finding ${findingId}.`);
    if (!f.fix)
      throw new AuditError('NO_FIX', 'This finding offers no fix: only the owner can decide what is right.');
    if (f.state !== 'open') throw new AuditError('FINDING_GONE', 'This finding is no longer present.');
    let r: FixResult;
    if (
      f.fix.kind === 'chronology_sync' ||
      f.fix.kind === 'chronology_count' ||
      f.fix.kind === 'chronology_orphan' ||
      f.fix.kind === 'chronology_pair' ||
      f.fix.kind === 'chronology_kcy' ||
      f.fix.kind === 'chronology_style' ||
      f.fix.kind === 'chronology_uri' ||
      f.fix.kind === 'chronology_order' ||
      f.fix.kind === 'chronology_part' ||
      f.fix.kind === 'chronology_label' ||
      f.fix.kind === 'chronology_tabs'
    ) {
      const kind = f.fix.kind;
      if (kind === 'chronology_pair') {
        const rows = Array.isArray(f.fix.args.candidates)
          ? (f.fix.args.candidates as { rowId?: unknown }[]).map((c) => c.rowId)
          : [];
        if (opts.rowId === undefined || !rows.includes(opts.rowId))
          throw new AuditError(
            'FIX_NOT_APPLICABLE',
            'Pick one of the rows this event is tied with (Pair with this row); nothing was proposed.',
          );
      }
      const c = await this.d.chronology.proposeFix(
        actor,
        projectId,
        kind === 'chronology_kcy' || kind === 'chronology_style'
          ? {
              kind: kind === 'chronology_kcy' ? 'kcy' : 'style',
              age: String(f.fix.args.age),
              rowId: String(f.fix.args.rowId),
            }
          : kind === 'chronology_uri'
            ? { kind: 'uri', age: String(f.fix.args.age), eventId: String(f.fix.args.eventId) }
            : kind === 'chronology_order'
              ? {
                  kind: 'order',
                  age: String(f.fix.args.age),
                  ...(typeof f.fix.args.tableDocumentId === 'string'
                    ? { tableDocumentId: f.fix.args.tableDocumentId }
                    : {}),
                }
              : kind === 'chronology_part'
                ? { kind: 'part', age: String(f.fix.args.age), rowId: String(f.fix.args.rowId) }
                : kind === 'chronology_label'
                  ? { kind: 'label', age: String(f.fix.args.age) }
                  : kind === 'chronology_tabs'
                    ? { kind: 'tabs', age: String(f.fix.args.age) }
                    : kind === 'chronology_count'
                      ? {
                          kind: 'count',
                          age: String(f.fix.args.age),
                          ...(typeof f.fix.args.tableDocumentId === 'string'
                            ? { tableDocumentId: f.fix.args.tableDocumentId }
                            : {}),
                        }
                      : kind === 'chronology_orphan'
                        ? { kind: 'orphan', age: String(f.fix.args.age), eventId: String(f.fix.args.eventId) }
                        : kind === 'chronology_pair'
                          ? {
                              age: String(f.fix.args.age),
                              rowId: opts.rowId!,
                              eventId: String(f.fix.args.eventId),
                              ...(opts.confirmShapeChange === true ? { confirmShapeChange: true } : {}),
                            }
                          : {
                              age: String(f.fix.args.age),
                              rowId: String(f.fix.args.rowId),
                              // v2 E6 (ADR 0048): a range made a single date (or the reverse) only with the owner's confirmation.
                              ...(opts.confirmShapeChange === true ? { confirmShapeChange: true } : {}),
                              // v3 F2.1: the owner's choice after a refused, ambiguous pairing.
                              ...(opts.eventId !== undefined ? { eventId: opts.eventId } : {}),
                              ...(opts.createNew === true ? { createNew: true } : {}),
                            },
        // v3 F12 (ADR 0081): the owner's confirmed "Apply fix" runs at once.
        opts.origin?.ownerConfirmed === true ? { ownerConfirmed: true } : undefined,
      );
      r =
        c.status === 'proposal_captured'
          ? { status: 'proposal_captured', proposalId: c.proposalId, summary: c.summary, fix: kind }
          : c.status === 'job_submitted'
            ? { status: 'job_submitted', jobId: c.jobId, summary: c.summary, fix: kind }
            : c;
    } else {
      r = await proposeFixVia(
        {
          engine: (opts.engine ?? this.d.engine) as never,
          now: this.d.now,
          ...(opts.origin ? { origin: opts.origin } : {}),
          ...(this.coreUpgrader ? { coreUpgrade: this.coreUpgrader } : {}),
          ...(opts.direct === true ? { direct: true } : {}),
          ...(this.d.referenceTypeDecision ? { referenceTypeDecision: this.d.referenceTypeDecision } : {}),
          // R4 A1-13: the page's live primary category, read as the reference type checks read it.
          referenceTypeCategory: (pid: string, tags: readonly string[]) =>
            this.referenceTypeCategory(pid, tags),
          ...(this.d.nationSubindexDecision ? { nationSubindexDecision: this.d.nationSubindexDecision } : {}),
          ...(this.d.indexClassification ? { indexClassification: this.d.indexClassification } : {}),
          ...(this.territoryCreator ? { territoryCategory: this.territoryCreator } : {}),
          ...(this.templatedRenamer ? { templatedRename: this.templatedRenamer } : {}),
          ...(this.proseFixer
            ? {
                proseFix: ((codes) =>
                  codes
                    ? (pid: string, x: Finding, o: Parameters<ProseFixer>[2]) =>
                        this.proseFixer!(pid, x, { ...o, codes })
                    : this.proseFixer)(opts.codes),
              }
            : {}),
          // v3 F6b (ADR 0079): T11's order where the approved pack carries it (and as the narrative order's fallback).
          ...(this.indexTaxonomyInput(projectId)?.navOrdering ? { navOrder: true } : {}),
          narrativeOrder: (() => {
            const n = this.narrativeInput(projectId);
            if (!n) return null;
            return this.indexTaxonomyInput(projectId)?.navOrdering
              ? narrativeCompare(n.rules, compareSiblingsNav)
              : narrativeCompare(n.rules);
          })(),
        },
        projectId,
        f,
        {
          propertiesName: treeSettingsFrom(this.d.projectSettings(projectId)).propertiesName,
        },
      );
    }
    this.d.audit(actor, 'audits.propose_fix', projectId, null, {
      finding: findingId,
      code: f.code,
      page: f.pageName,
      fix: f.fix.kind,
      result: r.status,
      ...(r.status === 'proposal_captured' ? { proposalId: r.proposalId } : {}),
      ...(r.status === 'job_submitted' ? { jobId: r.jobId } : {}),
    });
    return r;
  }

  // ============================================================================================ re-check

  /** A1 (ADR 0101): AUDIT_RECHECK_MAX_PAGES, read on each use. */
  recheckMaxPages(): number {
    const n = this.d.recheckMaxPages?.();
    return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_RECHECK_MAX_PAGES;
  }

  /**
   * A1 (ADR 0101): the re-check a finding offers, for the findings API (`recheck`): `pages` with how many pages it
   * reads live, `check` ("Run this check now") or `none`, with the reason. Where its pages sit is the bridge's tree
   * (free: no request).
   */
  recheckOf(projectId: string, f: Finding): RecheckView {
    return recheckViewOf(f, this.treeLookup(projectId), this.recheckMaxPages());
  }

  /** Where a page sits, from the bridge's tree (a listing's estimate; the re-check itself uses the snapshot model). */
  private treeLookup(projectId: string): TreeLookup {
    const q = this.d.tree.queries;
    return {
      parentOf: (id) => {
        try {
          return q.node?.(projectId, id).data?.parentId ?? null;
        } catch {
          return null;
        }
      },
      childrenOf: (id) => {
        try {
          return (q.children?.(projectId, id).data ?? []).map((n) => n.id);
        } catch {
          return [];
        }
      },
    };
  }

  /**
   * "Re-check" (A1, ADR 0101). What it does depends on the finding's code (src/audits/recheck.ts):
   *
   * - **pages**: every page the finding involves (its page and those its evidence names, with the parents and siblings
   *   its check compares) is read live (P1: settings, sidebar and documents; the parents' children listed), swapped into
   *   the snapshot's model, and the check that made the finding runs again. More pages than `AUDIT_RECHECK_MAX_PAGES`
   *   are refused (`RECHECK_TOO_MANY_PAGES`, offering the check instead).
   * - **check** ("Run this check now", or `mode: 'check'` for any finding with a check): that one check runs again over
   *   the current snapshot, with the pages the bridge wrote since it was taken read live. The chronology check is the
   *   Chronology page's own, started in the background (`started`); the undated events are their scan's.
   *
   * The finding is then still present (its evidence and message updated; the source says "live" when pages were read)
   * or gone. A re-check that finds a finding gone while the snapshot still shows it brings it back as new at the next
   * run, until a snapshot has the change. Audited `audits.recheck`.
   */
  async recheck(
    actor: string,
    projectId: string,
    findingId: number,
    o: { readonly mode?: 'check' } = {},
  ): Promise<RecheckResult> {
    const f = this.store.get(projectId, findingId);
    if (!f) throw new AuditError('NOT_FOUND', `No finding ${findingId}.`);
    if (f.state !== 'open') throw new AuditError('FINDING_GONE', 'This finding is no longer present.');
    const spec = recheckSpecOf(f.code);
    if (!spec || spec.mode === 'none')
      throw new AuditError(
        'RECHECK_UNSUPPORTED',
        spec?.why ?? 'This finding’s code is not known to this version of the bridge.',
      );
    const check = spec.check;
    if (check === 'chronology') return this.recheckChronology(actor, projectId, f);
    if (check === 'undated') return this.recheckUndated(actor, projectId, f);
    let prep = await this.recheckPrep(projectId, check);
    const cap = this.recheckMaxPages();
    // A1 follow-up (I1.3, ADR 0102, part 7): "Run this check now" counts the owner's own edits in the app. The pages that
    // may have changed since the snapshot (the finding's own pages, those the bridge wrote, and those LegendKeeper
    // reports updated) are read live; more than AUDIT_RECHECK_MAX_PAGES take a change snapshot first instead.
    const checkMode = !(spec.mode === 'pages' && o.mode !== 'check');
    let fresh: { readonly live: readonly string[]; readonly snapshot: number; readonly listed: number } = {
      live: [],
      snapshot: 0,
      listed: 0,
    };
    if (checkMode && MODEL_CHECKS.has(check)) {
      const since = prep.model.newest.takenAt;
      const want = new Set<string>();
      const tree: TreeLookup = {
        parentOf: (id) => prep.model.pages.get(id)?.parentId ?? null,
        childrenOf: (id) => childrenIn(prep.model.pages, id),
      };
      if (f.pageId) want.add(f.pageId);
      if (spec.mode === 'pages') for (const id of involvedPages(f, spec.involves, tree).pages) want.add(id);
      if (this.d.recentlyChanged) {
        try {
          for (const id of this.d.recentlyChanged(projectId, since)) want.add(id);
        } catch {
          // the journal is a hint
        }
      }
      const listed = await this.updatedSince(projectId, since);
      for (const id of listed) want.add(id);
      const ids = [...want];
      if (ids.length > cap) {
        try {
          await this.d.snapshots.capturePages(projectId, ids, {
            trigger: { kind: 'audit_recheck', finding: findingId, pages: ids.length },
            priority: 'P1',
          });
          prep = await this.recheckPrep(projectId, check);
          fresh = { live: [], snapshot: ids.length, listed: listed.length };
        } catch {
          fresh = { live: ids.slice(0, cap), snapshot: 0, listed: listed.length };
        }
      } else fresh = { live: ids, snapshot: 0, listed: listed.length };
    }
    const pages = new Map(prep.model.pages);
    const live: LiveState = {
      pages,
      blocks: new Map(prep.model.blocks ?? []),
      maps: new Map(prep.model.maps ?? []),
      deleted: new Map(prep.model.deleted),
      read: new Set(),
      reads: 0,
    };
    const lookup: TreeLookup = {
      parentOf: (id) => pages.get(id)?.parentId ?? null,
      childrenOf: (id) => childrenIn(pages, id),
    };
    let mode: 'pages' | 'check' = 'check';
    if (spec.mode === 'pages' && o.mode !== 'check') {
      const inv = involvedPages(f, spec.involves, lookup);
      if (inv.pages.length > cap)
        throw new AuditError('RECHECK_TOO_MANY_PAGES', overCapReason(inv.pages.length, cap, check), {
          pages: inv.pages.length,
          cap,
          offer: 'check',
        });
      if (inv.pages.length > 0) {
        mode = 'pages';
        const [primary, ...others] = inv.pages;
        const res = await this.liveResource(live, projectId, primary!);
        if (!res) {
          // The page is gone from LegendKeeper: whatever the finding said about it is moot.
          this.store.markGone(projectId, findingId, `recheck:${this.d.now()}`);
          this.d.audit(actor, 'audits.recheck', projectId, null, {
            finding: findingId,
            code: f.code,
            mode,
            result: 'gone (the page no longer exists)',
          });
          return {
            status: 'gone',
            mode,
            finding: this.store.get(projectId, findingId),
            reads: live.reads,
            pages: 1,
            check: CHECK_LABEL[check],
            message: 'Re-checked live: the page no longer exists, so this finding is gone.',
          };
        }
        await this.swapLive(live, projectId, prep, primary!, res);
        for (const id of others) await this.readLivePage(live, projectId, prep, id);
        for (const parent of inv.lists) await this.listLive(live, projectId, prep, parent, cap);
      }
    }
    if (mode === 'check' && MODEL_CHECKS.has(check))
      // The pages that may have changed since the snapshot (above), read live over it.
      for (const id of fresh.live) await this.readLivePage(live, projectId, prep, id);
    const model: AuditModel = {
      ...prep.model,
      pages: live.pages,
      deleted: live.deleted,
      ...(prep.model.blocks ? { blocks: live.blocks } : {}),
      ...(prep.model.maps ? { maps: live.maps } : {}),
    };
    const ctx = await this.recheckContext(projectId, check, model, prep);
    const entry = CHECKS.find((c) => c.id === check);
    if (!entry) throw new AuditError('RECHECK_UNSUPPORTED', `There is no ${check} check to run.`);
    let drafts: FindingDraft[];
    try {
      drafts = entry.steps ? await runSliced(entry.steps(ctx), new Slicer()) : entry.run(ctx);
    } catch (e) {
      throw new AuditError(
        'CHECK_FAILED',
        `The ${check} check failed: ${e instanceof Error ? e.message : String(e)}. The finding is unchanged.`,
      );
    }
    const hit = drafts.map((d) => this.stored(ctx, d)).find((d) => d.fingerprint === f.fingerprint);
    const now = this.d.now();
    if (hit)
      this.store.touch(projectId, findingId, {
        evidence: hit.evidence,
        message: hit.message,
        source:
          mode === 'pages' || live.read.size > 0
            ? { kind: 'live', takenAt: now, ageMs: 0, baseSnapshotId: prep.model.base.id }
            : hit.source,
      });
    else this.store.markGone(projectId, findingId, `recheck:${now}`);
    const finding = this.store.get(projectId, findingId);
    this.d.audit(actor, 'audits.recheck', projectId, null, {
      finding: findingId,
      code: f.code,
      page: f.pageName,
      mode,
      pages: live.read.size,
      result: hit ? 'still present' : 'gone',
    });
    const pagesRead = live.read.size;
    const how =
      mode === 'pages'
        ? `Re-checked live (${pagesRead} page${pagesRead === 1 ? '' : 's'}, ${live.reads} read${live.reads === 1 ? '' : 's'})`
        : `Ran ${CHECK_LABEL[check]} over the current snapshot${
            fresh.snapshot > 0
              ? `, after a change snapshot of ${fresh.snapshot} page${fresh.snapshot === 1 ? '' : 's'} that may have changed since (your edits in the app included)`
              : pagesRead > 0
                ? `, with ${pagesRead} page${pagesRead === 1 ? '' : 's'} that may have changed since read live (your edits in the app included)`
                : ''
          }`;
    return {
      status: hit ? 'still_present' : 'gone',
      mode,
      finding,
      reads: live.reads,
      pages: pagesRead,
      check: CHECK_LABEL[check],
      message: `${how}: ${hit ? 'it is still there.' : 'this finding is gone.'}`,
    };
  }

  /** The chronology's findings: its own check, started now in the background; the finding is updated when it ends. */
  private recheckChronology(actor: string, projectId: string, f: Finding): RecheckResult {
    const chron = this.d.chronology;
    const ready = chron.readiness(projectId);
    if (!ready.ok) throw new AuditError('RECHECK_UNSUPPORTED', ready.message);
    if (!chron.check)
      throw new AuditError('RECHECK_UNSUPPORTED', 'The chronology check is not available here.');
    if (chron.store.runningCheck?.(projectId))
      throw new AuditError(
        'CHECK_RUNNING',
        'The chronology check is already running; this finding is updated at the next audit after it.',
      );
    const run = chron.check(projectId, 'recheck', 'P2').then(async () => {
      const latest = this.store.get(projectId, f.id);
      if (!latest || latest.state !== 'open') return;
      const prep = await this.recheckPrep(projectId, 'chronology');
      const ctx = await this.recheckContext(projectId, 'chronology', prep.model, prep);
      const hit = chronologyCheck(ctx)
        .map((d) => this.stored(ctx, d))
        .find((d) => d.fingerprint === f.fingerprint);
      if (hit)
        this.store.touch(projectId, f.id, {
          evidence: hit.evidence,
          message: hit.message,
          source: hit.source,
        });
      else this.store.markGone(projectId, f.id, `recheck:${this.d.now()}`);
      this.d.audit(actor, 'audits.recheck', projectId, null, {
        finding: f.id,
        code: f.code,
        mode: 'check',
        result: hit ? 'still present' : 'gone',
      });
    });
    const p = run
      .catch((e: unknown) =>
        this.d.log?.warn({ err: e, projectId }, 'the chronology check of a re-check failed'),
      )
      .then(() => undefined)
      .finally(() => this.background.delete(p));
    this.background.add(p);
    return {
      status: 'started',
      mode: 'check',
      finding: f,
      reads: 0,
      pages: 0,
      check: CHECK_LABEL.chronology,
      message:
        'The chronology check is running (the same as “Run the check now” on the Chronology page); this finding is updated when it finishes.',
    };
  }

  /** The undated events: their scan, run again now (it commits its own category). */
  private async recheckUndated(actor: string, projectId: string, f: Finding): Promise<RecheckResult> {
    if (!this.d.undatedScan)
      throw new AuditError('RECHECK_UNSUPPORTED', 'The undated-events scan is not available here.');
    await this.d.undatedScan(projectId);
    const finding = this.store.get(projectId, f.id);
    const gone = !finding || finding.state !== 'open';
    this.d.audit(actor, 'audits.recheck', projectId, null, {
      finding: f.id,
      code: f.code,
      mode: 'check',
      result: gone ? 'gone' : 'still present',
    });
    return {
      status: gone ? 'gone' : 'still_present',
      mode: 'check',
      finding,
      reads: 0,
      pages: 0,
      check: CHECK_LABEL.undated,
      message: `Ran ${CHECK_LABEL.undated} over the current snapshot: ${gone ? 'this finding is gone.' : 'it is still there.'}`,
    };
  }

  /** The model a re-check starts from (as a run builds it, for the blocks and maps its check reads) and its inputs. */
  private async recheckPrep(projectId: string, check: RecheckCheck): Promise<RecheckPrep> {
    const settings = this.d.projectSettings(projectId);
    const cfg = this.store.config(projectId);
    const types = this.d.registry.forProject(projectId).store.listTypes();
    const treeSettings = treeSettingsFrom(settings);
    const source = this.d.source ? this.d.source(projectId) : sourceOf(this.d.snapshots);
    const governance = check === 'governance' ? this.governanceHook(projectId) : null;
    const characterPages =
      check === 'art-layout' || check === 'templated-names'
        ? await this.characterPageIds(projectId)
        : new Set<string>();
    const mapsIn = this.mapsInput(projectId);
    const roots = new Set(governance?.roots ?? []);
    const keepBlocks = (p: { readonly id: string; readonly name: string }): boolean =>
      roots.has(p.id) || characterPages.has(p.id) || CORE_OR_ART_PAGE.test(p.name);
    const keepMaps = mapsIn
      ? (p: { name: string; referenceType: string | null }) =>
          isMapPage(mapsIn.rules, {
            displayName: classifyName(p.name).displayName,
            referenceType: p.referenceType,
          })
      : null;
    const built = await buildModel(source, projectId, {
      ...(keepMaps ? { keepMapsWhere: keepMaps } : {}),
      hidden: this.d.hidden ?? isHiddenDocument,
      propertiesName: treeSettings.propertiesName,
      tagSource: cfg.tagSource,
      keepBlocksWhere: keepBlocks,
    });
    if (!built.ok) throw new AuditError('NO_SNAPSHOT', 'There is no complete full snapshot to compare with.');
    return {
      model: built.model,
      settings,
      cfg,
      types,
      treeSettings,
      governance,
      characterPages,
      mapsIn,
      keepBlocks,
      keepMaps,
    };
  }

  /** A re-check's context: as a run's, with the inputs its one check reads. */
  private async recheckContext(
    projectId: string,
    check: RecheckCheck,
    model: AuditModel,
    prep: RecheckPrep,
  ): Promise<AuditContext> {
    const governanceIn = prep.governance ? governanceInput(prep.governance, model, prep.cfg) : null;
    const consistency = check === 'consistency' ? await this.consistencyItems(projectId) : null;
    const nations = check === 'nation-taxonomy' ? await this.nationTaxonomyInput(projectId) : null;
    const templated =
      check === 'templated-names' ? this.templatedNamesInput(projectId, prep.characterPages) : null;
    const prose = check === 'chronology-prose' ? await this.proseItems(projectId) : null;
    const retired = check === 'retired-descriptions' ? await this.retiredItems(projectId) : null;
    const staleNames = check === 'stale-page-names' ? await this.staleNameItems(projectId) : null;
    const base = this.context(
      projectId,
      model,
      prep.cfg,
      prep.types,
      prep.treeSettings,
      prep.settings,
      governanceIn,
      consistency,
      nations,
      templated,
    );
    return {
      ...base,
      ...(prose ? { chronologyProse: prose.items } : {}),
      ...(retired ? { retiredDescriptions: retired } : {}),
      ...(staleNames ? { stalePageNames: staleNames } : {}),
      ...(prep.mapsIn ? { maps: prep.mapsIn } : {}),
    };
  }

  /**
   * I1.3 (ADR 0102, part 7): the pages LegendKeeper reports updated since `since` (ms), from its resource listing (at
   * P1, at most RECHECK_LIST_PAGES listing reads). LegendKeeper's `updatedAt` moves with a page's settings, not always
   * with its text, so the re-check also reads the finding's own pages. Empty when the listing cannot be read.
   */
  private async updatedSince(projectId: string, since: number): Promise<string[]> {
    const out: string[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    try {
      for (let n = 0; n < RECHECK_LIST_PAGES; n++) {
        const page = (await this.d.engine.internalRead(
          projectId,
          'listResources',
          { query: { limit: 100, ...(cursor ? { cursor } : {}) } },
          { priority: 'P1' },
        )) as { data?: unknown; hasMore?: unknown; nextCursor?: unknown } | null;
        if (!page || !Array.isArray(page.data)) break;
        for (const item of page.data as { id?: unknown; updatedAt?: unknown }[]) {
          const at = typeof item?.updatedAt === 'string' ? Date.parse(item.updatedAt) : NaN;
          if (typeof item?.id === 'string' && Number.isFinite(at) && at > since) out.push(item.id);
        }
        if (page.hasMore !== true || typeof page.nextCursor !== 'string' || seen.has(page.nextCursor)) break;
        cursor = page.nextCursor;
        seen.add(cursor);
      }
    } catch {
      // a hint only: the finding's own pages are read all the same
    }
    return out;
  }

  /** One page's resource read live, or null when LegendKeeper no longer has it. */
  private async liveResource(
    live: LiveState,
    projectId: string,
    id: string,
  ): Promise<Record<string, unknown> | null> {
    live.reads++;
    try {
      const res = await this.d.engine.internalRead(
        projectId,
        'getResource',
        { path: { resourceId: id } },
        { priority: 'P1', notFoundIsAnswer: true },
      );
      return res && typeof res === 'object' ? (res as Record<string, unknown>) : null;
    } catch (e) {
      if (notFound(e)) return null;
      throw e;
    }
  }

  /** One page read live and swapped into the model (removed from it when LegendKeeper no longer has it). */
  private async readLivePage(
    live: LiveState,
    projectId: string,
    prep: RecheckPrep,
    id: string,
  ): Promise<void> {
    if (live.read.has(id)) return;
    const res = await this.liveResource(live, projectId, id);
    if (!res) {
      live.read.add(id);
      const old = live.pages.get(id);
      for (const d of old?.documents ?? []) live.blocks.delete(d.id);
      live.pages.delete(id);
      live.maps.delete(id);
      // A page the snapshot held is deleted now; one it never held stays unknown (as the snapshot has it).
      if (old) live.deleted.set(id, { takenAt: this.d.now(), snapshotId: 'live', name: old.rawName });
      return;
    }
    await this.swapLive(live, projectId, prep, id, res);
  }

  private async swapLive(
    live: LiveState,
    projectId: string,
    prep: RecheckPrep,
    id: string,
    res: Record<string, unknown>,
  ): Promise<void> {
    live.read.add(id);
    const old = live.pages.get(id);
    const read = async (op: string, params: Record<string, unknown>): Promise<unknown> => {
      live.reads++;
      try {
        return await this.d.engine.internalRead(projectId, op, params, {
          priority: 'P1',
          notFoundIsAnswer: true,
        });
      } catch (e) {
        if (notFound(e)) return undefined;
        throw e;
      }
    };
    const tagDoc =
      prep.cfg.tagSource && prep.cfg.tagSource.pageId === id ? prep.cfg.tagSource.documentId : null;
    const got = await this.livePage(read, res, old, prep, tagDoc);
    for (const d of old?.documents ?? []) live.blocks.delete(d.id);
    live.deleted.delete(id);
    live.pages.set(id, got.page);
    for (const [docId, b] of got.blocks) live.blocks.set(docId, b);
    if (got.maps) live.maps.set(id, got.maps);
    else live.maps.delete(id);
  }

  /**
   * A parent's children listed live: each child's name, rank and parent updated in the model; a child the snapshot
   * did not hold, and one it held there that the listing no longer shows (moved or deleted), read live, while the cap
   * allows.
   */
  private async listLive(
    live: LiveState,
    projectId: string,
    prep: RecheckPrep,
    parentId: string,
    cap: number,
  ): Promise<void> {
    const listed = new Set<string>();
    let cursor: string | undefined;
    for (let i = 0; i < 100; i++) {
      live.reads++;
      const r = (await this.d.engine.internalRead(
        projectId,
        'listResources',
        { query: { parentId, limit: 100, ...(cursor ? { cursor } : {}) } },
        { priority: 'P1' },
      )) as { data?: unknown[]; hasMore?: unknown; nextCursor?: unknown } | undefined;
      for (const x of r?.data ?? []) {
        const o = x as Record<string, unknown>;
        if (typeof o.id !== 'string') continue;
        listed.add(o.id);
        const p = live.pages.get(o.id);
        if (p && typeof o.name === 'string')
          live.pages.set(p.id, {
            ...p,
            parentId: typeof o.parentId === 'string' ? o.parentId : p.parentId,
            rank: typeof o.rank === 'string' ? o.rank : p.rank,
            rawName: o.name,
            displayName: classifyName(o.name).displayName,
            kind: p.kind === 'root' ? 'root' : classifyName(o.name).kind,
          });
      }
      if (r?.hasMore !== true || typeof r.nextCursor !== 'string') break;
      cursor = r.nextCursor;
    }
    const unknown = [...listed].filter((id) => !live.pages.has(id) && !live.read.has(id));
    const left = childrenIn(live.pages, parentId).filter((id) => !listed.has(id) && !live.read.has(id));
    for (const id of [...unknown, ...left]) {
      if (live.read.size >= cap) break;
      await this.readLivePage(live, projectId, prep, id);
    }
  }

  /** A page read live, as an `AuditPage` (its settings, sidebar and page documents), with the blocks and map tabs kept. */
  private async livePage(
    read: (op: string, params: Record<string, unknown>) => Promise<unknown>,
    res: Record<string, unknown>,
    old: AuditPage | undefined,
    prep: RecheckPrep,
    tagDoc: string | null,
  ): Promise<{
    page: AuditPage;
    blocks: Map<string, readonly unknown[]>;
    maps: MapTabPiece[] | null;
  }> {
    const id = String(res.id);
    const rawName = typeof res.name === 'string' ? res.name : (old?.rawName ?? id);
    const side = extractSidebar(sidebarPiece(res.properties ?? []), prep.treeSettings.propertiesName);
    const { tags, aliases } = extractResource(res);
    const docsRaw = (Array.isArray(res.documents) ? res.documents : []).filter(
      (x): x is Record<string, unknown> =>
        !!x &&
        typeof x === 'object' &&
        typeof (x as { id?: unknown }).id === 'string' &&
        !(x as { deletedAt?: unknown }).deletedAt,
    );
    const documents: DocumentInfo[] = docsRaw.map((x) => ({
      id: String(x.id),
      name: typeof x.name === 'string' ? x.name : null,
      type: typeof x.type === 'string' ? x.type : 'blank',
    }));
    const keepBlocks = prep.keepBlocks({ id, name: rawName });
    const wantMaps =
      prep.keepMaps?.({ name: rawName, referenceType: side.facts.get('reference type')?.text ?? null }) ===
      true;
    const refs: Ref[] = [...side.refs];
    const scans: DocumentScan[] = [];
    const blocks = new Map<string, readonly unknown[]>();
    const tabs: MapTabPiece[] = [];
    for (let i = 0; i < documents.length; i++) {
      const d = documents[i]!;
      if (wantMaps && d.type === 'map') {
        const piece = await documentPieceOf(
          (op, params) => read(op, params as Record<string, unknown>),
          id,
          docsRaw[i]!,
        );
        if (piece !== undefined) tabs.push(mapTabOf(d, piece));
        continue;
      }
      if (d.type !== 'page' || (this.d.hidden ?? isHiddenDocument)(d.name)) continue;
      const body = (await read('getDocumentBlocks', { path: { resourceId: id, documentId: d.id } })) as
        { blocks?: unknown[] } | undefined;
      const list = Array.isArray(body?.blocks) ? body.blocks : [];
      const { scan, refs: r } = scanDocument(d, list, { keepCode: tagDoc === d.id });
      scans.push(scan);
      refs.push(...r);
      if (keepBlocks) blocks.set(d.id, list);
    }
    const { kind, displayName } = classifyName(rawName);
    return {
      page: {
        id,
        parentId: typeof res.parentId === 'string' ? res.parentId : null,
        rank: typeof res.rank === 'string' ? res.rank : (old?.rank ?? null),
        rawName,
        displayName,
        kind: old?.kind === 'root' ? 'root' : kind,
        tags,
        aliases,
        properties: side.properties,
        facts: side.facts,
        hasProperties: side.hasProperties,
        documents,
        scans,
        refs,
        sourceSnapshotId: old?.sourceSnapshotId ?? '',
        sourceTakenAt: this.d.now(),
        unreadable: [],
      },
      blocks,
      maps: wantMaps ? sortMapTabs(tabs) : null,
    };
  }

  // ============================================================================================ context

  /** v3 F14 (ADR 0084): the chronology prose check's run, or null (not configured here, or it could not run). */
  private async proseItems(
    projectId: string,
  ): Promise<{ readonly items: readonly ProseItem[]; readonly summary: string } | null> {
    if (!this.d.chronologyProse) return null;
    try {
      return await this.d.chronologyProse(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the chronology prose check could not run; it is skipped');
      return null;
    }
  }

  /** I1 (ADR 0094): the retired-description findings, or null (none declared, or they could not be read: logged). */
  private async retiredItems(projectId: string): Promise<readonly RetiredAuditItem[] | null> {
    if (!this.d.retiredDescriptions) return null;
    try {
      return await this.d.retiredDescriptions(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the retired-description check could not run; it is skipped');
      return null;
    }
  }

  /** I1.4 (ADR 0103, part 6): the stale title citations, or null (not available, or they could not be read: logged). */
  private async staleNameItems(projectId: string): Promise<readonly StaleNameAuditItem[] | null> {
    if (!this.d.stalePageNames) return null;
    try {
      return await this.d.stalePageNames(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the stale page-name check could not run; it is skipped');
      return null;
    }
  }

  /** I1.2 (ADR 0097): the legacy-date and clean-up scans; a failure is logged and the audit goes on. */
  private async runCanonScans(projectId: string): Promise<void> {
    if (!this.d.canonScans) return;
    try {
      await this.d.canonScans(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the canon scans could not run; they are skipped');
    }
  }

  /** v3 F4b (ADR 0064): the consistency check's findings, or null (not configured here, or it could not be read). */
  private async consistencyItems(projectId: string): Promise<readonly ConsistencyAuditItem[] | null> {
    if (!this.d.consistency) return null;
    try {
      return await this.d.consistency(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the consistency check could not run; it is skipped');
      return null;
    }
  }

  /** v3 F4c (ADR 0065): the narrative audit's input for a project, or null. */
  /** v3 F6b (ADR 0079): the approved index taxonomy and rows, or null (none, or unreadable: logged). */
  /** v3 F6c (ADR 0080): the three territory and nation checks' input (null: none, or it could not be read). */
  async nationTaxonomyInput(projectId: string): Promise<NationAuditInput | null> {
    if (!this.d.nationTaxonomy) return null;
    try {
      return await this.d.nationTaxonomy(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the territory and nation checks’ input could not be read');
      return null;
    }
  }

  /**
   * R4 A1-13: a page's primary category as the `reference_type_*` checks read it from its tags (the approved pack's
   * retag vocabulary), for the `reference_type` fix's live check; null when no vocabulary is approved (or unreadable).
   */
  private referenceTypeCategory(projectId: string, tags: readonly string[]): string | null {
    let input: ReferenceTypeAuditInput | null;
    try {
      input = this.d.referenceTypes?.(projectId) ?? null;
    } catch {
      input = null;
    }
    return input ? referenceTypeCategoryOf(tags, input.rules) : null;
  }

  /** v3 F6d (ADR 0082): templated names' input (null: none, or it could not be read: logged). */
  templatedNamesInput(
    projectId: string,
    characterPages?: ReadonlySet<string>,
  ): TemplatedNamesAuditInput | null {
    if (!this.d.templatedNames) return null;
    try {
      const i = this.d.templatedNames(projectId);
      return i ? { ...i, ...(characterPages ? { characterPages } : {}) } : null;
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'templated names could not be read; the check is skipped');
      return null;
    }
  }

  /** M1: the map check's input for a project, or null (no rules, or they could not be read). */
  mapsInput(projectId: string): MapAuditInput | null {
    if (!this.d.maps) return null;
    try {
      return this.d.maps(projectId);
    } catch {
      return null;
    }
  }

  indexTaxonomyInput(projectId: string): IndexTaxonomyAuditInput | null {
    if (!this.d.indexTaxonomy) return null;
    try {
      return this.d.indexTaxonomy(projectId);
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the index taxonomy could not be read; its checks are skipped');
      return null;
    }
  }

  narrativeInput(projectId: string): NarrativeAuditInput | null {
    if (!this.d.narrative) return null;
    try {
      return this.d.narrative(projectId);
    } catch (e) {
      this.d.log?.warn(
        { err: e, projectId },
        'the narrative rules could not be read; the narrative audit is skipped',
      );
      return null;
    }
  }

  /** v3 F4a (ADR 0063): the governance check's hook for a project, or null (none, or it could not be worked out). */
  private governanceHook(projectId: string): GovernanceAuditHook | null {
    if (!this.d.governance) return null;
    try {
      const h = this.d.governance(projectId);
      return h && h.roots.length > 0 ? h : null;
    } catch (e) {
      this.d.log?.warn({ err: e, projectId }, 'the governance check could not be set up; it is skipped');
      return null;
    }
  }

  private context(
    projectId: string,
    model: Awaited<ReturnType<typeof buildModel>> extends infer R
      ? R extends { ok: true; model: infer M }
        ? M
        : never
      : never,
    cfg: AuditConfig,
    types: ReturnType<ReturnType<Registry['forProject']>['store']['listTypes']>,
    treeSettings: ReturnType<typeof treeSettingsFrom>,
    settings: Readonly<ProjectSettings>,
    governance: GovernanceAuditInput | null = null,
    consistency: readonly ConsistencyAuditItem[] | null = null,
    nationTaxonomy: NationAuditInput | null = null,
    templatedNames: TemplatedNamesAuditInput | null = null,
  ): AuditContext {
    const registry = this.d.registry.forProject(projectId).store;
    const chron = this.d.chronology;
    const ready = chron.readiness(projectId);
    // R4 A5-05: the newest check that succeeded, even while another runs or after one failed.
    const lastGood = chron.store.lastSucceededCheck(projectId);
    const db = this.d.db;
    const recs = db
      .prepare(
        `SELECT id, page_id, page_name, action, created_at, job_id FROM lifecycle_records
         WHERE project_id = ? AND state = 'incomplete' AND set_id IS NULL AND reverted_at IS NULL ORDER BY id`,
      )
      .all(projectId) as {
      id: number;
      page_id: string;
      page_name: string;
      action: string;
      created_at: number;
      job_id: string | null;
    }[];
    const sets = db
      .prepare(
        `SELECT id, root_id, root_name, action, created_at, job_id, pages FROM lifecycle_sets
         WHERE project_id = ? AND state = 'incomplete' AND reverted_at IS NULL ORDER BY id`,
      )
      .all(projectId) as {
      id: number;
      root_id: string;
      root_name: string;
      action: string;
      created_at: number;
      job_id: string | null;
      pages: string;
    }[];
    const incompleteRecords: IncompleteRecord[] = recs.map((r) => ({
      id: r.id,
      pageId: r.page_id,
      pageName: r.page_name,
      action: r.action,
      createdAt: r.created_at,
      jobId: r.job_id,
    }));
    const incompleteSets: IncompleteRecord[] = sets.map((r) => ({
      id: r.id,
      pageId: r.root_id,
      pageName: r.root_name,
      action: r.action,
      createdAt: r.created_at,
      jobId: r.job_id,
      set: {
        rootId: r.root_id,
        pages: (safeJson(r.pages) as { id: string; name: string }[] | null) ?? [],
      },
    }));
    const narrative = this.narrativeInput(projectId);
    return makeContext({
      projectId,
      model,
      ...(narrative ? { narrative } : {}),
      now: this.d.now(),
      treeSettings,
      lifecycle: lifecycleFrom(settings),
      ...(this.d.lifecycleTags ? { lifecycleTags: this.d.lifecycleTags(projectId) } : {}),
      ...(this.d.retag
        ? {
            retag: (() => {
              try {
                return this.d.retag(projectId);
              } catch {
                return null;
              }
            })(),
          }
        : {}),
      types,
      entries: (typeId) => registry.entries(typeId),
      rules: effectiveRules(cfg, types),
      settings: cfg.settings,
      tagSource: cfg.tagSource,
      incompleteRecords,
      incompleteSets,
      chronologyConfigured: ready.ok,
      chronologyResourceId: ready.ok ? (chron.config(projectId).resourceId ?? null) : null,
      chronology: lastGood,
      assetLibrary: (() => {
        try {
          return this.d.assetLibrary?.(projectId) ?? null;
        } catch {
          return null;
        }
      })(),
      ...(this.d.outfits ? { outfitsOf: (id: string) => this.d.outfits!.forCharacter(projectId, id) } : {}),
      mainBlocks: (pageId: string) => {
        const p = model.pages.get(pageId);
        if (!p || !model.blocks) return null;
        const doc = p.documents.find((d) => d.name === 'Main') ?? p.documents.find((d) => d.type === 'page');
        const blocks = doc ? model.blocks.get(doc.id) : undefined;
        return doc && blocks ? { documentId: doc.id, blocks } : null;
      },
      characterPages: (character: string): ArtPageText[] => {
        // v3 F7 (G7): every page under the character's repository index (the index too), from the snapshots.
        const out: ArtPageText[] = [];
        if (!model.blocks) return out;
        const key = character.normalize('NFC').toLowerCase();
        const indexes = [...model.pages.values()].filter(
          (p) => p.kind === 'index' && p.displayName.normalize('NFC').toLowerCase() === key,
        );
        const under = new Set(indexes.map((p) => p.id));
        for (let grew = true; grew;) {
          grew = false;
          for (const p of model.pages.values())
            if (p.parentId && under.has(p.parentId) && !under.has(p.id)) {
              under.add(p.id);
              grew = true;
            }
        }
        for (const p of model.pages.values()) {
          if (!under.has(p.id)) continue;
          for (const doc of p.documents) {
            const blocks = model.blocks.get(doc.id);
            if (blocks) out.push({ pageId: p.id, documentId: doc.id, blocks });
          }
        }
        return out;
      },
      tombstone: (id) => {
        try {
          return this.d.tree.queries.tombstone(projectId, id);
        } catch {
          return null;
        }
      },
      unknownWrites: (() => {
        try {
          return this.d.unknownWrites?.(projectId) ?? [];
        } catch {
          return [];
        }
      })(),
      knownTemplateIds: new Set(registry.templates().templates.map((t) => t.id)),
      templateNames: [
        ...registry.templates().templates.map((t) => t.name),
        ...[...(model.templates?.values() ?? [])].map((t) => t.rawName),
      ],
      everSeen: (id) => {
        const rows = this.d.snapshots.index.pageHistory(projectId, id, { limit: 200 });
        if (rows.length === 0) return null;
        const named = rows.find((r) => r.name);
        return { name: named?.name ?? null, deleted: rows[0]!.piece === 'deleted' };
      },
      ...(governance ? { governance } : {}),
      ...(consistency ? { consistency } : {}),
      ...(this.d.referenceTypes
        ? {
            referenceTypes: (() => {
              try {
                return this.d.referenceTypes(projectId);
              } catch {
                return null;
              }
            })(),
          }
        : {}),
      ...(this.d.indexTaxonomy ? { indexTaxonomy: this.indexTaxonomyInput(projectId) } : {}),
      ...(nationTaxonomy ? { nationTaxonomy } : {}),
      ...(templatedNames ? { templatedNames } : {}),
      identityRulings: this.identityRulings.hashes(projectId),
    });
  }

  /** A draft as stored: the page's name and path, the category and severity of its code, its source, its fingerprint. */
  private stored(ctx: AuditContext, d: FindingDraft): StoredDraft {
    const info = CODES[d.code];
    const page = d.pageId ? ctx.model.pages.get(d.pageId) : undefined;
    const now = ctx.now;
    const source: FindingSource =
      d.sourceKind === 'bridge'
        ? { kind: 'bridge', takenAt: now, ageMs: 0 }
        : d.sourceKind === 'chronology-check' && d.source?.kind === 'chronology-check'
          ? {
              kind: 'chronology-check',
              checkId: d.source.checkId ?? 0,
              takenAt: d.source.takenAt ?? now,
              ageMs: Math.max(0, now - (d.source.takenAt ?? now)),
            }
          : snapshotSource(ctx, page ?? null);
    const pageId = d.pageId ?? null;
    const documentId = d.documentId ?? null;
    const blockId = d.blockId ?? null;
    return {
      fingerprint: fingerprintOf(ctx.projectId, { code: d.code, pageId, documentId, blockId, key: d.key }),
      code: d.code,
      category: info.category,
      severity: info.severity,
      pageId,
      pageName: page?.rawName ?? null,
      pagePath: page ? pathOf(ctx, page) : null,
      documentId,
      blockId,
      message: d.message,
      evidence: { ...d.evidence },
      source,
      fix: d.fix ?? null,
    };
  }
}

const safeJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

/**
 * v3 F4a (ADR 0063): the governance check's input: every page document of the governance root (its tabs), with their
 * blocks as the snapshots hold them (null for a piece the store could not give), and the names the owner allowed.
 */
function governanceInput(h: GovernanceAuditHook, model: AuditModel, cfg: AuditConfig): GovernanceAuditInput {
  const documents: GovernanceDocument[] = [];
  for (const root of h.roots) {
    const page = model.pages.get(root);
    if (!page) continue;
    for (const d of page.documents) {
      if (d.type !== 'page') continue;
      documents.push({
        pageId: root,
        documentId: d.id,
        name: d.name,
        blocks: model.blocks?.get(d.id) ?? null,
      });
    }
  }
  return {
    rules: h.rules,
    packName: h.packName,
    documents,
    known: h.known,
    allowed: new Set(cfg.settings.governanceAllowedNames.map((n) => n.toLowerCase())),
  };
}

const summaryOf = (c: AuditConfig) => ({
  rules:
    c.rules === null
      ? 'defaults'
      : c.rules.map((r) => ({ id: r.id, enabled: r.enabled, selectors: r.selectors, template: r.template })),
  tagSource: c.tagSource,
  settings: c.settings,
});

export { AuditError, evidenceHashOf, tagDefinitionOf };
