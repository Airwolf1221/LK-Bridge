/**
 * Settings of the MCP tool layer (src/mcp/tools). Parsed from its own environment variables, like
 * `loadAuthConfig`, so the main config schema is untouched. `MCP_EXPOSE_PER_OP_TOOLS` stays in the main config
 * (`config.mcp.exposePerOpTools`).
 *
 * Values are only read inside functions, because `./index.ts` re-exports this module (import cycle, as in lk.ts).
 */
import * as z from 'zod';
import { ConfigError } from './index.js';
import { DEFAULT_LK_ASSET_HOSTS } from '../lk/constants.js';
import { type OutboundPortAllowlist, parseOutboundPortAllowlist } from '../auth/ports.js';
import { bool, fraction, intFrom, numberFrom } from './schema-helpers.js';
import { DEFAULT_LEGACY_ERA_MAP, parseEraMapSafe } from './canon-defaults.js';
import { EMPTY_LAYERED_TEXT, listSettingIssue } from './layered-lists.js';

/**
 * C1.2 (ADR 0100): a list setting layered over its defaults. The value is text: `{"add":[…],"remove":[…]}` (the
 * default: nothing added or removed), or a plain list, read as a full list. Read only through `effectiveList`.
 */
const layeredListField = (key: string) =>
  z
    .string()
    .max(200_000)
    .default(EMPTY_LAYERED_TEXT)
    .superRefine((v, ctx) => {
      const issue = listSettingIssue(key, v);
      if (issue !== null) ctx.addIssue({ code: 'custom', message: issue });
    });

/** HIDDEN_DOCUMENT_NAME's default (ADR 0086). */
export const DEFAULT_HIDDEN_DOCUMENT_NAME = 'Hidden';

/** The tool layer's schema (`loadToolsConfig`). Exported for the settings registry (v3 F8, ADR 0073). */
export const TOOLS_ENV_SCHEMA = z.object({
  HIDDEN_DOCUMENT_NAME: z.string().trim().min(1).max(500).default(DEFAULT_HIDDEN_DOCUMENT_NAME),
  /** Largest image the bridge will upload (decoded bytes), from base64 or a URL. */
  UPLOAD_MAX_BYTES: intFrom(10 * 1024 * 1024, 1024, 100 * 1024 * 1024),
  /** `lk_upload_image` may fetch a public https URL. Set false to accept base64 only. */
  UPLOAD_ALLOW_URL_SOURCE: bool(true),
  /** Deadline for fetching an image from a URL (DNS, connect, TLS and body). */
  UPLOAD_FETCH_TIMEOUT_MS: intFrom(15_000, 1_000, 120_000),
  /**
   * Per-attempt deadline of the signed-URL PUT (the image upload itself). Its own setting: a large image on a slow
   * link needs longer than the governor's 30-second LegendKeeper request timeout. 5 s to 10 minutes.
   */
  UPLOAD_PUT_TIMEOUT_MS: intFrom(120_000, 5_000, 600_000),
  /** A tool result longer than this many characters is stored as a job artefact and returned as a handle. */
  MCP_RESULT_MAX_CHARS: intFrom(40_000, 4_000, 400_000),
  /** `host:port` pairs the image fetch and the upload PUT may use besides 443 (v1.0.1). Parsed below. */
  OUTBOUND_EXTRA_PORTS_ALLOWLIST: z.string().optional(),
  // ---- v2 D3 (ADR 0041): the image pipeline
  /** Most pixels an image may have, all frames together (sharp's `limitInputPixels`). About 100 megapixels. */
  IMAGE_MAX_PIXELS: intFrom(100_000_000, 1_000, 1_000_000_000),
  /** Most frames an animation may have. */
  IMAGE_MAX_FRAMES: intFrom(300, 1, 10_000),
  /** Time limit of one conversion. */
  IMAGE_CONVERT_TIMEOUT_MS: intFrom(60_000, 1_000, 600_000),
  /** Conversions that may run at once (each holds a decoded image in memory). */
  IMAGE_CONVERT_CONCURRENCY: intFrom(1, 1, 4),
  /**
   * The bridge's private image directory: the binary endpoint's temporary files (`upload-tmp/`) and the bytes kept
   * before an asset is deleted (`kept-bytes/`). Default: `images/` next to the database (DB_PATH's directory).
   */
  IMAGE_DATA_DIR: z.string().min(1).optional(),
  /**
   * v3 F7c (ADR 0075, Z3): a runaway brake only, per connection (principal) per hour: images staged on the server,
   * accepted binary uploads and `prepare_image_upload` calls (each counted on its own). The real limit is
   * IMAGE_STAGED_MAX_BYTES.
   */
  IMAGE_UPLOAD_RATE_PER_PRINCIPAL: intFrom(1000, 1, 100_000),
  /**
   * v3 F7c (Z3): requests to the binary endpoint per client address per hour that fail authentication or are refused
   * before it; an authenticated request is not counted.
   */
  IMAGE_UPLOAD_RATE_PER_IP: intFrom(60, 1, 100_000),
  // ---- v3 F7c (ADR 0075, Z2, Z3): image archives
  /** Most entries an image archive may hold (its central directory's count, folders and skipped files included). */
  IMAGE_ARCHIVE_MAX_ENTRIES: intFrom(300, 1, 10_000),
  /** Most bytes an image archive may unpack to, every entry together (also the largest archive file accepted). */
  IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES: intFrom(2 * 1024 ** 3, 1024 * 1024, 20 * 1024 ** 3),
  /** The total size of the images staged on the bridge's server: a staging past it is held (an archive) or refused. */
  IMAGE_STAGED_MAX_BYTES: intFrom(5 * 1024 ** 3, 1024 * 1024, 1024 ** 4),
  /** Deadline for receiving a whole upload body, and the longest silence within it (slow-loris). */
  IMAGE_UPLOAD_BODY_TIMEOUT_MS: intFrom(120_000, 5_000, 1_800_000),
  IMAGE_UPLOAD_IDLE_TIMEOUT_MS: intFrom(15_000, 1_000, 300_000),
  /** Staged images older than this are reported on the dashboard (never removed automatically). */
  IMAGE_STAGING_REPORT_DAYS: intFrom(30, 1, 3650),
  // v3 F2 (ADR 0049 decision 10): an unplaced image staged on the server is removed after this many days, a week after
  // the dashboard first warned (per project on the Projects page: imageStagingMaxDays); and the image store keeps this
  // much free disk (a new staging upload is refused below it).
  IMAGE_STAGING_MAX_DAYS: intFrom(90, 1, 3650),
  IMAGE_STAGING_MIN_FREE_GB: numberFrom(5, 0, 100_000),
  /** How long the bytes kept before an asset delete are kept. */
  ASSET_BYTES_RETENTION_DAYS: intFrom(90, 1, 3650),
  /**
   * The hosts LegendKeeper serves asset files from; the bridge downloads (GET, no credentials) only from these, and a
   * download's redirect is followed only to one of them. Default (v2 E5.2): assets and assets2.legendkeeper.com.
   */
  LK_ASSET_HOSTS: z.string().default(DEFAULT_LK_ASSET_HOSTS.join(',')),
  // ---- v3 F7b (ADR 0071, D6): the derivatives arkona_get_art delivers inline
  /** The art cache's directory. Default: `art-cache/` next to the database (DB_PATH's directory). */
  ART_CACHE_DIR: z.string().min(1).optional(),
  /** The most the art cache holds, in MB; the least recently used entries go first. */
  ART_CACHE_MAX_MB: intFrom(500, 1, 1_000_000),
  // ---- v3 F7d (ADR 0077, A1): one arkona_add_character_art call with `groups`
  /** The most images one groups call may carry, every group together. */
  ART_CALL_MAX_IMAGES: intFrom(120, 1, 1000),
  /** The most groups (design pieces, outfits) one groups call may carry. */
  ART_CALL_MAX_GROUPS: intFrom(40, 1, 200),
  // ---- v3 F13 (ADR 0083, C1): arkona_create_owner's batch form
  /** The most owners one arkona_create_owner call with `owners` may make. */
  PACK_CREATE_OWNER_BATCH_MAX: intFrom(25, 1, 100),
  // ---- A1 (ADR 0101): the audits' re-check
  /** The most pages one "Re-check" of a finding reads live; a finding involving more offers "Run this check now". */
  AUDIT_RECHECK_MAX_PAGES: intFrom(25, 1, 500),
  // M1 (ADR 0093): the most features one add_map_tab call copies into its new tab (one job).
  MAP_TAB_COPY_MAX_FEATURES: intFrom(2000, 1, 10000),
  // ---- I1 (ADR 0094): agents' sweeps for inconsistencies
  /** The most inconsistencies one agent may report in one sweep run. */
  INCONSISTENCY_REPORTS_PER_RUN_MAX: intFrom(20, 1, 1_000),
  // ---- I1.2 (ADR 0097): sweeps that decide, agents' retired descriptions, legacy era dates, the current-canon clean-up
  /** The most questions (reports the rules cannot decide) one agent may ask in one sweep run. */
  INCONSISTENCY_QUESTIONS_PER_RUN_MAX: intFrom(10, 1, 1_000),
  /**
   * Terms too generic for a retired description, refused whoever declares them. C1.2 (ADR 0100): layered over the
   * defaults (`{"add":[…],"remove":[…]}`); a plain comma-separated line or JSON array is still read, as a full list.
   */
  RETIRED_TERM_STOPLIST: layeredListField('RETIRED_TERM_STOPLIST'),
  /** The shortest retired term (characters, without spaces). */
  RETIRED_TERM_MIN_LENGTH: intFrom(4, 1, 40),
  /** The archive's era notation mapped to the calendar's ages (`1E=<3A` counts backwards from the start of 3A). */
  LEGACY_ERA_MAP: z
    .string()
    .max(500)
    .default(DEFAULT_LEGACY_ERA_MAP)
    .refine((v) => parseEraMapSafe(v) !== null, { message: 'LEGACY_ERA_MAP: not a valid era map' }),
  /** The clean-up's heading patterns (regular expressions, matched without case), layered over the defaults (C1.2). */
  CLEANUP_HEADING_PATTERNS: layeredListField('CLEANUP_HEADING_PATTERNS'),
  /** The clean-up's design-history phrase patterns, layered over the defaults (C1.2). */
  CLEANUP_PHRASE_PATTERNS: layeredListField('CLEANUP_PHRASE_PATTERNS'),
  /** The most words one small clean-up edit may remove from a page (beyond it the edit is a proposal). */
  CLEANUP_SMALL_EDIT_MAX_WORDS: intFrom(60, 1, 1_000),
  /** The write-time "current canon only" lint: off, warn (findings in the result) or refuse. */
  CANON_ONLY_LINT: z.enum(['off', 'warn', 'refuse']).default('warn'),
  /** The most small clean-up edits one agent may make in one run. */
  CLEANUP_EDITS_PER_RUN_MAX: intFrom(30, 1, 1_000),
  /** The most clean-up proposals one agent may make in one run. */
  CLEANUP_PROPOSALS_PER_RUN_MAX: intFrom(15, 1, 1_000),
  /** I1.1: the most passages the sweeps keep cached (their subjects' passages and the pages'), across projects. */
  INCONSISTENCY_CACHE_MAX_PASSAGES: intFrom(50_000, 0, 2_000_000),
  // ---- W2a.1 (ADR 0106): the wiki import's sanity guard (read by the import itself, from the Settings page or the env)
  /** The guard judges a project of more than this many pages. */
  WIKI_IMPORT_GUARD_MIN_PAGES: intFrom(100, 0, 10_000_000),
  /** An import refuses when governance would claim more than this share of the pages. */
  WIKI_IMPORT_MAX_GOVERNANCE_SHARE: fraction(0.05),
  /** An import refuses when one disposition would take more than this share of the pages. */
  WIKI_IMPORT_MAX_DISPOSITION_SHARE: fraction(0.9),
  /** W2b (ADR 0108): image conversions the wiki import runs at once (each holds one decoded image in memory). */
  WIKI_IMAGE_CONCURRENCY: intFrom(2, 1, 4),
  /** W4b.2 (ADR 0121): the most entities one night's sweep hands out for review. */
  WIKI_SWEEP_NIGHTLY_CAP: intFrom(50, 1, 1000),
  /** W5a.3 (ADR 0139): the most images one call of wiki_image's import brings in. */
  WIKI_ART_IMPORT_MAX_IMAGES: intFrom(20, 1, 100),
  /** W5a.3 (ADR 0139): the most bytes (decoded) one call of wiki_image's import brings in, all its images together. */
  WIKI_ART_IMPORT_MAX_BYTES: intFrom(64 * 1024 * 1024, 1024 * 1024, 1024 * 1024 * 1024),
  // ---- OPS5 (ADR 0148): the feedback log's export on Google Drive, for build sessions
  /** Whether the bridge writes the feedback log's export and the off-site runner uploads it. */
  FEEDBACK_DRIVE_EXPORT: bool(true),
  /** The top-level Drive folder the export goes into (one name; never the off-site copy's folder). */
  FEEDBACK_DRIVE_FOLDER: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine(
      (v) => !/[/\\:*?"<>|]/.test(v) && ![...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
      'One folder name, without "/", "\\", ":" or control characters',
    )
    .refine((v) => v !== '.' && v !== '..', 'Not "." or ".."')
    .default('LK-Bridge feedback'),
  // ---- v2 E1a (ADR 0042): the snapshot store
  /** The snapshot store's directory (objects, manifests). Default: `snapshots/` next to the database. */
  SNAPSHOT_DIR: z.string().min(1).optional(),
  /**
   * R4 A6-01: the database copies' directory (deploy/backup.sh writes them; deploy/offsite.sh and the Snapshots page read
   * them). Default: `backups/` next to the database, as backup.sh's own.
   */
  BACKUP_DIR: z.string().min(1).optional(),
  /** A full snapshot is refused rather than leave less than this much free space (GiB, as `df -h` shows it). */
  SNAPSHOT_MIN_FREE_GB: numberFrom(10, 0, 100_000),
  /** Days every full snapshot is kept (they are nightly). */
  SNAPSHOT_KEEP_FULL_DAYS: intFrom(30, 1, 3650),
  /** After those days, weeks one full snapshot a week is kept (the latest of each ISO week). */
  SNAPSHOT_KEEP_WEEKLY: intFrom(8, 0, 520),
  /** Days change snapshots are kept. */
  SNAPSHOT_KEEP_DAYS: intFrom(30, 1, 3650),
  // v3 F12 (ADR 0081): the copy kept before an agent's delete (a change snapshot of the pages) is kept this many days.
  DELETE_COPY_RETENTION_DAYS: intFrom(90, 1, 3650),
  // R4 A6-02: limits an owner can meet, as settings. The most pages one cascade's delete copy holds (a larger cascade is
  // refused: delete it in parts); the most pages one set change (subtree: true) or one restored set handles; how long a
  // successful image URL listing stands before the next one.
  DELETE_COPY_MAX_PAGES: intFrom(1000, 1, 10000),
  LIFECYCLE_SET_MAX_PAGES: intFrom(100, 1, 1000),
  ASSET_URL_RELIST_MS: intFrom(5 * 60_000, 60_000, 60 * 60_000),
  /**
   * How long LegendKeeper is taken to keep a deleted page restorable (its soft delete): a restore of a page deleted more
   * recently than this undeletes it; an older one is recreated from the snapshot. LegendKeeper does not publish it.
   */
  SNAPSHOT_SOFT_DELETE_DAYS: intFrom(30, 1, 3650),
  // ---- v3 F6a.1 (ADR 0076 amendment 1, ADR 0061 amendment 1): bounds, and the warnings that name a hang
  /** The most Reference Type rows one "Accept all confident suggestions" decides (one request, one transaction). */
  REFTYPE_BULK_MAX: intFrom(500, 1, 5000),
  // ---- v3 F6b (ADR 0079): the index classification's bulk approve
  /** The most index rows one "Approve all as proposed" decides (one request, one transaction). */
  INDEX_CLASSIFY_BULK_MAX: intFrom(500, 1, 5000),
  // ---- v3 F6c (ADR 0080): the Nation Subindexes page's "for every page with this name"
  /** The most nation children one "Map to a role, for every page with this name" decides (one request, one transaction). */
  NATION_SUBINDEX_BULK_MAX: intFrom(500, 1, 5000),
  // ---- v3 F10 (ADR 0078): the chronology repaired soon after an edit
  /**
   * How long after the last change snapshot that touched a chronology document (the Main table, an age table or an age
   * timeline) the project's chronology check runs (debounced: a burst of edits is one check).
   */
  CHRONOLOGY_CHECK_DELAY_MS: intFrom(600_000, 1_000, 86_400_000),
  // ---- v3 F14 (ADR 0084): the chronology prose check
  /** Durations and ages in prose at or above this many years are listed for review (report only). */
  CHRONOLOGY_PROSE_DURATION_MIN_YEARS: intFrom(1_000, 1, 1_000_000),
  // ---- v3 F15 (ADR 0090): multi-table chronology ages
  /** An age table document past this size (bytes, as a whole-document write sends it) is reported as growing large. */
  CHRONOLOGY_TABLE_WARN_BYTES: intFrom(409_600, 10_240, 1_048_576),
  /** An age table document past this size (bytes) is due to be split (half LegendKeeper's 1 MB request cap). */
  CHRONOLOGY_TABLE_SPLIT_BYTES: intFrom(512_000, 10_240, 1_048_576),
  /** The split plan aims for parts of at most this size (bytes) ... */
  CHRONOLOGY_SPLIT_TARGET_BYTES: intFrom(307_200, 10_240, 1_048_576),
  /** ... and at most this many rows, whichever is smaller. */
  CHRONOLOGY_SPLIT_TARGET_ROWS: intFrom(350, 10, 5_000),
  // ---- v3 F5b.1 (ADR 0068 amendment): automation paces itself instead of stopping on a short budget wait
  /** The longest budget wait (seconds) a run sleeps through before carrying on; a longer one stops the run. */
  AUTOMATION_BUDGET_MAX_WAIT_SECONDS: intFrom(600, 0, 86_400),
  /** The most pages one code acts on in a run (a pack rule until F5b.1). */
  AUTOMATION_CAP_PER_CODE: intFrom(25, 1, 500),
  /** The most pages every code together act on in a run. */
  AUTOMATION_CAP_PER_RUN: intFrom(100, 1, 2000),
  /** The whole-run ceiling (minutes): after it the run stops and the rest waits for the next run. */
  AUTOMATION_RUN_MAX_MINUTES: intFrom(120, 1, 1_440),
  /** A request still running after this long is logged as a warning (method, URL, tool name; never the body). */
  SLOW_REQUEST_WARN_MS: intFrom(30_000, 1_000, 3_600_000),
  /** ...and again every this long while it runs. */
  SLOW_REQUEST_REPEAT_MS: intFrom(60_000, 1_000, 3_600_000),
  /** The event loop's delay above which a warning is logged (with the task or request running, heap and RSS). */
  EVENT_LOOP_LAG_WARN_MS: intFrom(2_000, 50, 600_000),
  /** RSS above this fraction of the unit's MemoryHigh (memory.high) is logged as a warning, naming the running tasks. */
  MEMORY_WARN_FRACTION: fraction(0.7),
});

/** v3 F6a.1: the defaults of the watchdog settings (callers built before F6a.1 omit them). */
export const DEFAULT_WATCHDOG_SETTINGS = {
  slowRequestWarnMs: 30_000,
  slowRequestRepeatMs: 60_000,
  eventLoopLagWarnMs: 2_000,
  memoryWarnFraction: 0.7,
} as const;
export const DEFAULT_REFTYPE_BULK_MAX = 500;
/** v3 F6b (ADR 0079): INDEX_CLASSIFY_BULK_MAX's default. */
export const DEFAULT_INDEX_CLASSIFY_BULK_MAX = 500;
/** v3 F6c (ADR 0080): NATION_SUBINDEX_BULK_MAX's default. */
export const DEFAULT_NATION_SUBINDEX_BULK_MAX = 500;
/** v3 F10 (ADR 0078): CHRONOLOGY_CHECK_DELAY_MS's default, 10 minutes. */
export const DEFAULT_CHRONOLOGY_CHECK_DELAY_MS = 600_000;
/** v3 F5b.1 (ADR 0068 amendment 1): AUTOMATION_BUDGET_MAX_WAIT_SECONDS' default, 10 minutes. */
export const DEFAULT_AUTOMATION_BUDGET_MAX_WAIT_SECONDS = 600;
/** v3 F5b.1 (ADR 0068 amendment 1): AUTOMATION_RUN_MAX_MINUTES' default, 2 hours. */
export const DEFAULT_AUTOMATION_RUN_MAX_MINUTES = 120;

export interface ToolsSettings {
  /** HIDDEN_DOCUMENT_NAME (ADR 0086). Optional: the default (Hidden) applies. */
  readonly hiddenDocumentName?: string;
  readonly upload: {
    readonly maxBytes: number;
    readonly allowUrlSource: boolean;
    readonly fetchTimeoutMs: number;
    /** UPLOAD_PUT_TIMEOUT_MS: per-attempt deadline of the signed-URL PUT. */
    readonly putTimeoutMs: number;
  };
  /**
   * OUTBOUND_EXTRA_PORTS_ALLOWLIST: `host:port` pairs the image source fetch and the signed-URL PUT may use besides
   * port 443 (src/auth/ports.ts). Empty by default: 443 only.
   */
  readonly outboundExtraPorts: OutboundPortAllowlist;
  /** Results above this many characters become artefact handles (PLAN §7: about 40,000). */
  readonly resultMaxChars: number;
  /** v2 D3 (ADR 0041): the image pipeline. */
  readonly images: ImageSettings;
  /** v2 E1a (ADR 0042): the snapshot store. Optional for callers built before E1a (the defaults apply). */
  readonly snapshots?: SnapshotStoreSettings;
  /** v3 F7b (ADR 0071, D6): the art cache (ART_CACHE_DIR, ART_CACHE_MAX_MB). Optional: the defaults apply. */
  readonly artCache?: ArtCacheSettings;
  /** v3 F6a.1: REFTYPE_BULK_MAX (optional for callers built before F6a.1: the default applies). */
  readonly reftypeBulkMax?: number;
  /** v3 F6b (ADR 0079): INDEX_CLASSIFY_BULK_MAX. Optional: the default (500) applies. */
  readonly indexClassifyBulkMax?: number;
  /** v3 F6c (ADR 0080): NATION_SUBINDEX_BULK_MAX. Optional: the default (500) applies. */
  readonly nationSubindexBulkMax?: number;
  /** v3 F10 (ADR 0078): CHRONOLOGY_CHECK_DELAY_MS. Optional: the default (10 minutes) applies. */
  readonly chronologyCheckDelayMs?: number;
  /** v3 F14 (ADR 0084): CHRONOLOGY_PROSE_DURATION_MIN_YEARS. Optional: the default (1,000) applies. */
  readonly chronologyProseDurationMinYears?: number;
  /** v3 F15 (ADR 0090): the age table sizes (bytes) and the split plan's targets. Optional: the defaults apply. */
  readonly chronologyTableWarnBytes?: number;
  readonly chronologyTableSplitBytes?: number;
  readonly chronologySplitTargetBytes?: number;
  readonly chronologySplitTargetRows?: number;
  /** R4 A6-02: DELETE_COPY_MAX_PAGES. Optional: the default (1,000) applies. */
  readonly deleteCopyMaxPages?: number;
  /** R4 A6-02: LIFECYCLE_SET_MAX_PAGES. Optional: the default (100) applies. */
  readonly lifecycleSetMaxPages?: number;
  /** R4 A6-02: ASSET_URL_RELIST_MS. Optional: the default (five minutes) applies. */
  readonly assetUrlRelistMs?: number;
  /** v3 F5b.1: AUTOMATION_BUDGET_MAX_WAIT_SECONDS. Optional: the default (600) applies. */
  readonly automationBudgetMaxWaitSeconds?: number;
  /** v3 F5b.1: AUTOMATION_RUN_MAX_MINUTES. Optional: the default (120) applies. */
  readonly automationRunMaxMinutes?: number;
  /** v3 F5b.1: AUTOMATION_CAP_PER_CODE. Optional: the default (25) applies. */
  readonly automationCapPerCode?: number;
  /** v3 F5b.1: AUTOMATION_CAP_PER_RUN. Optional: the default (100) applies. */
  readonly automationCapPerRun?: number;
  /** v3 F6a.1: SLOW_REQUEST_WARN_MS. */
  readonly slowRequestWarnMs?: number;
  /** v3 F6a.1: SLOW_REQUEST_REPEAT_MS. */
  readonly slowRequestRepeatMs?: number;
  /** v3 F6a.1: EVENT_LOOP_LAG_WARN_MS. */
  readonly eventLoopLagWarnMs?: number;
  /** v3 F6a.1: MEMORY_WARN_FRACTION. */
  readonly memoryWarnFraction?: number;
  /** v3 F7d (ADR 0077, A1): ART_CALL_MAX_IMAGES. Optional: the default (120) applies. */
  readonly artCallMaxImages?: number;
  /** v3 F7d (A1): ART_CALL_MAX_GROUPS. Optional: the default (40) applies. */
  readonly artCallMaxGroups?: number;
  /** v3 F13 (ADR 0083, C1): PACK_CREATE_OWNER_BATCH_MAX. Optional: the default (25) applies. */
  readonly packCreateOwnerBatchMax?: number;
  /** A1 (ADR 0101): AUDIT_RECHECK_MAX_PAGES. Optional: the default (25) applies. */
  readonly auditRecheckMaxPages?: number;
  /** M1 (ADR 0093): MAP_TAB_COPY_MAX_FEATURES. Optional: the default (2,000) applies. */
  readonly mapTabCopyMaxFeatures?: number;
  /** I1: INCONSISTENCY_REPORTS_PER_RUN_MAX. Optional: the default (20) applies. */
  readonly inconsistencyReportsPerRunMax?: number;
  /** I1.2 (ADR 0097): the canon settings below. Optional: their defaults apply. */
  readonly inconsistencyQuestionsPerRunMax?: number;
  readonly retiredTermStoplist?: string;
  readonly retiredTermMinLength?: number;
  readonly legacyEraMap?: string;
  readonly cleanupHeadingPatterns?: string;
  readonly cleanupPhrasePatterns?: string;
  readonly cleanupSmallEditMaxWords?: number;
  readonly canonOnlyLint?: 'off' | 'warn' | 'refuse';
  readonly cleanupEditsPerRunMax?: number;
  readonly cleanupProposalsPerRunMax?: number;
  /** I1.1: INCONSISTENCY_CACHE_MAX_PASSAGES. Optional: the default (50,000) applies. */
  readonly inconsistencyCacheMaxPassages?: number;
  /** W2a.1 (ADR 0106): the wiki import's sanity guard. Optional: the defaults (100, 0.05, 0.9) apply. */
  readonly wikiImportGuardMinPages?: number;
  readonly wikiImportMaxGovernanceShare?: number;
  readonly wikiImportMaxDispositionShare?: number;
  readonly wikiImageConcurrency?: number;
  readonly wikiSweepNightlyCap?: number;
  /** W5a.3 (ADR 0139): WIKI_ART_IMPORT_MAX_IMAGES and WIKI_ART_IMPORT_MAX_BYTES. Optional: the defaults apply. */
  readonly wikiArtImportMaxImages?: number;
  /** OPS5 (ADR 0148): FEEDBACK_DRIVE_EXPORT and FEEDBACK_DRIVE_FOLDER. Optional: the defaults (on, "LK-Bridge feedback") apply. */
  readonly feedbackDriveExport?: boolean;
  readonly feedbackDriveFolder?: string;
  readonly wikiArtImportMaxBytes?: number;
}

/** v3 F7d (ADR 0077, A1): the defaults of ART_CALL_MAX_IMAGES and ART_CALL_MAX_GROUPS. */
export const DEFAULT_ART_CALL_MAX_IMAGES = 120;
export const DEFAULT_ART_CALL_MAX_GROUPS = 40;
/** v3 F13 (ADR 0083, C1): the default of PACK_CREATE_OWNER_BATCH_MAX (and the schema's hard ceiling). */
export const DEFAULT_PACK_CREATE_OWNER_BATCH_MAX = 25;
export const PACK_CREATE_OWNER_BATCH_CEILING = 100;
/** A1 (ADR 0101): the default of AUDIT_RECHECK_MAX_PAGES. */
export const DEFAULT_AUDIT_RECHECK_MAX_PAGES = 25;
/** M1 (ADR 0093): the default of MAP_TAB_COPY_MAX_FEATURES. */
export const DEFAULT_MAP_TAB_COPY_MAX_FEATURES = 2000;

/** v3 F7b (ADR 0071, D6): the art cache's settings. */
export interface ArtCacheSettings {
  /** ART_CACHE_DIR, or null for `art-cache/` next to the database. */
  readonly dir: string | null;
  /** ART_CACHE_MAX_MB in bytes. */
  readonly maxBytes: number;
}

export const DEFAULT_ART_CACHE_SETTINGS: ArtCacheSettings = { dir: null, maxBytes: 500 * 1024 * 1024 };

/** v2 E1a (ADR 0042): the snapshot store's settings (env). */
export interface SnapshotStoreSettings {
  /** SNAPSHOT_DIR, or null for `snapshots/` next to the database. */
  readonly dataDir: string | null;
  /** R4 A6-01: BACKUP_DIR, or null for `backups/` next to the database (the database copies the Snapshots page lists). */
  readonly backupDir: string | null;
  /** SNAPSHOT_MIN_FREE_GB in bytes (GiB). */
  readonly minFreeBytes: number;
  /** SNAPSHOT_KEEP_FULL_DAYS: every full snapshot is kept this many days. */
  readonly keepFullDays: number;
  /** SNAPSHOT_KEEP_WEEKLY: then one per ISO week (the latest of that week) for this many weeks. */
  readonly keepWeekly: number;
  /** SNAPSHOT_KEEP_DAYS: change snapshots are kept this many days. */
  readonly keepDays: number;
  readonly softDeleteDays: number;
  /**
   * v3 F12 (ADR 0081), DELETE_COPY_RETENTION_DAYS: the copy kept before an agent's delete (the change snapshot of the
   * pages, with its record) is kept this many days, however short the change snapshots' own retention.
   */
  readonly deleteCopyDays: number;
}

export const GIB = 1024 ** 3;

export const DEFAULT_SNAPSHOT_SETTINGS: SnapshotStoreSettings = {
  dataDir: null,
  backupDir: null,
  minFreeBytes: 10 * GIB,
  keepFullDays: 30,
  keepWeekly: 8,
  keepDays: 30,
  softDeleteDays: 30,
  deleteCopyDays: 90,
};

export interface ImageSettings {
  readonly maxPixels: number;
  readonly maxFrames: number;
  readonly convertTimeoutMs: number;
  readonly convertConcurrency: number;
  /** IMAGE_DATA_DIR, or null for `images/` next to the database. */
  readonly dataDir: string | null;
  readonly ratePerPrincipalPerHour: number;
  readonly ratePerIpPerHour: number;
  readonly bodyTimeoutMs: number;
  readonly idleTimeoutMs: number;
  readonly stagingReportDays: number;
  /** v3 F2: IMAGE_STAGING_MAX_DAYS (the project setting imageStagingMaxDays overrides it). */
  readonly stagingMaxDays: number;
  /** v3 F2: IMAGE_STAGING_MIN_FREE_GB in bytes: the free disk a new staging upload needs. */
  readonly stagingMinFreeBytes: number;
  readonly keptBytesRetentionDays: number;
  /** v3 F7c (ADR 0075): IMAGE_ARCHIVE_MAX_ENTRIES. */
  readonly archiveMaxEntries: number;
  /** v3 F7c: IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES (also the largest archive file). */
  readonly archiveMaxUncompressedBytes: number;
  /** v3 F7c: IMAGE_STAGED_MAX_BYTES, the staging capacity. */
  readonly stagedMaxBytes: number;
  /** Lowercase host names asset files are downloaded from. */
  readonly assetHosts: readonly string[];
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettings = {
  maxPixels: 100_000_000,
  maxFrames: 300,
  convertTimeoutMs: 60_000,
  convertConcurrency: 1,
  dataDir: null,
  ratePerPrincipalPerHour: 1000,
  ratePerIpPerHour: 60,
  bodyTimeoutMs: 120_000,
  idleTimeoutMs: 15_000,
  stagingReportDays: 30,
  stagingMaxDays: 90,
  stagingMinFreeBytes: 5 * 1_073_741_824,
  keptBytesRetentionDays: 90,
  archiveMaxEntries: 300,
  archiveMaxUncompressedBytes: 2 * 1024 ** 3,
  stagedMaxBytes: 5 * 1024 ** 3,
  assetHosts: [...DEFAULT_LK_ASSET_HOSTS],
};

export const DEFAULT_TOOLS_SETTINGS: ToolsSettings = {
  hiddenDocumentName: DEFAULT_HIDDEN_DOCUMENT_NAME,
  upload: { maxBytes: 10 * 1024 * 1024, allowUrlSource: true, fetchTimeoutMs: 15_000, putTimeoutMs: 120_000 },
  resultMaxChars: 40_000,
  outboundExtraPorts: new Set<string>(),
  images: DEFAULT_IMAGE_SETTINGS,
  snapshots: DEFAULT_SNAPSHOT_SETTINGS,
  artCache: DEFAULT_ART_CACHE_SETTINGS,
  reftypeBulkMax: DEFAULT_REFTYPE_BULK_MAX,
  indexClassifyBulkMax: DEFAULT_INDEX_CLASSIFY_BULK_MAX,
  nationSubindexBulkMax: DEFAULT_NATION_SUBINDEX_BULK_MAX,
  chronologyCheckDelayMs: DEFAULT_CHRONOLOGY_CHECK_DELAY_MS,
  chronologyProseDurationMinYears: 1000,
  chronologyTableWarnBytes: 409_600,
  chronologyTableSplitBytes: 512_000,
  chronologySplitTargetBytes: 307_200,
  chronologySplitTargetRows: 350,
  deleteCopyMaxPages: 1000,
  lifecycleSetMaxPages: 100,
  assetUrlRelistMs: 5 * 60_000,
  automationBudgetMaxWaitSeconds: DEFAULT_AUTOMATION_BUDGET_MAX_WAIT_SECONDS,
  automationRunMaxMinutes: DEFAULT_AUTOMATION_RUN_MAX_MINUTES,
  automationCapPerCode: 25,
  automationCapPerRun: 100,
  ...DEFAULT_WATCHDOG_SETTINGS,
  artCallMaxImages: DEFAULT_ART_CALL_MAX_IMAGES,
  artCallMaxGroups: DEFAULT_ART_CALL_MAX_GROUPS,
  packCreateOwnerBatchMax: DEFAULT_PACK_CREATE_OWNER_BATCH_MAX,
  auditRecheckMaxPages: DEFAULT_AUDIT_RECHECK_MAX_PAGES,
  mapTabCopyMaxFeatures: DEFAULT_MAP_TAB_COPY_MAX_FEATURES,
  inconsistencyReportsPerRunMax: 20,
  inconsistencyQuestionsPerRunMax: 10,
  retiredTermStoplist: EMPTY_LAYERED_TEXT,
  retiredTermMinLength: 4,
  legacyEraMap: DEFAULT_LEGACY_ERA_MAP,
  cleanupHeadingPatterns: EMPTY_LAYERED_TEXT,
  cleanupPhrasePatterns: EMPTY_LAYERED_TEXT,
  cleanupSmallEditMaxWords: 60,
  canonOnlyLint: 'warn',
  cleanupEditsPerRunMax: 30,
  cleanupProposalsPerRunMax: 15,
  inconsistencyCacheMaxPassages: 50_000,
  wikiImportGuardMinPages: 100,
  wikiImportMaxGovernanceShare: 0.05,
  wikiImportMaxDispositionShare: 0.9,
  wikiImageConcurrency: 2,
  wikiSweepNightlyCap: 50,
  wikiArtImportMaxImages: 20,
  wikiArtImportMaxBytes: 64 * 1024 * 1024,
  feedbackDriveExport: true,
  feedbackDriveFolder: 'LK-Bridge feedback',
};

/** Parses and validates the tool-layer environment variables. Never echoes values, only names. */
export function loadToolsConfig(env: NodeJS.ProcessEnv = process.env): ToolsSettings {
  const parsed = TOOLS_ENV_SCHEMA.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  }
  const e = parsed.data;
  let outboundExtraPorts: OutboundPortAllowlist;
  try {
    outboundExtraPorts = parseOutboundPortAllowlist(e.OUTBOUND_EXTRA_PORTS_ALLOWLIST);
  } catch (err) {
    throw new ConfigError([(err as Error).message]);
  }
  return {
    hiddenDocumentName: e.HIDDEN_DOCUMENT_NAME,
    upload: {
      maxBytes: e.UPLOAD_MAX_BYTES,
      allowUrlSource: e.UPLOAD_ALLOW_URL_SOURCE,
      fetchTimeoutMs: e.UPLOAD_FETCH_TIMEOUT_MS,
      putTimeoutMs: e.UPLOAD_PUT_TIMEOUT_MS,
    },
    resultMaxChars: e.MCP_RESULT_MAX_CHARS,
    outboundExtraPorts,
    images: {
      maxPixels: e.IMAGE_MAX_PIXELS,
      maxFrames: e.IMAGE_MAX_FRAMES,
      convertTimeoutMs: e.IMAGE_CONVERT_TIMEOUT_MS,
      convertConcurrency: e.IMAGE_CONVERT_CONCURRENCY,
      dataDir: e.IMAGE_DATA_DIR ?? null,
      ratePerPrincipalPerHour: e.IMAGE_UPLOAD_RATE_PER_PRINCIPAL,
      ratePerIpPerHour: e.IMAGE_UPLOAD_RATE_PER_IP,
      bodyTimeoutMs: e.IMAGE_UPLOAD_BODY_TIMEOUT_MS,
      idleTimeoutMs: e.IMAGE_UPLOAD_IDLE_TIMEOUT_MS,
      stagingReportDays: e.IMAGE_STAGING_REPORT_DAYS,
      stagingMaxDays: e.IMAGE_STAGING_MAX_DAYS,
      stagingMinFreeBytes: Math.round(e.IMAGE_STAGING_MIN_FREE_GB * GIB),
      keptBytesRetentionDays: e.ASSET_BYTES_RETENTION_DAYS,
      archiveMaxEntries: e.IMAGE_ARCHIVE_MAX_ENTRIES,
      archiveMaxUncompressedBytes: e.IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES,
      stagedMaxBytes: e.IMAGE_STAGED_MAX_BYTES,
      assetHosts: parseHosts(e.LK_ASSET_HOSTS),
    },
    snapshots: {
      dataDir: e.SNAPSHOT_DIR ?? null,
      backupDir: e.BACKUP_DIR ?? null,
      minFreeBytes: Math.round(e.SNAPSHOT_MIN_FREE_GB * GIB),
      keepFullDays: e.SNAPSHOT_KEEP_FULL_DAYS,
      keepWeekly: e.SNAPSHOT_KEEP_WEEKLY,
      keepDays: e.SNAPSHOT_KEEP_DAYS,
      softDeleteDays: e.SNAPSHOT_SOFT_DELETE_DAYS,
      deleteCopyDays: e.DELETE_COPY_RETENTION_DAYS,
    },
    artCache: { dir: e.ART_CACHE_DIR ?? null, maxBytes: e.ART_CACHE_MAX_MB * 1024 * 1024 },
    reftypeBulkMax: e.REFTYPE_BULK_MAX,
    indexClassifyBulkMax: e.INDEX_CLASSIFY_BULK_MAX,
    nationSubindexBulkMax: e.NATION_SUBINDEX_BULK_MAX,
    chronologyCheckDelayMs: e.CHRONOLOGY_CHECK_DELAY_MS,
    chronologyProseDurationMinYears: e.CHRONOLOGY_PROSE_DURATION_MIN_YEARS,
    chronologyTableWarnBytes: e.CHRONOLOGY_TABLE_WARN_BYTES,
    chronologyTableSplitBytes: e.CHRONOLOGY_TABLE_SPLIT_BYTES,
    chronologySplitTargetBytes: e.CHRONOLOGY_SPLIT_TARGET_BYTES,
    chronologySplitTargetRows: e.CHRONOLOGY_SPLIT_TARGET_ROWS,
    deleteCopyMaxPages: e.DELETE_COPY_MAX_PAGES,
    lifecycleSetMaxPages: e.LIFECYCLE_SET_MAX_PAGES,
    assetUrlRelistMs: e.ASSET_URL_RELIST_MS,
    automationBudgetMaxWaitSeconds: e.AUTOMATION_BUDGET_MAX_WAIT_SECONDS,
    automationRunMaxMinutes: e.AUTOMATION_RUN_MAX_MINUTES,
    automationCapPerCode: e.AUTOMATION_CAP_PER_CODE,
    automationCapPerRun: e.AUTOMATION_CAP_PER_RUN,
    slowRequestWarnMs: e.SLOW_REQUEST_WARN_MS,
    slowRequestRepeatMs: e.SLOW_REQUEST_REPEAT_MS,
    eventLoopLagWarnMs: e.EVENT_LOOP_LAG_WARN_MS,
    memoryWarnFraction: e.MEMORY_WARN_FRACTION,
    artCallMaxImages: e.ART_CALL_MAX_IMAGES,
    artCallMaxGroups: e.ART_CALL_MAX_GROUPS,
    packCreateOwnerBatchMax: e.PACK_CREATE_OWNER_BATCH_MAX,
    auditRecheckMaxPages: e.AUDIT_RECHECK_MAX_PAGES,
    mapTabCopyMaxFeatures: e.MAP_TAB_COPY_MAX_FEATURES,
    inconsistencyReportsPerRunMax: e.INCONSISTENCY_REPORTS_PER_RUN_MAX,
    inconsistencyQuestionsPerRunMax: e.INCONSISTENCY_QUESTIONS_PER_RUN_MAX,
    retiredTermStoplist: e.RETIRED_TERM_STOPLIST,
    retiredTermMinLength: e.RETIRED_TERM_MIN_LENGTH,
    legacyEraMap: e.LEGACY_ERA_MAP,
    cleanupHeadingPatterns: e.CLEANUP_HEADING_PATTERNS,
    cleanupPhrasePatterns: e.CLEANUP_PHRASE_PATTERNS,
    cleanupSmallEditMaxWords: e.CLEANUP_SMALL_EDIT_MAX_WORDS,
    canonOnlyLint: e.CANON_ONLY_LINT,
    cleanupEditsPerRunMax: e.CLEANUP_EDITS_PER_RUN_MAX,
    cleanupProposalsPerRunMax: e.CLEANUP_PROPOSALS_PER_RUN_MAX,
    inconsistencyCacheMaxPassages: e.INCONSISTENCY_CACHE_MAX_PASSAGES,
    wikiImportGuardMinPages: e.WIKI_IMPORT_GUARD_MIN_PAGES,
    wikiImportMaxGovernanceShare: e.WIKI_IMPORT_MAX_GOVERNANCE_SHARE,
    wikiImportMaxDispositionShare: e.WIKI_IMPORT_MAX_DISPOSITION_SHARE,
    wikiImageConcurrency: e.WIKI_IMAGE_CONCURRENCY,
    wikiSweepNightlyCap: e.WIKI_SWEEP_NIGHTLY_CAP,
    wikiArtImportMaxImages: e.WIKI_ART_IMPORT_MAX_IMAGES,
    wikiArtImportMaxBytes: e.WIKI_ART_IMPORT_MAX_BYTES,
    feedbackDriveExport: e.FEEDBACK_DRIVE_EXPORT,
    feedbackDriveFolder: e.FEEDBACK_DRIVE_FOLDER,
  };
}

/** LK_ASSET_HOSTS: comma-separated exact host names (no scheme, port, path or wildcard). */
function parseHosts(raw: string): string[] {
  const hosts = raw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== '');
  for (const h of hosts) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h)) {
      throw new ConfigError([
        `LK_ASSET_HOSTS: "${h}" is not a host name (no scheme, port, path or wildcard)`,
      ]);
    }
  }
  if (hosts.length === 0) throw new ConfigError(['LK_ASSET_HOSTS: at least one host is needed']);
  return hosts;
}
