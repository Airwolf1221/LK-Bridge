/**
 * W6.0 (ADR 0166): who may read LegendKeeper with `lk_read`. `LK_READ_PROFILES` names the connection profiles (their
 * labels, separated by commas, matched without case); empty turns the tool off. Read live, on every list and every call.
 */
import type { ToolsSettings } from '../../config/tools.js';

/** The setting's default: the owner's Claude profile. */
export const DEFAULT_LK_READ_PROFILES = 'Claude';

/** The one sentence a profile that may read is told, in the instructions, `bridge_info` and `wiki_guide`. */
export const LK_READ_SENTENCE =
  'You may also read the owner’s LegendKeeper project with lk_read (temporary and read-only): it is the owner’s own writing, may be unfinished, is not canon until the owner says so, and nothing from it goes into the wiki unless the owner asks for that in this conversation.';

const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();

/** The profile names the setting gives, as written (empty entries dropped). */
export function lkReadProfiles(settings: Pick<ToolsSettings, 'lkReadProfiles'> | undefined): string[] {
  const raw = settings?.lkReadProfiles ?? DEFAULT_LK_READ_PROFILES;
  return raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

/** Whether a connection on `profile` (its name; null or undefined when unknown) may read LegendKeeper. */
export function mayReadLegendKeeper(
  settings: Pick<ToolsSettings, 'lkReadProfiles'> | undefined,
  profile: string | null | undefined,
): boolean {
  if (profile === null || profile === undefined || profile.trim() === '') return false;
  const who = norm(profile);
  return lkReadProfiles(settings).some((p) => norm(p) === who);
}
