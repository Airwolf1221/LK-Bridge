/**
 * W3b.2 (ADR 0117): the stage each tool arrived in, so `bridge_info` can name the newest tools without a list kept by
 * hand. The owner's trial of W3b found a chat whose tool schemas lacked wiki_delete, wiki_findings and two new options
 * while `bridge_info` said the list was current: the bridge sees only the list a connection last fetched, so it names
 * the newest tools and options instead, and a person can see whether their chat has them.
 *
 * - `STAGES`: every stage that brought a tool or an option, oldest first (the order they merged into main).
 * - `TOOL_STAGES`: each named tool's stage (read from the first commit that declared it). A test checks that every tool
 *   the bridge can list has one, and that every entry here is a tool.
 * - Tools made from data carry their stage themselves (`McpToolProvider.since`): the per-operation tools and a setting
 *   pack's generic creation tools.
 * - `LATER_OPTIONS`: options that arrived after their tool, with their stage.
 *
 * A new tool is added here with the stage it arrives in; a new option of an existing tool, to `LATER_OPTIONS`. A new
 * stage goes at the end of `STAGES`.
 */

export const STAGES = [
  'Chunk 4',
  'Chunk 3',
  'Chunk 2b',
  'v2 A1',
  'v2 B2',
  'v2 C1',
  'v2 C2a',
  'v2 C2b',
  'v2 C2c',
  'v2 D1',
  'v2 D1.1',
  'v2 D3',
  'v2 D2',
  'v2 E1a',
  'v2 E2',
  'v3 F3a',
  'v3 F3b',
  'v3 F3c',
  'v3 F3d',
  'v3 F3e',
  'v3 F3f',
  'v3 F4a',
  'v3 F4b',
  'v3 F4c',
  'v3 F5c',
  'v3 F7b',
  'v3 F7c',
  'v3 F6a',
  'v3 F6b',
  'v3 F13',
  'v3 F14',
  'S2',
  'Undated events',
  'M1',
  'I1',
  'I1.2',
  'W2a',
  'W3a',
  'W3b',
  'W4b',
  'W4c',
  'W4d',
  'W4e',
  'W5a',
  'W4f',
  'W5a.3',
  'W5b.1',
  'W5b.2',
  'W5c.2',
  'W5b.3',
  'FB-072',
] as const;

export type Stage = (typeof STAGES)[number];

/** Each named tool's stage (retired names included: a test lists every tool the bridge can make). */
export const TOOL_STAGES: Readonly<Record<string, Stage>> = {
  // Chunk 4
  bridge_info: 'Chunk 4',
  // Chunk 3
  bridge_budget: 'Chunk 3',
  bridge_estimate: 'Chunk 3',
  bridge_job_status: 'Chunk 3',
  bridge_job_wait: 'Chunk 3',
  bridge_job_cancel: 'Chunk 3',
  bridge_errors_recent: 'Chunk 3',
  bridge_journal_lookup: 'Chunk 3',
  bridge_result_page: 'Chunk 3',
  lk_api_list_operations: 'Chunk 3',
  lk_api_describe_operation: 'Chunk 3',
  lk_api_read: 'Chunk 3',
  lk_api_write: 'Chunk 3',
  lk_api_batch: 'Chunk 3',
  lk_api_paginate_all: 'Chunk 3',
  lk_upload_image: 'Chunk 3',
  // Chunk 2b
  bridge_proposal_status: 'Chunk 2b',
  bridge_proposals_mine: 'Chunk 2b',
  // v2 A1
  list_projects: 'v2 A1',
  // v2 B2
  browse_repository_tree: 'v2 B2',
  browse_asset_tree: 'v2 B2',
  search: 'v2 B2',
  get_resource: 'v2 B2',
  get_resources: 'v2 B2',
  list_tags: 'v2 B2',
  list_templates: 'v2 B2',
  list_calendars: 'v2 B2',
  list_assets: 'v2 B2',
  read_document: 'v2 B2',
  get_bridge_guide: 'v2 B2',
  get_markdown_guide: 'v2 B2',
  // v2 C1
  write_page: 'v2 C1',
  // v2 C2a
  set_facts: 'v2 C2a',
  // v2 C2b
  create_index: 'v2 C2b',
  create_resource: 'v2 C2b',
  create_bare_resource: 'v2 C2b',
  create_many_resources: 'v2 C2b',
  update_resource: 'v2 C2b',
  move_resource: 'v2 C2b',
  delete_resource: 'v2 C2b',
  restore_resource: 'v2 C2b',
  create_character: 'v2 C2b',
  create_document: 'v2 C2b',
  update_document: 'v2 C2b',
  delete_document: 'v2 C2b',
  // v2 C2c
  archive_page: 'v2 C2c',
  unarchive_page: 'v2 C2c',
  move_to_working: 'v2 C2c',
  promote_page: 'v2 C2c',
  // v2 D1
  calendar_date: 'v2 D1',
  create_timeline_event: 'v2 D1',
  update_timeline_event: 'v2 D1',
  delete_timeline_event: 'v2 D1',
  create_timeline_lane: 'v2 D1',
  // v2 D1.1
  sync_timeline_event: 'v2 D1.1',
  // v2 D3
  upload_image: 'v2 D3',
  prepare_image_upload: 'v2 D3',
  // v2 D2
  create_map_feature: 'v2 D2',
  update_map_feature: 'v2 D2',
  delete_map_feature: 'v2 D2',
  // v2 E1a
  list_snapshots: 'v2 E1a',
  snapshot_diff: 'v2 E1a',
  restore_snapshot: 'v2 E1a',
  // v2 E2
  audit_findings: 'v2 E2',
  // v3 F3a
  arkona_create_character: 'v3 F3a',
  // v3 F3b
  arkona_create_owner: 'v3 F3b',
  arkona_create_relationship: 'v3 F3b',
  arkona_add_character_art: 'v3 F3b',
  arkona_character_brief: 'v3 F3b',
  // v3 F3c
  arkona_appraise_owner: 'v3 F3c',
  arkona_change_impact: 'v3 F3c',
  arkona_working_digest: 'v3 F3c',
  arkona_visual_hygiene: 'v3 F3c',
  arkona_appraisal_fix: 'v3 F3c',
  // v3 F3d
  bridge_job_resume: 'v3 F3d',
  arkona_rename: 'v3 F3d',
  // v3 F3e
  arkona_split_owner: 'v3 F3e',
  arkona_split_appraisal: 'v3 F3e',
  // v3 F3f
  arkona_retag_audit: 'v3 F3f',
  arkona_retag_apply: 'v3 F3f',
  // v3 F4a
  arkona_name_check: 'v3 F4a',
  arkona_brief: 'v3 F4a',
  // v3 F4b
  arkona_consistency: 'v3 F4b',
  arkona_as_of: 'v3 F4b',
  arkona_as_of_coverage: 'v3 F4b',
  arkona_consistency_suggest: 'v3 F4b',
  // v3 F4c
  arkona_story_create: 'v3 F4c',
  arkona_chapter_plan: 'v3 F4c',
  arkona_chapter_save: 'v3 F4c',
  arkona_chapter_insert: 'v3 F4c',
  arkona_chapter_move: 'v3 F4c',
  arkona_chapter_context: 'v3 F4c',
  arkona_chapter_check: 'v3 F4c',
  arkona_promote_from_chapter: 'v3 F4c',
  // v3 F5c
  bridge_workstream: 'v3 F5c',
  bridge_workstream_report: 'v3 F5c',
  query_facts: 'v3 F5c',
  arkona_identity_reconcile: 'v3 F5c',
  // v3 F7b
  arkona_get_art: 'v3 F7b',
  // v3 F7c
  upload_image_archive: 'v3 F7c',
  bridge_archive_status: 'v3 F7c',
  // v3 F6a
  arkona_reference_types: 'v3 F6a',
  // v3 F6b
  arkona_index_classify: 'v3 F6b',
  // v3 F13
  arkona_create_territory: 'v3 F13',
  // v3 F14
  chronology_prose_fix: 'v3 F14',
  // S2
  set_meter: 'S2',
  read_infobox: 'S2',
  set_infobox_row: 'S2',
  // Undated events
  undated_events: 'Undated events',
  undated_event_report: 'Undated events',
  undated_event_resolve: 'Undated events',
  // M1
  add_map_tab: 'M1',
  // I1
  inconsistency_sweep_queue: 'I1',
  inconsistency_subject_context: 'I1',
  inconsistency_report: 'I1',
  inconsistency_mark_checked: 'I1',
  inconsistency_decisions: 'I1',
  // I1.2
  inconsistency_declare_retired: 'I1.2',
  inconsistency_retired_candidates: 'I1.2',
  inconsistency_prioritise: 'I1.2',
  legacy_dates: 'I1.2',
  legacy_date_set_kind: 'I1.2',
  cleanup_queue: 'I1.2',
  cleanup_context: 'I1.2',
  cleanup_apply: 'I1.2',
  cleanup_propose: 'I1.2',
  // W2a
  wiki_entity: 'W2a',
  wiki_read: 'W2a',
  wiki_search: 'W2a',
  wiki_as_of: 'W2a',
  wiki_impact: 'W2a',
  wiki_why: 'W2a',
  wiki_open_questions: 'W2a',
  // W3a
  wiki_revision: 'W3a',
  wiki_edit: 'W3a',
  wiki_set_facts: 'W3a',
  wiki_create: 'W3a',
  wiki_rename: 'W3a',
  wiki_rehome: 'W3a',
  wiki_merge: 'W3a',
  wiki_revert: 'W3a',
  wiki_workstream: 'W3a',
  wiki_ask: 'W3a',
  wiki_ruling: 'W3a',
  wiki_guide: 'W3a',
  // W3b
  wiki_findings: 'W3b',
  wiki_delete: 'W3b',
  // W4b (W4b.1, ADR 0120: fiction in the wiki)
  wiki_story: 'W4b',
  wiki_story_create: 'W4b',
  wiki_chapter_plan: 'W4b',
  wiki_chapter_save: 'W4b',
  wiki_chapter_insert: 'W4b',
  wiki_chapter_move: 'W4b',
  wiki_chapter_context: 'W4b',
  wiki_chapter_check: 'W4b',
  wiki_promote_from_chapter: 'W4b',
  // W4b.2 (ADR 0121)
  wiki_sweep: 'W4b',
  wiki_image: 'W4b',
  wiki_collection: 'W4c',
  // W4d.4 (ADR 0131): the feedback log.
  wiki_feedback: 'W4d',
  // W4f (ADR 0135): type changes, on the owner's instruction.
  wiki_type: 'W4f',
  wiki_timeline: 'W5b.1',
  // W5c.2 (ADR 0143): maps for agents.
  wiki_map: 'W5c.2',
};

/** Options that arrived after their tool, each with its words for a person and its stage. */
export const LATER_OPTIONS: readonly {
  readonly tool: string;
  readonly words: string;
  readonly stage: Stage;
}[] = [
  { tool: 'wiki_merge', words: 'wiki_merge’s as: "documents" (fold-in)', stage: 'W3b' },
  { tool: 'wiki_revert', words: 'wiki_revert’s together', stage: 'W3b' },
  { tool: 'wiki_revision', words: 'wiki_revision’s remove and replace', stage: 'W3b' },
  { tool: 'wiki_ask', words: 'wiki_ask’s about a document (a chapter plan’s Question Gate)', stage: 'W4b' },
  // W4d.3 (ADR 0130).
  { tool: 'wiki_rename', words: 'wiki_rename’s retrospective', stage: 'W4d' },
  { tool: 'wiki_guide', words: 'wiki_guide’s topic types', stage: 'W4d' },
  // W4e (ADR 0132).
  { tool: 'wiki_delete', words: 'wiki_delete’s document (retiring a document)', stage: 'W4e' },
  // W5a (ADR 0133): the gallery and art identification.
  { tool: 'wiki_image', words: 'wiki_image’s queue (unidentified, unreviewed) and batch', stage: 'W5a' },
  { tool: 'wiki_image', words: 'wiki_image’s asOf', stage: 'W5a' },
  { tool: 'wiki_guide', words: 'wiki_guide’s topic gallery', stage: 'W5a' },
  { tool: 'wiki_search', words: 'wiki_search’s type (every entity of a type, paged)', stage: 'W5a' },
  {
    tool: 'wiki_revision',
    words: 'the image note and link operations (add_image_note, link_images, …)',
    stage: 'W5a',
  },
  { tool: 'wiki_workstream', words: 'wiki_workstream’s close and reopen', stage: 'W5a' },
  // W4f (ADR 0135).
  {
    tool: 'wiki_feedback',
    words: 'wiki_feedback’s owner statuses and edit (with the owner’s words)',
    stage: 'W4f',
  },
  { tool: 'wiki_guide', words: 'wiki_guide’s topic types for one type', stage: 'W4f' },
  // W5a.3 (ADR 0139): agents import art, and place it by its uid.
  {
    tool: 'wiki_image',
    words:
      'wiki_image’s import (base64, a data: URI or an https url; name, credit, depicts, outfit, period, alsoHeld)',
    stage: 'W5a.3',
  },
  { tool: 'wiki_edit', words: 'wiki_edit’s image by its uid (![caption](e_…))', stage: 'W5a.3' },
  { tool: 'wiki_guide', words: 'wiki_guide’s topic art', stage: 'W5a.3' },
  // W5b.1 (ADR 0140): timelines, and the owner's saved ones.
  { tool: 'wiki_guide', words: 'wiki_guide’s topic timelines', stage: 'W5b.1' },
  // W5b.2 (ADR 0141): the timeline block in documents, and likely duplicate events.
  { tool: 'wiki_edit', words: 'wiki_edit’s timeline block (::timeline {…})', stage: 'W5b.2' },
  {
    tool: 'wiki_findings',
    words: 'wiki_findings’ resolve of a same_event pair (“different events: …”)',
    stage: 'W5b.2',
  },
  { tool: 'wiki_guide', words: 'wiki_guide’s topic same-event', stage: 'W5b.2' },
  // W5c.2 (ADR 0143): maps in documents, the map finding and the guide's topic maps.
  { tool: 'wiki_edit', words: 'wiki_edit’s map block (::map {…})', stage: 'W5c.2' },
  { tool: 'wiki_findings', words: 'wiki_findings’s kind map', stage: 'W5c.2' },
  { tool: 'wiki_guide', words: 'wiki_guide’s topic maps', stage: 'W5c.2' },
  // W5b.3 (ADR 0144): one finding per occasion.
  {
    tool: 'wiki_findings',
    words: 'wiki_findings’ group (same_event pairs or occasions) and an occasion’s resolve',
    stage: 'W5b.3',
  },
  {
    tool: 'wiki_open_questions',
    words: 'wiki_open_questions’ to_carry_out queue (answeredBefore) and mark',
    stage: 'W5b.3',
  },
  // FB-072 (ADR 0149): files an agent holds, a ZIP of images included.
  {
    tool: 'wiki_image',
    words: 'wiki_image’s file (ChatGPT’s attachment), prepare and import’s upload; either may be a ZIP',
    stage: 'FB-072',
  },
];

/** A tool's stage: its own (`since`, for tools made from data), else the table's; undefined when neither has one. */
export function stageOf(tool: { readonly name: string; readonly since?: Stage }): Stage | undefined {
  return tool.since ?? TOOL_STAGES[tool.name];
}

/** The position of a stage in `STAGES` (later is newer). */
export const stageIndex = (s: Stage): number => STAGES.indexOf(s);

/**
 * The newest tools and options among the tools given: those of the latest stage any of them (or an option of theirs)
 * arrived in, tools by name first, then options. Retired names are never listed, so they never count.
 */
export function newestOf(
  tools: readonly { readonly name: string; readonly since?: Stage; readonly retired?: boolean }[],
  /** The later options to consider (all of them; a test looks back past a stage by leaving its options out). */
  options: typeof LATER_OPTIONS = LATER_OPTIONS,
): {
  stage: Stage;
  words: string[];
} | null {
  const shown = tools.filter((t) => !t.retired);
  const names = new Set(shown.map((t) => t.name));
  const items = [
    ...shown
      .map((t) => ({ words: t.name, stage: stageOf(t) }))
      .filter((x): x is { words: string; stage: Stage } => x.stage !== undefined)
      .sort((a, b) => a.words.localeCompare(b.words)),
    ...options.filter((o) => names.has(o.tool)),
  ];
  if (!items.length) return null;
  const latest = Math.max(...items.map((x) => stageIndex(x.stage)));
  return {
    stage: STAGES[latest]!,
    words: items.filter((x) => stageIndex(x.stage) === latest).map((x) => x.words),
  };
}
