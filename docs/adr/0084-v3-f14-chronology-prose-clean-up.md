# ADR 0084: v3 F14: the chronology prose clean-up, and the small fixes of the 28 to 29 November migration

- Status: **Proposed** (v3 F14, 29 November 2026). It builds the owner's F14 brief (Parts A to E) as written. Every
  decision is implemented and tested against the mock LegendKeeper; nothing in this session touched a live system (no
  LegendKeeper, no bridge connector, no sandbox run: the sandbox check `f14-prose` is the owner's to run). Where the
  brief was silent the choice is marked **chosen**; where a rule of Part B had to change, it says so and why
  (decision 4).
- Why: the owner compressed the Archon, First and Second Arkonan Ages. The Universal Chronology's tables and KCYs are
  migrated and clean; the prose across Main CANON is not: obsolete KCYs, old Age-relative dates, durations. Three
  repository-wide audits by another agent fetched pages live, spent thousands of requests and lost everything when the
  conversation ended. The objective, as the owner put it: **no large repository maintenance operation should ever again
  depend on a conversation surviving to the end before its work becomes useful.** Discovery here costs no request and
  takes seconds; its findings live in the bridge; corrections are ordinary jobs.
- Built from the parts the bridge has: the appraisal's full-text index (ADR 0054) for the text, the calendar engine
  (ADR 0038, 0048) and `readScan`'s date shapes (ADR 0064) for reading dates, the audit store for persistent findings,
  the automation codes, jobs, journal, read-back and Revert for corrections, and the consistency fix's run editor
  (`placedText`, `oneRun`, `applyRunEdits`) for the edit. Not a general reconciliation framework.
- Amends: [ADR 0048](0048-chronology-ii.md) (a same-day range is a range; the structural reader),
  [ADR 0051](0051-v3-f3c-major-revisions-same-day-ties-and-image-restore.md) (Last Major Revision's exemptions measured per block), and
  [ADR 0078](0078-v3-f10-chronology-repair.md) (a replaced table document's records follow it; the "no table" message;
  "This is row N's event").
- Migration `5200_chronology_prose.sql` (three tables). One setting (`CHRONOLOGY_PROSE_DURATION_MIN_YEARS`). No pack
  seed.

## Decision 1 (Part A, D1): the migration map

A stored, permanent table (`chronology_migration_maps`, `chronology_migration_rows`; src/chronology/migration-map.ts):
one entry per chronology row, giving the row's date and KCY before the migration and now.

- **Built from snapshots only** (src/chronology/map-build.ts), never a LegendKeeper request (tested: zero mock calls).
  "Before" is the full snapshot the owner picks; "now" is the newest complete full snapshot with every later change
  snapshot laid over it (a change snapshot's piece of a document replaces the full snapshot's). Both are read through
  the snapshot page index (`snapshot_pieces`: each document piece's hash, by page) and the store, so building needs no
  manifest read. A table document is one named `<Age> - Table`, or (**chosen**) one of the confirmed ages' table
  documents by id.
- **Rows are joined by row id across documents**, never by document id (the Fourth Age's copy, `jhk6xcal` →
  `pwezhnyw`, kept its row ids).
- Per row: its id, age, document then and now; the old Date cell, its structure and its KCY cell and value; the new
  Date cell, the current engine's reading, its structure and the engine's KCY (`kcyTargetOf`, the chronology check's
  own decision); the descriptions and whether they changed.
- **Counts**: rows mapped, whose date changed (by structure where both sides read, else by text), whose only change was
  their KCY, only before, only now, whose description changed, and (**chosen**) old dates the structural reader could
  not read.
- **The panel** (the Chronology page's "Migration map"): the full snapshots holding the chronology page, newest first,
  each with when retention removes it (`keepFullDays` days, and the latest of its ISO week `keepWeekly` weeks more): the
  oldest still kept and any within 7 days of expiry are flagged. Build, rebuild (the previous map is kept, `replaced`,
  and named on the new one) or discard (kept, `discarded`). One active map per project. Audited
  `chronology.migration_map`, `chronology.migration_map_discard`.
- **Freshness**: a note when an applied bridge write to an age table (the write journal) is newer than the newest
  snapshot used ("rebuild once its change snapshot is taken"), and always the note that edits in the LegendKeeper app
  after the newest full snapshot cannot be seen ("rebuild after the next nightly snapshot").
- **The structural reader** (`readDateShape`, src/calendar/shape.ts): the old dates cannot be read by the current engine
  (`Kumikas 1st, AA 2,500,000` is outside the compressed Archon Age) and the old calendar definition is not kept. It
  matches the calendar's own grammar (a new `DateParser.matchPrefix`: every form's pattern at the start of a text, with
  its groups' places), months, era abbreviations, ordinals, thousands separators, every range form and a bare second
  year (`4A 640–645`), and the qualifier words before a date (`c.`, `approximately`…), without era-bound validation. It
  returns `{ era, year, month?, day? }` for each end, the precision and the qualifiers; it never guesses (an unknown
  month or era, an era abbreviation several eras share, a year that is not a number: unreadable). Structural keys
  compare by era, year, month and day at the precision written; `rewriteShape` writes a new date token by token in the
  original's own form. The current engine stays the authority for every new date and KCY.
- **Look-ups** (computed on load, cached by map id): `byOldKey` (each end of each old date under its year, month and day
  keys: a year key collects every row in that year), `byNewKey`, `byOldKcy` (a range's start and end each count), and
  the old dates in calendar order (for bounding rows; a countdown era's larger year is earlier).

## Decision 2 (Part B, D2 and D5): the prose check, its scope and its coverage

A service (src/chronology/prose.ts) computes the findings from the full-text index's units and the active map; a new
audit check (src/audits/checks/chronology-prose.ts, the category `chronology_prose`, **chosen**) converts them, as
`checks/consistency.ts` does. It runs with every audit (the nightly one included) where the chronology is confirmed,
and from the Chronology page's "Run the prose check now", which runs the audit now (**chosen**: the prose findings are
committed with the rest of the audit's, so a partial commit can never mark other findings gone), one at a time (a second
press while one runs is refused). With no map it checks KCYs against the engine only and says the old-date rules need a
map.

Scope: current Main CANON only, by the appraisal's own labels (never re-derived): excluded, each counted with its
reason, the chronology page itself, the Legacy Canon Archive and the Design References, Working and Archived pages, AU
and non-current continuities (the lifecycle settings' continuity types, from the page's Continuity Type fact,
**chosen** as "anything else the lifecycle settings mark non-Main"), pages outside the AI REPOSITORY; inside in-scope
pages, sections and table rows marked non-current (ADR 0064's rule F, `isNonCurrent`, the pack's markers). Narrative
chapters are scanned but never fixed (decision 3).

Coverage, per run (`chronology_prose_runs`) and on the Chronology page and the audit run's summary: the snapshot read
and its age; the map and its baseline snapshot (and the map it replaced); pages in scope and scanned, units scanned,
pages excluded by reason, units left out by reason; in-scope pages whose pieces the snapshot could not give, listed;
counts by code. The summary never says "clean" without what it covered: "No chronology prose findings in 1,402
in-scope pages, as of snapshot … (3 h old), map … (from …); 183 pages excluded (counts by reason)."

## Decision 3 (Part B, D3 and D4): extraction and classification

Every in-scope unit (a block, a table row, a sidebar field) is read for:

- **dates**: every date-shaped start (`dateShapedStarts`, `readScan`'s own shape: a month name or an era abbreviation
  followed by a number), each read by the engine (`readLeading`) and structurally (`readDateShape`);
- **KCYs**: a number with "KCY" immediately before or after it, inside brackets or not, with ranges (`(1,250,446 KCY)`,
  `KCY 568,429`, `1,250,926 - 1,250,931 KCY`), its grouping, sign and range separator kept;
- **durations and ages** at or above `CHRONOLOGY_PROSE_DURATION_MIN_YEARS` (years, centuries, millennia, "years old";
  report only).

Each mention records its exact text, its offset in the unit's placed text (the index's unit text is exactly
`placedText`'s) and its occurrence among the identical whole texts of the unit. The rules, in order, each finding with
its evidence (row ids, old and new texts, the map id and its snapshots):

1. `chronology_prose_kcy` (warning, fixable): with a date in the sentence, the nearest (the one immediately before the
   KCY, else the nearest) read by the engine, and the engine's KCY for it differs; with no readable date, a value outside
   the engine's KCY range (both ends taken from the engine, never hard-coded) that every old row of that value maps to
   one new KCY. Written as the original was (its grouping, range separator and words; a range inside one year in the
   confirmed `sameYearRange` style).
2. `chronology_prose_old_date` (warning, fixable): every row of the old key's changed and lands on ONE new key at the
   mention's precision, no current row holds the old key; for a range, both ends so, or one so and the other unchanged.
   Written token by token in the original's form.
3. `chronology_prose_review` (info, no fix; `evidence.suggestions` as text): several new keys; an old and a current row
   with different events; a date between two old rows that moved, no row holding it ("interpolated; check": the bounding
   rows' new dates); a date outside the current calendar matching no old row; a KCY outside the range with no single
   mapping; every duration or age at or above the threshold; a fixable case inside quotation marks; a fixable case on a
   narrative chapter.
4. `chronology_prose_unreadable` (info, no fix): date-shaped text neither reader reads, or a fixable mention not in one
   text run (split by formatting, a mention or a line break), said which, with the fix it would have been.

Not findings: dates the map shows unchanged (the same rows hold them, as the Third to Fifth Ages' do), KCYs already
right, anything out of scope. The Second Age's protected interval is never converted by arithmetic: nothing here
computes a date from another; interpolation is only ever a suggestion. Stable keys (D5): the page, the document (or the
field's key) and block, the normalised mention text and its occurrence index, so a re-run never duplicates, a fixed
mention goes "gone" and an acknowledgement sticks, by the audit store's own rules.

## Decision 4: the rules of Part B changed, and why

- **Rule 1 with a date this run moves.** A KCY beside an old date that rule 2 rewrites is checked against the engine's
  reading of the NEW date, not of the old text. Taken literally, rule 1 reads the old text with the current engine: where
  the old date is still inside the compressed era (a long Second Age), the engine's KCY for the old text is neither the
  old KCY nor the new one, and the two fixes would disagree. Both fixes now land on the migrated date and its KCY.
- **Interpolation within one age.** "A date between two old rows" is taken between two rows of the same era as the date
  (`bounding`): a gap between an earlier era's last row and a later era's first row says nothing about the dates in it,
  and the literal reading flagged every 1A and 2A date between the Archon Age's last row and the Fourth Age's first.
- **The threshold is inclusive** ("at or above", as the setting's name `…_MIN_YEARS` says): 1,000 years is listed.
- **Mentions are found at every date-shaped start**, through `readScan`'s own shape and reader, not by `readScan`
  itself, which reads only the first date of a clause.

## Decision 5 (Part C, D6): the fix, `planProseFix`

One plan (src/chronology/prose-fix.ts) for every caller, run by src/chronology/prose-runner.ts:

- **One job per page**, every given open fixable finding of the page across its documents and its sidebar. The page and
  each document touched are read live once (`getResource`, which carries the sidebar and its factsVersion;
  `getDocumentBlocks`). A page Archived or filed under a non-current area since the audit is refused (the consistency
  pick's `historyNow`).
- **Re-located, never searched for**: the finding's exact old text at its occurrence index among the whole occurrences
  in the live block (a table row: its cells' paragraphs in order) or field. Not there: the finding is skipped, "changed
  since the audit", and nothing is written for it.
- **Edited in one text run**: `placedText`, `oneRun` and `applyRunEdits` moved to src/text/runs.ts and imported by the
  consistency fix and here (not copied); every other run, mark, link, mention and block exactly as it was (tested byte
  for byte).
- **Written as the bridge writes**: blocks through `planBlockwise` and `blockwiseJob` (the document compared whole inside
  the lock, If-Match chained, the whole document read back against the plan; a stale If-Match is refused, and a
  block-by-block job that stopped part-way is undone from its own record, ADR 0046); sidebar fields through `set_facts`'
  plan with the whole sidebar asserted at its factsVersion inside the lock (`baseFactsVersion`'s check); the page's name,
  parent and tags checked inside the lock.
- **Journalled and recorded per finding**: planned, skipped (with why) or refused; the job's result lists what it left:
  the page's review and unreadable findings, and the skipped ones.
- **Last Major Revision**: left to the rule ("auto"); the plan hands its live reads to it (`prefetched`), and a
  number-only substitution is not a major revision (decision 9).
- **Idempotent**: a page whose findings are applied holds none of their old texts, so the plan writes nothing; an
  interrupted run is undone and re-planned, and never applies an edit twice (tested).

**Two automation codes**, `chronology_prose_kcy` and `chronology_prose_old_date`: source audit, Propose by default,
Apply allowed (`applyDirect`), caps and pacing as every code. **Chosen**: a narrow flag, `perPage`, on the existing
proposal path: a per-page code acts once per page (its first finding stands for the page's), keyed by the page and its
set of findings (a page is taken again only when its findings changed), and the fix covers only the code's own findings
(each code keeps its own mode: a page holding both kinds gets one proposal from each code). The Propose card shows the
old and new text (`textChanges`) and the evidence. The audit findings' and the Chronology page's "Propose a fix" (the
audits route's new `propose: true`) and "Apply fix…" go through the same plan (`bridgeProseFixer`, as
`bridgeCoreUpgrader` does).

**The cost** (test/f14/cost.test.ts, the mock): discovery takes **no request**. 400 fixable mentions on 150 pages take
**150 jobs and 1,400 requests: 1,150 reads and 250 writes** (one write per edited block), about 9 requests a page: the
plan's two reads, the job's page and document checks, each block write's pre-image read, the version reads between
writes and the read-back. The dry run reports a page's figures, with `bridge_estimate`'s for them.

**Where a page's reads go** (29 November 2026, measured on the mock, a page with two documents, one edited block in
each, and one sidebar field): 14 reads and 3 writes.

| Reads              | What                                                                                     | Why it stays                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 3                  | The plan: the page (name, place, tags, sidebar, factsVersion) and each document's blocks | Outside the lock, to know what to write; the dry run stops here                                            |
| 1                  | In the lock: the page, for the page check and the whole-sidebar check together           | The plan may be days old (Propose): a renamed, moved or retagged page, or a changed sidebar, stops the job |
| 1                  | In the lock: the key-value rows                                                          | The rows' version, which the field's write sends as its If-Match; the page read does not carry it          |
| 1                  | The sidebar read back                                                                    | Verification: "written but not as planned" is told apart from "written"                                    |
| 2 per document     | Each document in the lock, then read back                                                | The compare-and-swap of the whole document, and its verification                                           |
| 1 per edited block | The block, just before its write                                                         | The engine's unsupported-block guard and the write's pre-image for Revert, made for every block write      |
| 2                  | The change snapshot when the job ends (the page and a document)                          | The engine's ordinary snapshot after a job, not the fix's                                                  |

The page check and the whole-sidebar check were two steps and two reads of the same page (`getResource`, then
`listProperties`): they are one step now, and a whole-sidebar check beside a check of its page's own fields in one
`bridge.expect` step is judged on that one read (`step-exec.ts`; `internalReads` counts it so), which saves a read on
every page with an edited field (15 to 14 here). The 150-page cost fixture edits no field, so its figures are as above.
The block read before each block write is the one read that the document's lock check could in principle serve (the
write's If-Match would catch a change between them); sharing it would change the engine's unsupported-block guard for
every block write, which is outside this narrow change and would need its own ADR.

## Decision 6 (Part D, D7): agents

`audit_findings` names the four codes and gives review findings' `suggestions` with `detail: "full"`. One new tool,
**`chronology_prose_fix`** (`page`, or `findingIds` all on one page; `dryRun`; F13's `only`, `exclude` and
`planVersion`): `planProseFix` as one job at scope `write` or one proposal at `propose`; the dry run answers the plan,
its text changes, the `selection` and the cost; `PROSE_FINDING_NOT_FIXABLE` for a review or unreadable finding,
`FINDINGS_ON_SEVERAL_PAGES`, `PLAN_CHANGED`. **Chosen**: `only` or `exclude` re-plans the chosen findings from the same
live read (the plan's steps serve several findings per document, so filtering steps would not be exact), and what was
left out is on the job's title and its Review card as F13's are. Registered in the tool lists and counts; the guide's
new section "Chronology prose clean-up" (how to decide, the four codes, discovery is the bridge's, never scan pages
live, the four-step workflow), with one line and one table row in "How to decide".

## Decision 7 (Part E): the small chronology fixes

- **E1** (amends ADR 0078). Confirming the chronology with an age's table document changed (a copied or replaced table)
  moves that age's `chronology_links` and `chronology_table_only` records to the new document for every row id it
  holds, in the confirmation's transaction (`ChronologyStore.moveToDocument`; a record already at the new document is
  kept). The confirm route reads each new document's row ids first (one read each, `tableRowIds`); the confirm screen
  says how many moved and how many had no row there. Audited `chronology.records_moved`. On Arkona this was done by hand
  with SQL on 29 November (`jhk6xcal` → `pwezhnyw`).
- **E2**. A table document that was not READ (404, or no blocks: the tree is stale or the document was deleted) is said
  to be gone or not yet in the tree, with what to do (a tree sweep, or the Main row pointed at its replacement): never
  "has no table with the columns …" (`noTableMessage`, at every site: the lookup, the check, the sync, the count, the
  orphan delete and the repairs).
- **E3**. "This is row N's event", owner only, on the Chronology page, for an event without a row: the candidate rows,
  nearest first by name (a name that is a prefix of the row's description, with or without its "…"; shared distinctive
  words) then by date (`eventRowCandidates`, two reads); confirming records the chronology link (`linkEventToRow`,
  audited `chronology.link_event`); the next check pairs them by the link, and a date that differs is the existing
  date-mismatch fix's. "Delete the event…" stays the second choice.
- **E4**. LegendKeeper cannot take an end away from an event: the vendored spec's `EventUpdateParams.end` is a number
  (`additionalProperties: false`), `null` is refused and leaving it out keeps the stored end; the mock agrees. The
  existing "range → single day" repair makes the event again (the same lane, link and name). `lk_api_write` and
  `lk_api_batch` now refuse `updateEvent` with `end: null` before any request (`EVENT_END_NOT_CLEARABLE`) and name the
  supported way: `sync_timeline_event` (`confirm_shape_change`) or `update_timeline_event` with the single date for a
  chronology event; `deleteEvent` then `createEvent` with no end otherwise. Both paths are tested on the mock.
- **E5** (amends ADR 0048). An event whose end equals its start is a range from that day to that day
  (`TimelineEvent.sameDayRange`): paired with a single-day row it is reported as a date mismatch with `range → single
day`, so the existing confirm-the-shape fix makes it a single day (the sync now plans the change for it).
- **E6** (amends ADR 0051). The batch of 245 KCY-only cell edits measured "522 words of page text changed": each block's
  one-number change counted a word and the words were summed across blocks. The rule's stated exemptions are now applied
  per block before anything is summed: a **number-only substitution** (the same words, every differing word a number on
  both sides, grouping and ordinal suffixes aside: a KCY alone, a year, a day) and a **restyle** (the same words once
  numbers are written alike: a date cell's grouping or ordinal) count no words. A batch made only of exempt changes is
  not major. A fact's number-only change is minor too; a chronology row's date change still counts (its date is its
  event), a restyle of it does not.

## Settings

- `CHRONOLOGY_PROSE_DURATION_MIN_YEARS`: default 1,000, 1 to 1,000,000, the new group "Chronology" (**chosen**: the
  brief names the group; it holds this one setting), applies at once. In `src/config/registry.ts`, `.env.example` and
  `deploy/env.template`. No other: none was needed.

## Tests

test/f14/: `pure.test.ts` (the structural reader reads `Kumikas 1st, AA 1,988,119` and refuses junk; the rewrite; the
join across a changed document id; the counts; the look-ups; the run editor; E6), `check.test.ts` (the map from two
snapshots with no request; every rule positive and negative on a selectively compressed Fourth Age with a protected
interval, a deleted, an added and a split row, an Archon countdown above the range and a KCY-only change; scope and
coverage; re-runs, an acknowledgement that sticks, a fixed mention gone; `audit_findings`), `fix.test.ts` (the dry run;
three findings across two documents and the sidebar as one job; runs, marks, links and mentions kept; a block changed
since skipped; a stale If-Match refused and undone, the re-run applying each mention once; idempotent; the sidebar
through facts; `PLAN_CHANGED`, `PROSE_FINDING_NOT_FIXABLE`; the automation codes at Propose, one proposal per page, and
at Apply), `cost.test.ts` (decision 5), `migration-fixes.test.ts` (E1 to E5). The sandbox check `f14-prose` (P1 to P5:
a throwaway chronology migrated between two snapshots of its own pages, a prose page with old dates in a link, in bold
and beside a mention, the map, the check, the fix, read back live) runs on the mock in test/sandbox-mock/.

## Amendment 1 (29 November 2026, v3 F14.1): the first live run, three rules that over-reported

The first live prose check on Arkona (map from `20261128T150853Z-full-607841`, newest snapshot
`20261129T190349Z-full-c76de4`, 1,563 pages): `chronology_prose_kcy` 12 and `chronology_prose_old_date` 34, both right on
spot checks; `chronology_prose_review` 397 and `chronology_prose_unreadable` 914, most of them noise. The migration
changed years only, and only in the Archon, First and Second Ages; the rules compared more than that.

1. **A date with no year is no finding.** A month and day (or day range) with no year or era after it ("Sarias 25th of
   the same year", "On Camue 1st the…", "approximately Azah 24th") can never be obsolete (`yearlessLength`). A legacy
   era ("Pahan 1st, 3E 139") and a year missing its era ("Selaphos 636": a number too large for a day) stay
   `chronology_prose_unreadable`. The structural reader accepts a comma of the form left out (`Camue 20th 4A 90`,
   `DateParser.matchPrefix(…, { lax: true })`, the shape's `canonical` text for the engine) and the date is classified
   as any other; a fix keeps the form as written. When the engine refuses a date in its sentence that the structural
   reader read ("Kumikas 19th–25th, 3A 246."), it reads the structural reader's exact text once more, so a date of the
   current calendar is never "outside the calendar" for its punctuation.
2. **"Held by an old and a current row" at the mention's precision** (`movedAt`): an old row of the key counts only when
   its end moved to another key at the coarsest of the mention's precision and the precisions its old and new ends are
   written at. A refinement within the year (`Isar - Selaphos, 4A 566` to `Isar 15th - Selaphos 10th, 4A 566`) has not
   moved; a deleted (or unreadable) row has not moved. The finding fires only when such a row moved AND a current row
   holds the key; otherwise the current row's reading stands.
3. **Interpolation only between two rows that both moved** at the mention's precision; a date of the current calendar
   between unmoved rows is no finding (the "or the engine cannot read it" alternative is gone).
4. **Durations only where the compressed ages are in view**: on a page that mentions a date of a compressed age (an era
   with a map row whose year moved: on Arkona AA, 1A and 2A, derived from the map, never listed), or whose Temporal
   Scope names one, or names eras either side of one. With no map, every page, as before.
   `CHRONOLOGY_PROSE_DURATION_MIN_YEARS` is kept; the run's notes say how many durations were left out.
5. **The map names its unreadable old dates**: `GET /chronology/migration-map` gives `oldUnreadable` (row id, age, the
   old Date and KCY cells, at most 100), and the panel lists them under the count.

Tests: test/f14/live-rules.test.ts, an Arkona-shaped migration in the F14 world (only AA, 1A and 2A compressed; the Third
Age untouched; Fourth Age rows refined within their year and one deleted beside a kept row; a legacy-era row), each
rule's negative case (failing before this amendment) and its positive case; test/f14/pure.test.ts for the comma. The
cost (1,400 requests for 400 fixes on 150 pages) and discovery (no request) are unchanged.

The stored map keeps each row's structure as read when it was built: rebuild it from the same snapshot after deploying,
so an old row whose comma was left out is read.

## Deferred

- An age split across several tables (the roughly 500 KB rule): its own design.
- Durations and ages are never fixed, and interpolated dates never edited: suggestions only.
- The panel cannot know whether the LegendKeeper app edited a table after the newest full snapshot: it always says so.
