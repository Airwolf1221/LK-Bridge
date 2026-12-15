/**
 * ADR 0114, amended in W4c (the held names): the prose check's “a name not held then” compared the words only with the
 * entity's `name` facts, so once enrichment dated names it flagged every “Bailu” after 3A 90, when her name became
 * “Yue Bailu”, though “Bailu” is her given name and part of the name she held. The rule now counts a name, alias,
 * given name or surname held at the date, or a whole-word part of a name held then (checks/live.ts, `heldAt`).
 *
 * At start, the open findings of that kind are checked again under the rule, and those no longer found are resolved
 * (not dismissed: the same words found again raise it again). It reads only those findings' blocks, and once they are
 * all current it finds nothing to do, so it runs at every start.
 */
import type { WikiStore } from '../store.js';
import { Findings, type FindingRow } from './findings.js';
import { checkProse } from './live.js';

export const HELD_NAMES_REASON =
  'Checked again when the rule changed (ADR 0114, amended in W4c): the words are a name held at the date.';

export interface HeldNamesRecheck {
  /** Open “a name not held then” findings checked again. */
  readonly checked: number;
  /** Those no longer found, now resolved. */
  readonly resolved: readonly FindingRow[];
}

/** Rechecks the open “a name not held then” findings of every wiki in the file, resolving those no longer found. */
export function recheckHeldNames(store: WikiStore): HeldNamesRecheck {
  const rows = store.db
    .prepare<[], FindingRow>(
      `SELECT * FROM findings WHERE kind = 'prose' AND state = 'open' AND item_kind = 'block' AND key LIKE 'prose:%:name:%'
        ORDER BY wiki_id, id`,
    )
    .all();
  if (!rows.length) return { checked: 0, resolved: [] };
  const findings = new Findings(store);
  const resolved: FindingRow[] = [];
  const byWiki = new Map<number, FindingRow[]>();
  for (const r of rows) byWiki.set(r.wiki_id, [...(byWiki.get(r.wiki_id) ?? []), r]);
  store.db.transaction(() => {
    for (const [wikiId, list] of byWiki) {
      const blocks = [...new Set(list.map((r) => r.item_id!))];
      const { found } = checkProse(store, wikiId, blocks);
      resolved.push(...findings.resolveNotFound(list, new Set(found.map((f) => f.key)), HELD_NAMES_REASON));
    }
  })();
  return { checked: rows.length, resolved };
}
