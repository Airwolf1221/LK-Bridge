/**
 * W4d.1 (ADR 0128, item 3): open findings examined again by the checks that raised them, outside any revision: the
 * one-off passes at start (after a rule changes, or to catch up with retractions made before findings followed facts).
 * Those no longer found are resolved, never dismissed (the same thing found again later raises it again); the reason
 * says why. Nothing new is raised here: a revision's checks raise.
 */
import type { WikiStore } from '../store.js';
import { Findings, type FindingRow } from './findings.js';
import { checkDeductions, checkLifeSpans, checkProse, unlinkedNameKeys } from './live.js';
import { normName } from './names.js';
import { checkCanonDocuments } from './canon.js';

export interface Recheck {
  readonly checked: number;
  readonly resolved: readonly FindingRow[];
}

/**
 * Re-runs the check behind each open finding given (lifespan, deduction, prose, and W4d.2's unlinked names), resolving
 * those no longer found.
 */
export function recheckFindings(store: WikiStore, rows: readonly FindingRow[], reason: string): Recheck {
  const open = rows.filter((r) => r.state === 'open');
  if (!open.length) return { checked: 0, resolved: [] };
  const findings = new Findings(store);
  const resolved: FindingRow[] = [];
  const byWiki = new Map<number, FindingRow[]>();
  for (const r of open) byWiki.set(r.wiki_id, [...(byWiki.get(r.wiki_id) ?? []), r]);
  store.db.transaction(() => {
    for (const [wikiId, list] of byWiki) {
      const found = new Set<string>();
      const ofKind = (k: string) => list.filter((r) => r.kind === k);
      const lifespan = ofKind('lifespan');
      if (lifespan.length) {
        const facts = lifespan
          .filter((r) => r.item_kind === 'fact' && r.item_id !== null)
          .map((r) => r.item_id!);
        for (const f of checkLifeSpans(store, wikiId, [], facts).found) found.add(f.key);
      }
      const deduction = ofKind('deduction');
      if (deduction.length) {
        const facts = new Set<number>();
        for (const r of deduction) {
          if (r.item_kind === 'fact' && r.item_id !== null) facts.add(r.item_id);
          const u = (JSON.parse(r.details) as { fact?: string }).fact;
          if (u)
            try {
              facts.add(store.fact(u).id);
            } catch {
              // a fact that no longer exists: the finding is not found again
            }
        }
        for (const f of checkDeductions(store, wikiId, [], [...facts]).found) found.add(f.key);
      }
      const prose = ofKind('prose');
      if (prose.length) {
        const blocks = [...new Set(prose.filter((r) => r.item_id !== null).map((r) => r.item_id!))];
        for (const f of checkProse(store, wikiId, blocks).found) found.add(f.key);
        // W7a.4 (ADR 0145): a document's dates and design history, on its entity with no item.
        const entities = new Set(
          prose.filter((r) => r.item_kind === null && r.entity_id !== null).map((r) => r.entity_id!),
        );
        for (const f of checkCanonDocuments(store, wikiId, entities).found) found.add(f.key);
      }
      const unlinked = ofKind('unlinked_name');
      if (unlinked.length) {
        const blocks = [
          ...new Set(
            unlinked.filter((r) => r.item_kind === 'block' && r.item_id !== null).map((r) => r.item_id!),
          ),
        ];
        for (const k of unlinkedNameKeys(store, wikiId, blocks)) found.add(k);
      }
      resolved.push(...findings.resolveNotFound(list, found, reason));
    }
  })();
  return { checked: open.length, resolved };
}

export const DUPLICATE_REASON =
  'A duplicate of an older open finding on the same block about the same claim (W4d.1, ADR 0128): that one stays open.';

/**
 * W4d.1 (ADR 0128, item 3; BR-026): duplicate open prose findings, the same claim on the same block found twice (two
 * values the same words stand for, or a person and one of its lives), resolved but for the oldest.
 */
export function resolveDuplicateFindings(store: WikiStore): { resolved: number } {
  const rows = store.db
    .prepare<[], FindingRow>(
      "SELECT * FROM findings WHERE kind = 'prose' AND state = 'open' AND item_kind = 'block' ORDER BY id",
    )
    .all();
  const seen = new Set<string>();
  const dupes: FindingRow[] = [];
  const personOf = (id: number | null) => {
    if (id === null) return '';
    try {
      const e = store.entity(id);
      return String(e.person_id ?? e.id);
    } catch {
      return String(id);
    }
  };
  for (const r of rows) {
    const d = JSON.parse(r.details) as {
      property?: string;
      written?: string;
      date?: string;
      sentence?: string;
    };
    const claim = [
      r.wiki_id,
      r.item_id,
      personOf(r.entity_id),
      d.property ?? 'name',
      normName(d.written ?? ''),
      d.date ?? '',
      normName(d.sentence ?? ''),
    ].join('|');
    if (seen.has(claim)) dupes.push(r);
    else seen.add(claim);
  }
  if (!dupes.length) return { resolved: 0 };
  const findings = new Findings(store);
  store.db.transaction(() => findings.resolveNotFound(dupes, new Set(), DUPLICATE_REASON))();
  return { resolved: dupes.length };
}
