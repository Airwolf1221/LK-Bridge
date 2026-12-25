/**
 * Per-project settings (v2 A1): the JSON `settings` column of `projects`. Unknown keys are kept as they are, so a newer
 * release's settings survive a rollback, and so do the values of settings removed since.
 *
 * v2 A2: the settings are editable, one key at a time, on the dashboard's Projects page (audited
 * `project.set_setting`) and with `npm run projects -- set <project> <key> <value>`. `parseSettingValue` is the one
 * validator both use.
 *
 * LEFT-2 (#349): only two settings still do something, `visibleToAgents` and `fileSourceEnabled`. The other 33 (the
 * AI REPOSITORY root, the Characters root, the chronology, the template ids, the tree's names, the sweeps, the canon,
 * lifecycle, Last Major Revision and audit switches and the image staging folder) were read only by LegendKeeper-era
 * code that W7a removed (ADR 0145). Their definitions went; a value stored for one stays in the column, unread, and
 * `REMOVED_PROJECT_SETTINGS` lets the command line and the dashboard refuse them in words.
 */
import * as z from 'zod';

export const projectSettingsSchema = z
  .object({
    /**
     * P1 (ADR 0095): a SANDBOX project is invisible to agents. On: the owner has temporarily made it visible, so an
     * agent can be asked to rehearse something on the test world (list_projects names it; tools accept it). Default
     * off; meaningful only for a sandbox project. Background work never runs for a sandbox project, whatever this says.
     */
    visibleToAgents: z.boolean().optional(),
    /**
     * ADR 0057 decision 7 (the owner's, 17 November 2026): whether ChatGPT's file source (`file.download_url`) is
     * fetched, through the same guarded download as `url` (default on). Separate from UPLOAD_ALLOW_URL_SOURCE (`url`
     * only). Switching it on needs the owner's re-authentication; switching it off is one click. Audited.
     */
    fileSourceEnabled: z.boolean().optional(),
  })
  .loose();

export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

export type SettingKind = 'on/off';

/** The settings the dashboard and later sessions may rely on, by key, with what each is for. */
export const PROJECT_SETTING_KEYS: readonly {
  readonly key: Extract<keyof ProjectSettings, string>;
  readonly label: string;
  readonly kind: SettingKind;
  /** The value used while none is stored. */
  readonly default?: string | boolean;
  /** Editable on the dashboard and with `npm run projects -- set`. */
  readonly editable: boolean;
  readonly help?: string;
}[] = [
  {
    key: 'visibleToAgents',
    label: 'Sandbox: visible to agents',
    kind: 'on/off',
    default: false,
    editable: true,
    help: 'Only for a sandbox project (the test world, kept in the background). Off (the default): agents cannot see or use it, and list_projects does not name it. On: agents can be asked to rehearse something on it, until you switch it off; the dashboard shows when it was switched on. Scheduled work never runs for a sandbox project, on or off.',
  },
  {
    key: 'fileSourceEnabled',
    label: 'Images: ChatGPT’s file source',
    kind: 'on/off',
    default: true,
    editable: true,
    help: 'On: wiki_image downloads a ChatGPT attachment (`file`), one image or a ZIP, through the same guarded download as a `url` (https, public addresses, the port allow-list). Off: refused before anything is fetched (UPLOAD_FILE_SOURCE_DISABLED). Separate from UPLOAD_ALLOW_URL_SOURCE, which covers `url` only. Switching it on asks for your password again.',
  },
];

/**
 * LEFT-2 (#349): the settings removed because nothing read them any more. A value stored for one is kept, unread; the
 * command line and the dashboard's route refuse to set one, saying so.
 */
export const REMOVED_PROJECT_SETTINGS: ReadonlySet<string> = new Set([
  'aiRepositoryRootId',
  'charactersRootId',
  'chronologyResourceId',
  'templateIds',
  'treePropertiesName',
  'treeReferenceTypeRow',
  'treeScopeRow',
  'treeIndexScopeRow',
  'treeCanonicalNameRow',
  'treeSweepEnabled',
  'assetRefreshEnabled',
  'factsPropertyName',
  'canonicalRules',
  'agentDefaultStatus',
  'lifecycle',
  'useEtagVersions',
  'imageStagingFolder',
  'imageStagingMaxDays',
  'lmrWritePage',
  'lmrBlockEdits',
  'lmrChronologyTable',
  'lmrRestore',
  'lmrPackTools',
  'lmrFacts',
  'lmrNamesTagsMoves',
  'lmrLinkCollections',
  'lmrTimelineMap',
  'lmrAuditSplit',
  'lmrHousekeepingKeys',
  'checkNationSubindexNames',
  'checkTerritoryCategories',
  'checkCategoryHomes',
  'checkTemplatedNames',
]);

export interface ParsedSettings {
  readonly settings: ProjectSettings;
  /** Why the stored text could not be used as it is (it is then treated as empty), or null. */
  readonly problem: string | null;
}

/** Parses the stored JSON. Never throws: unreadable or invalid settings read as `{}` with the reason. */
export function parseProjectSettings(text: string | null | undefined): ParsedSettings {
  if (text === null || text === undefined || text.trim() === '') return { settings: {}, problem: null };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { settings: {}, problem: 'the stored settings are not valid JSON' };
  }
  const r = projectSettingsSchema.safeParse(raw);
  if (!r.success) {
    return {
      settings: {},
      problem: r.error.issues.map((i) => `${i.path.join('.') || 'settings'}: ${i.message}`).join('; '),
    };
  }
  return { settings: r.data, problem: null };
}

/**
 * P1 (ADR 0095): settings that mean something only for a sandbox project. Throws `SettingValueError` when `key` is one
 * of them and the project is not a sandbox (switching it off, or clearing it, is always fine).
 */
export function assertSettingApplies(
  key: string,
  value: string | number | boolean | null,
  project: { readonly name: string; readonly isSandbox: boolean },
): void {
  if (key === 'visibleToAgents' && value === true && !project.isSandbox) {
    throw new SettingValueError(
      `"visibleToAgents" is for a sandbox project, and "${project.name}" is not one: every ordinary project is visible to agents already.`,
    );
  }
}

export class SettingValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingValueError';
  }
}

/**
 * Validates one editable setting from text (the CLI) or JSON (the dashboard). `null` (or the text `-`) clears it, so
 * the default applies again. Throws `SettingValueError` with a plain-language reason.
 */
export function parseSettingValue(key: string, value: unknown): boolean | null {
  const def = PROJECT_SETTING_KEYS.find((k) => k.key === key);
  if (!def) {
    const known = PROJECT_SETTING_KEYS.filter((k) => k.editable).map((k) => k.key);
    if (REMOVED_PROJECT_SETTINGS.has(key))
      throw new SettingValueError(
        `"${key}" was removed: nothing read it since the LegendKeeper-era code went (W7a). A value stored for it is kept but does nothing. Settings: ${known.join(', ')}.`,
      );
    throw new SettingValueError(`Unknown setting "${key}". Settings: ${known.join(', ')}.`);
  }
  if (!def.editable) throw new SettingValueError(`"${key}" cannot be edited here yet.`);
  if (value === null || value === undefined || value === '-') return null;
  if (typeof value === 'boolean') return value;
  const t = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['on', 'true', 'yes', '1'].includes(t)) return true;
  if (['off', 'false', 'no', '0'].includes(t)) return false;
  throw new SettingValueError(`"${key}" is on or off.`);
}
