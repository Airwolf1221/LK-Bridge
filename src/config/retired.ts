/**
 * W7a (ADR 0145 decision 6): the settings the registry no longer has. A retired key never stops the bridge starting: the
 * boot and `config:check` warn once, naming each one still set in the environment or saved on the Settings page, and go
 * on; env-sync comments its line out, as a warning, never a difference that stops a deploy (deploy/env.template's
 * `# @retired` lines, kept equal to this list by test/unit/config-retired.test.ts). A value saved for one stays in
 * `runtime_settings` (no data dropped). Each pull request adds exactly the keys it retires.
 */

export interface RetiredSetting {
  readonly key: string;
  /** The stage whose pull request retired it. */
  readonly retiredIn: string;
  /** Why, in a few words (what went with it). */
  readonly why: string;
}

export const RETIRED_SETTINGS: readonly RetiredSetting[] = [
  {
    key: 'MAP_TAB_COPY_MAX_FEATURES',
    retiredIn: 'W7a.2',
    why: 'add_map_tab, which copied a LegendKeeper map tab, is withdrawn',
  },
  {
    key: 'PACK_CREATE_OWNER_BATCH_MAX',
    retiredIn: 'W7a.2',
    why: 'arkona_create_owner, a pack tool, is withdrawn',
  },
  {
    key: 'WIKI_SHADOW_SYNC',
    retiredIn: 'W7a.3',
    why: 'the shadow sync, which kept the wiki in step with LegendKeeper’s snapshots, has gone; the wiki is primary',
  },
  {
    key: 'WIKI_IMPORT_GUARD_MIN_PAGES',
    retiredIn: 'W7a.3',
    why: 'the wiki import, whose sanity guard it set, has gone',
  },
  {
    key: 'WIKI_IMPORT_MAX_GOVERNANCE_SHARE',
    retiredIn: 'W7a.3',
    why: 'the wiki import, whose sanity guard it set, has gone',
  },
  {
    key: 'WIKI_IMPORT_MAX_DISPOSITION_SHARE',
    retiredIn: 'W7a.3',
    why: 'the wiki import, whose sanity guard it set, has gone',
  },
  {
    key: 'REFTYPE_BULK_MAX',
    retiredIn: 'W7a.4',
    why: 'the Reference Types page and its service have gone',
  },
  {
    key: 'INDEX_CLASSIFY_BULK_MAX',
    retiredIn: 'W7a.4',
    why: 'the index classification and its page have gone',
  },
  {
    key: 'NATION_SUBINDEX_BULK_MAX',
    retiredIn: 'W7a.4',
    why: 'the Nation Subindexes page and its service have gone',
  },
  {
    key: 'CHRONOLOGY_CHECK_DELAY_MS',
    retiredIn: 'W7a.4',
    why: 'the chronology check after an edit went with the automation',
  },
  {
    key: 'CHRONOLOGY_PROSE_DURATION_MIN_YEARS',
    retiredIn: 'W7a.4',
    why: 'the chronology prose check has gone (prose dates are not ported: decision 5, Q7)',
  },
  {
    key: 'AUTOMATION_RUN_MAX_MINUTES',
    retiredIn: 'W7a.4',
    why: 'the automation engine has gone',
  },
  {
    key: 'AUTOMATION_CAP_PER_CODE',
    retiredIn: 'W7a.4',
    why: 'the automation engine has gone',
  },
  {
    key: 'AUTOMATION_CAP_PER_RUN',
    retiredIn: 'W7a.4',
    why: 'the automation engine has gone',
  },
  {
    key: 'AUTOMATION_BUDGET_MAX_WAIT_SECONDS',
    retiredIn: 'W7a.4',
    why: 'the automation engine has gone',
  },
  {
    key: 'ART_CALL_MAX_IMAGES',
    retiredIn: 'W7a.4',
    why: 'arkona_add_character_art, a pack tool, is withdrawn',
  },
  {
    key: 'ART_CALL_MAX_GROUPS',
    retiredIn: 'W7a.4',
    why: 'arkona_add_character_art, a pack tool, is withdrawn',
  },
  {
    key: 'AUDIT_RECHECK_MAX_PAGES',
    retiredIn: 'W7a.4',
    why: 'the audits have gone',
  },
  {
    key: 'INCONSISTENCY_REPORTS_PER_RUN_MAX',
    retiredIn: 'W7a.4',
    why: 'the inconsistency sweeps have gone; the wiki’s checks raise findings',
  },
  {
    key: 'INCONSISTENCY_QUESTIONS_PER_RUN_MAX',
    retiredIn: 'W7a.4',
    why: 'the inconsistency sweeps have gone; the wiki’s checks raise findings',
  },
  {
    key: 'INCONSISTENCY_CACHE_MAX_PASSAGES',
    retiredIn: 'W7a.4',
    why: 'the inconsistency sweeps, whose cache it bounded, have gone',
  },
  {
    key: 'RETIRED_TERM_STOPLIST',
    retiredIn: 'W7a.4',
    why: 'declaring retired terms went with the inconsistency engine; the wiki reads the declarations',
  },
  {
    key: 'RETIRED_TERM_MIN_LENGTH',
    retiredIn: 'W7a.4',
    why: 'declaring retired terms went with the inconsistency engine; the wiki reads the declarations',
  },
  {
    key: 'CLEANUP_SMALL_EDIT_MAX_WORDS',
    retiredIn: 'W7a.4',
    why: 'the current-canon clean-up has gone; the wiki’s canon check raises findings',
  },
  {
    key: 'CANON_ONLY_LINT',
    retiredIn: 'W7a.4',
    why: 'the write-time lint has gone; the wiki’s canon check raises findings',
  },
  {
    key: 'CLEANUP_EDITS_PER_RUN_MAX',
    retiredIn: 'W7a.4',
    why: 'the current-canon clean-up has gone; the wiki’s canon check raises findings',
  },
  {
    key: 'CLEANUP_PROPOSALS_PER_RUN_MAX',
    retiredIn: 'W7a.4',
    why: 'the current-canon clean-up has gone; the wiki’s canon check raises findings',
  },
  {
    key: 'LK_READ_ONLY',
    retiredIn: 'W7a.5',
    why: 'the job engine, whose read-only mode it set, has gone',
  },
  {
    key: 'WRITERS_MAX',
    retiredIn: 'W7a.5',
    why: 'the job engine and its writer slots have gone',
  },
  {
    key: 'LK_ALLOW_MEMBER_ADMIN',
    retiredIn: 'W7a.5',
    why: 'the job engine, which ran member and invite writes, has gone',
  },
  {
    key: 'POLICY_PROPOSAL_EXPIRY_DAYS',
    retiredIn: 'W7a.5',
    why: 'proposals and their write gate have gone',
  },
  {
    key: 'POLICY_EXPIRY_SWEEP_SECONDS',
    retiredIn: 'W7a.5',
    why: 'proposals and their write gate have gone',
  },
  {
    key: 'POLICY_PROPOSAL_RETENTION_DAYS',
    retiredIn: 'W7a.5',
    why: 'proposals and their write gate have gone',
  },
  {
    key: 'RETAG_RUNS_KEPT',
    retiredIn: 'W7a.5',
    why: 'the retag runs and their database prune have gone',
  },
  {
    key: 'HIDDEN_DOCUMENT_NAME',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper page tools that hid a document have gone',
  },
  {
    key: 'MCP_EXPOSE_PER_OP_TOOLS',
    retiredIn: 'W7a.5',
    why: 'the per-operation LegendKeeper tools have gone with the job engine',
  },
  {
    key: 'MCP_RESULT_MAX_CHARS',
    retiredIn: 'W7a.5',
    why: 'the job engine’s result handles have gone',
  },
  {
    key: 'SNAPSHOT_MIN_FREE_GB',
    retiredIn: 'W7a.5',
    why: 'the snapshot writer has gone (the store’s reader stays for the off-site mirror)',
  },
  {
    key: 'SNAPSHOT_KEEP_FULL_DAYS',
    retiredIn: 'W7a.5',
    why: 'the snapshot writer and its retention have gone',
  },
  {
    key: 'SNAPSHOT_KEEP_WEEKLY',
    retiredIn: 'W7a.5',
    why: 'the snapshot writer and its retention have gone',
  },
  {
    key: 'SNAPSHOT_KEEP_DAYS',
    retiredIn: 'W7a.5',
    why: 'the snapshot writer and its retention have gone',
  },
  {
    key: 'SNAPSHOT_SOFT_DELETE_DAYS',
    retiredIn: 'W7a.5',
    why: 'restores from snapshots have gone',
  },
  {
    key: 'DELETE_COPY_RETENTION_DAYS',
    retiredIn: 'W7a.5',
    why: 'the copy kept before an agent’s delete went with the snapshot writer',
  },
  {
    key: 'DELETE_COPY_MAX_PAGES',
    retiredIn: 'W7a.5',
    why: 'the copy kept before an agent’s delete went with the snapshot writer',
  },
  {
    key: 'LIFECYCLE_SET_MAX_PAGES',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper page lifecycle tools have gone',
  },
  {
    key: 'JOURNAL_RETENTION_DAYS',
    retiredIn: 'W7a.5',
    why: 'the job engine’s journal has gone',
  },
  {
    key: 'JOURNAL_MAX_BYTES',
    retiredIn: 'W7a.5',
    why: 'the job engine’s journal has gone',
  },
  {
    key: 'CHRONOLOGY_TABLE_WARN_BYTES',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper chronology tables and their split plan have gone',
  },
  {
    key: 'CHRONOLOGY_TABLE_SPLIT_BYTES',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper chronology tables and their split plan have gone',
  },
  {
    key: 'CHRONOLOGY_SPLIT_TARGET_BYTES',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper chronology tables and their split plan have gone',
  },
  {
    key: 'CHRONOLOGY_SPLIT_TARGET_ROWS',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper chronology tables and their split plan have gone',
  },
  {
    key: 'ART_CACHE_DIR',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper art cache has gone (the wiki keeps its own images)',
  },
  {
    key: 'ART_CACHE_MAX_MB',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper art cache has gone (the wiki keeps its own images)',
  },
  {
    key: 'IMAGE_CONVERT_CONCURRENCY',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper image upload’s conversion queue has gone (WIKI_IMAGE_CONCURRENCY sets the wiki’s)',
  },
  {
    key: 'IMAGE_STAGED_MAX_BYTES',
    retiredIn: 'W7a.5',
    why: 'staging images for LegendKeeper has gone',
  },
  {
    key: 'IMAGE_STAGING_REPORT_DAYS',
    retiredIn: 'W7a.5',
    why: 'staging images for LegendKeeper has gone',
  },
  {
    key: 'IMAGE_STAGING_MAX_DAYS',
    retiredIn: 'W7a.5',
    why: 'staging images for LegendKeeper has gone',
  },
  {
    key: 'IMAGE_STAGING_MIN_FREE_GB',
    retiredIn: 'W7a.5',
    why: 'staging images for LegendKeeper has gone',
  },
  {
    key: 'ASSET_BYTES_RETENTION_DAYS',
    retiredIn: 'W7a.5',
    why: 'the bytes kept before a LegendKeeper asset delete have gone with the asset tools',
  },
  {
    key: 'ASSET_URL_RELIST_MS',
    retiredIn: 'W7a.5',
    why: 'the LegendKeeper asset URL check has gone with the asset tools',
  },
];

const BY_KEY = new Map(RETIRED_SETTINGS.map((s) => [s.key, s]));

/** Whether `key` is a retired setting. */
export const isRetiredSetting = (key: string): boolean => BY_KEY.has(key);

/** The warning for one retired key found set (names only, never a value). */
export function retiredSettingWarning(key: string, where: 'environment' | 'saved'): string {
  const s = BY_KEY.get(key);
  const stage = s?.retiredIn ?? 'W7a';
  return where === 'environment'
    ? `${key}: retired in ${stage}; ignored; you may comment it out (${s?.why ?? 'its area went'})`
    : `${key}: retired in ${stage}; the value saved on the Settings page is ignored and kept (${s?.why ?? 'its area went'})`;
}

/** The warnings for the retired keys set (to anything, even empty) in `env`, in the list's order. */
export function retiredEnvWarnings(env: Readonly<Record<string, string | undefined>>): string[] {
  return RETIRED_SETTINGS.filter((s) => env[s.key] !== undefined).map((s) =>
    retiredSettingWarning(s.key, 'environment'),
  );
}

/** The warnings for retired keys among the saved Settings-page keys (`dash.cfg.<KEY>`, given as KEY). */
export function retiredSavedWarnings(savedKeys: Iterable<string>): string[] {
  const saved = new Set(savedKeys);
  return RETIRED_SETTINGS.filter((s) => saved.has(s.key)).map((s) => retiredSettingWarning(s.key, 'saved'));
}
