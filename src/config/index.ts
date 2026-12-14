import { dirname, join, resolve } from 'node:path';
import * as z from 'zod';
import { DEFAULT_LK_BASE_URL } from '../lk/constants.js';
import { TIER_IDS, type TierId } from '../lk/registry-types.js';
import { DEFAULT_BULK_FLOOR, DEFAULT_DAY_FLOORS, dayOrderMessage, effectiveBulkFloor } from './floors.js';
import { bool, fraction, intFrom } from './schema-helpers.js';

/** Published LK limits (PLAN §1.2). `null` = no published number, handled reactively only. */
export const DEFAULT_TIER_LIMITS: Readonly<Record<TierId, number | null>> = {
  'write-min': 120,
  'write-hour': 3000,
  'key-min': 300,
  'key-hour': 6000,
  'key-day': 60000,
  'project-hour': 12000,
  'items-min': 600,
  'items-hour': 6000,
  upload: null,
};

/** Window length per tier, in seconds. Upload has no known window. */
export const TIER_WINDOW_SECONDS: Readonly<Record<TierId, number | null>> = {
  'write-min': 60,
  'write-hour': 3600,
  'key-min': 60,
  'key-hour': 3600,
  'key-day': 86400,
  'project-hour': 3600,
  'items-min': 60,
  'items-hour': 3600,
  upload: null,
};

const tierOverrides = z
  .string()
  .optional()
  .transform((raw, ctx): Partial<Record<TierId, number | null>> => {
    if (!raw) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'LK_TIER_LIMITS must be valid JSON' });
      return z.NEVER;
    }
    const result = z
      .partialRecord(z.enum(TIER_IDS), z.number().int().positive().nullable())
      .safeParse(parsed);
    if (!result.success) {
      ctx.addIssue({ code: 'custom', message: `LK_TIER_LIMITS: ${result.error.message}` });
      return z.NEVER;
    }
    return result.data;
  });

/** The main configuration schema (`loadConfig`). Exported for the settings registry (v3 F8, ADR 0073). */
export const MAIN_ENV_SCHEMA = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Server
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: intFrom(8787, 1, 65535),
  BRIDGE_PUBLIC_URL: z.url(),
  DB_PATH: z.string().min(1).default('./data/bridge.db'),
  // W1 (ADR 0104): the wiki's own store. Off by default: with it off the bridge starts and behaves exactly as before.
  WIKI_ENABLED: bool(false),
  // The wiki's own SQLite file (never the bridge's); unset: wiki.db next to DB_PATH.
  WIKI_DB_PATH: z.string().min(1).optional(),
  WIKI_TRIAL_DB_PATH: z.string().min(1).optional(),
  // W2a (ADR 0105): the shadow period's sync. Off by default; with WIKI_ENABLED, each change snapshot re-imports the
  // pages it took and each full snapshot is checked against the wiki (drift reported). Never a LegendKeeper request.
  WIKI_SHADOW_SYNC: bool(false),
  // W3b (ADR 0114): who holds the canon. shadow (the default): LegendKeeper, the wiki kept in step and refusing writes;
  // primary: the wiki (the sync stops, the write tools work on the live wiki, LegendKeeper's page tools are withdrawn).
  // Read at start; set on the server as step 5 of docs/runbook-wiki-switch-over.md.
  WIKI_MODE: z.enum(['shadow', 'primary']).default('shadow'),
  // W2b (ADR 0108): the wiki's image store, one WebP file per fingerprint (fanned out by its first hex digits); unset:
  // wiki-images/ next to DB_PATH. And who sends the files: the bridge (default, after its session check) or Caddy
  // (from disk, once the bridge has said yes; docs/runbook-deploy.md, "Wiki images").
  WIKI_IMAGE_DIR: z.string().min(1).optional(),
  WIKI_IMAGE_SERVING: z.enum(['bridge', 'caddy']).default('bridge'),

  // LegendKeeper. The projects themselves (LK_PROJECTS and each LK_PROJECT_<NAME>_API_KEY, or the single-project
  // form's LK_API_KEY / LK_PROJECT_ID / LK_PROJECT_NAME) are read by `projectsFrom` below: their names are dynamic.
  LK_BASE_URL: z.url().default(DEFAULT_LK_BASE_URL),
  LK_READ_ONLY: bool(true), // fail closed; set false deliberately at go-live (PLAN §9.7)
  LK_ALLOW_MEMBER_ADMIN: bool(false),
  LK_TIER_LIMITS: tierOverrides,
  // v2 A1: a write tool called with no `project` is refused when more than one project is registered.
  REQUIRE_PROJECT_FOR_WRITES: bool(true),

  // Governor (PLAN §5.2)
  RESERVE_FLOOR_INTERACTIVE: fraction(0.1),
  RESERVE_FLOOR_JOB: fraction(0.25),
  RESERVE_FLOOR_MAINTENANCE: fraction(0.5),
  // v3 F9 (ADR 0074): bulk (P4). Unset, it is the default raised to the maintenance floor if that is higher
  // (`effectiveBulkFloor`); set, it must be at least the maintenance floor.
  RESERVE_FLOOR_BULK: fraction(DEFAULT_BULK_FLOOR),
  // v3 F9 amendment 1 (ADR 0074): the daily tier's own floors (the four above apply to the minute and hour tiers).
  RESERVE_DAY_FLOOR_INTERACTIVE: fraction(DEFAULT_DAY_FLOORS.interactive),
  RESERVE_DAY_FLOOR_JOB: fraction(DEFAULT_DAY_FLOORS.job),
  RESERVE_DAY_FLOOR_MAINTENANCE: fraction(DEFAULT_DAY_FLOORS.maintenance),
  RESERVE_DAY_FLOOR_BULK: fraction(DEFAULT_DAY_FLOORS.bulk),
  WRITE_SPACING_MS: intFrom(500, 0, 60000),
  WRITE_SPACING_STRETCHED_MS: intFrom(1200, 0, 60000),

  // Writers and jobs (PLAN §6)
  WRITERS_MAX: intFrom(2, 1, 8),

  // Journal retention (PLAN §6.4)
  JOURNAL_RETENTION_DAYS: intFrom(30, 1, 3650),
  JOURNAL_MAX_BYTES: intFrom(2 * 1024 ** 3, 1024 ** 2, Number.MAX_SAFE_INTEGER),

  // MCP
  MCP_EXPOSE_PER_OP_TOOLS: bool(false),

  // Auth (secrets; chunk 4 consumes them). Owner hash is set by `npm run setup:owner`.
  SESSION_SECRET: z.string().min(32),
  JWT_SIGNING_KEY: z.string().min(32),
  OWNER_PASSWORD_HASH: z.string().min(1).optional(),

  // OPS2: the encrypted secret store's master key (generated by env-sync). Read leniently here: a missing or short key
  // leaves the store unavailable (with a warning and a dashboard notice) instead of stopping the bridge; config:check
  // reports a short one as an issue.
  SECRETS_MASTER_KEY: z.string().optional(),
  // Only set by `env-sync.sh --rotate-master-key`: opens values sealed before the rotation.
  SECRETS_MASTER_KEY_PREVIOUS: z.string().optional(),
});

export interface Config {
  readonly env: 'development' | 'test' | 'production';
  readonly logLevel: z.infer<typeof MAIN_ENV_SCHEMA>['LOG_LEVEL'];
  readonly server: {
    readonly host: string;
    readonly port: number;
    readonly publicUrl: string;
    readonly dbPath: string;
  };
  /** W1 (ADR 0104): the wiki's own store, opened at start only when enabled. */
  readonly wiki: {
    readonly enabled: boolean;
    /** WIKI_DB_PATH, or wiki.db next to DB_PATH. */
    readonly dbPath: string;
    /** W3a (ADR 0113): WIKI_TRIAL_DB_PATH, or wiki-trial.db next to the wiki's file. */
    readonly trialDbPath: string;
    /** W2a (ADR 0105): keep the wiki in step with new snapshots (WIKI_SHADOW_SYNC; only with WIKI_ENABLED, never primary). */
    readonly shadowSync: boolean;
    /** W3b (ADR 0114): WIKI_MODE, who holds the canon (only with WIKI_ENABLED; shadow otherwise). */
    readonly mode: 'shadow' | 'primary';
    /** W2b (ADR 0108): the image store's directory (WIKI_IMAGE_DIR, or wiki-images/ next to DB_PATH). */
    readonly imageDir: string;
    /** W2b: who sends an image's bytes once the session is checked (WIKI_IMAGE_SERVING). */
    readonly imageServing: 'bridge' | 'caddy';
  };
  readonly lk: {
    /** The configured projects (v2 A1), in LK_PROJECTS order. Keys are secrets: never log or show them. */
    readonly projects: readonly ProjectKeyConfig[];
    /** Name of the default project (LK_DEFAULT_PROJECT; the only project when there is one). */
    readonly defaultProject: string;
    /** True when the deprecated single-project form (LK_API_KEY, LK_PROJECT_ID) configured the one project. */
    readonly singleProjectForm: boolean;
    /** A write tool without `project` is refused when more than one project is registered (default true). */
    readonly requireProjectForWrites: boolean;
    readonly baseUrl: string;
    readonly readOnly: boolean;
    readonly allowMemberAdmin: boolean;
    readonly tierLimits: Readonly<Record<TierId, number | null>>;
  };
  readonly governor: {
    readonly reserveFloors: {
      readonly interactive: number;
      readonly job: number;
      readonly maintenance: number;
      /** v3 F9 (ADR 0074): the bulk (P4) floor in force (`effectiveBulkFloor`). */
      readonly bulk: number;
    };
    /** v3 F9: RESERVE_FLOOR_BULK as the environment sets it, or null when it is unset (the bulk floor is derived). */
    readonly bulkFloorSet: number | null;
    /**
     * v3 F9 amendment 1 (ADR 0074): the daily tier's floors (RESERVE_DAY_FLOOR_*). `reserveFloors` applies to the minute
     * and hour tiers only.
     */
    readonly dayReserveFloors: {
      readonly interactive: number;
      readonly job: number;
      readonly maintenance: number;
      readonly bulk: number;
    };
    readonly writeSpacingMs: number;
    readonly writeSpacingStretchedMs: number;
  };
  readonly writers: { readonly max: number };
  readonly journal: { readonly retentionDays: number; readonly maxBytes: number };
  readonly mcp: { readonly exposePerOpTools: boolean };
  readonly auth: {
    readonly sessionSecret: string;
    readonly jwtSigningKey: string;
    readonly ownerPasswordHash?: string;
  };
  /** OPS2: the secret store's keys (secrets: never log or show them). Empty strings count as unset. */
  readonly secrets: {
    readonly masterKey?: string;
    readonly previousMasterKey?: string;
  };
  /** Start-up warnings about the configuration (names only, never values). */
  readonly warnings: readonly string[];
}

/** One configured LegendKeeper project: its name, its key, and (single-project form only) the id the env claims. */
export interface ProjectKeyConfig {
  /** Lowercase, `[a-z][a-z0-9_]*`, at most 32 characters. */
  readonly name: string;
  /** Secret. */
  readonly apiKey: string;
  /** LK_PROJECT_ID in the single-project form: the key must belong to exactly this project. Null otherwise. */
  readonly expectedProjectId: string | null;
  /**
   * The env variable that holds the key (for messages; never the value). Null for a project whose key lives only in
   * the encrypted store (OPS2: added on the dashboard).
   */
  readonly keyVariable: string | null;
}

/**
 * The variables `projectsFrom` reads besides the schema above (their names are not all fixed): v3 F8 (ADR 0073) keeps
 * them in the settings registry too. `LK_PROJECT_<NAME>_API_KEY` stands for every project's key variable.
 */
export const DYNAMIC_ENV_KEYS = [
  'LK_PROJECTS',
  'LK_DEFAULT_PROJECT',
  'LK_API_KEY',
  'LK_PROJECT_ID',
  'LK_PROJECT_NAME',
  'LK_PROJECT_<NAME>_API_KEY',
] as const;

/** Matches every project key variable (`LK_PROJECT_<NAME>_API_KEY`). */
export const PROJECT_KEY_VARIABLE_PATTERN = /^LK_PROJECT_[A-Z][A-Z0-9_]{0,31}_API_KEY$/;

/** A project name: lowercase letter first, then lowercase letters, digits and underscores; 1 to 32 characters. */
export const PROJECT_NAME_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/** The env variable holding a project's API key: `LK_PROJECT_<NAME>_API_KEY`, the name upper-cased. */
export function projectKeyVariable(name: string): string {
  return `LK_PROJECT_${name.toUpperCase()}_API_KEY`;
}

/** The single-project form's project name when LK_PROJECT_NAME is not set. */
export const DEFAULT_SINGLE_PROJECT_NAME = 'test';

const nonEmpty = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

/**
 * Reads the projects (v2 A1). Only the named variables are read (the environment is never enumerated), and messages
 * name variables, never values.
 *
 * - `LK_PROJECTS=test,arkona`: each name needs `LK_PROJECT_<NAME>_API_KEY`; `LK_DEFAULT_PROJECT` names the default
 *   (required when there are several). The LegendKeeper project id of each is discovered from its key at start-up.
 * - Without LK_PROJECTS, the single-project form: `LK_API_KEY` and `LK_PROJECT_ID` become one project named
 *   `LK_PROJECT_NAME` (default `test`), with a warning recommending the new form.
 */
export function projectsFrom(env: NodeJS.ProcessEnv): {
  readonly projects: ProjectKeyConfig[];
  readonly defaultProject: string;
  readonly singleProjectForm: boolean;
  readonly issues: string[];
  readonly warnings: string[];
  /** OPS2: names LK_PROJECTS lists without a key in the env file (served from the encrypted store, if stored). */
  readonly listedWithoutKey: string[];
} {
  const issues: string[] = [];
  const warnings: string[] = [];
  const projects: ProjectKeyConfig[] = [];
  const listed = nonEmpty(env.LK_PROJECTS);
  const wantedDefault = nonEmpty(env.LK_DEFAULT_PROJECT)?.toLowerCase();
  const listedWithoutKey: string[] = [];
  if (listed !== undefined) {
    const names = listed
      .split(',')
      .map((n) => n.trim().toLowerCase())
      .filter((n) => n.length > 0);
    if (names.length === 0) issues.push('LK_PROJECTS: list at least one project name');
    const seen = new Set<string>();
    for (const name of names) {
      if (!PROJECT_NAME_PATTERN.test(name)) {
        issues.push(
          `LK_PROJECTS: "${name.slice(0, 40)}" is not a valid project name (a lowercase letter, then lowercase letters, digits or underscores; at most 32)`,
        );
        continue;
      }
      if (seen.has(name)) {
        issues.push(`LK_PROJECTS: "${name}" is listed twice`);
        continue;
      }
      seen.add(name);
      const keyVariable = projectKeyVariable(name);
      const apiKey = nonEmpty(env[keyVariable]);
      if (apiKey === undefined) {
        // OPS2: keys are optional in the env file once they are in the encrypted store (dashboard, or imported).
        warnings.push(
          `${keyVariable} is not set: project "${name}" is served with the key in the encrypted store, if one is stored.`,
        );
        listedWithoutKey.push(name);
        continue;
      }
      projects.push({ name, apiKey, expectedProjectId: null, keyVariable });
    }
    if (nonEmpty(env.LK_API_KEY) !== undefined || nonEmpty(env.LK_PROJECT_ID) !== undefined) {
      warnings.push(
        'LK_API_KEY and LK_PROJECT_ID are ignored because LK_PROJECTS is set; remove them from the env file.',
      );
    }
    // v3 F2 (ADR 0049 decision 3): with several projects, LK_DEFAULT_PROJECT is optional: the default the dashboard
    // stored ("Make default") applies, and the line only overrides it (env-sync's --retire-default-project removes it).
    let defaultProject = wantedDefault ?? (seen.size === 1 ? [...seen][0]! : '');
    if (wantedDefault !== undefined && !seen.has(wantedDefault)) {
      issues.push(`LK_DEFAULT_PROJECT: "${wantedDefault.slice(0, 40)}" is not listed in LK_PROJECTS`);
      defaultProject = '';
    }
    return { projects, defaultProject, singleProjectForm: false, issues, warnings, listedWithoutKey };
  }

  // OPS2: neither form. Projects (and their keys) are managed on the dashboard and kept in the encrypted store.
  // LK_DEFAULT_PROJECT may still name one of them (it is resolved against the stored projects at start-up).
  if (nonEmpty(env.LK_API_KEY) === undefined && nonEmpty(env.LK_PROJECT_ID) === undefined) {
    if (wantedDefault !== undefined && !PROJECT_NAME_PATTERN.test(wantedDefault)) {
      issues.push(
        'LK_DEFAULT_PROJECT: not a valid project name (a lowercase letter, then lowercase letters, digits or underscores; at most 32)',
      );
    }
    return {
      projects,
      defaultProject:
        wantedDefault !== undefined && PROJECT_NAME_PATTERN.test(wantedDefault) ? wantedDefault : '',
      singleProjectForm: false,
      issues,
      warnings,
      listedWithoutKey,
    };
  }

  // The single-project form (v1).
  const apiKey = nonEmpty(env.LK_API_KEY);
  const projectId = nonEmpty(env.LK_PROJECT_ID);
  if (apiKey === undefined) issues.push('LK_API_KEY: required (or set LK_PROJECTS and a key per project)');
  if (projectId === undefined)
    issues.push('LK_PROJECT_ID: required (or set LK_PROJECTS and a key per project)');
  const name = nonEmpty(env.LK_PROJECT_NAME)?.toLowerCase() ?? DEFAULT_SINGLE_PROJECT_NAME;
  if (!PROJECT_NAME_PATTERN.test(name)) {
    issues.push(
      'LK_PROJECT_NAME: not a valid project name (a lowercase letter, then lowercase letters, digits or underscores; at most 32)',
    );
  }
  if (wantedDefault !== undefined && wantedDefault !== name) {
    issues.push(`LK_DEFAULT_PROJECT: must be "${name}", the only project in the single-project form`);
  }
  if (apiKey !== undefined && projectId !== undefined && PROJECT_NAME_PATTERN.test(name)) {
    projects.push({ name, apiKey, expectedProjectId: projectId, keyVariable: 'LK_API_KEY' });
    warnings.push(
      `LK_API_KEY and LK_PROJECT_ID are the single-project form: the bridge serves them as project "${name}". ` +
        `Move to LK_PROJECTS=${name}, ${projectKeyVariable(name)} and LK_DEFAULT_PROJECT=${name} ` +
        '(docs/runbook-deploy.md, "Moving to several projects (v2 A1)").',
    );
  }
  return { projects, defaultProject: name, singleProjectForm: true, issues, warnings, listedWithoutKey };
}

export class ConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n - ${issues.join('\n - ')}`);
    this.name = 'ConfigError';
  }
}

/** Parses and validates environment variables. Never logs or echoes values, only names. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = MAIN_ENV_SCHEMA.safeParse(env);
  const projects = projectsFrom(env);
  if (!parsed.success || projects.issues.length > 0) {
    throw new ConfigError([
      ...projects.issues,
      ...(parsed.success
        ? []
        : parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)),
    ]);
  }
  const e = parsed.data;
  const { interactive, job, maintenance } = {
    interactive: e.RESERVE_FLOOR_INTERACTIVE,
    job: e.RESERVE_FLOOR_JOB,
    maintenance: e.RESERVE_FLOOR_MAINTENANCE,
  };
  if (!(interactive <= job && job <= maintenance)) {
    throw new ConfigError(['RESERVE_FLOOR_*: expected interactive <= job <= maintenance <= bulk']);
  }
  // v3 F9 (ADR 0074): an explicit bulk floor must keep the order; an unset one follows a raised maintenance floor.
  const rawBulk = env.RESERVE_FLOOR_BULK;
  const bulkFloorSet = rawBulk !== undefined && rawBulk.trim() !== '' ? e.RESERVE_FLOOR_BULK : null;
  if (bulkFloorSet !== null && bulkFloorSet < maintenance) {
    throw new ConfigError([
      `RESERVE_FLOOR_BULK (${bulkFloorSet}) is below RESERVE_FLOOR_MAINTENANCE (${maintenance}): expected interactive <= job <= maintenance <= bulk`,
    ]);
  }
  const bulk = effectiveBulkFloor(maintenance, bulkFloorSet);
  // v3 F9 amendment 1: the day floors keep the same order, checked on their own.
  const dayReserveFloors = {
    interactive: e.RESERVE_DAY_FLOOR_INTERACTIVE,
    job: e.RESERVE_DAY_FLOOR_JOB,
    maintenance: e.RESERVE_DAY_FLOOR_MAINTENANCE,
    bulk: e.RESERVE_DAY_FLOOR_BULK,
  };
  const dayOrder = dayOrderMessage(dayReserveFloors);
  if (dayOrder !== null) throw new ConfigError([`RESERVE_DAY_FLOOR_*: ${dayOrder}`]);
  // W1 (ADR 0104): the wiki never shares the bridge's file.
  if (e.WIKI_ENABLED && resolve(wikiDbPath(e.DB_PATH, e.WIKI_DB_PATH)) === resolve(e.DB_PATH))
    throw new ConfigError([
      'WIKI_DB_PATH: must not be the bridge database (DB_PATH): the wiki keeps its own file',
    ]);
  if (e.WIKI_ENABLED) {
    const live = resolve(wikiDbPath(e.DB_PATH, e.WIKI_DB_PATH));
    const trial = resolve(wikiTrialDbPath(wikiDbPath(e.DB_PATH, e.WIKI_DB_PATH), e.WIKI_TRIAL_DB_PATH));
    if (e.DB_PATH !== ':memory:' && (trial === live || trial === resolve(e.DB_PATH)))
      throw new ConfigError([
        'WIKI_TRIAL_DB_PATH: must be a file of its own, neither the wiki’s (WIKI_DB_PATH) nor the bridge’s (DB_PATH)',
      ]);
  }
  return {
    env: e.NODE_ENV,
    logLevel: e.LOG_LEVEL,
    server: { host: e.HOST, port: e.PORT, publicUrl: e.BRIDGE_PUBLIC_URL, dbPath: e.DB_PATH },
    wiki: {
      enabled: e.WIKI_ENABLED,
      dbPath: wikiDbPath(e.DB_PATH, e.WIKI_DB_PATH),
      trialDbPath: wikiTrialDbPath(wikiDbPath(e.DB_PATH, e.WIKI_DB_PATH), e.WIKI_TRIAL_DB_PATH),
      // W3b: in primary the wiki holds the canon, so nothing from LegendKeeper is synced into it.
      shadowSync: e.WIKI_ENABLED && e.WIKI_SHADOW_SYNC && e.WIKI_MODE !== 'primary',
      mode: e.WIKI_ENABLED ? e.WIKI_MODE : 'shadow',
      imageDir: wikiImageDir(e.DB_PATH, e.WIKI_IMAGE_DIR),
      imageServing: e.WIKI_IMAGE_SERVING,
    },
    lk: {
      projects: projects.projects,
      defaultProject: projects.defaultProject,
      singleProjectForm: projects.singleProjectForm,
      requireProjectForWrites: e.REQUIRE_PROJECT_FOR_WRITES,
      baseUrl: e.LK_BASE_URL,
      readOnly: e.LK_READ_ONLY,
      allowMemberAdmin: e.LK_ALLOW_MEMBER_ADMIN,
      tierLimits: { ...DEFAULT_TIER_LIMITS, ...e.LK_TIER_LIMITS },
    },
    governor: {
      reserveFloors: { interactive, job, maintenance, bulk },
      bulkFloorSet,
      dayReserveFloors,
      writeSpacingMs: e.WRITE_SPACING_MS,
      writeSpacingStretchedMs: e.WRITE_SPACING_STRETCHED_MS,
    },
    writers: { max: e.WRITERS_MAX },
    journal: { retentionDays: e.JOURNAL_RETENTION_DAYS, maxBytes: e.JOURNAL_MAX_BYTES },
    mcp: { exposePerOpTools: e.MCP_EXPOSE_PER_OP_TOOLS },
    auth: {
      sessionSecret: e.SESSION_SECRET,
      jwtSigningKey: e.JWT_SIGNING_KEY,
      ...(e.OWNER_PASSWORD_HASH ? { ownerPasswordHash: e.OWNER_PASSWORD_HASH } : {}),
    },
    secrets: {
      ...(nonEmpty(e.SECRETS_MASTER_KEY) ? { masterKey: nonEmpty(e.SECRETS_MASTER_KEY)! } : {}),
      ...(nonEmpty(e.SECRETS_MASTER_KEY_PREVIOUS)
        ? { previousMasterKey: nonEmpty(e.SECRETS_MASTER_KEY_PREVIOUS)! }
        : {}),
    },
    warnings: [
      ...projects.warnings,
      ...(nonEmpty(e.SECRETS_MASTER_KEY) === undefined
        ? [MASTER_KEY_NOT_SET_WARNING]
        : (nonEmpty(e.SECRETS_MASTER_KEY)?.length ?? 0) < 32
          ? [MASTER_KEY_SHORT_WARNING]
          : []),
    ],
  };
}

/** The start-up warnings about the secret store's master key (a runtime that keeps no secrets does not log them). */
export const MASTER_KEY_NOT_SET_WARNING =
  'SECRETS_MASTER_KEY is not set: keys and the owner credentials cannot be kept in the encrypted store, so they are read from the env file only. Run `sudo /opt/lk-bridge/bin/env-sync.sh` to generate it.';
export const MASTER_KEY_SHORT_WARNING =
  'SECRETS_MASTER_KEY is shorter than 32 characters, so the encrypted secret store is not used.';

export * from './lk.js';
export * from './jobs.js';
export { AuthConfigError, loadAuthConfig, type AuthConfig } from './auth.js';
export { defaultPolicySettings, loadPolicyConfig, PolicyConfigError, type PolicySettings } from './policy.js';
export * from './tools.js';
export * from './admin.js';
export * from './maintenance.js';

/** W2b (ADR 0108): the wiki's image store: WIKI_IMAGE_DIR, or `wiki-images/` next to the bridge's database. */
export function wikiImageDir(dbPath: string, dir: string | undefined): string {
  if (dir !== undefined && dir.trim() !== '') return dir;
  return join(dbPath === ':memory:' ? '.' : dirname(dbPath), 'wiki-images');
}

/** W3a (ADR 0113): the trial wiki's file: WIKI_TRIAL_DB_PATH, or `wiki-trial.db` next to the wiki's own. */
export function wikiTrialDbPath(wikiPath: string, trialPath: string | undefined): string {
  if (trialPath !== undefined && trialPath.trim() !== '') return trialPath;
  return wikiPath === ':memory:' ? ':memory:' : join(dirname(wikiPath), 'wiki-trial.db');
}

/** W1 (ADR 0104): the wiki's database path: WIKI_DB_PATH, or `wiki.db` next to the bridge's database. */
export function wikiDbPath(dbPath: string, wikiPath: string | undefined): string {
  if (wikiPath !== undefined && wikiPath.trim() !== '') return wikiPath;
  return dbPath === ':memory:' ? ':memory:' : join(dirname(dbPath), 'wiki.db');
}
