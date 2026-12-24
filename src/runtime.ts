import { localCopiesDir } from './offsite/local-copies.js';
import { type TaskLogger } from './maintenance/task-log.js';
import { ToolListWatch } from './mcp/tool-list.js';
import { pino } from 'pino';
import type { Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { applyStoredSettings } from './admin/index.js';
import type { ConfigSettingsRuntime } from './admin/config-settings.js';
import { createRestartControl } from './admin/restart.js';
import { createLiveOverrides, liveToolsSettings, readConfigOverrides } from './config/live.js';
import { retiredSavedWarnings } from './config/retired.js';
import {
  DEFAULT_IMAGE_SETTINGS,
  defaultMaintenanceSettings,
  defaultPolicySettings,
  MASTER_KEY_NOT_SET_WARNING,
  MASTER_KEY_SHORT_WARNING,
  type AdminSettings,
  type Config,
  type MaintenanceSettings,
  type PolicySettings,
  type ToolsSettings,
} from './config/index.js';
import { databaseFile, type Db } from './db/open.js';
import { defaultTransport, type Clock, type Transport } from './lk/index.js';
import type { McpResourceProvider, McpToolProvider } from './mcp/server.js';
import {
  BRIDGE_INSTRUCTIONS,
  createBridgeTools,
  createUploadTransport,
  type ToolDeps,
} from './mcp/tools/index.js';
import type { GuardOptions } from './mcp/tools/upload-http.js';
import { Watchdog } from './observability/watchdog.js';
import { DiskSpace } from './observability/disk.js';
import { BackgroundRunner } from './background.js';
import { createMaintenance, type Maintenance } from './maintenance/index.js';
import { DatabaseUpkeep } from './maintenance/database.js';
import { createPolicy, type Policy } from './policy/index.js';
import { systemClock } from './lk/index.js';
import { createImages, type ImageService } from './images/service.js';
import { wikiTools } from './mcp/tools/wiki.js';
import { wikiWriteTools } from './mcp/tools/wiki-write.js';
import { WIKI_PRIMARY_INSTRUCTIONS } from './wiki/mode.js';
import { LK_ALLOWED_OPERATIONS } from './lk/allowed.js';
import { lkReadTool } from './mcp/tools/lk-read.js';
import { legendKeeperSentences, mayDraftInLegendKeeper } from './mcp/tools/lk-draft-access.js';
import { lkDraftTool } from './mcp/tools/lk-draft.js';
import { mayReadLegendKeeper } from './mcp/tools/lk-read-access.js';
import { primarySinceOf } from './wiki/freeze.js';
import { LkArchiveView } from './db/lk-archive-record.js';
import { createWikiRuntime, type WikiRuntime } from './wiki/runtime.js';
import { DEFAULT_LEGACY_ERA_MAP } from './config/canon-defaults.js';
import { effectiveList } from './config/layered-lists.js';
import { DEFAULT_SNAPSHOT_SETTINGS, DEFAULT_WATCHDOG_SETTINGS } from './config/tools.js';
import { SecretStore } from './secrets/store.js';
import { OffsiteService } from './offsite/service.js';
import type { GoogleOAuthOptions } from './offsite/google.js';
import { requestDir as offsiteRequestDir } from './offsite/requests.js';
import { FeedbackExportDb, feedbackExportPath } from './offsite/feedback-export.js';
import { FeedbackExport } from './wiki/feedback-export.js';
import { credentialValues } from './config/check.js';
import { buildIdOf } from './mcp/tools-version.js';
import { ToolCallLog } from './toolcalls/index.js';
import {
  InstanceGuard,
  ProjectSelector,
  ProjectStore,
  createProjectRegistry,
  type ProjectRegistry,
} from './projects/index.js';

/**
 * The bridge's working parts, in the order they depend on each other: the projects (each with its governor-backed
 * LegendKeeper client and key), the policy layer, the wiki, maintenance and the MCP tools. `src/server.ts` builds the
 * HTTP side around it. W7a.5 (ADR 0145): the job engine, proposals, the old Review, the snapshot writer and the
 * LegendKeeper models that hung off the engine (tree, registry, assets, lifecycle, chronology and the rest) are gone.
 */

/** CR-2026-11-R3 (R3-65): how often the process's memory is logged ("memory"). */
const MEMORY_LOG_MS = 10 * 60_000;
export interface Runtime {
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
  /** Profiles, the live policy gate and owner commands; pass it to `buildServer({ policy })`. */
  readonly policy: Policy;
  /** v2 E3 (ADR 0045): the log of tool calls (names and sizes only) behind the dashboard's Tool calls page. */
  readonly toolCalls: ToolCallLog;
  /** The maintenance registry, scheduler and owner commands (chunk 6). */
  readonly maintenance: Maintenance;
  /** v2 D3 (ADR 0041), FB-072 (ADR 0149): the binary uploads `wiki_image` takes (slots, rate limits). */
  readonly images: ImageService;
  /** W7a.2 (ADR 0145): where `deploy/backup.sh` keeps the database copies (the Off-site copy page lists them). */
  readonly localCopiesDir: string;
  /** W2a (ADR 0105): the wiki (attached once open, WIKI_ENABLED). */
  readonly wiki: WikiRuntime;
  /** v2 E1b (ADR 0043): the off-site copy to Google Drive (its settings, the Google connection, the runner's requests). */
  readonly offsite: OffsiteService;
  /** BACKUP-1 (issue #321): free space where the databases live, for the Overview's disk line. */
  readonly disk: DiskSpace;
  /**
   * OPS5 (ADR 0148): the feedback log's export for Google Drive (written here, uploaded by the off-site runner). Started
   * by the server once the wiki is attached (`start`).
   */
  readonly feedbackExport: FeedbackExport;
  /** v3 F6a.1: background work actions start, awaited on stop. */
  readonly background: BackgroundRunner;
  /**
   * OPS4 (ADR 0137): the LegendKeeper-era archive (`npm run db:archive-lk`): its record, the last full snapshot kept, and
   * the answer a reader of an archived job, proposal or journal entry gives.
   */
  readonly lkArchive: LkArchiveView;
  readonly tools: readonly McpToolProvider[];
  /** Tells connected MCP sessions when what is listed changes (`notifications/tools/list_changed`). */
  readonly toolList: ToolListWatch;
  /** v2 B2: the guides, published as MCP resources (none since W7a.2). */
  readonly resources: readonly McpResourceProvider[];
  readonly instructions: string;
  /** W6.0 (ADR 0166): the instructions for a profile, when they differ from `instructions` (undefined: the same). */
  readonly instructionsFor?: (profile: string | null, scope: string | null) => string | undefined;
  /** The configuration the components were built from: the environment plus the dashboard's stored settings. */
  readonly config: Config;
  /** The environment's values alone (what clearing a dashboard setting falls back to). */
  readonly envConfig: Config;
  /** v3 F8 (ADR 0073): the Settings page's dashboard values, the environment they sit on, and the restart control. */
  readonly configSettings: ConfigSettingsRuntime;
  /** Stops the background work, maintenance and the images' sweep, and closes the governors. Does not close the database. */
  shutdown(): Promise<void>;
  /**
   * CR-2026-11-R3 (fix A): the stop for a restart (SIGTERM; `server.ts` `stopForRestart`). Does not close the database.
   * Every stage is bounded, so it ends well inside systemd's stop timeout.
   */
  stopForRestart(o?: RestartStopOptions): Promise<RestartStopReport>;
  /** CR-2026-11-R3 (fix A): true from the moment a stop for a restart begins (the HTTP layer refuses new requests). */
  readonly restarting: boolean;
}

/** CR-2026-11-R3 (fix A): how long a restart's stop may wait. */
export interface RestartStopOptions {
  /** How long background work (maintenance runs, the wiki's work) may take to stop. Default 10 s. */
  readonly backgroundMs?: number;
}

/** CR-2026-11-R3 (fix A): what a restart's stop did. */
export interface RestartStopReport {
  readonly ms: number;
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
   * before a request. W6.0 (ADR 0166): unset means `LK_ALLOWED_OPERATIONS` (src/lk/allowed.ts), the key check's, the
   * health check's, lk_read's reads and lk_draft's writes to its own drafts (ADR 0167), until W6 changes that list. Only a
   * test of the governor itself passes another set.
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
  // Chunk 5: settings the owner saved in the dashboard (tier limits, reserve floors) are applied here, on top of the
  // environment. `envConfig` is kept for "reset to default".
  const envConfig = o.config;
  const config = applyStoredSettings(envConfig, o.db);
  // v3 F8 (ADR 0073): the Settings page's dashboard values (`dash.cfg.<KEY>`). The tool settings read the `now` ones on
  // each use, through getters (src/config/live.ts); the rest were applied where the configuration was loaded.
  const settingsEnv = o.settingsEnv ?? process.env;
  const configLive = createLiveOverrides(o.db);
  const toolsSettings = liveToolsSettings(o.toolsSettings, configLive, settingsEnv);
  const logOptions = { level: o.logLevel ?? config.logLevel, base: { component: 'engine' } };
  const log = o.logStream ? pino(logOptions, o.logStream) : pino(logOptions);
  // CR-2026-11-R3 (R3-65): what background tasks log their start and finish with (task-log.ts).
  const taskLog: TaskLogger = { info: (obj, msg) => log.info(obj, msg) };
  // The transport sends LegendKeeper's host through the platform fetch and every other host through the SSRF guard.
  // The SSRF guard for every non-LegendKeeper fetch of the tool layer (an image source URL): port 443 only unless
  // OUTBOUND_EXTRA_PORTS_ALLOWLIST lists host:port (v1.0.1). Test seams may add to it.
  const uploadGuard: GuardOptions = {
    allowedPorts: toolsSettings.outboundExtraPorts ?? new Set<string>(),
    ...(o.uploadGuard ?? {}),
  };
  const imageSettings = toolsSettings.images ?? DEFAULT_IMAGE_SETTINGS;
  const transport = createUploadTransport({
    lkOrigin: new URL(config.lk.baseUrl).origin,
    lk: o.lkTransport ?? defaultTransport,
    ...uploadGuard,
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
    // W6.0 (ADR 0166), W6.0b (ADR 0167): reads, and the writes that build the bridge's own hidden drafts.
    allowedOperations: o.lkAllowedOperations ?? LK_ALLOWED_OPERATIONS,
  });
  const selector = new ProjectSelector(projects, config.lk.requireProjectForWrites);
  const maintenanceSettings = o.maintenanceSettings ?? defaultMaintenanceSettings();
  const policySettings = o.policySettings ?? defaultPolicySettings();
  const now = () => (o.clock ?? systemClock).now();
  const policy = createPolicy({ db: o.db, settings: policySettings, ...(o.clock ? { clock: o.clock } : {}) });
  const removed = policy.connections.removeReplacedOnce();
  if (removed !== null) log.info({ removed }, 'Removed grants replaced by reconnects');
  // v3 F8 (ADR 0073 decision 7): "Restart the bridge". createBridge attaches the stop-and-exit; this start records a
  // restart the owner asked for before the last exit.
  const restart = createRestartControl({
    db: o.db,
    env: settingsEnv,
    now: () => (o.clock ? o.clock.now() : Date.now()),
    audit: (actor, action, target, before, after) => policy.store.audit(actor, action, target, before, after),
    log,
  });
  // OPS2: keys imported from the env file, audited by name and last four characters only.
  auditImport = (i) =>
    policy.store.audit('system', 'project.key_import', i.project, undefined, {
      variable: i.variable,
      keyHint: i.hint,
    });
  for (const i of importsToAudit.splice(0)) auditImport(i);
  // The project settings, read live.
  const projectStore = new ProjectStore(o.db, now);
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
  // BACKUP-1 (issue #321): the Overview's disk line (free space where the databases live, read at most once a minute).
  const disk = new DiskSpace({
    paths: [runtimeDbPath, ...(config.wiki.enabled ? [config.wiki.dbPath] : [])],
    warnGb: () => toolsSettings.diskWarnGb ?? 10,
    now: () => (o.clock ?? systemClock).now(),
    log: { warn: (obj, msg) => log.warn(obj, msg), error: (obj, msg) => log.error(obj, msg) },
  });
  // v3 F6a.1 (ADR 0076 amendment 1): background work an action starts, owned here: debounced where it is a re-check,
  // one run at a time per key, and aborted and awaited before the engine and the database stop.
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
    // Performance review, finding 8: the reader's render cache keeps to its setting's bound.
    renderCacheChars: () => toolsSettings.wikiRenderCacheChars ?? 24_000_000,
    // FB-140 (ADR 0162): the days an image waits in the bin.
    imageBinDays: () => toolsSettings.wikiImageBinDays ?? 7,
    // FB-140 part 2 (ADR 0162 amendment 1): an image deleted for good goes from the off-site copy on Drive too: its
    // fingerprint is left for the off-site runner in a `delete_images` request.
    onImagesDeleted: (shas) => offsite.requestImageDeletions(shas),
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
  // v2 D3 (ADR 0041), FB-072 (ADR 0149): the binary uploads wiki_image's prepare and import use.
  const images = createImages({
    db: o.db,
    projectSettings: (projectId) => projectStore.byId(projectId)?.settings ?? {},
    upload: toolsSettings.upload,
    images: imageSettings,
    // The database this runtime was GIVEN, never the config's default path (relative to the working directory): the
    // owner's sandbox run of 12 November 2026 resolved `images/` from `./data/bridge.db` in the read-only app folder.
    dbPath: runtimeDbPath,
    now,
    log: { info: (obj, msg) => log.info(obj, msg), warn: (obj, msg) => log.warn(obj, msg) },
  });
  images.start();

  // Chunk 6: the maintenance scheduler (budget sampler, connection removal, SQLite optimise, database prune). Its state
  // is in SQLite; at most one overdue run per job happens now, before any timer fires.
  // OPS2 (ADR 0112): the budget samples' prune, the vacuum after it, and the measurement of the largest tables for the
  // Maintenance page's Database card.
  const upkeep = new DatabaseUpkeep({
    db: o.db,
    settings: { budgetSampleRetentionDays: maintenanceSettings.budgetSampleRetentionDays },
    now,
  });
  const maintenance = createMaintenance({
    db: o.db,
    upkeep,
    projects,
    policy,
    clock: o.clock ?? systemClock,
    settings: maintenanceSettings,
    log: { warn: (obj, msg) => log.warn(obj, msg), info: (obj, msg) => log.info(obj, msg) },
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
    publicUrl: config.server.publicUrl,
    uploadGuard,
    services: { images },
  };
  // W7a.2 (ADR 0145 decision 8): besides the wiki's own tools, only the bridge tools a wiki workflow or the guide uses.
  // LegendKeeper's tools (withdrawn in primary since W4b.2, ADR 0121) and the proposal tools went with W7a.2.
  const bridgeTools = createBridgeTools(toolDeps, {
    ...(config.wiki.enabled ? { wiki: () => wikiRuntime.wiki() } : {}),
  });
  const tools: McpToolProvider[] = [
    ...bridgeTools,
    // W6.0 (ADR 0166): reading LegendKeeper again, read-only and for a while, for the profiles LK_READ_PROFILES names.
    lkReadTool(toolDeps),
    // W6.0b (ADR 0167): hidden draft pages in LegendKeeper, for a while, for the profiles LK_DRAFT_PROFILES names.
    lkDraftTool(toolDeps),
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
            enrichmentCap: () => toolsSettings.wikiEnrichmentCap ?? 100,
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
      policy.store.listProfiles().map((p) => ({
        id: p.id,
        scope: p.scope,
        showLowLevelTools: p.showLowLevelTools,
        // W6.0 (ADR 0166): LK_READ_PROFILES decides who is shown lk_read.
        lkRead: mayReadLegendKeeper(toolsSettings, p.label),
        // W6.0b (ADR 0167): LK_DRAFT_PROFILES decides who is shown lk_draft.
        lkDraft: mayDraftInLegendKeeper(toolsSettings, p.label),
      })),
    // CR-2026-11-R4 (LD-03, LD-04): a connection moved to another profile tells its sessions.
    connections: () => policy.store.connectionProfiles(),
  });
  const detachToolList = [
    projects.onChange(() => toolList.poke()),
    policy.store.onChange(() => toolList.poke()),
    // W6.0: a change of LK_READ_PROFILES (or any setting) is compared too.
    configLive.onChange?.(() => toolList.poke()) ?? (() => undefined),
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

  /** CR-2026-11-R3 (fix A): set when a stop for a restart begins. */
  let restarting = false;
  return {
    projects,
    secrets,
    selector,
    ready,
    policy,
    toolCalls,
    maintenance,
    images,
    localCopiesDir: localCopiesDir(
      (toolsSettings.snapshots ?? DEFAULT_SNAPSHOT_SETTINGS).backupDir,
      runtimeDbPath,
    ),
    wiki: wikiRuntime,
    feedbackExport,
    offsite,
    disk,
    background,
    lkArchive,
    tools,
    toolList,
    // W7a.2 (ADR 0145): the LegendKeeper-era guides went with the tools they described.
    resources: [],
    // W3b (ADR 0114): in primary, the MCP instructions point to the wiki guide.
    instructions: config.wiki.mode === 'primary' ? WIKI_PRIMARY_INSTRUCTIONS : BRIDGE_INSTRUCTIONS,
    // W6.0 (ADR 0166), W6.0b (ADR 0167): a profile that may read or draft in LegendKeeper is told so, a sentence each.
    instructionsFor: (profile, scope) => {
      const said = legendKeeperSentences(toolsSettings, profile, scope);
      return said === null
        ? undefined
        : `${config.wiki.mode === 'primary' ? WIKI_PRIMARY_INSTRUCTIONS : BRIDGE_INSTRUCTIONS}\n${said}`;
    },
    config,
    envConfig,
    configSettings: { live: configLive, env: settingsEnv, restart, dropped: o.droppedSettings ?? [] },
    get restarting() {
      return restarting;
    },
    async stopForRestart(o: RestartStopOptions = {}): Promise<RestartStopReport> {
      const started = Date.now();
      const overran: string[] = [];
      const backgroundMs = o.backgroundMs ?? 10_000;
      restarting = true;
      // 1. Nothing new is accepted (the HTTP layer answers BRIDGE_RESTARTING); every governor and budget wait ends.
      projects.stopWaits();
      // 2. Background work stops: the actions' work first (aborted and awaited), then the stores that write the
      //    database (R4 A5-04), and maintenance.
      const stopping = (async () => {
        await background.stop(backgroundMs);
        await Promise.allSettled([
          images.stop(),
          feedbackExport.stop(),
          wikiRuntime.close(),
          maintenance.stop(backgroundMs),
        ]);
      })();
      if (!(await within(stopping, backgroundMs))) overran.push('background work');
      // 3. The rest of the shutdown.
      await windDown();
      return { ms: Date.now() - started, overran };
    },
    async shutdown() {
      // v3 F6a.1: the actions' background work: aborted and awaited before anything it uses stops.
      await background.stop(10_000);
      await maintenance.stop();
      // R4 A5-04: the image service's sweep and the feedback export each write the database, so each ends first.
      await within(Promise.allSettled([images.stop(), feedbackExport.stop()]), 10_000);
      await windDown();
    },
  };

  /** The end of every shutdown: timers stopped, hooks detached, the governors closed, the database released. */
  async function windDown(): Promise<void> {
    clearInterval(memoryTimer);
    await watchdog?.stop();
    for (const off of detachToolList) off();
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
