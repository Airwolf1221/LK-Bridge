# ADR 0121 — W4b.2: primary mode completed, and the nightly sweeps

**Status** Proposed, 14 December 2026. The second of W4b's two PRs ("the switch-over, with fiction moved into the
wiki"), after [ADR 0120](0120-w4b1-fiction-in-the-wiki.md). The editor and collections are W4c.

**Amended 17 December 2026** (W7a.2, [ADR 0145](0145-w7a-retiring-the-legendkeeper-era-code.md)): the 110 withdrawn
tools below are removed from the code, with `src/wiki/primary-tools.ts`; an agent sees the 42 tools
[docs/tools.md](../tools.md) lists. The table is kept as history.

## Context

W3b (ADR 0114) made `WIKI_MODE=primary` possible: the live wiki takes the writes, the shadow sync stops, and
LegendKeeper's content tools for the AI REPOSITORY leave the MCP tool list. Everything else stayed: the timeline, map,
image and art tools, the chronology and date work, the inconsistency and clean-up queues, the audits, appraisal and
retagging, the old narrative tools, and the bridge's own LegendKeeper automation (the nightly audit, automation, the
block-id sweep, change snapshots).

The owner decided on 14 December that at switch-over LegendKeeper's AI REPOSITORY is **frozen**: in primary nothing may
write to it (until W6). W4b.1 moved fiction into the wiki, so nothing the owner works on needs a LegendKeeper write any
more. What was missing: a classification of every remaining tool, the freeze itself, and a way for the wiki to be
reviewed night by night now that LegendKeeper's audits stop.

## Decisions

### 1. Every tool is classified

`src/wiki/primary-tools.ts` holds every bridge tool outside the wiki's own, kept or withdrawn in primary, with its group
and the reason. A test checks that it names every tool `src/mcp/tool-stages.ts` lists (none missing, none extra) and
that the table below is the classification's, word for word.

- **Kept:** the bridge's operations (info, budget, estimate, jobs, journal, errors, result pages, one's own proposals),
  the calendar, the project list, the read-only snapshot listing, and every `wiki_` tool.
- **Withdrawn:** everything that writes to LegendKeeper (pages and facts, the raw API, timeline events and lanes, maps
  and map features, images, uploads and character art, chronology fixes, legacy and undated dates, identity
  reconciliation, index classification, visual hygiene, the inconsistency and clean-up queues, appraisal fixes,
  retagging, the old narrative tools), and the LegendKeeper-era readers the wiki replaces (briefs, as-of, consistency,
  the working digest, the name check, the LK-era guides). Maps and character art wait for W5; their LegendKeeper tools
  are withdrawn meanwhile.
- **By rule:** anything not in the table and not a `wiki_` tool is withdrawn: the per-operation tools (`lk_op_*`, when
  `MCP_EXPOSE_PER_OP_TOOLS` is on) and a pack's generic creation tools (none today for Arkona). Primary keeps only what
  the table keeps.

The withdrawn tools stay in the code until W7, and in shadow nothing changes.

**18 kept, 110 withdrawn**: 16 of the bridge's tools; `wiki_image`, the wiki's own tool listed where it replaces
`arkona_get_art` (section 5); and `wiki_collection` (W4c.3, [ADR 0124](0124-w4c3-collections.md)), listed for its rule
that collections are made or changed only when the owner asked. The other 31 `wiki_` tools are kept besides.

<!-- prettier-ignore -->
| Tool | Group | In primary | Why |
| --- | --- | --- | --- |
| `bridge_info` | Bridge operations | kept | the bridge itself: version, connection, the newest tools |
| `bridge_budget` | Bridge operations | kept | the budget line every result ends with; the snapshot still uses it |
| `bridge_estimate` | Bridge operations | kept | projects a workload against the budget; read-only |
| `bridge_job_status` | Bridge operations | kept | jobs (the nightly full snapshot is one) |
| `bridge_job_wait` | Bridge operations | kept | jobs: waits for one to end; read-only |
| `bridge_job_cancel` | Bridge operations | kept | jobs: cancelling one never writes |
| `bridge_job_resume` | Bridge operations | kept | jobs: the engine is read-only in primary, so a resumed LegendKeeper write is refused |
| `bridge_errors_recent` | Bridge operations | kept | the bridge’s errors |
| `bridge_journal_lookup` | Bridge operations | kept | the write journal: what was written, read-only |
| `bridge_result_page` | Bridge operations | kept | pages any stored result, the wiki tools’ included |
| `bridge_proposal_status` | Bridge operations | kept | reads a proposal’s state; read-only |
| `bridge_proposals_mine` | Bridge operations | kept | lists one’s own proposals; read-only |
| `bridge_workstream` | Bridge operations | withdrawn | LK-era maintenance labels; wiki_workstream replaces it |
| `bridge_workstream_report` | Bridge operations | withdrawn | reports LK writes by workstream; wiki_workstream replaces it |
| `list_projects` | Calendar and projects | kept | which world; every tool takes project |
| `calendar_date` | Calendar and projects | kept | reads and writes dates in the world’s calendar; no LegendKeeper write |
| `list_calendars` | Calendar and projects | kept | the calendars; read-only |
| `list_snapshots` | Snapshots | kept | the read-only snapshot listing: the last full snapshot, kept since OPS4 (there are no more nightly ones) |
| `snapshot_diff` | Snapshots | withdrawn | change snapshots stop in primary; LegendKeeper no longer changes |
| `restore_snapshot` | Snapshots | withdrawn | writes to LegendKeeper, which is frozen |
| `search` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_search, wiki_entity, wiki_read) |
| `get_resource` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_search, wiki_entity, wiki_read) |
| `get_resources` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_search, wiki_entity, wiki_read) |
| `read_document` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_search, wiki_entity, wiki_read) |
| `browse_repository_tree` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_search, wiki_entity, wiki_read) |
| `query_facts` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_as_of, wiki_entity) |
| `read_infobox` | Repository pages and facts | withdrawn | the wiki replaces it (wiki_search, wiki_entity, wiki_read) |
| `list_tags` | Repository pages and facts | withdrawn | LegendKeeper’s tags; the wiki’s tags are on its entities |
| `list_templates` | Repository pages and facts | withdrawn | LegendKeeper’s page templates; the wiki has types |
| `write_page` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `update_document` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `create_document` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `delete_document` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `create_resource` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `create_bare_resource` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `create_many_resources` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `update_resource` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `delete_resource` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `move_resource` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `restore_resource` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `set_facts` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `set_infobox_row` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `set_meter` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `create_character` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `create_index` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `archive_page` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `unarchive_page` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `promote_page` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `move_to_working` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_create_character` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_create_owner` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_create_relationship` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_create_territory` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_rename` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_split_owner` | Repository pages and facts | withdrawn | writes to LegendKeeper, which is frozen |
| `lk_api_list_operations` | Raw LegendKeeper API | withdrawn | the raw API fallback; LegendKeeper is frozen |
| `lk_api_describe_operation` | Raw LegendKeeper API | withdrawn | the raw API fallback; LegendKeeper is frozen |
| `lk_api_read` | Raw LegendKeeper API | withdrawn | the raw API fallback; the wiki holds the content |
| `lk_api_write` | Raw LegendKeeper API | withdrawn | writes to LegendKeeper, which is frozen |
| `lk_api_batch` | Raw LegendKeeper API | withdrawn | writes to LegendKeeper, which is frozen |
| `lk_api_paginate_all` | Raw LegendKeeper API | withdrawn | the raw API fallback; LegendKeeper is frozen |
| `create_timeline_event` | Timelines | withdrawn | writes to LegendKeeper, which is frozen; the chronology is generated from the wiki’s facts |
| `update_timeline_event` | Timelines | withdrawn | writes to LegendKeeper, which is frozen |
| `delete_timeline_event` | Timelines | withdrawn | writes to LegendKeeper, which is frozen |
| `create_timeline_lane` | Timelines | withdrawn | writes to LegendKeeper, which is frozen |
| `sync_timeline_event` | Timelines | withdrawn | writes to LegendKeeper, which is frozen |
| `create_map_feature` | Maps | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `update_map_feature` | Maps | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `delete_map_feature` | Maps | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `add_map_tab` | Maps | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `bridge_archive_status` | Images and character art | withdrawn | the image archive uploads to LegendKeeper; W5 |
| `upload_image` | Images and character art | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `prepare_image_upload` | Images and character art | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `lk_upload_image` | Images and character art | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `upload_image_archive` | Images and character art | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `list_assets` | Images and character art | withdrawn | LegendKeeper’s asset library; the wiki holds its images (W5: the gallery) |
| `browse_asset_tree` | Images and character art | withdrawn | LegendKeeper’s asset library; W5 |
| `arkona_add_character_art` | Images and character art | withdrawn | waits for W5 (maps, timelines and the gallery); LegendKeeper is frozen |
| `arkona_get_art` | Images and character art | withdrawn | reads LegendKeeper’s assets; wiki_image replaces it |
| `wiki_image` | Images and character art | kept | the wiki’s own images, from its image store: an entity’s approved reference art first, then alternatives |
| `chronology_prose_fix` | Chronology and dates | withdrawn | writes to LegendKeeper, which is frozen |
| `legacy_dates` | Chronology and dates | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `legacy_date_set_kind` | Chronology and dates | withdrawn | writes to LegendKeeper, which is frozen |
| `undated_events` | Chronology and dates | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `undated_event_report` | Chronology and dates | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `undated_event_resolve` | Chronology and dates | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_identity_reconcile` | Identity, index and visual hygiene | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_index_classify` | Identity, index and visual hygiene | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_visual_hygiene` | Identity, index and visual hygiene | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_reference_types` | Identity, index and visual hygiene | withdrawn | LegendKeeper’s Reference Types; the wiki has types |
| `inconsistency_sweep_queue` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_subject_context` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_report` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_mark_checked` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_decisions` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_declare_retired` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_retired_candidates` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `inconsistency_prioritise` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `cleanup_queue` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `cleanup_context` | Inconsistencies and clean-up | withdrawn | LK-era consistency work on LegendKeeper pages; in the wiki, live checks and the nightly sweep do this |
| `cleanup_apply` | Inconsistencies and clean-up | withdrawn | writes to LegendKeeper, which is frozen |
| `cleanup_propose` | Inconsistencies and clean-up | withdrawn | writes to LegendKeeper, which is frozen |
| `audit_findings` | Appraisal and audits | withdrawn | the LK audits stop in primary; wiki_findings has the wiki’s |
| `arkona_appraise_owner` | Appraisal and audits | withdrawn | appraises LegendKeeper pages; the wiki’s live checks replace it |
| `arkona_appraisal_fix` | Appraisal and audits | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_split_appraisal` | Appraisal and audits | withdrawn | plans LegendKeeper splits; wiki_rehome replaces it |
| `arkona_change_impact` | Appraisal and audits | withdrawn | LegendKeeper’s links; wiki_impact replaces it |
| `arkona_retag_audit` | Retagging | withdrawn | retag runs stop in primary; the wiki’s tags are its own |
| `arkona_retag_apply` | Retagging | withdrawn | writes to LegendKeeper, which is frozen |
| `arkona_story_create` | Narrative (LK-era) | withdrawn | writes to LegendKeeper, which is frozen; wiki_story_create replaces it |
| `arkona_chapter_plan` | Narrative (LK-era) | withdrawn | writes to LegendKeeper, which is frozen; wiki_chapter_plan replaces it |
| `arkona_chapter_save` | Narrative (LK-era) | withdrawn | writes to LegendKeeper, which is frozen; wiki_chapter_save replaces it |
| `arkona_chapter_insert` | Narrative (LK-era) | withdrawn | writes to LegendKeeper, which is frozen; wiki_chapter_insert replaces it |
| `arkona_chapter_move` | Narrative (LK-era) | withdrawn | writes to LegendKeeper, which is frozen; wiki_chapter_move replaces it |
| `arkona_chapter_context` | Narrative (LK-era) | withdrawn | reads LegendKeeper; wiki_chapter_context replaces it |
| `arkona_chapter_check` | Narrative (LK-era) | withdrawn | reads LegendKeeper; wiki_chapter_check replaces it |
| `arkona_promote_from_chapter` | Narrative (LK-era) | withdrawn | writes to LegendKeeper, which is frozen; wiki_promote_from_chapter replaces it |
| `arkona_brief` | LK-era readers | withdrawn | the wiki replaces it (wiki_entity, wiki_as_of) |
| `arkona_character_brief` | LK-era readers | withdrawn | the wiki replaces it (wiki_entity) |
| `arkona_as_of` | LK-era readers | withdrawn | the wiki replaces it (wiki_as_of) |
| `arkona_as_of_coverage` | LK-era readers | withdrawn | counts LegendKeeper’s readable births; the wiki’s facts are dated |
| `arkona_consistency` | LK-era readers | withdrawn | the wiki’s live checks and wiki_findings replace it |
| `arkona_consistency_suggest` | LK-era readers | withdrawn | the wiki’s live checks and wiki_findings replace it |
| `arkona_working_digest` | LK-era readers | withdrawn | LegendKeeper’s Working pages; the wiki has workstreams and drafts |
| `arkona_name_check` | LK-era readers | withdrawn | the wiki’s names check replaces it |
| `get_bridge_guide` | Guides | withdrawn | the LK-era guide; wiki_guide replaces it |
| `get_markdown_guide` | Guides | withdrawn | LegendKeeper’s Markdown; wiki_guide topic markdown replaces it |
| `wiki_collection` | Collections | kept | the owner’s collections: read freely; made or changed only when the owner asked in the conversation |

### 2. LegendKeeper is frozen

In primary (`src/wiki/freeze.ts`):

- **The job engine is read-only**, whatever `LK_READ_ONLY` or the dashboard's switch say: no write reaches LegendKeeper
  by any path, a resumed job included. Reads go on (the full snapshot, the tree sweeps, the wiki's image fetches).
- **The LegendKeeper automation stops:** the maintenance jobs `automation-run`, `assign-block-ids-sweep`, `audit-run`,
  `chronology-check` and `link-sweep` skip every run, scheduled or by hand ("Skipped: LegendKeeper is frozen: the wiki
  is primary (ADR 0121)."); the audit and the appraisal no longer follow the full snapshot.
- **No change snapshots:** the snapshot service does not follow the engine's writes and jobs (there are none to take).
- **Kept:** one nightly full snapshot (`snapshot-full`, the backup until W7), its retention, verification and off-site
  copy; the tree and asset sweeps (the snapshot reads the tree); the bridge's own upkeep. _Amended by
  [ADR 0137](0137-ops4-faster-deploys-shorter-downtime.md) (OPS4, 16 December 2026): the nightly full snapshot stops;
  the last one is kept, exempt from every retention, and LegendKeeper's history moves to a once-only archive file._
- **The dashboard:** the LegendKeeper-era pages (Proposals, Review, Chronology, Staging, Audits, Appraisal, Tagging,
  Automation, Reference Types, Index Classification, Nation Subindexes, Templated Names, Inconsistencies, Clean-up)
  open with "LegendKeeper is frozen since <date>: the wiki is primary." and offer no actions (their controls are
  switched off; they still show their history). The server refuses those actions too (409 `LK_FROZEN`), reads stay
  open. `GET /session` gives `wikiMode` and `primarySince`.
- **The Wiki page** in primary shows the date the wiki became primary instead of the catch-up (there is nothing to catch
  up from).

The date is the wiki's `primary_since`, recorded at the first start in primary (W3b).

### 3. The nightly sweeps

LegendKeeper's audits stop, so the wiki is reviewed night by night by a scheduled agent, with one tool, `wiki_sweep`
(`src/wiki/sweep.ts`, migration 0012):

- **next** hands out the next entities: those changed since their last review first, then those never reviewed, then
  the least recently reviewed, a few at a time, never one twice a night, up to the nightly cap (`WIKI_SWEEP_NIGHTLY_CAP`,
  default 50, on the Settings page). Each comes with its documents (the first 6,000 characters of each, and where to
  read on) and its facts (up to 80), and its open findings counted. "Changed" means any revision since the review that
  touched the entity, its lives, their facts, its documents or their blocks.
- **record** records one review at the revision the entity stood at (`sweep_reviews`): `clean`; `fixed` (the revisions
  the agent applied, ordinary revisions on the Wiki review page with Revert); `asked` (the questions raised with
  `wiki_ask`: a conflict of canon is always asked, never decided); or `left` (what could not be fixed after one retry).
  A `left` review becomes a finding of the new kind `sweep` (migration 0012 widens the kinds); one the owner dismissed is
  remembered and never raised again.
- **summary** ends the run and returns the night's report: reviewed, clean, fixed, asked and left, with what each names.
  It is the run report; there is no new dashboard page (the findings are on the Wiki review page, which is not extended).

`wiki_guide` gains the topic `nightly` (how to sweep) and `enrichment` says that enrichment goes on night by night, and
that a surname recorded as not established is settled from the prose or asked, never inferred (ADR 0120's ruling).

### 4. The switch-over

The switch-over check (`npm run wiki:switchover`) gains a step 7: once primary, that the LegendKeeper automation has
stopped (no change snapshot, audit or frozen job has run since `primary_since`), or what ran. The runbook gains the
order (deploy W4b, re-import in shadow, full snapshot and catch-up, then the procedure), the freeze and what stops, and a
pointer to this table.

### 5. Seeing images: `wiki_image`

`arkona_get_art` reads LegendKeeper's assets, so it is withdrawn; but the owner treats character art as literal canon
for appearance, and agents must still see it after the switch-over. `wiki_image` (read-only, `src/mcp/tools/wiki-image.ts`)
shows the wiki's images from its own image store (`WIKI_IMAGE_DIR`), never LegendKeeper:

- **Given an entity** (any name): the images that depict it or one of its lives, approved reference images first, then
  alternatives, then mood pieces. Unreviewed and retired images only when asked (`unreviewed: true`, `retired: true`);
  the answer counts those left out.
- **Given an image entity:** that image.
- Each comes with its name, authority (and what it means), what it depicts, outfit, period and the notes pinned on it
  (a note marked canon says what that region establishes).
- **Paged:** 4 a call by default, at most 6, with `nextCursor`.
- **Scaled for the model:** each image follows the JSON as image content, its longest side at most 1,568 px, never
  enlarged (the art tool's own resizer, `src/art/view/derive.ts`). The stored file is read, never altered. An image that
  cannot be shown is said so in its place, with "Do not describe it".

`wiki_guide` names it in `overview` (see the art before describing how anyone looks) and in `fiction` (look at the art
before describing someone). It is in the tool table, kept; `arkona_get_art` stays withdrawn.

## Consequences

- In primary the MCP tool list is the 16 kept bridge tools and the wiki's. The server's instructions say LegendKeeper is
  frozen and point to `wiki_guide`.
- Going back to shadow (the runbook's "Going back") lifts the freeze at the restart: nothing in it is stored.
- `WIKI_SWEEP_NIGHTLY_CAP` is a new setting (tools, applies at once). One new error code on the dashboard, `LK_FROZEN`.
- W6 decides what, if anything, writes to LegendKeeper again; W7 removes the withdrawn tools and the LegendKeeper-era
  pages.
- No re-import is needed for W4b.2 itself (migration 0012 runs on start); W4b.1's `w4b-1` re-import is the one the
  switch-over needs.

## Amendment of 20 December 2026 · Review credit and Overview

The owner approved these changes to section 3 on 20 December 2026 (E-20, P-12 and P-03).

> A sweep is credited only with the version it was handed out at. Edits made in between stay "changed" for the next run, unless the agent's own cited fixes account for them. Use task 1's application sequence.

> The owner approved showing the last sweep's outcome on Overview: reviewed, clean, fixed, asked and left, each expandable. It must read without closing or releasing a run.

- **Handout.** Migration 0042 stores the latest application sequence for the person and their lives on each reservation. Selection, reservation, the counter and the reading material succeed or roll back together. The six-hour hold in ADR 0128 still applies. The new partial index covers unfinished runs. The history index stays.
- **Reading.** Each page gives its description or null. The batch shares 6,000 rendered Markdown characters across documents, including those of lives. Continue with `wiki_read` using the document and `nextBlock` as `from`, plus `nextChar` as `fromChar` or `nextRow` as `fromRow` where supplied. Each page includes up to 80 facts and the number omitted.
- **Recording.** Check the run, questions and applied fixes together. Use the application order and subjects in [ADR 0157](0157-revision-history.md), including life passages and deletions. Advance credit only when the agent cites every relevant intervening revision as their own fix. Otherwise retain the handout version, keep the note and valid fixes, and link the unseen changes. A missing baseline stays unverified. The last record for each page wins until the agent closes the run.
- **Reporting.** Only `summary` closes a run. The existing Overview Wiki card reads the latest run, including work in progress, without changing its activity time. It compares reviews with actual handouts. The cap is a ceiling. There is no separate dashboard page.

Migration 0042 changes no canon and needs no once-only start-up pass.
