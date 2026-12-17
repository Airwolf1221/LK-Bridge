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
