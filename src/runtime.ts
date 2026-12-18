import { localCopiesDir } from './offsite/local-copies.js';
import { loggedTask, type TaskLogger } from './maintenance/task-log.js';
import { ToolListWatch } from './mcp/tool-list.js';
import { OutfitStore } from './art/store.js';
import { deletedPageRecord, restoreSetReader } from './lifecycle/deleted.js';
import { BLOCKWISE_CHECK, blockwiseChecker } from './pages/blockwise.js';
import { BlockwiseUndo } from './pages/undo.js';
import { pino } from 'pino';
import type { Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { applyStoredSettings } from './admin/index.js';
import { DEFAULT_HIDDEN_DOCUMENT_NAME } from './config/tools.js';
import { invalidateTextIndexForVisibility, isHiddenDocument, protectRawReads } from './documents/hidden.js';
import { INFOBOX_VERIFY, infoboxVerifier } from './facts/infobox.js';
import { METER_STYLE_STORE, MeterStyles } from './facts/meters.js';
import type { ConfigSettingsRuntime } from './admin/config-settings.js';
import { createRestartControl } from './admin/restart.js';
import { createLiveOverrides, liveToolsSettings, readConfigOverrides } from './config/live.js';
import { retiredSavedWarnings } from './config/retired.js';
import {
  DEFAULT_IMAGE_SETTINGS,
  defaultMaintenanceSettings,
  defaultPolicySettings,
  jobsSettingsFrom,
  MASTER_KEY_NOT_SET_WARNING,
  MASTER_KEY_SHORT_WARNING,
  type AdminSettings,
  type Config,
  type MaintenanceSettings,
  type PolicySettings,
  type ToolsSettings,
} from './config/index.js';
import { databaseFile, type Db } from './db/open.js';
import { createJobEngine, UPLOAD_PUT_STEP, UPLOAD_VERIFY_STEP, type JobEngine } from './jobs/index.js';
import { defaultTransport, type Clock, type Transport } from './lk/index.js';
import type { McpResourceProvider, McpToolProvider } from './mcp/server.js';
import {
  BRIDGE_INSTRUCTIONS,
  createBridgeTools,
  createUploadPutHandler,
  createUploadVerifyHandler,
  createUploadTransport,
  type ToolDeps,
} from './mcp/tools/index.js';
import type { GuardOptions } from './mcp/tools/upload-http.js';
import { ReviewService } from './review/service.js';
import { RevertService } from './review/revert.js';
import { ROUTE_BACK_REBASER, routeBackRebaser } from './jobs/route-back.js';
import { Watchdog } from './observability/watchdog.js';
import { BackgroundRunner } from './background.js';
import { OutcomeReconciler } from './jobs/reconcile.js';
import { createMaintenance, type Maintenance } from './maintenance/index.js';
import { DatabaseUpkeep } from './maintenance/database.js';
import { createPolicy, type Policy } from './policy/index.js';
import { systemClock } from './lk/index.js';
import { createAssets, type AssetService } from './assets/index.js';
import { createImages, imageDataDir, type ImageService } from './images/service.js';
import { ArtCache, artCacheDir } from './art/view/cache.js';
import { wikiTools } from './mcp/tools/wiki.js';
import { wikiWriteTools } from './mcp/tools/wiki-write.js';
import { WIKI_PRIMARY_INSTRUCTIONS } from './wiki/mode.js';
import { primarySinceOf } from './wiki/freeze.js';
import { LkArchiveView } from './db/lk-archive-record.js';
import { createWikiRuntime, type WikiRuntime } from './wiki/runtime.js';
import { DEFAULT_LEGACY_ERA_MAP } from './config/canon-defaults.js';
import { effectiveList } from './config/layered-lists.js';
import { createDeleteCopier } from './snapshots/delete-copy.js';
import { imageRestoreDeps, restoreImage } from './snapshots/image-restore.js';
import {
  recreatePagesFromCopy,
  restoreDocumentOrSay,
  reuploadAssetFromKept,
} from './review/delete-restore.js';
import { SnapshotService } from './snapshots/index.js';
import { Restores } from './snapshots/restores.js';
import { snapshotMapCheckers } from './snapshots/restore.js';
import { Rehearsals } from './snapshots/rehearsal.js';
import {
  DEFAULT_ART_CACHE_SETTINGS,
  DEFAULT_SNAPSHOT_SETTINGS,
  DEFAULT_WATCHDOG_SETTINGS,
} from './config/tools.js';
import { createTree, type TreeService } from './tree/index.js';
import { SecretStore } from './secrets/store.js';
import { createRegistry, type Registry } from './registry/index.js';
import {
  createWritePagePlanner,
  DocumentVersions,
  pageConverterContext,
  WRITE_PAGE_PLANNER,
} from './pages/index.js';
import { CanonicalGuard } from './facts/index.js';
import { combineGuards } from './jobs/write-guard.js';
import { PageScopeGuard } from './policy/page-scope.js';
import { LifecycleGuard } from './lifecycle/guard.js';
import { lifecycleFrom } from './lifecycle/settings.js';
import { createLmrPlanner } from './lmr/index.js';
import { snapshotPageState } from './snapshots/restore.js';
import { createLifecycle, type Lifecycle } from './lifecycle/index.js';
import { createChronology, DEFAULT_TABLE_SIZES, type Chronology } from './chronology/index.js';
import { mapCheckers } from './maps/checkers.js';
import { OffsiteService } from './offsite/service.js';
import type { GoogleOAuthOptions } from './offsite/google.js';
import { requestDir as offsiteRequestDir } from './offsite/requests.js';
import { FeedbackExportDb, feedbackExportPath } from './offsite/feedback-export.js';
import { FeedbackExport } from './wiki/feedback-export.js';
import { credentialValues } from './config/check.js';
import { buildIdOf } from './mcp/tools-version.js';
import { FactsVersions } from './facts/version.js';
import { ToolCallLog } from './toolcalls/index.js';
import { RequestRegistry } from './resources/requests.js';
import { TemplateKeys } from './facts/templates.js';
import {
  InstanceGuard,
  ProjectSelector,
  ProjectStore,
  createProjectRegistry,
  type ProjectRegistry,
} from './projects/index.js';

/**
 * The bridge's working parts, in the order they depend on each other: governor-backed LK client, then the job
 * engine on the migrated database (its restart-resume runs inside `createRuntime`, before the caller opens the
 * MCP endpoint), then the MCP tools. `src/server.ts` builds the HTTP side around it. The policy layer (chunk 2b) is
 * built first: its live gate and proposal sink go into the engine, and it is attached once the engine has started.
 */

/** CR-2026-11-R3 (R3-65): how often the process's memory is logged ("memory"). */
const MEMORY_LOG_MS = 10 * 60_000;
export interface Runtime {
  readonly hiddenDocument: (name: unknown) => boolean;
  /**
   * The projects this bridge serves (v2 A1), each with its own governor and key; which are served now, and why not.
   */
  readonly projects: ProjectRegistry;
  /** OPS2: the encrypted secret store (project keys, the owner's credentials). Never exposes a value but by `read`. */
  readonly secrets: SecretStore;
  /** Resolves the `project` argument of the tools (REQUIRE_PROJECT_FOR_WRITES). */
  readonly selector: ProjectSelector;
  /**
   * Resolves once every configured project's key has been checked (each is served from the moment its own check
   * passes). Never rejects: a failed check stops only that project.
   */
  readonly ready: Promise<void>;
  readonly engine: JobEngine;
  /** Profiles, the live policy gate, proposals and owner commands; pass it to `buildServer({ policy })`. */
  readonly policy: Policy;
  /** v2 E3 (ADR 0045): the log of tool calls (names and sizes only) behind the dashboard's Tool calls page. */
  readonly toolCalls: ToolCallLog;
  /** The maintenance registry, scheduler and owner commands (chunk 6). */
  readonly maintenance: Maintenance;
  /** v2 A2: the repository tree of each project's AI REPOSITORY (build, after-write updates, sweep, check, queries). */
  readonly tree: TreeService;
  /** v2 A3: the type registry and taxonomy, name resolution, ordering and character placement, per project. */
  readonly registry: Registry;
  /** v2 A4: the asset tree of each project's asset library (build, after-write updates, refresh, check, queries, placement). */
  readonly assets: AssetService;
  /** v3 F7 (ADR 0070, G3): each character's outfits. */
  readonly outfits: OutfitStore;
  /** v3 F7b (ADR 0071, D6): arkona_get_art's inline derivatives on disk. */
  readonly artCache: ArtCache;
  /** v2 C2c (ADR 0035): the page lifecycle (settings, records, the link index). */
  readonly lifecycle: Lifecycle;
  /** v2 D1 (ADR 0038): chronology sync (settings, the calendar cache, records, links, the check). */
  readonly chronology: Chronology;
  /** v2 D3 (ADR 0041): the image pipeline (conversion, the binary endpoint's slots, staging, kept bytes). */
  readonly images: ImageService;
  /** v2 E1a (ADR 0042): snapshots (the store, full and change snapshots, retention, verify, restore, rehearsal). */
  readonly snapshots: SnapshotService;
  /** W7a.2 (ADR 0145): where `deploy/backup.sh` keeps the database copies (the Off-site copy page lists them). */
  readonly localCopiesDir: string;
  /** W2a (ADR 0105): the wiki (attached once open, WIKI_ENABLED) and its shadow sync (WIKI_SHADOW_SYNC). */
  readonly wiki: WikiRuntime;
  /** v2 E1a: restore proposals (always proposals) and their follow-ups. */
  readonly restores: Restores;
  /** v2 E1a: restore rehearsals into a throwaway root of a sandbox project. */
  readonly rehearsals: Rehearsals;
  /** v2 E1b (ADR 0043): the off-site copy to Google Drive (its settings, the Google connection, the runner's requests). */
  readonly offsite: OffsiteService;
  /**
   * OPS5 (ADR 0148): the feedback log's export for Google Drive (written here, uploaded by the off-site runner). Started
   * by the server once the wiki is attached (`start`).
   */
  readonly feedbackExport: FeedbackExport;
  /** v3 F3.4 (ADR 0055): the review queue of agents' direct writes at scope `write`. */
  readonly review: ReviewService;
  /** v3 F3.4 (ADR 0055): the owner's revert of a finished direct-write job. */
  readonly reverts: RevertService;
  /** v3 F6a.1: background work actions start (governance re-checks, "Run audit now"), awaited on stop. */
  readonly background: BackgroundRunner;
  /** v3 F5a (ADR 0067, H10): the reconciliation of writes whose outcome is unknown. */
  readonly outcomes: OutcomeReconciler;
  /**
   * OPS4 (ADR 0137): the LegendKeeper-era archive (`npm run db:archive-lk`): its record, the last full snapshot kept, and
   * the answer a reader of an archived job, proposal or journal entry gives.
   */
  readonly lkArchive: LkArchiveView;
  readonly tools: readonly McpToolProvider[];
  /** Tells connected MCP sessions when what is listed changes (`notifications/tools/list_changed`). */
  readonly toolList: ToolListWatch;
  /** v2 B2: the guides, published as MCP resources. */
  readonly resources: readonly McpResourceProvider[];
  readonly instructions: string;
  /** The configuration the components were built from: the environment plus the dashboard's stored settings. */
  readonly config: Config;
  /** The environment's values alone (what clearing a dashboard setting falls back to). */
  readonly envConfig: Config;
  /** v3 F8 (ADR 0073): the Settings page's dashboard values, the environment they sit on, and the restart control. */
  readonly configSettings: ConfigSettingsRuntime;
  /** Drain (bounded), stop the engine, close the governor. Does not close the database. */
  shutdown(drainTimeoutMs?: number): Promise<void>;
  /**
   * CR-2026-11-R3 (fix A): the stop for a restart (SIGTERM; `server.ts` `stopForRestart`). Does not close the database.
   * Every stage is bounded, so it ends well inside systemd's stop timeout.
   */
  stopForRestart(o?: RestartStopOptions): Promise<RestartStopReport>;
  /** CR-2026-11-R3 (fix A): true from the moment a stop for a restart begins (the HTTP layer refuses new requests). */
  readonly restarting: boolean;
}

/** CR-2026-11-R3 (fix A): how long a restart's stop may wait at each stage. */
export interface RestartStopOptions {
  /** How long running jobs have to reach their next step boundary (requests in flight finish). Default 10 s. */
  readonly graceMs?: number;
  /** How long background work (maintenance runs, passes) may take to stop, alongside the grace. Default 10 s. */
  readonly backgroundMs?: number;
  /** How long a job still in a request after the grace may take before it is left to the start-up recovery. 1 s. */
  readonly engineStopMs?: number;
  /** How long the tree's and the asset tree's final stop may take. Default 2 s. */
  readonly treesMs?: number;
}

/** CR-2026-11-R3 (fix A): what a restart's stop did. */
export interface RestartStopReport {
  readonly ms: number;
  /** Jobs parked at a step boundary for the next start. */
  readonly parked: readonly string[];
  /** Jobs still in a request when the grace ran out: the start-up recovery verifies their step before re-sending. */
  readonly stillRunning: readonly string[];
  /** Stages that ran out of time (the stop went on without them). */
  readonly overran: readonly string[];
}

export interface RuntimeOptions {
  readonly config: Config;
  readonly toolsSettings: ToolsSettings;
  /** Already opened and migrated. */
  readonly db: Db;
  readonly version: string;
  /** POLICY_* settings (`loadPolicyConfig()`); defaults when omitted. */
  readonly policySettings?: PolicySettings;
  /** ADMIN_* settings (`loadAdminConfig()`); defaults when omitted. */
  readonly adminSettings?: AdminSettings;
  /** MAINTENANCE_* settings (`loadMaintenanceConfig()`); defaults when omitted. */
  readonly maintenanceSettings?: MaintenanceSettings;
  /** Test seams. */
  readonly clock?: Clock;
  readonly lkTransport?: Transport;
  /**
   * v2 E5 hotfix (ADR 0046): the only registry operations any project's governor may send; anything else is refused
   * before a request. Only the Markdown round trip's read-only runtime sets it. Unset: every operation.
   */
  readonly lkAllowedOperations?: ReadonlySet<string>;
  readonly uploadGuard?: GuardOptions;
  /**
   * Claim the database for this process (ADR 0023: one bridge process per database and project). Default true; the
   * sandbox scripts, which run on a database of their own, may switch it off.
   */
  readonly instanceGuard?: boolean;
  /** Delays before a project whose key could not be checked is checked again (tests). */
  readonly projectRetryMs?: { readonly first: number; readonly max: number };
  /**
   * `unused` (C2d): this runtime keeps no secrets: the sandbox, soak, spike and round-trip scripts run on a temporary
   * database of their own, with the project's key handed to them directly (test/sandbox/target.ts opens the bridge's
   * store itself). Their wrappers deliberately keep `SECRETS_MASTER_KEY` out of every environment, so its absence is
   * expected there and is logged at debug instead of as a warning. Default `required` (the bridge).
   */
  readonly secretStore?: 'required' | 'unused';
  /**
   * v3 F8 (ADR 0073): the process environment the configuration was loaded from (default `process.env`). The Settings
   * page reads registry names from it (never a secret's value), and the `now` settings are worked out from it.
   */
  readonly settingsEnv?: Readonly<Record<string, string | undefined>>;
  /** v3 F8: dashboard values left out at this start because they no longer loaded (names only; from server.ts). */
  readonly droppedSettings?: readonly string[];
  /** The runtime's log level and destination (default: LOG_LEVEL, to stdout). `createBridge` passes the server's. */
  readonly logLevel?: string;
  readonly logStream?: Writable;
  /**
   * v3 F6a.1 (ADR 0061 amendment 1): the watchdog (slow requests, event-loop lag, memory pressure). On by default; its
   * thread, which still speaks while the event loop is blocked, only where asked (the bridge's own start: tests start
   * many runtimes in one process). `false`: none (a test that installs its own).
   */
  readonly watchdog?: false | { readonly thread?: boolean };
  /** v2 E1b test seam: Google's OAuth and Drive endpoints and the fetch that reaches them (default: Google's). */
  readonly googleOAuth?: GoogleOAuthOptions;
}

export function createRuntime(o: RuntimeOptions): Runtime {
  // Chunk 5: settings the owner saved in the dashboard (tool exposure, member admin, journal retention, tier limits,
  // reserve floors) are applied here, on top of the environment. `envConfig` is kept for "reset to default".
  const envConfig = o.config;
  const config = applyStoredSettings(envConfig, o.db);
  // v3 F8 (ADR 0073): the Settings page's dashboard values (`dash.cfg.<KEY>`). The tool settings read the `now` ones on
  // each use, through getters (src/config/live.ts); the rest were applied where the configuration was loaded.
  const settingsEnv = o.settingsEnv ?? process.env;
  const configLive = createLiveOverrides(o.db);
  const toolsSettings = liveToolsSettings(o.toolsSettings, configLive, settingsEnv);
  const hiddenDocumentName = toolsSettings.hiddenDocumentName ?? DEFAULT_HIDDEN_DOCUMENT_NAME;
  const hidden = (name: unknown) => isHiddenDocument(name, hiddenDocumentName);
  const meterStyles = new MeterStyles(o.db);
  const logOptions = { level: o.logLevel ?? config.logLevel, base: { component: 'engine' } };
  const log = o.logStream ? pino(logOptions, o.logStream) : pino(logOptions);
  // CR-2026-11-R3 (R3-65): what background tasks log their start and finish with (task-log.ts).
  const taskLog: TaskLogger = { info: (obj, msg) => log.info(obj, msg) };
  // Signed upload URLs are on another host: the transport sends LegendKeeper's host through the platform fetch
  // and every other host through the SSRF guard. Both stay under the governor.
  // The SSRF guard for every non-LegendKeeper fetch of the tool layer (the signed-URL PUT and an image source URL):
  // port 443 only unless OUTBOUND_EXTRA_PORTS_ALLOWLIST lists host:port (v1.0.1). Test seams may add to it.
  const uploadGuard: GuardOptions = {
    allowedPorts: toolsSettings.outboundExtraPorts ?? new Set<string>(),
    ...(o.uploadGuard ?? {}),
  };
  const imageSettings = toolsSettings.images ?? DEFAULT_IMAGE_SETTINGS;
  const transport = createUploadTransport({
    lkOrigin: new URL(config.lk.baseUrl).origin,
    lk: o.lkTransport ?? defaultTransport,
    ...uploadGuard,
    // v2 D3: anonymous downloads of stored asset files (verification, bytes kept before a delete).
    assetHosts: imageSettings.assetHosts,
  });
  // C2d: a runtime that keeps no secrets (the sandbox scripts) expects no master key; nothing else is quietened.
  const secretsUnused = o.secretStore === 'unused';
  const masterKeyWarnings = new Set([MASTER_KEY_NOT_SET_WARNING, MASTER_KEY_SHORT_WARNING]);
  for (const w of config.warnings) {
    if (secretsUnused && masterKeyWarnings.has(w)) log.debug({}, w);
    else log.warn({}, w);
  }
  // W7a.2 (ADR 0145): a value saved on the Settings page for a retired setting is ignored and kept, with a warning.
  for (const w of retiredSavedWarnings(readConfigOverrides(o.db).ignored)) log.warn({}, w);
  // ADR 0023: exactly one bridge process serves a database (and so its projects). Refuses a second one.
  const guard = o.instanceGuard === false ? null : new InstanceGuard({ db: o.db, taskLog });
  const took = guard?.acquire();
  if (took?.tookOver) {
    log.warn(
      { pid: took.tookOver.pid, host: took.tookOver.hostname },
      'took over the database from a bridge process that is no longer running',
    );
  }
  invalidateTextIndexForVisibility(o.db, hiddenDocumentName, (o.clock ?? systemClock).now());
  // v2 A1: one governor per project (its key's tiers and its project tier), with counts that survive a restart
  // (governor_counters, one row per project). Each project's key is checked below, without blocking start-up.
  // OPS2: the encrypted secret store. A missing or wrong master key only makes the secrets it cannot open unavailable
  // (each affected project is stopped with the reason; the dashboard shows it); nothing here throws.
  const secrets = new SecretStore(o.db, config.secrets, () => (o.clock ?? systemClock).now());
  const storeState = secrets.state();
  if (storeState.problem) {
    if (secretsUnused) log.debug({ keyId: storeState.keyId }, storeState.problem);
    else log.warn({ keyId: storeState.keyId }, storeState.problem);
  }
  // Env keys imported into the store are audited once the policy layer (which holds the audit log) exists; an import
  // made later, at a project's first key check, is audited as it happens.
  const importsToAudit: { project: string; variable: string; hint: string }[] = [];
  let auditImport = (i: { project: string; variable: string; hint: string }): void => {
    importsToAudit.push(i);
  };
  const projects = createProjectRegistry({
    db: o.db,
    config,
    transport,
    secrets,
    onImport: (i) => auditImport(i),
    log: {
      info: (obj, msg) => log.info(obj, msg),
      warn: (obj, msg) => log.warn(obj, msg),
      error: (obj, msg) => log.error(obj, msg),
    },
    ...(o.clock ? { clock: o.clock } : {}),
    ...(o.projectRetryMs ? { retryMs: o.projectRetryMs } : {}),
    ...(o.lkAllowedOperations ? { allowedOperations: o.lkAllowedOperations } : {}),
  });
  const selector = new ProjectSelector(projects, config.lk.requireProjectForWrites);
  const maintenanceSettings = o.maintenanceSettings ?? defaultMaintenanceSettings();
  const policySettings = o.policySettings ?? defaultPolicySettings();
  const policy = createPolicy({
    db: o.db,
    settings: policySettings,
    // The maintenance scheduler's `proposal-expiry` job runs the sweep (chunk 6). With the scheduler switched off the
    // service keeps its own timer, so proposals still expire.
    externalExpirySweep: maintenanceSettings.enabled,
    allowMemberAdmin: config.lk.allowMemberAdmin,
    log,
    ...(o.clock ? { clock: o.clock } : {}),
  });
  // v3 F8 (ADR 0073 decision 7): "Restart the bridge". createBridge attaches the stop-and-exit; this start records a
  // restart the owner asked for before the last exit.
  const restart = createRestartControl({
    db: o.db,
    env: settingsEnv,
    now: () => (o.clock ? o.clock.now() : Date.now()),
    audit: (actor, action, target, before, after) => policy.store.audit(actor, action, target, before, after),
    log,
  });
  const engine = createJobEngine({
    protectRead: protectRawReads(hidden),
    db: o.db,
    projects,
    // W4b.2 (ADR 0121): in primary LegendKeeper is frozen: the engine is read-only whatever the switch says.
    settings: { ...jobsSettingsFrom(config), frozen: config.wiki.mode === 'primary' },
    log,
    policyGate: policy.gate,
    proposalSink: policy.proposals,
    ...(o.clock ? { clock: o.clock } : {}),
    // v2 D1.1 (ADR 0039): the project setting `useEtagVersions` (default on), read when a write's version is wanted.
    etagVersions: (projectId) => projectStore.byId(projectId)?.settings?.useEtagVersions !== false,
    // The image upload's PUT and check. W7a.2 (ADR 0145) withdrew the tools that queued them, but the engine stays until
    // W7a.5: a job or proposal queued before still runs these steps (and the snapshot rehearsal does).
    customSteps: {
      [UPLOAD_PUT_STEP]: createUploadPutHandler({
        // v3 F8: read on each PUT (UPLOAD_PUT_TIMEOUT_MS applies at once).
        get putTimeoutMs() {
          return toolsSettings.upload.putTimeoutMs;
        },
        guard: uploadGuard,
        // v3 F2 (ADR 0049 decision 10): a staged image's bytes, from the image service (created below).
        stagedBytes: (sha) => images.stagedBytes.get(sha),
      }),
      [UPLOAD_VERIFY_STEP]: createUploadVerifyHandler({ assetHosts: imageSettings.assetHosts }),
    },
    autoStart: false,
  });
  engine.start(); // restart-resume: jobs left running by a crash are verified and continued
  // v3 F5a (ADR 0067, H10): every write whose outcome is unknown is read back and settled (applied, not applied,
  // superseded), with back-off for about five minutes; one left from before is swept at start-up. One that cannot be
  // settled becomes the audits' `write_outcome_unknown` finding.
  const outcomes = new OutcomeReconciler({
    db: o.db,
    journal: engine.journal,
    read: (projectId, opId, params) =>
      engine.internalRead(projectId, opId, params, { priority: 'P2', notFoundIsAnswer: true }),
    stepParams: (projectId, jobId, stepNo) =>
      engine.stepRecords(projectId, jobId)?.find((s) => s.stepNo === stepNo)?.params ?? null,
    clock: o.clock ?? systemClock,
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  const detachOutcomes = outcomes.start();
  // OPS2: keys imported from the env file, audited by name and last four characters only.
  auditImport = (i) =>
    policy.store.audit('system', 'project.key_import', i.project, undefined, {
      variable: i.variable,
      keyHint: i.hint,
    });
  for (const i of importsToAudit.splice(0)) auditImport(i);
  // Follows approved proposals' jobs, reconciles proposals left mid-approval by a crash, runs the expiry sweep.
  const detachPolicy = policy.attach(engine);

  // v2 A2: the repository tree. It follows the engine's writes (a re-read after each write that can change the tree,
  // in the same job), resumes a build a restart interrupted, and runs the sweep and check for the scheduler.
  const tree = createTree({
    db: o.db,
    engine,
    projects,
    clock: o.clock ?? systemClock,
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
  });
  // v2 A3: the type registry and taxonomy. Its drift report follows each completed daily check of the tree.
  const registry = createRegistry({
    db: o.db,
    tree,
    engine,
    audit: policy.store,
    now: () => (o.clock ?? systemClock).now(),
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  const detachRegistry = registry.attach();
  tree.attach();
  tree.start();
  engine.setCreatePlacement({
    markStale: (projectId, id) =>
      tree.store.markStale(projectId, [id], 'LegendKeeper could not find it when placing a new page'),
    isStale: (projectId, id) => tree.store.node(projectId, id)?.stale === 1,
    orderFor: (projectId, parentId) => registry.forProject(projectId).orderFor(parentId),
  });
  // v3 F7 (ADR 0070, G3): each character's outfits (the art jobs' record, the owner's seeding and aliases).
  const outfits = new OutfitStore(o.db, () => (o.clock ?? systemClock).now());
  // v2 C1: the bridge's memory of recent page versions, and write_page's in-lock re-planner (section edits whose section
  // is unchanged). Registered before any job can run: the scheduler starts in a microtask, after createRuntime returns.
  const versions = new DocumentVersions(o.db, () => (o.clock ?? systemClock).now());
  const unregisterPlanner = engine.registerPlanner(
    WRITE_PAGE_PLANNER,
    createWritePagePlanner({
      contextFor: (projectId) => pageConverterContext({ tree, registry }, projectId),
      versions,
    }),
  );

  // v2 C2a (ADR 0032): the protected canonical facts guard, asked by the engine at the entry of every request and
  // before every sidebar write inside its lock; and page names for the guard's reasons and the proposals' page-level
  // summaries, from the repository tree.
  const pageName = (projectId: string, resourceId: string): string | null => {
    try {
      return tree.queries.node(projectId, resourceId).data?.displayName ?? null;
    } catch {
      return null;
    }
  };
  policy.proposals.setPageNames(pageName);
  // v3 F2 (ADR 0049 decision 2): a substantial edit also sets its page's Last Major Revision, in the same job and
  // proposal. The planner reads nothing: the tree's sidebar summary says where the row is.
  const unregisterLmr = engine.setLmrPlanner(
    createLmrPlanner({
      settings: (projectId) => projectStore.byId(projectId)?.settings,
      lmrKey: (projectId) => lifecycleFrom(projectStore.byId(projectId)?.settings).fields.lastMajorRevision,
      sidebar: (projectId, pageId) => {
        try {
          return tree.queries.sidebars(projectId, [pageId]).data.get(pageId);
        } catch {
          return undefined;
        }
      },
      pageName,
    }),
  );
  // v2 E6 (ADR 0048): a low-level proposal names the document it touches, from the tree.
  policy.proposals.setDocumentNames((projectId, resourceId, documentId) => {
    try {
      const doc = tree.queries.node(projectId, resourceId).data?.documents.find((d) => d.id === documentId);
      return doc?.name ?? null;
    } catch {
      return null;
    }
  });
  // Read live, so a rule the owner changes on the dashboard applies to the next write.
  const projectStore = new ProjectStore(o.db, () => (o.clock ?? systemClock).now());
  // v2 C2c (ADR 0035): the lifecycle guard beside it: lifecycle changes only through the lifecycle tools (Part 3).
  const treeNode = (projectId: string, id: string) => {
    try {
      return tree.queries.node(projectId, id).data ?? null;
    } catch {
      return null;
    }
  };
  // CR-2026-11-R2 (R2-10): the pages a restore may bring back with the page restored, for both guards (a getter: the
  // snapshot service is made below).
  const restoreSet = restoreSetReader({
    engine,
    snapshots: () => snapshots,
    node: treeNode,
    // R4 A6-02: LIFECYCLE_SET_MAX_PAGES, the most pages under a restored page the guards judge (read on each restore).
    limit: () => toolsSettings.lifecycleSetMaxPages,
    subtree: (projectId, id) => {
      try {
        return tree.queries.subtree(projectId, id, { limit: 1_000 }).data.entries.map((e) => e.node);
      } catch {
        return null;
      }
    },
  });
  const lifecycleGuard = new LifecycleGuard({
    settings: (projectId) => projectStore.byId(projectId)?.settings,
    engine,
    node: treeNode,
    restoreSet,
    // v2 E4 (RV2-1): what a delete recorded of a page (its name, parent and tags), so its restore can be judged.
    deletedPage: (projectId, id) => deletedPageRecord(engine, projectId, id),
    // v3 F2 (ADR 0049 decision 5): else what the newest snapshot holding it says (a page deleted in the app).
    snapshotPage: async (projectId, id) => {
      const s = await snapshotPageState(snapshots, projectId, id);
      return s ? { name: s.name, parentId: s.parentId, tags: s.tags } : null;
    },
    // CR-2026-11-R4 (F2): a job's own pages (its create steps' client-minted ids), also after a restart.
    createdByJob: (projectId, jobId, resourceId) =>
      engine.queries.getJob(projectId, jobId)?.steps.some((s) => {
        if (!['createResource', 'createManyResources', 'createResourceFromTemplate'].includes(s.opId))
          return false;
        if (s.clientIds.includes(resourceId)) return true;
        const body = (s.params?.body ?? {}) as { id?: unknown; resources?: unknown };
        return (
          body.id === resourceId ||
          (Array.isArray(body.resources) &&
            body.resources.some((r) => (r as { id?: unknown } | null)?.id === resourceId))
        );
      }) ?? false,
  });
  const unregisterGuard = engine.setWriteGuard(
    combineGuards(
      // C2d (ADR 0036 decision 5): an approval covers only the pages it listed (checked again inside the lock).
      new PageScopeGuard(),
      new CanonicalGuard({
        settings: (projectId) => projectStore.byId(projectId)?.settings,
        engine,
        pageName,
        // v3 F2 (ADR 0049 decision 5): a deleted page restored is judged by the sidebar its newest snapshot holds.
        restoredPage: async (projectId, id) => {
          const s = await snapshotPageState(snapshots, projectId, id);
          return s ? { name: s.name, rows: s.rows } : null;
        },
        restoreSet,
        // v2 C2b: a cascade delete's pages, from the repository tree (null when the tree cannot answer).
        descendants: (projectId, resourceId) => {
          try {
            const status = tree.queries.status(projectId).status;
            if (status !== 'ready' && status !== 'stale') return null;
            if (!tree.queries.node(projectId, resourceId).data) return null; // not in the tree: listed live
            return tree.queries
              .subtree(projectId, resourceId, { limit: 100_000 })
              .data.entries.map((e) => e.node.id)
              .filter((id) => id !== resourceId);
          } catch {
            return null;
          }
        },
        // v2 C2c: a page's kind (its prefix) and a document's type, for the delete rules of the lifecycle (ADR 0035).
        pageKind: (projectId, resourceId) => {
          try {
            return tree.queries.node(projectId, resourceId).data?.kind ?? null;
          } catch {
            return null;
          }
        },
        documentInfo: (projectId, resourceId, documentId) => {
          try {
            const d = tree.queries
              .node(projectId, resourceId)
              .data?.documents.find((x) => x.id === documentId);
            return d ? { type: d.type, name: d.name } : null;
          } catch {
            return null;
          }
        },
      }),
      lifecycleGuard,
    ),
  );

  // v2 C2c (ADR 0035): the page lifecycle: its settings, the lifecycle record (the bridge.record step) and the link
  // index (followed from every write; swept by the maintenance job).
  const lifecycle = createLifecycle({
    db: o.db,
    engine,
    tree,
    settings: (projectId) => projectStore.byId(projectId)?.settings,
    setSetting: (projectId, key, value) => {
      projects.setSetting(projectId, key, value);
    },
    projectName: (projectId) => projects.nameOf(projectId),
    audit: (actor, action, target, before, after) => policy.store.audit(actor, action, target, before, after),
    now: () => (o.clock ?? systemClock).now(),
    busy: (projectId) => {
      const q = projects.anyClient(projectId)?.governor.snapshot().queues;
      return q !== undefined && q.P1 + q.P2 > 0;
    },
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  const detachLifecycle = lifecycle.attach();
  // v2 D1 (ADR 0038): chronology sync: its settings, the calendar cache, the record and links its jobs write (the
  // bridge.record step), the checks inside the lock, and the chronology check.
  const chronology = createChronology({
    db: o.db,
    engine,
    tree,
    settings: (projectId) => projectStore.byId(projectId)?.settings,
    setSetting: (projectId, key, value) => {
      projects.setSetting(projectId, key, value);
    },
    audit: (actor, action, target, before, after) => policy.store.audit(actor, action, target, before, after),
    now: () => (o.clock ?? systemClock).now(),
    busy: (projectId) => {
      const q = projects.anyClient(projectId)?.governor.snapshot().queues;
      return q !== undefined && q.P1 + q.P2 > 0;
    },
    log: { warn: (obj, msg) => log.warn(obj, msg) },
    // v3 F15 (ADR 0090): the table sizes, read live from the settings registry.
    sizes: () => ({
      warnBytes: toolsSettings.chronologyTableWarnBytes ?? DEFAULT_TABLE_SIZES.warnBytes,
      splitBytes: toolsSettings.chronologyTableSplitBytes ?? DEFAULT_TABLE_SIZES.splitBytes,
      targetBytes: toolsSettings.chronologySplitTargetBytes ?? DEFAULT_TABLE_SIZES.targetBytes,
      targetRows: toolsSettings.chronologySplitTargetRows ?? DEFAULT_TABLE_SIZES.targetRows,
    }),
  });
  const detachChronology = chronology.attach();
  // R4 A5-05: a check a stop left `running` is closed now (ADR 0023: this process alone serves the database), so the
  // dashboard's "Check now" is not refused as already running (409 CHECK_RUNNING) after a restart.
  chronology.store.closeStaleChecks();
  // v3 F15 (ADR 0090): likewise a split: it waits, stopped, for the owner's Resume.
  chronology.splits.closeStale();
  // v2 D2 (ADR 0040): the map-feature checks inside the lock (the compare-and-swap for writes LegendKeeper does not
  // version, and the verify after them). Pure functions; nothing to configure.
  const detachMaps = Object.entries(mapCheckers()).map(([name, fn]) => engine.registerMapChecker(name, fn));

  const characterType = (projectId: string) =>
    registry
      .forProject(projectId)
      .store.listTypes()
      .find((t) => t.placementKind === 'character');

  // v2 A4: the asset tree. It follows the engine's asset writes (a re-read after each, in the same job), resumes a
  // build a restart interrupted, and runs the refresh and check for the scheduler. Placement planning reads both trees.
  const assets = createAssets({
    db: o.db,
    engine,
    projects,
    clock: o.clock ?? systemClock,
    // R4 A6-02: ASSET_URL_RELIST_MS, how long a successful image URL listing stands (read on each check).
    urlRelistMs: () => toolsSettings.assetUrlRelistMs,
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
    tree: tree.queries,
    // The type registry (A3) says where characters live: their asset root folder and their Characters index page.
    characterType: (projectId) => {
      const t = characterType(projectId);
      return t
        ? {
            assetRootFolder: t.assetRootFolder,
            rootIndexId: t.rootIndexId,
            unknownIndexName: t.placement?.unknownIndexName ?? null,
            coreReferenceType: t.placement?.referenceTypes.core ?? null,
          }
        : null;
    },
  });
  assets.attach();
  assets.start();
  // v2 E1a (ADR 0042): the snapshot store, beside the database the runtime was GIVEN (as the images' directory is). It
  // follows every write (change snapshots) and holds D3's kept bytes too (one store, not two).
  const runtimeDbPath = databaseFile(o.db) ?? ':memory:';
  // v2 E1b (ADR 0043): the off-site copy. Its runner is a separate service; the bridge keeps the connection and keys,
  // and leaves it requests in <data dir>/offsite/requests (a private temporary directory for an in-memory database).
  const offsite = new OffsiteService({
    db: o.db,
    secrets,
    publicUrl: config.server.publicUrl,
    requestDir:
      runtimeDbPath === ':memory:'
        ? join(tmpdir(), `lkb-offsite-${process.pid}-${randomBytes(4).toString('hex')}`, 'requests')
        : offsiteRequestDir(runtimeDbPath),
    ...(o.googleOAuth ? { google: o.googleOAuth } : {}),
    now: () => (o.clock ?? systemClock).now(),
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  // v3 F7b (ADR 0071, D6): the derivatives arkona_get_art delivers inline, bounded, on the bridge's disk.
  const artCacheSettings = toolsSettings.artCache ?? DEFAULT_ART_CACHE_SETTINGS;
  const artCache = new ArtCache(
    artCacheDir(artCacheSettings.dir, runtimeDbPath),
    artCacheSettings.maxBytes,
    () => (o.clock ?? systemClock).now(),
  );
  // v3 F6a.1 (ADR 0076 amendment 1): background work an action starts, owned here: debounced where it is a re-check,
  // one run at a time per key, and aborted and awaited before the engine and the database stop. Made before the
  // snapshots: the page index's backfill (ADR 0042 amendment 2) is its work too.
  const background = new BackgroundRunner({
    log: { warn: (obj, msg) => log.warn(obj, msg), debug: (obj, msg) => log.debug(obj, msg) },
    debounceMs: 2_000,
  });
  // W2a (ADR 0105): the wiki, attached by the server once it is open (WIKI_ENABLED). It makes no LegendKeeper request
  // (W7a.3, ADR 0145: the shadow sync that followed the snapshots has gone).
  const wikiRuntime = createWikiRuntime({
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
    imageDir: config.wiki.imageDir,
    imageServing: config.wiki.imageServing,
    // W5a.2 (ADR 0134): thumbnails and art imports keep to the import's conversions at once.
    imageConcurrency: () => toolsSettings.wikiImageConcurrency ?? 2,
    // W7a.4 (ADR 0145): the canon checks' settings (the effective lists: the defaults, less the owner's removals, then
    // their additions).
    canon: {
      eraMap: () => toolsSettings.legacyEraMap ?? DEFAULT_LEGACY_ERA_MAP,
      headings: () => effectiveList('CLEANUP_HEADING_PATTERNS', toolsSettings.cleanupHeadingPatterns),
      phrases: () => effectiveList('CLEANUP_PHRASE_PATTERNS', toolsSettings.cleanupPhrasePatterns),
    },
    // W5a.2 (ADR 0134): the gallery's art import keeps to the image pipeline's limits (no new limit).
    artLimits: () => {
      const s = toolsSettings.images ?? DEFAULT_IMAGE_SETTINGS;
      return {
        maxFileBytes: toolsSettings.upload.maxBytes,
        maxEntries: s.archiveMaxEntries,
        maxTotalBytes: s.archiveMaxUncompressedBytes,
        maxPixels: s.maxPixels,
        maxFrames: s.maxFrames,
        timeoutMs: s.convertTimeoutMs,
      };
    },
    track: (label, p) => void background.track(label, p),
    assetHosts: imageSettings.assetHosts,
    // W4f (ADR 0135): where W3a's trial wiki lived, for the once-only pass that deletes it.
    ...retiredTrialOption(config.wiki.dbPath, runtimeDbPath, settingsEnv.WIKI_TRIAL_DB_PATH),
    // W3b (ADR 0114): who holds the canon (WIKI_MODE).
    mode: config.wiki.mode,
    now: () => (o.clock ?? systemClock).now(),
  });
  // OPS5 (ADR 0148): the feedback log's export for Google Drive, beside the database (none for an in-memory one).
  const feedbackExport = new FeedbackExport({
    path: runtimeDbPath === ':memory:' ? null : feedbackExportPath(runtimeDbPath),
    state: new FeedbackExportDb(o.db, () => (o.clock ?? systemClock).now()),
    enabled: () => toolsSettings.feedbackDriveExport ?? true,
    folder: () => toolsSettings.feedbackDriveFolder ?? 'LK-Bridge feedback',
    wiki: () => {
      const svc = wikiRuntime.wiki();
      if (!svc) return null;
      const slug = projects.agentDefault().name;
      try {
        svc.wiki(slug);
      } catch {
        return null; // no wiki for the project yet
      }
      return { svc, slug };
    },
    version: o.version,
    build: buildIdOf(o.version),
    secrets: () => credentialValues(process.env),
    now: () => (o.clock ?? systemClock).now(),
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
  });
  const snapshots = new SnapshotService({
    db: o.db,
    runner: background,
    engine,
    projects,
    tree,
    settings: toolsSettings.snapshots ?? DEFAULT_SNAPSHOT_SETTINGS,
    assetHosts: imageSettings.assetHosts,
    dbPath: runtimeDbPath,
    imageDir: imageDataDir(imageSettings, runtimeDbPath),
    projectSettings: (projectId) => projectStore.byId(projectId)?.settings ?? {},
    busy: (projectId) => {
      const q = projects.anyClient(projectId)?.governor.snapshot().queues;
      return q !== undefined && q.P1 + q.P2 > 0;
    },
    now: () => (o.clock ?? systemClock).now(),
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
    // W4b.2 (ADR 0121): in primary LegendKeeper is frozen: no change snapshots (the nightly full one goes on).
    changeSnapshots: config.wiki.mode !== 'primary',
    afterFull: async (projectId) => {
      // CR-2026-11-R3 (R3-65): background work: its start and finish in the log, with the memory.
      await loggedTask(taskLog, 'off-site copy after the full snapshot', { project: projectId }, () =>
        offsite.afterFullSnapshot(),
      );
      // W7a.4 (ADR 0145): the audits and the appraisal that followed it have gone.
    },
  });
  // v3 F12 (ADR 0081, D3): a restorable copy before every agent's (and Revert's) page or document delete.
  const detachDeleteCopier = engine.setDeleteCopier(
    createDeleteCopier({
      db: o.db,
      snapshots: () => snapshots,
      now: () => (o.clock ?? systemClock).now(),
      // R4 A6-02: the owner's limit, read on each delete.
      maxPages: () => toolsSettings.deleteCopyMaxPages,
    }),
  );
  void snapshots.start();
  const detachAuditCheckers = [
    engine.registerAsyncChecker(INFOBOX_VERIFY, infoboxVerifier),
    engine.registerRecordHandler((job, _step, params) => {
      const { resourceId, propertyId, itemId, style } = (
        params.body as {
          record: { resourceId: string; propertyId: string; itemId: string; style: unknown };
        }
      ).record;
      meterStyles.record(job.projectId, resourceId, propertyId, itemId, style);
      return { recorded: itemId };
    }, METER_STYLE_STORE),
    // v2 E4 (ADR 0046): block-by-block page writes (write_page on a page the API cannot take back whole, and restores).
    engine.registerChecker(BLOCKWISE_CHECK, blockwiseChecker),
  ];
  // v2 E4: a block-by-block write that stops part-way is undone when the page is exactly as it left it.
  const blockwiseUndo = new BlockwiseUndo({
    engine,
    log: { warn: (obj, msg) => log.warn(obj, msg) },
    background,
  });
  const detachBlockwiseUndo = blockwiseUndo.start();
  // v2 E1a: restores (v3 F12: direct at scope write and as the owner's confirmed action, else proposals); the plan reads the page live at P1 and the tree for names and places.
  const restores = new Restores({
    background,
    db: o.db,
    svc: snapshots,
    engine,
    deps: (projectId) => ({
      svc: snapshots,
      read: snapshots.reader(projectId, 'P1', { wait: false }),
      projectSettings: (pid) => projectStore.byId(pid)?.settings ?? {},
      node: (pid, id) => treeNode(pid, id),
      children: (pid, id) => {
        try {
          return tree.queries.children(pid, id).data.map((n) => ({ id: n.id, rank: n.rank }));
        } catch {
          return [];
        }
      },
      assetLive: (pid, id) => {
        try {
          return assets.queries.asset(pid, id).data !== null;
        } catch {
          return false;
        }
      },
      now: () => (o.clock ?? systemClock).now(),
    }),
    // v2 E5.5: the restore's time once approved, from the project's governor (learned limits, measured write time).
    estimate: (projectId, input) => projects.anyClient(projectId)?.governor.estimate(input),
    now: () => (o.clock ?? systemClock).now(),
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  const detachRestores = restores.attach();
  const rehearsals = new Rehearsals({
    svc: snapshots,
    engine,
    projects: {
      find: (ref) => {
        const p = projects.find(ref);
        return p ? { id: p.id, name: p.name, isSandbox: p.isSandbox, status: p.status } : undefined;
      },
      list: () =>
        projects.list().map((p) => ({ id: p.id, name: p.name, isSandbox: p.isSandbox, status: p.status })),
      client: (id) => projects.client(id),
    },
    projectSettings: (pid) => projectStore.byId(pid)?.settings ?? {},
    now: () => (o.clock ?? systemClock).now(),
    log: { warn: (obj, msg) => log.warn(obj, msg) },
    markSandboxUsed: (pid) => void projects.markSandboxUsed(pid),
  });
  rehearsals.markInterrupted();
  const detachSnapshotCheckers = Object.entries(snapshotMapCheckers()).map(([name, fn]) =>
    engine.registerMapChecker(name, fn as Parameters<JobEngine['registerMapChecker']>[1]),
  );
  const images = createImages({
    // v3 F2 (ADR 0049 decision 10): migrate-staging downloads the old staged images through the project's governor.
    lkFor: (projectId) => projects.client(projectId),
    db: o.db,
    engine,
    assets,
    registry,
    projectSettings: (projectId) => projectStore.byId(projectId)?.settings ?? {},
    upload: toolsSettings.upload,
    images: imageSettings,
    // The database this runtime was GIVEN, never the config's default path (relative to the working directory): the
    // owner's sandbox run of 12 November 2026 resolved `images/` from `./data/bridge.db` in the read-only app folder.
    dbPath: runtimeDbPath,
    keptBytes: snapshots.keptBytes,
    uploadedBytes: (bytes) => snapshots.rememberBytes(bytes),
    proposals: {
      get: (id) => policy.proposals.get(id),
      // v3 F3b (ADR 0052): a setting pack's package takes over a staged image's own pending placement.
      isImagePlacement: (id, stagedId) => policy.proposals.isImagePlacement(id, stagedId),
      supersede: (id, reason) => policy.proposals.supersede(id, reason),
    },
    now: () => (o.clock ?? systemClock).now(),
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
  });
  images.start();

  // v3 F3.4 (ADR 0055): the review of agents' direct writes at scope `write`, and the owner's revert of one.
  const review = new ReviewService({
    db: o.db,
    engine,
    policy: policy.store,
    now: () => (o.clock ?? systemClock).now(),
    pageName,
    documentName: (projectId, resourceId, documentId) => {
      try {
        return (
          tree.queries.node(projectId, resourceId).data?.documents.find((d) => d.id === documentId)?.name ??
          null
        );
      } catch {
        return null;
      }
    },
    folderName: (projectId, id) => {
      if (id === null) return null;
      try {
        return assets.queries.folder(projectId, id).data?.name ?? null;
      } catch {
        return null;
      }
    },
    chronology: chronology.store,
    images,
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  const detachReview = review.attach();
  const reverts = new RevertService({
    background,
    db: o.db,
    engine,
    review,
    policy: policy.store,
    now: () => (o.clock ?? systemClock).now(),
    // R4 B16: the bridge's own lifecycle record, reset with the page.
    lifecycle: {
      markReverted: (projectId, jobId, revertJobId) =>
        lifecycle.store.markReverted(projectId, jobId, revertJobId),
    },
    // v3 F12 (ADR 0081, D3): a deletion LegendKeeper can no longer undo itself, brought back from its copy.
    recreatePages: (projectId, snapshotId, rootId) =>
      recreatePagesFromCopy(
        {
          db: o.db,
          engine,
          restores,
          linksTo: (pid, id) =>
            lifecycle.store.linksTo(pid, id).map((l) => ({ id: l.fromId, name: pageName(pid, l.fromId) })),
        },
        projectId,
        snapshotId,
        rootId,
      ),
    restoreDocument: (projectId, resourceId, documentId, snapshotId) =>
      restoreDocumentOrSay({ engine }, projectId, resourceId, documentId, snapshotId),
    reuploadAsset: (projectId, assetId, before) =>
      reuploadAssetFromKept(
        {
          engine,
          latestSnapshot: (pid) => snapshots.index.snapshots(pid, { limit: 1 })[0]?.id ?? null,
          // R4 A1-21: an upload again run a second time finds the first (an image restore's record).
          lastImageRestore: (pid, assetId) =>
            (o.db
              .prepare(
                `SELECT state, job_id AS jobId FROM snapshot_restores WHERE project_id = ? AND scope = 'image'
                   AND document_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
              )
              .get(pid, assetId) as { state: string; jobId: string | null } | undefined) ?? null,
          restoreImage: (input, origin) =>
            restoreImage(
              imageRestoreDeps({ svc: snapshots, engine, images, assets, tree, projectId: input.projectId }),
              input,
              origin,
            ),
        },
        projectId,
        assetId,
        before,
      ),
    chronology: {
      readiness: (projectId) => {
        const r = chronology.readiness(projectId);
        return r.ok ? { ok: true, config: r.config } : { ok: false, message: r.message };
      },
      calendar: (projectId, calendarId) => chronology.calendar(projectId, calendarId),
      remember: (projectId, definition) => chronology.remember(projectId, definition),
      // v3 F12 follow-up: a link-only chronology change's Revert reads the links.
      store: { links: (projectId, tableDocumentId) => chronology.store.links(projectId, tableDocumentId) },
    },
    images,
    log: { warn: (obj, msg) => log.warn(obj, msg) },
  });
  const detachReverts = reverts.start();
  /**
   * Whether a job has been reverted, is being, or was partly (CR-2026-11-R3, R3-45: a revert job that failed or was
   * cancelled may have put some of it back): it is never continued then (Resume, or a step Retry).
   */
  const revertStateOf = (projectId: string, jobId: string): 'submitted' | 'succeeded' | 'stopped' | null => {
    const row = o.db
      .prepare(`SELECT state FROM job_reverts WHERE project_id = ? AND job_id = ? ORDER BY id DESC LIMIT 1`)
      .get(projectId, jobId) as { state: string } | undefined;
    if (row?.state === 'submitted' || row?.state === 'succeeded') return row.state;
    if (row?.state === 'failed' || row?.state === 'cancelled') return 'stopped';
    return null;
  };
  const unregisterContinueGuard = engine.setContinueGuard((projectId, jobId) => {
    const r = revertStateOf(projectId, jobId);
    return r === 'succeeded'
      ? `Job ${jobId} has been reverted: what it did was undone, so it is not continued. Plan the work again.`
      : r === 'submitted'
        ? `A revert of job ${jobId} is running: it is not continued.`
        : r === 'stopped'
          ? `A revert of job ${jobId} stopped part-way, so some of what it did may be undone already: it is not continued. Look at the revert on the Review page.`
          : null;
  });
  // v3 F7d (ADR 0077, A3): an art set's left-out groups are never re-proposed from the old plan (its Art page's one write
  // and its placements were worked out with them): the agent calls again with those groups, whose images stay staged.
  const detachArtSets = policy.proposals.addHooks({
    refuseRepropose: (original) =>
      (original.tool ?? original.operation?.tool) === 'arkona_add_character_art' &&
      policy.proposals.itemsOf(original.id)?.items.some((i) => i.id.startsWith('art:'))
        ? 'An art set’s left-out groups are not proposed again from the old plan: its placements and its Art page’s one write were worked out with them. Ask the agent to call arkona_add_character_art again with those groups (their images are still staged).'
        : null,
  });
  // CR-2026-11-R3 (R3-37): "Propose these again" puts back the routing lines a partial approval left out.
  const unregisterRouteBack = engine.registerRebaser(ROUTE_BACK_REBASER, routeBackRebaser);

  // Chunk 6: the maintenance scheduler (budget sampler, journal prune, proposal expiry, SQLite optimise). Its state is
  // in SQLite; at most one overdue run per job happens now, before any timer fires.
  // OPS2 (ADR 0112): the database's prunes (budget samples, finished jobs' payloads, retag runs' pages), the vacuum
  // after each, and the measurement of the largest tables for the Maintenance page's Database card.
  const upkeep = new DatabaseUpkeep({
    db: o.db,
    settings: {
      budgetSampleRetentionDays: maintenanceSettings.budgetSampleRetentionDays,
      retagRunsKept: maintenanceSettings.retagRunsKept,
      journal: config.journal,
    },
    now: () => (o.clock ?? systemClock).now(),
  });
  const maintenance = createMaintenance({
    db: o.db,
    upkeep,
    // W7a.2 (ADR 0145): the LegendKeeper jobs W4b.2 and W5a.3 stopped are gone; nothing left here is frozen.
    engine,
    projects,
    policy,
    clock: o.clock ?? systemClock,
    settings: maintenanceSettings,
    expirySweepMs: policySettings.expirySweepMs,
    proposalRetentionMs: policySettings.proposalRetentionMs,
    log: { warn: (obj, msg) => log.warn(obj, msg), info: (obj, msg) => log.info(obj, msg) },
    snapshots,
  });
  maintenance.start();
  // CR-2026-11-R3 (R3-65): the process's memory in the log every 10 minutes (and once at start), so a long run shows which
  // part grows: the V8 heap (used, and what V8 holds for it), memory outside it (Buffers, native), or the resident set.
  const logMemory = () => {
    const m = process.memoryUsage();
    const mb = (n: number) => Math.round(n / 1048576);
    log.info(
      {
        memory: {
          rssMb: mb(m.rss),
          heapUsedMb: mb(m.heapUsed),
          heapTotalMb: mb(m.heapTotal),
          externalMb: mb(m.external),
          arrayBuffersMb: mb(m.arrayBuffers),
        },
      },
      'memory',
    );
  };
  logMemory();
  const memoryTimer = setInterval(logMemory, MEMORY_LOG_MS);
  memoryTimer.unref();
  // v3 F6a.1 (ADR 0061 amendment 1): the next hang names itself (src/observability/watchdog.ts); its thresholds are
  // registry settings read on each check.
  const watchdog =
    o.watchdog === false
      ? null
      : new Watchdog({
          log: { warn: (obj, msg) => log.warn(obj, msg), info: (obj, msg) => log.info(obj, msg) },
          settings: () => ({
            slowRequestWarnMs: toolsSettings.slowRequestWarnMs ?? DEFAULT_WATCHDOG_SETTINGS.slowRequestWarnMs,
            slowRequestRepeatMs:
              toolsSettings.slowRequestRepeatMs ?? DEFAULT_WATCHDOG_SETTINGS.slowRequestRepeatMs,
            eventLoopLagWarnMs:
              toolsSettings.eventLoopLagWarnMs ?? DEFAULT_WATCHDOG_SETTINGS.eventLoopLagWarnMs,
            memoryWarnFraction:
              toolsSettings.memoryWarnFraction ?? DEFAULT_WATCHDOG_SETTINGS.memoryWarnFraction,
          }),
          thread: o.watchdog?.thread === true,
        });
  watchdog?.start();
  // OPS4 (ADR 0137): the LegendKeeper-era archive, for the dashboard and the tools.
  const lkArchive = new LkArchiveView(o.db);
  // W7a.2 (ADR 0145): the tool-call log, made after the tools, for bridge_errors_recent.
  let toolCallLog: ToolCallLog | null = null;
  const toolDeps: ToolDeps = {
    engine,
    lkArchive,
    toolCalls: () => toolCallLog,
    // W5a.3 (ADR 0139): bridge_job_status follows an agent's art import (its batch, ib_…).
    wikiArt: {
      wiki: () => wikiRuntime.wiki(),
      art: () => wikiRuntime.art,
      thumbs: () => wikiRuntime.thumbs,
    },
    projects,
    selector,
    settings: toolsSettings,
    version: o.version,
    principalNames: (ids) => policy.store.describePrincipals(ids),
    // W4d.3 (ADR 0130, BR-006): bridge_info says the wiki's state apart from LegendKeeper's.
    wikiState: () => ({
      enabled: config.wiki.enabled,
      mode: config.wiki.mode,
      primarySince: primarySinceOf(wikiRuntime.wiki()?.db),
    }),
    configuredReadOnly: config.lk.readOnly,
    publicUrl: config.server.publicUrl,
    uploadGuard,
    services: {
      meterStyles,
      auditReveal: (actor, projectId, resourceId, documentId) =>
        policy.store.audit(actor, 'read_document.reveal', documentId, undefined, { projectId, resourceId }),
      tree,
      registry,
      assets,
      outfits,
      artCache,
      versions,
      projectSettings: (projectId) => projectStore.byId(projectId)?.settings ?? {},
      templateKeys: new TemplateKeys(o.db, () => (o.clock ?? systemClock).now()),
      // v2 C2b: factsVersion's memory, and the create tools' operation ids and duplicate-request claims (kept at
      // least as long as the journal).
      factsVersions: new FactsVersions(o.db, () => (o.clock ?? systemClock).now()),
      requests: new RequestRegistry(
        o.db,
        () => (o.clock ?? systemClock).now(),
        Math.max(30, config.journal.retentionDays + 1) * 24 * 3_600_000,
      ),
      // v2 C2c: the page lifecycle (settings, records, the link index).
      lifecycle,
      // v2 D1: chronology sync.
      chronology,
      images,
      snapshots,
      restores,
      // v2 E4: the undo of a block-by-block write that stopped part-way.
      blockwiseUndo,
      // v3 F4c (ADR 0065, design E7): the chapter a promoted lore proposal comes from, in its note.
      proposals: { annotate: (id: string, note: string) => policy.proposals.annotate(id, note) },
    },
  };
  // W7a.2 (ADR 0145 decision 8): besides the wiki's own tools, only the bridge tools a wiki workflow or the guide uses.
  // LegendKeeper's tools (withdrawn in primary since W4b.2, ADR 0121) and the proposal tools went with W7a.2.
  const bridgeTools = createBridgeTools(toolDeps, {
    ...(config.wiki.enabled ? { wiki: () => wikiRuntime.wiki() } : {}),
  });
  const tools: McpToolProvider[] = [
    ...bridgeTools,
    // W2a (ADR 0105): the wiki's read tools, only when WIKI_ENABLED; W3a (ADR 0113): its write tools.
    ...(config.wiki.enabled
      ? [
          ...wikiTools(toolDeps, () => wikiRuntime.wiki(), {
            mode: config.wiki.mode,
            imageDir: () => wikiRuntime.imageDir,
            art: () => wikiRuntime.art,
            thumbs: () => wikiRuntime.thumbs,
          }),
          ...wikiWriteTools(toolDeps, () => wikiRuntime.wiki(), {
            mode: config.wiki.mode,
            sweepCap: () => toolsSettings.wikiSweepNightlyCap ?? 50,
          }),
        ]
      : []),
  ];
  // The owner's report (20 November 2026): a pack approval (or any setting) that changes what is listed tells every
  // connected session (`notifications/tools/list_changed`, sent by the transport); each list is worked out afresh.
  const toolList = new ToolListWatch({
    listed: () =>
      tools
        .filter((t) => {
          if (t.retired === true) return false;
          try {
            return t.listed?.() !== false;
          } catch {
            return false;
          }
        })
        .map((t) => t.name),
    profiles: () =>
      policy.store
        .listProfiles()
        .map((p) => ({ id: p.id, scope: p.scope, showLowLevelTools: p.showLowLevelTools })),
    // CR-2026-11-R4 (LD-03, LD-04): a connection moved to another profile tells its sessions.
    connections: () => policy.store.connectionProfiles(),
  });
  const detachToolList = [
    projects.onChange(() => toolList.poke()),
    policy.store.onChange(() => toolList.poke()),
  ];
  // v2 E3 (ADR 0045): the tool-call log. Its budget probe sums every project's hourly request and write counters, so a
  // call's budget use is how far they moved while it ran (approximate: another call in the same moment counts too).
  const toolCalls: ToolCallLog = new ToolCallLog({
    db: o.db,
    settings: policy.store,
    budget: () => {
      let requests = 0;
      let writes = 0;
      for (const p of projects.list()) {
        if (p.id === null) continue;
        const tiers = projects.anyClient(p.id)?.governor.snapshot().tiers;
        if (!tiers) continue;
        requests += tiers['key-hour'].used;
        writes += tiers['write-hour'].used;
      }
      return { requests, writes };
    },
    ...(o.clock ? { now: () => o.clock!.now() } : {}),
    warn: (message, err) => log.warn({ err }, message),
  });
  toolCallLog = toolCalls;
  // Each project's key is checked now; a project is served from the moment its check passes.
  const ready = projects.verifyAll().catch((err: unknown) => log.error({ err }, 'project checks failed'));
  // v2 E1a: a full snapshot a restart interrupted continues once the projects are served.
  void ready.then(() => snapshots.resumeInterrupted());

  /** CR-2026-11-R3 (fix A): set when a stop for a restart begins. */
  let restarting = false;
  return {
    hiddenDocument: hidden,
    projects,
    secrets,
    selector,
    ready,
    engine,
    policy,
    toolCalls,
    maintenance,
    tree,
    registry,
    assets,
    outfits,
    artCache,
    lifecycle,
    chronology,
    images,
    snapshots,
    localCopiesDir: localCopiesDir(
      (toolsSettings.snapshots ?? DEFAULT_SNAPSHOT_SETTINGS).backupDir,
      runtimeDbPath,
    ),
    wiki: wikiRuntime,
    feedbackExport,
    restores,
    rehearsals,
    offsite,
    review,
    reverts,
    background,
    outcomes,
    lkArchive,
    tools,
    toolList,
    // W7a.2 (ADR 0145): the LegendKeeper-era guides went with the tools they described.
    resources: [],
    // W3b (ADR 0114): in primary, the MCP instructions point to the wiki guide.
    instructions: config.wiki.mode === 'primary' ? WIKI_PRIMARY_INSTRUCTIONS : BRIDGE_INSTRUCTIONS,
    config,
    envConfig,
    configSettings: { live: configLive, env: settingsEnv, restart, dropped: o.droppedSettings ?? [] },
    get restarting() {
      return restarting;
    },
    async stopForRestart(o: RestartStopOptions = {}): Promise<RestartStopReport> {
      const started = Date.now();
      const overran: string[] = [];
      const bounded = async (label: string, p: Promise<unknown>, ms: number): Promise<void> => {
        if (!(await within(p, ms))) overran.push(label);
      };
      restarting = true;
      // 1. Nothing new is accepted (the HTTP layer answers BRIDGE_RESTARTING; the engine refuses submissions); every
      //    job stops at its next step boundary; every lock, slot, governor and budget wait ends at once.
      const parking = engine.stopForRestart(o.graceMs ?? 10_000);
      projects.stopWaits();
      // 2. Background work stops alongside: a build resumes at the next start; a sweep or check in flight ends as
      //    interrupted. The trees keep following writes while jobs reach their boundary.
      const stopping = (async () => {
        // v3 F6a.1: the actions' background work first (a governance re-check, an audit run): aborted and awaited.
        await background.stop(o.backgroundMs ?? 10_000);
        await Promise.allSettled([tree.stopPasses(), assets.stopPasses()]);
        lifecycle.stop();
        chronology.stop();
        // R4 A5-04: the snapshot store's start (its reindex) and the image service's work (the archive worker's pass,
        // the sweeps) are waited for with the rest, inside this bound: each writes the database.
        const stores = [snapshots.stop(), images.stop(), feedbackExport.stop(), wikiRuntime.close()];
        await Promise.allSettled([...stores, maintenance.stop(o.backgroundMs ?? 10_000)]);
      })();
      const { parked, stillRunning } = await parking;
      await bounded(
        'background work',
        stopping,
        Math.max(0, (o.backgroundMs ?? 10_000) - (Date.now() - started)),
      );
      // 3. The rest of the shutdown, each part bounded.
      await windDown({ engineStopMs: o.engineStopMs ?? 1_000, treesMs: o.treesMs ?? 2_000, bounded });
      return {
        ms: Date.now() - started,
        parked,
        stillRunning,
        overran,
      };
    },
    async shutdown(drainTimeoutMs = 20_000) {
      // v3 F6a.1: the actions' background work (a governance re-check after a publication, an audit run): aborted and
      // awaited before anything it uses stops.
      await background.stop(10_000);
      // A build resumes at the next start; a sweep or check in flight ends as interrupted. Writes are still followed
      // while the engine drains, so their re-reads are made (or owed) before the tree stops.
      await tree.stopPasses();
      await assets.stopPasses();
      lifecycle.stop(); // a link sweep in flight stops, to be continued by the next run
      chronology.stop(); // a chronology check in flight stops (the next run starts again)
      // A full snapshot in flight stops after its current read (it continues at the next start).
      const snapshotsStopped = snapshots.stop();
      await maintenance.stop(); // stops cleanly, before the engine and database wind down
      // R4 A5-04: the snapshot store's start (its reindex) and the image service's work (the archive worker's pass, the
      // sweeps, a CLI-requested migrate-staging): each writes the database, so each ends first (bounded).
      await within(Promise.allSettled([snapshotsStopped, images.stop(), feedbackExport.stop()]), 10_000);
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        engine.controls.drain(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, drainTimeoutMs);
        }),
      ]);
      clearTimeout(timer);
      await windDown({});
    },
  };

  /** The end of every shutdown: hooks detached, the engine stopped, the trees stopped, the governors closed. */
  async function windDown(w: {
    readonly engineStopMs?: number;
    readonly treesMs?: number;
    readonly bounded?: (label: string, p: Promise<unknown>, ms: number) => Promise<void>;
  }): Promise<void> {
    const run = (label: string, p: Promise<unknown>, ms: number | undefined) =>
      ms === undefined || !w.bounded ? p : w.bounded(label, p, ms);
    // v3 F6a.1: idempotent (both stops call it first); here for a caller that winds down without either.
    await run('background work', background.stop(2_000), 2_500);
    detachPolicy();
    await run(
      'the engine',
      engine.stop(w.engineStopMs),
      w.engineStopMs === undefined ? undefined : w.engineStopMs + 500,
    );
    unregisterPlanner();
    unregisterGuard();
    unregisterLmr();
    detachLifecycle();
    detachDeleteCopier();
    detachChronology();
    for (const off of detachMaps) off();
    for (const off of detachSnapshotCheckers) off();
    for (const off of detachAuditCheckers) off();
    clearInterval(memoryTimer);
    await watchdog?.stop();
    detachBlockwiseUndo();
    detachReverts();
    detachArtSets();
    unregisterContinueGuard();
    unregisterRouteBack();
    detachOutcomes();
    detachReview();
    detachRestores();
    for (const off of detachToolList) off();
    await run('the repository tree', tree.stop(), w.treesMs);
    detachRegistry();
    await run('the asset tree', assets.stop(), w.treesMs);
    projects.close(); // every governor saves its counts
    guard?.release();
  }
}

/** CR-2026-11-R3 (fix A): true when `p` settled within `ms` (real time), false when the time ran out first. */
async function within(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    p.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, ms));
    }),
  ]);
  clearTimeout(timer);
  return done;
}

/**
 * W4f (ADR 0135): W3a's trial wiki's file, for the once-only pass that deletes it: the retired WIKI_TRIAL_DB_PATH while
 * the env file still names it, else wiki-trial.db beside the wiki's file. Never the wiki's own file or the bridge's.
 */
export function retiredTrialOption(
  wikiPath: string,
  bridgeDbPath: string,
  setting: string | undefined,
): { retiredTrialPath?: string } {
  if (wikiPath === ':memory:') return {};
  const path = setting?.trim() ? setting.trim() : join(dirname(wikiPath), 'wiki-trial.db');
  if (
    resolvePath(path) === resolvePath(wikiPath) ||
    (bridgeDbPath !== ':memory:' && resolvePath(path) === resolvePath(bridgeDbPath))
  )
    return {};
  return { retiredTrialPath: path };
}
