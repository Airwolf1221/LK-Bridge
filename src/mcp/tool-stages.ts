/**
 * W3b.2 (ADR 0117): the stage each tool arrived in, so `bridge_info` can name the newest tools without a list kept by
 * hand. The owner's trial of W3b found a chat whose tool schemas lacked wiki_delete, wiki_findings and two new options
 * while `bridge_info` said the list was current: the bridge sees only the list a connection last fetched, so it names
 * the newest tools and options instead, and a person can see whether their chat has them.
 *
 * - `STAGES`: every stage that brought a tool or an option, oldest first (the order they merged into main).
 * - `TOOL_STAGES`: each named tool's stage (read from the first commit that declared it). A test checks that every tool
 *   the bridge can list has one, and that every entry here is a tool.
 * - Tools made from data carry their stage themselves (`McpToolProvider.since`); since W7a.2 (ADR 0145) none does.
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
  'ADR 0155',
  'ADR 0156',
  'December review',
  'ADR 0160',
  'FB-107',
  'Map places',
  'FB-111',
  'Enrichment checks',
  'FB-122',
  'FB-140',
  'FB-134',
  'FB-133',
  'W6.0',
  'FB-145',
  'W6.0b',
  'TOOL-1',
  'FB-147',
  'TOOL-5',
  'WRITE-6',
  'TOOL-9',
  'TOOL-10',
  'TOOL-8',
] as const;

export type Stage = (typeof STAGES)[number];

/** Each named tool's stage (a test lists every tool the bridge can make). W7a.2 (ADR 0145) removed the LegendKeeper-era tools' rows. */
export const TOOL_STAGES: Readonly<Record<string, Stage>> = {
  // Chunk 4
  bridge_info: 'Chunk 4',
  // Chunk 3
  bridge_job_status: 'Chunk 3',
  bridge_errors_recent: 'Chunk 3',
  // v2 A1
  list_projects: 'v2 A1',
  // v2 D1
  calendar_date: 'v2 D1',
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
  wiki_enrichment: 'ADR 0160',
  // W6.0 (ADR 0166): reading LegendKeeper again, for a while.
  lk_read: 'W6.0',
  // W6.0b (ADR 0167): draft pages in LegendKeeper, for a while.
  lk_draft: 'W6.0b',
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
  { tool: 'wiki_workstream', words: 'wiki_workstream retire by decisionId', stage: 'ADR 0155' },
  { tool: 'wiki_feedback', words: 'wiki_feedback reports by workstream', stage: 'ADR 0155' },
  {
    tool: 'wiki_open_questions',
    words: 'wiki_open_questions history by entity, workstream, connection, text, answer dates and carryOut',
    stage: 'ADR 0156',
  },
  {
    tool: 'wiki_search',
    words: 'wiki_search continuation, missing with showGaps, tag and tags',
    stage: 'December review',
  },
  { tool: 'wiki_entity', words: 'wiki_entity questions “related”', stage: 'December review' },
  {
    tool: 'wiki_open_questions',
    words: 'wiki_open_questions includeLives with entity and answerVersion when marking an answer',
    stage: 'December review',
  },
  { tool: 'wiki_workstream', words: 'wiki_workstream show with revisionAfter', stage: 'December review' },
  { tool: 'wiki_timeline', words: 'wiki_timeline undatedAfter', stage: 'December review' },
  { tool: 'wiki_edit', words: 'wiki_edit tags', stage: 'December review' },
  { tool: 'wiki_revision', words: 'wiki_revision add_tag and remove_tag', stage: 'December review' },
  { tool: 'wiki_map', words: 'wiki_map start with image and optional place', stage: 'FB-107' },
  { tool: 'wiki_create', words: 'wiki_create image and place for maps', stage: 'FB-107' },
  { tool: 'wiki_map', words: 'wiki_map places and start with places', stage: 'Map places' },
  { tool: 'wiki_create', words: 'wiki_create places for maps', stage: 'Map places' },
  { tool: 'wiki_enrichment', words: 'wiki_enrichment release with reason', stage: 'FB-111' },
  { tool: 'wiki_enrichment', words: 'wiki_enrichment checks and resolve', stage: 'Enrichment checks' },
  { tool: 'wiki_enrichment', words: 'wiki_enrichment recover', stage: 'FB-122' },
  // FB-140 (ADR 0162): images deleted for good, through the bin, on the owner's words.
  { tool: 'wiki_delete', words: 'wiki_delete images, into the bin with the owner’s words', stage: 'FB-140' },
  // FB-134: a lost sweep handout listed again.
  { tool: 'wiki_sweep', words: 'wiki_sweep handed (a lost handout listed again)', stage: 'FB-134' },
  // FB-133: a name that was never an in-world name corrected in place, without a date.
  { tool: 'wiki_rename', words: 'wiki_rename correction (a name corrected in place)', stage: 'FB-133' },
  // FB-145 (ADR 0160): a type change makes finished pages due again only when the owner asks.
  {
    tool: 'wiki_type',
    words: 'wiki_type enrichAgain (every finished page of the type enriched again)',
    stage: 'FB-145',
  },
  // TOOL-1 (brief #334): a merge previewed first, and one question read by its id.
  {
    tool: 'wiki_merge',
    words: 'wiki_merge preview (what it would change, changing nothing)',
    stage: 'TOOL-1',
  },
  {
    tool: 'wiki_open_questions',
    words: 'wiki_open_questions question (one question by its id)',
    stage: 'TOOL-1',
  },
  // FB-147: a person's life told in chapters, the reader's Life tab as text.
  {
    tool: 'wiki_entity',
    words: 'wiki_entity life and lifeFrom (a person’s life in chapters)',
    stage: 'FB-147',
  },
  // TOOL-5 (ADR 0160): skipped pages wait (retry takes them), and a change applied at once can name its workstream.
  {
    tool: 'wiki_enrichment',
    words: 'wiki_enrichment next retry (skipped and partly done pages)',
    stage: 'TOOL-5',
  },
  {
    tool: 'wiki_edit',
    words:
      'workstream on wiki_edit, wiki_set_facts, wiki_create, wiki_rename, wiki_merge and wiki_rehome (a change applied at once)',
    stage: 'TOOL-5',
  },
  // WRITE-6 (issue #304): an edit that swaps a heading for a passage, or back, is refused without it.
  {
    tool: 'wiki_edit',
    words:
      'allowTypeChange on wiki_edit and wiki_revision (a heading made a passage, or a passage a heading)',
    stage: 'WRITE-6',
  },
  // TOOL-9 (brief #342): an older whole list is refused, and a stale draft is taken over by saying so.
  {
    tool: 'wiki_collection',
    words: 'wiki_collection version (a whole list, a query or a delete names the version read)',
    stage: 'TOOL-9',
  },
  {
    tool: 'wiki_revision',
    words: 'wiki_revision takeOver (another connection’s stale draft carried on)',
    stage: 'TOOL-9',
  },
  // TOOL-10 (brief #343): an image's authority set citing the owner's ruling, as the refusal says.
  {
    tool: 'wiki_set_facts',
    words: 'rulings on a fact of wiki_set_facts (the owner’s ruling it rests on)',
    stage: 'TOOL-10',
  },
  // TOOL-8 (brief #341): a sweep note in other words is said to be the same as one the page has, or different.
  {
    tool: 'wiki_sweep',
    words: 'wiki_sweep record sameAs and different (a note the page already has, in other words)',
    stage: 'TOOL-8',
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
