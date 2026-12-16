/**
 * W4b.2 (ADR 0121): every bridge tool outside the wiki's own, kept or withdrawn in primary mode, with the reason. The
 * owner's decision of 14 December: at switch-over LegendKeeper's AI REPOSITORY is frozen, so in primary nothing may write
 * to it (until W6), and the LegendKeeper-era readers the wiki replaces leave the tool list too. Maps and character art
 * wait for W5: their LegendKeeper tools are withdrawn meanwhile.
 *
 * Kept in primary: the bridge's own operations, the calendar, the project list and the read-only snapshot listing, and
 * every `wiki_` tool. Anything not named here, and not a `wiki_` tool, is withdrawn (a pack's generic creation tools, the
 * per-operation API tools): primary keeps only what this table keeps. The withdrawn tools stay in the code until W7.
 *
 * The table is also ADR 0121's: a test checks that every tool the bridge can list is here and that the ADR's table says
 * the same.
 */

export type PrimaryVerdict = 'kept' | 'withdrawn';

export interface PrimaryClass {
  readonly verdict: PrimaryVerdict;
  /** The group the ADR's table lists it in. */
  readonly group: PrimaryGroup;
  readonly why: string;
}

export const PRIMARY_GROUPS = [
  'Bridge operations',
  'Calendar and projects',
  'Snapshots',
  'Repository pages and facts',
  'Raw LegendKeeper API',
  'Timelines',
  'Maps',
  'Images and character art',
  'Chronology and dates',
  'Identity, index and visual hygiene',
  'Inconsistencies and clean-up',
  'Appraisal and audits',
  'Retagging',
  'Narrative (LK-era)',
  'LK-era readers',
  'Guides',
  'Collections',
] as const;
export type PrimaryGroup = (typeof PRIMARY_GROUPS)[number];

const kept = (group: PrimaryGroup, why: string): PrimaryClass => ({ verdict: 'kept', group, why });
const out = (group: PrimaryGroup, why: string): PrimaryClass => ({ verdict: 'withdrawn', group, why });

const WRITES_LK = 'writes to LegendKeeper, which is frozen';
const WIKI_READS = 'the wiki replaces it (wiki_search, wiki_entity, wiki_read)';
const W5 = 'waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen';
const QUEUE =
  'LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this';

/** Every non-wiki tool, by name. */
export const PRIMARY_TOOLS: Readonly<Record<string, PrimaryClass>> = {
  // Bridge operations: kept.
  bridge_info: kept('Bridge operations', 'the bridge itself: version, connection, the newest tools'),
  bridge_budget: kept(
    'Bridge operations',
    'the budget line every result ends with; the snapshot still uses it',
  ),
  bridge_estimate: kept('Bridge operations', 'projects a workload against the budget; read-only'),
  bridge_job_status: kept('Bridge operations', 'jobs (the nightly full snapshot is one)'),
  bridge_job_wait: kept('Bridge operations', 'jobs: waits for one to end; read-only'),
  bridge_job_cancel: kept('Bridge operations', 'jobs: cancelling one never writes'),
  bridge_job_resume: kept(
    'Bridge operations',
    'jobs: the engine is read-only in primary, so a resumed LegendKeeper write is refused',
  ),
  bridge_errors_recent: kept('Bridge operations', 'the bridge’s errors'),
  bridge_journal_lookup: kept('Bridge operations', 'the write journal: what was written, read-only'),
  bridge_result_page: kept('Bridge operations', 'pages any stored result, the wiki tools’ included'),
  bridge_proposal_status: kept('Bridge operations', 'reads a proposal’s state; read-only'),
  bridge_proposals_mine: kept('Bridge operations', 'lists one’s own proposals; read-only'),
  bridge_workstream: out('Bridge operations', 'LK-era maintenance labels; wiki_workstream replaces it'),
  bridge_workstream_report: out(
    'Bridge operations',
    'reports LK writes by workstream; wiki_workstream replaces it',
  ),
  bridge_archive_status: out('Images and character art', 'the image archive uploads to LegendKeeper; W5'),
  // Calendar and projects: kept.
  list_projects: kept('Calendar and projects', 'which world; every tool takes project'),
  calendar_date: kept(
    'Calendar and projects',
    'reads and writes dates in the world’s calendar; no LegendKeeper write',
  ),
  list_calendars: kept('Calendar and projects', 'the calendars; read-only'),
  // Snapshots.
  list_snapshots: kept(
    'Snapshots',
    'the read-only snapshot listing: the last full snapshot, kept since OPS4 (there are no more nightly ones)',
  ),
  snapshot_diff: out('Snapshots', 'change snapshots stop in primary; LegendKeeper no longer changes'),
  restore_snapshot: out('Snapshots', WRITES_LK),
  // Repository pages and facts (W3b's list, and the readers beside them).
  search: out('Repository pages and facts', WIKI_READS),
  get_resource: out('Repository pages and facts', WIKI_READS),
  get_resources: out('Repository pages and facts', WIKI_READS),
  read_document: out('Repository pages and facts', WIKI_READS),
  browse_repository_tree: out('Repository pages and facts', WIKI_READS),
  query_facts: out('Repository pages and facts', 'the wiki replaces it (wiki_as_of, wiki_entity)'),
  read_infobox: out('Repository pages and facts', WIKI_READS),
  list_tags: out('Repository pages and facts', 'LegendKeeper’s tags; the wiki’s tags are on its entities'),
  list_templates: out('Repository pages and facts', 'LegendKeeper’s page templates; the wiki has types'),
  write_page: out('Repository pages and facts', WRITES_LK),
  update_document: out('Repository pages and facts', WRITES_LK),
  create_document: out('Repository pages and facts', WRITES_LK),
  delete_document: out('Repository pages and facts', WRITES_LK),
  create_resource: out('Repository pages and facts', WRITES_LK),
  create_bare_resource: out('Repository pages and facts', WRITES_LK),
  create_many_resources: out('Repository pages and facts', WRITES_LK),
  update_resource: out('Repository pages and facts', WRITES_LK),
  delete_resource: out('Repository pages and facts', WRITES_LK),
  move_resource: out('Repository pages and facts', WRITES_LK),
  restore_resource: out('Repository pages and facts', WRITES_LK),
  set_facts: out('Repository pages and facts', WRITES_LK),
  set_infobox_row: out('Repository pages and facts', WRITES_LK),
  set_meter: out('Repository pages and facts', WRITES_LK),
  create_character: out('Repository pages and facts', WRITES_LK),
  create_index: out('Repository pages and facts', WRITES_LK),
  archive_page: out('Repository pages and facts', WRITES_LK),
  unarchive_page: out('Repository pages and facts', WRITES_LK),
  promote_page: out('Repository pages and facts', WRITES_LK),
  move_to_working: out('Repository pages and facts', WRITES_LK),
  arkona_create_character: out('Repository pages and facts', WRITES_LK),
  arkona_create_owner: out('Repository pages and facts', WRITES_LK),
  arkona_create_relationship: out('Repository pages and facts', WRITES_LK),
  arkona_create_territory: out('Repository pages and facts', WRITES_LK),
  arkona_rename: out('Repository pages and facts', WRITES_LK),
  arkona_split_owner: out('Repository pages and facts', WRITES_LK),
  // Raw API.
  lk_api_list_operations: out('Raw LegendKeeper API', 'the raw API fallback; LegendKeeper is frozen'),
  lk_api_describe_operation: out('Raw LegendKeeper API', 'the raw API fallback; LegendKeeper is frozen'),
  lk_api_read: out('Raw LegendKeeper API', 'the raw API fallback; the wiki holds the content'),
  lk_api_write: out('Raw LegendKeeper API', WRITES_LK),
  lk_api_batch: out('Raw LegendKeeper API', WRITES_LK),
  lk_api_paginate_all: out('Raw LegendKeeper API', 'the raw API fallback; LegendKeeper is frozen'),
  // Timelines.
  create_timeline_event: out('Timelines', `${WRITES_LK}; the chronology is generated from the wiki’s facts`),
  update_timeline_event: out('Timelines', WRITES_LK),
  delete_timeline_event: out('Timelines', WRITES_LK),
  create_timeline_lane: out('Timelines', WRITES_LK),
  sync_timeline_event: out('Timelines', WRITES_LK),
  // Maps.
  create_map_feature: out('Maps', W5),
  update_map_feature: out('Maps', W5),
  delete_map_feature: out('Maps', W5),
  add_map_tab: out('Maps', W5),
  // Images and character art.
  upload_image: out('Images and character art', W5),
  prepare_image_upload: out('Images and character art', W5),
  lk_upload_image: out('Images and character art', W5),
  upload_image_archive: out('Images and character art', W5),
  list_assets: out(
    'Images and character art',
    'LegendKeeper’s asset library; the wiki holds its images (W5: the gallery)',
  ),
  browse_asset_tree: out('Images and character art', 'LegendKeeper’s asset library; W5'),
  arkona_add_character_art: out('Images and character art', W5),
  arkona_get_art: out('Images and character art', 'reads LegendKeeper’s assets; wiki_image replaces it'),
  // The wiki's own tool that replaces it (ADR 0121, amendment 1): listed so the table shows how art is seen in primary.
  wiki_image: kept(
    'Images and character art',
    'the wiki’s own images, from its image store: an entity’s approved reference art first, then alternatives',
  ),
  // Chronology and dates.
  chronology_prose_fix: out('Chronology and dates', WRITES_LK),
  legacy_dates: out('Chronology and dates', QUEUE),
  legacy_date_set_kind: out('Chronology and dates', WRITES_LK),
  undated_events: out('Chronology and dates', QUEUE),
  undated_event_report: out('Chronology and dates', QUEUE),
  undated_event_resolve: out('Chronology and dates', WRITES_LK),
  // Identity, index and visual hygiene.
  arkona_identity_reconcile: out('Identity, index and visual hygiene', WRITES_LK),
  arkona_index_classify: out('Identity, index and visual hygiene', WRITES_LK),
  arkona_visual_hygiene: out('Identity, index and visual hygiene', WRITES_LK),
  arkona_reference_types: out(
    'Identity, index and visual hygiene',
    'LegendKeeper’s Reference Types; the wiki has types',
  ),
  // Inconsistencies and clean-up.
  inconsistency_sweep_queue: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_subject_context: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_report: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_mark_checked: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_decisions: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_declare_retired: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_retired_candidates: out('Inconsistencies and clean-up', QUEUE),
  inconsistency_prioritise: out('Inconsistencies and clean-up', QUEUE),
  cleanup_queue: out('Inconsistencies and clean-up', QUEUE),
  cleanup_context: out('Inconsistencies and clean-up', QUEUE),
  cleanup_apply: out('Inconsistencies and clean-up', WRITES_LK),
  cleanup_propose: out('Inconsistencies and clean-up', WRITES_LK),
  // Appraisal and audits.
  audit_findings: out('Appraisal and audits', 'the LK audits stop in primary; wiki_findings has the wiki’s'),
  arkona_appraise_owner: out(
    'Appraisal and audits',
    'appraises LegendKeeper pages; the wiki’s live checks replace it',
  ),
  arkona_appraisal_fix: out('Appraisal and audits', WRITES_LK),
  arkona_split_appraisal: out('Appraisal and audits', 'plans LegendKeeper splits; wiki_rehome replaces it'),
  arkona_change_impact: out('Appraisal and audits', 'LegendKeeper’s links; wiki_impact replaces it'),
  // Retagging.
  arkona_retag_audit: out('Retagging', 'retag runs stop in primary; the wiki’s tags are its own'),
  arkona_retag_apply: out('Retagging', WRITES_LK),
  // Narrative (LK-era): W4b.1's wiki tools replace them.
  arkona_story_create: out('Narrative (LK-era)', `${WRITES_LK}; wiki_story_create replaces it`),
  arkona_chapter_plan: out('Narrative (LK-era)', `${WRITES_LK}; wiki_chapter_plan replaces it`),
  arkona_chapter_save: out('Narrative (LK-era)', `${WRITES_LK}; wiki_chapter_save replaces it`),
  arkona_chapter_insert: out('Narrative (LK-era)', `${WRITES_LK}; wiki_chapter_insert replaces it`),
  arkona_chapter_move: out('Narrative (LK-era)', `${WRITES_LK}; wiki_chapter_move replaces it`),
  arkona_chapter_context: out('Narrative (LK-era)', 'reads LegendKeeper; wiki_chapter_context replaces it'),
  arkona_chapter_check: out('Narrative (LK-era)', 'reads LegendKeeper; wiki_chapter_check replaces it'),
  arkona_promote_from_chapter: out(
    'Narrative (LK-era)',
    `${WRITES_LK}; wiki_promote_from_chapter replaces it`,
  ),
  // LK-era readers the wiki replaces.
  arkona_brief: out('LK-era readers', 'the wiki replaces it (wiki_entity, wiki_as_of)'),
  arkona_character_brief: out('LK-era readers', 'the wiki replaces it (wiki_entity)'),
  arkona_as_of: out('LK-era readers', 'the wiki replaces it (wiki_as_of)'),
  arkona_as_of_coverage: out(
    'LK-era readers',
    'counts LegendKeeper’s readable births; the wiki’s facts are dated',
  ),
  arkona_consistency: out('LK-era readers', 'the wiki’s live checks and wiki_findings replace it'),
  arkona_consistency_suggest: out('LK-era readers', 'the wiki’s live checks and wiki_findings replace it'),
  arkona_working_digest: out(
    'LK-era readers',
    'LegendKeeper’s Working pages; the wiki has workstreams and drafts',
  ),
  arkona_name_check: out('LK-era readers', 'the wiki’s names check replaces it'),
  // Guides.
  get_bridge_guide: out('Guides', 'the LK-era guide; wiki_guide replaces it'),
  get_markdown_guide: out('Guides', 'LegendKeeper’s Markdown; wiki_guide topic markdown replaces it'),
  // W4c.3 (ADR 0124): the owner's collections, read freely; made or changed only when the owner asked.
  wiki_collection: kept(
    'Collections',
    'the owner’s collections: read freely; made or changed only when the owner asked in the conversation',
  ),
};

/** Whether a tool is listed in primary: the wiki's own, and the ones this table keeps. */
export function keptInPrimary(name: string): boolean {
  if (name.startsWith('wiki_')) return true;
  return PRIMARY_TOOLS[name]?.verdict === 'kept';
}

/** The counts the ADR and the switch-over report give. */
export function primaryCounts(): { kept: number; withdrawn: number } {
  const all = Object.values(PRIMARY_TOOLS);
  return {
    kept: all.filter((c) => c.verdict === 'kept').length,
    withdrawn: all.filter((c) => c.verdict === 'withdrawn').length,
  };
}

/** The ADR's table, generated from the classification (a test checks that ADR 0121 holds it word for word). */
export function primaryToolTable(): string {
  const rows = ['| Tool | Group | In primary | Why |', '| --- | --- | --- | --- |'];
  for (const g of PRIMARY_GROUPS)
    for (const [name, c] of Object.entries(PRIMARY_TOOLS).filter(([, c]) => c.group === g))
      rows.push(`| \`${name}\` | ${g} | ${c.verdict} | ${c.why} |`);
  return rows.join('\n');
}
