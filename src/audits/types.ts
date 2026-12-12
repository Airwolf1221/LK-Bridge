/**
 * Shared types of the audits (v2 E2, PLAN-v2 4.12, ADR 0044): findings only, read from the snapshots.
 *
 * An audit reads the newest complete full snapshot plus any later change snapshots (the snapshot store, E1a), and the
 * bridge's own stored knowledge (the type registry, the lifecycle settings and records, the chronology check's last run).
 * It never reads LegendKeeper and never changes anything. A finding may offer "Propose a fix", which is a separate,
 * owner-initiated action (src/audits/fixes.ts) that re-reads its target live and creates an ordinary proposal.
 */

export type Severity = 'error' | 'warning' | 'info';
export const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info'];

/** The finding categories (the summary's rows). */
export type Category =
  | 'rules' // which rule owns a page: no rule, several rules, a rule's own ambiguity
  | 'template' // a page's sidebar and tabs against its template's
  | 'tags' // the tag rules
  | 'references' // mentions and collection items that point nowhere, and canon pointing at archived pages
  | 'unclassified' // pages with no recognised prefix
  | 'ordering' // siblings out of alphabetical order
  | 'taxonomy' // the taxonomy against the tree
  | 'facts' // Subject, Canonical Display Name, Reference Type
  | 'lifecycle' // prefix, Status, tag and place; lifecycle and set records
  | 'keep_regions' // line breaks, inline icons, unsupported blocks, collections
  | 'chronology' // D1's chronology check, folded in
  | 'assets' // v3 F2: the asset library (duplicate folders)
  | 'governance' // v3 F4a: the governance documents against the bridge (old tool names, external skills, missing names)
  | 'consistency' // v3 F4b: dates and identity facts restated differently on Authoritative pages (Contradictory only)
  | 'narrative' // v3 F4c: Narratives' layout, numbering, plans and chapters, datelines (the Narrative Integrity audit)
  | 'writes' // v3 F5a (H10): the bridge's own writes whose outcome could not be settled (the reconciler's)
  | 'undated_events'
  | 'chronology_prose' // v3 F14: dates and KCYs in Main CANON prose against the calendar and the migration map
  | 'maps' // M1: map pages and their tabs (names, political dates, one base image, polity links)
  | 'retired_descriptions' // I1: a subject described by a term the owner declared retired
  | 'audit'; // about the run itself (a stale snapshot, a missing template read)

export const CATEGORIES: readonly Category[] = [
  'rules',
  'template',
  'tags',
  'references',
  'unclassified',
  'ordering',
  'taxonomy',
  'facts',
  'lifecycle',
  'keep_regions',
  'chronology',
  'assets',
  'governance',
  'consistency',
  'narrative',
  'writes',
  'chronology_prose',
  'undated_events',
  'maps',
  'retired_descriptions',
  'audit',
];

/** What "Propose a fix" does for a finding (the tool the proposal goes through). */
export type FixKind =
  /** v3 F6b (ADR 0079): the index's prefix renamed to its approved role's (`updateResource` name; display name kept). */
  | 'index_prefix'
  /** v3 F6b: the index's tags set to the rule's, through the retag engine's own write path (checked, rebased, read back). */
  | 'index_tags'
  /**
   * R4 B9 (ADR 0069, the owner's answer 1): a page's tags set to the retag engine's correction where an identity token
   * is outdated, through the retag engine's own write path (the facts, place and classification checked in the job).
   */
  | 'identity_token'
  /**
   * v3 F6c (ADR 0080): a nation subindex's display name set to `<Nation> <Role>` (`updateResource` name; the prefix, id
   * and links kept); stale when the owner's decision or the page's name changed since the finding.
   */
  | 'nation_subindex_name'
  /**
   * v3 F6c: the missing `[NAV] <Territory> <Category>` made through create_index's role form (the "[NAV] AI Navigation"
   * template, T11's order and tags), as a proposal; the role bound once the job succeeds.
   */
  | 'territory_category'
  /** v3 F6c: a source moved to the nearest home its primary category allows (`moveResource`; a proposal, never automatic). */
  | 'category_home'
  /**
   * v3 F6d (ADR 0082): a source renamed to `<Subject> - <Role>` through the rename engine (arkona_rename's path, its page
   * mode); stale when the page's name, Subject or Reference Type changed since the finding.
   */
  | 'templated_name'
  /** `move_resource`: re-places the page under the same parent, alphabetically. */
  | 'move_resource'
  /** `set_facts`: one fact, only when the right value is unambiguous. */
  | 'set_facts'
  /** `update_resource`: the missing required tags added (additive). */
  | 'add_tags'
  /** `replaceBlock` for the first part and `insertBlock` for the rest, block by block. */
  | 'split_paragraph'
  /** D1.1's `sync_timeline_event`, through the chronology module's own "Propose a fix". */
  | 'chronology_sync'
  /** v2 E5 hotfix: the age's Main count set to its table's row count, through the chronology module likewise. */
  | 'chronology_count'
  /** v2 E6 (ADR 0048): an event without a table row deleted (only the event), through the chronology module likewise. */
  | 'chronology_orphan'
  /**
   * v3 F2.1: an event in a tie paired with the row the owner picks ("Pair with this row", one per candidate):
   * `sync_timeline_event` with that row and the event, through the chronology module likewise. Never a delete.
   */
  | 'chronology_pair'
  /**
   * v3 F14 (ADR 0084): a page's open fixable chronology prose findings (`chronology_prose_kcy`, `chronology_prose_old_date`)
   * applied as ONE job per page (`planProseFix`): each mention re-located in the live block or field, replaced in its one
   * text run, read back. The findings' own replacement; never a review or unreadable finding.
   */
  | 'chronology_prose'
  /** v3 F10 (ADR 0078, C2): the four deterministic repairs, through the chronology module likewise. */
  | 'chronology_kcy'
  | 'chronology_style'
  | 'chronology_uri'
  | 'chronology_order'
  /** v3 F15 (ADR 0090): a row of a split age moved to the part its start year belongs to. */
  | 'chronology_part'
  /** v3 F15.1: an age's Main links given their documents' names; an age's part documents put in range order. */
  | 'chronology_label'
  | 'chronology_tabs'
  /** v3 F2 (ADR 0049 decision 9): duplicate asset folders merged into the earliest, the emptied ones deleted. */
  | 'merge_asset_folders'
  /**
   * v3 F3d (ADR 0053): `update_resource` with the page's own tags in a new order, the lifecycle tag first; nothing added,
   * removed or renamed (a status tag a Working or Archived page still carries is left for the owner).
   */
  | 'reorder_tags'
  /**
   * v3 F4c (ADR 0065, design E4 and E8): a mechanical narrative fix, always ONE proposal (`args.action`): `index` (a
   * missing continuity index made), `tags` (the page's tags set to the narrative grammar, others kept), `dateline` (the
   * chapter's first block made the dateline written from In-world Date) or `link` (a plan's Chapter or a chapter's
   * Chapter Plan field set to the page it belongs with). Never the prose.
   */
  | 'narrative'
  /**
   * v3 F7 (ADR 0070, G7): the art layout's fixes, by `args.action`: `unfold` (a one-piece outfit folder: the piece moved
   * into Wardrobe, the folder deleted once empty), `fold` (loose pieces of one outfit moved into Wardrobe/<Outfit>, made
   * or found), `delete_empty` (an empty Forms, Outfits or Details folder, deepest first, each only if empty when the job
   * runs), `rename` (an asset's G4 name) and `update_line` (a line's stale folder path). Each re-read live first.
   */
  | 'art_layout'
  /**
   * v3 F7.1 (ADR 0072): a Compact Character Reference at the head of a multi-owner index upgraded to its Character
   * Core, through the character tool's own planner (arkona_create_character with target and upgradeToCore): renamed,
   * Reference Type Character Core, the Core template recorded, its compact wording replaced, its images left to the Art
   * page. Read live first; always ONE proposal (Apply, when the owner switches it, lets the guards decide).
   */
  | 'core_upgrade'
  /**
   * v3 F6a (ADR 0076): one sidebar field, Reference Type, set to the owner's mapped value through the governed facts path
   * (the check of the row, the If-Match chain, the journal, the read-back); a proposal, or a job when the automation's
   * Apply asks (a direct job, canon included: the owner's ruling, F6d follow-up; a guard's refusal still refuses).
   */
  | 'reference_type'
  /**
   * v3 F7.1 (ADR 0072): a Core's compact wording replaced by the upgrade's own rules (src/packs/engine/core.ts), on its
   * Art page first, then on the Core, inside the lock; both pages read live first (FIX_STALE when they changed).
   */
  | 'core_wording'
  /**
   * v3 F7d (ADR 0077, A10): a page of a character's set given its identity page's values (the copyable fields only),
   * read live from both pages (FIX_STALE when either changed since the audit), through the governed facts path; a
   * proposal, or a job when the automation's Apply asks (every guard judging it).
   */
  | 'identity_copy'
  /**
   * I1.4 (ADR 0103, part 6): a page's stale citations of another page's former title replaced by its current title,
   * through the chronology prose fix's own plan (each re-located in the live block or field, replaced in its one text
   * run, read back; If-Match): ONE job per page, of this code only.
   */
  | 'page_name';

export interface FixSpec {
  readonly kind: FixKind;
  /** What the fix needs, as the audit saw it (re-read and compared live before anything is proposed). */
  readonly args: Readonly<Record<string, unknown>>;
  /** One line for the button's tooltip and the proposal's title. */
  readonly summary: string;
  /**
   * v2 E6 (ADR 0048): the fix is not one click: the owner confirms what it changes first (a date mismatch whose repair
   * turns a range into a single date, or the reverse: `shapeChange` says so in plain words).
   */
  readonly confirm?: { readonly shapeChange: string };
}

export interface CodeInfo {
  readonly category: Category;
  readonly severity: Severity;
  readonly title: string;
  /** What "Propose a fix" does for this code (some findings carry one only when it is exact). */
  readonly fix?: FixKind;
}

/**
 * Every finding code. The old bridge's codes keep their meanings; the others are new in v2. A finding's severity is the
 * code's here unless the check says otherwise (it never does today).
 */
export const CODES = {
  // ---- rules (old bridge)
  no_matching_rule: { category: 'rules', severity: 'info', title: 'No rule matches this page' },
  ambiguous_owner_rule: { category: 'rules', severity: 'error', title: 'Several rules match this page' },
  incomplete_owner_ancestry: {
    category: 'rules',
    severity: 'warning',
    title: 'A rule names an ancestor, but the page’s parent chain is incomplete',
  },
  // ---- rules (new)
  ambiguous_ancestor: {
    category: 'rules',
    severity: 'warning',
    title: 'A rule’s ancestor name matches several ancestors of this page',
  },
  ambiguous_template: {
    category: 'rules',
    severity: 'error',
    title: 'A rule’s template matches several templates',
  },
  template_not_found: {
    category: 'rules',
    severity: 'error',
    title: 'A rule’s template was not found',
  },
  rule_selector_unknown: {
    category: 'rules',
    severity: 'warning',
    title: 'A rule names a registry type or role the registry does not know',
  },
  // ---- template (old bridge)
  property_kind_mismatch: {
    category: 'template',
    severity: 'warning',
    title: 'A sidebar property has another kind than the template’s',
  },
  property_order_mismatch: {
    category: 'template',
    severity: 'warning',
    title: 'Sidebar properties are in another order than the template’s',
  },
  property_presentation_mismatch: {
    category: 'template',
    severity: 'info',
    title: 'A sidebar property’s visibility, title flag or display differs from the template’s',
  },
  property_row_order_mismatch: {
    category: 'template',
    severity: 'warning',
    title: 'Key-value rows are in another order than the template’s',
  },
  document_type_mismatch: {
    category: 'template',
    severity: 'warning',
    title: 'A document tab has another type than the template’s',
  },
  document_order_mismatch: {
    category: 'template',
    severity: 'info',
    title: 'Document tabs are in another order than the template’s',
  },
  // ---- template (new: the old bridge had no code for a missing one)
  property_missing: {
    category: 'template',
    severity: 'warning',
    title: 'The page lacks a sidebar property the template has',
  },
  property_row_missing: {
    category: 'template',
    severity: 'info',
    title: 'The page lacks a key-value row the template has',
  },
  document_missing: {
    category: 'template',
    severity: 'warning',
    title: 'The page lacks a document tab the template has',
  },
  templates_unavailable: {
    category: 'audit',
    severity: 'warning',
    title: 'The snapshot holds no templates, so the template checks were skipped',
  },
  // ---- tags (old bridge)
  missing_required_tags: {
    category: 'tags',
    severity: 'warning',
    title: 'Required tags are missing',
    fix: 'add_tags',
  },
  tags_outside_definition: { category: 'tags', severity: 'warning', title: 'Tags outside the allowed list' },
  // R4 B9 (ADR 0069, the owner's answer 1): from the retag engine, with the correction as its fix.
  identity_token_outdated: {
    category: 'tags',
    severity: 'warning',
    title: 'An identity tag the page’s facts no longer give',
    fix: 'identity_token',
  },
  duplicate_tags: { category: 'tags', severity: 'info', title: 'The same tag twice' },
  // v3 F3f (ADR 0060): on a project whose approved pack has retag rules, from the retag engine.
  tags_out_of_order: {
    category: 'tags',
    severity: 'warning',
    title: 'Tags out of the grammar’s order (the status tag first)',
  },
  tags_held: {
    category: 'tags',
    severity: 'info',
    title: 'Tags held for the owner (an uncertain category, specialist, identity or status slot)',
  },
  // ---- tags (new)
  tag_definition_invalid: {
    category: 'tags',
    severity: 'error',
    title: 'The tag-definition document cannot be used, so the tag rules were skipped',
  },
  tag_rule_unknown: {
    category: 'tags',
    severity: 'warning',
    title: 'A tag rule names a rule id that no audit rule has',
  },
  // ---- references (old bridge)
  missing_target: {
    category: 'references',
    severity: 'error',
    title: 'A link points at nothing the bridge knows',
  },
  inaccessible_target: {
    category: 'references',
    severity: 'warning',
    title: 'A link points at a page outside what the audits can see',
  },
  deleted_target: { category: 'references', severity: 'error', title: 'A link points at a deleted page' },
  // ---- references (new)
  canon_refers_to_archived: {
    category: 'references',
    severity: 'warning',
    title: 'An Authoritative page links to an Archived page',
  },
  // ---- unclassified, ordering
  unclassified_page: {
    category: 'unclassified',
    severity: 'warning',
    title: 'A page with no recognised prefix',
  },
  out_of_order: {
    category: 'ordering',
    severity: 'warning',
    title: 'A page is out of alphabetical order among its siblings',
    fix: 'move_resource',
  },
  // ---- taxonomy
  race_not_in_taxonomy: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A character page’s race is not in the taxonomy',
  },
  // v3 F7.1 (ADR 0072): a character index headed by a Compact Character Reference beside other owner pages.
  character_core_missing: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A character with an index and several owners has no Character Core',
    fix: 'core_upgrade',
  },
  // v3 F7.1 (ADR 0072): a Character Core whose text (or its Art page's) still calls it a compact reference.
  core_compact_wording: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A Character Core whose text still calls it a compact reference',
    fix: 'core_wording',
  },
  // v3 F6a (ADR 0076): the Reference Type vocabulary (design T3).
  reference_type_noncanonical: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A page’s Reference Type is not in the vocabulary',
    fix: 'reference_type',
  },
  // v3 F7d (ADR 0077, A10): a page of a character's set whose identity copies are empty or differ from its identity page.
  owner_identity_copy_drift: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A page of a character’s set whose identity copies are empty or differ from its identity page',
    fix: 'identity_copy',
  },
  // v3 F6b (ADR 0079; design T12 step 2): an approved index classification not yet carried out (category taxonomy).
  index_prefix: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'An index’s prefix disagrees with its approved role ([NAV] or [INDEX])',
    fix: 'index_prefix',
  },
  index_tags: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'An index’s tags differ from the navigation and subject index rule',
    fix: 'index_tags',
  },
  // v3 F6c (ADR 0080; design T3 to T5): territories, nations and their subindexes (each switchable per project).
  nation_subindex_nonstandard: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A nation subindex the owner accepted is not yet named <Nation> <Role>',
    fix: 'nation_subindex_name',
  },
  territory_category_missing: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A territory lacks one of the pack’s category indexes',
    fix: 'territory_category',
  },
  category_home_mismatch: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A source whose primary category does not live in its current home',
    fix: 'category_home',
  },
  // v3 F6d (ADR 0082; design T13 as amended): templated source names (switchable per project).
  name_nontemplated: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A source is not yet named <Subject> - <Role>',
    fix: 'templated_name',
  },
  reference_type_category_mismatch: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A page’s Reference Type belongs to another primary category than its tag',
  },
  race_index_mismatch: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A character page sits under another race’s index than its race row names',
  },
  taxonomy_entry_without_pages: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A taxonomy entry whose index holds no pages',
  },
  taxonomy_index_renamed: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'An index’s name disagrees with its taxonomy entry',
  },
  taxonomy_source_missing: {
    category: 'taxonomy',
    severity: 'error',
    title: 'A taxonomy entry’s index is no longer in the repository',
  },
  taxonomy_source_moved: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A taxonomy entry’s index has moved',
  },
  taxonomy_parent_mismatch: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'A taxonomy entry’s parent disagrees with the tree',
  },
  taxonomy_index_without_entry: {
    category: 'taxonomy',
    severity: 'warning',
    title: 'An index under a type root has no taxonomy entry',
  },
  taxonomy_type_root_missing: {
    category: 'taxonomy',
    severity: 'error',
    title: 'A type’s root index is no longer in the repository',
  },
  taxonomy_entry_unreviewed: {
    category: 'taxonomy',
    severity: 'info',
    title: 'A taxonomy entry still waiting for the owner’s review',
  },
  // ---- facts
  subject_mismatch: {
    category: 'facts',
    severity: 'warning',
    title: 'The Subject does not match the page',
    fix: 'set_facts',
  },
  canonical_name_mismatch: {
    category: 'facts',
    severity: 'warning',
    title: 'The Canonical Display Name does not match the page',
    fix: 'set_facts',
  },
  unknown_reference_type: {
    category: 'facts',
    severity: 'warning',
    title: 'The Reference Type is not one the registry knows',
    fix: 'set_facts',
  },
  // ---- lifecycle
  lifecycle_inconsistent: {
    category: 'lifecycle',
    severity: 'error',
    title: 'The prefix, Status, status tag and place of a page do not agree',
  },
  lifecycle_set_inconsistent: {
    category: 'lifecycle',
    severity: 'error',
    title: 'A page under a lifecycle set does not match the set’s state',
  },
  lifecycle_record_incomplete: {
    category: 'lifecycle',
    severity: 'error',
    title: 'A lifecycle change stopped part-way',
  },
  lifecycle_set_incomplete: {
    category: 'lifecycle',
    severity: 'error',
    title: 'A set’s lifecycle change stopped part-way',
  },
  // v3 F3d (ADR 0053): a project whose pack says the lifecycle tag leads (Arkona).
  lifecycle_tag_not_leading: {
    category: 'lifecycle',
    severity: 'warning',
    title: 'The lifecycle tag of a Working or Archived page is not first, or a status tag is still there',
    fix: 'reorder_tags',
  },
  // v3 F3d (ADR 0053): the owner's AU ruling (a project whose pack carries it).
  au_status_tag_mismatch: {
    category: 'lifecycle',
    severity: 'error',
    title: 'The status tag does not match the Continuity Type (AU on a non-AU page, or CANON on an AU page)',
  },
  lifecycle_not_configured: {
    category: 'audit',
    severity: 'info',
    title: 'The lifecycle indexes are not confirmed, so places could not be checked',
  },
  // ---- keep regions
  line_break_paragraph: {
    category: 'keep_regions',
    severity: 'warning',
    title: 'A paragraph holds a line break inside a text run',
    fix: 'split_paragraph',
  },
  inline_icon_page: {
    category: 'keep_regions',
    severity: 'info',
    title: 'A page holds inline icons (write_page cannot write it back)',
  },
  unsupported_blocks: {
    category: 'keep_regions',
    severity: 'info',
    title: 'A page holds blocks the API cannot express (kept as they are)',
  },
  collection_blocks: {
    category: 'keep_regions',
    severity: 'info',
    title: 'A page document holds collection blocks (keep regions)',
  },
  // ---- chronology (D1's kinds, as findings)
  chronology_row_without_event: {
    category: 'chronology',
    severity: 'warning',
    title: 'A table row has no timeline event',
    fix: 'chronology_sync',
  },
  chronology_event_without_row: {
    category: 'chronology',
    severity: 'warning',
    title: 'A timeline event has no table row',
    fix: 'chronology_orphan',
  },
  chronology_event_in_tie: {
    category: 'chronology',
    severity: 'warning',
    title: 'Event in a tie: rows of the table could be its own',
    fix: 'chronology_pair',
  },
  chronology_date_mismatch: {
    category: 'chronology',
    severity: 'warning',
    title: 'A row and its event disagree about the date',
    fix: 'chronology_sync',
  },
  duplicate_asset_folders: {
    category: 'assets',
    severity: 'warning',
    title: 'Sibling asset folders with exactly the same name',
    fix: 'merge_asset_folders',
  },
  // v3 F7 (ADR 0070, G7): the art layout (Characters / … / <Character>, its Wardrobe and Wardrobe / <Outfit>).
  art_outfit_folder_single: {
    category: 'assets',
    severity: 'info',
    title: 'An outfit folder with a single piece',
    fix: 'art_layout',
  },
  art_loose_outfit_pieces: {
    category: 'assets',
    severity: 'warning',
    title: 'Two or more loose Wardrobe pieces of one outfit',
    fix: 'art_layout',
  },
  art_legacy_folder_empty: {
    category: 'assets',
    severity: 'info',
    title: 'An empty Forms, Outfits or Details folder',
    fix: 'art_layout',
  },
  art_legacy_folder_holds_assets: {
    category: 'assets',
    severity: 'warning',
    title: 'A Forms, Outfits or Details folder that still holds assets',
  },
  art_asset_name: {
    category: 'assets',
    severity: 'info',
    title: 'A character art name that breaks the naming rule',
    fix: 'art_layout',
  },
  art_stale_folder_ref: {
    category: 'assets',
    severity: 'warning',
    title: 'A line naming an asset folder that no longer exists',
    fix: 'art_layout',
  },
  chronology_name_drift: {
    category: 'chronology',
    severity: 'info',
    title: 'An event’s date tail no longer matches its row’s Date cell',
    fix: 'chronology_sync',
  },
  chronology_row_out_of_order: {
    category: 'chronology',
    severity: 'warning',
    title: 'A table row is out of calendar order',
    fix: 'chronology_order',
  },
  chronology_wrong_kcy: {
    category: 'chronology',
    severity: 'warning',
    title: 'A KCY value is wrong',
    fix: 'chronology_kcy',
  },
  chronology_count_mismatch: {
    category: 'chronology',
    severity: 'warning',
    title: 'The Main table’s count differs from the table',
    fix: 'chronology_count',
  },
  chronology_wrong_uri: {
    category: 'chronology',
    severity: 'warning',
    title: 'An event does not link to its age’s table',
    fix: 'chronology_uri',
  },
  chronology_unreadable_date: {
    category: 'chronology',
    severity: 'error',
    title: 'A table date the calendar engine cannot read',
  },
  chronology_date_text_differs: {
    category: 'chronology',
    severity: 'info',
    title: 'A date or KCY is written differently from the confirmed style',
    fix: 'chronology_style',
  },
  chronology_not_found: {
    category: 'chronology',
    severity: 'error',
    title: 'A chronology document was not found',
  },
  // v3 F15 (ADR 0090): multi-part ages.
  chronology_row_in_wrong_part: {
    category: 'chronology',
    severity: 'warning',
    title: 'A row is in a part whose years do not hold its start year',
    fix: 'chronology_part',
  },
  chronology_main_link_label: {
    category: 'chronology',
    severity: 'info',
    title: 'A Main link label is not its document’s name',
    fix: 'chronology_label',
  },
  chronology_parts_out_of_order: {
    category: 'chronology',
    severity: 'info',
    title: 'An age’s part documents are not in range order after its first part',
    fix: 'chronology_tabs',
  },
  chronology_table_size_warning: {
    category: 'chronology',
    severity: 'info',
    title: 'An age table is past the warning size',
  },
  chronology_table_split_due: {
    category: 'chronology',
    severity: 'warning',
    title: 'An age table is past the split size: plan its split',
  },
  // ---- chronology prose (v3 F14, ADR 0084): Main CANON prose against the calendar engine and the migration map
  undated_explicit: {
    category: 'undated_events',
    severity: 'info',
    title: 'An event has an explicitly unknown date',
  },
  undated_relative: {
    category: 'undated_events',
    severity: 'info',
    title: 'An event has only a relative time anchor',
  },
  undated_agent: {
    category: 'undated_events',
    severity: 'info',
    title: 'An agent reported an undated event',
  },
  chronology_prose_kcy: {
    category: 'chronology_prose',
    severity: 'warning',
    title: 'A KCY in prose the calendar engine (or the migration map) contradicts',
    fix: 'chronology_prose',
  },
  chronology_prose_old_date: {
    category: 'chronology_prose',
    severity: 'warning',
    title: 'A date in prose from before the calendar migration (the map gives its new date)',
    fix: 'chronology_prose',
  },
  chronology_prose_review: {
    category: 'chronology_prose',
    severity: 'info',
    title: 'A date, KCY or duration in prose for the author’s judgement (a suggestion, never an edit)',
  },
  chronology_prose_unreadable: {
    category: 'chronology_prose',
    severity: 'info',
    title: 'A date-shaped mention that cannot be read, or cannot be edited safely',
  },
  // ---- retired descriptions (I1, ADR 0094): a sentence governed by the subject that still uses a term the owner declared
  // retired; report only, fixed (or marked intentional) on the Inconsistencies page
  retired_description: {
    category: 'retired_descriptions',
    severity: 'warning',
    title: 'A page describes its subject with a retired description',
  },
  retired_description_negated: {
    category: 'retired_descriptions',
    severity: 'info',
    title:
      'A page names a retired description negated, or says it is retired (check that it still reads right)',
  },
  // ---- I1.4 (ADR 0103, part 6): a page citing another by a title it no longer has
  stale_page_name: {
    category: 'references',
    severity: 'warning',
    title: 'Page text cites another page by a title it no longer has',
    fix: 'page_name',
  },
  // ---- maps (M1, ADR 0093): map pages and their tabs against Source Formatting's "Maps"; report only, never a fix
  map_page_name_nonstandard: {
    category: 'maps',
    severity: 'warning',
    title: 'A map page is not named “<Area> - Map” after the area whose index holds it',
  },
  map_tab_name_nonstandard: {
    category: 'maps',
    severity: 'warning',
    title: 'A map tab’s name is not Geography, Regions, “Political - <date>” or a thematic name',
  },
  map_tab_date_unreadable: {
    category: 'maps',
    severity: 'warning',
    title: 'A political map tab’s date is not one the chronology’s calendar reads',
  },
  map_tabs_mixed_images: {
    category: 'maps',
    severity: 'warning',
    title: 'A map page’s tabs are not all on its one base image',
  },
  map_political_region_unlinked: {
    category: 'maps',
    severity: 'info',
    title: 'A region of a political map tab is not linked to a polity page',
  },
  chronology_not_checked: {
    category: 'audit',
    severity: 'info',
    title: 'The chronology has not been checked yet',
  },
  // ---- governance (v3 F4a, ADR 0063): report only, never a fix (governance edits are the owner's)
  // v3 F5a (ADR 0067, H10): a write whose outcome stayed unknown after the reconciler read its target back for about
  // five minutes. Report only: the owner checks the page against the pre-image and the intended change.
  write_outcome_unknown: {
    category: 'writes',
    severity: 'error',
    title: 'A write whose outcome is still unknown (it may or may not have applied)',
  },
  governance_unknown_tool: {
    category: 'governance',
    severity: 'warning',
    title: 'A governance page names a tool the bridge does not have (or an old bridge call)',
  },
  governance_external_name: {
    category: 'governance',
    severity: 'info',
    title: 'A governance page names an external skill (allow it if it is real)',
  },
  governance_missing_reference: {
    category: 'governance',
    severity: 'info',
    title: 'A governance page names a page, tab or standard the AI REPOSITORY does not have',
  },
  // ---- consistency (v3 F4b, ADR 0064): Contradictory pairs only (Authoritative against Authoritative); report only, the
  // owner picks the right value on the dashboard ("Pick the right value"), which becomes one proposal
  consistency_birth: {
    category: 'consistency',
    severity: 'warning',
    title: 'A birth is restated differently on Authoritative pages (Contradictory)',
  },
  consistency_death: {
    category: 'consistency',
    severity: 'warning',
    title: 'A death is restated differently on Authoritative pages (Contradictory)',
  },
  consistency_identity: {
    category: 'consistency',
    severity: 'warning',
    title: 'An identity fact is restated differently on Authoritative pages (Contradictory)',
  },
  consistency_chronology: {
    category: 'consistency',
    severity: 'warning',
    title: 'A chronology row’s date differs from the same event on an Authoritative page (Contradictory)',
  },
  // ---- v3 F4c: the Narrative Integrity audit (design E4, E8)
  narrative_root_missing: {
    category: 'narrative',
    severity: 'info',
    title: 'The narrative rules are approved but no single Narratives index is found by name',
  },
  narrative_main_index_missing: {
    category: 'narrative',
    severity: 'warning',
    title: 'Narratives has no Main CANON index',
    fix: 'narrative',
  },
  narrative_au_index_missing: {
    category: 'narrative',
    severity: 'warning',
    title: 'An AU defined under Continuities has no index under Narratives',
    fix: 'narrative',
  },
  narrative_unknown_continuity: {
    category: 'narrative',
    severity: 'warning',
    title: 'An index under Narratives is neither Main CANON nor an AU defined under Continuities',
  },
  narrative_reserved_word: {
    category: 'narrative',
    severity: 'warning',
    title: 'A narrative index other than Main CANON carries “CANON” in its name',
  },
  narrative_story_map_missing: {
    category: 'narrative',
    severity: 'warning',
    title: 'A story has no Story Map',
  },
  narrative_story_map_not_first: {
    category: 'narrative',
    severity: 'warning',
    title: 'A story’s Story Map is not its first child',
    fix: 'move_resource',
  },
  narrative_empty_act: {
    category: 'narrative',
    severity: 'info',
    title: 'An act index holds no chapter and its Act Map no plan (a ceremonial layer)',
  },
  narrative_wrong_act: {
    category: 'narrative',
    severity: 'warning',
    title: 'A chapter’s Act field names another act than the one it sits in',
  },
  narrative_continuity_mismatch: {
    category: 'narrative',
    severity: 'warning',
    title: 'A narrative page’s Continuity field names another continuity than the index it sits in',
  },
  narrative_tags: {
    category: 'narrative',
    severity: 'info',
    title: 'A narrative page lacks Narrative, its kind, or AU in an AU story',
    fix: 'narrative',
  },
  narrative_unnamed: {
    category: 'narrative',
    severity: 'info',
    title: 'A page inside a story is named by none of the narrative patterns',
  },
  narrative_number_gap: {
    category: 'narrative',
    severity: 'info',
    title: 'A chapter number is skipped (no chapter and no plan holds it)',
  },
  narrative_number_duplicate: {
    category: 'narrative',
    severity: 'warning',
    title: 'Two chapters (or two plans) of a story have the same number',
  },
  narrative_number_mismatch: {
    category: 'narrative',
    severity: 'warning',
    title: 'A page’s Chapter Number field disagrees with the number in its name',
    fix: 'set_facts',
  },
  narrative_chapter_without_plan: {
    category: 'narrative',
    severity: 'info',
    title: 'A chapter has no Chapter Plan',
  },
  narrative_plan_drafted_without_chapter: {
    category: 'narrative',
    severity: 'warning',
    title: 'A plan marked Drafted has no chapter',
  },
  narrative_link_broken: {
    category: 'narrative',
    severity: 'warning',
    title: 'A chapter and its plan do not link to each other both ways',
    fix: 'narrative',
  },
  narrative_gate_open: {
    category: 'narrative',
    severity: 'warning',
    title: 'A chapter exists while its plan’s Question Gate is Open (the Drafting Gate)',
  },
  narrative_dateline_mismatch: {
    category: 'narrative',
    severity: 'warning',
    title: 'A chapter’s first line is not the dateline its In-world Date gives',
    fix: 'narrative',
  },
  narrative_date_unreadable: {
    category: 'narrative',
    severity: 'warning',
    title: 'A chapter’s In-world Date is missing or the calendar cannot read it',
  },
  narrative_date_backwards: {
    category: 'narrative',
    severity: 'info',
    title: 'A chapter is dated earlier than the one before it, without the Flashback tag',
  },
  narrative_date_outside_span: {
    category: 'narrative',
    severity: 'info',
    title: 'A chapter’s date is outside its Act Span or Story Span',
  },
  narrative_placeholder: {
    category: 'narrative',
    severity: 'info',
    title: 'A narrative page’s field still holds the template’s placeholder text (or its default value)',
  },
  // CR-2026-11-R4 (ADR 0065 amendment 2): canon, Working or Archived pages sitting in Narratives (their lifecycle ignored).
  narrative_lifecycle_page: {
    category: 'narrative',
    severity: 'warning',
    title:
      'A page in Narratives carries a lifecycle signal (a [BSRC], [BWRK] or [BARC] prefix, a status tag, or Status)',
  },
  // ---- the run itself
  stale_snapshot: {
    category: 'audit',
    severity: 'warning',
    title: 'The newest full snapshot is older than the audit allows',
  },
} as const satisfies Record<string, CodeInfo>;

export type FindingCode = keyof typeof CODES;

export const FINDING_CODES = Object.keys(CODES) as FindingCode[];

export const isFindingCode = (s: string): s is FindingCode => Object.hasOwn(CODES, s);

/** Where a finding's data came from. */
export type FindingSource =
  | {
      readonly kind: 'snapshot';
      /** The snapshot that supplied the page's newest piece (the full one, or a later change snapshot). */
      readonly snapshotId: string;
      readonly takenAt: number;
      /** The run's start minus `takenAt`. */
      readonly ageMs: number;
      /** The full snapshot the audit started from. */
      readonly baseSnapshotId: string;
    }
  | {
      readonly kind: 'chronology-check';
      readonly checkId: number;
      readonly takenAt: number;
      readonly ageMs: number;
    }
  | { readonly kind: 'bridge'; readonly takenAt: number; readonly ageMs: number }
  /** "Re-check now": the page was read live, at this moment, for this one finding. */
  | {
      readonly kind: 'live';
      readonly takenAt: number;
      readonly ageMs: number;
      readonly baseSnapshotId: string;
    };

/** What a check hands back; the runner adds the source and the fingerprint. */
export interface FindingDraft {
  readonly code: FindingCode;
  /** Identifies the finding within its code, page, document and block (a rule id, a target id, a fact key…). */
  readonly key?: string;
  readonly pageId?: string | null;
  readonly documentId?: string | null;
  readonly blockId?: string | null;
  readonly message: string;
  /** What was expected and what was found; an acknowledgement is tied to its content. */
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly fix?: FixSpec | null;
  /** The snapshot-sourced finding's source page (defaults to `pageId`), for the source snapshot. */
  readonly sourceKind?: FindingSource['kind'];
  readonly source?: Partial<FindingSource>;
}

/** A finding as stored and shown. */
export interface Finding {
  readonly id: number;
  readonly projectId: string;
  readonly fingerprint: string;
  readonly code: FindingCode;
  readonly category: Category;
  readonly severity: Severity;
  readonly pageId: string | null;
  readonly pageName: string | null;
  readonly pagePath: string | null;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly message: string;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly evidenceHash: string;
  readonly source: FindingSource;
  readonly fix: FixSpec | null;
  readonly state: 'open' | 'gone';
  readonly firstSeenRun: string;
  readonly firstSeenAt: number;
  readonly lastSeenRun: string;
  readonly lastSeenAt: number;
  readonly resolvedRun: string | null;
  readonly resolvedAt: number | null;
  /** The owner's acknowledgement while the evidence is as it was; null when there is none or it lapsed. */
  readonly acknowledgement: { readonly reason: string; readonly by: string; readonly at: number } | null;
  /** The finding was acknowledged before and its evidence has changed since (so it is shown again). */
  readonly acknowledgementLapsed: boolean;
}

export interface Acknowledgement {
  readonly fingerprint: string;
  readonly evidenceHash: string;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
}

export interface RunCounts {
  /** Open findings by category and severity, after this run (acknowledged ones included). */
  readonly byCategory: Readonly<Record<string, Readonly<Record<Severity, number>>>>;
  readonly open: number;
  readonly acknowledged: number;
  /** First seen in this run / seen before and still present / present last run and gone now. */
  readonly new: number;
  readonly still: number;
  readonly gone: number;
}

export interface AuditRun {
  readonly id: string;
  readonly projectId: string;
  readonly trigger: string;
  readonly state: 'running' | 'succeeded' | 'failed' | 'skipped';
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly durationMs: number | null;
  readonly snapshotId: string | null;
  readonly snapshotTakenAt: number | null;
  readonly snapshotAgeMs: number | null;
  readonly changeSnapshots: number;
  readonly newestSnapshotId: string | null;
  readonly stale: boolean;
  readonly pages: number;
  readonly counts: RunCounts | null;
  readonly summary: string | null;
  readonly error: string | null;
}
