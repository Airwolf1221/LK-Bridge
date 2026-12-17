/**
 * Dashboard values for registry settings (v3 F8, ADR 0073): stored in `runtime_settings` under `dash.cfg.<KEY>`, as
 * the JSON of a plain value (a number, a boolean or a string) in the setting's base unit.
 *
 * Precedence, the owner's: dashboard value → environment → default. It is applied where the configuration is loaded
 * (`./effective.ts`), so every component sees the effective value without knowing where it came from.
 *
 * Settings marked `applies: 'now'` are also read on each use: {@link liveToolsSettings} gives the tool settings getters
 * that return the current dashboard value, so a change applies at once (ADR 0073 decision 3). The settings that existed
 * before F8 keep their own keys and mechanisms (`src/admin/runtime-settings.ts`, the engine's controls).
 */
import type { Db } from '../db/open.js';
import { CFG_PREFIX, CONFIG_REGISTRY, editableHere, registryEntry, type SettingEntry } from './registry.js';
import {
  DEFAULT_ART_CACHE_SETTINGS,
  DEFAULT_IMAGE_SETTINGS,
  DEFAULT_SNAPSHOT_SETTINGS,
  loadToolsConfig,
  type ToolsSettings,
} from './tools.js';

export type OverrideValue = number | boolean | string;

/** The text a value has as an environment variable (what the loaders parse). */
export function envString(v: OverrideValue): string {
  return typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
}

/** Registry keys a `dash.cfg.` value may exist for: editable here, and not one with its own pre-F8 mechanism. */
export function storesUnderCfg(e: SettingEntry): boolean {
  return editableHere(e) && e.legacy === null && e.scope === 'env';
}

function parseValue(raw: string): OverrideValue | undefined {
  try {
    const v = JSON.parse(raw) as unknown;
    return typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every stored `dash.cfg.` value whose key the registry knows and lets the dashboard store. A row for a bootstrap or
 * secret key, an unknown key, or a value that is not plain JSON is ignored (and reported in `ignored`, names only).
 */
export function readConfigOverrides(db: Pick<Db, 'prepare'>): {
  readonly values: Record<string, OverrideValue>;
  readonly ignored: readonly string[];
} {
  const values: Record<string, OverrideValue> = {};
  const ignored: string[] = [];
  let rows: { key: string; value: string }[];
  try {
    rows = db.prepare("SELECT key, value FROM runtime_settings WHERE key LIKE 'dash.cfg.%'").all() as {
      key: string;
      value: string;
    }[];
  } catch {
    return { values, ignored };
  }
  for (const r of rows) {
    const key = r.key.slice(CFG_PREFIX.length);
    const e = registryEntry(key);
    const v = parseValue(r.value);
    if (!e || !storesUnderCfg(e) || v === undefined) {
      ignored.push(key);
      continue;
    }
    values[key] = v;
  }
  return { values, ignored };
}

/** The environment with the dashboard's values on top (as strings, as the loaders read them). */
export function envWithOverrides(
  env: Readonly<Record<string, string | undefined>>,
  overrides: Readonly<Record<string, OverrideValue>>,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  for (const [k, v] of Object.entries(overrides)) out[k] = envString(v);
  return out;
}

export interface LiveOverrides {
  /** The current dashboard value of `key`, or undefined. */
  get(key: string): OverrideValue | undefined;
  /** The value `key` had when this runtime was built (what the components were built with). */
  atStart(key: string): OverrideValue | undefined;
  /** Every current value. */
  all(): Readonly<Record<string, OverrideValue>>;
  /** Stores (or, with null, removes) one value. Returns the previous one. Validation is the caller's. */
  set(key: string, value: OverrideValue | null, by: string, nowMs: number): OverrideValue | undefined;
  /** Moves on with every change (what cached derived values compare against). */
  version(): number;
}

/** Reads the stored values once (the start), then keeps them in memory; every change is written through. */
export function createLiveOverrides(db: Pick<Db, 'prepare'>): LiveOverrides {
  const start = { ...readConfigOverrides(db).values };
  const current: Record<string, OverrideValue> = { ...start };
  let version = 0;
  return {
    get: (k) => current[k],
    atStart: (k) => start[k],
    all: () => ({ ...current }),
    version: () => version,
    set(key, value, by, nowMs) {
      const before = current[key];
      if (value === null) {
        db.prepare('DELETE FROM runtime_settings WHERE key = ?').run(`${CFG_PREFIX}${key}`);
        delete current[key];
      } else {
        db.prepare(
          `INSERT INTO runtime_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
             updated_by = excluded.updated_by`,
        ).run(`${CFG_PREFIX}${key}`, JSON.stringify(value), nowMs, by);
        current[key] = value;
      }
      version++;
      return before;
    },
  };
}

// --------------------------------------------------------------------------------------- the `now` settings

type Section = 'upload' | 'images' | 'snapshots' | null;

/**
 * Where each `applies: 'now'` tool setting lives in `ToolsSettings` (section, property). Every consumer reads these
 * through the shared settings object on each use (checked when F8 made them `now`, ADR 0073 decision 3), so a getter
 * there is enough.
 */
export const LIVE_TOOL_SETTINGS: Readonly<Record<string, readonly [Section, string]>> = {
  UPLOAD_FETCH_TIMEOUT_MS: ['upload', 'fetchTimeoutMs'],
  UPLOAD_PUT_TIMEOUT_MS: ['upload', 'putTimeoutMs'],
  IMAGE_MAX_PIXELS: ['images', 'maxPixels'],
  IMAGE_MAX_FRAMES: ['images', 'maxFrames'],
  IMAGE_CONVERT_TIMEOUT_MS: ['images', 'convertTimeoutMs'],
  IMAGE_UPLOAD_BODY_TIMEOUT_MS: ['images', 'bodyTimeoutMs'],
  IMAGE_UPLOAD_IDLE_TIMEOUT_MS: ['images', 'idleTimeoutMs'],
  IMAGE_STAGING_REPORT_DAYS: ['images', 'stagingReportDays'],
  IMAGE_STAGING_MAX_DAYS: ['images', 'stagingMaxDays'],
  IMAGE_STAGING_MIN_FREE_GB: ['images', 'stagingMinFreeBytes'],
  ASSET_BYTES_RETENTION_DAYS: ['images', 'keptBytesRetentionDays'],
  IMAGE_ARCHIVE_MAX_ENTRIES: ['images', 'archiveMaxEntries'],
  IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES: ['images', 'archiveMaxUncompressedBytes'],
  IMAGE_STAGED_MAX_BYTES: ['images', 'stagedMaxBytes'],
  SNAPSHOT_MIN_FREE_GB: ['snapshots', 'minFreeBytes'],
  SNAPSHOT_KEEP_FULL_DAYS: ['snapshots', 'keepFullDays'],
  SNAPSHOT_KEEP_WEEKLY: ['snapshots', 'keepWeekly'],
  SNAPSHOT_KEEP_DAYS: ['snapshots', 'keepDays'],
  DELETE_COPY_RETENTION_DAYS: ['snapshots', 'deleteCopyDays'],
  // R4 A6-02: read on each use (the delete copier, the set tools and the restore guards, the image URL check).
  DELETE_COPY_MAX_PAGES: [null, 'deleteCopyMaxPages'],
  LIFECYCLE_SET_MAX_PAGES: [null, 'lifecycleSetMaxPages'],
  ASSET_URL_RELIST_MS: [null, 'assetUrlRelistMs'],
  SNAPSHOT_SOFT_DELETE_DAYS: ['snapshots', 'softDeleteDays'],
  MCP_RESULT_MAX_CHARS: [null, 'resultMaxChars'],
  // v3 F6a.1 (ADR 0076 amendment 1): read on each use by the Reference Type service and the watchdog.
  REFTYPE_BULK_MAX: [null, 'reftypeBulkMax'],
  // v3 F6b (ADR 0079): read on each use by the index classification service.
  INDEX_CLASSIFY_BULK_MAX: [null, 'indexClassifyBulkMax'],
  // v3 F6c (ADR 0080): read on each use by the Nation Subindexes service.
  NATION_SUBINDEX_BULK_MAX: [null, 'nationSubindexBulkMax'],
  // v3 F10 (ADR 0078): read each time a change snapshot schedules the chronology check.
  CHRONOLOGY_CHECK_DELAY_MS: [null, 'chronologyCheckDelayMs'],
  // v3 F14 (ADR 0084): read on each run of the chronology prose check.
  CHRONOLOGY_PROSE_DURATION_MIN_YEARS: [null, 'chronologyProseDurationMinYears'],
  // v3 F15 (ADR 0090): read on each chronology check and each split plan.
  CHRONOLOGY_TABLE_WARN_BYTES: [null, 'chronologyTableWarnBytes'],
  CHRONOLOGY_TABLE_SPLIT_BYTES: [null, 'chronologyTableSplitBytes'],
  CHRONOLOGY_SPLIT_TARGET_BYTES: [null, 'chronologySplitTargetBytes'],
  CHRONOLOGY_SPLIT_TARGET_ROWS: [null, 'chronologySplitTargetRows'],
  // v3 F5b.1 (ADR 0068 amendment 1): read on each budget check of an automation run.
  AUTOMATION_BUDGET_MAX_WAIT_SECONDS: [null, 'automationBudgetMaxWaitSeconds'],
  AUTOMATION_RUN_MAX_MINUTES: [null, 'automationRunMaxMinutes'],
  AUTOMATION_CAP_PER_CODE: [null, 'automationCapPerCode'],
  AUTOMATION_CAP_PER_RUN: [null, 'automationCapPerRun'],
  SLOW_REQUEST_WARN_MS: [null, 'slowRequestWarnMs'],
  SLOW_REQUEST_REPEAT_MS: [null, 'slowRequestRepeatMs'],
  EVENT_LOOP_LAG_WARN_MS: [null, 'eventLoopLagWarnMs'],
  MEMORY_WARN_FRACTION: [null, 'memoryWarnFraction'],
  ART_CALL_MAX_IMAGES: [null, 'artCallMaxImages'],
  ART_CALL_MAX_GROUPS: [null, 'artCallMaxGroups'],
  // v3 F13 (ADR 0083, C1): read on each arkona_create_owner call with `owners`.
  PACK_CREATE_OWNER_BATCH_MAX: [null, 'packCreateOwnerBatchMax'],
  // A1 (ADR 0101): read on each re-check of a finding and each findings listing.
  AUDIT_RECHECK_MAX_PAGES: [null, 'auditRecheckMaxPages'],
  // M1 (ADR 0093): read on each add_map_tab call that copies features.
  MAP_TAB_COPY_MAX_FEATURES: [null, 'mapTabCopyMaxFeatures'],
  INCONSISTENCY_REPORTS_PER_RUN_MAX: [null, 'inconsistencyReportsPerRunMax'],
  // I1.2 (ADR 0097): read on each sweep report, declaration, scan, clean-up call and page write.
  INCONSISTENCY_QUESTIONS_PER_RUN_MAX: [null, 'inconsistencyQuestionsPerRunMax'],
  RETIRED_TERM_STOPLIST: [null, 'retiredTermStoplist'],
  RETIRED_TERM_MIN_LENGTH: [null, 'retiredTermMinLength'],
  LEGACY_ERA_MAP: [null, 'legacyEraMap'],
  CLEANUP_HEADING_PATTERNS: [null, 'cleanupHeadingPatterns'],
  CLEANUP_PHRASE_PATTERNS: [null, 'cleanupPhrasePatterns'],
  CLEANUP_SMALL_EDIT_MAX_WORDS: [null, 'cleanupSmallEditMaxWords'],
  CANON_ONLY_LINT: [null, 'canonOnlyLint'],
  CLEANUP_EDITS_PER_RUN_MAX: [null, 'cleanupEditsPerRunMax'],
  CLEANUP_PROPOSALS_PER_RUN_MAX: [null, 'cleanupProposalsPerRunMax'],
  // I1.1 (ADR 0096): read on each use of the sweeps' cache.
  INCONSISTENCY_CACHE_MAX_PASSAGES: [null, 'inconsistencyCacheMaxPassages'],
  // W2a.1 (ADR 0106): the wiki import reads these itself on each run (the command has no runtime), from the stored value.
  WIKI_IMPORT_GUARD_MIN_PAGES: [null, 'wikiImportGuardMinPages'],
  WIKI_IMPORT_MAX_GOVERNANCE_SHARE: [null, 'wikiImportMaxGovernanceShare'],
  WIKI_IMPORT_MAX_DISPOSITION_SHARE: [null, 'wikiImportMaxDispositionShare'],
  // W2b (ADR 0108): read by the import's image pass on each run.
  WIKI_IMAGE_CONCURRENCY: [null, 'wikiImageConcurrency'],
  // W4b.2 (ADR 0121): read by wiki_sweep each time it starts a night's run.
  WIKI_SWEEP_NIGHTLY_CAP: [null, 'wikiSweepNightlyCap'],
  // W5a.3 (ADR 0139): read by wiki_image's import on each call.
  WIKI_ART_IMPORT_MAX_IMAGES: [null, 'wikiArtImportMaxImages'],
  WIKI_ART_IMPORT_MAX_BYTES: [null, 'wikiArtImportMaxBytes'],
  // OPS5 (ADR 0148): read by the bridge on each write of the feedback export, and by the off-site runner at each start.
  FEEDBACK_DRIVE_EXPORT: [null, 'feedbackDriveExport'],
  FEEDBACK_DRIVE_FOLDER: [null, 'feedbackDriveFolder'],
};

/** The registry's `now` settings that are read through {@link liveToolsSettings} (the rest are the pre-F8 ones). */
export const LIVE_KEYS: readonly string[] = CONFIG_REGISTRY.filter(
  (e) => e.applies === 'now' && e.legacy === null && e.scope === 'env',
).map((e) => e.key);

/**
 * The tool settings with a getter for each `now` setting. A setting whose dashboard value is the one the runtime was
 * built with reads the built value; one changed since is worked out again, as the loader would at a start, from the
 * environment and the current dashboard values (cached until the next change). A value that no longer loads (it was
 * validated when stored, so only a changed environment could do this) falls back to the built value.
 */
export function liveToolsSettings(
  base: ToolsSettings,
  live: LiveOverrides,
  env: Readonly<Record<string, string | undefined>>,
): ToolsSettings {
  let cache: { version: number; settings: ToolsSettings | null } | null = null;
  const fresh = (): ToolsSettings | null => {
    if (cache?.version !== live.version()) {
      let settings: ToolsSettings | null;
      try {
        settings = loadToolsConfig(envWithOverrides(env, live.all()));
      } catch {
        settings = null;
      }
      cache = { version: live.version(), settings };
    }
    return cache.settings;
  };
  const sections = {
    upload: { ...base.upload },
    images: { ...(base.images ?? DEFAULT_IMAGE_SETTINGS) },
    snapshots: { ...(base.snapshots ?? DEFAULT_SNAPSHOT_SETTINGS) },
  };
  const top: Record<string, unknown> = {
    ...base,
    artCache: base.artCache ?? DEFAULT_ART_CACHE_SETTINGS,
  };
  for (const [key, [section, prop]] of Object.entries(LIVE_TOOL_SETTINGS)) {
    const target = (section === null ? top : sections[section]) as Record<string, unknown>;
    let built = target[prop];
    Object.defineProperty(target, prop, {
      enumerable: true,
      configurable: false,
      get: () => {
        if (live.get(key) === live.atStart(key)) return built;
        const f = fresh();
        if (!f) return built;
        const from = (section === null ? f : f[section]) as unknown as Record<string, unknown> | undefined;
        return from?.[prop] ?? built;
      },
      // An in-process assignment (a test seam, as before F8) replaces the built value.
      set: (v: unknown) => {
        built = v;
      },
    });
  }
  top.upload = sections.upload;
  top.images = sections.images;
  top.snapshots = sections.snapshots;
  return top as unknown as ToolsSettings;
}
