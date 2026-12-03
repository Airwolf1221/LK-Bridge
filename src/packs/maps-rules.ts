/**
 * M1 (ADR 0093): the map-page rules in force for a project: the APPROVED pack version's `maps` (never the current
 * version's), as the index taxonomy's are found. Null: no map pages (no anchoring in the sibling order, no map checks,
 * and add_map_tab refuses).
 */
import { approvedRulesOf } from './governance-audit.js';
import type { IndexTaxonomyPacks } from './indextax/rules.js';
import type { MapPagesRules } from './types.js';

export function approvedMapRules(
  packs: IndexTaxonomyPacks | null | undefined,
  projectId: string,
): MapPagesRules | null {
  if (!packs) return null;
  for (const pack of [...packs.forProject(projectId)].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const r = approvedRulesOf(pack, (id, v) => packs.store.rulesAt(id, v));
    if (r?.maps) return r.maps;
  }
  return null;
}
