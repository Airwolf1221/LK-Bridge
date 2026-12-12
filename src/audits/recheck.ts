/**
 * A1 (ADR 0101): what "Re-check" does for each finding code, and which pages a finding involves.
 *
 * Every finding code has an entry here (typed `Record<FindingCode, …>`, so a new code without one does not compile):
 *
 * - **pages**: the finding is about pages the bridge can name from its evidence. The re-check reads every one of them
 *   live (its settings, sidebar and documents), lists the children of the parents named, swaps them all into the
 *   snapshot's model and runs the check that made the finding again (src/audits/service.ts). Which pages a finding
 *   involves is said per code by {@link Involves}: named evidence fields that hold page ids, and the page's place in
 *   the tree (its parent, its parent's children, its own children or subtree). Nothing is guessed from the message.
 * - **check**: the finding is not about a bounded set of pages (the asset library, a rule, a run of the chronology
 *   check, the full-text index). "Run this check now" runs that one check again over the current snapshot, with the
 *   pages the bridge itself wrote since then read live.
 * - **none**: the finding is about the audit run itself; there is no re-check, and the reason says what clears it.
 *
 * A pages finding whose page set is larger than `AUDIT_RECHECK_MAX_PAGES` is offered as a check instead.
 */
import type { Finding, FindingCode } from './types.js';

export type RecheckMode = 'pages' | 'check' | 'none';

/** The findings API's `recheck` field (the dashboard's button and the agents' tool read it). */
export interface RecheckView {
  readonly mode: RecheckMode;
  /** pages: how many pages the re-check reads live (at least; new children found by a listing are read too). */
  readonly pages?: number;
  /** check: why it is a check and not a page re-check; none: why there is no re-check and what clears it. */
  readonly reason?: string;
}

/** The checks a re-check can run: an id of `CHECKS` (src/audits/service.ts), or one of the two services' own. */
export type RecheckCheck =
  | 'rules'
  | 'references'
  | 'unclassified'
  | 'ordering'
  | 'taxonomy'
  | 'reference-types'
  | 'index-taxonomy'
  | 'nation-taxonomy'
  | 'templated-names'
  | 'facts'
  | 'lifecycle'
  | 'keep-regions'
  /** The chronology check itself (it reads LegendKeeper), then its findings folded in as an audit does. */
  | 'chronology'
  | 'assets'
  | 'art-layout'
  | 'governance'
  | 'consistency'
  | 'narrative'
  | 'writes'
  | 'chronology-prose'
  | 'retired-descriptions'
  /** I1.4 (ADR 0103, part 6): citations of a page by a title it no longer has. */
  | 'stale-page-names'
  | 'maps'
  /** The undated-events scan (its own category, committed by the scan). */
  | 'undated';

/** The checks whose findings come from the snapshot model (so the pages the bridge wrote since are read live). */
export const MODEL_CHECKS: ReadonlySet<RecheckCheck> = new Set<RecheckCheck>([
  'rules',
  'references',
  'unclassified',
  'ordering',
  'taxonomy',
  'reference-types',
  'index-taxonomy',
  'nation-taxonomy',
  'templated-names',
  'facts',
  'lifecycle',
  'keep-regions',
  'art-layout',
  'governance',
  'narrative',
  'maps',
]);

/** How a check is named to the owner (the button's confirmation and the result). */
export const CHECK_LABEL: Readonly<Record<RecheckCheck, string>> = {
  rules: 'the rules, template and tag check',
  references: 'the references check',
  unclassified: 'the unclassified pages check',
  ordering: 'the ordering check',
  taxonomy: 'the taxonomy check',
  'reference-types': 'the Reference Type check',
  'index-taxonomy': 'the index classification check',
  'nation-taxonomy': 'the territory and nation check',
  'templated-names': 'the templated names check',
  facts: 'the facts check',
  lifecycle: 'the lifecycle check',
  'keep-regions': 'the keep regions check',
  chronology: 'the chronology check',
  assets: 'the asset library check',
  'art-layout': 'the art layout check',
  governance: 'the governance check',
  consistency: 'the consistency check',
  narrative: 'the narrative check',
  writes: 'the unsettled writes check',
  'chronology-prose': 'the chronology prose check',
  'retired-descriptions': 'the retired descriptions check',
  'stale-page-names': 'the stale page-name check',
  maps: 'the map pages check',
  undated: 'the undated events scan',
};

/**
 * The pages a finding involves besides its own page, said per code. Evidence paths are dotted (`target.id`); `[]`
 * steps into each item of an array (`pages[].id`). A path that holds no string is skipped.
 */
export interface Involves {
  /** Evidence fields naming further pages, each read live. */
  readonly ids?: readonly string[];
  /** Evidence fields naming pages whose children are listed live (the page itself read too). */
  readonly lists?: readonly string[];
  /**
   * The finding page's parent: `read` (read live), `list` (read, and its children listed: their names and places), or
   * `family` (read, listed, and every child read live: the page's siblings matter to the check).
   */
  readonly parent?: 'read' | 'list' | 'family';
  /** The finding page's own children: `list` (listed), `family` (each read), or `subtree` (every page under it read). */
  readonly self?: 'list' | 'family' | 'subtree';
  /** Evidence fields naming pages whose whole subtree is read live (a story: its acts, chapters, maps and plans). */
  readonly subtrees?: readonly string[];
}

export type RecheckSpec =
  | { readonly mode: 'pages'; readonly check: RecheckCheck; readonly involves: Involves }
  | { readonly mode: 'check'; readonly check: RecheckCheck; readonly why: string }
  | { readonly mode: 'none'; readonly why: string };

const own = (check: RecheckCheck, involves: Involves = {}): RecheckSpec => ({
  mode: 'pages',
  check,
  involves,
});
const run = (check: RecheckCheck, why: string): RecheckSpec => ({ mode: 'check', check, why });

const RULE_WHY = 'This finding is about an audit rule and the templates, not a page.';
const CHRONOLOGY_WHY =
  'Chronology findings come from the chronology check, which reads the chronology table and the timeline live; the button runs it now (the same as “Run the check now” on the Chronology page).';
const CHRONO: RecheckSpec = run('chronology', CHRONOLOGY_WHY);
const ART_WHY = 'This finding is about the asset library’s folders, not a bounded set of pages.';
const PROSE_WHY =
  'Chronology prose findings come from the full-text index and the migration map, not from pages read one by one.';
const CONSISTENCY_WHY =
  'Consistency findings compare facts across every Authoritative page through the facts index, so the check runs again as a whole.';
const RETIRED_WHY = 'Retired descriptions come from the full-text index against your declarations.';
const UNDATED_WHY =
  'Undated events come from the undated-events scan of the snapshots, which runs again as a whole.';
const DRIFT: Involves = { parent: 'read' };

/** Every finding code's re-check (A1, ADR 0101). */
export const RECHECK: Readonly<Record<FindingCode, RecheckSpec>> = {
  // ---- rules
  no_matching_rule: own('rules'),
  ambiguous_owner_rule: own('rules'),
  incomplete_owner_ancestry: own('rules', { parent: 'read' }),
  ambiguous_ancestor: own('rules', { parent: 'read' }),
  ambiguous_template: run('rules', RULE_WHY),
  template_not_found: run('rules', RULE_WHY),
  rule_selector_unknown: run(
    'rules',
    'This finding is about an audit rule and the type registry, not a page.',
  ),
  // ---- template
  property_kind_mismatch: own('rules'),
  property_order_mismatch: own('rules'),
  property_presentation_mismatch: own('rules'),
  property_row_order_mismatch: own('rules'),
  document_type_mismatch: own('rules'),
  document_order_mismatch: own('rules'),
  property_missing: own('rules'),
  property_row_missing: own('rules'),
  document_missing: own('rules'),
  // ---- audit
  templates_unavailable: run('rules', 'This finding is about the snapshot’s templates, not a page.'),
  lifecycle_not_configured: run(
    'lifecycle',
    'This finding is about the lifecycle settings; once the two lifecycle indexes are confirmed, the check runs again here.',
  ),
  chronology_not_checked: CHRONO,
  stale_snapshot: {
    mode: 'none',
    why: 'This finding is about the age of the snapshot the audit read, not a page: it clears at the next audit of a newer full snapshot (Snapshots page: “Take a full snapshot now”).',
  },
  // ---- tags (the tag-definition document's findings are about its own page)
  missing_required_tags: own('rules'),
  tags_outside_definition: own('rules'),
  identity_token_outdated: own('rules'),
  duplicate_tags: own('rules'),
  tags_out_of_order: own('rules'),
  tags_held: own('rules'),
  tag_definition_invalid: own('rules'),
  tag_rule_unknown: own('rules'),
  // ---- references: the page holding the link, and the page it points at
  missing_target: own('references', { ids: ['target'] }),
  inaccessible_target: own('references', { ids: ['target'] }),
  deleted_target: own('references', { ids: ['target'] }),
  canon_refers_to_archived: own('references', { ids: ['target.id'] }),
  unclassified_page: own('unclassified'),
  // ---- ordering: the page, the page it belongs after, and its parent's children as listed now
  out_of_order: own('ordering', { ids: ['belongsAfter.id'], lists: ['parent.id'], parent: 'list' }),
  // ---- taxonomy
  race_not_in_taxonomy: own('taxonomy'),
  character_core_missing: own('taxonomy', { lists: ['index.id'] }),
  core_compact_wording: own('taxonomy', { ids: ['art.id'] }),
  reference_type_noncanonical: own('reference-types'),
  owner_identity_copy_drift: own('taxonomy', { ids: ['identity.id'] }),
  index_prefix: own('index-taxonomy'),
  index_tags: own('index-taxonomy'),
  nation_subindex_nonstandard: own('nation-taxonomy', { ids: ['nation.id'] }),
  territory_category_missing: own('nation-taxonomy', { lists: ['in.id'] }),
  category_home_mismatch: own('nation-taxonomy', { ids: ['home.id'] }),
  name_nontemplated: own('templated-names'),
  reference_type_category_mismatch: own('reference-types'),
  race_index_mismatch: own('taxonomy', { parent: 'read' }),
  taxonomy_entry_without_pages: own('taxonomy', { self: 'list' }),
  taxonomy_index_renamed: own('taxonomy', DRIFT),
  taxonomy_source_missing: own('taxonomy', DRIFT),
  taxonomy_source_moved: own('taxonomy', DRIFT),
  taxonomy_parent_mismatch: own('taxonomy', DRIFT),
  taxonomy_index_without_entry: own('taxonomy', DRIFT),
  taxonomy_type_root_missing: own('taxonomy', DRIFT),
  taxonomy_entry_unreviewed: run(
    'taxonomy',
    'This finding is about a taxonomy entry the registry has not reviewed, not a page.',
  ),
  // ---- facts
  subject_mismatch: own('facts'),
  canonical_name_mismatch: own('facts'),
  unknown_reference_type: own('facts'),
  // ---- lifecycle
  lifecycle_inconsistent: own('lifecycle'),
  lifecycle_set_inconsistent: own('lifecycle'),
  lifecycle_record_incomplete: run(
    'lifecycle',
    'This finding is about a lifecycle record in the bridge’s database; the check reads the records as they are now.',
  ),
  lifecycle_set_incomplete: run(
    'lifecycle',
    'This finding is about a lifecycle set record in the bridge’s database; the check reads the records as they are now.',
  ),
  lifecycle_tag_not_leading: own('lifecycle'),
  au_status_tag_mismatch: own('lifecycle'),
  // ---- keep regions
  line_break_paragraph: own('keep-regions'),
  inline_icon_page: own('keep-regions'),
  unsupported_blocks: own('keep-regions'),
  collection_blocks: own('keep-regions'),
  // ---- chronology (the chronology check itself)
  chronology_row_without_event: CHRONO,
  chronology_event_without_row: CHRONO,
  chronology_event_in_tie: CHRONO,
  chronology_date_mismatch: CHRONO,
  chronology_name_drift: CHRONO,
  chronology_row_out_of_order: CHRONO,
  chronology_wrong_kcy: CHRONO,
  chronology_count_mismatch: CHRONO,
  chronology_wrong_uri: CHRONO,
  chronology_unreadable_date: CHRONO,
  chronology_date_text_differs: CHRONO,
  chronology_not_found: CHRONO,
  chronology_row_in_wrong_part: CHRONO,
  chronology_main_link_label: CHRONO,
  chronology_parts_out_of_order: CHRONO,
  chronology_table_size_warning: CHRONO,
  chronology_table_split_due: CHRONO,
  // ---- assets
  duplicate_asset_folders: run('assets', ART_WHY),
  art_outfit_folder_single: run('art-layout', ART_WHY),
  art_loose_outfit_pieces: run('art-layout', ART_WHY),
  art_legacy_folder_empty: run('art-layout', ART_WHY),
  art_legacy_folder_holds_assets: run('art-layout', ART_WHY),
  art_asset_name: run('art-layout', ART_WHY),
  art_stale_folder_ref: own('art-layout'),
  // ---- undated events
  undated_explicit: run('undated', UNDATED_WHY),
  undated_relative: run('undated', UNDATED_WHY),
  undated_agent: run('undated', UNDATED_WHY),
  // ---- chronology prose
  chronology_prose_kcy: run('chronology-prose', PROSE_WHY),
  chronology_prose_old_date: run('chronology-prose', PROSE_WHY),
  chronology_prose_review: run('chronology-prose', PROSE_WHY),
  chronology_prose_unreadable: run('chronology-prose', PROSE_WHY),
  // ---- retired descriptions
  retired_description: run('retired-descriptions', RETIRED_WHY),
  retired_description_negated: run('retired-descriptions', RETIRED_WHY),
  // ---- I1.4: stale title citations
  stale_page_name: run(
    'stale-page-names',
    'This finding comes from the rename history and the full-text index; the check is run again over them as they are now.',
  ),
  // ---- maps
  map_page_name_nonstandard: own('maps', { parent: 'read' }),
  map_tab_name_nonstandard: own('maps'),
  map_tab_date_unreadable: own('maps'),
  map_tabs_mixed_images: own('maps'),
  map_political_region_unlinked: own('maps', { ids: ['link.id'] }),
  // ---- writes
  write_outcome_unknown: run(
    'writes',
    'This finding is about one of the bridge’s own writes whose outcome is unknown; the check reads the reconciler’s record as it is now.',
  ),
  // ---- governance: the governance page the finding is on, read live with its tabs
  governance_unknown_tool: own('governance'),
  governance_external_name: own('governance'),
  governance_missing_reference: own('governance'),
  // ---- consistency
  consistency_birth: run('consistency', CONSISTENCY_WHY),
  consistency_death: run('consistency', CONSISTENCY_WHY),
  consistency_identity: run('consistency', CONSISTENCY_WHY),
  consistency_chronology: run('consistency', CONSISTENCY_WHY),
  // ---- narrative: the page, and the story structure around it the check compares it with
  narrative_root_missing: run(
    'narrative',
    'This finding is about the Narratives root not being found, not a page.',
  ),
  narrative_main_index_missing: own('narrative', { self: 'list' }),
  narrative_au_index_missing: own('narrative', { ids: ['definition.id'], self: 'list' }),
  narrative_unknown_continuity: own('narrative'),
  narrative_reserved_word: own('narrative'),
  narrative_story_map_missing: own('narrative', { self: 'list' }),
  narrative_story_map_not_first: own('narrative', { parent: 'list' }),
  narrative_empty_act: own('narrative', { self: 'list' }),
  narrative_wrong_act: own('narrative', { subtrees: ['story'] }),
  narrative_continuity_mismatch: own('narrative'),
  narrative_tags: own('narrative'),
  narrative_unnamed: own('narrative', { parent: 'read' }),
  narrative_number_gap: own('narrative', { self: 'subtree' }),
  narrative_number_duplicate: own('narrative', { ids: ['pages[].id'], subtrees: ['story'] }),
  narrative_number_mismatch: own('narrative', { subtrees: ['story'] }),
  narrative_chapter_without_plan: own('narrative', { subtrees: ['story'] }),
  narrative_plan_drafted_without_chapter: own('narrative', { subtrees: ['story'] }),
  narrative_link_broken: own('narrative', { ids: ['target.id'] }),
  narrative_gate_open: own('narrative', { ids: ['chapter.id'] }),
  narrative_dateline_mismatch: own('narrative'),
  narrative_date_unreadable: own('narrative'),
  narrative_date_backwards: own('narrative', { subtrees: ['story'] }),
  narrative_date_outside_span: own('narrative', { subtrees: ['story'] }),
  narrative_placeholder: own('narrative'),
  narrative_lifecycle_page: own('narrative'),
};

export function recheckSpecOf(code: string): RecheckSpec | null {
  return Object.hasOwn(RECHECK, code) ? RECHECK[code as FindingCode] : null;
}

// ============================================================================================ involvement

/** Where a page sits, from whatever the caller knows (the snapshot model at a re-check, the tree at a listing). */
export interface TreeLookup {
  parentOf(id: string): string | null | undefined;
  childrenOf(id: string): readonly string[];
}

export interface Involved {
  /** Pages read live, the finding's own page first. */
  readonly pages: readonly string[];
  /** Parents whose children are listed live (their names, ranks and parents). */
  readonly lists: readonly string[];
}

/** The strings at an evidence path (`a.b`, `a[].b`). */
export function evidencePath(evidence: unknown, path: string): string[] {
  let cur: unknown[] = [evidence];
  for (const raw of path.split('.')) {
    const each = raw.endsWith('[]');
    const key = each ? raw.slice(0, -2) : raw;
    const next: unknown[] = [];
    for (const v of cur) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const x = (v as Record<string, unknown>)[key];
      if (each) {
        if (Array.isArray(x)) next.push(...(x as unknown[]));
      } else next.push(x);
    }
    cur = next;
  }
  return cur.filter((v): v is string => typeof v === 'string' && v !== '');
}

/** The most pages a subtree walk visits (a walk past it is over any cap anyway). */
const WALK_LIMIT = 5_000;

/** The pages a finding involves, as its code's {@link Involves} says (empty when it names none: then it is a check). */
export function involvedPages(
  f: Pick<Finding, 'pageId' | 'evidence'>,
  inv: Involves,
  tree: TreeLookup,
): Involved {
  const pages = new Set<string>();
  const lists = new Set<string>();
  if (!f.pageId) return { pages: [], lists: [] };
  pages.add(f.pageId);
  for (const path of inv.ids ?? []) for (const id of evidencePath(f.evidence, path)) pages.add(id);
  for (const path of inv.lists ?? [])
    for (const id of evidencePath(f.evidence, path)) {
      pages.add(id);
      lists.add(id);
    }
  if (inv.parent) {
    const parent = tree.parentOf(f.pageId);
    if (parent) {
      pages.add(parent);
      if (inv.parent !== 'read') lists.add(parent);
      if (inv.parent === 'family') for (const c of tree.childrenOf(parent)) pages.add(c);
    }
  }
  if (inv.self === 'list') lists.add(f.pageId);
  else if (inv.self === 'family') {
    lists.add(f.pageId);
    for (const c of tree.childrenOf(f.pageId)) pages.add(c);
  }
  const roots = [
    ...(inv.self === 'subtree' ? [f.pageId] : []),
    ...(inv.subtrees ?? []).flatMap((path) => evidencePath(f.evidence, path)),
  ];
  const walked = new Set<string>(roots);
  const queue = [...roots];
  for (const root of roots) pages.add(root);
  for (let i = 0; i < queue.length && pages.size < WALK_LIMIT; i++) {
    const id = queue[i]!;
    const kids = tree.childrenOf(id);
    if (kids.length > 0) lists.add(id);
    for (const c of kids)
      if (!walked.has(c)) {
        walked.add(c);
        pages.add(c);
        queue.push(c);
      }
  }
  return { pages: [...pages], lists: [...lists] };
}

/** The re-check a finding offers (the findings API's `recheck`), given where its pages sit and the cap. */
export function recheckViewOf(
  f: Pick<Finding, 'code' | 'pageId' | 'evidence' | 'state'>,
  tree: TreeLookup,
  cap: number,
): RecheckView {
  if (f.state !== 'open') return { mode: 'none', reason: 'This finding is no longer present.' };
  const spec = recheckSpecOf(f.code);
  if (!spec)
    return { mode: 'none', reason: 'This finding’s code is not known to this version of the bridge.' };
  if (spec.mode === 'none') return { mode: 'none', reason: spec.why };
  if (spec.mode === 'check') return { mode: 'check', reason: spec.why };
  const inv = involvedPages(f, spec.involves, tree);
  if (inv.pages.length === 0)
    return {
      mode: 'check',
      reason: `This finding names no page, so ${CHECK_LABEL[spec.check]} runs again over the current snapshot.`,
    };
  if (inv.pages.length > cap)
    return { mode: 'check', reason: overCapReason(inv.pages.length, cap, spec.check) };
  return { mode: 'pages', pages: inv.pages.length };
}

export function overCapReason(pages: number, cap: number, check: RecheckCheck): string {
  return `This finding involves ${pages} pages, more than the ${cap} a re-check reads live (AUDIT_RECHECK_MAX_PAGES on the Settings page). “Run this check now” runs ${CHECK_LABEL[check]} again over the current snapshot instead, with the pages the bridge wrote since read live.`;
}
