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
import { bool, fraction, intFrom } from './schema-helpers.js';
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

/** The tool layer's schema (`loadToolsConfig`). Exported for the settings registry (v3 F8, ADR 0073). */
export const TOOLS_ENV_SCHEMA = z.object({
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
  /** `host:port` pairs the image fetch and the upload PUT may use besides 443 (v1.0.1). Parsed below. */
  OUTBOUND_EXTRA_PORTS_ALLOWLIST: z.string().optional(),
  // ---- v2 D3 (ADR 0041): the image pipeline
  /** Most pixels an image may have, all frames together (sharp's `limitInputPixels`). About 100 megapixels. */
  IMAGE_MAX_PIXELS: intFrom(100_000_000, 1_000, 1_000_000_000),
  /** Most frames an animation may have. */
  IMAGE_MAX_FRAMES: intFrom(300, 1, 10_000),
  /** Time limit of one conversion. */
  IMAGE_CONVERT_TIMEOUT_MS: intFrom(60_000, 1_000, 600_000),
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
  /** Deadline for receiving a whole upload body, and the longest silence within it (slow-loris). */
  IMAGE_UPLOAD_BODY_TIMEOUT_MS: intFrom(120_000, 5_000, 1_800_000),
  IMAGE_UPLOAD_IDLE_TIMEOUT_MS: intFrom(15_000, 1_000, 300_000),
  /**
   * The hosts LegendKeeper serves asset files from; the bridge downloads (GET, no credentials) only from these, and a
   * download's redirect is followed only to one of them. Default (v2 E5.2): assets and assets2.legendkeeper.com.
   */
  LK_ASSET_HOSTS: z.string().default(DEFAULT_LK_ASSET_HOSTS.join(',')),
  // ---- I1.2 (ADR 0097): legacy era dates and the current-canon patterns; W7a.4 (ADR 0145): read by the wiki's canon check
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
  WIKI_ENRICHMENT_CAP: intFrom(100, 1, 1000),
  /**
   * W2b (ADR 0108): image conversions the wiki runs at once (each holds one decoded image in memory): thumbnails and art
   * imports (W5a.2). W7a.3 (ADR 0145): the import whose image pass it first set has gone.
   */
  WIKI_IMAGE_CONCURRENCY: intFrom(2, 1, 4),
  /** W4b.2 (ADR 0121): the most entities one night's sweep hands out for review. */
  WIKI_SWEEP_NIGHTLY_CAP: intFrom(50, 1, 1000),
  /** Performance review, finding 8: the most rendered HTML the wiki reader's cache holds, in characters. */
  WIKI_RENDER_CACHE_CHARS: intFrom(24_000_000, 1_000_000, 480_000_000),
  /** FB-140 (ADR 0162): the days an image waits in the bin before it is deleted for good. */
  WIKI_IMAGE_BIN_DAYS: intFrom(7, 1, 90),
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
  // ---- W6.0 (ADR 0166): reading LegendKeeper again, for a while
  /**
   * The connection profiles that may read LegendKeeper with lk_read: their names, separated by commas (matched without
   * case). Empty: nobody, and the tool is off. Not the old "low-level tools" switch, whose stored values date from the
   * LegendKeeper era.
   */
  LK_READ_PROFILES: z.string().max(2000).default('Claude'),
  /**
   * W6.0b (ADR 0167): the connection profiles that may build hidden draft pages in LegendKeeper with lk_draft, named as
   * above. They need write scope too. Empty: nobody, and the tool is off.
   */
  LK_DRAFT_PROFILES: z.string().max(2000).default('Claude'),
  // ---- v2 E1a (ADR 0042): the snapshot store
  /** The snapshot store's directory (objects, manifests). Default: `snapshots/` next to the database. */
  SNAPSHOT_DIR: z.string().min(1).optional(),
  /**
   * R4 A6-01: the database copies' directory (deploy/backup.sh writes them; deploy/offsite.sh reads them, and the Off-site
   * copy page lists them). Default: `backups/` next to the database, as backup.sh's own.
   */
  BACKUP_DIR: z.string().min(1).optional(),
  // ---- v3 F6a.1 (ADR 0061 amendment 1): the warnings that name a hang
  /** A request still running after this long is logged as a warning (method, URL, tool name; never the body). */
  SLOW_REQUEST_WARN_MS: intFrom(30_000, 1_000, 3_600_000),
  /** ...and again every this long while it runs. */
  SLOW_REQUEST_REPEAT_MS: intFrom(60_000, 1_000, 3_600_000),
  /** The event loop's delay above which a warning is logged (with the task or request running, heap and RSS). */
  EVENT_LOOP_LAG_WARN_MS: intFrom(2_000, 50, 600_000),
  /** RSS above this fraction of the unit's MemoryHigh (memory.high) is logged as a warning, naming the running tasks. */
  MEMORY_WARN_FRACTION: fraction(0.7),
  /** BACKUP-1 (issue #321): free space (GB) where the databases live below which the Overview turns amber. */
  DISK_WARN_GB: intFrom(10, 1, 10_000),
});

/** v3 F6a.1: the defaults of the watchdog settings (callers built before F6a.1 omit them). */
export const DEFAULT_WATCHDOG_SETTINGS = {
  slowRequestWarnMs: 30_000,
  slowRequestRepeatMs: 60_000,
  eventLoopLagWarnMs: 2_000,
  memoryWarnFraction: 0.7,
} as const;

export interface ToolsSettings {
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
  /** v2 D3 (ADR 0041): the image pipeline. */
  readonly images: ImageSettings;
  /** v2 E1a (ADR 0042): the snapshot store. Optional for callers built before E1a (the defaults apply). */
  readonly snapshots?: SnapshotStoreSettings;
  /** v3 F6a.1: SLOW_REQUEST_WARN_MS. */
  readonly slowRequestWarnMs?: number;
  /** v3 F6a.1: SLOW_REQUEST_REPEAT_MS. */
  readonly slowRequestRepeatMs?: number;
  /** v3 F6a.1: EVENT_LOOP_LAG_WARN_MS. */
  readonly eventLoopLagWarnMs?: number;
  /** v3 F6a.1: MEMORY_WARN_FRACTION. */
  readonly memoryWarnFraction?: number;
  /** BACKUP-1 (issue #321): DISK_WARN_GB. Optional: the default (10) applies. */
  readonly diskWarnGb?: number;
  /** I1.2 (ADR 0097): the canon settings below (W7a.4: the wiki's canon check reads them). Optional: their defaults apply. */
  readonly legacyEraMap?: string;
  readonly cleanupHeadingPatterns?: string;
  readonly cleanupPhrasePatterns?: string;
  readonly wikiEnrichmentCap?: number;
  readonly wikiImageConcurrency?: number;
  readonly wikiSweepNightlyCap?: number;
  readonly wikiRenderCacheChars?: number;
  /** FB-140 (ADR 0162): WIKI_IMAGE_BIN_DAYS. Optional: the default applies. */
  readonly wikiImageBinDays?: number;
  /** W5a.3 (ADR 0139): WIKI_ART_IMPORT_MAX_IMAGES and WIKI_ART_IMPORT_MAX_BYTES. Optional: the defaults apply. */
  readonly wikiArtImportMaxImages?: number;
  /** OPS5 (ADR 0148): FEEDBACK_DRIVE_EXPORT and FEEDBACK_DRIVE_FOLDER. Optional: the defaults (on, "LK-Bridge feedback") apply. */
  readonly feedbackDriveExport?: boolean;
  readonly feedbackDriveFolder?: string;
  readonly wikiArtImportMaxBytes?: number;
  /** W6.0 (ADR 0166): LK_READ_PROFILES, as written (read through `mayReadLegendKeeper`). Optional: the default applies. */
  readonly lkReadProfiles?: string;
  /** W6.0b (ADR 0167): LK_DRAFT_PROFILES, as written. Optional: the default applies. */
  readonly lkDraftProfiles?: string;
}

/** v2 E1a (ADR 0042): the snapshot store's settings (env). W7a.5 (ADR 0145): its directories only; the writer has gone. */
export interface SnapshotStoreSettings {
  /** SNAPSHOT_DIR, or null for `snapshots/` next to the database. */
  readonly dataDir: string | null;
  /** R4 A6-01: BACKUP_DIR, or null for `backups/` next to the database (the database copies the Off-site copy page lists). */
  readonly backupDir: string | null;
}

export const GIB = 1024 ** 3;

export const DEFAULT_SNAPSHOT_SETTINGS: SnapshotStoreSettings = {
  dataDir: null,
  backupDir: null,
};

export interface ImageSettings {
  readonly maxPixels: number;
  readonly maxFrames: number;
  readonly convertTimeoutMs: number;
  /** IMAGE_DATA_DIR, or null for `images/` next to the database. */
  readonly dataDir: string | null;
  readonly ratePerPrincipalPerHour: number;
  readonly ratePerIpPerHour: number;
  readonly bodyTimeoutMs: number;
  readonly idleTimeoutMs: number;
  /** v3 F7c (ADR 0075): IMAGE_ARCHIVE_MAX_ENTRIES. */
  readonly archiveMaxEntries: number;
  /** v3 F7c: IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES (also the largest archive file). */
  readonly archiveMaxUncompressedBytes: number;
  /** Lowercase host names asset files are downloaded from. */
  readonly assetHosts: readonly string[];
}

export const DEFAULT_IMAGE_SETTINGS: ImageSettings = {
  maxPixels: 100_000_000,
  maxFrames: 300,
  convertTimeoutMs: 60_000,
  dataDir: null,
  ratePerPrincipalPerHour: 1000,
  ratePerIpPerHour: 60,
  bodyTimeoutMs: 120_000,
  idleTimeoutMs: 15_000,
  archiveMaxEntries: 300,
  archiveMaxUncompressedBytes: 2 * 1024 ** 3,
  assetHosts: [...DEFAULT_LK_ASSET_HOSTS],
};

export const DEFAULT_TOOLS_SETTINGS: ToolsSettings = {
  upload: { maxBytes: 10 * 1024 * 1024, allowUrlSource: true, fetchTimeoutMs: 15_000, putTimeoutMs: 120_000 },
  outboundExtraPorts: new Set<string>(),
  images: DEFAULT_IMAGE_SETTINGS,
  snapshots: DEFAULT_SNAPSHOT_SETTINGS,
  ...DEFAULT_WATCHDOG_SETTINGS,
  legacyEraMap: DEFAULT_LEGACY_ERA_MAP,
  cleanupHeadingPatterns: EMPTY_LAYERED_TEXT,
  cleanupPhrasePatterns: EMPTY_LAYERED_TEXT,
  wikiEnrichmentCap: 100,
  wikiImageConcurrency: 2,
  wikiSweepNightlyCap: 50,
  wikiRenderCacheChars: 24_000_000,
  wikiImageBinDays: 7,
  wikiArtImportMaxImages: 20,
  wikiArtImportMaxBytes: 64 * 1024 * 1024,
  feedbackDriveExport: true,
  feedbackDriveFolder: 'LK-Bridge feedback',
  lkReadProfiles: 'Claude',
  lkDraftProfiles: 'Claude',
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
    upload: {
      maxBytes: e.UPLOAD_MAX_BYTES,
      allowUrlSource: e.UPLOAD_ALLOW_URL_SOURCE,
      fetchTimeoutMs: e.UPLOAD_FETCH_TIMEOUT_MS,
      putTimeoutMs: e.UPLOAD_PUT_TIMEOUT_MS,
    },
    outboundExtraPorts,
    images: {
      maxPixels: e.IMAGE_MAX_PIXELS,
      maxFrames: e.IMAGE_MAX_FRAMES,
      convertTimeoutMs: e.IMAGE_CONVERT_TIMEOUT_MS,
      dataDir: e.IMAGE_DATA_DIR ?? null,
      ratePerPrincipalPerHour: e.IMAGE_UPLOAD_RATE_PER_PRINCIPAL,
      ratePerIpPerHour: e.IMAGE_UPLOAD_RATE_PER_IP,
      bodyTimeoutMs: e.IMAGE_UPLOAD_BODY_TIMEOUT_MS,
      idleTimeoutMs: e.IMAGE_UPLOAD_IDLE_TIMEOUT_MS,
      archiveMaxEntries: e.IMAGE_ARCHIVE_MAX_ENTRIES,
      archiveMaxUncompressedBytes: e.IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES,
      assetHosts: parseHosts(e.LK_ASSET_HOSTS),
    },
    snapshots: {
      dataDir: e.SNAPSHOT_DIR ?? null,
      backupDir: e.BACKUP_DIR ?? null,
    },
    slowRequestWarnMs: e.SLOW_REQUEST_WARN_MS,
    slowRequestRepeatMs: e.SLOW_REQUEST_REPEAT_MS,
    eventLoopLagWarnMs: e.EVENT_LOOP_LAG_WARN_MS,
    memoryWarnFraction: e.MEMORY_WARN_FRACTION,
    diskWarnGb: e.DISK_WARN_GB,
    legacyEraMap: e.LEGACY_ERA_MAP,
    cleanupHeadingPatterns: e.CLEANUP_HEADING_PATTERNS,
    cleanupPhrasePatterns: e.CLEANUP_PHRASE_PATTERNS,
    wikiEnrichmentCap: e.WIKI_ENRICHMENT_CAP,
    wikiImageConcurrency: e.WIKI_IMAGE_CONCURRENCY,
    wikiSweepNightlyCap: e.WIKI_SWEEP_NIGHTLY_CAP,
    wikiRenderCacheChars: e.WIKI_RENDER_CACHE_CHARS,
    wikiImageBinDays: e.WIKI_IMAGE_BIN_DAYS,
    wikiArtImportMaxImages: e.WIKI_ART_IMPORT_MAX_IMAGES,
    wikiArtImportMaxBytes: e.WIKI_ART_IMPORT_MAX_BYTES,
    feedbackDriveExport: e.FEEDBACK_DRIVE_EXPORT,
    feedbackDriveFolder: e.FEEDBACK_DRIVE_FOLDER,
    lkReadProfiles: e.LK_READ_PROFILES,
    lkDraftProfiles: e.LK_DRAFT_PROFILES,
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
