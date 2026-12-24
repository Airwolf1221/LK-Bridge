/**
 * W6.0b (ADR 0167): who may build draft pages in LegendKeeper with `lk_draft`. `LK_DRAFT_PROFILES` names the connection
 * profiles, as `LK_READ_PROFILES` does for reading; empty turns the tool off. The connection needs write scope as well.
 * Read live, on every list and every call.
 */
import type { ToolsSettings } from '../../config/tools.js';
import { LK_READ_SENTENCE, mayReadLegendKeeper, namesProfile } from './lk-read-access.js';

/** The setting's default: the owner's Claude profile. */
export const DEFAULT_LK_DRAFT_PROFILES = 'Claude';

/** The one sentence a profile that may draft is told, in the instructions, `bridge_info` and `wiki_guide`. */
export const LK_DRAFT_SENTENCE =
  'When the owner asks to see a page idea in LegendKeeper, you may build it with lk_draft (temporary): hidden draft pages of its own only, with sample text only, and never the owner’s pages.';

export function mayDraftInLegendKeeper(
  settings: Pick<ToolsSettings, 'lkDraftProfiles'> | undefined,
  profile: string | null | undefined,
): boolean {
  return namesProfile(settings?.lkDraftProfiles ?? DEFAULT_LK_DRAFT_PROFILES, profile);
}

/** What a profile is told of LegendKeeper: a sentence for each of the two tools it may use, or null for neither. */
export function legendKeeperSentences(
  settings: Pick<ToolsSettings, 'lkReadProfiles' | 'lkDraftProfiles'> | undefined,
  profile: string | null | undefined,
  scope: string | null | undefined,
): string | null {
  const said = [
    ...(mayReadLegendKeeper(settings, profile) ? [LK_READ_SENTENCE] : []),
    ...(scope === 'write' && mayDraftInLegendKeeper(settings, profile) ? [LK_DRAFT_SENTENCE] : []),
  ];
  return said.length > 0 ? said.join(' ') : null;
}
