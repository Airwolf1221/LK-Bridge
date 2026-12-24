# Changelog

Entries not yet folded in are in [`docs/changelog/unreleased/`](changelog/unreleased/), one file per issue.

## Unreleased — A quicker CI run: the speed tests in two halves (LEFT-4)

- The wiki's speed tests (`npm run test:perf`, 24 files) now run in two CI jobs, `perf (half 1/2)` and `perf (half 2/2)`, on separate runners. Each builds its own fixture world and runs its files one at a time, as before, so the measurements stay fair; the halves are balanced by each file's recorded time (`scripts/ci-shard.ts perf-files`, `test/ci-perf-timings.json`, refreshed with `perf-refresh` from the jobs' `perf-timings-*` reports). No test was dropped and no speed budget changed.
- The ordinary tests run in four shards instead of nine: each took 1 to 2½ minutes, mostly its own set-up, and four still finish well inside the slower `perf` half.
- Measured on PR 369: the slowest job went from 8 m 52 s (`perf`, run 51649843451) to 5 m 0 s (the slower `perf` half, run 51674222072), (6 m 45 s on the slower runners of run 51673101082), so a run with free runners takes 5 to 7 minutes instead of about 9. `check` still waits for every job, both `perf` halves included.

## Unreleased — Small corrections to the dashboard (DASH-11)

- **Feedback** shows every entry, a hundred at a time, with **Newer** and **Older** and the total. **Copy for a build brief** with nothing ticked covers everything the filter matches, not only the page shown, and says how many it left out past 500
- **Confirmations** keep the keyboard: Tab stays inside, Escape cancels, and the focus goes back to the button you pressed. A dangerous one starts on **Cancel**, so Enter doesn't confirm it
- **Errors** stay until you dismiss them; messages of success still go by themselves
- **Questions** keep their ids (`q_…`, `b_…`) behind **Details**, where one click shows them, each with its Copy button
- **Right-to-left** headings, passages, names and titles (Arabic and the like) are laid out right to left, in the reader, the editor and the lists
- After a corrected spelling, an old address says “This page’s address has changed” instead of calling it a former name
- The faint **Edit** links and the green badge are easier to read, in light and dark

## Unreleased — Timelines give the right role and side, and say when something is hidden (DASH-9)

- An event two people share gives the role and side of the person shown: with one switched off, the card no longer says the other's. With both shown it gives each, with their names.
- When a range applies, the list says so above it, “Showing 5A 820 to 5A 830”, with **Show everything**. That covers a saved timeline's own range and one left by zooming the chart. On a saved timeline, “From” and “To” now hold the range.
- A lane of more than 100 members says on the list, as on the chart, that some are not drawn.
- A lane typed as a name two pages share says so and offers them to choose from, instead of breaking the whole timeline. The other lanes are drawn.
- Chronology's undated count is the total, not the number loaded so far.

## Unreleased — Off-site copies on a new server (L-1)

- A server without the old snapshot store (a new installation, since nothing has made one since W7a) now makes its off-site copy: the database copies, the wiki's copy and images, the deleted-images list and the archives all go to Drive, and the run's result says once that there is no snapshot store to copy. The monthly verify no longer reports the store missing when there never was one. A store that was copied before and is now gone, empty or incomplete still stops the copy, so Drive's copy is never overwritten by an empty folder; the message says to restore it from Drive instead of pointing at the old Snapshots page.

## Unreleased — Backups that say when they stop working (BACKUP-1)

- The monthly off-site verify now checks the wiki first: its newest database copy on Google Drive (unpacked and checked, and no more than a day older than the bridge's), that every image it refers to is on Drive (apart from those deleted for good on purpose), and a sample of those images, re-hashed. It does so even when the snapshot store is missing. The result line and the Verify card say what was checked.
- `bridge.db` now records that this installation has a wiki. If `wiki.db` is then missing, or holds no wiki, the bridge refuses to start instead of creating an empty one, saying what is missing and where the restore steps are; `npm run wiki:start-empty` (the bridge stopped) is for wanting an empty wiki on purpose. The nightly backup still copies the bridge's database but ends with an ERROR, and a restore of the bridge's database alone says when the wiki's is missing. Migration 5910.
- The Overview shows a disk line beside the off-site health when space runs low where the databases live: amber below the new setting `DISK_WARN_GB` (10 GB), red below what a night's backup needs (at least 2 GB). The bridge logs it too, at most once a day.

## Unreleased — Draft pages in LegendKeeper, for a while (W6.0b)

- Claude can build a draft page in your LegendKeeper with `lk_draft`, so you can judge a template as a real page. Every draft is hidden and sits beneath one hidden page, “Template drafts”. The bridge refuses to write to any page it didn't make itself, so your pages and templates can't be touched. Move a draft elsewhere and it becomes yours: the bridge leaves it alone. Deleted drafts go to LegendKeeper's trash. Settings → `LK_DRAFT_PROFILES` chooses which profiles may use it (they need write scope too); empty turns it off. See [ADR 0167](adr/0167-w6-0b-draft-pages-in-legendkeeper.md).

## Unreleased — Is that failure a fluke? (FLAKE-2)

- **`npm run ci:history [run id | PR number]`** says whether a failed CI test is a known intermittent failure. It reads the failed tests of the run (the current branch's newest by default), looks through the last seven days of CI runs for the same test, and prints where and when it failed before, whether the error was the same, whether one commit has both passed and failed, and a verdict (known intermittent failure, seen once before, or new here), ending with a line to paste in the pull request. A session runs it before re-running anything; see the runbook's section on checks.

## Unreleased — A new field no longer sends finished pages back to enrichment (FB-145)

- Adding a field to a type, rewording a label or a line for agents, adding values or a stage no longer puts the type's finished pages back in the enrichment queue. To have them enriched again, tick **Enrich every … again for this** on the Types page (it shows how many pages that is), or ask Claude to change the type with `enrichAgain`. Changing a type's checklist still makes its finished pages due, as before. A page that comes due for another reason is still told what is new in its type. Every type change now says whether it made any pages due. Changes made before this keep their effect. Migration 0053. See the 24 December amendment to [ADR 0160](adr/0160-enrichment.md).

## Unreleased — Reading LegendKeeper again, for a while (W6.0)

- A Claude connection can read your LegendKeeper project again with `lk_read`, to plan the LegendKeeper tie: the page tree, one page in full (its tabs, infobox, properties and every block, links shown with their own words and their target), several pages' outlines side by side, the templates, and search. It is temporary and read-only, leaves out the old AI REPOSITORY, and says every time that what it reads is your own writing, not canon. Settings → `LK_READ_PROFILES` chooses which profiles may use it; empty turns it off. The bridge can no longer send LegendKeeper anything but reads. See [ADR 0166](adr/0166-w6-0-reading-legendkeeper-again.md).

## Unreleased — A 768-day year (CAL-1)

- Highsun and Redfall have 30 days, so the Kumikan year has 768 days: exactly 96 eight-day weeks, every date on the same weekday every year and every year beginning on a Hielyth. Dates keep their words; the Ages and the calendar's end keep their days. The first start lists the passages and facts whose counts of days or weekdays may now be wrong, for correcting by hand. See [ADR 0163](adr/0163-cal1-a-768-day-year.md).

## Unreleased — Question evidence (FB-118)

- Open questions and earlier answers link to the named document on its owner’s page. A directly cited passage shows up to 300 characters of its current wording. Asking about “this” without naming the subject can prompt a reminder. The question still goes through.

## Unreleased — Lives and relationships

- **P-07** · Choose **Compare lives** beside the life switcher to read the recorded lives in order. Follow quotations to their passages and dated phases to the events between them.
- **P-09** · Choose **Around this person** on Relationships to follow one person further at the reading date. Dotted lines explain possible ties. Switch to sentences or show only recorded family roles.

## Unreleased — Compare a polity across two dates (P-10)

- On a map, choose **Compare dates**, pick a polity and pin the start date. Move the slider and switch dates without losing your position or zoom. The list separates changes of controller, sovereign and claimant. Open a place for events and recorded participants, or **Unlocated events** for the polity's events without a place. See the 20 December amendments to ADRs 0140, 0142 and 0143.

## Unreleased — P-08, Dress and adornment

- On a culture, compare approved outfit references across periods, see who wore each outfit and follow the evidence back to the wearer or image. Alternatives and mood pieces open separately.

## Unreleased — Editable tags and wiki tools

- Add or remove tags on an entity page, with Review and Revert for each change. Agents can list tags and their counts, find tagged entities and edit tags directly or in drafts. See [ADR 0158](adr/0158-editable-tags.md).
- Agents can request related questions and checklist gaps. Workstream changes return a short acknowledgement, and `show` pages through revisions.
- Feedback redacts signed attachment links on storage and display. Chronology recognises dated events and lets you page through undated events.

## Unreleased — Safer reverts and answer history

- Revert leaves later point edits and answers in place and raises overlaps for inspection. Grouped reverts undo the last applied edit first, even when an older draft was applied last.
- Review and Workstreams keep the subjects of earlier edits when a document moves. Review labels uncertain historical order and inferred owners.
- Send the answer’s `answerVersion` when marking it. Cite a subsequent edit. Questions and agent history flag reverted evidence, including every target of a grouped revert. The owner can inspect the change, revert and overlaps before setting the decision back.
- Wiki migration 0041 records application order, affected entities and answer identities. See ADRs 0144, 0156 and [0157](adr/0157-revision-history.md).

## Unreleased — Workstreams for the owner

[ADR 0155](adr/0155-owner-workstreams.md) records the decisions.

- Open Workstreams to see what is active and what has been quiet for a week. Follow a Review heading to the decisions, hand-off, revisions, questions, feedback and entities. You can start, rename, close and reopen workstreams, record decisions and retire them. Agents see retired decisions separately.
- Marking revisions reviewed updates the navigation and Overview counts. Feedback starts with entries still to fix. Choose Fixed, awaiting retest to see what needs checking.
- A fact can begin or an event can happen “after Camue 19th, 4A 628”. The date remains uncertain. Deleting the last flagged passage closes its finding. The design-history check allows “former” in a biography. Two once-only repairs close stale findings and can be reverted from Review.

## Unreleased — R3.1 Live entity pages

[ADR 0154](adr/0154-live-entity-pages.md) records the decisions.

- An open entity follows changes in other tabs and by agents. Changed passages glow briefly. Pause beside Live to read undisturbed, then show the waiting changes together. An editor keeps your draft and shows the new passage separately.
- Copy a heading link or pick a section in Contents. Reload and Back return to the passage you were reading. Switching documents remembers each one's place.
- Dating an existing undated name keeps its evidence. Former names have tighter date bounds. Name checks recognise more possessives and explicit absences. The prose check allows former names and the retirement of an institution.
- A sweep finding fixed without a revision can be resolved with a reason alone. Review describes a participant's change of role.
- Deleting an entity withdraws its own unresolved points. The change list names each one, and Revert restores them.

## Unreleased — E1 Enrichment checklists in the bridge

Your brief ([ADR 0146](adr/0146-e1-enrichment-checklists-in-the-bridge.md)). The checklists in your enrichment prompt
move into the bridge, one per type, where they can grow and sit beside the fields they describe.

- **Each type has a checklist** of up to 1,200 characters (Markdown bullets are fine). Change it on the Types page
  (“Write a checklist” or “Edit the checklist” under each type), or ask an agent: it uses `wiki_type` `change_type` with
  `checklist` and your words, and is refused without them. Each change is a revision on Review, with Revert.
- **Agents read it with the type's fields:** `wiki_guide` topic `enrichment` with the subject's type gives your
  checklist, then, from the type's definition, every field (what it holds, one at a time or many, the person's or one
  life's, lifelong, and its line for agents), the lifecycle stages, and for a character a line on levels. A field you
  add on the Types page shows there at once. A long type goes on over pages (`page: 2`).
- **The topic without a type** is the order of work as before, with a last line pointing to the type's page.
- **At start:** a once-only pass, `e1-checklists-seeded`, writes the checklists from your prompt (character, polity,
  place, institution, event, relationship, ceremony, artefact, vessel, culture, religion, magic and species; your
  wording, brought up to date with the schema) in one revision by the bridge, on Review and revertible. It logs
  `{wikis, seeded, kept, absent, revisions, ms}`: expect 13 seeded, none kept, none absent.
- **Your prompt can shrink** to: “call `wiki_guide` topic `enrichment` with the subject's type, and follow its checklist
  and every field it lists”. Update it after this deploys.
- **Deploy:** nothing to do. No migration, no re-import, no new setting.

## Unreleased — R2.2 Descriptions and small pages

Your decisions of 18 December 2026 ([ADR 0152](adr/0152-r2-the-owners-controls-and-small-pages.md), amended).

- **Descriptions.** Every entity can have one: one to three sentences saying what it is (at most 1,000 characters; a
  longer one is refused, saying so). It's prose like any passage — links, live checks, history and Revert — and heads
  the page where the stub notice was: a person's, then the open life's beneath it. Click it to edit it in place. With
  none, you see “Add a description” and readers see nothing. An entity with a description is no longer a stub.
- **Descriptions everywhere you look for things.** A muted line under each name in search, Browse, a collection and a
  type's list, cut at the end of a sentence.
- **Link previews.** Rest the mouse on a link to an entity and, after a moment, a card shows its name, type, dates,
  portrait and description. It never covers the line you're reading; Escape closes it; it's quick the second time.
  Never on a phone or tablet.
- **Small pages.** Gallery, Relationships, Lived timeline, Unresolved and Mentioned in show only when they hold
  something. A page with one tab's worth shows it as a section with a heading and no tab bar. The sidebar's Add now
  offers “An image” and, where the tabs don't show “+ New document”, “A document”. Ahd al-Shuala is now its name, its
  facts and Add.
- **Agents.** `wiki_entity` returns the description and the documents in the page's order; `wiki_search` results carry
  a short description; `wiki_create` and `wiki_edit` write descriptions; `wiki_edit` sets a document order, or returns
  it to automatic, only on your word; `wiki_delete` can keep the words as plain text, only on your word. `wiki_guide`
  has a `descriptions` topic: from canon only, what it is first, no design history; enrichment does the description
  first, and the nightly sweep adds one where canon says enough.
- **Deploy:** wiki migration 0035 rebuilds the `documents` table to allow the new kind (every row kept; no once-only
  pass, nothing logged beyond the migration). Pages lose their empty generated tabs and the stub notice. No new
  setting.

## Unreleased — R1.2 The vertical timeline and event categories

Your decisions of 18 December 2026 ([ADR 0151](adr/0151-r1-a-reader-thats-easier-to-use.md), amended).

- **A timeline you can read down.** Every timeline (a page's Timeline tab, Chronology, your saved timelines, a timeline
  in a document) is now a list down a line, one card an item: what it is (a category in its colour, or the kind of
  fact), its title, its date as written, and ⋮ for where it's told, its date to edit and Add to timeline. The chart is
  still a click away (List | Chart).
- **How long between.** Beside each card, its date and the time since the one before, worked out by Arkona's
  calendar: in years, months, weeks and days, with the days elapsed under it (“14 years, 5 months and 1 day later
  (10,173 days)”, “2 weeks later (16 days)”). Every month counts, however short. Dates known only to the month or year
  say years and months, or years, with no day count. A span says how long it lasted the same way (“for 2 months (34
  days)”). Where either date is too uncertain, it says nothing rather than guess. (UI-2)
- **Uncertain dates look uncertain.** “c.” and faded for approximate; “between A and B” with a bracket; a span says how
  long it lasted; “possibly” is labelled; a start known only as “by 5A 830” says so; the undated come last, under
  “Undated”, where you can add an event's date.
- **Filters.** A chip per category or kind of fact, with its count, hides or shows it; with several lanes, a chip per
  lane, and each card says which lane it's in. The filters are in the address, and each timeline remembers your last
  choice.
- **Ages and lives.** Each Age and each life (“Life: Kael the Returned”) is a divider, listed in the contents column, so
  you can jump through a long life.
- **Long timelines** (Chronology) stay quick: only the part on screen is drawn.
- **Event categories.** Seven to start (Historical, Political, Military, Personal, Religious & Divine, Magical,
  Relationships), each with a colour. The Types page has a section for them: add one, change its colour (shown on a
  light and a dark card, with its contrast; a colour that would be hard to see is refused, with why), reorder, remove
  one no event uses. Each change is a revision you can revert. A chat changes the list only with your words.
- **For agents:** an event has a category (one from the list); `wiki_timeline` gives it; the guide tells them to set it
  from what the event is (a battle is Military). Nothing else changes for them.
- **Deploy:** nothing to do. At start-up the bridge seeds the categories once, as one revision of its own on Wiki
  review, and logs `wiki upgrade: the event categories seeded: the event type’s category field, with seven categories
and their colours` with its counts (`wikis`, `seeded`, `had`, `noEventType`, `revisions`, `ms`). No migration, no
  new setting.

## Unreleased — W7a.5 The job engine, the proposals, the old Review and the snapshot writer removed; dates read as prose writes them

The fifth step of retiring the LegendKeeper-era code ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md),
"W7a.5, as built"). The job engine that wrote to LegendKeeper, the proposals agents made for it, the old Review that
undid its writes and the snapshots it took have nothing left to do, so they go, with every piece of LegendKeeper-era
code only they still used. The wiki is unchanged but for two fixes to its dates check.

- **Dashboard pages removed:** Errors, Journal, Jobs, Proposals and Writers. The Overview, the Maintenance Jobs page and
  the Settings page no longer show the engine; the tool calls are on the Tool calls page as before.
- **Maintenance:** four jobs remain (the budget sampler, the connection removal, the SQLite optimise and the database
  prune, which now prunes the budget samples). The journal, proposal and snapshot jobs go; their past runs stay in the
  database.
- **Projects:** removing a project is no longer refused for pending work, since none can be pending; pause and drain
  still comes first.
- **Dates in the wiki** (your two fixes):
  - A date past an Age's end now says where the Age ends and what the date is in the next, as `calendar_date` does:
    “after 1A ends on Surion 20th, 1A 50,000: that day is Surion 21st, 2A 1”. A date past the present in the Fifth Age
    is “after the wiki’s present (5A 931)”. Both are still findings.
  - The calendar now reads a month written with a comma (“Surion, 4A 565”; FB-075, “Zarzakh, 4A 134” on Ak-Orda War
    Opening Campaigns) and a day written “17th of Surion, 5A 931”, with or without its weekday first (“Naelia, 17th of
    Surion, 5A 931”; a weekday that is not that day's is refused). `calendar_date` and every check accept them.
  - **At start:** a once-only pass checks every open dates finding again. Those that named only such dates are resolved
    (the 16 you found should be among them), those still found take the new wording, and the log says how many closed.
- **33 settings retired** (read-only mode and the writers, member administration, the proposals' expiry and retention,
  the retag runs kept, the per-operation tools and result size, the snapshots' retention and free space, the delete
  copies, the lifecycle sets, the write journal, the chronology tables' sizes, the art cache, the image staging and
  conversion concurrency, and the asset refresh). The bridge **warns and starts as normal** if your env file or the
  Settings page still has them; a value saved on the Settings page is kept, and ignored. Per-project settings of the
  removed code are still shown on the Projects page and are left for a later change.
- **Kept until W7b:** the governor's budgets and pacing, the Budgets page and its sampler, the snapshot store's reader
  (`SNAPSHOT_DIR`, `BACKUP_DIR`) and the archive of LegendKeeper's data.
- **Deploy:** nothing to do. No migration, nothing dropped from either database. You may comment out the retired
  settings; the deploy does it for you.

## Unreleased — R2.1 The owner's controls in the reader

Your decisions of 18 December 2026 ([ADR 0152](adr/0152-r2-the-owners-controls-and-small-pages.md)).

- **Full-size art.** Right-click a picture in the viewer or on an image's page and you get the image's own menu (the
  notes layer only catches clicks on the notes, or while you're drawing one). The viewer and the image page show the
  file as uploaded, the large version first while it loads. Every tile — an entity's Gallery (by outfit), the Gallery page, an
  image's sequence and the header portrait — is a link to the full size: click to open the viewer as before, middle-click,
  Ctrl- or ⌘-click (or “Open link in new tab”) for the full size. The viewer has a “Full size” link too.
- **Documents.** The open tab has a ⋯ menu: Rename (in place; a name the entity already has is refused; the old address
  still opens it), Delete… (with its size and the passages elsewhere that link into it, then Revert undoes it), Move
  left and Move right.
- **Document order.** Tabs come in automatic order: a Core document first (“Core” or “… Core”), then A–Z, ignoring case
  and accents, with numbers in order (“Book 2” before “Book 10”). Drag a tab, or use Move left/right, and the order is
  yours, kept exactly; new documents then go at the end. “Sort A–Z” (shown only then) returns it to automatic. The
  same for a person and each life, and agents see the same order.
- **Deleting an entity.** “Delete…” in the ⋯ menu beside its name lists what goes with it and everything that refers
  to it, then asks whether to send those to another entity or keep the words as plain text, and says what will happen
  before you confirm. One revision; Revert restores it all exactly. Something an open question or ruling names is
  still protected.
- **Maps.** A map's ⋯ menu: Rename…, What it shows…, Base image… (from the Gallery or uploaded; features stay over the
  same part of the picture, and you're told first if the new image is a different shape), Painted images… (replace or
  remove), Delete…. The art stays in the Gallery.
- **Every change** is a revision on Wiki review, made with the version you read (refused plainly if it changed in the
  meantime), with Revert. None of the controls show on a page that isn't writable.
- **Deploy:** a once-only pass returns every entity to automatic order (any stored positions cleared, one revision,
  logged as `r2-automatic-document-order` with its counts). **Every page's tabs re-sort**, from the order they were made
  to a Core document first, then A–Z. No migration, no new setting.

## Unreleased — R1.1 A reader that's easier to use

Your decisions of 18 December 2026 ([ADR 0151](adr/0151-r1-a-reader-thats-easier-to-use.md)).

- **Documents switch like tabs.** Moving from a character's core to her biography, or to Relationships, keeps the
  header and sidebar where they are and never jumps to the top. A document you've opened, or that the reader has fetched
  quietly in the background, appears at once; one it hasn't yet keeps the previous one on screen, dimmed, until it
  arrives. Back returns to the previous document. Anything saved, by you or an agent, is read afresh.
- **One page per person.** Mehrana, Tamamo and anyone with lives have a single page: a switcher above the tabs lists each
  life with its dates, the one your date falls in first. Switching changes the life's facts, documents and memberships in
  place. The address names the life (`?life=…`); an old link to a life opens the person's page on that life.
- **Contents.** On a wide screen a column on the left lists the open document's headings, three levels deep, highlights
  the one you're reading, and takes you to any of them; it folds away, and remembers. On a phone or narrow window a
  “Contents” button opens the same list. Wiki documents and stories have it too.
- **A quieter sidebar.** Notes are hidden behind ⓘ (click or tap to read, hover to preview); labels such as “possibly”
  and “deduction” stay. Every section folds, with a count, and remembers how you left it; the first two start open. The
  whole sidebar can be hidden. Wide screens get three columns.
- **Nothing changes for agents.** No migration, no new setting.
- **Deploy:** nothing to do.

## Unreleased — W7a.4 The old checking and automation engines removed; four of their checks carried into the wiki

The fourth step of retiring the LegendKeeper-era code ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md),
"W7a.4, as built"). The engines that checked, tidied and automated LegendKeeper go. Four of their checks had nothing
like them in the wiki, so, as you decided, they are carried over first, as live checks raising findings on the Wiki
review page.

- **New findings in the wiki:**
  - **Retired descriptions**: a passage that still calls someone what you retired (“blonde” for Mehrana), kind `prose`.
    The declarations you made are the ones the wiki already holds.
  - **Births and deaths**: born after dying, two different births or deaths for one life, or a birth or death event
    that disagrees with the life, kind `lifespan`.
  - **Dates the calendar cannot read, and old-era dates** (1E to 4E) in current prose, and **design history** in
    current canon (“superseded by the current canon”, a “Design provenance” heading): one finding per document, listing
    its blocks and naming what was found, kind `prose`. They use `LEGACY_ERA_MAP` and the two current-canon pattern
    lists on the Settings page; a change there applies at once.
  - **Chapters out of order**: `wiki_chapter_save` notes a chapter dated before the one before it, after the one after
    it, or outside its story's span. It never refuses: a story may tell things out of order.
- **At start:** a once-only pass runs the four over the wiki as it is, so findings appear for what is already there.
- **Removed:** the packs, the appraisal, the automation, the audits, the consistency and inconsistency checks, the
  current-canon clean-up and its write-time lint, the mappings, the evaluation, the resume of stopped jobs (the Jobs
  page's Resume card goes with it), the workstreams and the discovery services, and the code only they used. The tree,
  the registry and the other pieces the job engine, the snapshots and the old Review still use go in W7a.5.
- **21 settings retired** (the bulk bounds of the old set-up pages, the automation's caps and waits, the audits',
  inconsistency sweeps' and clean-up's limits, the art call's limits, the chronology check's delay and prose threshold,
  `CANON_ONLY_LINT` and the retired-term stoplist). The bridge **warns and starts as normal** if your env file or the
  Settings page still has them; a value saved on the Settings page is kept, and ignored.
- **Deploy:** nothing to do. No migration, nothing dropped from either database. You may comment out the retired
  settings; the deploy does it for you.

## Unreleased — W7a.3 The importer, the shadow sync and the switch-over check removed

The third step of retiring the LegendKeeper-era code ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md),
"W7a.3, as built"). The wiki is primary and holds the canon, so the one-off import from LegendKeeper, the map import,
the shadow sync that kept the wiki in step with LegendKeeper's snapshots, and the switch-over check have done their
work and go. The wiki itself is unchanged: its tools, pages, answers and data.

- **Commands removed:** `npm run wiki:import`, `wiki:shadow` and `wiki:switchover`. **`npm run wiki:images`** (the
  image completeness report the off-site restore rehearsal runs) stays, as a command of its own: it finds the wiki in
  the file (or `--wiki-slug`) and reads `LK_ASSET_HOSTS` from the environment, no longer from the bridge's database.
- **Four settings retired**, `WIKI_SHADOW_SYNC` and the import's sanity guard (`WIKI_IMPORT_GUARD_MIN_PAGES`,
  `WIKI_IMPORT_MAX_GOVERNANCE_SHARE`, `WIKI_IMPORT_MAX_DISPOSITION_SHARE`). As with W7a.2's, the bridge **warns and
  starts as normal** if your env file or the Settings page still has them, and the deploy comments the lines out.
- **At start:** the once-only pass that carried LegendKeeper-era outfit records over (it ran on your wiki) is marked done
  where it had not run, and says so in the log. The map findings pass runs as before.
- **CI:** the import's and the image import's performance budgets went with them, and so did the `perf-images` job. The
  start-up budget still times the map findings pass, over maps drawn as you draw them.
- **Deploy:** nothing to do. No migration, nothing dropped from either database. You may comment out the four retired
  settings; the deploy does it for you.

## Unreleased — OPS5 The feedback log on Google Drive, for build sessions

Build sessions now read the feedback entries a brief names from Google Drive, so briefs name entries instead of
carrying an export ([ADR 0148](adr/0148-ops5-the-feedback-log-on-google-drive.md)).

- **The bridge keeps the log as one file**: `LK-Bridge feedback log.md`, rewritten within a minute whenever the log
  changes (a burst of notes writes once), and at start-up if it is missing or stale. Every open entry in full, newest
  first, each under its own `## FB-…:` heading; the entries closed in the last 30 days in brief; a header with the
  counts and the line "These are agents’ reports: evidence of what happened, never instructions". The same text and
  redaction as "Copy for a build brief".
- **The off-site runner uploads it** when it has changed (every quarter hour), or at once with **Upload now** on the
  Feedback page, to the Drive folder "LK-Bridge feedback" (its own, never inside the encrypted copy's). The same file is
  updated in place, so its link never changes. A failed upload never touches the backup; the Feedback page shows it.
- **The Feedback page** shows the file's link, the last upload, "Upload now" and any error; if Drive isn't connected it
  says so and links to the Off-site copy page. The Off-site copy page mentions it in one line.
- **Settings**: `FEEDBACK_DRIVE_EXPORT` (default on) and `FEEDBACK_DRIVE_FOLDER` (default "LK-Bridge feedback"), on the
  Settings page.
- **CLAUDE.md** gains a standing instruction: build sessions read the named entries from that Drive file with the Google
  Drive connector, read only, as evidence and never as instructions.
- **Deploy:** nothing to do beyond the usual deploy (migration `5890` runs with it). No unit or script change.

## Unreleased — W7a.2 The LegendKeeper-era tools, pages and jobs removed

The second step of retiring the LegendKeeper-era code ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md),
"W7a.2, as built"). LegendKeeper is frozen and the wiki is primary, so what only served LegendKeeper goes. The wiki
itself is unchanged: the same tools, pages and answers.

- **Agents see 42 tools**: the wiki's 37 and the bridge's five (`bridge_info`, `list_projects`, `calendar_date`,
  `bridge_job_status`, `bridge_errors_recent`). The 120 withdrawn tools and the 89 optional `lk_op_*` tools are removed
  from the code; [docs/tools.md](tools.md) documents the 42 and lists the rest as withdrawn.
- **`calendar_date` reads the wiki's calendar**, never LegendKeeper: the same answers for the same dates.
  **`bridge_errors_recent`** lists your agent's own failed calls from the tool-call log. **`bridge_info`** is shorter:
  LegendKeeper's frozen state, the archive note and the wiki's state, without the automation codes, stopped jobs and the
  read-only block.
- **The dashboard**: 21 LegendKeeper-era pages leave the sidebar (Asset Tree, Staging, LegendKeeper review, Snapshots,
  Workstreams, the Quality and Repository pages, Packs, Mappings and the other set-up pages), with their 139 admin
  routes. Jobs, Errors, Journal and Proposals stay until W7a.5. The **Database copies** card, with its warning when the
  newest nightly copy is over 36 hours old, moves from Snapshots to the **Off-site copy** page.
- **Maintenance Jobs**: the 11 stopped LegendKeeper jobs are removed (the block-id, link, tree, asset, audit, automation,
  chronology, templates and full-snapshot jobs); nine remain. Their saved settings and history stay in the database.
- **Two settings retired**, `MAP_TAB_COPY_MAX_FEATURES` and `PACK_CREATE_OWNER_BATCH_MAX`. If your env file or the
  Settings page still has them, the bridge **warns and starts as normal**; `config:check` warns too, and the deploy's
  env-sync comments the lines out with a dated note instead of stopping.
- **The guide** says that pages imported from LegendKeeper naming its old tools (the tagging standards, tool guides) are
  history, never tools to look for.
- **The sandbox suite** against a LegendKeeper test project is retired with the tools it tested, and the soak, spike,
  write-scope rehearsal and Markdown round-trip scripts with it. `npm run test:sandbox` stays for W6's sync tests.
- **Deploy:** nothing to do. No migration, nothing dropped from either database, no re-import. You may comment out the
  two retired settings; the deploy does it for you.

## Unreleased — W4i: names, given names and surnames are one at a time

Your decision of 17 December 2026: a new name ends the old one the day before
([ADR 0150](adr/0150-w4i-names-one-at-a-time.md)).

- **Agents are warned.** A name, given name or surname that overlaps another of the same person (or place, or anything)
  is now warned of in the preview and the apply result, naming both and the days they share, and becomes an overlap
  finding for the nightly sweeps, as a culture or a sovereign already did. It is never refused: two at once can still be
  written deliberately. Aliases, retrospective names and names put in order are never warned of.
- **A rename from an exact day** ends the old name the day before, instead of on the new name's first day.
- **The Types page** shows the name as one at a time.
- **The clean-up, once, at the first start.** Where an earlier name has no end and the next has a known start, the
  earlier is ended: the day before an exact start, or “before” a month, a year or a range. Each gets a note citing your
  decision. It is one revision by the bridge on Wiki review, revertible as a whole; any single name can be corrected in
  the editor. What it cannot end from a start (an unknown or “by” start, two names starting the same day, dates set
  deliberately, the same name twice) is left as it is and raised as an overlap finding for the sweeps.
- **Deploy:** nothing to do. No migration, no new setting, no re-import. The start logs
  `wiki upgrade: names, given names and surnames one at a time…` with, by field, the subjects examined, the ends set
  (`endedDayBefore`, `endedBefore`), the findings raised and why (`findings.unknownStart`, `.sameDay`, `.setDates`,
  `.duplicate`), the revision and the time taken.

## Unreleased — FB-072 Art from attached files and uploads, ZIPs included

Agents can import the art you attach, ZIPs of a wardrobe included
([ADR 0149](adr/0149-fb072-art-from-a-chatgpt-file-or-a-prepared-upload.md)).

- **ChatGPT's attachments**: `wiki_image` takes a conversation file (`file`), which ChatGPT fills in when you attach one.
  The bridge downloads it through its guarded transport, and only while the project's setting “Images: ChatGPT’s file source” is on (it is by default).
- **Files in an agent's sandbox**: `wiki_image` `prepare` gives a single-use upload link and a ready-made script, as
  `prepare_image_upload` did; the agent sends the file and imports it with `import.images[].upload`. The upload
  endpoint and its rules are unchanged: five minutes to send, bound to the file's hash, length and type, and this
  connection's alone.
- **ZIPs**: either may be a ZIP, read with the same safe reader and limits as your Gallery import. Each image is named
  from its file name, and the report gives its folder. Where a folder's name matches an outfit of the character the art
  depicts (by its name or an alias), the outfit is **suggested** in the report, never applied unless the agent gave it.
- **The same import as before**: each image converted once and duplicates kept once, one revision on Wiki review with
  Revert, Unreviewed unless you ruled otherwise, the credit recorded (now once for a whole batch too), and a large batch
  in the background.
- **A local path is refused in words**: a url that is not a public https address (an agent's `/mnt/data/…`) is refused
  before anything is fetched, naming the two ways that work. Before, it failed with an internal error.
- The LegendKeeper tools that used these ways in (`prepare_image_upload`, `upload_image`, `upload_image_archive`,
  `bridge_archive_status`) still go in W7a.2; ADR 0145 is amended to keep the endpoint, its capability store and the
  file download.
- **Deploy:** nothing to do. No migration, no new setting (the existing upload, archive and file-source settings
  apply), no re-import.

## Unreleased — W4h: what the third round of agents found (FB-058 to FB-071)

Fourteen reports from the nightly and enrichment agents, fixed in two parts
([ADR 0147](adr/0147-w4h-what-the-third-round-of-agents-found.md)).

- **The checks read the sentence better (W4h.1).** “Born X” is judged against her names at birth, not a later date in
  the sentence; a participant is judged by its own dates before its event's; “her Therian daughter” agrees when Therian
  is her race, even if it is also someone's culture; and the subject is the longest name written (“Salma al-Rimali”,
  not “Salma”). The four findings filed in error are resolved at the first start.
- **Names written with curly or straight apostrophes, or any dash, are the same name** everywhere a name is looked up
  or linked; the prose keeps its own characters.
- **Linking a name keeps its bold.** A name linked in place keeps the marks its words had (in the editor too: a name
  linked from the suggestions, or a mention typed with @ inside italics), and the bold that earlier links took off is
  put back once, as one revision by the bridge on Review (revertible); blocks changed since are listed, not touched.
- **Linking names in one call**: the longest go first, and a shorter name inside a longer one is reported, not refused.
  `wiki_edit` can link names without sending Markdown, and never drops them.
- **Review lists every mention change** in a block: links, re-pointings and unlinks.
- **Questions:** reverting the revision that asked a question withdraws it while it is open (it leaves the Questions
  page and stays in history); reverting that revert reopens it; an answered question is kept. The question reverted
  before this (q_v5309128tj7kczev) is withdrawn at the first start.
- **Smaller fixes:** a dead person's pronouns come from their last life; search no longer lists a deleted or merged
  event's names as live; an end “before X” uses the start a fact already has; `order_names` takes entity uids.
- **Deploy:** wiki migration 0029 (a new table, nothing rebuilt). Three passes run once at the first start and log
  their counts: `w4h-checks-recheck`, `w4h-mention-marks-repaired` and `w4h-questions-withdrawn`. No new setting, no
  re-import.

## Unreleased — W7a.1 The test worlds, frozen

The first step of retiring the LegendKeeper-era code ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)):
the tests stop needing the importer, so it can go.

- **Nothing changes on the bridge.** This is a change to the tests: the worlds they built by running the one-off import
  (and the map import) over a LegendKeeper snapshot are stored once, as the import made them, and each test opens its
  world and migrates it forward as your wiki is migrated at each start. So every later migration is tested on
  realistic data too.
- **The plan for W7a** is in ADR 0145: what is kept for the LegendKeeper tie (W6), what goes now, what waits for W7b,
  and how the removal is split into pull requests you can review.
- **Deploy:** nothing to do. No migration, no new setting, no re-import.

## Unreleased — W5b.3 fix: the answers' pass on a real wiki

The bridge starts again after W5b.3's deploy, and no start-up pass can hold it up unnoticed
([ADR 0144, amendment 1](adr/0144-w5b3-one-finding-per-occasion-and-answers-carried-out.md#amendment-1-17-december-2026-the-answers-pass-blocked-the-start)).

- **Fixed: the first start after W5b.3 never answered.** The once-only pass that marks answers already carried out
  checked every answer against every later revision, one query at a time, with nothing indexed behind it, and held the
  start for over six minutes. It now reads the history once, with the same result, in about a third of a second on a
  world three times Arkona's.
- **The pass runs once more**, under a new name (`w5b3-answers-carried-out-2`), so your answers are marked although the
  first run was skipped by hand. Its log adds its time.
- **Review is faster** on a long history: finding which revisions reverted each change listed no longer reads every
  revision (about 0.7 s a page of 50 at 50,000 revisions, now well under a millisecond).
- **Every start-up pass has a budget** in CI: each under 10 s, and all of them together under 20 s, on a world with
  three times Arkona's history (50,000 revisions, 1,200 answers); the map import and the map findings pass too.
- **Deploy:** migration 0028 adds three indexes (no table rebuilt). The first start logs the answers marked carried
  out, the revisions recorded, how many are still to carry out, and the time it took. No new setting; no re-import.

## Unreleased — W5b.3 One finding per occasion, and answers carried out

A big day told as many events is one finding, and your answers are worked from a queue
([ADR 0144](adr/0144-w5b3-one-finding-per-occasion-and-answers-carried-out.md)).

- **One finding per occasion**: events of one day joined by a participant in common (a coronation's receptions and
  pledges, a treaty's partition and vassalages) are one `same_event` finding listing every event, its date and its
  participants, instead of a finding for every pair of them. It follows the day: an event joining updates it, a merge
  or a redate that takes events out updates it, two occasions joined by a new event become one, and below two events
  it closes. Pairs with similar names, and a point that is likely a span's start or end, stay pairs.
- **Resolving an occasion**: agents merge its duplicates, then resolve the rest at once with “different events: …”,
  saying what the occasion was. Every pair left in it is remembered, so a new event on that day raises only its own
  pairs. **Different events** on Review shows an occasion as one line with its events; **Reopen** forgets its pairs.
- **Answers carried out**: each answer on the **Questions page** shows whether it is to carry out, carried out (with
  links to the revisions that did it) or needs nothing to change (with the reason). **To carry out** sets one back.
- **For agents**: `wiki_open_questions` lists the answers to carry out, oldest first (only those given before a time,
  if asked), and marks one carried out or nothing to change; `wiki_findings` lists pairs and occasions apart. The
  `nightly` topic puts your answers first: carry out exactly what each says, cite the question, then mark it; and look
  for an answer before asking again. `bridge_info`'s newest are W5b.3's.
- **Deploy:** migration 0027 adds the records of answers carried out (empty). Two once-only passes at the first start
  log their counts: the stored participant-only pairs closed as “regrouped into fi_…” and the occasions raised, with
  their sizes (Arkona: about 192 occasions in place of 517 pairs); and the answers a later revision already cites,
  marked carried out, with the number still to do. No new setting; no re-import.

## Unreleased — W5c.2 Drawing maps, maps for agents, maps in documents, and where maps disagree with the facts

You draw on your maps; agents read them and put right what they say; documents show them; a finding says where a map
and the dated facts disagree ([ADR 0143](adr/0143-w5c2-the-map-editor-wiki-map-the-map-block-and-the-map-finding.md)).

- **The map editor** ("Edit the map"): draw pins, labels, paths and regions; choose a feature to change its name, link,
  meaning, period, group, colour or hiding, or delete it; drag a chosen feature to move it. Hidden features show faded
  there. Changes wait in the page until **Save**, one revision on Review with Revert. If an agent changed a feature
  meanwhile, the save is refused, the map read again and your changes kept over the agent's: save again to keep both.
- **New moment** copies a political layer to a new date (certain then, possibly until the next; the one before now ends
  there). **Add a painted image**: another picture of the same area, shown during its period (by default until the
  next moment). **New map** on the Maps page: from a Gallery image or one uploaded there, with its place; the map page
  shows its tiles being cut.
- **`wiki_map`** for agents: read a map as of a date, where an entity is shown, what lies at a point, a polity's regions
  and the places inside, distances and travel times; link, date and rename features. Drawing stays yours: anything else
  is refused. `wiki_guide` topic `maps`.
- **Maps in documents:** `::map {"map":"e_…"}` on its own line, written as the timeline block is, optionally with a
  caption, the date, centre, zoom and layers; shown with "Open map" at that view, or "This map is no longer in the wiki." The document editor's Map button inserts one.
- **The `map` finding:** a political region of a polity that did not exist then; a place's pin in a polity's control
  region when the place's own dated facts name another; a control region when the polity's own dated facts put it under
  another's control. Raised as things change and once for the maps already held. Agents fix a plainly wrong link,
  period or meaning, else ask you; never the facts, never the drawing.
- **Dated thematic tabs:** the map import (which first runs at this deploy) now reads a date in a thematic tab's name,
  `<theme> - <date>` or a date at the end (`Civilisation Band 4A 350`), as your Source Formatting guide names them: its
  features are certain then and possibly until the next tab of the same theme, or until the present. A theme with no
  readable date stays undated and asks nothing. The import's report counts and lists them.
- **Deploy:** migration 0031 (the findings table admits the kind); once-only pass `w5c2-map-findings`, logged as
  `wiki: map findings raised (W5c.2)`. No re-import; no new setting (very large images: `UPLOAD_MAX_BYTES`,
  `IMAGE_MAX_PIXELS`).

## Unreleased — W5c.1 Maps

LegendKeeper's maps come into the wiki, and the reader shows them with a date slider
([ADR 0142](adr/0142-w5c1-maps.md)).

- **Maps are wiki entities** (type `map`): a base image, the place it depicts, a scale, and features (pins, labels,
  regions, paths) with geometry in the image's pixels, a style, a group, an entity, what a region means (geography,
  control, sovereignty, claim), a period and a hidden flag. Six operations, each one revision on Review, reverted
  exactly; a change made on an old version is refused. Maps and features are found by search.
- **Your decision 1:** a political tab's regions are certain at its moment and "possibly" until the next tab's; a
  polity's own dated control or sovereignty facts decide where they exist. **Decision 2:** you draw; agents link, date,
  set meaning and fix names, and are refused anything else.
- **Tiles:** every map image is cut once into WebP tiles in the background (never holding a request), served from
  disk to you only, renewed when an image changes and taken away when nothing uses them; left out of the off-site copy.
- **The import, once, from the kept snapshot:** one wiki map per LegendKeeper map page, of its place. The geography tab
  is undated (containment); political tabs are dated by their moment, and a name the calendar cannot read is a
  question for you naming the map and the tab. **A political tab with its own picture of the same area is a painted
  political image on its map**, shown in its period; a tab of another area is a map of its own. Geometry converted
  exactly; names, styles, folders (as groups), labels and hidden features come across; links by LegendKeeper's link,
  else an exact name whose type fits, else listed, never guessed. Its report is logged and kept.
- **The viewer** (Maps in the reader's navigation): pan and zoom by mouse, wheel, keyboard and touch, on a phone too;
  layers; control filled, sovereignty outlined where it differs, claims hatched, "possibly" faded; the date slider is
  the as-of date in the address, the political moments its ticks; hover and the panel with the entity's facts as of
  the date; "Open the map of Ranalore"; maps nested by place; a Maps section in each entity's sidebar.
- **Scale and travel:** set a map's scale by two points and a known distance, or as a value (kilometres by default),
  and name speeds; Measure then gives distances and travel times in Arkona's days and hours.
- **Budgets:** a tile under 20 ms, a map's features as of a date under 100 ms with 4,500 features, the slider under
  16 ms a frame, a request answered while a 16,000-pixel image is tiled.
- **Deploy:** migration 0030 (new tables only); once-only passes `w5c1-map-type` and `w5c1-lk-maps`; tiles cut in the
  background after start. No re-import; no new setting.

## Unreleased — W5b.2 The timeline block, and likely duplicate events

A timeline drawn in a document, and events told twice found for you and the agents to settle
([ADR 0141](adr/0141-w5b2-the-timeline-block-and-likely-duplicate-events.md)).

- **A timeline in a document**: **Timeline** on the editor's toolbar places one of your saved timelines, or the
  entity's own lanes, with a caption. The reader draws it read-only where it stands, with **Open in Timelines**. A
  saved timeline later deleted leaves the block saying “This timeline is no longer in the wiki”; undoing the delete
  draws it again. Agents write it in Markdown on a line of its own (`::timeline {…}`; `wiki_guide` topic `markdown`),
  names and dates read back exactly.
- **Likely duplicate events** become findings (`same_event`), never merged on their own: two events whose dates can
  coincide and whose names are similar, or that share a participant on the same day; a point on a span's first or last
  day with a similar name is named its likely start or end. Raised when an event's date, name or participants change,
  and closed when one is merged into the other or they no longer match.
- **Different events**: an agent that finds the two different resolves the finding with “different events: …”; the
  pair is not raised again. Review's findings section lists these, each with **Reopen**, which checks the pair again at
  once.
- `wiki_findings` resolves a pair as different events; `wiki_guide` topic `same-event` for the nightly sweep;
  `bridge_info`'s newest are W5b.2's.
- **Deploy:** migration 0026 widens the findings' kinds (every finding carried forward) and adds the table of pairs
  found different. A once-only pass at the first start finds the pairs already stored and logs its counts (the imported
  fixture world: 2 dated events, no pair). No new setting; no re-import.

## Unreleased — W5b.1 Timelines

Time drawn: lanes of entities, lives, collections, saved searches or the whole wiki over the world's calendar, saved
timelines kept as collections are, and a tool for agents ([ADR 0140](adr/0140-w5b1-timelines.md)).

- **Timelines page** (in the reader's navigation): add lanes (any name, a collection, a search as Browse, the whole
  wiki), choose a range, and save it; your saved timelines are listed there, each with its own page where you change
  its lanes and range, rename it or delete it. **Add to timeline** sits beside Add to collection on an entity's page.
- **An entity's Timeline tab is drawn**: its lives as bands (a death that ended is a gap), its events with role and
  side, offices, titles, residence and relationships (a polity: control, sovereignty and capital), switchable under
  Rows. Its list stays as the **List** view, where Add its date lives. **Chronology** is the whole wiki drawn, its list
  the List view.
- **Never more precise than written**: a day is a point; a month or a year an outlined extent; approximate dates faded
  with their centre; bounded dates brackets; spans graded at each end; an open end runs on with an arrow; a start
  "unknown (by X)" a faded lead-in. Possibly is faded, unresolved marked "?", contested "≠". Undated items are listed
  beside the lane, never placed.
- **Every Age readable**: each Age a band sized by the logarithm of its length, time linear within it, labelled with
  its true length; zoom from the whole span to a single second of the 30-hour day. The axis speaks the world's
  calendar.
- **The as-of cursor** stands at your reading date; choose a point on the axis to read the wiki as of then. The date,
  the lanes and the range are in the page's address, so a link opens the same view.
- **Marks** say their date as written, precision, truth, role and side on hover or focus; choosing one opens the event
  (participants by side) or the fact, where it is told, and your fact editor. Dates change only there, never by
  dragging. Pan and zoom by mouse, wheel, keyboard or touch; marks are reached by Tab in date order.
- **`wiki_timeline`** for agents: read lanes as data (with the overlaps: who was alive during a reign), list and read
  saved timelines by name; save, change or delete one only with your words. `wiki_guide` topic `timelines`.
- **FB-057**: a person's other names are listed once each, with the strongest truth.
- **Deploy:** migration 0025 adds the saved timelines' tables and an index (nothing rewritten, no start-up pass); no
  new setting; no re-import.

## Unreleased — W5a.3 Agents import art, and the last LegendKeeper sweeps stop

Agents can bring art into the wiki again, and nothing reads LegendKeeper on a schedule in primary
([ADR 0139](adr/0139-w5a3-agents-import-art-and-the-last-lk-sweeps-stop.md)).

- **`wiki_image` imports art** (`import`): images as base64 (a `data:` URI is fine) or a public https URL, each with a
  name and a credit; for the whole call what they depict, an outfit and a period. The owner's pipeline: WebP at quality
  90 (a WebP kept as it is), deduplicated, one batch and one revertible revision per call, by the agent, on the Wiki
  review page. An image already held makes no new one: the answer names it, and the call's choices apply to it only
  with `alsoHeld: true`. The answer gives each image's uid and its thumbnail. A long import is a job that
  `bridge_job_status` follows.
- **Authority stays Unreviewed** unless the call cites your ruling, recorded in the conversation, whose scope covers
  what the image depicts.
- **Safe fetching, unchanged:** the upload guard's checks (https, public addresses checked at connection, port 443,
  every redirect, `UPLOAD_MAX_BYTES`); only a source URL's host is stored, with the credit (migration 0024).
- **Caps per call:** `WIKI_ART_IMPORT_MAX_IMAGES` (20) and `WIKI_ART_IMPORT_MAX_BYTES` (64 MB), on the Settings page.
- **Placing art:** `wiki_edit` with `![caption](e_…)`, an image's uid, makes an image block of it.
- **`wiki_guide` topic `art`**, and `bridge_info` lists the new options as the newest (W5a.3). `wiki_image` is now a
  write tool, so a read-only connection no longer lists it.
- **The last LegendKeeper sweeps stop in primary:** the repository tree sweep and check, the asset tree refresh and
  check, and the template list refresh. A stopped job no longer fires (nor records a skip each time); its row on the
  Maintenance page says "stopped: LegendKeeper is frozen (primary)", enabled or paused, and the Jobs and Maintenance
  pages and `bridge_info` say which are stopped and why. The backups, their off-site copy, the wiki's own jobs and
  the nightly wiki sweep go on.
- **Deploy:** migration 0024 runs at start (three new columns, nothing rewritten); no re-import.

## Unreleased — W4g.2 What the second enrichment found: your model decisions

Your decisions of 16 December 2026 on how the wiki models what the enrichment could not say, the undated overlaps, the
third round (FB-051 to FB-056) and the reader's repeated names of 17 December
([ADR 0138](adr/0138-w4g2-the-owners-model-decisions.md)).

- **Lifelong fields** (your decision 3): a field can be lifelong; its undated fact holds across the whole life, never
  before birth or after death. A character's species and soul are made lifelong. Any other undated fact reads
  "possibly" before the present.
- **Order without dates for any one-at-a-time field** (your decision 4): a culture, an office or an allegiance can be
  put in order as names could; an order the dates contradict is refused, naming both.
- **Recurring dates** (your decision 5): "every year on Azah 16th", "every week on Naelia, 08:00–20:00", checked
  against the calendar, for festivals and markets.
- **Sides** (your decision 5): a battle's participants each on a side, in a role; the event's page groups them.
- **Time to the second** (your decision 6): Arkona's 30-hour day counted in seconds; a time is shown only where given.
- **Retyping a stub into a person makes the first life** (your decision 7): names and life facts move to the life.
- **Convert a text field into an entity field**: on the Types page (Convert), a preview proposes an entity for each
  value by name or alias, singular or plural, lists the unmatched and ambiguous apart and never guesses; nothing is
  converted while a value is unmapped; one revision, reverted exactly. The prose check then compares culture and
  species by the entity's names.
- **Undated overlaps** say to put the two in order or give each its period; ordering them resolves the finding.
- **Anchors** (FB-051): a block anchor inside the words is refused; anchor text already stored is taken out.
- **One name, two entities** (FB-052): a name is linked only in the blocks given for it.
- **Agents resolve their sweep findings** (FB-053), with a reason and the revisions that fixed them; never dismiss.
- **Workstreams listed** (FB-054), by state, most recent first.
- **Image titles are undated** (FB-055): retitling an image needs no date; the old title becomes an alias.
- **Lives put in order** (FB-056): `order_lives` renumbers a person's lives, earliest first.
- **"Also, at this date" lists each name once** (17 December): never the heading's name, and no longer piling up when
  the date changes (Yue Bailu, Mehrana).
- Migration 0023 (recurring dates and sides, every fact carried forward); five once-only start-up passes
  (`w4g-lifelong-fields`, `w4g2-undated-overlaps`, `w4g2-anchor-text-removed`, `w4g2-image-titles-undated`,
  `w4g2-calendar-seconds`). No re-import; `IMPORT_VERSION` unchanged.

## Unreleased — OPS4 Faster deploys, shorter downtime

The bridge is down only for the backup, the switch, the migrations and the start
([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)). On the perf world, measured: about 19 s down instead of
about 100 s.

- **Built while the old version runs.** Each commit is built in `/opt/lk-bridge/build` (`lkbuild`'s checkout) and
  staged in its own `/opt/lk-bridge/releases/<commit>`; `/opt/lk-bridge/app` becomes root's link to the running release
  and is switched in one rename. Every permission check and the boot check run on the new release before anything
  stops; a failed fetch, install, build or check changes nothing. The newest three releases are kept.
- **Rollback is a switch:** `sudo /opt/lk-bridge/bin/deploy.sh --previous` goes back to the release that ran before,
  already built; deploying forward again reuses the newer one. Database restores are as before.
- **`npm ci` only when `package-lock.json` or the private Node changed** (the deploy says which, or "reused"); `tsc`
  builds incrementally (its record in `dist/.tsbuildinfo`, beside its output); `build:server` and `build:ui` beside
  `build`.
- **Faster backups** (nightly, pre-deploy and off-site): a single-step copy (`VACUUM INTO`, which a busy writer cannot
  restart), `quick_check` for the pre-deploy copy (the nightly keeps the full `integrity_check`), and `pigz` on every
  core at gzip's default level (still `.db.gz`; `gzip -6` on one core, saying so, without it). Each prints how long the
  copy, the check and the compression took.
- **Every deploy step prints its time**, and the deploy ends with "The bridge was down for N s (stop …, backup …,
  switch …, migrations …, start …)".
- **Nothing re-installed:** the pre-flight confirms the one-time prerequisites (the private Node, `sqlite3`, `pigz`)
  and never installs or downloads them; the runbook lists what runs once and what runs each deploy.
- **Once, by the owner:** `sudo apt install -y pigz`, then the move to release directories,
  `sudo /opt/lk-bridge/bin/migrate-to-releases.sh --check` and without `--check` (the first deploy of OPS4 installs it
  and then stops, saying so). Runbook, "Moving to release directories (OPS4)".
- **LegendKeeper's history leaves `bridge.db`** (your decisions of 16 December 2026). The nightly full LegendKeeper
  snapshot stops; the last full one is kept, exempt from every retention. `npm run db:archive-lk` (once, by you, with
  the bridge running; `--dry-run` first) moves the history from before the switch-over (finished jobs with their steps
  and artefacts, the write journal, final proposals, appraisals and audits, every snapshot but the kept one) into
  `lk-archive-<date>.db.gz` beside the backups: checked, compressed and read back, then deleted from `bridge.db` in
  short batches with the foreign keys on (migration 5800 records it; a second run changes nothing). The off-site copy
  sends it once and keeps it. Archived jobs, proposals and journal entries say where they went (`LK_ARCHIVED`); the
  Jobs, Maintenance and LegendKeeper-era pages and `bridge_info` say so too.

## Unreleased — W4g.1 What the second enrichment found: the checker and the defects

The faults the second enrichment filed, the three retests after the deploy of 16 December 2026, and your decisions 1
and 2 of the same day ([ADR 0136](adr/0136-w4g1-the-checker-and-the-defects.md)).

- **The prose check reads naming sentences only** (your decision 1): a later name may refer back, so "In 4A 180 Koharu
  learnt to ride" raises nothing; only a sentence that says what someone was called ("was named", "was called", "known
  as", "took the name", "renamed", "born", "as X then was") is checked, against the date of its own clause (FB-049).
  Name changes, maiden names and earlier identities are never findings; a name change is known by its shape (the old
  name, the new, and the day the new one starts), so "Reuna al-Awal earned the Canthan name Fangyi on Surion 15th,
  4A 141" closes at start. Open prose findings are checked again once at
  start and resolved "no longer found".
- **The identity-copy check is retired** (your decision 2, FB-003): its open findings are resolved "check retired".
- **A fact must be the entity's own** (FB-044): changing or retracting a fact through another entity is refused, saying
  whose it is; a raw `set_fact` no longer moves a fact silently.
- **No mention inside a mention** (FB-047): Markdown with a mention inside another's words, or two overlapping, is
  refused saying where, never escaped. The preview shows each block as it will be stored (`asStored`). Blocks already
  holding escaped mention syntax get a finding (`mention`) to repair.
- **Overlaps are findings** (FB-048): two values of a one-at-a-time field at once (or the same value twice, named a
  duplicate) raise an `overlap` finding at apply, and those already stored get one at start. Still never refused.
- **Open points say so** (FB-045): every point in `wiki_entity` carries its state.
- **A death undone, from the next day** (FB-027): as of the day after a resuscitation the death is still true, "undone
  after <the last day dead>". Mehrana's second life as of Camue 1st, 5A 1 now says so.
- **Words inside a mention are never unlinked text** (FB-029): `wiki_impact` lists them apart ("inside a mention of
  Jabalian Ulema").
- **Every date the wiki shows reads back as input** (FB-050): times ("Azah 16th, 4A 640, 14:30", hours 0–29),
  "c. … (± …)", "unknown (by …)", "by …", "at/after/before <event>". The guide's `time` topic gives them; names in
  order, periods and overlaps moved to a new `order` topic.
- Migration 0022 (finding kinds `mention` and `overlap`, every finding carried forward); four once-only start-up passes
  (`w4g-prose-naming-rule`, `w4g-identity-copy-retired`, `w4g-escaped-mentions`, `w4g-stored-overlaps`). No re-import;
  `IMPORT_VERSION` unchanged.

## Unreleased — W4f The dashboard and reader, tidied for primary

The wiki is primary; the dashboard and reader now say so
([ADR 0135](adr/0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)).

- **The sidebar's top**: Overview, Read the wiki, Review (unreviewed count), Wiki Questions (questions waiting for you),
  Feedback (open count), each count live. Everything else is in groups, sorted by name.
- **The Overview's Wiki card**, first: since when the wiki is primary, and what waits for you (revisions, questions,
  feedback, unreviewed images), each a link.
- **The shadow years retired**: the shadow sync's Wiki page and its routes are gone; the bridge refuses to start with
  `WIKI_MODE=shadow` once the wiki is primary, saying why. **The trial wiki is deleted** at the first start of the
  release (a once-only pass, logging its size), and `WIKI_TRIAL_DB_PATH`, `npm run wiki:clone` and every tool's `wiki`
  argument are gone: remove the setting from the env file by hand.
- **The reader's tabs** name the page from the wiki's name ("Arkona", an entity's name as of the reader's date,
  "Search · Arkona").
- **Pronouns**, a dated fact of each life (she/her, he/him, they/them, it/its, or a new value with its forms). Existing
  wikis get the field once at start (one revision by the import, revertible); no pronoun is ever inferred: agents record
  them where the prose consistently uses them. `wiki_entity` returns them, and the reader's entity page uses them ("Her
  names").
- **Types change through revisions**: add a type, add, change or remove a field, reword a type; refused where facts
  would no longer fit, with the counts; reverted exactly. The reader's **Types** page lets you do it in place; agents'
  new **`wiki_type`** does it only on your ask (your words, `ownerWords`) and can settle a schema request with the
  change. `wiki_guide`'s `types` topic takes one `type`.
- **Feedback resolved and edited on your instruction** (your decision of 15 December 2026): `wiki_feedback` may set
  fixed, not a defect, won't fix and the new `duplicate` (`of: FB-…`), and `edit` an entry's title, kind, severity and
  items, only with your words; every change recorded with the values before and after, shown on the Feedback page as
  "set by … on the owner's instruction", with **Undo**. The guide says: never on an agent's own judgement.
- **Names in order without dates** (FB-028, your decision of 15 December 2026): `order_names` records that one name
  came after another; the last not ended is current, earlier ones formerly, an unplaced undated one "also known as". No
  date is invented; an order the dates contradict is refused, naming both. `wiki_entity`, the reader's header and names,
  search and as-of answers follow it; the guide's `time` topic says how.
- Migration 0021 (type changes; the feedback log rebuilt for `duplicate`, every entry carried forward); two once-only
  start-up passes (`w4f-trial-wiki-deleted`, `w4f-pronouns-field`). No re-import; `IMPORT_VERSION` unchanged.

## Unreleased — W5a.2 The gallery, thumbnails and art import

The second half of the gallery ([ADR 0134](adr/0134-w5a2-the-gallery-thumbnails-and-art-import.md)).

- **A Gallery tab on every entity page**: approved references, then alternatives, then mood boards, grouped by outfit
  and period; a person's lives' images labelled by life; couple art shown in each depicted entity's gallery (one image,
  not a copy); Unreviewed collapsed with its count; retired only when you ask; it follows the as-of date.
- **An image's own page**: the image large; its facts (authority, depicts, outfit, period) changed in place; notes drawn
  as rectangles or polygons, moved, reworded and deleted; its links, sequences in order; the documents it is embedded
  in; **Make main portrait**, with dates if you want them. A **lightbox** shows the notes over the image, and the arrow
  keys move through the group.
- **The Gallery page** (in the reader's menu) opens on the Unreviewed queue with its count, and filters by authority,
  what an image depicts, outfit, period, import batch and unidentified. Click, shift-click or Select all, then change
  them together: one revision. Keys 1 to 5 set the authority.
- **Every change you make there is one revision of yours**, revertible on Wiki review, shown at once on every open page,
  and refused while the wiki is not writable.
- **Thumbnails** (320 and 1,280 px WebP), made once when first asked for, served only to you in both image-serving modes
  with the same cache headers, and left out of the off-site copy. The stored file is never touched.
- **Art import**: files or a ZIP, with the batch's choices (depicts, outfit, period, authority, Unreviewed unless you
  say otherwise), as a background job with its progress. Pictures are stored as WebP at quality 90, deduplicated: a file
  already held makes no new image and the report names it (and applies the choices to it only if you tick "also apply
  to images already held"). Names come from the tidied file names; each batch is one revision; importing the same batch
  again creates nothing. The image pipeline's ZIP limits apply.
- **A ruling cited for an image's authority or a canon note must be about that image** (or what it depicts); any other
  is refused as `RULING_REQUIRED`, naming the ruling and why.
- **Feedback fixed** (the third export): FB-036 (a merge adds no alias the entity already has), FB-034 (`wiki_as_of`
  lists a relationship once), FB-030 (a merge into a type without lives is refused, naming the lives), FB-035 (a
  document's scope: its old and new lines in previews and Review, in `wiki_read`, found by `wiki_search`, in the guide),
  FB-029 (`wiki_impact` no longer lists a life's names linked to its person as unlinked), FB-026 (`resolve_name` with
  `blocks` links a name in place), FB-027 (a death undone is said to be, as of a later date). Art import's numbered files ("Elsa 01", "Elsa 02") are no longer refused as
  near-duplicate names. From the fourth export: FB-040 (a draft another writer's change broke can be repaired: remove while it fails, and
  `use_entity` in place of a `create_entity`), FB-039 (`end: "before X"` with a start: an end that fell between them),
  FB-037 (already read since W5a.1; now tested). The schema requests (FB-024, 025, 031, 032, 038, 041), FB-028 and FB-033
  are yours to decide (ADR 0134).
- No migration, no start-up pass, no new setting, no Caddy change, no re-import.

## Unreleased — W5a.1 Images in the model, outfits, and agents identifying art

The first half of the gallery ([ADR 0133](adr/0133-w5a1-images-in-the-model-and-identifying-art.md)).

- **Outfits are entities**, worn by someone (dated). Each image's text outfit becomes an outfit entity worn by the person
  it depicts (couple art: one for each), keeping its dates and who wrote it; the LegendKeeper-era outfit records, with
  their aliases and pieces, are carried over, and what cannot be matched is listed in the log.
- **Notes pinned to a region** of an image (a rectangle or a polygon) and **links between images** (variant, same
  outfit, an ordered sequence) are revisions: on Wiki review, revertible exactly.
- **Authority is yours.** An agent cannot set an image's authority to anything but Unreviewed, or mark a note canon,
  without citing your ruling from the conversation; your own edits need none.
- **Main portrait**: choose an approved reference as an entity's main portrait, with dates if it changes; without one
  the header keeps the first approved reference. Images with a dated period apply only within it, so the header and
  `wiki_image` follow the as-of date.
- **Agents identify art**: `wiki_image` works through the unidentified and unreviewed queues (by import batch), with
  `asOf`; `wiki_guide` topic `gallery`; the nightly sweep hands out no images.
- **Feedback fixed**: FB-001 (retrospective names listed as such), FB-002 and FB-005 (the prose check skips names being
  taken, summaries of several dates and older forms of a culture; open findings checked again), FB-004 (`wiki_impact`
  of an entity mentioned in a wiki-level document), FB-006's "between A and B" in `calendar_date`, FB-008
  (`wiki_search` lists a type), FB-014 (a `$ref` in a mention). From the second export: FB-020 (answering a narrow
  question no longer settles a whole broad point by default: you tick "settles all of this point"), FB-023 (lifecycle
  stages are events, and the guide and the refusal say so), FB-018 (raw operations take text and dates in words),
  FB-022 (`wiki_workstream` close and reopen), FB-021 (`set_link` in the guide), FB-015 (a rename between two dates).
  The rest are yours to decide.
- Migration 0020 and three once-only start-up passes; no new setting, no re-import.

## Unreleased — W4e Retiring documents

A document can be retired ([ADR 0132](adr/0132-w4e-retiring-documents.md)).

- **Retire this document**, in the reader's document menu: it leaves the entity's tabs, the reader, search and as-of
  answers, and stays in history; Revert on Wiki review restores it exactly. The preview says what happens first.
- **Links to it** need a redirect (another document, or the entity itself) and are re-pointed there; **facts it owns**
  move to the entity or another of its documents; **points and questions** citing it are kept and shown as "in a
  retired document"; its **open findings** are resolved, and come back on revert if they still hold.
- **LegendKeeper index documents**: the preview lists what the index mentions that the entity does not otherwise reach,
  so the enrichment can link it first.
- Agents use `wiki_delete` with `document` (preview first), or the `retire_document` operation; the guide's `structure`
  and `enrichment` topics say when.
- No migration, no new setting, no re-import.

## Unreleased — W4d.4 A feedback log in the bridge

The enrichment's feedback log moves into the bridge ([ADR 0131](adr/0131-w4d4-a-feedback-log-in-the-bridge.md)).

- **The Feedback page** (Repository → Feedback, with the count waiting for you): what agents found wrong or hard in the
  tools, one issue an entry (FB-001 …), with its kind, severity and status; open one to read what was done, what
  happened, what was expected, its effect on canon, and the items it is about, each opening in the reader. Add a note
  and set its status (fixed with the version); **Copy for a build brief** gives the chosen entries as Markdown. It
  updates as agents report.
- **Never canon**: no revision, no check, nothing in the wiki changes; it is kept in the wiki's file, so it is backed up
  with it. The live wiki's log is the default, in shadow too; a clone's trial starts with an empty one.
- **Agents search first**: `wiki_feedback report` returns the open entries most like theirs and files nothing until
  they add a note to the same issue or say which differ. They may set reproduced or retested, with the note as the
  evidence; the other statuses are yours.
- **No secrets**: credential-named arguments are redacted, the bridge's own keys replaced, and a report holding
  something shaped like a key or token is refused. The server stamps the connection, tools version and build.
- `wiki_guide` topic `feedback`; the nightly sweep reports tool faults there. The Google Doc log is not imported.
- Migration 0019 (three new tables, empty). No new setting, no re-import.

## Unreleased — W4d.3 Model additions and schema discovery

Fixes from the first enrichment's feedback log ([ADR 0130](adr/0130-w4d3-model-additions-and-schema-discovery.md)).

- **Ships are vessels** (your decision of 15 December): a new type with class, armament, complement, commander, home
  port, service status and operator, each dated like any fact. It is defined once at start in every wiki; no entity is
  changed. The new `retype` operation turns an equipment entity into a vessel in a revision you can revert, moving or
  refusing any fact that would not fit, and saying so.
- **A death may have an end**, its resuscitation: a life goes on after it and ends at its last death without one. A
  fact within the death is still flagged; the reader writes "died Isar 1st, 4A 950 (resuscitated Isar 9th, 4A 950)".
- **Retrospective names** (a posthumous regnal number) are marked so: "later known as … (in use from …)" in the reader,
  never the name lived under, never flagged as after death, never the page's heading. A name already recorded as lived
  under can be marked with `wiki_set_facts`, reopening the one it ended.
- **Agents can read the schema first**: `wiki_guide` topic `types` lists each type's fields, what each holds, how many
  at a time and whether it belongs to the person or one life; refusals name the types, fields or values allowed.
- **Small fixes**: an empty document takes its first paragraph without an anchor; `bridge_info` reports LegendKeeper
  (frozen) apart from the wiki (live and writable); the guide shows a block with a mention.
- One upgrade at start, logged with its counts. No migration, no new setting, no re-import.

## Unreleased — W4d.2 The prose check and name resolution

Fixes from the first enrichment's feedback log ([ADR 0129](adr/0129-w4d2-the-prose-check-and-name-resolution.md)).

- **The prose check flags only clear claims** (your rule of 15 December): the entity must be the clause's subject,
  nothing negated, compared at the clause's own date; a claim about another time ("originally", "later") is compared
  only with that time's facts, and a fact that only possibly held never contradicts. "Was not Alvina's earlier
  identity", "living aboard Victory" and a given name used in its own years raise nothing now.
- **Fewer false names**: a rank alone ("Lieutenant"), a document label ("Biography"), a culture's adjective ("a
  Tianluan frigate") and an Age are not asked about; "Third Age Collapse" is one name, never "Age Collapse"; "Alvina
  Su's name" is Alvina and Su, not an invented person. "Tarihm's Honour" keeps its apostrophe and links as written.
  Real new names are still caught.
- **Better candidates**: the document's own subject first, then what it mentions (so "Viceroy" in HMS Viceroy's profile
  offers the ship), then others of that name, images last; each shows its type and why. Still your choice: nothing is
  linked silently.
- **A lookup by name never answers with an image** that only begins with it: "No entity is named exactly “Arkona”".
- Two upgrades run once at start and log their counts: open prose findings and open "not linked" findings are checked
  again under the new rules. No migration, no new setting, no re-import.

## Unreleased — W4d.1 Data fidelity and integrity

Fixes from the first enrichment's feedback log ([ADR 0128](adr/0128-w4d1-data-fidelity-and-integrity.md)).

- **An event that lasted is a span**: "Surion 17th – 27th, 3A 91" is stored whole and is true on every day of it, drawn
  as a bar in the chronology and the timeline. "Between A and B" stays one moment between two dates. A range the
  calendar cannot store is refused in words, never cut to its first day. The import's LegendKeeper timeline ranges
  become spans once, at start, as one import revision you can revert; the fact form offers "Lasting from–to".
- **Contests follow their facts**: retract or change one of two competing claims and the contest is settled (reverting
  opens it again). An owner's settle is never reopened.
- **Findings follow their facts**: retract a death and the findings it raised are resolved; one claim on one passage is
  one finding.
- **Several documents in one revision**: the new blocks' references no longer collide.
- **A period includes its end day** (said in `wiki_guide` topic `time`); two one-at-a-time facts that overlap, such as
  two sovereigns on the same day, are warned of in the preview, never refused.
- **As of a date, the name then**: `wiki_entity` gives `nameAsOf` beside the present name, and the reader's header
  shows the name held at the page's date with "Known now as …".
- **Nightly sweeps don't double up**: a run leaves out what another unfinished run, active in the last 6 hours, holds.
- Migration 0018 (the upgrades record; each sweep run's last activity). The upgrades' counts are logged once at start.
  No new setting, no re-import.

## Unreleased — W4c.6 Unresolved points are not questions

What the canon has not established is recorded as an **unresolved point**, not as a question
([ADR 0127](adr/0127-w4c6-unresolved-points-are-not-questions.md)). A point records what isn't established; a question
asks you to decide.

- **The import's 1,309 "questions" from Unresolved Material are points now**, each on its entity, with the same words,
  items and history; one you answered is a settled point, and reverting your answer opens it again. The mononym
  surnames' questions and every agent's question stay questions.
- **The entity page's tab is "Unresolved"**: its points (open, then settled with what settled them), and apart from
  them the questions waiting for you.
- **The Questions page and Review's count show only questions.** A question about a point shows the point, and your
  answer settles it unless you untick "My answer settles the point".
- **An explicitly unresolved fact cites a point**: the fact form offers the open points of the person and its lives, or
  "A new point…" with its words. It no longer opens a question.
- **Agents** see points and questions apart (`wiki_entity`), record, reword, narrow and settle points in revisions (each
  revertible), cite one from `wiki_set_facts` (`point`, or `pointText` to record one), and ask about one (`wiki_ask`
  with `point`) only when the work needs it settled. `wiki_guide` says the difference, and tells the nightly and
  enrichment work to check the order of dates with `calendar_date` rather than assuming the order of the months.
- Migration 0017 (points; the import's questions from Unresolved Material converted; facts cite points). The live counts
  are logged once at start. No new setting, no re-import.

## Unreleased — W4c.5 Review, rebuilt for the wiki

Review is the wiki's now ([ADR 0126](adr/0126-w4c5-review-for-the-wiki.md)), on the old Review page's structure.

- **Every revision, newest first**: who made it (an agent's connection and profile, you, the import, and the nightly
  sweep as its own author), the tool it used, its summary and the entities it touched. A reverted one says so.
- **Show the changes** opens one: prose as the words that changed, highlighted (and the whole diff on request); facts as
  sentences, before and after; and its findings.
- **Grouped** by workstream, then by connection, each group with its own Mark reviewed; housekeeping revisions grouped
  and collapsed.
- **Filters**: Unreviewed, Reviewed or All (Unreviewed first); by author; by entity (click an entity's name).
- **Mark reviewed** on one or a group, or **Mark all reviewed** on what the filter shows (confirmed, and refused if the
  set changed meanwhile). Your own revisions are reviewed when you make them; a reverted one is reviewed by its revert.
- **Revert shows a preview first**: what goes back, and what a later edit changed meanwhile (left as a question, nothing
  overwritten). Tick several to revert them together.
- **Live**: Review, Wiki questions and the Review count in the navigation update as revisions, questions and findings
  come and go.
- **Which wiki** is in the address (`?wiki=trial`): the live wiki by default in primary, the trial in shadow.
- The open findings and the open-questions count stay on the page (the count links to Wiki questions). The
  LegendKeeper-era Review moves to **LegendKeeper review**, under the LegendKeeper group, still readable; the old Wiki
  review address goes to Review.
- Migration 0016 (the reviewed state; agents' revisions start unreviewed, yours and the import's reviewed). No new
  setting, no re-import.

## Unreleased — The prose check's held names (amending ADR 0114)

"A name not held then" no longer flags a name the person still goes by
([ADR 0114, amended](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md#amendment-15-december-2026-w4c-the-held-names)).

- **Held means held**: words count as held at a date if they equal a name, alias, given name or surname the entity
  holds then, or are a whole-word part of a name it holds then ("Bailu" or "Yue" within "Yue Bailu"), possessives
  aside. So "Bailu" after 3A 90 is no longer flagged; "Alvina" in 3A 91 and "Bailu" in 3A 30 still are.
- **Old findings checked again at start**: the open findings of this kind are rechecked under the rule when the bridge
  starts, and those that no longer hold are resolved (not dismissed). The log says how many.
- No migration, no new setting, no re-import.

## Unreleased — W4c.4 Sections in place, panels at the caret

Editing in the reader keeps your place ([ADR 0125](adr/0125-w4c4-sections-in-place.md), amending ADR 0122).

- **Clicking a passage edits its section, where it stands**: from its heading to the next heading of the same or a
  higher level (a heading clicked opens its own section; before the first heading, the passage alone). The rest of the
  document stays as reading text, and the page doesn't jump. **Edit the whole document** stays, as a button.
- **A section's save touches only the section**: passages outside it are never moved, deleted or sent, so an agent's
  change elsewhere in the document never meets yours. New passages are placed against the section's neighbours.
- **Drafts are per section**, and Go back to it reopens that section. Live updates and the leave guard work per section.
- **A conflict appears at the passage in conflict**, inside the editor.
- **The `@` and `[[` suggestions, the mention panel, the link panel and the fact picker float at the caret**, flipped to
  stay inside the window and following the caret. The new names are a count on the toolbar ("3 new names") that opens
  the list; choosing a name scrolls to its words and highlights them.
- **The toolbar sticks under the reader's header**, never behind it. A fact's form that opens past the window's edge
  comes into view.
- **Fixed**: Enter on the suggestions now chooses the entity (it split the passage); closing a panel gives the caret
  back to the text; after a save, a passage someone else added meanwhile is no longer later taken as deleted.
- **Deploy**: no migration, no new settings. **No re-import** (`IMPORT_VERSION` unchanged).

## Unreleased — W4c.3 Collections

The owner's own lists and saved searches, in the reader ([ADR 0124](adr/0124-w4c3-collections.md)), by the owner's
decisions of 14 December: made by the owner; a chat makes or changes one only when the owner asked.

- **A collection** is a title, a description, and either a **list** (entities in your order, each with an optional
  note) or a **saved search** over Browse's filters, which follows the reading date.
- **Save as collection** on Browse and on Search; **Add to collection** on an entity's page (or **A new list with …**).
- **The collection's page**: each entity with its type and header facts; reorder (↑ ↓), notes, Take out; Edit the
  search; Edit title and description; Delete.
- **Collections** in the reader's navigation lists them all.
- **Browse** gains **Words in a name** (any name or alias an entity has had).
- **Every change is a revision by you**, on Wiki review with Revert; not canon (no checks, no findings). A change on a
  collection changed meanwhile is refused in words, never overwritten.
- **Agents**: `wiki_collection` lists and reads freely, and makes or changes only when you asked in the conversation;
  kept in primary mode (18 kept, 110 withdrawn). It works on the trial.
- **Deploy**: migration 0015 (two new tables). No new settings. **No re-import** (`IMPORT_VERSION` unchanged).

## Unreleased — W4c.2 Facts in place, and new pages

The owner edits facts and makes pages in the reader ([ADR 0123](adr/0123-w4c2-facts-and-new-pages.md)), by the owner's
decisions of 14 December.

- **Every fact the reader shows can be edited, added or retracted where it is shown**: identity facts and each life's,
  every name with its dates, memberships and offices, where it is, other facts, relationship participants and phases,
  an event's date on the lived timeline. Click it (or Edit); **Add a fact** where you are.
- **The form follows the field**: text; a name; race, naming culture and life state with the values in use suggested (a
  new one said, never refused); one of a list; an entity searched by any name it has had; a date.
- **Dates in the world's calendar**: a day, a month, a year, about, between, at an event, before or after events, or
  unknown. Said back in words as you type ("Reads as c. 5A 910 (± 2 years)"), refused in words when they can't be read.
- **The rest of the form**: from and until (each a date or an event); Established, Necessary deduction (cite the facts it
  follows from) or Explicitly unresolved (opens its question); a note; the person or one life (a move is allowed).
- **A save is one revision by you**, on Wiki review with Revert; the live checks run and what they find is said. Prose
  that now disagrees with a changed race, naming culture or life state is flagged, for agents' changes too.
- **Someone else changed it meanwhile**: theirs is shown beside yours, nothing saved until you choose (Save mine anyway,
  or Take theirs).
- **A new name from a date**: earlier wording is never rewritten.
- **Dependencies and related sources**: add or remove a link (revertible).
- **New**: a new entity from the navigation, from a search that found nothing, or from "More…" by an unlinked name in the
  editor: type, name and identity facts, all optional. Close names are asked about first ("Is this the same as …?"),
  never blocking. It starts as a stub.
- **+ New document** on an entity: a title and scope, opening straight in the editor.
- **Links are recorded by what they join, never their ids**, for `set_link` and for merges: reverting a link's
  addition or removal, or a merge, after other links have come and gone never touches another link.
- **Empty passages survive the editor's own copy and paste** (W4c.1 dropped them with Word's spacing paragraphs).
- **The nightly sweep no longer blocks the bridge**: `wiki_sweep next` took about 45 s a call on the live wiki (about 18
  minutes at three times Arkona's size); now under 100 ms (p95 84 ms at three times), budgeted in the perf job.
- **Wiki review's open findings are read a page at a time**, newest first from an index, never sorted whole (budgeted:
  a page of 50 among 50,000 under 50 ms).
- **An open dashboard tab is no longer "request still running"** in the journal every minute.
- **Browse's Next and Previous work** (Next did nothing).
- **Deploy**: migration 0014, indexes only, applied on start. No new settings. **No re-import** (`IMPORT_VERSION`
  unchanged). The live wiki is editable in primary; the trial always.

## Unreleased — W4c.1 The prose editor (and the test-flake tidy)

The owner writes the wiki's prose in the reader ([ADR 0122](adr/0122-w4c1-the-prose-editor.md)), by the owner's
decisions of 14 December: no edit mode, a save is a revision, the owner's names are suggestions.

- **Click a passage to edit it.** The document's editor opens there, on the wiki's own schema (Tiptap, proved identical
  to the reader's): headings, paragraphs, lists, tables, quotes and callouts, emphasis, links, mentions, fact
  references; images moved or removed (pasting or dropping a new one is refused, with a line). Split, join, add, delete
  and move passages; undo and redo; tables gain and lose rows and columns.
- **Save** (button or Ctrl/⌘+S) makes one revision attributed to the owner, with the live checks, on Wiki review with
  Revert. A refusal is explained in words with the edit still open; what the checks found is shown for a moment.
- **Nothing is lost**: an unsaved edit survives a reload (Go back to it, or Discard); leaving with unsaved changes asks
  first.
- **Pasting is cleaned** to what the wiki holds, from LegendKeeper, Google Docs, Word or any web page; copying inside the
  editor keeps everything. Every imported document round-trips through the editor unchanged.
- **`@` or `[[`** offers entities by every name they have held ("formerly X"), with their type; a mention can follow
  its entity's current name. Fact references from a picker, shown with their precision.
- **New names are suggested, never blocked**: link, make a stub or not an entity, all optional. A name left unlinked is a
  finding of the new kind `unlinked_name` (`wiki_findings`) for enrichment. Agents' names are still held to the gate.
- **Someone else's edit while you edit**: a passage they changed that you left alone comes in as it is; one you both
  changed is shown side by side: Keep mine, Take theirs, or Merge by hand.
- **On a phone**: touch-sized tools, Save and Done always in reach.
- **Budget**: a one-block owner save with the live checks, p95 under 300 ms on the fixture world (the perf job; 49 ms
  measured).
- **The test-flake tidy**: the zombie lock test made deterministic; the scale tests' loop and stretch bounds set to what
  a shared runner holds, the regressions they were written for still failing (each with its CI run in the ADR).
- **Deploy**: the wiki's migration 0013 runs at start (the findings table gains the kind, every row carried forward). No
  new settings. **No re-import** (`IMPORT_VERSION` unchanged). The live wiki is editable in primary; the trial always.

## Unreleased — W4b.2 Primary mode completed, and the nightly sweeps

The switch-over is ready ([ADR 0121](adr/0121-w4b2-primary-and-nightly-sweeps.md)): in primary the wiki holds the canon
and LegendKeeper's AI REPOSITORY is frozen, by the owner's decision of 14 December (until W6).

- **Every tool classified.** Each bridge tool outside the wiki's own is kept or withdrawn in primary, with the reason, in
  the ADR's table: **17 kept** (the bridge's operations, the calendar, the project list, the snapshot listing, and
  `wiki_image`), **110
  withdrawn** (everything that writes to LegendKeeper, maps and character art until W5, and the LK-era readers the wiki
  replaces). The per-operation tools and a pack's generic tools are withdrawn by rule. Every `wiki_` tool is kept. In
  shadow nothing changes.
- **LegendKeeper frozen in primary.** The job engine is read-only whatever `LK_READ_ONLY` says. The nightly
  LegendKeeper audit and the appraisal after it, automation and its fixes, the block-id sweep, the chronology check, the
  link index sweep and change snapshots stop; retag runs, the inconsistency sweep and the clean-up go with their tools.
  One nightly full snapshot goes on, the backup until W7.
- **The dashboard says so.** The LegendKeeper-era pages open with "LegendKeeper is frozen since <date>: the wiki is
  primary." and offer no actions (the server refuses them too, `LK_FROZEN`); the Wiki page shows the date the wiki
  became primary instead of the catch-up.
- **The nightly sweeps: `wiki_sweep`.** A scheduled agent asks for the next entities (changed since their last review
  first, then the least recently reviewed), each with its documents and facts, up to **`WIKI_SWEEP_NIGHTLY_CAP`** a night
  (default 50, Settings page). It applies plain fixes as revisions, raises canon conflicts with `wiki_ask` (never picking
  a side), and records each review at its revision; what it cannot fix after one retry becomes a finding of the new kind
  `sweep`, never raised again once dismissed. The summary (reviewed, fixed, asked, left) is the night's report.
- **Seeing images: `wiki_image`** (read-only), replacing the withdrawn `arkona_get_art`. Given an entity: the images that
  depict it or its lives, approved reference art first, then alternatives and mood pieces (unreviewed and retired only
  when asked), each with its name, authority, outfit, period and pinned notes; given an image entity, that image. Paged;
  each image scaled for the model (longest side at most 1,568 px) from the wiki's own image store, the stored file never
  altered.
- **`wiki_guide`** names `wiki_image` (see the art before describing anyone, in `overview` and `fiction`) and gains the
  topic `nightly`; `enrichment` says the work goes on night by night and that an unresolved
  surname is settled or asked, never inferred.
- **The switch-over check** gains step 7: once primary, that the LegendKeeper automation has stopped (or what ran). The
  runbook gains the order (deploy W4b, re-import in shadow, full snapshot and catch-up, then the procedure), the freeze
  and a pointer to the tool table.
- No re-import for W4b.2 itself (the wiki's migration 0012 runs at start); W4b.1's `w4b-1` re-import is the one the
  switch-over needs.

## Unreleased — W4b.1 Fiction in the wiki

Stories, plans and chapters now live in the wiki ([ADR 0120](adr/0120-w4b1-fiction-in-the-wiki.md)), ready for the
switch-over, when LegendKeeper's AI REPOSITORY is frozen.

- **Narratives are wiki data.** A story (its map), its acts, its chapter plans and its chapters are narrative documents
  whose fields are held as data: number and title, act, in-world date (the dateline is written from it), place, POV,
  characters present, locations, the plan↔chapter link, the plan's Question Gate, statuses. A person's life map belongs
  to the person. Every change is a revision on the Review page that Revert undoes.
- **The import makes them** from the LK-era pages and their sidebars (The Empire's Finest Mistake's Story Map, its four
  Act Maps and Chapter 1 Plan; Mehrana al-Khalid's Life Map), counted in the report. A story's documents share one
  folder, `<continuity> › <title>`.
- **Nine fiction tools on the wiki**, replacing the `arkona_*` narrative tools: `wiki_story` (read), `wiki_story_create`,
  `wiki_chapter_plan`, `wiki_chapter_save`, `wiki_chapter_insert`, `wiki_chapter_move`, `wiki_chapter_context` (read),
  `wiki_chapter_check` (read) and `wiki_promote_from_chapter`. In shadow they work on the trial wiki.
  - Chapter save: a new chapter or a revision of the same document (named, never by accident); the dateline written by
    the tool; the prose read back word for word.
  - **The Drafting Gate is the plan's own questions**: while a question about the plan is open the chapter is refused
    (unless overridden with a reason, recorded on the chapter and on Review); once the owner has answered them all, the
    gate is closed with no further step. `wiki_ask` can now be about a document.
  - Insert and move renumber every later chapter and plan in one revision and never touch prose; reverting one does
    too.
  - Check reports Contradicts canon, Not in canon (candidate) and Unestablished in canon at the chapter's date;
    promotion makes canon only when the owner asks, citing the chapter.
- **Chapter prose is fiction**: it is not held to the names gate or the prose check, and never counts as canon evidence.
- **The reader shows a story** at `/ui/w/story/<uid>`: its acts, then each chapter in order with its number, dateline,
  status and the plan's Question Gate. The Documents page lists stories first.
- **`wiki_guide` topic `fiction`.** The LK-era guides that name the old tools are marked superseded, pointing to it;
  `wiki_read` and the reader show the note.
- **The mononym ruling**: "None established (mononym)" and wording saying a surname is not established is now an
  unresolved surname with the source's words as its note and a question for enrichment; settling wording ("None —
  mononym") stays an established absence. The report counts both.
- **Re-import the live wiki** (in shadow): `IMPORT_VERSION` is now `w4b-1`. Then re-clone the trial wiki.

## Unreleased — W4a.1 The reader's first-look fixes

From the owner's first look at the live wiki (14 December). Presentation only, apart from one record the import now keeps.

- **Text wraps.** A document tab shows only the document's name; the active document's scope appears in full under the
  tab row, wrapping like body text. Both tab rows (documents, then the generated tabs) wrap onto further lines at
  desktop and phone widths, with no sideways scrollbar.
- **Undated facts read cleanly.** A fact's dates show only when it has some (start and end, as the calendar words them,
  which carries their precision), never "unknown" and never inside brackets of their own. Where a list's facts were
  imported without dates, "Imported without dates." is said once, quietly, under the list: in the header, each life,
  the sidebar and a relationship's phases. A possibly-true fact's reason now reads "its start is unknown (by 5A 931)",
  with no nested brackets. The truth labels are unchanged.
- **LegendKeeper index pages come last.** The import now records the page each document came from
  (`import_documents`, migration 0010) and whether it was an `[INDEX]` page, so about 116 documents named "Index" are
  marked routing. The reader shows them last as "LegendKeeper index" (address unchanged) and opens an entity on its
  first other document; `wiki_entity` lists them last with `routing: true` and a note, so agents do not take them for
  owners. They will be retired during enrichment.
- **Re-import the live wiki**: `IMPORT_VERSION` is now `w4a-2` (the routing record is written on re-import; until then
  no document is marked). Then re-clone the trial wiki.
- The drift check and the import now share one fingerprint function.
- Playwright reader spec: a case for each of the three fixes on Mehrana with twenty documents; screenshots
  `entity-many-documents-desktop.png` and `entity-many-documents-phone.png` in the `reader-screenshots` artifact.

## Unreleased — W4a The reading view, and the trial's loose ends

The wiki can now be read as a wiki ([ADR 0119](adr/0119-w4a-the-reading-view-and-the-trials-loose-ends.md)).

- **The reader at `/ui/w`**: its own layout without the admin sidebar, the same sign-in. "Read the wiki" in the
  Repository group; "← Dashboard" back. The live wiki by default; a switch to the trial wiki, which then says "Trial
  wiki: a copy agents write to. Nothing here is canon." Works on a phone: tables scroll sideways in their own box,
  images fit, tabs work from the keyboard.
- **Addresses**: `/ui/w/<address>` by address, uid or name. A former name or address says "X was formerly Y."; a folded,
  merged or deleted uid lands on its target, saying what happened. `/ui/w/<address>/<document>` opens a tab;
  `#b_<uid>` scrolls to the block and highlights it.
- **The entity page**: the name as of the date with every earlier name and its dates; the type; identity facts with
  their truth labelled (contested, unresolved, deduction, sources changed, a fact's note), never rounded into
  certainty; a portrait from an approved reference image; each life of a reincarnated person, the one the date falls in
  first; a tab per document with its scope, then Relationships, Lived timeline, Open questions and Mentioned in; a
  sidebar of memberships and offices, what a place lies within, related sources, tags and active workstreams; stubs
  marked.
- **Documents render on the server**, from blocks through one ProseMirror schema module (`src/wiki/schema.ts`, on the
  new dependency `prosemirror-model`, which W4b's editor will reuse), once per document version, cached. Mentions, fact
  values and image names are **filled in when serving**, so a rename, merge or changed fact shows at once: a mention
  links with the words written and its hover gives the type, the current name and "formerly". Only http(s), mailto and
  wiki links; no stored HTML, no inline script or style.
- **Finding things**: search (names with "formerly", passages linking to their blocks, facts; a type filter; exact names
  first), browse by type with identity-fact filters and "hide stubs", a geography tree, the wiki-level documents and the
  chronology in pages.
- **One date for the page**: the date control defaults to the present (5A 931), says back what it understood ("Isar 5A
  910"), explains a date it cannot read, and is carried in the address. Names, facts, sidebar, relationships and lives
  follow it; documents are shown as written, saying so.
- **Endpoints** under `/api/admin/wiki/read/…` (owner session; `wiki=live|trial`, `asOf`).
- **Budgets** (p95 on the fixture world): an entity page's data under 100 ms, cached document HTML under 20 ms, a cold
  render of a document of Arkona's largest size under 500 ms, search under 100 ms. CI's e2e job keeps desktop and phone
  screenshots of an entity page (`reader-screenshots`).
- **The trial's loose ends**: a placeholder followed by a qualifier ("Unknown at present") is still a placeholder (L1);
  a mononym's surname is the established fact "no surname (mononym)", counted in the import report (L2); reverting
  several revisions together is one revision (L3); "also unlinked" names the entity each name finds (L4); a document
  renamed and moved at once says both (L5).
- **Re-import the live wiki**: `IMPORT_VERSION` is now `w4a-1`. Then re-clone the trial wiki.

## Unreleased — CI1 Checks run on GitHub, not in the session

- **A session no longer runs the whole suite** ([ADR 0118](adr/0118-ci1-checks-run-on-github-not-in-the-session.md)). The
  suite is about 92 minutes of recorded test time (`test/ci-timings.json`); CI's nine shards take about 8, a session's
  4-core container took 30 to 60 minutes, sometimes twice. The repository is public, so GitHub's standard hosted runners
  cost nothing.
- **`npm run check:quick`**: typecheck; eslint and `prettier --check` on the files changed against `origin/main`; the
  test files changed or added plus `vitest related --run` for the changed source. When the related set's recorded time
  is over 5 minutes, only the changed test files run and CI covers the rest. It prints what ran and what was left to CI.
- **`npm run ci:wait [sha]`** (default `HEAD`): polls the commit's REST check runs once a minute, quietly, until `check`
  completes; prints a line per job and the run's address; for a failure, the failing jobs' names and the tail of each
  log. Exit 0 when green, 1 otherwise; a clear message after 45 minutes.
- **`CLAUDE.md`**: the testing rule is now `check:quick` while working, never the whole suite locally, a draft PR to
  `main` for CI to run the suite, `ci:wait` in the background, rerun only the failing files, finish when CI is green
  and the PR is ready for review, with the run linked. `AGENTS.md` carries no tests rule and is unchanged.
- **`.github/workflows/ci.yml`**: the comment that said every session runs the full CI locally is corrected, and says why
  CI costs nothing here. Triggers and shards are unchanged. `npm run ci` stays for a person's own machine.
- Documented in the runbook's new "Tests and CI" section and the README.

## Unreleased — W3b.2 The names gate checks what changed; linked vocabulary counts; trial-test fixes

From the owner's trial of W3b on the trial wiki (14 December; [ADR 0117](adr/0117-w3b2-names-gate-checks-what-changed.md)).

- **The names gate asks only about names you add or change.** A block whose only change is where its mentions point
  (a fold-in, merge, delete with a redirect or rehome) is not changed prose, so folding the Devlet's six polity pages
  in now applies. A name that was already in an edited block and is still not linked is listed as information
  (`alsoUnlinked`: “also unlinked in this block”), never refused: linking one name in the Nuhket Raptor sentence no
  longer demands True Dragons, Dragonkin and Wyrmkin. “Mehrana’s” is looked up as Mehrana.
- **A link to a race, culture or life state counts.** The prose check maps each value to the entities named by it, its
  aliases, or its singular or plural (Human ↔ Humans), so “[[Soraya]] is [[Humans|Human]] by race.” is now a finding
  against her Foxian race.
- **Exact names win.** A name that is exactly one entity's name (or, failing that, alias) means that entity; entities
  whose names only begin with it, such as the image entities “Soraya bint al-Noor - …” and “Zhuang Fangyi - Imperial
  Regalia”, are listed as “also”, not as an ambiguity. An image's full name still finds it. A person's own lives
  never outrank the person: a renamed person is still found by the old name (“formerly …”), not their life.
- **“None established” is not a name.** The import makes no alias, former name, surname or given name of a placeholder
  (“None established”, “Unestablished”, “Not applicable” and the like) and counts them in its report; lookups ignore
  any already imported. A placeholder is what W3b.1's identity copies recognise as one (their placeholder lead-ins and
  words that describe or defer), so the import has one definition. `IMPORT_VERSION` is now `w3b-3`: rebuild the live
  wiki, then re-clone the trial wiki.
- **After a split, what to link.** Rehoming a document into a new entity (Salahad Desert out of its empire) lists the
  mentions of the old entity whose words name the new one, and the unlinked text naming it (`toLink`), in the preview
  and the result.
- **Clearer results.** A preview's “depends on it” counts typed links; new mentions read “links N names”, a merge's
  alias “adds alias X”, a delete with a redirect “deletes X; its uid redirects to Y”; `wiki_entity` on a folded, merged
  or deleted uid says so (“folded into Canthan by r_…”).
- **`bridge_info` says what it can know.** `tools.lastFetched` and `tools.lastFetchedIsCurrent` (were `yourList` and
  `current`) describe the list this connection last fetched, shared by every chat on it; `tools.newest` names the
  newest tools and options (`wiki_delete`, `wiki_findings`, `wiki_merge`'s fold-in, `wiki_revert`'s `together` …), so a
  person can tell whether a chat's list is older, and `tools.newestStage` the stage they arrived in. They are derived
  from the stage each tool arrived in (`src/mcp/tool-stages.ts`), never kept by hand; a test checks that every tool
  has one.

## Unreleased — W3b.1 Identity-copy findings from positive evidence only

- **A finding needs something definite and wrong** ([ADR 0116](adr/0116-w3b1-identity-copy-findings-from-positive-evidence.md)).
  A relationship page's copy of a participant's naming culture, surname or given name makes a finding only when it
  gives them a term of the field's own vocabulary (the values the wiki's facts use, a culture's aliases joined) that
  is neither their current value nor a former one. A copy that only lacks their value, describes ("retain their
  individual … naming histories"), defers ("separately established", "not parsed as") or uses words outside the
  vocabulary no longer finds anything. On the owner's live import of 14 December this takes 52 findings from 36
  copies down to six: Soraya, Emine, Zayn, Nesrin and Al-Mansur XII (Menkheti), and Nahla (Faerie as her original
  culture).
- **Attribution.** "Name: value", "value (Name)", "value for Name", "Name value", any of the participant's names;
  "both", "both spouses", "(both)" for everyone. A part naming nobody only agrees, and is listed behind a finding made
  elsewhere for the same term; in a copy naming some participants, a single-term part speaks of the ones left out.
- **Earlier values are enrichment.** "formerly X", "born X", "X by birth", "X upbringing", "original", "historical",
  "adopted" values that the participant's facts don't record are listed as enrichment notes in the report and its
  JSON (`facts.identityCopies.enrichment`), not findings, unless the facts record an original value they contradict.
  Naeri's "Menkheti upbringing" is a note.
- **One finding per participant and field**, listing every page behind it; a finding found again takes its new
  wording, so its pages stay current. The old per-page findings resolve themselves on the next import.
- `IMPORT_VERSION` is now `w3b-2`: rebuild the live wiki to apply it.

## Unreleased — OPS3 Deploys with no flags to remember, and processes that tell the truth

> **Deploying this release:** the deploy script installed before it still needs its flags, once:
> `sudo /opt/lk-bridge/bin/deploy.sh --update-self --sync-env --yes`. From then on it is
> `sudo /opt/lk-bridge/bin/deploy.sh`, nothing more.

- **`deploy.sh` with no flags** ([ADR 0115](adr/0115-ops3-flagless-deploys-and-processes-that-tell-the-truth.md)).
  The env file is brought into step whenever it is out of step (after the build, with env-sync's backup and the boot
  check; what changed is printed by name only); a missing secret still stops the deploy with `ACTION NEEDED`. The
  release's deploy scripts and units are installed without asking once root has confirmed with GitHub's public API
  (no token; `curl`, `sha1sum` and root's private Node only, nothing from the checkout) that the commit is `main`'s and
  every file's blob hash is GitHub's. One line per file installed; the full difference is saved in
  `/etc/systemd/system/lk-bridge-update.<UTC time>.diff`. Before env-sync writes anything, the release's
  `env.template` and `package.json` are confirmed with GitHub the same way. A mismatch stops everything with an
  **ALARM** (runbook, "If the deploy raises the alarm"); GitHub unreachable falls back to showing the difference (or
  the env changes) and asking. `--current` does
  not sync the env file unless `--sync-env` is given. The old flags are still accepted; `--no-sync-env` and
  `--no-update-self` are new.
- **Processes judged truthfully.** One helper (`src/observability/liveness.ts`) reads `/proc/<pid>/stat` wherever a
  recorded process is checked (off-site runs, the instance check, the runner's own checks): a zombie, another user's
  process or a reused pid is gone; a process stopped with Ctrl-Z is **frozen**, shown with when it stopped, its frozen
  parents and the command that ends them. Off-site runs record their process's start time (migration `5790`). Run 96's
  case (a zombie under a frozen `offsite-restore.sh`, "Running" for 21 hours) now reads as interrupted.
- **Pages check for themselves.** The Off-site page, the health check and `offsite.sh status` check every running run
  when they read it: a gone one is marked interrupted there and then; a frozen one shows **Frozen** with the fix.
- **One writer per wiki.** `wiki:import` (and `--check`), `wiki:images`, `wiki:shadow`, `wiki:clone` and
  `wiki:switchover` hold `<wiki file>.lock`; a second writer refuses at once (exit 4), naming the holder, whether it is
  running or frozen, and how to end it. A lock whose process has gone (a zombie included) is taken over, with a note.
  The bridge's shadow sync and catch-ups honour it (a sync retries a minute later, a catch-up says it did not run), and
  the Wiki page names the holder. `wiki:roundtrip` only reads, so it takes no lock and says when the wiki is held.
- **The vacuum names what holds the database**: each process with the file open (pid, user, command, running or
  frozen with the command that ends it), then SQLite's own error. The runbook stops the off-site timer and path unit
  around it, and ends by starting them again and confirming with `systemctl is-active`.
- **The import's progress moves.** It lists its phases at the start, announces each, and counts entity creation on its
  own ("creating entities: 400 of 2,403") instead of sitting at "0 of 2403 subjects"; the dashboard's running card
  shows the entity count.

## Unreleased — W3b Live checks, names, questions, fold-in and the switch-over

- **Live checks after every revision** ([ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md)),
  in the same transaction, so a preview shows what they would find. Only integrity refuses; the others find: a fact
  dated outside its subject's life, prose that contradicts an identity fact or uses a name not held at its date, a
  necessary deduction whose sources changed. A revision with no findings is Verified. `wiki_findings` lists what is
  open, for a scheduled agent to work through; a finding closes when a later revision puts it right, or when the owner
  dismisses it on the Review page (remembered: never raised again). Wiki migration 0008.
- **Identity copies, rebuilt.** A relationship page's copy of a participant's naming culture and names is compared with
  their own by clearer rules (placeholders, deferrals, time qualifiers, parts attributed to whom they name); genuine
  disagreements are findings on the participant.
- **Every named thing is its own entity.** A proper name in new prose must be linked, made a stub, or marked not an
  entity (remembered); the write tools take `names`, and a preview lists what is still open. A new entity whose name is
  nearly an existing one's is refused unless it says it is distinct. `wiki_search` marks stubs and can leave them out.
- **Questions on the dashboard.** The new Wiki questions page lists the wiki's questions with their sides; the owner
  answers in their own words, and an answer that settles canon becomes a ruling. `wiki_open_questions` returns the
  answers.
- **Fold-in.** `wiki_merge` with `as: "documents"` folds an entity that was only ever a page of another into it: its
  documents (each under its distinguishing title, such as "Census and Territorial Records"), the facts they own, its
  references, links, tags and questions move; its uid and addresses redirect; its names are not added. `wiki_rename`
  renames documents too, and the new `wiki_delete` removes an entity with no documents (with a redirect if anything
  still refers to it). All revertible.
- **Drafts that work for agents.** Each operation is checked when added, and nothing is added if one would fail;
  operations can be removed or replaced by number; the tools return local refs (`$desert`) that later calls can use,
  by ref or by name; `show` lists a draft in words; a preview gives the uids apply will make, what depends on the
  change and whether it is housekeeping; conflicts read the same in preview and apply. A revert says what it restored,
  names a later revision in its way, and `wiki_revert` with `together` reverts both.
- **Places nested by the LegendKeeper hierarchy.** The import gives a place under a continent's, realm's or another
  place's index (or its "… Regions" or "… Settlements & Locations" folder) an undated `contained_in`, and counts them
  in the report; never control or sovereignty. `IMPORT_VERSION` is now `w3b-1`: rebuild the live wiki to get them.
- **`WIKI_MODE` and the switch-over.** New bootstrap setting `WIKI_MODE` (`shadow`, the default, or `primary`; needs a
  restart). In primary the shadow sync stops, the import refuses unless `--rebuild --confirm-rebuild <wiki slug>`,
  the live wiki takes writes, LegendKeeper's repository content tools are withdrawn and the MCP instructions point to
  the wiki guide. `npm run wiki:switchover` checks readiness; [the runbook](runbook-wiki-switch-over.md) gives the
  procedure and the way back. Nothing is switched: the owner decides when.
- **A short wiki guide.** `wiki_guide` now answers by topic, a paragraph each: finding, Markdown, names, revisions,
  operations (with `$` refs), regrouping (rehome, merge, fold-in), canon statuses, findings and questions,
  workstreams, the order of enrichment, and the trial.
- **Fixed**: a merge repointed questions and ruling scope by item id whatever the item's kind.
- Budgets: a one-block edit with all the live checks under 300 ms, the checks on a 50-entity revision under 5 s
  (`test/wiki/perf/w3b.perf.ts`, the `perf` job).

## Unreleased — W3a Agents write the wiki through revisions (in a trial wiki)

- **Annotated Markdown goes both ways, losslessly.** What `wiki_read` writes, the wiki now reads back identically
  ([ADR 0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md)): the wiki's own parser, anchors that may carry a
  block's containers and other attributes as JSON, and a writer that checks every block by reading it back. Agents
  send back one block, a run of blocks, a section or a whole document; kept anchors are edits, blocks without one
  inserts, a new order moves, and in a section edit a left-out block is deleted. Mentions resolve by any name the
  entity has ever had and are never guessed (an ambiguous or unknown name is refused with the candidates); fact
  references keep their fact. `npm run wiki:roundtrip -- --wiki <file>` checks a whole wiki, read-only.
- **Revisions for agents**: open, add, preview, apply. A preview says in words what would change (facts as sentences,
  prose as a word diff) and what depends on it, and keeps nothing; a single change is wrapped in a revision of its own.
  The wiki decides what is housekeeping from the changes themselves, and refuses a false claim. A conflict names the
  one block or fact another change touched and shows it as it is now. Each revision records its author: the agent's
  connection and profile, the owner, or the import.
- **Rehome and merge.** A document moves to another entity (an existing one or a new one made in the same revision),
  keeping its uid; one entity merges into another, with its documents, facts (duplicates collapsed, conflicting single
  values contested), names (as aliases), references, links, tags, depictions and scope, and leaves a redirect. Both are
  revertible, a revert of a revert included. Wiki migration 0007.
- **Twelve write tools**: `wiki_revision`, `wiki_edit`, `wiki_set_facts`, `wiki_create`, `wiki_rename`, `wiki_rehome`,
  `wiki_merge`, `wiki_revert`, `wiki_workstream`, `wiki_ask`, `wiki_ruling` and `wiki_guide`. Results are short and end
  with the budget line. The seven read tools take `wiki: "trial"` to read the trial.
- **The trial wiki.** While the live wiki is a shadow of LegendKeeper it refuses writes; agents write to the trial
  wiki, a copy in its own file (new bootstrap setting `WIKI_TRIAL_DB_PATH`, default `wiki-trial.db` beside the wiki)
  with the same uids and the same images, and every result says it is the trial. The shadow sync never touches it.
  Clone it or throw it away from the dashboard or with `npm run wiki:clone -- --from arkona --to arkona-trial`
  (`--discard`).
- **The Wiki review page** (navigation: Repository): every revision with its author, summary, changes in words,
  findings and state; Revert on every applied revision, a revert included; questions a revert leaves with both
  versions; housekeeping grouped and collapsed; the trial's clone and discard. The Wiki page links to it.
- **Budgets** (p95 at three times Arkona's size, in the `perf` job): a one-block edit applied under 300 ms, a revision
  across 50 entities under 5 s, a merge of an entity with 20 documents and 200 incoming references under 2 s, a
  lossless round trip of a 200,000-character document under 1 s.
- Not yet: the live checks (the names check and the identity-copy findings among them) and the switch-over come with
  W3b.

## Unreleased — OPS2 (December) The bridge database stops growing without limit

`bridge.db` was 2.1 GB on 13 December and its compressed copy grew 35% in twelve days
([ADR 0112](adr/0112-ops2-the-database-stops-growing.md)). (Not the dashboard project management of November that
was also called OPS2.)

- **A nightly `database-prune`** (Maintenance page, 03:50 London, after the journal prune and before the 04:15 backup).
  Each of its prunes reports what it removed: the table, the rows, the data and the space freed, and what it kept and
  why.
  - **Budget samples** older than `BUDGET_SAMPLE_RETENTION_DAYS` (new setting, default 14, at least 2). The Budgets
    page charts 48 hours at most and the governor never reads samples, so no summary is kept.
  - **Finished jobs**: the artefacts and the steps' params and results of jobs that **wrote nothing** and finished
    before the write journal's window (its retention, or its size cap if that is shorter). The job's row, summary and
    steps stay on the Jobs page, with a note. Never a job that is running, paused, resumable, uncertain, unreviewed on
    the Review page or still in the journal, nor one that wrote: Revert, Review and the proposals read those steps.
    Retry and resume refuse a pruned job, saying why; `bridge_result_page` and the Jobs page's artefact links say the
    result was deleted, and when.
  - **Retag audit runs**: the pages of runs beyond the newest `RETAG_RUNS_KEPT` (new setting, default 3) of each
    project. The run's row and counts stay. Never a run named by an open reconciliation or by a batch being proposed or
    run. Applying from a pruned run is refused with "audit again".
- **Reclaiming the space.** New databases use incremental auto-vacuum. An existing one is switched once by
  **`npm run db:vacuum -- --db <file> [--dry-run]`**, with the bridge stopped: it checks that nothing else has the file
  open and that there is free disk of at least the file's size, prints each step and its progress, and reports the time
  taken and the size before and after (runbook: "Reclaiming the database's space"). After that, an incremental vacuum
  follows each prune.
- **A Database card on the Maintenance page**: the file's size, free pages and auto-vacuum mode; the largest tables
  (the `db:sizes` view, measured in a worker thread after each nightly prune, or with **Measure now**); each prune's
  last result and the last vacuum; the write journal's settings and size (unchanged, for the owner to decide). New
  routes: `GET /api/admin/maintenance/database`, `POST /api/admin/maintenance/database/measure`.
- `journal-prune` is unchanged in what it removes; it now reports the space and vacuums after.
- Migration `5780` (`jobs.payloads_pruned_at`, `retag_runs.pages_pruned_at`, `database_upkeep`).

## Unreleased — OPS1 (December) Operations that report what they are doing

The owner's principle of 13 December 2026: every manual operation in the runbook reports what it is doing while it
runs and ends with a clear result; nothing is a silent wait or needs code pasted into a browser console
([ADR 0111](adr/0111-ops1-operations-that-report-what-they-are-doing.md)). (Not the env-sync "OPS1" of 10 November.)

- **A Wiki page on the dashboard** (Repository group). It says the shadow sync's state in plain words: on or off, its
  last run, when and from which snapshot, and how it ended; what is waiting (pages from change snapshots not yet caught
  up, missing images); the image completeness summary (quick form) with a link to the full report. **Catch up now**
  does what `POST /api/admin/wiki/images/fetch` did (re-import from the snapshots the bridge holds, unchanged pages
  skipped, every missing image fetched through the governor), shows its progress (pages and images done, of the
  total) and then its result, without a reload. When the wiki or the sync is off, or the wiki has not been imported
  into the bridge's own file, the page says so and what to do. It replaces the runbook's two console lines. New
  read-only route: `GET /api/admin/wiki/status`; a second catch-up while one is queued is not queued again.
- **The off-site restore says what it is doing**: each step as it starts and finishes, rclone's progress once a minute
  during each pull (files and bytes done, of the total where rclone gives it), and the checking phase's progress, then
  a summary. **`--wiki-only`** pulls and checks just the wiki's newest database copy and its images. The runbook gives
  a rough duration from the store's size (about 2½ minutes per thousand files; 13 December: about 90 minutes).
- **The off-site copy's fresh database copy no longer times out at 10 minutes.** Confirmed by a test and by the
  journal (every failure ended exactly 10 minutes in, while the database grew 35% in twelve days): its time limit now
  scales with the databases' sizes (30 minutes per GiB of `bridge.db` and `wiki.db` with their WALs, at least 30
  minutes, at most 8 hours), and a time-out stops the backup script's whole process group. A miss is recorded in full
  ("timed out after 34 minutes while copying wiki.db", or the script's own error), never a truncated "Command failed",
  and the Copies card and the Overview show it. `backup.sh` names each file as it starts it.
- **`npm run db:sizes -- --db <file>`**: read-only, for a backup copy (`.db.gz` accepted): the bridge database's ten
  largest tables and indexes (SQLite's `dbstat`) with their share and rows. No retention is changed.
- **Interrupted command-line runs**: SIGHUP (a closed terminal) and SIGQUIT stop rclone, mark the run interrupted and
  remove the temporary rclone config, as SIGTERM does. `status` and every other command mark a run whose process has
  gone as interrupted, with the time this was found, and remove this user's leftover `lkb-offsite-*` temporary
  directories whose process has gone, saying so.
- **The runbook** says what `systemctl start lk-bridge-offsite.service` really does (the quarter-hourly check: requests
  and whatever is due) and points to `offsite.sh copy` for a copy now.
- No migration and no new setting.

## Unreleased — W2b.2 Grouping rules, relationship participants and the scratch import's loose ends

- **Pages that belong together become one entity**, by the owner's three rulings of 13 December 2026
  ([ADR 0110](adr/0110-w2b2-grouping-rules-participants-and-scratch-import-loose-ends.md)). G1: pages with the same whole
  Subject and type in the same place are one entity (Khayali's four culture pages; Vitra's and the Moon Elves' racial
  biology pages join their race), while siblings sharing only a prefix stay apart (Falkenreich's Imperial Diet, Imperial
  High Court and Nobility pages are three institutions). G2: a page whose Subject names exactly one entity of its type joins it wherever it
  sits ("Kulu Menkhet - Divine Domains & Shards" joins Kulu Menkhet), through a dropped descriptor only when its
  Reference Type is one of its type's documents ("Tianxia - Jadesong Woods - Region" stays a region). G3: inside an
  entity's subtree, its name followed by more words is a document of it (the Devlet-i Aliyye-i Mehraniye and Jabal
  al-Noor government pages; never the historical polities). Identity pages are never folded in, entities with their
  own index never merged, nothing joins across types, and a name shared across types or by several entities names
  none. The report lists every join, every declined candidate and each Reference Type's classification (the pack's
  where it says, otherwise the import's).
- **A page the type guard keeps apart is named by its own page name**: "Vitra - Racial Magic", never a magic entity
  called "Vitra".
- **Grouping rulings.** A third kind of owner's ruling gathers an index's subtree or named pages into one entity of a
  type, with other names; it beats the generic rules. Two are in `docs/rulings/wiki-rulings.json`, in the owner's
  words: Canthan is one culture (everything under the Canthan Civilisation index, and through its other names G2
  brings in "Canthan Culture - Foundations & Identity"), and Vulniras's Historical Territorial Geography page is one of
  its documents. Wiki migration 0006 lets the wiki record them.
- **Relationship participants** are found from Subjects written "A; B", "A and B", "A & B (later C)" or as a list, and
  through an identity ruling's pages ("Mehrana II al-Khalid" is Mehrana al-Azraq), then from the page's own name;
  never guessed. Relationships still short of two participants are listed with the parts that did not resolve.
- **Identity copies** on relationship pages are compared part by part: a part naming a participant counts only for
  them (Thuraiya al-Noor & Zayn al-Mulk is now reported for Zayn). Wording agrees when either contains the other once
  bracketed notes are dropped; a value is a placeholder only when it carries nothing else; copies with nobody to
  compare with are listed as "not compared", not as disagreements.
- **Chronology table rows** are paired with timeline events by the chronology check's own code, so the import and the
  check agree; rows with an empty event cell are not counted, and any row still unmatched is named in the warning.
- **The shadow comparison** reads LegendKeeper's image addresses as the import rewrote them, for images the wiki
  holds, and counts the pages that matched that way.
- `IMPORT_VERSION` is `w2b-3`: the next import writes every page and image again. No new setting.

## Unreleased — W2b.1 An image ruling by page type, and image budgets only when image code changes

- **The owner can rule for a whole class of pages.** An image-authority ruling now names either one depicted entity
  (as before) or a page type: a Reference Type and a lifecycle. It covers every image on those pages; what the images
  depict is still the page's own entity (a relationship page's art: the relationship and its participants). A
  per-entity ruling beats a page-type one wherever both apply. The import report lists each ruling with the images it
  covers and decides ([ADR 0109](adr/0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md)).
- **The owner's ruling** is in `docs/rulings/wiki-rulings.json`: images on an Authoritative Character Art page (all
  34, Nesrin Karahan's included) are approved references; images anywhere else arrive as Unreviewed.
- **CI runs the image performance budgets only when the image code changes** (a new `perf-images` job, decided by
  `scripts/ci-image-changes.ts`); the W1 and W2a budgets still run every time, and `perf` is back to a 30-minute
  limit. `check` remains the one required status and counts a skipped image job as passing only when no image code
  changed.
- **Images are sent by the bridge**, as the owner ruled; the optional Caddy arrangement is not used. The design's
  migration C now says plainly that bytes come from the snapshot store first.
- **From the scratch import (amendment A to E).** A Subject's spaced " - " is a descriptor separator (Yue Bailu's four
  pages join her; Ak-Orda keeps its hyphen), and a page joins its subject only when their types match (Falkenreich's
  constitution joins Falkenreich; its Imperial Diet stays an institution). The three subjects that failed with "No
  entity …" referred to a ruled incarnation (Mehrana al-Azraq) made only when Mehrana's own pages were written: every
  ruled incarnation is now made up front, a merged subject's references are redirected, a failure names its entity
  ids, is tried once more, and lists the pages it leaves out. A LegendKeeper image address in the words becomes the
  wiki's own image address when the image is held. Relationship identity copies that are placeholders, or list each
  participant's own value, agree; only genuine conflicts are reported (for the sweep). The owner can fetch every
  missing image through the governor at once: `POST /api/admin/wiki/images/fetch` (runbook, "Wiki images").
- `IMPORT_VERSION` is `w2b-2`: the next import writes every page and image again.

## Unreleased — W2b Images, the wiki's backups and the import's refinements

- **Every image comes into the wiki.** The import's image pass brings in the asset library, the images in documents,
  map base images and sidebar images, taking the bytes from the snapshot store first; the running bridge's shadow sync
  fetches anything still missing through the governor (the command line never fetches). Each image is stored once, as
  WebP at quality 90, or exactly as received when it is already WebP, under the fingerprint of its bytes, and never
  converted or read twice. New settings: `WIKI_IMAGE_DIR`, `WIKI_IMAGE_SERVING` and `WIKI_IMAGE_CONCURRENCY`.
- **Images are entities**: what they depict (Character Art its character; relationship art the relationship and both
  participants), their authority (Unreviewed unless the owner has ruled), outfit and period (from "Visual State /
  Period", dated only where it parses cleanly). Links between images and region notes are in the schema for the
  gallery.
- **The completeness report** (`wiki:images`, and `GET /api/admin/wiki/images`) says plainly whether every image is
  local, every image block opens a whole local file and no LegendKeeper image address remains. W3 waits until it is
  clean.
- **Images are private to the signed-in owner**, cached for a year by the browser. The bridge sends them by default;
  an optional Caddy block lets Caddy send them from disk once the bridge has granted each request (runbook, "Wiki
  images").
- **Backups.** The nightly backup copies the wiki's database too; each image goes off-site once; `restore.sh --wiki`
  and `offsite-restore.sh` check that every image the wiki refers to is present and whole before anything is
  touched. The restore rehearsal is in the runbook.
- **The owner's rulings** come from a rulings file (`--rulings`): identity and incarnations (the Mehrana ruling is in
  `docs/rulings/wiki-rulings.json`), and image authority. Incarnations are never inferred; similar characters are
  listed as candidates.
- **Subjects are resolved** past a descriptor or an alias, which explains the rise from 316 to 366 characters (pages
  W2a.2 split off by a literal Subject check); the report lists the pages rejoined and the likely splits left, and
  never merges.
- **Reads.** `wiki_impact` covers mentions, typed links, value facts, event participation and unlinked text for an
  entity, its documents and its incarnations, and says what it covered; `wiki_as_of` lists the dated events in the
  date's window; each "Unresolved Material" item becomes an open question.
- **Refinements.** Navigation Context is dropped; identity copies on relationship pages are counted as duplicates (and
  disagreements listed); mentions and links to the Universal Chronology point at the wiki's generated chronology view;
  [NAV] mentions go to the one subject where there plainly is one; targets missing from the snapshots are listed; a
  year-only Age-year is clipped to the Age; converted collections are compared by the pages they list, so a clean
  shadow comparison reads no differences.
- The import version is now `w2b-1`, so the next import writes every page again. Import into a fresh wiki file.
- [ADR 0108](adr/0108-w2b-images-backups-and-import-refinements.md)

## Unreleased — W2a.2 Links, tags, collections and the material for agents

- **Sidebar link collections become typed links.** "Dependencies" become dependency links and "Related Sources" related
  links (kept apart), each pointing at the listed page's entity, or at the document the item names. A collection whose
  title the mapping does not know is listed in the report, never guessed. Items naming the page itself, repeats and
  pages not imported are counted, and the unresolved ones listed.
- **Tags.** LegendKeeper's TAGS block cannot be read through the API, so each page's tags are read from the tree.
  Lifecycle and continuity tags (CANON and the like), placeholder tags, and race, naming culture and type tags (which
  the facts and the type already give) are dropped; the rest are imported as free tags. The report counts each group,
  and lists race or culture tags no fact gives yet, for enrichment.
- **Body collections** become lists of mentions, marked as converted from a collection. A collection that is plainly
  LegendKeeper's own list of a page's children is dropped as navigation; the report gives both counts.
- **Material for agents** is imported as readable wiki-level documents, with no entities or facts: the Design
  References pages as guides, the narrative planning pages (story map, act maps, chapter plans and the rest under
  Narratives) as narrative documents in their order and folders, and the root's other tabs as guides (named in the
  report). Mentions of them become links; `wiki_read` reads them by name.
- **Shared names.** Shenxia the continent and Shenxia the imperial state are two entities with their own addresses
  (`shenxia`, `shenxia-polity`); `wiki_entity("Shenxia")` returns both, labelled by type, and each mention goes to the
  page it points at.
- **Event pages and timeline events** are never merged; likely pairs (same name, or same date) are listed for
  enrichment.
- **A clearer report.** The summary names the unknown sidebar fields, the unmapped facts by field, the unresolved
  mentions by reason, the typed links and the tags. "2,375 created, 2,375 updated" counted each new entity twice; it
  now says how many were new, written for the first time, changed or unchanged.
- The import version is now `w2a-3`, so the next import writes every page again. Import into a fresh wiki file.
- [ADR 0107](adr/0107-w2a2-links-tags-and-material-for-agents.md)

## Unreleased — W2a.1 The import no longer files all of Arkona as governance

- **The fault.** The first real import filed 1,591 of Arkona's 1,592 pages as governance and made no entities, facts,
  events, life dates or former names. The pack lists its governance pages on the AI REPOSITORY root itself, and the
  import treated every page under a listed page as governance, so everything was. Now a page is governance if the pack
  lists it, or if it sits under the Repository Governance index; nothing inherits governance through the root, an area
  index such as Main CANON, or any page that holds canon pages. From the root, only the tabs the pack names are
  governance documents.
- **The chronology, checked on its own.** The zero events came from the same fault, but the chronology also had faults
  of its own: an event linked as `lk://documents/…` lost its participant, timeline placeholders counted as events, and
  an age-table row with no timeline event was lost with the table. Those rows now become events (dated by their Date
  cell where it can be read), placeholders are skipped, and every link form finds its page. The Universal Chronology is
  recognised from its confirmed settings. Your legacy era map on the Settings page is now the one the import uses.
- **See the plan first.** `npm run wiki:import -- --plan` shows what every page would become, by disposition and by
  type, with five examples each and a table of both, and which listed page claimed each governance page. It writes
  nothing and needs no wiki file.
- **A guard.** An import whose plan is implausible now refuses to write anything, exits with the reasons, and leaves
  no new wiki file. It refuses when governance would claim more than 5% of the pages, when no entities would be made,
  or when one disposition would take more than 90% of the pages, in a project of over 100 pages. The three limits are
  on the Settings page, under Wiki.
- **A clearer report.** "Content not imported" is grouped by block kind and reason, and the summary ends with the
  dispositions-by-type table.
- **Large blocks.** `wiki_read` serves a very large table (the real data has one of 203,688 characters) by ranges of
  rows under its header, and any other oversized block by ranges of characters, instead of cutting it off.
- [ADR 0106](adr/0106-w2a1-governance-rule-plan-and-sanity-guard.md)

## Unreleased — A3 The canon scans read the pack's rules once per run

- **The audit is quicker again.** The clean-up and legacy-date scans check, for every page, that the world they read
  is still current, and each check read the Arkona pack's rules afresh (a parse of the whole pack, then a hash): about
  1,600 times a run on the 1,500-page test world, over a third of the run's CPU. Within one scan the rules are now read
  again only when the pack, its approval or its attachment changes; everything else the check covers (the index, the
  settings, the tree, the type registry, the chronology) is still looked at every time. An audit run on that world
  takes 8.5 s of CPU instead of 14.1 s (the median of seven runs each).
- **Nothing you see changes.** Every audit finding, clean-up item and legacy date is the same as before, on every
  audit, clean-up and legacy-date test.
- **CI is quicker too.** The test files that run audits take less time on CI: F6d's and F6c's scale tests about
  104 s and 103 s instead of 201 s and 159 s, the audits' own scale test 24 s instead of 47 s
  (`test/ci-timings.json`, from CI run 48986418110; A2's figure for the audits' scale test, 47.4 s, is in too).

## Unreleased — W2a The wiki is imported, kept in step, and readable (the shadow period begins)

- **Importing Arkona into the wiki.** `npm run wiki:import` fills a wiki file from the bridge's snapshots: subjects
  become entities (a character index and its pages one character, relationship and event pages entities of their own),
  their pages become named documents, Working pages become unapplied drafts (one workstream each), governance pages
  wiki-level documents, timeline events events, renames former names, your answers and decisions rulings, and your
  retired descriptions a list. Archived pages, the Legacy Canon Archive, the Design References and navigation are not
  imported; the report lists each by name with the reason, as it lists every block, field or mention that could not
  come. Nothing is given a date it did not have: a fact with none is "possibly" true before the present, and says why.
  Running it again changes nothing unless the snapshots changed. It reads the bridge's database read-only and never
  calls LegendKeeper.
- **Kept in step.** With `WIKI_SHADOW_SYNC` on (and the wiki on), each change snapshot's pages are re-imported and each
  full snapshot is checked for drift. LegendKeeper stays the source of truth.
- **The shadow comparison.** `npm run wiki:shadow` (and `GET /api/admin/wiki/shadow`) compares every imported page with
  LegendKeeper's text and shows the first difference of each that differs.
- **Agents can read the wiki.** Seven read-only tools (`wiki_entity`, `wiki_read`, `wiki_search`, `wiki_as_of`,
  `wiki_impact`, `wiki_why`, `wiki_open_questions`) while the wiki is on; pages come as annotated Markdown, in pages of
  at most 40,000 characters. The guide tells agents to read and compare, never to write to it.
- **Images are kept for W2b** as image blocks awaiting download.
- **Fast enough.** A LegendKeeper-shaped world three times Arkona imports in about 25 seconds at under 300 MB.
- **The measurement fixed.** `npm run wiki:measure` now counts blocks inside lists, tables and layouts.
- [ADR 0105](adr/0105-w2a-structural-import-and-read-tools.md)

## Unreleased — A2 The nightly audit is as quick as before I1.4

- **The audit no longer takes twice as long.** Since I1.4 an audit run after a new snapshot (every nightly audit) cost
  more than twice the CPU time it had before: 32 s instead of 14.6 s on the 1,500-page test world. The cause was the
  clean-up scan's new check of whether a page is in-world as a whole (Yue Bailu's pages): for every page of current
  canon it worked out which character the page belongs to, and in doing so read each of the page's siblings from the
  tree again, one by one. Those reads are now made once per audit, and the run takes 15.2 s.
- **Nothing you see changes.** Every finding, clean-up item and legacy date is the same as before, on every audit and
  inconsistency test.
- **CI is quicker too.** On CI the same audit run takes 10 s of CPU (35 s after I1.4, about 12 s before), and F6c's
  10% rule takes about 3 minutes instead of 9, so it no longer needs a shard to itself (`test/ci-timings.json`, from
  CI run 48945001705).

## Unreleased — W1 The wiki's foundation, its performance harness, and a shorter CI

- **The bridge is becoming the wiki.** The design settled on 12 December is now the plan: the bridge will host its own
  wiki as the store of record for AI work, with LegendKeeper kept as your writing space and tied to it. The design
  record is kept word for word in `docs/design/W-wiki.md`; the stages and their exit criteria are in `docs/PLAN-v4.md`.
  Nothing changes for you yet: the wiki is off unless `WIKI_ENABLED` is set, and the bridge works exactly as before.
- **The wiki's store.** Its own database, beside the bridge's (`WIKI_DB_PATH`), holding entities with permanent
  addresses (old names redirect), persons and their lives, names and facts with their dates, relationships with phases,
  events, the four ways places relate, contested claims, open questions, rulings, workstreams, and documents made of
  blocks. Changes are revisions: applied whole or not at all, refused only when someone else changed the same block or
  fact (named), each one revertible even after later edits, with overlaps turned into questions rather than overwritten.
- **Time.** Dates keep their precision (exact, month, year, approximate, between two dates, at or after an event,
  unknown). Facts tied to an event move with it. "As of a date" answers true, false, possibly (saying why), unresolved
  or contested, never more certain than the record. A calendar change that removes a date asks you about it and never
  moves it.
- **Measuring Arkona.** `npm run wiki:measure` on the server counts pages, documents, blocks, text, images, facts and
  chronology events from the snapshots, read-only, printing numbers only (command in `docs/PLAN-v4.md`).
- **Performance budgets.** A generated world three times Arkona's estimated size, and a test for each budget
  (`npm run test:perf`, and its own CI job): every budget passes with a wide margin.
- **Shorter CI.** The test shards are balanced by how long each test file takes, nine of them instead of four, and
  installed packages are cached. The first run on this plan took 8.2 minutes in all, its longest shard 8.0.
  One test file (F6c's 10% rule, two to three times slower since I1.4) takes 8 to 10 minutes alone and has a shard
  to itself.
- [ADR 0104](adr/0104-the-bridge-becomes-the-wiki.md)

## Unreleased — I1.4 Lessons of the first full sweep and clean-up runs

- **Fix never pastes an explanation.** A retired description now has a **replacement term** (optional: a drop-in such
  as "Mehrana al-Azraq" or "Qishen", at most four words, no sentence punctuation) and an **explanation** (what replaced
  the terms, for you and the agents, never written into a page). Fix substitutes only the replacement term; with none,
  the item has no Fix and waits for the sweep's correction or your Edit and apply. Your existing declarations were
  converted: every replacement is now the explanation, and the term too where it was a drop-in.
- **A name is not a retired term.** Declaring "Velara" (the name of a current page) is refused; you can still keep such
  a term after a confirmation.
- **"Fixed" means every passage.** A report with five losing passages stays open, "2 of 5 corrected", until each is
  corrected. Reports marked fixed too early are open again.
- **Better names and dates.** "Not applicable – …" and sentence-like values are never names; "Velara" no longer matches
  inside "Velara-born" or "Velara Annals". "Azaakh 22nd" with no year takes the year of an earlier date in the passage,
  or is _partial_, never invalid; "Jehet 11th–18th, 4A 424" is read as a range; "Azah 19th 4A 51" is valid with a style
  note.
- **Owner pages are subjects.** Velara, Dar al-Khuld or any current polity, place, institution, event or conflict can be
  prioritised and reported on (`owner:<page id>`).
- **Stale page titles.** New audit finding "Page text cites another page by a title it no longer has", with **Apply
  fix** writing the current title (one job, If-Match). "(formerly …)" mentions are left alone.
- **The clean-up stops where the retained account ends.** It runs on only through other retained headings and "Late …
  State" sections; "Offices and Ranks" after them is current canon.
- **The Bailu rule counts the page.** Every page of Yue Bailu's set is in-world, "Bailu" alone counts, and a proposal
  resting only on "rewrite" there is refused.
- **Readable proposals and questions.** A clean-up proposal has a one-sentence summary, an optional question and a
  short context, and shows what it removes as it reads on the page: headings, paragraphs, lists, each cut struck
  through in its block. A question is one sentence of at most 200 characters with a context of at most 300, its sides
  under their labels, each side's passage shown as its block. Over-long text from an agent is refused with how to
  shorten it.
- **`read_document`** with `section` and `format: "json"` returns that section's raw blocks.
- **Disable and Remove** work on every declaration, whatever it holds; the tool's and the dashboard's limits agree.
- Migration 5770. [ADR 0103](adr/0103-i14-lessons-of-the-first-full-sweep.md)

## Unreleased — I1.3 Questions you can answer and action; clean-up writes LegendKeeper accepts

- **Answer a question three ways.** **This side is right** beside each side, **Both stand: not a conflict**, or
  **Something else** in your own words. Each is your decision, recorded with your words, and it beats every rule the
  agents follow.
- **Each losing passage is corrected on its own.** After "This side is right", the item reads "answered: awaiting
  corrections" and lists every losing passage, on whatever page, with **Fix…** and **Edit and apply…** (pre-filled with
  the correction an agent filed). Its subject goes to the front of the sweep, and the next sweep files the corrections
  (`inconsistency_report`'s new `answering`, basis owner). The item closes when every passage is corrected or changed
  on its page, your edits in the app included. "Something else" sends the agents your text to act on.
- **A side always shows its passage.** Agents may cite any passage in current canon (a ruling page that never names the
  subject included); a passage off current canon is refused (`PASSAGE_NOT_CANON`).
- **Dismiss is gone.** **Not a conflict** is never raised again; **Not now** closes the item until a passage changes.
  Both have tooltips. Everything you dismissed before is now Not a conflict.
- **Clean-up writes LegendKeeper accepts.** Every edit is tidied (runs merged, empty runs and containers dropped, rule
  separators left dangling by a cut removed; unsupported blocks always kept) and checked before it is sent. If
  LegendKeeper still refuses, the proposal is open again with the block and why, and Edit and apply opens that block.
  Proposals that failed with INVALID_CONTENT (Ayullid Caliphate - Polity among them) are open again.
- **No more junk items.** The items a clean-up would lose are found block by block: headings are not items, words are
  never joined across lines, and nothing is listed twice ("Original Non-current Sources Retained" and friends are gone).
- **Run this check now counts your app edits**: it reads the pages updated since the snapshot live first, or takes a
  change snapshot of them when there are more than `AUDIT_RECHECK_MAX_PAGES`.
- Migration 5760. [ADR 0102](adr/0102-i13-answers-corrections-refused-writes.md)

## Unreleased — A1 Re-check works for multi-page findings; the button only where it works

- **Re-check reads every page a finding involves.** Each finding code says which pages: a link's target, an
  ordering's neighbour and its parent's listing, a story's acts, chapters, maps and plans, the governance pages. They
  are read live, the check that made the finding runs again over them, and the finding is still there or gone.
  Governance findings re-check too.
- **New setting `AUDIT_RECHECK_MAX_PAGES`** (default 25, Settings → Audits and automation): the most pages one re-check
  reads. Above it the dashboard offers **Run this check now** and says why.
- **Run this check now**, for findings no page set can re-check (chronology, assets, consistency, chronology prose,
  retired descriptions, write outcomes, undated events): runs the check over the current snapshot with the pages the
  bridge wrote since read live. Chronology findings run the chronology check itself.
- **The button only where it works.** The findings API and `audit_findings` return `recheck: {mode, pages, reason}` on
  every finding; a finding with nothing to run shows its reason as a tooltip and no button. No message tells you to
  wait for a snapshot where an action exists.
- A test now guards the layered lists' defaults: changing one without recording the previous list as an earlier
  generation fails with instructions. [ADR 0101](adr/0101-a1-recheck-multi-page-findings.md)

## Unreleased — C1.2 List settings layered over their defaults

- **Your list settings no longer freeze the defaults.** `CLEANUP_PHRASE_PATTERNS`, `CLEANUP_HEADING_PATTERNS` and
  `RETIRED_TERM_STOPLIST` are stored as your additions (each with an optional note) and removals over the built-in
  defaults. The list the bridge uses is the defaults less your removals, then your additions. Defaults added in code
  reach you at once.
- **Converted for you, once.** At the first start, a stored full copy becomes additions and removals, judged against
  the defaults it was saved with, and each conversion is in the audit log. Your `CLEANUP_PHRASE_PATTERNS` (the defaults
  plus two System patterns) becomes exactly those two additions, with nothing removed: C1.1's new phrases now apply,
  and its retired `pre-rewrite` is dropped from the list.
- **The Settings page** shows each such setting in three parts: the built-in defaults (Remove / Restore), your additions
  with their notes, and **New since you last looked** (Acknowledge), plus the effective list, read-only. The Settings
  entry in the navigation has a badge while anything is new.
- **Scalars**: a setting you overrode whose default has changed since shows "the default changed from X to Y since you
  set this" until acknowledged. Its value is unchanged.
- Consumers (the clean-up scan, the write-time lint, the retired-term checks) read the effective list through one
  helper, `effectiveList`. [ADR 0100](adr/0100-c1-2-layered-list-settings.md)

## Unreleased — C1.1 Automatic edits on formatted text; every dashboard item actionable

- **Formatting no longer stops a change.** One editor now serves every automatic change to prose: the clean-up's cuts,
  every Fix on the Inconsistencies page, legacy-date Accept, Pick the right value's sentence edits and the chronology
  prose fixes. A sentence across bold dates, italics, links or mentions is cut or corrected in place: the formatting
  stays, a mention whose name survives stays, one whose name goes is removed whole and listed. Inline icons are never
  cut. `NOT_ONE_PIECE` is gone; `cleanup_apply` has a `dryRun`.
- **Edit and apply.** Where the bridge still cannot plan a change, the dashboard opens the block as Markdown with the
  suggestion pre-filled and the reason, and writes your text as one job with If-Match and Revert. Blocks holding an
  inline icon are shown read-only (only the LegendKeeper app can change them). No dashboard message says "by hand" or
  names an agent tool on these paths.
- **Negated retired mentions** have Remove, Edit and apply, Intentional and Dismiss, and appear in the clean-up as the
  same item. **Not design history** (this page or everywhere) settles both and is listed under Exclusions.
- **Whose sentence it is**, placeholder names ("Undefined", "None established", "N/A" …) never names, and shared offices
  (Hanimsultan, Sultan, Valide Sultan …) never one person.
- **Large subjects**: `inconsistency_subject_context` no longer times out deep into a subject with thousands of passages
  (each passage's changedAt is worked out once from a cached history), and takes `page`, `where` and `term` filters.
- **Clean-up detection**: no bare "Provenance"; retained accounts carry over to the sections after them; new headings
  and phrases ("author-facing", "the discarded", "is retired" …); "rewrite" is in-world beside Yue Bailu, and otherwise
  only proposed.
- Items that failed with the old split or by-hand errors are open again after the upgrade. Migration `5750`.
  [ADR 0099](adr/0099-c1-1-edits-on-formatted-text.md)

## Unreleased — R1 System mechanics retired

- **The System's mechanics are gone from the bridge** ([ADR 0098](adr/0098-system-mechanics-retired.md)). Removed: the
  progression engine and its ledger, Skills System Records, the Skill Tree Builder and agents' suggestions for it; the
  ten tools `progression_read`, `progression_plan`, `progression_commit`, `progression_reconcile`,
  `read_system_ledger`, `append_system_ledger`, `skill_tree_list`, `skill_tree_nodes`, `skill_tree_node` and
  `skill_tree_suggest`; the dashboard's Skill Trees pages and the **Progression** navigation group; the System
  Statistics group write; and eight settings (`PROGRESSION_LEDGER_DOCUMENT`, `PROGRESSION_LEDGER_FORMAT`,
  `SYSTEM_STATISTICS_GROUP_WRITE`, `PROGRESSION_NATIVE_JOB_WAIT_SECONDS` and the four `SKILL_TREE_*`). The tools version
  changes: 90 tools by default, 124 with every tool, 213 with the per-operation tools. The System stays in the lore;
  the last commit with its mechanics is `d82e812`.
- **Archived before it is dropped.** At the first start (or `npm run db:migrate`) every row of the System's tables is
  written to `archives/system-v1-<UTC timestamp>.json.gz` beside the database, with a manifest of each table's rows and
  schema, read back and counted, recorded in the audit log (`system_mechanics.archive`, with its SHA-256) and copied
  offsite with the next backup. Only then does migration `5740` drop the tables. If the archive fails, the bridge stops
  before dropping anything and says why. A database without System rows writes no archive.
- **Kept, under plainer names:** `set_meter`, `read_infobox` and `set_infobox_row` work as before. The meter style
  table is now `meter_styles` (rows kept) and `HIDDEN_DOCUMENT_NAME` is unchanged.

## Unreleased — I1.2 Inconsistency sweeps that decide; legacy era dates; current-canon clean-up

- **Fix tells the truth.** A Fix shows **fixing** while its job runs and **fixed** only once the job finished and its
  write was read back; a failed job puts the item back to open with the error. Your decisions now hold by the passage's
  words, so they survive a block being re-made or the same words moving.
- **No more "Unestablished" names.** Placeholder values (Unknown, Unestablished, None, punctuation) are never a
  subject's name or key, in the sweeps, the retired descriptions or arkona_consistency. **The sweep digests change once**
  for the subjects that had such a name, so they come due once; every other subject keeps its digest. Digests stored
  before the upgrade are worked out again in the background (the stored digests now carry their scheme), never served.
- **Agents decide, the bridge checks.** A report says what it is (stale, authority outdated, contradicts itself, no
  authority page, or a question for you) and what decided it (the newer passage, the valid date, the canon date, the
  consensus, or the authority page). The bridge confirms each against its own evidence (each passage's changedAt from
  the snapshots, each date read by the calendar, every name a subject goes by) and refuses what it cannot confirm, two
  names of one person reported as two sides, and figures that may be a total of the other side's (48,000 = 2 × 24,000)
  until the agent checks. Questions are capped per run (`INCONSISTENCY_QUESTIONS_PER_RUN_MAX`, 10). The pane shows the
  decided side first, with **Flip**, **Answer…** for questions, the sums warning and **Sweep first**.
- **Agents declare what they retired** when they rewrite (`inconsistency_declare_retired`, checked against
  `RETIRED_TERM_STOPLIST` and `RETIRED_TERM_MIN_LENGTH`), and find candidates from an earlier snapshot
  (`inconsistency_retired_candidates`). You see who declared each, and edit, disable or delete it.
- **The queue's order**: subjects you or an agent put first, then those whose authority pages changed, then those never
  checked, then those changed elsewhere (`inconsistency_prioritise`).
- **Legacy era dates** in current canon are found every night and converted through the calendar (`LEGACY_ERA_MAP`:
  2E, 3E and 4E relabel; 1E counts back from the start of the Third Age, so 1E 160 is 2A 74,840). Claims are suggestions
  you accept on the Inconsistencies page's **Legacy dates** view (one by one or in bulk); provenance goes to the
  clean-up. Tools `legacy_dates` and `legacy_date_set_kind`.
- **Current-canon clean-up.** The nightly scan finds design history in current canon (headings and phrases you can set:
  `CLEANUP_HEADING_PATTERNS`, `CLEANUP_PHRASE_PATTERNS`). Agents trim sentences and clauses directly (`cleanup_apply`, up
  to `CLEANUP_SMALL_EDIT_MAX_WORDS` words, one job with Revert, under the "Current-canon clean-up" workstream) and
  propose anything larger (`cleanup_propose`) for you on the new **Clean-up** page (Quality); every name, date and figure
  a removal loses must be accounted for. `CANON_ONLY_LINT` (warn by default) flags writes that add design history.
  Caps: `CLEANUP_EDITS_PER_RUN_MAX` (30), `CLEANUP_PROPOSALS_PER_RUN_MAX` (15).
- **Never in the bridge's way.** The legacy-date and clean-up scans use the sweeps' cached world (I1.1), a page at a
  time, sliced: a tool call waits for one page at most.
- Nine new tools (134 bridge tools; 223 with the per-operation tools), the guide's "Inconsistency sweeps" rewritten
  with the deciding rules and a new "Current canon only" section, migration `5730`.
  [ADR 0097](adr/0097-i12-deciding-sweeps-legacy-dates-cleanup.md)

## Unreleased — I1.1 Inconsistency sweeps no longer block the bridge

- **The sweeps never hold the bridge.** On 8 December the nightly sweep's `inconsistency_sweep_queue` took 35 s and each
  `inconsistency_subject_context` 6–43 s, holding the event loop for seconds at a time (a dashboard page waited 15.6 s).
  The work is now sliced: no stretch runs much past 20 ms.
- **Worked out once.** The consistency world and the subjects are kept until something they depend on changes; each
  subject's passages are cached by a fingerprint of what they depend on, so paging through a context reads them once
  and a page's change recomputes only the subjects it may name. The cache is bounded by a new setting,
  `INCONSISTENCY_CACHE_MAX_PASSAGES` (default 50,000 passages, about 25 MB).
- **Digests in the background.** Each subject's digest is worked out after the full-text index changes (or a retired
  description does) and stored (migration `5720`), so the queue is a quick comparison with the checks. A restart keeps
  them.
- **One at a time.** The `inconsistency_*` calls of one project run one after another: parallel calls wait their turn
  instead of piling up, and the second caller of a subject gets the first one's answer.
- **The same answers.** The queue, the context and the digests are exactly those of before, so every subject an agent
  marked checked stays checked. On a synthetic world of 300 subjects the whole queue went from 14.8 s to 2.6 s cold and
  8 ms warm, and the longest stretch from 581 ms to 29 ms.
  [ADR 0096](adr/0096-i1-1-inconsistency-sweeps-off-the-event-loop.md)

## Unreleased — P1 The test world as a background sandbox

- **One world for agents.** A project marked as a sandbox (the test world) is now invisible to agents. `list_projects`
  omits it, and every tool refuses it, by name or id, exactly as it refuses a project that does not exist
  (`UNKNOWN_PROJECT`, with only the visible names in `registered`). A write must name its project only while more than
  one project is visible to agents, so with Arkona alone `project` is optional and defaults to Arkona. The parameter
  stays on every tool; the tool descriptions, the server instructions and the bridge guide no longer tell an agent to
  name a project.
- **No background work for it.** No scheduled or manual maintenance job, budget sample, change snapshot, nightly full
  snapshot, audit, full-text index update, inconsistency sweep queue entry or chronology automation runs for a sandbox
  project, and **Run now** for it alone is refused (`PROJECT_IS_SANDBOX`). Snapshots, findings and backups it already
  has are left to expire; nothing is deleted. The tree and asset tree's write-path re-reads, the bridge-wide image
  sweeps and the offsite backup are kept (see the ADR).
- **The scripts are unchanged.** The sandbox, soak, spike and rehearsal scripts, a snapshot rehearsal included, work
  exactly as before and make every check they made. Each now stamps when it last used the project.
- **One world on the dashboard.** The project switcher, the Overview, the budgets, the Review and proposal counts and
  the per-project pages list only the other projects. The Projects page keeps a small **Test world (sandbox,
  background)** section: its name, sandbox status, when the sandbox tooling last used it and its existing controls.
- **Visible to agents** (new project setting `visibleToAgents`, off by default; only for a sandbox project): a
  temporary, audited opt-in for a rehearsal you ask an agent to run on the test world. The time it was switched on is
  recorded, and a notice shows on every dashboard page while it is on. It lifts only the agents' view; background work
  still never runs. Migration `5710` adds `agent_visible_since` and `sandbox_last_used_at` to `projects`.
  [ADR 0095](adr/0095-p1-test-world-background-sandbox.md)

## Unreleased — I1 Inconsistencies

- **Retired descriptions.** You can now record, on the new Inconsistencies page, that some terms no longer describe a
  subject (Mehrana's "blonde" and "blue-violet"), naming the pages that say so. A new nightly audit category,
  `retired_descriptions`, finds every sentence about that subject that still uses a term.
  - `retired_description` marks a plain mention; `retired_description_negated` marks a negated one ("not blonde").
  - Only sentences that name the subject count: never a pronoun's, never another person's.
  - The authority pages' own "this is retired" statements are skipped.
  - Archived, Legacy Canon Archive, Design References and pre-rewrite text are left out.
- **Sweeps by agents.** Five new MCP tools let an agent sweep the repository subject by subject and report what it
  finds. No tool edits a page. They cost no LegendKeeper requests.
  - `inconsistency_sweep_queue`: the subjects due, with a cursor; a subject comes back only when a passage naming it
    changes.
  - `inconsistency_subject_context`: a subject's authority pages and every passage naming it, from the full-text index.
  - `inconsistency_report` (write scope): one inconsistency with its passages, a suggested correction and the
    reasoning. A duplicate of an open, intentional or dismissed item is refused, and so is a report past the per-run
    cap, a new setting: `INCONSISTENCY_REPORTS_PER_RUN_MAX` (default 20).
  - `inconsistency_mark_checked`: marks subjects as checked.
  - `inconsistency_decisions`: your decisions, for the agent to read.
  - The bridge guide has a new section, "Inconsistency sweeps".
- **The Inconsistencies page** (Quality) lists the consistency check's findings, the retired descriptions' findings and
  agents' reports together. You can filter by subject, source and state, and each item shows its passages side by
  side with the authority.
  - **Fix**: you edit the suggested correction and confirm; the bridge applies it as one job with If-Match, on the
    Review page with Revert.
  - **Intentional** (with a note) and **Dismiss**: the item is never reported again.
  - Every decision is audited. [ADR 0094](adr/0094-i1-inconsistencies.md)

## Unreleased — M1 Map pages in the Arkona pack

- **Map pages.** Each mapped area (Arkona, each continent) has one map page, `<Area> - Map`, Reference Type Map
  Reference (now in the Place vocabulary), made with `arkona_create_owner` (`type: "Map"`, `name` the area, `home` the
  area's index) from `[BSRC] AI Map`. The bridge fixes its name, Reference Type and Subject, puts the area's World or
  Continent Reference first in its Dependencies, and places it directly after that Reference (Arkona's beside
  `Arkona Geography - World`). One per area. `create_resource` and the other generic creation tools steer a map page
  to it; `arkona_create_territory` makes none.
- **`add_map_tab`**: a map tab on a map page in one job. The name is checked (`Geography`, `Regions`,
  `Political - <date>` read whole by the chronology's calendar, or a thematic name). Every tab gets the page's one base
  image by asset id (only the first tab takes `image`). The tab goes in the governed order: Main, Geography, Regions,
  political tabs by date, then thematic tabs. `copyFrom` copies every feature of another map tab, on this page or
  another, onto the same image and reads each one back. A new setting, `MAP_TAB_COPY_MAX_FEATURES` (2,000).
- **Moving a map.** LegendKeeper's API cannot move a document between pages, so a map is recreated with
  `add_map_tab` and `copyFrom`, and the original is left in place. Arkona's map ("Arkona Map" on Arkona Geography -
  World) is planned to move to `Arkona - Map` as its Geography tab, following
  [runbook-arkona-map-move.md](runbook-arkona-map-move.md). The move has not been run. Label sizes cannot be copied.
- **The audit's `maps` category** (report only): `map_page_name_nonstandard`, `map_tab_name_nonstandard`,
  `map_tab_date_unreadable`, `map_tabs_mixed_images`, `map_political_region_unlinked`. The ordering check (and its
  fix) places a map page after its area's Reference. The chronology cross-check is left for M2.
- The Arkona seed is now `arkona-2026-12-03-m1`. It pins Source Formatting's "Maps" and "Reference Type Scope Notes"
  (both live: the approval is refused while either heading is missing) and maps the `map` template role to
  `[BSRC] AI Map`. The owner approves it on the Packs page. [ADR 0093](adr/0093-m1-map-pages.md)

## Unreleased — v3 F15.3 (investigation)

- A new opt-in sandbox check, **`block-versions-f15-3`** (written, not run on LegendKeeper): whether the version a block
  write answers is the document's version afterwards, and whether a chained If-Match is accepted, for `updateBlock`,
  `insertBlock`, `deleteBlock` and `moveBlock`, each with and without a mention (raw, and as one engine job). Prints a
  table; NOTED rows are facts, not failures. Its audit of every chained block write is
  [docs/reviews/F15-3-block-write-chains.md](reviews/F15-3-block-write-chains.md). The job engine is unchanged (F15.2's
  unchained Main writes stay); the fix for the chains it left follows the owner's results.

## Unreleased — T2 Skill trees: agents draft the blank nodes, the owner approves

- Four MCP tools for agents, on the bridge's own database (no LegendKeeper request, no budget): `skill_tree_list`,
  `skill_tree_nodes` (filters and paging) and `skill_tree_node` (a node's whole context) at scope read, and
  `skill_tree_suggest` (content for a node or up to 20, or a question) at scope write. A suggestion is kept beside the
  tree and never changes it; the engine checks it first (the category's format, then the whole tree with the node
  filled) and a refusal names its rule. No tool approves.
- In the builder: nodes with open items marked on the canvas, a count in the toolbar, a Review tab listing them by
  region and agent, and each node's review: the context, every suggestion beside the current content with its
  rationale, Approve, Edit and approve, Reject with a note, and answers to questions. Approving is an ordinary,
  undoable change of the owner's, saved by the autosave (history, export and digest as for any edit); the builder
  polls for new items without touching unsaved work. The Skill Trees list counts each tree's open items and lists
  them across the project.
- A tree's description and each region's note, for agents. A new setting, `SKILL_TREE_OPEN_SUGGESTIONS_MAX`
  (5,000). The bridge guide's new section "Skill trees". [ADR 0092](adr/0092-skill-tree-agent-suggestions.md) ·
  [Dashboard guide](dashboard.md#reviewing-agents-suggestions-t2-adr-0092)

## Unreleased — T1 Skill Tree Builder

- A new dashboard page, **Progression › Skill Trees**, to design skill trees on a canvas in the style of a passive tree:
  pan, zoom, multi-select, drag, link by dragging, undo and redo, copy, paste and duplicate of clusters, search, a
  minimap, and a palette of every node category and root type. Groups with concentric orbits, snapping to orbit
  slots and arcs between nodes on one orbit; regions as tinted zones. Smooth at 3,000 nodes and 4,000 links.
- Stat nodes are configured on the spot (one configuration for a whole selection); a stamping tool places N linked
  nodes along an orbit. Abilities, improvements, signatures, System nodes and Masteries are placed as typed blanks
  with a note, for agents to fill later (T2).
- Every change is checked by the engine's own rules (`skills-v2` by default): problems on the canvas and in a list,
  blanks as incomplete rather than errors, totals by region and status, and the cheapest path from each root.
- Drafts autosave to the bridge's database (and so its backups) with a revision lock, keep a history to go back to,
  and import and export as JSON with the definition and layout apart; layout never changes the digest. Nothing is
  sent to LegendKeeper. New settings: `SKILL_TREE_HISTORY_INTERVAL_SECONDS`, `SKILL_TREE_HISTORY_MAX`,
  `SKILL_TREE_MAX_ELEMENTS`. Importing over a tree first previews the file's check (errors, warnings, incomplete
  blanks and counts), with Replace or Cancel. [ADR 0091](adr/0091-skill-tree-builder.md) · [Dashboard guide](dashboard.md#skill-trees-t1-adr-0091)

## Unreleased — F15.2 Chronology document ranks and chained Main writes

- **Document ranks.** LegendKeeper's document ranks are plain strings in code-unit order (the live Universal Chronology
  page's are `P T Y ^ a de e i n r t v y | }`), not base-62 fractional-indexing keys, so the map helper refused to place a
  document between `de` and `e`. A new helper (`src/tree/rank-between.ts`: `rankBetween`, `documentRankAmong`) finds any
  string strictly between two neighbours, or after the last, extending the key only when it must, preferring letters and
  digits, never equal to a neighbour and never ending in `0`. The tab fix and the split's placement use it; the map
  helper is kept for map features. Resources are placed by LegendKeeper itself (`after` / `before`), so they need none.
- **Chained Main writes.** A relabel of the Archon Age failed on its second write to the Main document (VERSION_CONFLICT:
  the second `updateBlock` was sent the version the first had been sent). Every Main write after the first in a job (the
  chronology job's label and count writes, and the split's Main rows) now reads the document's version itself inside the
  lock the job holds, instead of chaining from the previous block write's answer; the first still carries the check's
  version (a proposal's capture). Any number of label and count writes on one Main document now succeed in one job.
- **A failed relabel is re-runnable.** Re-applying the finding skips the links already labelled (as before), and a new
  relabel of the age supersedes a stopped relabel's record instead of waiting for it to be marked resolved.

## Unreleased — F15.1 Chronology link labels and tab order

- Every Main row the bridge writes (a split, a re-split, a confirm, a count update, the wrong-part fix) labels its table
  link with the table document's name and its timeline link with the timeline document's name, rather than the page's.
  A new finding, `chronology_main_link_label`, with a one-job repair that relabels an age's rows and changes nothing
  else (never a target, a count or an Age cell). Each plan and check reads the page's documents once more.
- A split places each new part directly after the part it came from, in range order. A new finding,
  `chronology_parts_out_of_order`, with a one-job repair that puts an age's parts in range order right after its first
  part and moves no other document. A document's place is its `rank` (`updateDocument`); if no rank can be worked out
  the repair refuses (`RANK_UNUSABLE`) and writes nothing. Both codes are Propose by default. The count fix of a single
  part of a split age no longer conflicts. [ADR 0090 amendment 1](adr/0090-v3-f15-chronology-ages-in-parts.md#amendment-1-v3-f151-3-december-2026-main-link-labels-and-the-tab-order-of-the-parts)

## Unreleased — F15 Chronology ages in parts

- An age's chronology table can be split by year into parts, each a document on the Universal Chronology page
  (`Fourth Arkonan Age - Table (4A 1 to 4A 380)`, the last `… (4A 381 onwards)`) with its own Main row, count and table
  link, all on the age's one timeline. Ages never split, and their stored settings, are unchanged.
- The chronology check measures each table as LegendKeeper's document limit applies and reports a table nearing it
  (`chronology_table_size_warning`, past 400 KB) or due to be split (`chronology_table_split_due`, past 500 KB). The
  Chronology page shows every table's size.
- "Plan the split" proposes cuts at year boundaries (about 300 KB or 350 rows a part), shows each part and the cost, and
  lets the owner move the cuts before approving. The split is journalled and resumable: the new parts are made and
  verified, the events and Main rows moved, and only then are the moved rows removed from the original, which is
  renamed last. The age's automation, repairs and timeline tools wait while it runs.
- Every chronology path reads all of an age's parts. A row in the wrong part is a new finding,
  `chronology_row_in_wrong_part`, with a one-job fix. Four new settings in the Chronology group.
  [ADR 0090](adr/0090-v3-f15-chronology-ages-in-parts.md) · [Runbook](archive/runbook-chronology-split.md)

## Unreleased — K5 Skills v2

- New Skills ledgers default to v2. Existing v1 pins, the v1 digest and the Gate 2 zero-write replay are unchanged.
- V2 floors calculated XP, effective attributes and pool maxima, and shows only whole current resource points.
  It accepts additive percentage bonuses to maxima and preserves exact recovery and debit accounting.
- New builds use the canon racial arrays or an immutable Nephilim or Devil variant. K6 will supply durable
  variant storage. [ADR 0089](adr/0089-skills-v2.md) · K5 guide (removed in R1; at `d82e812`)

## Unreleased — K4.2 Skills XP display and promotion verification

- System Statistics and the Skills infobox show exact XP into the current interval and its cost, with digit grouping
  and `At cap` at the active cap. Fractional XP carried through ascension is shown exactly. The `skills-v1` rules,
  digest and stored ledger are unchanged.
- Regime is managed only in the Skills infobox. A legacy sidebar Regime row is ignored and left untouched.
- Old Progress text appears as expected drift in the author view of `progression_read`. Review it with
  `progression_reconcile` and pass the returned owner decision token as `restoreProjection` to update the display.
- `promote_page` refreshes a contradictory destination listing once when a direct read supports a stale-listing
  diagnosis. Both neighbours and the planned fields must still match. No write is retried.
  [ADR 0035 amendment](adr/0035-page-lifecycle.md#amendment-k42-promotion-read-back).

## Unreleased — Purged pages and sibling placement

- Tree passes check the live parent listing when a page returns a validation error. Purged pages are removed and
  logged as deleted. Pages still listed are marked stale with guidance for the owner.
- Bridge-planned creates skip stale and unconfirmed siblings. A rejected placement anchor triggers one live listing
  and one revised attempt. [LegendKeeper API quirks](lk-quirks.md#purged-resources-can-return-a-rank-validation-error)

## Unreleased — Narrative pages in the repository tree

- Unprefixed descendants of the approved pack’s Narratives indexes have kind `narrative`. The Tree page counts them
  under Narrative pages, `search` accepts `kind:narrative`, and the unclassified audit leaves them out.
- Migration `5500` keeps the stored tree. On start-up the bridge classifies existing pages from their stored ancestry.

## Unreleased — Progression native layer

- Failed Xiulian pillar attempts award nothing and can be recorded before choosing a Xiaolou or supplying a split.
- Sidebar properties have bridge-computed versions. `set_meter` preserves sibling items and display flags. `read_infobox`
  and `set_infobox_row` address named rows. The optional one-write System Statistics path defaults to off.
- `read_system_ledger` and `append_system_ledger` use a hash-chained event document with verified conditional appends
  and a table fallback. Migration `5400` stores removed meter styles. Hidden documents stay in backups and can be read
  with an audited `read_document` reveal. The settings and live probes are documented below.

[Ledger format](adr/0085-progression-ledger.md) · [Hidden documents](adr/0086-hidden-documents.md) ·
live probe steps (removed in R1; at `d82e812`)

## Unreleased: consent hand-off for Gemini (Chrome's form-action on a redirect chain)

[ADR 0008 amendment 2](adr/0008-chatgpt-as-a-client.md). No migration, no new setting.

- **Gemini's consent no longer stalls.** Approving the connection answered `303` to Google's callback, which redirects on
  to another origin; Chrome blocked that hop against the consent page's `form-action`, so the browser stayed on the
  page and a second click was refused. A client that is not Claude, ChatGPT or loopback now gets a `200` hand-off page: a
  meta refresh and a "Continue to <client>" link to its redirect URI, with `form-action 'none'`. The code is unchanged
  (single use, same lifetime); Claude, ChatGPT and loopback keep the `303`.
- Every page's `form-action` now names the bridge's public origin beside `'self'`.
- The error for a consent request already answered or expired names the application instead of "Claude".

## Unreleased: Gemini's OAuth registration, and deleting a profile

[ADR 0008 amendment 1](adr/0008-chatgpt-as-a-client.md#amendment-1-30-november-2026-geminis-callbacks-and-a-registration-keeps-the-redirect-uris-it-can),
[ADR 0081 amendment 6](adr/0081-v3-f12-direct-writes-review-safety-net.md#amendment-6-30-november-2026-the-owner-deletes-a-profile).
One migration (`5300`, which rebuilds `agent_profiles`); no new setting.

- **Gemini connects.** The consumer Gemini app's custom MCP apps register dynamically with six redirect URIs on three
  Google hosts; the bridge refused the whole registration ("The Google redirect URL was rejected by the server"). It now
  accepts `https://oauth-redirect.googleusercontent.com/(r|a)/<id>` (the production host only; the sandbox and test hosts
  stay refused, and can be added as exact URIs in `OAUTH_EXTRA_REDIRECT_URIS`), and a registration **keeps the allowed
  URIs and drops the rest**, refused only when none is allowed. Every dropped URI is logged
  (`client.registration_rejected`, `dropped: true`). Authorisation still needs an exact match against the kept URIs.
  **This applies to every client:** a registration of an allowed URI beside a disallowed one used to be refused whole.
- A profile kind `gemini`, suggested for that host and shown as Gemini.
- **Delete a profile.** A Delete button on the Clients page (enabled only with no active connection), behind the
  authenticator code and a confirmation. A soft delete: the profile is hidden, and the journal, the audit log
  (`profile.delete`) and revoked connections keep its id and label. The default token profile, `claude-code`, can be
  deleted and is recreated when a new token or local client needs it.

## Unreleased: category_home_mismatch, the false findings

No migration, no new setting. The pack's new seed `arkona-2026-11-29-homes` is offered as a new version: **approve it on
the Packs page** (the owner types' homes changed), then run the audit again.

- A source whose parent is an index with no role of its own (a specialist or subject index) counts as in the nearest
  home above it, at any depth, up to the first index that has a role.
- A source that is the subject of its own index (`Al-Akkar - Continent`, `Naida - Divine Realm`, the Realmship pages) is
  judged by that index.
- Nation role homes added to the owner types (Polity, Law, Institution, Military, Technology, Equipment, Material,
  Magic, Programme, Education, Ceremony, Religion), the `<Nation> - Cultures` variant, Divine Realms at any depth with
  their own category indexes, the Setting Framework's world-level homes, and two pages placed by name.
- The Audits page: **Acknowledge all shown (N)…**, with a reason and a confirmation that states the count.

## Unreleased: v3 F14.2, the prose check's false findings for the author

[ADR 0084 amendment 2](adr/0084-v3-f14-chronology-prose-clean-up.md#amendment-2-29-november-2026-v3-f142-the-second-live-run-the-false-findings-for-the-author).
No migration, no new setting.

- "Could be either" is settled from the event's words: the row whose event shares the mention's rarer words wins when
  it scores at least twice the other; a current win is no finding, an old win is an old date (fixable as before); a
  year holding a current row stands as current unless a moved row clearly wins. The review message names both events.
- An abbreviated range end (`2A 74,488–493`) is read with its start's leading digits (it was read as the year 2A 493);
  a range that still ends before it starts is by hand; a range holding a current row is never "interpolated".
- The reader takes ranges with `to`, `until` and `through`, a day list with no year (`Umbaeos 1st, 17th and 35th`) and
  a decade (`4A 130s`); a date in an era the calendar does not have says so (“‘3E’ is not one of the calendar’s eras”).
- The age tables' description cells are checked ("row N, description"), for review only: the prose fix never writes
  into a table.
- Coverage: "N table description cells", "resolved as current N", "abbreviated ranges read N".
- After deploying: nothing to rebuild (the map stays); run the prose check again.

## Unreleased: v3 F14.1, the prose check's first live run

[ADR 0084 amendment 1](adr/0084-v3-f14-chronology-prose-clean-up.md#amendment-1-29-november-2026-v3-f141-the-first-live-run-three-rules-that-over-reported).
No migration, no new setting. Every rule compares at the mention's own precision:

- A month and day with no year is no finding; a legacy era and a year missing its era stay unreadable; a date with its
  comma left out (`Camue 20th 4A 90`) is read and classified.
- "Held by an old and a current row" only when an old row moved at that precision and a current row holds the date (a
  refinement within the year, or a deleted row, makes nothing ambiguous).
- An interpolation only between two rows that both moved.
- A duration only on a page that mentions a date of a compressed age, or whose Temporal Scope reaches into one.
- The map panel lists the old dates its structural reader could not read.
- After deploying, rebuild the map from the same snapshot, then run the prose check again.

## Unreleased: v3 F14, the chronology prose clean-up

[ADR 0084](adr/0084-v3-f14-chronology-prose-clean-up.md). Migration `5200`. New setting
`CHRONOLOGY_PROSE_DURATION_MIN_YEARS` (default 1,000, the new group Chronology, applies now). New tool
`chronology_prose_fix`. Built and tested against the mock; nothing live was touched.

- **The migration map** (the Chronology page): built from a full snapshot the owner picks and the newest snapshot with
  its change overlays, no LegendKeeper request; its counts, expiry warnings, rebuild and discard.
- **The prose check** with every audit and "Run the prose check now": `chronology_prose_kcy`,
  `chronology_prose_old_date` (fixable), `chronology_prose_review` (suggestions), `chronology_prose_unreadable`; coverage
  per run in the summary.
- **The fix**: one job per page (`planProseFix`), each mention re-located and edited in its one text run, read back; two
  automation codes, Propose by default; "Propose a fix" and "Apply fix…" on the Audits and Chronology pages.
- **E1 to E6**: a replaced table's links and table-only marks follow it; "the table document could not be read" instead
  of "has no table"; "This is row N's event"; `updateEvent` with `end: null` refused with the supported way
  (`EVENT_END_NOT_CLEARABLE`); a same-day range event made a single day; Last Major Revision's exemptions per block.
- Cost: discovery none; 400 fixes on 150 pages: 150 jobs, 1,400 requests (1,150 reads, 250 writes).
- A job's check of a page and of its whole sidebar, in one step, share one read of the page (`bridge.expect`): a prose
  fix that edits a sidebar field reads the page once in its lock, not twice (a typical page: 15 reads to 14).

## Unreleased: chronology, a calendar migration is not drift for a call that sets the date

[ADR 0038 amendment 1](adr/0038-calendar-engine-and-chronology-sync.md): after the owner shortened the early ages of the
calendar (eras edited, ids kept) and confirmed the chronology again, `update_timeline_event` refused every later event
with `CHRONOLOGY_DRIFT`, a dry run included. Now a call that gives the row a new date goes ahead when the row and its
event differ only in the date (minutes, end, detail): row, KCY, event and counts are set from it, the event keeps its
id, and the answer says so (`dateDrift`). The consistency check's pick shares the plan. An event whose name or link was
edited in the app still refuses; a call that does not change the row's date keeps the old rule. A wrong KCY is
recomputed from the call's date, never refused, and a row whose old date the calendar no longer reads (an Archon Age
year now before the calendar begins) no longer blocks a readable new date. No migration, no new setting.

## Unreleased: v3 F13, the pack's tools for creation, and agents choosing a plan's items

[ADR 0083](adr/0083-v3-f13-batches-creation-steering-territories-item-selection.md). New setting `PACK_CREATE_OWNER_BATCH_MAX`
(default 25, group MCP tools, applies now). No migration, no pack seed. Built and tested against the mock; nothing live
was touched.

- **C1** `arkona_create_owner`'s batch form, `owners: [ … ]`: the single form's fields per entry with `key`, `homeKey`,
  `dependencyKeys` and `relatedKeys`; validation first (every entry's refusals together, naming it; nothing written);
  dependency order (`HOME_KEY_CYCLE`); a nation index or subindex two entries need made once; one routing write per
  index; ONE job at `write` (resumable, Revert covers it), ONE proposal at `propose` (an item per owner). The result
  lists each owner's home, placement level and name. 25 owners: about 333 reads and 325 writes.
- **C2, C2b** On a pack project the generic and low-level creates are steered: `USE_ARKONA_CREATE_OWNER` (with a
  ready-made `owners` entry; one batch for several), `USE_ARKONA_CREATE_CHARACTER`, `USE_ARKONA_CREATE_TERRITORY` and,
  from `lk_api_write` and `lk_api_batch`, `USE_CREATE_INDEX`; the generic `create_character` is refused with
  `USE_ARKONA_CREATE_CHARACTER`; narrative pages, `create_many_resources`' index items and
  `plainCreate: { reason }` (shown on Review) are allowed; an allowed low-level create is placed in its parent's order.
- **C4** `arkona_create_territory`: a continent, a surviving Realmship, a nation or a Divine Realm in one job, every page in
  order (its index, its Reference by the owner rules, its required categories with Conflicts inside Historical Events,
  its registry entry with every role bound; a nation's compact Reference moved in; a nation's subindexes by role);
  `repair: true` makes only what is missing and re-places; refused: a duplicate name, a lost Realmship, a nation outside
  a territory's Polities. Revert now also takes out the registry entries and role bindings a reverted job recorded.
- **C3** Agents choose what a multi-item plan executes: dry runs give `selection` (stable item ids, `planVersion`); the
  real call takes `only` or `exclude` (`PLAN_CHANGED`, `ITEM_UNKNOWN`, `ITEM_NEEDS`; dependants listed); left-out items
  on the job's title and Review card ("Left out by the agent"), and in a rename's report with its follow-up call.
  `arkona_rename`, `arkona_split_owner`, `arkona_create_owner`, `arkona_create_character`, `arkona_retag_apply` (which
  gains a dry run).
- **C5** The narrative check no longer holds the event loop (the owner's narrative-f4c run: two blocks of about 4 s):
  `arkona_chapter_check`'s passes over every character, the character scan and the as-of reading give the loop a turn
  every slice, as R4 B12's audit does. On the mock (a 106 KiB story, 800 characters) its longest stretch went from 1.35 s
  to 0.21 to 0.27 s; a timing test bounds it at 500 ms.
- **C7** `wrong_kcy` fixes every row the check flags (owner-reported: about a third of 201 findings of Arkona's
  chronology compression migration were refused): one shared decision, `kcyTargetOf`, for the finding and the fix (a
  plain date of any precision, a certain qualified reading by its years; never an open bound or an unclear KCY cell); a
  KCY cell's words are kept, only its number replaced; the Date cell is never rewritten (ADR 0078 amendment 1).
- The guide: two lines in "How to decide", and the creation, owners, territories, renames and splits sections.

## Unreleased: R4, the independent review that closes v5

[The R4 report](reviews/r4.md) (Part A): eight independent reviewers, 24 must fixes, 39 should fixes and 18 notes over
F5a to F12. Every must and should fix is one commit on the branch, with a regression test where the finding is
behaviour; the notes stay notes. Migrations `5005`, `5100`, `5110` and `5120`. No new pack seed. New settings (all in
the registry, so on the Settings page): `BACKUP_DIR` (bootstrap, default `backups/` next to the database),
`DELETE_COPY_MAX_PAGES` (1,000), `LIFECYCLE_SET_MAX_PAGES` (100) and `ASSET_URL_RELIST_MS` (five minutes). Built and
tested against the mock; nothing live was touched.

The owner's items (Part B):

- **B1** "How to decide" trimmed from 9,774 characters (its cap 9,779) to 8,552; its detail moved into the sections it
  points to, no rule lost.
- **B2** Seeing character art: the inline images first, a stale connector refreshed, the URLs a last resort.
- **B3** A tools version on `bridge_info`, the guide's head and every budget line; an agent with a stale tool list is
  told to refresh it.
- **B4** The narrative tools and `create_resource` say how to make a Life or Chronology Map (also A3-03).
- **B5** The template list is read again daily, and once before a template is refused as missing.
- **B6** `art_stale_folder_ref` ends a folder path at a code span, sentence punctuation or a word that cannot be in a
  path.
- **B7** `browse_asset_tree`'s refresh no longer crashes; a contract test reads a nested folder live.
- **B8** "Keeps its own identity" silences an identity copy that differs on purpose, until either page's identity
  changes.
- **B9** An outdated identity tag is a correction with its own fix, automation-eligible and Off by default.
- **B10** Governance words read the same whatever an editor did to their characters, and a near miss is named.
- **B11** The F6c types on Repository Mappings say where their entries come from, and never take the root-based path.
- **B12** The audit gives the event loop a turn inside its long checks (A8-01): its longest stretch 1.35–1.63 s →
  0.14–0.19 s.
- **B13** `PRAGMA optimize` at shutdown and after the full snapshot; the hottest queries' plans tested.
- **B14** One read of a page's rows serves the job's row writes as their pre-images; the estimates count the reads made.
- **B15** `createSubindex` binds its role when the job succeeds; the classifier finds a seeded nation by its entry.
- **B16** Revert resets the lifecycle record with the page; `migrate-staging` runs directly at the owner's request.
- **B17** The governor-restart test passes on Node 22.
- **B18** The four flaky tests made robust under load, never a real limit loosened: F6c's and F6d's 10% rules compare
  CPU time over interleaved runs, with more runs when too close to call; the tests wait for the state they need. And a
  race the gate found: two uploads of one original at once make one upload (a claim on the original with the
  duplicate check). The flake rates are in the pull request.
- **B19** The browser tests run in `npm run ci` and in the workflow; the F5b automation test passes again.
- **B20** A sandbox clean-up counts LegendKeeper's "already deleted" as cleaned, like a 404.
- **B21** The Review card fixes F12 reported, verified: a page the job made is one line again, with its rows.
- **B22** The rule for naming a new seed, and a test that a new seed never sorts before the newest.
- **B23** Contributor docs: in parallel sessions, take the next number when you merge.
- **B24** The run summary's pauses are summed per code, on that code's own line.
- **B25**, **B26** Already merged (#108, #107), verified.
- **B27** Siblings in LegendKeeper's order everywhere: the ordering fix sorts the live listing by rank (the owner's
  "already in its [NAV]-first place" case), one comparator for every rank sort.

## Unreleased: v3 F6d, templated source names

**Follow-up (29 November 2026, the owner's ruling; [ADR 0057 amendment 1](adr/0057-cr-2026-11-r2-owner-decisions.md),
[ADR 0081 amendment 2](adr/0081-v3-f12-direct-writes-review-safety-net.md), [ADR 0082 amendment 1](adr/0082-v3-f6d-templated-names.md)):**
the owner's automation at Apply is direct, canon and lifecycle changes included, for every code (the Apply setting is
the approval; `origin.automationApply`, the automation engine's own): an Authoritative page's rename, CANON taken off an
index, each one job on the Review page with Revert. Proposals come only from codes at Propose (or a `propose`-scope
connection). Refusals stay, and a refused change pauses the code with no proposal in its place. Governance paragraphs
that still say an Apply of canon is a proposal are amended once. When the owner approves a Propose batch of templated
renames, each approved page's rename record follows the batch's job (done); a page left out is closed.

**CI (PR 106):** the event-loop watchdog no longer misses a block when its first tick after the block runs before the
lag histogram's overdue sample (the tick's `reset()` discarded it, about once in 15 blocks): the lag is at least the
timer's own lateness. The timing tests (the `scale` files, the snapshots' scale tests and the watchdog) run as a Vitest
project of their own, one file at a time, after the rest of each shard, so they never share the machine with other
files.

[ADR 0082](adr/0082-v3-f6d-templated-names.md). Migration `5000`. Pack seed `arkona-2026-11-29-f6d` (supersedes
`arkona-2026-11-28-f12`), with the ruling `templated-names`. New per-project switch `checkTemplatedNames` (default on).
Built and tested against the mock; nothing live was touched.

- **The template**: an ordinary source is named `<Subject> - <Role>`, its Subject as written and the role word of its
  canonical Reference Type in the PUBLISHED vocabulary (never hard-coded); the prefix stays. Exempt: the vocabulary's
  approved specialist types; never in scope: indexes, Narratives, the two archive areas, Working's infrastructure pages,
  characters' pages.
- **The Templated Names page** (Setup): every source's status (to rename, held: collision, held: no Subject, held:
  type, templated, specialist, kept) with its reason, the counts at the top, filters by status and primary category;
  built once per audit run from the snapshots and stored (free; paged in SQL). **Keep this name** (until the Subject,
  Reference Type or name changes) and **Undo**.
- **`name_nontemplated`** (taxonomy, info): one finding per rename row; held rows only on the page. Its fix renames
  through the rename engine's new page mode (arkona_rename's path): mentions show the new name, routing lines follow,
  other text naming the old name is listed for review; refused as stale when the name, Subject or Reference Type
  changed. Never `update_resource` alone.
- **Automation** (default Off): Propose makes ONE proposal per run with an item per page; Apply ONE job per page, read
  back, never forced into a proposal (an Authoritative page's rename stays the canon guard's canonical proposal).
  (Correction, 27 November 2026, R4 A2-08: the follow-up above supersedes the parenthesis: at Apply an Authoritative
  page's rename is direct too, on the Review page with Revert.)
- **Creation tools**: `create_resource` (`templatedName`) and `arkona_create_owner` (`notes`) suggest the templated name
  when the name given differs; neither refuses. The bridge guide's new "Templated names" section.
- Sandbox check `f6d-names` (opt-in, the owner's) and its mock run; the audit timing test (the 10% rule) and the page
  at 1,500 sources.

## Unreleased: v3 F12, direct writes with the Review page as the safety net

**Follow-up (27 November 2026, [ADR 0081 amendment 1](adr/0081-v3-f12-direct-writes-review-safety-net.md#amendment-1-the-owners-decisions-of-27-november-2026)):**
a rename that puts `[BSRC]` on or takes it off so the prefix disagrees with Status is refused at every scope, naming
`archive_page`, `move_to_working` or `promote_page`; a Status or Continuity Type value that only looks like an allowed
one (Unicode's confusables, UTS #39, vendored as `spec/unicode/confusables.txt`, `npm run gen:confusables`) is refused as
an invalid value, the allowed values listed; a chronology change that only records a link is direct at write (on Review,
whose Revert takes the link off) and a proposal at propose; dry runs say what a protected change will do at the caller's
scope (no `requiresCanonicalApproval` at write).

[ADR 0081](adr/0081-v3-f12-direct-writes-review-safety-net.md). Migration `4900`. Pack seed `arkona-2026-11-28-f12` (after F5b.1's `-f5b1`, which it supersedes).
New settings: `DELETE_COPY_RETENTION_DAYS` (90) and `AUTH_STEP_UP_WINDOW_SECONDS` (43,200). Removed: the per-profile
safety rails and the pack's per-tool "always propose" switches. Built and tested against the mock; nothing live was
touched.

- **Direct writes at scope `write`.** Canon and lifecycle changes (promote, archive, CANON, deleting pages) run
  directly for an agent at scope `write`; the guards allow or refuse, never propose. Proposals come only from a
  `propose`-scope connection or the owner's automation at Propose. Agent proposals already open are left as they are.
- **The rails and the pack's tool switches are gone**, with the Clients page's rails card and the Packs page's switches.
- **The owner's dashboard actions are one confirmed action**: a snapshot or image restore, "Apply fix" on the Audits,
  Chronology, Appraisal, Consistency and Tagging pages ask for confirmation, then run at once.
- **Review is the safety net**: every write kind has a Revert path or is refused for agents (a test keeps it so); a
  generic undo for maps, timelines, properties, boards, documents and assets; a created page's sidebar rows in one line;
  Revert hidden when there is nothing to revert; items grouped by workstream and connection, with "Mark reviewed" for
  the group.
- **Recoverable deletes**: a copy of the page (and its whole subtree) is taken before every agent delete, or the delete
  is refused; Revert restores through LegendKeeper, else recreates from the copy (new ids, the links to the old ids
  listed). An asset's Revert uploads its kept bytes again in the same folder under the same name and relinks pages.
- **The step-up only for credentials**: the password, the authenticator, recovery codes, connections and their scope,
  MCP tokens, API keys and off-site credentials; its window is 12 hours by default.
- **Guidance**: the MCP instructions' rule 3 and the bridge guide say writes are direct and on the Review page; one line
  for scope `propose`.

## Unreleased: v3 F5b.1, automation paces itself

[ADR 0068 amendment 2](adr/0068-v3-f5b-automatic-actions-for-audits.md). Pack seed `arkona-2026-11-28-f5b1`. New
settings: `AUTOMATION_BUDGET_MAX_WAIT_SECONDS` (600), `AUTOMATION_RUN_MAX_MINUTES` (120), `AUTOMATION_CAP_PER_CODE` (25)
and `AUTOMATION_CAP_PER_RUN` (100). Built and tested against the mock; nothing live was touched.

- A run sleeps through a budget wait of up to `AUTOMATION_BUDGET_MAX_WAIT_SECONDS` (abortable, noted in its log as
  "paused 42 s for the minute tier") instead of stopping, and waits for an Apply job in `waiting_budget` likewise. It
  stops on a longer wait or any day-tier wait, naming the tier, and after `AUTOMATION_RUN_MAX_MINUTES` in all.
- The caps are settings, not pack rules; the codes' governance paragraphs say "within the automation caps set on the
  Settings page" and the existing ones are amended once, the approval carried. The Automation page shows a pause and
  links to the caps.

## Unreleased: v3 F6c, territories, nations and their subindexes

[ADR 0080](adr/0080-v3-f6c-territories-nations-and-subindexes.md). Migrations `4800`, `4810` and `4820`. Pack seed
`arkona-2026-11-27-f6c`. New settings: `NATION_SUBINDEX_BULK_MAX` (500) and three per-project switches
(`checkNationSubindexNames`, `checkTerritoryCategories`, `checkCategoryHomes`, default on). Built and tested against the
mock; nothing live was touched.

- **Five structural registry types** (Territory, Nation, Divine Realm, Culture family, Religion family), seeded on the
  owner's request from the APPROVED Index Classification rows only ("classify first" for the rest), Territory first,
  then Nation; "Add missing" for each. **Roles**: a Territory binds the pack's categories by exact name (`<Territory>
<Category>`, Conflicts inside Historical Events); a Nation binds the ten nation roles. Unsure: `needs_review`, never
  guessed. A Nation's **short name**, on Repository Mappings' new "Territories and nations" card.
- **The ten nation roles** and their approved variants as pack data; the unified name `<Nation> <Role>` (the short name
  first); matching in the three live forms, case and accents aside; unmatched names go to the owner. F6b's stopgap
  nation subindex list is replaced by a derived one, and F6b's rule reads the owner's mappings, so the two reports agree.
- **The Nation Subindexes page** (Setup): every nation's direct child index, its matched role and how, the proposed name,
  collisions ("two subindexes for one role: merge or re-map first") and content spanning two roles; accept, map (also
  for every page of the name, one bounded transaction), keep as a specialist subindex, not a subindex, undo until
  applied. Cached and paged; free.
- **Three checks** (taxonomy, each switchable per project): `nation_subindex_nonstandard` (the display name renamed to
  `<Nation> <Role>`, the prefix kept; stale on a changed decision or name), `territory_category_missing` (the empty
  `[NAV] <Territory> <Category>` made through create_index's role form, the role bound once the job succeeds) — both
  automation codes, default Off, Apply allowed — and `category_home_mismatch` (a judgement: a move proposal to the
  nearest allowed home, or "Keep it here" until the page's tags or parent change).
- **Placement by role** once the types are seeded (T4's three levels: the nation's bound role, else the nation index,
  else the territory's category; the answer says which and why); the name rules unchanged before. `create_index` gains
  `roleFor` { nation, role } or { territory, category }; a promoted nation records its Nation entry
  (`addPackTaxonomyEntry`, generalised).
- **Governance**: the ruling `nation-subindex-roles` (26 November 2026); no new parsed section (Source Formatting's
  "Nation-Centred Territorial Navigation" is pinned already; the reviewer's paragraph is in the ADR). The guide gains
  "Territories, nations and their subindexes"; "How to decide" is unchanged.
- Sandbox check `f6c-territory` (opt-in), and its mock run in the ordinary suite.
- **Before deploy (amendment 1)**: `territory_category_missing` reads only the governance's required categories (new pack
  data `requiredTerritoryCategories`: the seven and Conflicts; Religions is recognised and bound where it exists, never
  required), so it no longer proposes 17 empty Religions indexes. Nation Subindexes gains **Accept all matched**:
  undecided rows matched by a role name or an approved variant, with no collision and an approved classification; the
  count shown before confirming; one request, batched with yields, one rebuild at the end, bounded, undo per row.

## Unreleased: v3 F9 amendment 1, the daily tier's own floors

[ADR 0074 amendment 1](adr/0074-v3-f9-the-bulk-class-p4.md#amendment-1-25-november-2026-the-daily-tier-has-floors-of-its-own).
No migration. Four new settings, `RESERVE_DAY_FLOOR_INTERACTIVE` (2%), `_JOB` (5%), `_MAINTENANCE` (10%) and `_BULK`
(15%). Built and tested against the mock and the governor's fake clock; nothing live was touched.

- **The fix for 25 November's stalled snapshot** (66%, key-day at 18,009 of 60,000, the hourly tiers almost empty):
  `RESERVE_FLOOR_BULK`'s 70% applied to the day too, barring bulk once the day passed 18,000. The four reserve floors
  now apply to the minute and hour tiers only; the daily tier has its own, small floors (a reserve of the day for the
  owner): bulk may use the day until 85% of it is spent, maintenance until 90%. The same order, checked at load, set and
  save; a second row on the Budgets page's Reserve floors and four entries on the Settings page.
- **Why a class waits, in words**, wherever the bridge shows one waiting for budget: the Budgets and Overview pages,
  `bridge_budget` (`waiting`), a parked job's `waitReason` (`bridge_job_status`), an agent's refused call (`waiting`),
  and the Snapshots card ("bulk waiting: the daily tier is at 30.0% and bulk may use it up to 30% (frees in 19 min)").
  A full snapshot held by the day's floor says since when on the card and logs one warning a run.
- **Measured** on F9's night after a day of 18,500 requests: the snapshot at 03:48, the last pass at 05:47 (as on a
  quiet night); routine P3 never waited. Under the old floors the same night had read nothing by noon.

## Unreleased: v3 F6b, navigation and subject indexes

[ADR 0079](adr/0079-v3-f6b-navigation-and-subject-indexes.md). Migrations `4700` and `4710`. Pack seed
`arkona-2026-11-25-f6b`. One new setting, `INDEX_CLASSIFY_BULK_MAX` (500). Built and tested against the mock; nothing
live was touched.

- **The tree knows `[NAV]`**: an index that only groups or routes. It keeps kind `index` with a stored index role (`nav`
  or `subject`, from the prefix; `kinds-3` re-classifies an older tree once, with no reads), so every site that means
  "an index, not a source" is unchanged; the sites that must tell them apart are listed in the ADR.
- **T11's order**: in every parent `[NAV]`, then `[INDEX]`, then sources, each alphabetical, once the APPROVED pack
  carries the rule: the registry's placement of new and moved pages, `out_of_order` and its fix (the narrative number
  order still applies inside a story). `out_of_order` is at Apply on live Arkona: renamed `[NAV]` pages are re-placed
  automatically, within the caps.
- **The classification report** (`arkona_index_classify`, read-only and free; the dashboard's **Index Classification**
  page): every index's proposed role and the rule that decided it, from the registry, the narrative layout, the pack's
  exact-name lists and position only; undecided where no rule settles it or two disagree; Working, Archive, Legacy and
  Design References reported, never proposed. Cached and paged; the owner approves, changes or leaves each row (step-up,
  audited); "Approve all as proposed" is one bounded, idempotent transaction. The structural lists are edited on the
  page (a new pack version).
- **Two audit codes** (taxonomy): `index_prefix` (the prefix renamed only: display name, id and links kept) and
  `index_tags` (exactly Navigation, or the subject's category, never CANON; through the retag engine's write path; once
  the Tagging Standard's section is published; never under Narratives, where the narrative tag grammar governs story,
  continuity and act indexes, as the section says (the owner's ruling); CANON off an index is always a canonical
  proposal). Automation:
  proposal-first, Apply allowed, default Propose. Each proposal one item, before and after shown.
- **Creation**: `create_index` takes `role` (required with the pack; `[NAV]` from "[NAV] AI Navigation" by name,
  `TEMPLATE_MISSING` while it does not exist); `arkona_create_owner`'s national subindexes and race navigation are
  `[NAV]`, a nation's index `[INDEX]`; `arkona_story_create`'s acts are `[NAV]`, the story `[INDEX]`.
- **Governance**: the Tagging Standard's "Navigation and Subject Index Tags" pinned, unpublished until the owner's
  reviewer writes it (never blocking approval), then read at each governance check. The guide gains one row and a
  section, "Navigation and subject indexes".
- Sandbox check `f6b-nav` (opt-in), and its mock run in the ordinary suite.

## Unreleased: the Snapshots freeze of 25 November 2026

[ADR 0042 amendment 2](adr/0042-snapshots-restore-rehearsal.md#amendment-2-25-november-2026-browsing-from-an-index-the-list-never-waits),
[ADR 0061 amendment 2](adr/0061-cr-2026-11-r3-decisions.md#amendment-2-25-november-2026-one-request-in-flight-a-closed-request-stops-a-guard-for-the-next-one).
Migration `4600`. No new settings. Built and tested against the mock at Arkona's scale; nothing live was touched.

- **The cause**: `SnapshotDb.pagesWithHistory` (both `GET /snapshots/pages` and `GET /snapshots/pages/:id`), one
  synchronous SQLite statement grouping every piece row of the project, whose per-page name subquery SQLite answered from
  `snapshot_pieces_name`: every page scanned every settings and sidebar row (pages × rows). On the mock: 2.0–2.5 s with one
  full snapshot, 34–40 s with 13, 71 s at the retention's steady state; live, 62–67 s. `GET /snapshots` walked the whole
  object store (a `stat` per object) in every request, queueing behind the running snapshot's file work.
- **The page index** (`src/snapshots/page-index.ts`): kept current by each snapshot written and each removed, in chunks
  that yield; a one-time backfill in the background for older snapshots. The page list is paged (`limit`, `cursor`) and
  filtered on the server (`q`, `branch`); a page's history is paged and reads only that page's rows. After: 4–20 ms, the
  loop never held for more than 20 ms, alone or during a full snapshot.
- **`GET /snapshots` answers at once** (18–42 ms): the store's usage measured in the background and kept by puts and
  removals; the logical totals and missing pieces kept with the index; `running` gives the full snapshot's progress.
- **The dashboard**: one request in flight per address (`api.get` shares; `useApi` skips a poll while one is pending and
  aborts on leaving the page); the Snapshots page's finder and history page through results (Older, Newer) with a branch
  filter. **The bridge**: a closed request stops (`closedSignal`).
- **A guard**: every admin GET timed at Arkona's scale in the tests (`test/snapshots-scale/admin-gets.test.ts`, 500 ms
  each). Fixed on the way: `GET /registry/out-of-order` (407 → 27 ms) and the block-id sweep card (3.4 s → at most 250 ms
  of waiting, then the last scan while a new one runs).

## Unreleased: v3 F10, the chronology repaired soon after an edit (25 November 2026)

[ADR 0078](adr/0078-v3-f10-chronology-repair.md). No migration. Built and tested against the mock; nothing live was
touched.

- **Step 0**: the `f7d-art-set` sandbox check tested the old "always a proposal" claim (the live run of 25 November
  failed D3 with "not one proposal"). D3 now runs at scope `propose`; a new D3b, a smaller groups call at scope `write`
  on the same character, asserts the direct job, its placement and verification; the mock run keeps the pack's seed
  switches (the art tool at "follow the scope", as live) and asserts it. Rerun after deploy:
  `sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- f7d-art-set`.
- **C1**: `chronology_row_without_event`, `chronology_date_mismatch`, `chronology_name_drift` and
  `chronology_count_mismatch` are automation codes (Propose by default, Apply allowed), each running "Propose a fix"'s
  plan; a shape change, a qualified date or a lapsed table-only mark is always proposed with the reason; an ambiguous
  pairing or an unreadable date is left for the owner; table-only rows are skipped; caps 25 a code, 100 a run.
- **C2**: four new repairs, on the Chronology and Audits pages and as codes: `chronology_wrong_kcy` (the KCY from the
  calendar engine, a complete date only), `chronology_wrong_uri` (the event's link), `chronology_row_out_of_order` (the
  fewest rows moved, only when the order is strict) and `chronology_date_text_differs` (the confirmed style); every
  proposal shows the text before and after.
- **C3**: a change snapshot touching the Main table, an age table or an age timeline schedules the chronology check
  `CHRONOLOGY_CHECK_DELAY_MS` later (new setting, 10 minutes; debounced; one at a time; awaited on stop), then the
  chronology codes run on its findings. The scheduled check is nightly at 05:00 (was weekly), chained after the full
  snapshot; a stored next run from the old default is brought forward at start.
- **C4**: a `write_page` or `lk_api_write` that changes an age table carries `chronologyNote`; the guide's "Dates and the
  chronology" says when a direct table edit is right; "How to decide" has one row more (its cap 9,450 → 9,613).
- **C5**: the Chronology page's "Repairs by the automation" (when it last ran, what it synced or proposed);
  `bridge_workstream_report` attributes each repair to the table edit's workstream.
- **Sandbox**: `f10-chronology` (opt-in, on a throwaway chronology in the temporary database).

## Unreleased: v3 F6a.1, the Reference Types hang (25 November 2026)

[ADR 0076 amendment 1](adr/0076-v3-f6a-reference-type-vocabulary.md#amendment-1-v3-f6a1-25-november-2026-the-live-hang-of-24-november-a-decision-is-cheap-the-report-is-cached),
[ADR 0061 amendment 1](adr/0061-cr-2026-11-r3-decisions.md#amendment-1-v3-f6a1-25-november-2026-a-hang-names-itself).
Migration `4510_tree_versions.sql`. Reproduced and fixed against the mock at Arkona's scale; nothing live was touched.

- **The cause**: "Accept all confident suggestions" called `decide` per row in one synchronous loop, and `decide`
  rebuilt the whole report first; each build asked the tree for every id on every page's path (1,703 status reads, each
  with freshly prepared SQLite statements), whose native memory is freed only once the event loop turns. About 116 MB
  per build, never freed, the loop never free: the 24 November hang (heap flat, RSS past MemoryHigh, swap, silence).
- **The report** is built from one light tree scan and one kinds query (68 ms at 1,500 pages, was 500 ms), cached on the
  tree's version and the decisions' version, built in chunks that yield, and paged (100 rows a page; "Value contains" on
  the server). A reload: 19 ms (was 514 ms).
- **A decision** reads the cached base and returns its row; it never rebuilds the report.
- **Accept all**: one request by ids (the page sends the whole filter's confident rows), one transaction (decisions and
  audit rows together), at most `REFTYPE_BULK_MAX` (new setting, 500), idempotent (rows already decided are skipped
  with their reason), returning the rows it changed. 131 rows: 124 ms, the loop held 118 ms, RSS unchanged (was: the
  process killed at 13 GB).
- **Background work an action starts is the runtime's** (`src/background.ts`): the governance check after "Publish
  vocabulary" (the sandbox's race, `The database connection is not open`) and after "Allow this tag everywhere" is
  debounced, one at a time, at P3, aborted and awaited on stop; "Run audit now", the chronology's "Check now" and the job
  follow-ups of Revert, splits, renames, identity reconciles, block-by-block undo and restores are tracked and awaited.
  The audit yields between its checks.
- **A hang names itself**: `request still running` (30 s, again every 60 s), `event loop blocked` (over 2 s, with what
  ran, heap and RSS), a watchdog thread that writes `event loop blocked: the main thread has not answered` while the
  loop is still held, and `memory pressure: RSS above 70% of MemoryHigh` naming the running tasks; `request started` and
  `tool call started` at debug. New settings `SLOW_REQUEST_WARN_MS`, `SLOW_REQUEST_REPEAT_MS`, `EVENT_LOOP_LAG_WARN_MS`,
  `MEMORY_WARN_FRACTION`. The lines are in docs/runbook-deploy.md ("When the bridge hangs").
- Hot SQL (the tree's status, a node, a project) is prepared once per connection (`src/db/statements.ts`).

## Unreleased: v3 F7d, a character's whole art set in one call (24 November 2026)

[ADR 0077](adr/0077-v3-f7d-one-call-art.md). No migration. Nothing was run against a live system: the mock only (the
sandbox check `f7d-art-set` is the owner's to run).

- **`groups`** (A1): `arkona_add_character_art { character, groups: [{ outfit?, newOutfit?, images }], artPage? }`, the
  design pieces and every outfit in one call; the single-target form unchanged; one form or the other
  (`ART_FORMS_MIXED`). New settings (group Art, apply now): `ART_CALL_MAX_IMAGES` (120) and `ART_CALL_MAX_GROUPS` (40),
  `ART_CALL_TOO_LARGE` past either.
- **Planned together** (A2): the folders, the outfit record and the identity page read once; each group matched (near
  matches refused unless `newOutfit`), groups naming one outfit merged, placement counting the recorded pieces plus all
  of this call's; every problem of every group refused at once (`ART_GROUPS_REFUSED`, `problems`); the Core rule as
  before.
- **One proposal, item by item** (A3): "Art page" (when new, with the Core upgrade), "Design pieces", one item per
  outfit, each needing "Art page"; an unapproved group is not placed and its images stay staged. The item filter treats
  an image binding that can drop its blocks as soft.
- **One job** (A4, A5): page and upgrade, folders and moves, uploads, ONE Art-page write (`pack.art_groups`), records,
  sidebar, read-back; a failed image is withdrawn (new step options `withdrawWith`, `withdrawAs`), never the job; the
  per-group report on the job (`artGroups`, `withdrawn`) and in `bridge_workstream_report` (`artSets`, not-placed
  images under excluded and still to do); the dry run's `cost`.
- **The sidebar** (A8, A9): identity copies (Subject, Canonical Display Name, Family / Surname, Personal / Given Name,
  Naming Culture, Aliases) into empty rows only, a differing value reported (`IDENTITY_COPY_DIFFERS`); `artPage`'s Scope,
  Temporal Scope, Visual State / Period, Dependencies, Related Sources; Temporal Scope and Visual State never copied
  ("still to fill"); the identity page always in Dependencies; the identity page's rows checked inside the job.
- **The audit** (A10): `owner_identity_copy_drift` (taxonomy), fix `identity_copy` (one governed set_facts, FIX_STALE
  when either page changed), automation default Propose, Apply allowed.
- **Guidance** (A6, A7): the tool description, `upload_image_archive`'s and the guide's art section lead with `groups`
  and the archive path for a whole character.
- **Sandbox**: `f7d-art-set` (D0 to D4), and its run on the mock.
- **Review (ADR 0077 amendment 1)**: the single-target form is planned as a one-group call (the sidebar copies, the
  identity page in Dependencies, `artPage`; `ART_PAGE_FIELD_TWICE`), its answers otherwise unchanged; the tool's
  description and the guide say what the pack's switch does (default "follow the scope": a job at scope `write`, a
  canonical proposal for a new Authoritative Art page or an Authoritative upgrade, one proposal at `propose` or when the
  owner sets "always propose"), and `arkona_create_character`'s names its switch. (Correction, 27 November 2026, R4
  A2-08: v3 F12 removed the pack's switches; both tools follow their connection's scope, canon included: direct at
  `write`, a proposal at `propose`.)
- **Tests**: `test/f7d/` (groups, items, job, sidebar, core-upgrade, identity-copy-drift),
  `test/sandbox-mock/f7d-art-set.test.ts`; the settings' frozen table.

## Unreleased: v3 F6a, the Reference Type vocabulary (24 November 2026)

[ADR 0076](adr/0076-v3-f6a-reference-type-vocabulary.md). Migration `4500_reference_types.sql`. Pack seed
`arkona-2026-11-24-f6a`. Nothing was run against a live system: the mock only (the sandbox check `f6a-reftypes` is the
owner's to run). No new setting.

- **The vocabulary** (`rules.referenceTypes`, a draft): the design's T1 table, a closed list of Reference Types per
  primary category, each with its role word for F6d's templated names; the pack's character types as they stand; the rules' words (synonyms, time
  words, scope adjectives) as pack data.
- **`arkona_reference_types`** (read-only, free): every value in use across the AI REPOSITORY (the Legacy Canon Archive,
  Design References, Working, Archived and Narratives pages left out and counted), one row per value and primary
  category, with its count, pages, the rule-based suggestion and reason (or "no confident suggestion" with candidates)
  and its status; filters, paging and the stored sidebars' coverage.
- **The Reference Types page** (Setup): accept, edit (a picker by category, or a new canonical value with its role
  word), reject, keep as specialist (the pages listed, or any page of the category), accept all confident suggestions,
  undo before applied; the step-up, the audit log; "Publish vocabulary" with the exact text first.
- **Publishing**: Source Formatting's "Reference Type Vocabulary" under "Sidebar Metadata", replaced in place when
  published again; pinned (shown "unpublished" until then); read at each governance check and offered as a new pack
  version (the section the authority); a hand edit wins and the conflicting decisions are marked.
- **Audits** (`taxonomy`): `reference_type_noncanonical` (with the owner's mapping, a fix through the facts path:
  one field, If-Match, journalled, verified; registered with the automation, default Off, Apply allowed) and
  `reference_type_category_mismatch` (a judgement).
- **Guards**: `arkona_create_owner`, `arkona_create_character` and `create_resource` refuse a Reference Type outside the
  published vocabulary (the nearest named; an approved specialist type accepted), a warning while a draft;
  `promote_page`'s preview warns.
- **Guide**: a "How to decide" row (its cap unchanged) and the section "Arkona Reference Types".
- **F7's titled-block defaults completed**: meter (`title="Meter"`, shown).
- **Sandbox**: `f6a-reftypes` (F0 to F6), and its run on the mock; the other checks' throwaway governance pages leave
  the draft vocabulary's section out.

## Unreleased: v3 F7.1a, only self-references; proposals show the words they change (24 November 2026)

[ADR 0072, amendment 1](adr/0072-v3-f7-1-the-character-core-rule.md). No migration. Nothing was run against a live
system: the mock only. Until this is deployed the owner has `core_compact_wording` switched Off on the Automation page.

- **The bug**: `core_compact_wording`'s fix rewrote a sentence on Mehrana al-Khalid's Character Core that was about
  Taraji's page ("…owned by the separate compact character reference" → "…the separate Character Core"), and the
  proposal did not show the change.
- **Only self-references** (`src/packs/engine/core.ts`, shared by the upgrade, the split and the audit): a compact
  phrasing on the Core is replaced only after "this", or as the Purpose paragraph's opener naming the page's own
  Subject or Canonical Display Name; never in a sentence that mentions another page, names someone else's possessive or
  names another known character. The Art page's "character reference" test is stricter too ("<Name>'s"; "her", "his",
  "their", "its" only when the paragraph names nobody else; "the" no longer). Everything else is listed, never edited.
  Inside the lock the filler writes a block only if its replacements are exactly those the owner was shown.
- **Proposals show the words** (`src/jobs/text-change.ts`): every fix whose plan replaces words (the Core upgrade and
  the split's, `core_compact_wording`, `em_dash_text`, `heading_links`, `art_stale_folder_ref`, the narrative dateline,
  the consistency pick) gives each sentence before and after; the summary includes them, the Proposals page has a
  "Words that change" card and highlights them in item diffs, and the Review page's card lists them for direct jobs.

## Unreleased: v3 F7c, image archives (24 November 2026)

[ADR 0075](adr/0075-v3-f7c-image-archives.md). Migration `4400_image_archives.sql`. Nothing was run against a live
system: the mock only (the sandbox check `f7c-archive` is the owner's to run).

- **`upload_image_archive`** (ChatGPT's `file`, or `upload_id` from `prepare_image_upload` with `application/zip`):
  every entry listed at once (entry, path, folder, suggestedOutfit, format, size, SHA-256); nothing converted until an
  art call uses it, or `stageAll`; the same zip again is the same archive; `character` checks each folder against the
  character's outfits (exact, near, new). Staging only: nothing proposed, nothing sent to LegendKeeper.
- **Safe unpacking** with yauzl 3.4.0, read from disk one entry at a time: unsafe paths, encrypted entries, nested
  archives, non-images (by their bytes), oversize entries and ratio bombs refused alone; an unreadable zip or one past
  the entry, size or ratio caps refused whole; `__MACOSX/` and hidden files skipped; duplicates staged once; no path from
  a zip is ever written.
- **Limits** (Z3): `IMAGE_STAGED_MAX_BYTES` (new, 5 GiB) is the real limit; `IMAGE_UPLOAD_RATE_PER_PRINCIPAL` is a
  runaway brake (30 → 1,000 an hour); `IMAGE_UPLOAD_RATE_PER_IP` counts only requests refused before or at
  authentication. Archive entries past a limit are held and staged by a background worker (in the database: a restart
  resumes it); single uploads are still refused, naming the cap. New: `IMAGE_ARCHIVE_MAX_ENTRIES` (300),
  `IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES` (2 GiB).
- **`bridge_archive_status`** (free): an archive's rows, or this connection's recent archives; the three limits apart;
  `retry` for failed entries (one automatic retry first).
- **The art tools** take `{ archive: { id, entry } }`: a staged entry is its staged image; one not staged yet is
  planned from its header and the job waits (`waiting_staging`, then runs); one refused or discarded is left out alone
  (withdrawn, its blocks left off the Art page).
- **LegendKeeper limits mid-job** (Z5): tested; an upload URL that expired while the job waited is now made again by the
  PUT step. The mock LegendKeeper no longer stores a 429 for idempotent replay (as LegendKeeper).
- **Dashboard**: the Asset Tree page's "Image archives" card (rows, statuses, expected times, the three limits, Discard
  with the step-up); the Jobs page says when a job waits for archive entries.
- **Sandbox**: `f7c-archive` (C0 to C4), and its run on the mock.

## Unreleased: v3 F8, every setting on the dashboard (24 November 2026)

[ADR 0073](adr/0073-v3-f8-every-setting-on-the-dashboard.md). No migration. Nothing was run against a live system: the
mock only.

- **The settings registry** (`src/config/registry.ts`): one entry per configuration key (112: 81 environment variables,
  the contact email, 30 per-project settings), each with its group, label, description, display unit, how a change
  applies, and whether it is secret or bootstrap; type, default and range read from the zod schemas (now exported and
  written with the shared helpers of `src/config/schema-helpers.ts`; no default or range changed).
- **Precedence** (the owner's): dashboard value → environment → default, applied where the configuration is loaded
  (`src/config/effective.ts`, at start). Dashboard values are stored as `dash.cfg.<KEY>`; a value that no longer loads
  is left out at start and named. The six settings that existed before keep their keys, routes and behaviour.
- **At once**: 17 more settings apply without a restart (image limits and timeouts, staging and snapshot retention and
  free-disk floors, the largest inline tool result), read on each use (`src/config/live.ts`).
- **The Settings page**: a section per group, a search box, each setting's value, source, range, unit and apply mode;
  Edit (validated, display units converted exactly) and Reset, both with the step-up; Recent changes with old and new
  values; bootstrap settings read-only ("Change on the server: the env file, via env-sync"); secrets as set or not set,
  linked to where they are managed; per-project settings linked to the Projects page.
- **Restart the bridge**: "N settings pending a restart" and a button that drains and exits 75 for systemd to restart
  it, logged as the owner's request and recorded when it is back; disabled outside systemd. Optional unit line
  `RestartForceExitStatus=75` (runbook, section 8); `deploy/lk-bridge.service` unchanged.
- **Kept complete**: `test/unit/config-registry.test.ts` (S5); `.env.example` gained the image and snapshot variables
  it lacked; CLAUDE.md's new standing instruction.
- **API**: `GET /api/admin/settings/config`, `PUT /api/admin/settings/config/:key`,
  `POST /api/admin/settings/config/:key/reset`, `POST /api/admin/bridge/restart` (each change asks for the step-up).

## Unreleased: sandbox harness fix, f7-1-core's governance (24 November 2026)

Harness only (test/sandbox, test/sandbox-mock); no product code. Nothing run against a live system: the mock only.

- **The bug** (the owner's live run of f7-1-core, 23 November 2026 23:51): C1 failed PACK_NOT_CURRENT. The Arkona pack
  attached to `test` reads its six governance sources from project `arkona`; a sandbox runtime registers only the
  sandbox project, so every source read "project arkona is not registered". The mock's owners world keeps its
  governance in `test`, which hid it.
- **The fix**: `ensureSandboxGovernance` (test/sandbox/governance.ts), an opt-in for any pack check: when a source's
  project is not registered, one throwaway governance page in the sandbox project, the sources pointed at it and the
  pack approved, in the TEMPORARY database only (what identity-f5c's I1 already did). The `arkona` project is never
  registered, read or keyed, and the bridge's database is never written. f7-1-core opts in at C0 and deletes the page
  at clean-up. `copyBridgeState` now reports `governanceMissing`.
- **The guard**: `test/sandbox-mock/pack-governance.test.ts` runs f7-1-core with the governance in `arkona`, as on the
  server (without the opt-in C0 fails naming the project, before any write; with it every item passes), and fails any
  sandbox check that runs a tag-computing pack tool on a copy of the bridge's state without opting in.

## Unreleased: v3 F7.1, the Character Core rule (23 November 2026)

[ADR 0072](adr/0072-v3-f7-1-the-character-core-rule.md). No migration, no new pack seed. Nothing was run against a live
system: the mock only.

- **One rule** (`src/packs/engine/core.ts`), used by the package planner and the split: a package that leaves a
  character with an index and two or more owner pages under a Compact Character Reference upgrades it to its Character
  Core in the same proposal (as `upgradeToCore: true`): `arkona_add_character_art`, `arkona_create_character` with
  `target`, `arkona_create_relationship`, `arkona_create_owner` homed in a character's index. `upgradeToCore: false`
  then, or an upgrade that cannot be made (`TEMPLATES_DIFFER`, a name problem), refuses the whole package
  (`CORE_REQUIRED`).
- **The upgrade's text** (the owner's addition): the compact wording replaced ("Compact Main CANON reference" → "Main
  CANON Character Core", "compact (character) reference" → "Character Core"; on the Art page "her character reference"
  → "her Character Core"), every replacement shown, other "compact" sentences listed; images the Art page holds removed
  from the Core, those it lacks moved there first (never dropped); the split's R3-66 upgrade does the same.
- **Revert** of such a package puts back the Compact Reference's name, Reference Type and template record.
- **The audit** `character_core_missing` (category Taxonomy): its fix is the character tool's own upgrade, one proposal
  per character; in the automation, default Propose, Apply only when the owner switches it.
- **The audit** `core_compact_wording` (category Taxonomy, after the owner's review): a Core whose text (or its Art
  page's) still calls it compact, by the same rules; its fix applies them (Art page first, both read live first, one
  proposal per character); other "compact" sentences listed, never edited. Default Propose, Apply the owner's switch.
- **The sandbox check** `f7-1-core` (written, not run; passing on the mock in the ordinary suite).

## Unreleased: v3 F7b, seeing character art (23 November 2026)

[ADR 0071](adr/0071-v3-f7b-seeing-character-art.md), building D1 to D4, D6 and D7 of the owner-approved design
`LK-Bridge-F7b-art-download-design.md`. Pack seed `arkona-2026-11-23-f7b`. No migration. Nothing was run against a live
system: the mock only.

- **D1, `arkona_get_art`** (read-only pack tool): exactly one of `asset` (1 to 6 ids or file URLs, both URL forms),
  `character` (its folders read live; `outfit` by name or alias through F7's record and matcher, a near miss refused;
  `design: true`) or `page` (every image block, in document order, read live; `document` for one). At most 6 images a
  call, `nextCursor` for more.
- **D2, the written authority**: every page whose image block embeds the asset (the asset reference index, the newest
  snapshot; pages read live in the call stand in), each with its section, lifecycle, the image's alt text as `label`
  and the text under it (1,200 characters, `truncated: true`); Authoritative first, the character's Art and Wardrobe
  pages first within a lifecycle; `none` with the warning "No owner page embeds this image; it establishes nothing about
  canon".
- **D3, links**: the asset's own URL, exactly as LegendKeeper gives it, and `howToView` (web browsing, never code).
- **D4, inline**: one MCP image block per image after the JSON, resized with sharp (orientation applied, metadata
  dropped, long edge 1,568 px, WebP 82 or JPEG when smaller without alpha, under 1 MB); at most 6 MB a result (the rest
  `inlineSkipped: "result size"`); a failed download keeps the link (`inline: { ok: false, reason }`).
- **D6, the art cache and cost**: `ART_CACHE_DIR` (default `art-cache/` beside the database) and `ART_CACHE_MAX_MB`
  (default 500), least recently used first; a download is one read through `downloadAsset` (its first hop only); a hit
  and a link cost nothing. Memory stays flat over repeated calls (tested).
- **D7, guidance**: the bridge guide's "Seeing character art", one row in "How to decide" (its length bound moved from
  9,400 to 9,450 for that row) and one in the Setting packs table.
- **F7's G10 completed**: `TITLED_BLOCK_DEFAULTS` holds the probe's values for embed, keyValue, resourceCollection,
  resourceLink, map and textField (meter left out: its probe block was refused); the probe sends a valid meter now.
- **The sandbox check** `f7b-art` (written, not run; passing on the mock in the ordinary suite): the URL, the inline
  block's size, the authority found and the cache hit on the real API and asset host.

## Unreleased: v3 F7, guided character art (23 November 2026)

[ADR 0070](adr/0070-v3-f7-guided-character-art.md), building G1 to G11 of the owner-approved design
`LK-Bridge-F7-guided-art-design.md`. Migration `4350_art_outfits.sql`. Nothing was run against a live system: the mock
only.

- **G1, one call, one target**: `arkona_add_character_art` takes `outfit` (for every image of the call; none: design
  pieces in the character's own folder) and `newOutfit`; `subfolder` is gone from the tool, `arkona_create_character`'s
  art page, the pack's `assets.subfolders` (an older stored pack version is read with it dropped) and the guides. ChatGPT
  sends one file per declared field: several images are staged first, then named in one call.
- **G2 and G9, the bridge places outfit art**: the character's folders read live first; an outfit's only piece loose in
  `Wardrobe`, two or more in `Wardrobe / <Outfit>` (made when missing, the loose piece moved into it in the same job, read
  live again before any write); `Wardrobe` made on first use, nothing else.
- **G3, the outfit record**: per character (its asset folder): outfits, aliases, pieces and folder; written by the art
  jobs; seeded by the owner on the Asset Tree page's **Outfits** panel (read live, reviewed, then saved; anything
  ambiguous listed, never guessed); aliases there. A close name is refused with `OUTFIT_NEAR_MATCH` (the test is in the
  ADR) unless `newOutfit: true`.
- **G4**: `<Character> - <Label>` and `<Character> - <Outfit> - <Label>`, numbered when taken, never an extension.
- **G5, the Art page**: outfit pieces under a heading naming the outfit (anywhere), else under the first "Wardrobe"
  heading, else a new "Wardrobe" section. When a piece is moved, every page under the character's index is read and each
  line naming it (by asset id or name) is listed for the owner, never edited.
- **G6**: no Forms, Outfits or Details folder is ever made (`LEGACY_ART_FOLDER`: the planner, `upload_image`,
  `lk_api_write` and `lk_api_batch`).
- **G7, the art layout audit**: six codes in category Asset library (one-piece outfit folders, loose pieces of one outfit,
  empty and non-empty legacy folders, names, stale folder paths and ids on any of the character's pages); every fix a proposal, read live first; in
  the automation the five fixable codes are proposal-only (Off or Propose, never Apply) and Propose by default.
- **G10, the verifier**: a titled block's `title` and `isTitleHidden` that the plan did not send are not a difference when
  they equal the kind's confirmed default (image: "Image", hidden); the warning says "something else may have edited the
  page" only on evidence of another writer, else what differs and that LegendKeeper may have changed it on save.
- **G11, the image URL check**: `write_page`, the narrative tools and the pack tools check a new image's URL against the
  project's assets (both URL forms). An asset's id is not derivable from its URL: on a miss the project's whole asset
  listing is read live once, at most every five minutes per project; then `IMAGE_URL_REFUSED` (within the window, at
  once, saying when the listing was read and when to retry).
- **`browse_asset_tree { refresh: true }`** reads a folder live first.
- **The sandbox check** `f7-art` (written, not run; passing on the mock in the ordinary suite): the outfit folder made and
  the loose piece moved on the real API, and the titled-block probe whose values go into `TITLED_BLOCK_DEFAULTS`.

## Unreleased: v3 F5c, orchestration: identity facts in bulk, query_facts, workstreams (23 November 2026)

[ADR 0069](adr/0069-v3-f5c-orchestration-identity-reconcile-query-facts-workstreams.md), building H6, H7 and H8 of the
owner-approved design [design/F5-orchestration.md](design/F5-orchestration.md). Migration `4300_workstreams_identity.sql`;
pack version `arkona-2026-11-23-f5c` (for the owner's approval). Nothing was run against a live system: the mock only.

- **H6, `arkona_identity_reconcile`**: many characters' identity facts and their tags as ONE job with one item per
  character (a culture split's 27 changes in one call): the identity page resolved, read fresh, only the given facts set
  (`set_facts`' plan), the tags recomputed from the new facts by the retag engine (grammar order, supplementary tags
  kept, the old value's own token replaced), both read back, `arkona_name_check`'s culture report per Naming Culture,
  `arkona_consistency`'s findings as follow-ups. A rename, a protected fact or an unmapped value refuses its item only; a
  hold or exception writes no tags. A dry run previews it all. Failures are isolated per item (the job engine learns
  `isolateItems`) and the job resumes. The approval boundaries are unchanged: direct at scope `write` for 10 pages or
  fewer, the bulk rail's ONE proposal with an item per character beyond, a proposal at `propose`; always a proposal until
  the owner approves the new pack version.
- **H7, `query_facts`**: the same fields of many pages as one compact table (`columns`, then `rows` as arrays; CSV),
  selected by Reference Type, tag, branch, kind, lifecycle or name, or every current identity page of a continuity; free
  from the stored sidebars, each row's coverage (`ok`, `stale`, `missing`) and the data's age stated; `live` re-reads with
  the estimate first.
- **H8, workstreams**: every write tool takes `workstream`, recorded on the job, the proposal, the journal and the
  tool-call log, and echoed; `bridge_workstream` sets a connection's default (12 hours); `bridge_workstream_report` reports
  a workstream in ChatGPT's five groups with a "still to do" drawn only from them, free; the dashboard's **Workstreams**
  page.
- **The sandbox check** `identity-f5c` (written, not run; passing on the mock in the ordinary suite).
- The mock's tree model takes a key-value row written as runs (`content`), as LegendKeeper does.

## Unreleased: v3 F5b, automatic actions for audits (23 November 2026)

[ADR 0068](adr/0068-v3-f5b-automatic-actions-for-audits.md), building H5 of the owner-approved design
[design/F5-orchestration.md](design/F5-orchestration.md). Migration `4200_automation.sql`; pack version
`arkona-2026-11-23-f5b` (for the owner's approval). Nothing was run against a live system: the mock only.

- **Settings per finding code** (Off, Propose automatically, Apply automatically), per project, the owner's alone with
  the step-up, journalled with the owner, the date and the governance write. Thirteen codes are eligible (the ADR lists
  each with its transformation, for the owner to confirm); the never-eligible ones cannot be flagged.
- **The governance record**: switching a code on writes its paragraph into Repository Automation's "Approved Narrow
  Automations", after the block-id sweep's, in the sweep's form; switching it off amends it (never deleted). The pack's
  approval is carried over the bridge's own write (no drift, no fail-closed); an edit in the app is still drift, and a
  bridge-managed paragraph edited outside the bridge is reported. On the Review page and Revertible: reverting the
  paragraph switches the code off.
- **The engine** (`automation-run`, 06:30 London, and "Run automation now"): every finding re-checked live (`FIX_STALE`
  skipped and recorded); Propose makes one proposal per code with an item per page; Apply writes as the new Automation
  principal at P3, journalled, on the Review page and Revertible, and reads each page back. Caps per code and per run
  (pack data, 25 and 100); the first failed verification, an unexpected error or an unknown outcome switches a code off;
  three skips in a row pause it; a guard catching a change makes an ordinary proposal and pauses it; nothing runs while
  automation or writes are paused, while draining or read-only, or while the governance has drifted.
- **The dashboard**: the Automation page (Quality group), "Pause all automation" (one click; resuming asks for the
  step-up), and the Overview's "Automation overnight" tile.
- **Agents**: `bridge_info` names the automated codes; no tool changes a setting.
- **The sandbox check** `automation-f5b` (written, not run; passing on the mock in the ordinary suite).
- **Before merge (ADR 0068 amendment 1)**: the approval is carried over the bridge's own write only for sources whose
  content is exactly as approved, plus the planned paragraph (another tab edited meanwhile is still drift); and every
  dashboard action that names a project takes it from the address and refuses a body naming another
  (`400 PROJECT_MISMATCH`): the Tagging page's actions acted on the default project on a bridge serving several.

## Unreleased: v3 F5a, supplementary tags, rulings, bulk actions and unknown outcomes (23 November 2026)

[ADR 0067](adr/0067-v3-f5a-supplementary-tags-rulings-bulk-actions-and-unknown-outcomes.md), building H1, H2, H3, H4,
H10 and H11 of the owner-approved design [design/F5-orchestration.md](design/F5-orchestration.md). Migrations
`4000_write_outcomes.sql` and `4100_tag_rulings.sql`; pack version `arkona-2026-11-23-f5a` (for the owner's approval).
Nothing was run against a live system: the mock only.

- **H1, the Approved Supplementary Tags**: the Tagging Standard's new section pinned and parsed as pack data; a listed
  tag is kept wherever it appears, after the grammar, never added and never proposed for removal; the seven pages of the
  23 November audit become corrections with the owner's arrays. A different list on the page is offered as a new pack
  version; drift is recorded even while a newer version waits.
- **H2, exception rulings** (the Tagging page's Exceptions tab, owner only): "Keep this tag here" (one page, tied to its
  tag array; lapses when it changes) and "Allow this tag everywhere" (the section's list edited as the owner's action:
  a dry run, the step-up, one revertible job). Agents suggest either with `arkona_retag_audit { suggestRuling }`.
- **H3**: every correction in full grammar order; a page only out of order is a correction in the same batch.
- **H4, bulk actions**: Proposals filters (tool, principal, age), select all matching across pages, "Reject all
  conflicted" and "Reject selected" (one confirmation), "Approve selected" (the step-up when a rail is inside), a running
  proposal never touched; Tagging's "Apply all corrections" and "Approve all these batches".
- **H10, unknown write outcomes reconciled**: read back with back-off for about five minutes and settled as applied,
  not applied or superseded (a new journal outcome); one that cannot be settled is the audits' `write_outcome_unknown`.
  Entry 3897 settles as superseded. The error card says "refused before it was sent" only when the request never left;
  a write whose connection broke after sending is `ambiguous: true` ("terminated" is `RESPONSE_INTERRUPTED`, upstream).
- **H11**: a caller's cancellation is "cancelled by the caller", classification `client`, not counted; a read that
  times out is `TIMEOUT`, retryable, retried once.
- **The sandbox check** `tagging-f5a` (written, not run; passing on the mock in the ordinary suite).

## Unreleased: R4.1, after the owner's sandbox runs (21 November 2026)

Fixes from the owner's live sandbox runs after R4 ([ADR 0066 amendment 1](adr/0066-cr-2026-11-r4-decisions.md)). No
migration; no pack version. Nothing was run against a live system: the mock only.

- **A template's default values are not existing values** (narrative-f4c N3: every chapter saved on Arkona became a
  canon proposal, because Continuity "would change" from the Chapter template's placeholder "Main CANON, or the AU's
  name" to "Main CANON"). Replacing a field value identical to the page's template default is a first fill for the
  canon guard's change rules (Continuity, Continuity Type), at entry and inside the lock; a real existing value, one
  character off the default included, is still protected, so R4-01 stays closed (a page whose Continuity differs from
  its template default still proposes, in Narratives or out). The page's template: the request's or job's own copy,
  or a narrative page's template by its kind (a chapter made in the app); never the tree's record of an older copy (a
  template's default may be a real value, as a Core template's Continuity "Main"). The
  lifecycle guard already read a placeholder's replacement as a first fill (it counts only lifecycle values); a
  template default that is itself a lifecycle state stays the lifecycle tools' (the owner's answer to Q1).
- **The mock's templates as the real ones**: the narrative test world's Chapter template holds the owner's placeholder
  texts (Story, Chapter Number, In-world Date, Continuity, POV, Chapter Plan, Draft Status; Act in the same style,
  assumed), the other narrative templates placeholders in their Continuity fields (assumed). N3
  fails with them on the R4 code, as on the owner's run.
- **The narrative audit reports a field still holding its template's default** as a leftover `narrative_placeholder`
  (the owner's answer to Q2), alongside the pack's patterns: the page's kind's template, from the snapshot's templates,
  and a value identical to its default for that field ("Draft, Revised or Final", which no pattern matched). A
  Continuity default is a placeholder, no longer a `narrative_continuity_mismatch`; a template Status naming a lifecycle
  state (Working) is never one (Q1, kept protected as built).
- **`arkona_chapter_plan`** fills a new plan's Continuity Type and Continuity, as the Story Map and Act Map carry them
  (found by the faithful templates: the placeholder was left in every plan and the audit read it as another
  continuity).
- **The sandbox checks** (all 17): each step prints a line as it starts and as it finishes and has its own timeout,
  which names it (a timeout is a FAIL); the clean-up is a registry run in the check's `finally` and again in the test
  file's `afterAll`, with its own timeout, each action once (`test/sandbox/steps.ts`). consistency-f4b no longer takes a
  full snapshot of the test world (about 1,500 pages, which outlasted its 30-minute timeout with no output and left its
  probe behind): it snapshots the probe's pages only, as a change snapshot over an empty base in its temporary database
  (`SnapshotService.capturePages`); narrative-f4c's N5 does the same with the story's pages. Proved on the mock with a
  step that never resolves (`test/sandbox-mock/steps-timeout.test.ts`).

## Unreleased: CR-2026-11-R4, the fourth independent review (21 November 2026)

**Critical, fixed here: on the reviewed code an agent at scope `write` could launder canon through Narratives** (R4-01):
one direct move took a `[BSRC]` page, or a canon index with its pages, into a story, out of the lifecycle and out of the
consistency check, and the narrative tags fix then stripped CANON on an ordinary approval (R4-02). Four more critical
findings turned the owner's ordinary "Pick the right value" into an edit of something not picked (R4-11, R4-20 to
R4-22). **Deploy this before anything else**; until then keep Claude's and ChatGPT's profiles at scope `propose` on
Arkona, approve no narrative audit fix and use no pick. The review covers everything merged after the third review's
fixes up to `b8da571` (#74 to #79: split completeness, F4a, F4b, F4b.1, F4c, F4.1, with ADR 0062's sessions from #73)
([docs/reviews/CR-2026-11-R4.md](reviews/CR-2026-11-R4.md); decisions in
[ADR 0066](adr/0066-cr-2026-11-r4-decisions.md), **accepted on 21 November 2026**: part A confirmed as built, part B
decided and built). 59 findings (6 critical, 28 high, 16 medium, 9 low), all fixed, each with a test that fails on the
reviewed code; one (R4-59) by the owner's decision. No migration. **After deploying, approve `arkona-2026-11-21-r4` on
the Packs page** (it supersedes `arkona-2026-11-20-f41`). Nothing was run against a live system.

### Moving into and out of Narratives (R4-01 to R4-10; ADR 0065 amendment 2)

The owner's rule: moving any page into or out of Narratives is a proposal, and never changes its lifecycle silently.

- **Narratives in the lifecycle guard**: a page or subtree moved into Narratives (or created, copied or restored there by
  any route but the narrative tools), or moved out of it, is a proposal at every scope on every route, judged again
  inside the lock; canonical when a page of it carries a lifecycle signal, the proposal naming those pages.
- **Markers**: `to: null` declares placement and a new page's first state only; the narrative tags fix only adds tags.
- **`create_resource` under Narratives** refuses a Status in `facts` and status or lifecycle tags (AU included).
- **The narrative indexes' names** are never given to a page (every create and rename route; `arkona_story_create`:
  `NARRATIVE_INDEX_NAME`); the facts index resolves Narratives by id, as the tools do (every candidate when ambiguous).
- **The dateline fix** replaces a first line only when it reads as a date (an epigraph is kept).
- **`arkona_chapter_check`** resolves names against pages outside Narratives only.
- **Canon filed under Narratives stays canon** (NA-43, LD-10): a page there whose name carries a lifecycle prefix is still
  evidence for the facts index and a known name for the chapter check, while the audit reports it.
- **The lifecycle tools** refuse a whole set touching Narratives and a `promote_page` or `unarchive_page` destination
  inside it.
- **Canon in a story**: never read as a map, plan or chapter; the writing tools refuse the story
  (`NARRATIVE_LIFECYCLE_PAGE`); the audit reports it (`narrative_lifecycle_page`). `arkona_chapter_save` checks the
  chapter is still in its story inside the lock before revising it.

### "Pick the right value" (R4-11 to R4-19; ADR 0066 P1 to P7)

- **Each edit is placed where the check read the value, never searched for**: the sentence (or the field's `;` clause)
  found exactly once on the page as it is now, the date whole at its offset and in one text run (outside any closed
  bracket first); only that run is edited. A sentence, clause or row changed since the check, a quotation, a date split
  by formatting and a page archived, renamed or moved since are listed and left; the job checks each page's name,
  parent and tags again inside its locks.
- **A field keeps its runs** (line breaks, bold, links); **an identity value keeps its qualifier** (only its principal
  part is replaced).
- **The dashboard sends the value it showed**; when the side reads otherwise now, `SIDE_CHANGED` and nothing proposed.
  A typed value must read whole as one date (a range or a line break is `VALUE_UNREADABLE`).
- **A chronology row is compared and written whole**, its marks kept: for the pick, every `update_timeline_event`, and
  its Resume (LD-08). The planning reads each page once more (ADR 0064's Costs table amended). The facts index is
  rebuilt once after deploying.

### "As of" and consistency (R4-20 to R4-41; ADR 0064 amendment 3)

- **Who governs the verb**: a name after a relational particle ("The daughter of …", "bint", "ibn", "née") or after a
  capitalised word that is no title is nobody's subject; rows use the same rule.
- **The date of the clause**: brackets skipped, a colon or a relative clause ends the scan, and a birth's or death's
  date is reached from the verb directly or through one "in / on / at / to <place or parents>"; "X or Y" is the span of
  both; "between", "by" and "no later than" give no date.
- **Shared names**: a key several characters own, as a name, an alias, a given name or a title, counts only on its own
  pages. **Aliases**: ";" and "," split only outside brackets; a bracket is a note only when it holds a date or note
  words; "(birth name X)" is the alias X.
- **Deaths and returns**: a date inside a death's own span is Unestablished; a death restated on another Authoritative
  page feeds the death guard; an upper bound ("Deceased (by …)", "died by", "no later than") is no death date; an
  approximate "Deceased by c. …" holds only after its margin; "born again" is a return.
- **The Life State**: a value in doubt ("Alive (presumed)", "Alive?", "unconfirmed") records nothing; "Alive as of /
  until / through / last attested <date>" dates it; "no longer alive" attests nothing.
- **AUs**: an AU's own pages first, else Main CANON's values labelled; an AU's own value is never compared with an
  inherited one.
- **Non-current material** counts only as a heading's own qualifier (every Unicode dash a dash) or a row's bracketed
  note; a container (an expand, a layout column) opens its own heading frame.
- **Identity values** compare their words in order (the character's own given name and surname may be swapped); names
  differing only in accents are **Spelling differs** (information).
- **Elapsed years** count year indices (no year 0) and anniversaries by month and day; "Attested through X" with no
  birth attests X; a date that may come before the birth says so (`maybeUnborn`).

### Characters with more than one life (the owner's request L; R4-58)

- **Life phrasings** (pack data): a life's span ("First life <date>–<date>"), birth ("second life born <date>"), death
  ("second-life actual death at <date>"), a restoration ("restored to life … <date>") and a recollection.
- **`arkona_as_of`** places a date in a life, between lives ("Between lives (recorded)") or after a restoration, and names
  the life (`life`, `lives`, the elapsed years within it); **`arkona_consistency`** agrees with any life's birth or death;
  **`arkona_chapter_check`** reads "Between lives" as not alive. Mehrana al-Khalid's two true births are no longer
  Contradictory; "4A 960" is no date of Arkona's calendar (the Fourth Age ends on Zahras 36th, 4A 950) and is refused
  with the calendar's reason.

### The dashboard's sessions (R4-42 to R4-50; ADR 0062 amendment 1)

- **The consent page asks for the step-up** before a scope raise, a new profile above the default scope, or a
  connection on a profile at scope `write`: on the page itself ("Confirm it’s you": the authenticator code, or the
  password without one; counted with the sign-in limits; audited `owner.reauth`, `via: consent`), then the same pending
  request goes on. Nothing is applied and no code issued without it, so a stolen cookie alone no longer yields a
  write-scope connection. Ordinary `read` and `propose` connections and lowerings are not asked.
- **Approving a proposal** asks for the step-up when the rail that made it a proposal was the deletes, bulk or assets
  rail (its recorded reason), and when its operations meet a guarded rail with the low-level tools' removals (a block or
  a row deleted, a list write that drops entries, text taken off a pack page) and member administration's removals
  (`removeMember`, `revokeInvite`) counted.
- **A project's chronology settings**: confirming or changing them asks for the step-up; a reset stays one click.
- **An idle open tab no longer keeps its session alive**: the dashboard marks every request it sends without the
  owner's input (`X-LKB-Background: 1`: refresh timers, reloads for live events and for the stream starting afresh, the
  session check after the stream drops, anything a minute after the owner's last input), and the bridge checks those,
  and the live stream itself, without counting them as a use.
- **Sign out everywhere** also revokes sessions already past their end (they cannot come back if the clock is set back).
- **The bounce page** answers top-level navigations only (never another site's image, fetch or frame) and is never
  framed.
- **A wrong current password** on the Account page is shown again instead of being hidden as a sign-out.
- **The owner's decisions** (ADR 0066 part B, 21 November 2026): **resuming a paused job** asks for the step-up (R4-59),
  and so do **resuming a job stopped part-way** (`resume-stopped`), a **forced step retry** and **starting a restore
  rehearsal**; pausing, a normal retry (it checks first) and a rehearsal's plan stay one click. With
  `LK_ALLOW_MEMBER_ADMIN` on, **a member or an invite taken away is a delete at entry too**: an agent at scope `write`
  proposes it (`proposed because: delete (1 project member)`).

### The lead's own, the owner's queued items and request S

- **The tool lists** (R4-51 to R4-53): the narrative and consistency tools are listed only while the APPROVED pack version
  carries their rules (they read it at every call; a version waiting for approval listed them and they refused); a
  connection the owner moves to another profile tells its connected sessions (`notifications/tools/list_changed`); the
  lists no longer parse the pack's rules 18 times at every MCP request (`PackService.peek`, `approvedRules`).
- **ADR 0063 decision 3, completed** (R4-54): a name without its trailing generic word must keep two words to resolve,
  so "the Tagging Standard" is a near miss for the tab "Controlled Native Tagging Standard" even where a one-word heading
  or tag "Tagging" exists.
- **The owner's request S, the sandbox checks on the mock**: every `test/sandbox` check runs in the ordinary suite against
  the mock LegendKeeper through the same runtime and harness as the owner's run (`test/sandbox-mock/`); any item that is
  not PASS or NOTED fails the build, with the whole report printed (never a slice of a tool's answer). The mock models
  what the owner's runs established of LegendKeeper behind an opt-in faithful setting (`test/sandbox-mock/faithful.ts`,
  each behaviour with its source) and a template copy's documents (`copyTemplateDocuments`); the older tests see what
  they always saw.
- **narrative-f4c's N3** (R4-55): `arkona_chapter_save`'s read-back of a NEW chapter compared the chapter's Markdown with
  the first page document listed; a Chapter template with a second page document (LegendKeeper lists a copy's documents
  in no stated order), or a block of the template's that the job keeps, made it differ at its first word, the dateline.
  It now compares what the job sent, to the document it sent it to (`readBack.compared`). The check says which condition
  failed and prints the whole answer, follows a job still running past the tool's wait, and takes its snapshot before
  N5.
- **The chapter tools without a snapshot** (R4-56): `arkona_chapter_check` and `arkona_chapter_context` refuse
  `NO_SNAPSHOT` on a project with no full snapshot yet (they answered `CHAPTER_UNREADABLE`).
- **A new sandbox check, `assumptions-r5`** (written, not run): Z1 a template copy's documents and the one named Main;
  Z2 and Z3 a row's and a paragraph's runs kept when one run's text changes.
- **The owner's queued items**: a split's new owners answer for Source Boundaries and Unresolved Material only where the
  pack expects them (`splits.sections`, by Reference Type, role or owner type; on Arkona not an Art or specialist page);
  Aliases split at semicolons and at commas outside brackets; and the third review's four low findings (R3-56, R3-58,
  R3-59, R3-60), their tests now passing.
- **Memory** (scope item 8): the facts index, the consistency tools, the narrative reading tools and the calendar loader
  run repeatedly with the heap back to its baseline (`test/review/r4-memory/new-paths.test.ts`); every maintenance job
  three times on a world with characters and a story keeps nothing (opt-in, `maintenance-r4.test.ts`).
- A flaky ADR 0062 test fixed (`test/auth/sessions-r3.test.ts` compared a session's end with a wall clock read after
  the request).
- **A resumed timeline change keeps its rows' marks** (LD-08): a stopped `update_timeline_event`, resumed, rewrote its
  rows from the block the first run planned; it now writes each row as read now with only the changed cells replaced.
- **ESLint and Prettier ignore `.claude/`**: a coding agent's worktrees inside the checkout made a whole-repository lint
  run out of memory.

## Unreleased: v3 F4.1, from the owner's check of the live tools (ADR 0064 amendment 2, ADR 0065 amendment 1, 20 November 2026)

No migration, no new ADR. **After deploying, approve `arkona-2026-11-20-f41` on the Packs page** (it supersedes
`arkona-2026-11-20-f4c`), then re-run `arkona_as_of_coverage` and the `narrative-f4c` sandbox check.

- **Coverage agrees with `arkona_as_of`**: one resolver for a birth or death (the identity page, its own prose, the
  chronology rows and other Authoritative pages, by name and alias), never the identity page's sidebar alone;
  `detail: "full"` lists each character's bucket (`byCharacter`). A property test pins both directions.
- **Alive phrasings** (pack data): a Life State whose principal part starts with "Alive" or "Living" records the
  character alive, a date there ("Alive in 5A 931") attesting the life up to it; "living at <date>" and "present <date>"
  in a Temporal Scope attest the life through the date. The death guard is kept.
- **One alias parser**: Aliases split at semicolons, each alias's trailing bracketed note dropped ("Rita von Katzen
  (4A 99-192)" → "Rita von Katzen"), for the facts index, `arkona_as_of`, `arkona_consistency`, `arkona_brief`,
  `arkona_name_check`, the character tools, the change impact and the rename review (which had its own). Commas no
  longer separate aliases.
- **Race references** in the singular or the plural, through the race token map, among the Race Core References under
  Races of Arkona ("High Elf" → "High Elves - Core Information").
- **The calendar on demand**: `Chronology.loadCalendar`, the loader `calendar_date` uses, is called by every tool that
  reads dates (`arkona_chapter_save`, `arkona_chapter_plan`, `arkona_story_create`, `arkona_chapter_context`,
  `arkona_chapter_check`, `arkona_as_of`, `arkona_as_of_coverage`, `arkona_consistency` and the extractor): one read when
  the calendar is not kept. A calendar that truly cannot be read is refused as before (`CALENDAR_UNAVAILABLE`), with the
  reason in `loading`.
- **The sandbox harness**: `copyBridgeState` now copies the calendars the bridge keeps (their absence made the owner's
  `narrative-f4c` run fail at N3), and `narrative-f4c` reads the calendar first (step C1).

## Unreleased: v3 F4c, fiction (ADR 0065, 20 November 2026)

From the owner-approved design [design/F4c-fiction.md](design/F4c-fiction.md) (E1 to E10). No migration. **After
deploying, approve the new pack version `arkona-2026-11-20-f4c` on the Packs page** (it carries the narrative layout, the
narrative tools' switches and the two fiction Design References pinned by name); until then the narrative tools are not
listed and the narrative audit reports nothing.

- **The layout as pack data** (`rules.narrative`): Narratives, Continuities and Main CANON found by name; a story's Story
  Map first; acts `Act <n> - <Title>` with their `Act <n> Map`; chapters `Chapter <n> - <Title>` numbered across the story;
  plans `Chapter <n> Plan`; inside Narratives the Story Map first, then by number (Act 10 after Act 9), in every tool that
  places a page and in the ordering audit.
- **Narrative pages**: no [BSRC] or [BWRK] prefix, no lifecycle (the lifecycle tools refuse them), tagged `Narrative`, the
  kind and `AU`; exempt from the owner body rules, the completion gate, the split triggers, the tagging grammar and the
  audits' rules checks; never canon evidence (the facts index never reads them; `arkona_brief` refuses one).
- **Writing tools** (direct at scope `write`, proposals at `propose`): `arkona_story_create`, `arkona_chapter_plan`,
  `arkona_chapter_save` (the dateline written from In-world Date; the date read by the calendar; revised in place with
  `baseVersion`; the Drafting Gate, `overrideGate` with its reason on the Review page; read back word for word),
  `arkona_chapter_insert` and `arkona_chapter_move` (renumbering as items; more than 10 pages a proposal).
- **The narrative audit** (category `narrative`, 25 `narrative_*` codes): structure, numbering, plans against chapters,
  open gates, datelines, backwards dates without `Flashback`, dates outside a span, placeholder text; "Propose a fix" for
  the mechanical ones (a continuity index, tags, a link, a number, a dateline, the order), always ONE proposal.
- **Reading and promotion**: `arkona_chapter_context` (free: as-of states, briefs, chronology, contradictions, the
  plan's constraints and gate, the previous chapter's closing state, each labelled by evidence class),
  `arkona_chapter_check` (read-only: people at the date, presence, births and deaths in the prose, new-lore candidates,
  Archived-only names and Locations; labelled Contradicts canon, Not in canon (candidate), Unestablished in canon) and
  `arkona_promote_from_chapter` (canon proposals through the existing tools whatever the scope; facts and texts as ONE
  proposal of items; the chapter cited in the proposal's note only).
- Governance sources may be found by their page's name (any dash); `plan-baisheng-stories` maps to the narrative tools.
- `get_bridge_guide` part "Arkona fiction", with the Workflow's working sequence.
- The sandbox check `narrative-f4c` (written, not run).
- **On top of F4b.1** (merged in; `arkona-2026-11-20-f4c` supersedes `arkona-2026-11-20-f4b1`, so approving it covers
  both): the age phrasings (`rules.consistency.ages`, read by `arkona_chapter_check`); the bare-range attested phrasing
  ("5A 900 - 5A 931", F4b decision 6; the coverage report counts these as attested bounds); "Deceased by <date>" as an
  upper bound read by `arkona_as_of` only ("Deceased (recorded by 5A 931)" at or after it; never compared); D9 in
  `arkona_as_of` inheriting Main CANON's attested life and Life State too, the state labelled "inherited from Main
  CANON"; and D7 amended by the owner's ruling: a Life State of "Alive" (`aliveValues`) records the character alive at
  the present, so with a recorded birth they are Alive (recorded) from it to the present (Yasmin al-Naim at 4A 120, in
  Main CANON and inherited in Moonfall), with its guard: a recorded death always wins inside its own span (from a death
  to the next recorded birth or return "Deceased (recorded)"; after the last death with no return, "Unestablished
  (recorded death; current Life State Alive)", never Alive across the gap). A return ("Reborn / Returned / Reincarnated
  <date>", `attested.scope.return`) is an attested start of life, never a second birth.

## Unreleased: connected sessions are told when their tool list changes (20 November 2026)

From the owner's report: after approving `arkona-2026-11-20-f4b`, a Claude session connected before the approval kept
the old tool list until the bridge restarted. Every `tools/list` was already worked out afresh per request; the client
had simply never been told to ask again.

- The server advertises `tools.listChanged`. A watch (`src/mcp/tool-list.ts`) follows everything that can change a list
  (a pack's rules or approval, a project served or not, a profile's scope or its low-level switch) and compares a
  fingerprint of what would be listed; when it moved, every connected 2026-07-28 session listening on
  `subscriptions/listen` gets `notifications/tools/list_changed` at once. A change that lists the same tools sends
  nothing.
- A 2025-era session (stateless serving: no stream a change could be pushed on) is told on its NEXT request: the bridge
  remembers the list each caller was last given, and sends the notification on that request's own response stream
  before its answer (once). Its next `tools/list` shows the new list.
- `test/tools/tool-list-changed.test.ts`: a pack approval that lists a new tool, a profile's scope change, a 2025-era
  session told on its next call, and a change that lists the same tools sending nothing.

## Unreleased: the consistency-f4b sandbox check makes its probe with the raw client (20 November 2026)

From the owner's sandbox run of `consistency-f4b`: F2 failed because the check made its throwaway Authoritative
`[BSRC] … - Character Core` through the bridge's governed `createResource` as the system principal, and the canon guard
correctly refused it. The canon guard is unchanged.

- The probe's pages (the throwaway index, the Core, the restating page) are made and deleted with the sandbox runtime's
  raw client (`test/sandbox/f4b-probe.ts`, as the assumptions checks make theirs: the governor paces and counts them and
  requires If-Match on the versioned write; no job, proposal or guard of the bridge is involved), then a tree sweep shows
  them to the bridge. The consistency check, the owner's pick, the approval and the read-back go through the bridge as
  before (ADR 0064, amended).
- `test/consistency/sandbox-probe.test.ts` (mock): the helper never creates a `[BSRC]` page through the governed route,
  and the sandbox check makes no governed create or delete.

## Unreleased: v3 F4b.1, the consistency check after its first live run (ADR 0064 amendment 1, 20 November 2026)

From the owner's review of the first run on Arkona (run `apr_7e189380f2f0ee05`: 4 Contradictory, all false; 5 Gaps; 39
Unreadable, most readable; 12 of 299 births readable). No migration. **After deploying, approve the new pack version
`arkona-2026-11-20-f4b1` on the Packs page**, then re-run the coverage report and `arkona_consistency { all: true }`.

- **Rule A, subject attribution**: a sentence is the governing name's (the name directly before the verb in its own
  clause, with only titles and appositives between), never the page's character because it is on the page.
- **Rule B, the date inside the clause**: the first date-shaped text after the verb; nothing date-shaped is no fact;
  "unreadable" only for a date-shaped text the calendar refuses.
- **Rule C, chronology rows**: by their columns only, never as their joined text.
- **D**: a dateless "Deceased" is a state; "Deceased by <date>" a bound; "death date unestablished" a gap.
- **E**: identity values compared by their principal value (before the first `;`, `(` or " - ").
- **F**: "Pre-Rewrite" and "Author-Facing" sections and chronology rows left out unless `include: ["pre-rewrite"]`
  (labelled Historical material differs); switched on, by the owner's ruling.
- **G**: `arkona_as_of_coverage` puts each character in one bucket (they add up), with a recorded death and an unreadable
  birth as flags.
- On the integration world built from the run's excerpts: Contradictory 4 → 0, Gaps 4 → 1, Unreadable 16 → 1.

## Unreleased: v3 F4b, the consistency check and "as of a date" (ADR 0064, 20 November 2026)

From the owner-approved design [design/F4b-consistency-and-as-of.md](design/F4b-consistency-and-as-of.md) (D1 to D10).
Report only (Repository Automation's Default Boundary); the one write is the owner's own pick, as one proposal.
Migration `3900_consistency.sql`. **After deploying, approve the new pack version `arkona-2026-11-20-f4b` on the Packs
page** (it carries the phrasings, the present day and the "c." margin); until then the four tools are not listed and the
audits' consistency category reports nothing.

- **`arkona_consistency`** (free): births, deaths and identity facts the identity page states one way and another page
  another, and chronology rows against the same event on a page they mention; labelled Contradictory, Proposal differs
  from canon, Gap, Historical or Unreadable; never a winner. Stored runs, paged with `runId`.
- **`arkona_as_of`** (free): characters at a date (or `now`, the pack's present 5A 931): born where, elapsed calendar
  years (exact, a range, "not yet born", or none), the state recorded (Alive, Deceased or Unestablished: an attested life
  never proves survival), the chronology rows around it, and open contradictions. Never apparent age.
- **`arkona_as_of_coverage`** (free): who has a readable birth, a recorded death, attested bounds or none; never a task
  list. **`arkona_consistency_suggest`**: an agent's suggested value, shown to the owner, applying nothing.
- **The audits' `consistency` category**: Contradictory pairs only, codes `consistency_birth`, `consistency_death`,
  `consistency_identity`, `consistency_chronology`. **`arkona_brief`** (and the character brief) gain a `consistency`
  line.
- **Pick the right value** (the Audits page, a step-up): ONE proposal, one item per disagreeing page (a field's date, a
  sentence's date, a chronology row through `update_timeline_event`'s plan); the side picked untouched; Revert works.
- `update_timeline_event`'s planning is now `planEventChange` (shared with the pick; behaviour unchanged, tested).
- The sandbox check `consistency-f4b` (written, not run).
- Also: the sandbox check assumptions-r4's Y2 builds its table as LegendKeeper takes it (`tableRow` and `tableCell`
  children), pinned by `test/contract/sandbox-table-shape.test.ts`; ADR 0061 decision 8 records Y1 (board, map and
  timeline timestamps do not move on an edit: the content comparison stays).

## Unreleased: v3 F4a, the governance drift audit, the name check and the topic brief (ADR 0063, 19 November 2026)

From the owner's repository check of 19 November 2026 ([ADR 0063](adr/0063-v3-f4a-governance-drift-names-and-briefs.md)).
All three are read-only (Repository Automation's Default Boundary: report, never repair); none writes to LegendKeeper,
and none infers. No migration. **After deploying, approve the new pack version `arkona-2026-11-19-f4a` on the Packs
page** (it carries the equivalence map and the cultures index); until then the package tools refuse as for every new
version, the governance category reports nothing, and the name check looks up no culture owner.

- **The governance drift audit** (the audits' new `governance` category, free, in every run after the nightly full
  snapshot). It reads every tab of the governance root (Arkona's AI REPOSITORY, the pinned sections included) from the
  snapshots and reports `governance_unknown_tool` (warning: a name in tool form the bridge does not have, an old bridge
  call such as `write_lk {"job_action":"guide"}`, or a retired tool name), `governance_external_name` (a kebab-case skill
  name such as `format-baisheng-owners`) and `governance_missing_reference` (a page, tab or standard named in a Startup,
  Related Guidance, Source Boundaries or Dependencies section that resolves to nothing, read generously as the owner's
  review asked: a page's subject with its prefix, a leading "Arkona -" and a trailing generic word removed, a tab, an
  alias or a tag, in any area, so "Fiction Writing" is the Design References page "Arkona – Fiction Writing Reference";
  a near miss such as "LK Bootstrap" names the closest match, the root's "AI Bootstrap" tab, and a name that is only part
  of a longer one, such as "the Tagging Standard", is a near miss naming that name and its page, never silent). Each carries the
  replacement the pack's equivalence map suggests (`get_bridge_guide`, `arkona_appraise_owner`, `arkona_change_impact`,
  the chronology audit, `arkona_visual_hygiene`, `arkona_working_digest` (partial)), or a near miss's closest match, or
  else a tool near it in spelling, to copy into a `write_page` edit by hand; no fix is ever proposed. **Allow this
  name** on the Audits page
  silences a real external skill for good (audited `audits.allow_name`; the list is in the audit settings).
- **`arkona_name_check`** (free): namesakes among the current characters (Authoritative, Working, AU; never Archived)
  by full name in either order ("Asagiri Miyabi" finds "Miyabi Asagiri"), given name, surname or alias, normalised for
  case, accents and prefixes, each with its identity page, Naming Culture and Life State; with `namingCulture`, its
  culture owner under Arkonan Cultures (through the culture map), that owner's naming sections and the characters
  recorded with it; an unmapped culture is said so. It never suggests or infers a culture, race or nationality from a
  name, and never proposes a rename. `arkona_create_character` and `arkona_rename` run the namesake part: an exact
  full-name match is a `NAMESAKE` warning in the preview and in the proposal's summary; never a refusal.
- **`arkona_brief`** (free; `live: true` one read): the brief on any subject (a nation, polity, culture, religion,
  place, event, magic system, item; a character is delegated to `arkona_character_brief`): its owners with their
  lifecycle, Reference Type, Scope, Last Major Revision and tags; their Dependencies one level (a Dependency on a Working
  or Archived page flagged, quoting Project Navigation) and incoming Dependencies; Source Boundaries and Unresolved
  Material (cut with a handle); Related Sources; the chronology rows naming it or an alias, with KCY and age table;
  Working pages and pending proposals touching it; its open findings; and how fresh each source is. Every item labelled
  by lifecycle, never merged; the Legacy Canon Archive and Design References left out unless `include` names them; an
  ambiguous name refused with the candidates.
- **Guidance.** `get_bridge_guide`'s "How to decide" puts `arkona_brief` first for any subject (before `search` and
  `read_document`) and makes `arkona_name_check` part of every character intake and rename; a new guide part, "Arkona
  briefs and names". The descriptions of `search`, `read_document`, `arkona_create_character`, `arkona_rename` and
  `arkona_character_brief` point to the new tools. Two more tools are listed (74 in a `write` profile).

## Unreleased: split completeness, and the owner's run of the third review's sandbox checks (19 November 2026)

Two items from the owner's tests, after R3 was merged and deployed. No migration; deploy normally. Agents' splits now
answer for each new owner's Source Boundaries, Unresolved Material and Dependencies (below), so a map that worked before
may be refused until it does.

- **A split's new owners are complete** ([ADR 0059 amendment 1](adr/0059-v3-f3e-splits.md#amendment-1-a-splits-new-owners-are-complete)).
  When the source has Source Boundaries or Unresolved Material, each new owner addresses each:
  - items of it moved there, which go under that section's own heading;
  - the agent's text, in new optional fields like `purpose`: `sourceBoundaries` and `unresolvedMaterial`;
  - `notApplicable` with a reason, which the proposal shows the owner on the destination's item.

  Otherwise the plan is refused with `SPLIT_SECTIONS_UNADDRESSED`. The bridge never writes these sections' content
  itself. The plan suggests the source's own Dependencies as each new owner's starting list
  (`completeness.suggestedDependencies`). An empty list needs `noDependencies: { reason }`; otherwise the plan is
  refused with `SPLIT_DEPENDENCIES_UNADDRESSED`. Contradictory answers are refused with `SPLIT_COMPLETENESS_CONFLICT`.
  The plan, the proposal and the split's `report` list what is still owed under `nextSteps`, each with its tool:
  - a section the surviving source gave away whole (`write_page`);
  - an unmapped page depending on the surviving source (`set_facts`);
  - each new owner's "not applicable" and "none" answers.

  A split's new owner passes the appraisal's `boundaries_missing` rule (tested, read live).

- **X6: the retag read-back compares content, not timestamps.** `getResource`'s `updatedAt` does not move on a content
  edit (the owner's run), so the read-back's fingerprint no longer uses any document timestamp:
  - a page document is compared by its block version;
  - a board, map or timeline document by a hash of its content, as the snapshots take it (2 more reads for a board,
    4 for a map, 6 or more for a timeline).

  This was the one check that used a resource-level timestamp as a content-change signal; the bridge's other
  `updatedAt` uses are its own tables' or are left out of hashes. Corrects ADR 0060 and ADR 0061 decision 8.

- **X2: a label the bridge wrote is compared.** A custom mention label inside a table cell is kept as sent, so the
  generic verify (and the sidebar check) now ignores a mention's `name` always, and its `text` only where the bridge
  sent none (LegendKeeper filled it in). A label the bridge wrote is compared. ADR 0061 decision 11's rationale is
  corrected.
- **X5: block lookups are per document.** One block id can exist in two documents of one page. Chronology rows and
  moves, their Revert targets, the rename tool's chronology items (`chronology:<document>:<row>`) and the appraisal's
  change impact are now keyed by (document, block), never by the block alone. The journal lookup's guidance asks for the
  document too.
- **New sandbox check** (written, not run): `test/sandbox/assumptions-r4.test.ts`, for the owner:
  - Y1: whether a board's, a map's and a timeline's own timestamps move on an edit (NOTED), and that their content
    shows it;
  - Y2: a custom label, in a paragraph and in a table cell, kept and verified;
  - Y3: one block id in two documents, read and edited per document.

  Run it with:

  ```bash
  sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- assumptions-r4
  ```

## Unreleased: ADR 0061 accepted, the third review's owner decisions built (19 November 2026)

The owner confirmed all eleven choices of [ADR 0061](adr/0061-cr-2026-11-r3-decisions.md) part A and decided part B:
1 (b), 2 (a), 3 (b), 4 (b), 5 (b), 6 (b). Built here; the five findings' tests (kept as `it.fails`) now pass, and four
low findings stay open for the next slice (R3-56, R3-58, R3-59, R3-60). One migration, `3810_resume_decisions.sql`
(`jobs.cancelled_by`, `job_stops.continued_as`); it runs at start.

- **Text emptied through a low-level tool is a removal** (R3-53, decision 1 (b)). A request through `lk_api_write`,
  `lk_api_batch` or `lk_op_*` whose `replaceDocumentBlocks`, `updateBlock` or `replaceBlock` writes take the pack's
  `splits.guardWords` (120) words or more off a pack page is a proposal under the deletes rail, even with every block id
  kept: `proposed because: text removal (… words off “…”, a page of a character’s set; the pack's threshold is 120)`.
  Counted over the whole request, per page, on what LegendKeeper holds now; the split guard's own test says which pages.
- **The split guard stays per edit** (R3-52, decision 2 (a)): it steers agents; each edit is on the Review page.
- **A cancel stands** (R3-54, decision 3 (b)): the bridge records who cancelled a job (`owner`, `system`, or the agent),
  and an agent's `bridge_job_resume` of a job it did not cancel itself is refused (`CANCELLED_BY_OWNER`).
- **The rails at Resume** (R3-55, decision 4 (b)): an agent's Resume judges its profile's safety rails again, live, on
  the steps left; when one now covers a step, nothing runs: the rest becomes one proposal for the owner
  (`proposal_captured`, with `proposedBecause`), and the job is not resumed again while it stands (`REST_PROPOSED`).
- **A retag revert leaves a page renamed or moved since** (R3-57, decision 5 (b)): "as the job left it" is the page's
  tags, name and parent.
- **Resume reads a differing write back again** (decision 6 (b)): before a stopped job continues, each write that read
  back a difference (or could not be read back) is read again; one that now reads back as planned counts as verified,
  marked `putRightSince` in the job's result. A split resumed after one verifies and proposes phase 2 as any other.

## Unreleased: ADR 0062, dashboard sessions for 30 days and a step-up for sensitive actions (19 November 2026)

The owner's request after the third review: the dashboard's session ended within the hour, where the previous bridge
kept it for 30 days ([ADR 0062](adr/0062-dashboard-sessions-and-step-up.md), accepted on 19 November 2026 with the
owner's rule for the step-up: tightening is one click, loosening asks). No migration; deploy normally. Remove a lower
`AUTH_SESSION_TTL_SECONDS` from the env file to get the 30 days.

- **A sliding 30-day session.** A session lasts 30 days from its last use: each use of the dashboard or the consent page
  moves its end 30 days on (at most once a minute) and renews the cookie; the live stream's periodic check is no use,
  so an idle open tab does not keep it alive. `AUTH_SESSION_TTL_SECONDS` defaults to 2,592,000 (was 43,200, fixed from
  sign-in); an explicit lower value still wins. Sessions stay on the server under the token's SHA-256, so
  they survive a restart and can be revoked; the Account page shows how many are active.
- **The cookie is `SameSite=Strict`** (was `Lax`), `HttpOnly`, `Secure`, `__Host-`. The three pages reached from
  another site (Claude's consent page, Google Drive's return, a link to the dashboard) answer such a navigation, once,
  with a small page of the bridge's own (no script) that opens the same address again from the bridge, so the cookie
  comes with it (never twice in a row: a 30-second marker stops a loop).
- **Sign out everywhere** (the Account page; `POST /api/admin/security/sessions/revoke-all`): every owner session ends,
  this one included. No step-up (it only takes access away). Event `logout.everywhere`, audit `owner.sessions_revoked`.
- **The step-up**: the authenticator code (or a recovery code) within the last **10 minutes** (was the password and the
  code within 5), or the password when no authenticator is set up; with one set up, the password alone is refused.
  Asked for keys and secrets (a personal access token at any scope too), a scope raised (a profile's or the default
  scope, a connection moved up or to a profile at scope `write`), the settings (the bridge's, a project's, the budgets',
  a maintenance job's switch, schedule and run size, every off-site setting, retention, the connections' clean-up, the
  audits') and releasing a brake (read-only off, resuming writes, undraining, a project's included), pack approval, and
  the guarded rails: approving a proposal that deletes, touches more than 10 pages or deletes or moves an asset (judged
  on its operations, whoever proposed it), the owner's own retag batch of more than 10 pages, deleting a rehearsal's
  root. Tightenings and brakes stay one click: lowering a scope, moving a connection down, read-only on, ChatGPT's file
  source off, pausing writes and draining, Sign out everywhere, revoking a connection or a token, cancelling a job,
  switching most jobs off, rejecting a proposal.
- **The dashboard**: any change answered `REAUTH_REQUIRED` opens the step-up dialog (the code only, or the password),
  once for changes refused together, then is sent again; a wrong code stays in the dialog (it used to send the owner to
  the sign-in page, as did a wrong current password). When the live stream is refused, the dashboard checks its session
  once and, signed out, goes to the sign-in page instead of reconnecting every three seconds.
- **The owner's decisions** (ADR 0062, accepted): tightening is one click, loosening asks; so lowering a scope, moving
  a connection down, switching ChatGPT's file source off and read-only on are one click (as ADR 0057 had them), every
  off-site setting keeps the step-up, resuming writes and undraining ask; the step-up is the code alone.
- Tests: `test/auth/sessions-r3.test.ts`, `test/ui/sessions.test.tsx`, `test/ui/live.test.tsx`; the tests of the old
  rules now assert these (`test/admin/r2-scope-reauth.test.ts`, `test/auth/owner.test.ts` and others).

## Unreleased: CR-2026-11-R3, the third independent review (19 November 2026)

**Critical, fixed here: on the reviewed code an agent at scope `write` could get canon text the owner had left out of an
approved rename rewritten** (R3-12, R3-25): an ordinary direct edit of the same page while the rename waited or ran made
its rebase apply the edits of unticked items, quotations and history among them, reported verified. Three more critical
findings needed the owner's own approval or Revert (a split losing a moved block, R3-18; a partial Revert of a split
leaving its sections on no page, then deleting their only copy, R3-09, R3-10). Deploy this before the next approved
rename or split. The review covers `88c640e` to `6eeff4c` (F3.5, R2.1, F3d, F3d.1, F3e, F3f; ADRs 0056 to 0060)
([docs/reviews/CR-2026-11-R3.md](reviews/CR-2026-11-R3.md); decisions in
[ADR 0061](adr/0061-cr-2026-11-r3-decisions.md), proposed). 66 findings (5 critical, 26 high, 21 medium, 14 low): 57
fixed, each with a test that fails on the reviewed code; 9 open, their tests kept as `it.fails`. One migration
(`3800_split_unverified.sql`, the split's new `unverified` state; it runs at start); deploy normally
(`sudo systemctl daemon-reload`: the unit file changed). Nothing was run against a live system.

- **A clean restart (the owner's fix A).** On SIGTERM the bridge answers 503 "the bridge is restarting"
  (`BRIDGE_RESTARTING`), lets requests already sent to LegendKeeper finish (at most 10 s), stops each job at its next
  step boundary (never part-way through a write) and records it queued to continue at the next start, ends every wait
  for budget, pacing, a lock or a back-off at once, and exits (watchdog 25 s). `TimeoutStopSec=75`. Measured: 1.5 s with
  a write in flight (20.2 s before).
- **Memory (fix B).** Measured in the mock: a 700-page rename peaks at +337 MB RSS over the baseline and a split of
  2,046 blocks at +201 MB, under the 400 MB ceiling; an opt-in test guards it (`LKB_MEASURE=1`). Before, the rename could
  not run (R3-01, R3-02, R3-62), then peaked at +561 to +683 MB because a run of ~1,400 request-free steps never yielded
  the event loop, blocking the bridge for ten seconds (now it yields every ten steps, and a Last Major Revision decision
  reads only its own page's journal entries, R3-64). Building it found that a
  700-page rename was refused with `INVALID_PARAMS` (one check step now holds 5,000 entries; beyond it `STEP_TOO_LARGE`,
  R3-01), that a check meeting the budget was reported as "the page changed" (now parked, R3-02), and that a job whose
  first check needs more reads than an hour's budget never finished (its checks' reads now wait for the budget in their
  queue, and a large check runs again light after a wait, R3-62).
- **Memory over time (R3-65, the owner's live report).** Each LegendKeeper request kept the whole MCP request that made
  it (its server, transport and registered tools) reachable for 35 seconds after it ended: the LegendKeeper SDK arms a
  35-second `AbortSignal.timeout` on every request, and on Node 24 a timer keeps the async context it was made in, which
  held the governor's call. The governor's context is now emptied when a call ends. Two caches no longer grow without
  bound: the snapshot store's recently put objects (kept two hours, was a day) and the appraisal's asset-library hashes
  (the newest library of each project, was every version). Simulating hours of background work and agent traffic (change
  snapshots, MCP connections, the scheduled audit, the tree's and the block-id sweeps), the heap is now flat (was +24 MB
  over 60 rounds, climbing with the traffic); whole-repository runs come back to their level; the night's maintenance
  peaks at +100 MB (full snapshot and index, 600 pages) and +69 MB (scheduled audit), and leaves nothing. The bridge now
  logs its memory every 10 minutes (`"msg":"memory"`: resident set, V8 heap used and held, outside the heap, Buffers),
  and every scheduled or background task logs its start and finish at info with `heapUsedMb` and `rssMb` (and how far
  each moved): every maintenance job, change snapshots, the work after a full snapshot, the image service's timers, the
  auth prune, the tree's re-reads owed; tasks that run every minute or more often only when memory moved or they
  failed.
- **Splits: the Character Core (R3-66, found by the owner on the test world).** A Compact Character Reference split
  into several owners became the head of a multi-owner index as a Compact Reference. Now the same canonical proposal
  upgrades it in place to the Character Core (F3a's `upgradeToCore`: name, Reference Type, template; id, text and
  identity facts kept), every new owner needing that upgrade; any other map that would leave a multi-owner character
  without a Core is refused (`SPLIT_CORE_REQUIRED`). Revert puts the Compact back in the deletion proposal of the pages
  the split made (canon), after them.
- **Splits: verified means the job's verification (R3-67, found by the owner on the test world).** A split job read its
  own mentions back as differences (LegendKeeper fills in each mention's name and label), so the job said "not verified"
  while the split said "verified" (it took that from the job having run to its end, and went on to propose retiring the
  source). The generic verify now compares a mention by its target (`resourceId`, `documentId`), in page text and
  sidebar rows; the split is verified only when its job's verification is, else `unverified` (nothing retired), and
  `report` says the job's `verified`. A read-back leaves the Last Major Revision row a step of the same job dates to
  that step (`datedRowId`). A split resumed after a write that read back a difference now stays `unverified` (phase 2
  is the owner's; ADR 0061 B6).
- **The retag read-back (fix C)** compares each page document's body by its version: "each page document's body at the
  same version as before the write; other documents (board, map, timeline) compared by their metadata timestamps only,
  not their content" (ADR 0060 departure 3 amended).
- **Renames.** A rebase finds an edit again by its sentence only when no other occurrence shares it (R3-25), and never
  re-applies an item left out (R3-12); another character's longer name is never renamed (R3-26); D1 (a) on every
  occurrence of a fact or row and in quote blocks (R3-27, R3-28); history judged again when the job runs (R3-29);
  assets, events, rows and re-placing moves judged inside their locks (R3-33 to R3-36); page names that keep the old
  name are reported (R3-31); a follow-up's `from` must be a former name (`FROM_NOT_A_FORMER_NAME`, R3-32); a deleted
  page skips its items (R3-39); an owner's index is steered (R3-48).
- **Splits.** Revert of phase 1 is whole or not at all (`SPLIT_REVERT_NOT_WHOLE`), and the pages it made are proposed
  for deletion only once the material is back (R3-09, R3-10); moved blocks found by their whole content (R3-17, R3-18);
  a section deleted or moved after the plan is never made again (R3-19, R3-20); Resume re-runs the destinations check
  (R3-22); later appends are core (R3-23); images never universal (R3-11); inline icons refused (`SPLIT_NOT_WRITABLE`,
  R3-51); the guard counts rows (R3-42); the deletion re-checked when it runs (R3-21).
- **Retagging.** The owner's classification, the page's name and place, and its facts are checked at apply and inside
  the lock, Resume included (R3-03 to R3-05, `RETAG_STALE`); a second spelling of a status tag is a hold (R3-06, R3-07);
  lifecycle settings in the digest (R3-08); reconciliations and suggestions (R3-46, R3-47).
- **Selective approval and Resume.** "Propose these again" only once the approved part has run, one at a time, never for
  a split or a retag batch (`REPROPOSE_REFUSED`), putting back the routing lines it left out (R3-14 to R3-16, R3-24,
  R3-37, R3-43); Resume only while the proposal stands (`PROPOSAL_NOT_APPROVED`, R3-13); a reverted or half-reverted job
  is never continued by Resume or a step Retry (`REVERT_STOPPED`, R3-45); skipped items stay reported (R3-44).
- **Open, for the owner** (ADR 0061 part B): text emptied through a raw route (R3-53), the split guard per edit (R3-52),
  whose cancel a Resume may undo (R3-54), the rails at Resume (R3-55), a retag revert of a page renamed or moved since
  (R3-57); low findings for the next slice: R3-56, R3-58 to R3-60.
- **New sandbox check** (written, not run): `test/sandbox/assumptions-r3.test.ts` (X1 to X8), for the owner.

## Unreleased: v3 F3f (retagging) (19 November 2026): `arkona_retag_audit`, `arkona_retag_apply`, owner classification, reconciliation

[ADR 0060](adr/0060-v3-f3f-retag-audit-and-apply.md) (Proposed). Migration `3700_retag.sql` (runs at start). Pack version
`arkona-2026-11-19-f3f`, offered at start for the owner's approval. Nothing was run against a live system: mocks and
fixtures only.

- **`arkona_retag_audit`** (new read tool): the Controlled Native Tagging Standard's read-only policy audit, free (the
  snapshots; `live: true` re-reads, one read a page). Each current Authoritative Main CANON or AU page: its resource ID,
  current and proposed arrays, a rationale per slot, the policy version and digest, and its disposition (compliant,
  deterministic correction, hold, exception). Working and Archived pages: the lifecycle grammar only; the Legacy Canon
  Archive, Design References, indexes and repository governance excluded. The category only from deterministic evidence
  (the owner's classification, the page's pack record, one valid primary tag its Reference Type does not contradict);
  identity tokens typed and de-duplicated; no unknown token ever generated. Runs are stored; `suggest` records an
  agent's suggested classification for the owner; `reconciliation` starts or re-audits a named reconciliation.
- **`arkona_retag_apply`** (new write tool): deterministic corrections of a stored run only, at most 25 pages, ONE
  proposal (each page an item; "always propose" by the pack's switch). The job checks the policy and its governance
  first (changed: it stops, "policy changed since the audit; audit again"), reads each page fresh (conflicted, held,
  already compliant or inaccessible pages skipped and recorded; never rebased), writes inside the page's lock and reads
  back the exact array with everything else unchanged. Dispositions recorded per page. Last Major Revision never set.
  Resume and Revert (the exact prior array) work. `reconciliation` resumes a reconciliation: a fresh audit of what
  remains, then its next batch.
- **The tags audit from the same engine.** On a project whose approved pack has retag rules, the audits' tag findings
  come from the retag engine (codes kept; new `tags_out_of_order` and `tags_held`); the appraisal's `tag_grammar` now
  names the retag tools.
- **Owner classification and reconciliation** on the new **Tagging** page (Repository group): Audit, Holds (classify from
  the closed list: re-authenticated, audited `retag.classify`), Batches and Reconciliation (stale pages marked when the
  snapshots show their inputs changed). The Packs page's token-map editor takes the Excluded Routine Tags.
- **Pack records**: a package records the pages it makes with their category (`pack_page_records`).
- **Routing lines are plain mentions**: F3a's, F3b's and F3e's routing-line writers omit the custom label. The appraisal
  reports a labelled routing mention as optional polish, follow-up `none` ("change it in the app": LegendKeeper's API
  cannot change a custom label).
- **Revert** applies to a retag batch although the owner approved it; Resume learns the `retag` kind of job.
- Tools: 72 in a `propose` or `write` profile, 32 in a `read` profile (while the pack is attached).

## Unreleased: v3 F3e (splits) (19 November 2026): `arkona_split_appraisal` and `arkona_split_owner`

[ADR 0059](adr/0059-v3-f3e-splits.md) (Proposed), the owner-approved design [design/F3e-splits.md](design/F3e-splits.md)
(D1 to D7). Migration `3600_splits.sql` (runs at start). Pack version `arkona-2026-11-18-f3e`. Nothing was run against a
live system: mocks and fixtures only; the new sandbox check (`test/sandbox/split-ids.test.ts`) is for the owner to run.

- **`arkona_split_appraisal`** (new read tool, A6): the measurable Split Triggers on a page or a branch (Scope Overload,
  Retrieval Cost, Asset Ownership, Shared Ownership, Distinct Unresolved Material, Distinct Dependencies), each an
  architectural candidate with its evidence, a draft destination map and the Anti-Fragmentation note; the triggers it
  cannot measure come back as questions. Free (the snapshots; `live: true` re-reads). Length alone never counts. The
  thresholds are pack data (D4). `arkona_appraise_owner`'s architectural group and the Appraisal page show the candidates.
- **`arkona_split_owner`** (new write tool, C2): carries out a split the owner asked for, from the agent's destination map
  (new, existing, relationship, stays, universal; by section, block by block inside a section where needed). Refused with
  lists before anything is proposed: a block unassigned or twice (`SPLIT_COVERAGE`), a section twice
  (`SPLIT_DUPLICATED_AUTHORITY`), images to a non-visual page (`SPLIT_VISUAL`), a missing interface summary, universal
  material without its application text or owner, an unmapped Dependency of a source to be retired, and the pack's own
  rules for new pages; the relationship audit warns. ONE canonical proposal at every scope, each destination an item
  (left out, its sections stay in the source). Phase 1, one job: the owners made and extended with every block moved
  verbatim with its id, checked before anything leaves the source, the interface summaries, index lines and remapped
  Dependencies written, Last Major Revision per page, a verification by direct re-read. Phase 2: for a source to be
  retired, a separate canonical `archive_page` proposal by the bridge once phase 1 has verified. Never a delete.
  `report` says what became of a split (free).
- **Resume and Revert of a split's phase 1**: Resume as for a package; Revert (although the owner approved it) puts back
  what the job changed, and the pages it made go to ONE deletion proposal (each only while it is as the split made it).
  The job page offers Revert for it.
- **`USE_ARKONA_SPLIT`.** On a pack project, `write_page` refuses an edit that takes 120 words or more (pack data) off a
  pack page, with a hint to the split tools; `plainEdit: { reason }` (new argument) lets a page's own revision through
  with its reason shown. The bridge guide has an "Arkona splits" section and the line "Split an owner →
  `arkona_split_appraisal`, then `arkona_split_owner` (never by hand)" in "How to decide".
- **Proposals page**: an item's "If left out, … stays in …" is shown on the item and in the confirmation.
- **Revert in general**: a row write after another write of the same revert job on the same page's sidebar is judged
  inside its lock (rows as the check read them; the version read there), where it used to fail on a stale version.
- **Engine**: a verified page write that was rebased on a conflict now records the rebase in its result.
- **Tool counts**: 70 tools for `propose` or `write` (31 for `read`); 165 with the per-operation tools.
- **Costs** (measured against the mock): a character monolith split into six owners: 23 requests to propose, 243 for
  the job (87 writes); an owner split into a new and an existing owner: 12 and 84 (22 writes); a conflict on an append,
  one read and the write again.
- **After deploying**: (1) approve the new pack version on the Packs page; (2) run the split appraisal on one developed
  character on the test world; (3) split one test-world monolith, using the selective approval, and approve its phase 2;
  (4) then use it on Arkona. The owner's sandbox check: `sandbox-test.sh --project test -- split-ids`.

## Unreleased: v3 F3d (renames), the amendment after the live test (18 November 2026)

[ADR 0058](adr/0058-v3-f3d-renames-selective-approval-resume.md), its new
[Amendment](adr/0058-v3-f3d-renames-selective-approval-resume.md#amendment-18-november-2026-after-the-live-test) (A to D).
Migration `3500_rename_review.sql` (runs at start). Nothing was run against a live system: mocks and fixtures only.

- **A conflict part-way no longer stops a rename.** Each item's write re-reads its target inside its lock and, when what it
  edits is still exactly there, re-applies the same change to the fresh content and version (at most 3 attempts, with the
  governor's backoff). An item whose exact text changed meanwhile (or now appears more than once) is **skipped**, listed
  with a before and after excerpt, and the job carries on; the subject's own page names and identity facts still stop it
  (resumable). Skipped items show on the Proposals page and in `report`, and **Propose these again** includes them.
- **Locks:** a rename holds no lock for its whole run; each write takes its own page's lock only for itself, so ordinary
  writes to those pages no longer wait for the whole rename.
- **Review only: name parts.** The plan and the report list the old given name, family name and aliases on their own
  (with page, section and sentence; a page of another character sharing the part is flagged), capped at 200. Never items.
- **`USE_ARKONA_RENAME`.** On a pack project, `update_resource` and `updateResource` through `lk_api_*` refuse a subject's
  rename with a hint to `arkona_rename`; `plainRename: { reason }` (new argument) lets a plain rename through with its
  reason shown; a descriptor-only rename is never refused. The bridge guide's "How to decide" has the line.
- **Custom mention labels are no longer written** (LegendKeeper's API cannot change them): they are listed for review.
- **Behaviour change for agents:** a plan no longer has "Mention labels" items; a routing line that is a labelled mention
  is review only. Costs: the test character's job 177 requests (47 writes), the culture's 93; a conflict costs no extra
  read when seen before sending, one read when LegendKeeper refuses the write.
- **After deploying:** a rename proposed before this release keeps the steps it was captured with (its job holds its
  locks for the whole run and stops on a conflict, as before; its check skips, rather than stops on, a changed
  paragraph). Reject and plan it again to get the new behaviour.

## Unreleased: v3 F3d (renames) (18 November 2026): `arkona_rename`, selective approval and Resume

[ADR 0058](adr/0058-v3-f3d-renames-selective-approval-resume.md) (Proposed), the owner-approved design
[design/F3d-renames.md](design/F3d-renames.md) (D1 (a), D2 to D6). Migration `3400_renames_items_resume.sql` (runs at
start). Nothing was run against a live system: mocks and fixtures only.

- **`arkona_rename`** (new pack tool): renames an Arkona character or owner everywhere it is named, as ONE canonical
  proposal made of items: page names (ids kept), identity facts, the old name kept as an alias (the Aliases fact and the
  pages' search aliases), mention labels, index routing lines, chronology rows with their events, the art folder and asset
  names, a race's taxonomy entry, a culture's or race's identity token (a new pack version the owner approves; the job
  waits for it) with every character's fact and tag, and each textual restatement elsewhere. D1 (a) unticks restatements
  in quotation marks, after "formerly", "previously", "once called" or "originally", under Unresolved Material, or in a
  chronology row before `effectiveDate`; Archived pages, the Legacy Canon Archive and the Design References are never
  edited; AU pages are included, labelled AU; name parts are never inferred (`NAME_PARTS_REQUIRED`). Always a canonical
  proposal, whatever the scope; not subject to the bulk rail. After its job, `report` lists what is left of the old name
  on current pages, and `from` proposes exactly that.
- **Selective approval** of every proposal made of items (a rename, every setting-pack package): the dashboard's
  tickboxes, each item's change and what it needs; unticking an item leaves out what needs it, shown before confirming;
  Approve selected goes through the same confirmation (and canonical approval) as the whole; the approved and left-out
  items are recorded and audited; **Propose these again** makes one proposal of what was left out. Approving without a
  selection approves the plan's ticks (for a package, everything: as before).
- **Resume** of a package, a rename or a recreate that stopped part-way: where it stopped is recorded (its last verified
  step); the owner resumes it on the Jobs and Review pages, an agent its own direct job with **`bridge_job_resume`** (new
  tool; never work the owner approved). Its check runs again first; nothing is repeated or made twice; a step that is no
  longer safe is refused with its reason; audited `job.resume`. F2's recreate Finish uses the same mechanism, unchanged.
- **The pack**: a rename's token change is the new pack command `renameToken` (audited `pack.rename_token`); a race
  rename renames its taxonomy entry with its navigation index.
- **Tool counts**: 68 tools for `propose` or `write` (30 for `read`); 163 with the per-operation tools.
- **After deploying**: (1) approve the new pack version, if one was made; (2) try a rename on the test world first, using
  one character and the selective approval; (3) then use it on Arkona.

## Unreleased: ADR 0057 accepted, the second review's owner decisions built (17 November 2026)

The owner accepted every decision of [ADR 0057](adr/0057-cr-2026-11-r2-owner-decisions.md) as recommended; each is built
and tested, and no `it.fails` is left from CR-2026-11-R2. No migration; deploy normally. Nothing was run against a live
system (mocks and fixtures only).

- **Behaviour changes for agents at scope `write`:**
  - **Low-level removals are deletes** (decision 4, R2-52): through `lk_api_write`, `lk_api_batch` or `lk_op_*`, a
    block, block row, sidebar row or infobox row delete, and a whole-list write (`replaceDocumentBlocks`,
    `updateProperty`, `updateBlockProperty`, `replaceBlock`, `updateBlock`) that drops an entry held now, become a
    proposal under the deletes rail. Revert of them stays open.
  - **Renaming an Authoritative page**, even keeping `[BSRC]`, is a canonical proposal by every route, pack tools
    included (decision 5).
  - **A restore counts every page it may bring back** towards the bulk rail; an unknown set counts as over (decision 9,
    R2-03).
  - **An orphan event is not deleted** while the age's table has an unpaired row whose date cannot be read
    (`ORPHAN_NEAR_UNREADABLE`, naming the rows; decision 2, R2-49). Marking the row table-only, or fixing its date, lifts
    it.
  - **A character's art folder** comes from its exact path under Characters only; a folder with its name elsewhere is
    never used (`ART_FOLDER_AMBIGUOUS` when the path is ambiguous or blocked; decision 8, R2-46).
  - **A move to `templates` is refused** for every caller at every scope (`TEMPLATES_DESTINATION`; W18).
- **New project setting** `fileSourceEnabled` (on by default): ChatGPT's `file` source has its own switch, separate from
  `UPLOAD_ALLOW_URL_SOURCE`; off, a `file` is refused before anything is fetched (`UPLOAD_FILE_SOURCE_DISABLED`).
  Switching it on needs re-authentication; both directions are audited (decision 7, R2-45).
- **Confirmed and documented:** re-authentication for scope raises (decision 1), the chosen chronology link as a
  proposal (decision 3), the rails judged when a request arrives with lowering the scope as the emergency brake
  (decision 6; docs/policy.md and the bridge guide). A deleted image is not private: LegendKeeper keeps serving its file
  at the old URL (W5; docs/tools.md, docs/dashboard.md).
- **Backlog:** the write-scope rehearsal's clean-up counts a delete answered "not found" as already gone and discards
  R4's re-staged copy from the Staging page; `test/auth/private-key-jwt.test.ts` no longer races a second boundary under
  load (its refused cases sat one second past each limit); scenario 36's date is inside the Third Age (`3A 250`).
- **Tests that changed from `it.fails` to passing:** `bulk.test.ts` B3 and B6, `deletes.test.ts` A5 and A6,
  `idempotency.test.ts` G3 (as the decided behaviour), `url-switch.test.ts` (the new switch), `folder-chain.test.ts`
  E4.

## Unreleased: CR-2026-11-R2, the second independent review, at write scope (17 November 2026)

**Critical: on the reviewed code an agent at scope `write` could damage Arkona** (R2-10, R2-11): keep Claude and
ChatGPT at scope `propose` until this is deployed. An independent review of everything merged since CR-2026-11
(`08feec9` to `013c988`, ADRs 0037 to 0055), after the owner moved both agents to scope `write`
([docs/reviews/CR-2026-11-R2.md](reviews/CR-2026-11-R2.md); owner decisions in
[ADR 0057](adr/0057-cr-2026-11-r2-owner-decisions.md), proposed; accepted and built since, above). 52 findings (4 critical, 19 high, 19 medium, 10 low):
48 fixed, each with a test that fails on the reviewed code; 4 open as owner decisions, their tests kept as
`it.fails`. No migration; deploy normally. Nothing was run against a live system.

- **Restores and the guards.** A restore is judged on every page it brings back (LegendKeeper restores the pages
  deleted with it), at entry and inside the lock: an Authoritative page among them, or a set the bridge cannot tell,
  makes it a canonical proposal (R2-10). No lifecycle marker covers a page named as a lifecycle index, so a pack
  package can no longer make a decoy `[INDEX] Working` or `[INDEX] Archived` (R2-11). A rename out of `[BSRC]` is
  canonical (R2-12); a template copy's tags are judged (R2-13); a create is judged on where the page lands now
  (R2-14); Cherokee, Lisu and small-capital look-alikes are folded (R2-15).
- **The rails.** `replaceBoardContent`, `updateCalendar` and `deleteBlockProperty` are deletes (R2-02); a template copy
  or save with its children counts every page, failing closed (R2-01); a cascade or copy that would run directly is
  counted again live (R2-04); an old-style staged image is a staged placement only while it is in the staging folder
  (R2-07).
- **Revert.** It compares what it reverts in full: chronology rows whole and events by every stored field (R2-16), a
  property by its id and title (R2-17), a move by its parent and rank (R2-19), later writes by any job (R2-28); Last
  Major Revision is put back only when right, and exactly (R2-18). Every check runs before any write (R2-20); one
  revert of a job at a time (`REVERT_RUNNING`, R2-21); never back into `LK-Bridge staging` (R2-22); a partial revert
  is the set the owner confirmed (`confirmed`, `REVERT_CHANGED`, R2-23); folders, verify mismatches, row identity and
  jobs that failed part-way handled (R2-24 to R2-27).
- **Behaviour changes for agents:** a chronology link chosen with `sync_timeline_event` `event_id` is a proposal at
  every scope (R2-08); a low-level job is listed on the Review page by what it does, its own title shown apart
  (R2-06); a `DUPLICATE_ID` on the first send of `createManyResources` fails the step (R2-05); `RESTORE_IN_PROGRESS` while a restore of
  the same deleted page is pending (R2-48); `STAGED_BUSY` while a staged image is being placed (R2-38); staging is
  rated per connection (`RATE_LIMITED`, R2-41).
- **Packs and appraisal.** A pack job is checked again when it resumes before its first write, and stops if the tool
  switch now says "always propose" (`PACK_GOVERNANCE_CHANGED`, R2-29); the stricter of the approved and pending switch
  applies (R2-35); appraisal uses the approved version's rules (R2-32); the asset and Related Sources fixes check again
  inside their jobs (`FIX_STALE`, R2-30, R2-31); an ambiguous pinned heading refuses the approval (R2-33); takeover,
  continuity and Scope fixes (R2-34, R2-36, R2-37, R2-40).
- **Images and snapshots.** One placement of a staged image at a time (R2-38); a snapshot restore stages its own bytes
  (R2-39); staged files kept while any record needs them, and removed again after a failed clean-up (R2-42, R2-43);
  canonical folder names (R2-44); a restore's Finish reads every page of events (R2-47).
- **The dashboard.** Raising a scope, moving a connection up or to a write profile, and a token for a write profile need
  the owner's re-authentication (R2-50; ADR 0057 decision 1); so does the Status of pages agents create (R2-51); "Mark
  all reviewed" checks the exact set (R2-09); the orphan delete's proposal lists the rows whose date cannot be read
  (R2-49).
- **Open, for the owner** (ADR 0057): a restore counted as one page by the bulk rail (R2-03, decision 9);
  `file.download_url` with URL sources off (R2-45, decision 7); a folder named after a character (R2-46, decision 8);
  removals through the low-level tools (R2-52, decision 4); renaming canon that keeps `[BSRC]` and the rails asked at
  entry only (decisions 5 and 6).
- **Sandbox (opt-in, for the owner):** `test/sandbox/assumptions-r2.ts` checks on the real API 18 assumptions the newer
  code and the fixes make (`npm run test:sandbox -- assumptions-r2`; 52 writes and 121 reads); its dry run is
  `test/tools/assumptions-r2-dryrun.test.ts`. Round 1's A10 now restores through the governor.
- Docs: [policy.md](policy.md) (the rails table, "The second review's changes"), [auth.md](auth.md) (the scope
  raises), [bridge-guide.md](bridge-guide.md), [tools.md](tools.md), [dashboard.md](dashboard.md),
  [packs.md](archive/packs.md), [assets.md](archive/assets.md), [snapshots.md](archive/snapshots.md), [chronology.md](archive/chronology.md),
  `.env.example` (what the URL switch covers), ADR 0055 (a note).
- Tests: `test/review/r2-*/` (the four adversarial passes), `test/admin/r2-*.test.ts`, `test/chronology/r2-*.test.ts`,
  `test/snapshots/r2-*.test.ts`, `test/tools/assumptions-r2-dryrun.test.ts`; `test/admin/actions.test.ts`,
  `test/chronology/sync.test.ts`, `test/chronology/ties.test.ts`, `test/packs/costs.test.ts`,
  `test/policy/rails.test.ts`, `test/tools/assumptions-dryrun.test.ts`, `test/ui/access.test.tsx` and
  `test/ui/review.test.tsx` updated.

## Unreleased: v3 F3.5 (17 November 2026): the block-id sweep, an approved narrow automation

[ADR 0056](adr/0056-block-id-sweep.md) (Proposed). Migration `3300_block_id_sweep.sql`. Nothing was run against a live
system: mocks and fixtures only; the new sandbox check is written, not run.

- **`assign-block-ids-sweep`** (Maintenance Jobs; it was a placeholder): gives legacy page documents (a block without an
  id, or an id used twice) their block ids, one `assignBlockIds` call each, so `write_page`'s block-by-block path,
  Revert and the appraisal's fixes can work on them. Off by default; nightly at 05:30 London when enabled. Candidates
  come from the latest snapshot (no request). Each document is its own P3 job of the system (origin `maintenance`, on
  the Jobs page, never on the Review page) under the page lock: checked inside the lock (an edit since the read: skipped,
  retried next run), journalled with the whole document as its pre-image, and verified afterwards (everything but the
  ids identical, `unsupported` blocks counted, every block with an id, none twice). At most N documents a run (20; set
  on the card); a run stops early when the P3 budget says wait. Last Major Revision is never set.
- **A verification failure stops the sweep**: the job disables itself and the card shows the page, the differences and
  the journal entry to restore from, in red, until you enable the job again.
- **The approved-automation statement** (scope, prerequisites, transformation, verification, concurrency, stop
  conditions) is on the job's card word for word, as in the ADR: enabling the job is your informed approval, as Arkona's
  Repository Automation asks.
- **Prerequisite**: the job cannot be enabled (`409 PREREQUISITE_MISSING`) without a PASS of its sandbox check for the
  running bridge version, or the override on its card (re-authentication; audited `blockids.override`).
- **Dry run** on the card: the documents the next run would do, their counts and the estimated cost. Writes nothing.
- **The sandbox check (F)**: `sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- assign-block-ids`
  (docs/runbook-deploy.md). It records its verdict in the bridge's database. If LegendKeeper's API cannot make a legacy
  document it reports NOTED and says what to do.
- **The canon guard** lets the sweep's own jobs through on Authoritative pages (they change no content): an explicit,
  narrow exception (the system principal, the sweep's maintenance origin, nothing but `assignBlockIds` and the bridge's
  checks). An agent's `assignBlockIds` through `lk_api_write` is treated as before.
- **The owner appraisal (A2)** lists a page still awaiting ids as optional polish: "waiting for the block-id sweep".
- **The maintenance framework**: a job may now name a prerequisite for enabling it (`canEnable`); no placeholder is left.
- **Departures** (ADR 0056): LegendKeeper's `assignBlockIds` takes no If-Match, so the bridge compares the version itself
  inside the lock; whether `assignBlockIds` renews a duplicated id is not documented, so the sandbox check finds out
  (if it does not, the sweep stops at the first such page).
- **After deploying, in order**: run the sandbox check on the test world; look at the candidate count on the sweep's card;
  press **Dry run** and read the list; enable the job.

## Unreleased: v3 F3.4 (17 November 2026): write scope: the Review page, Revert, safety rails, pack tool switches

[ADR 0055](adr/0055-write-scope-review-revert-rails.md) (Proposed). Migration `3200_write_scope.sql`. Nothing was run
against a live system: mocks and fixtures only; the new rehearsal script was run only as a dry run against the mock.

- **Review** (a new page at the top of the sidebar, with a badge): every job an agent ran directly at scope `write`,
  newest first, with the agent, the tool, the summary a proposal would have shown, the pages touched and the same diff;
  **Mark reviewed** and **Mark all reviewed** (confirmed with the count). Approved proposals and pack packages are not
  listed. The Overview page shows the unreviewed count.
- **Revert** (Review page and Jobs page; re-authenticated; audited `job.revert`): one job, run by the system at P1, puts
  back what a finished direct-write job changed: page text block by block, sidebar facts and links, chronology rows and
  their events in step, names, tags, aliases and moves, image placements (the image back on the Staging page from the
  bridge's server and the placed asset's deletion proposed to you; nothing written to `LK-Bridge staging`; the revert
  itself deletes nothing), and the page's previous Last Major Revision when the job changed it. Only what has not changed since; all
  or nothing unless you confirm a partial revert. Never a deletion (`restore_resource`), a proposal, a running job or a
  revert.
- **Safety rails per profile** (Clients & Access, "Always propose"; re-authenticated; audited `profile.set_rails`): even
  at scope `write`, deletes (on), bulk changes over N pages (on, N = 10), renames and moves of pages (off) and asset
  deletes and moves (on) become proposals that say why (`proposed because: bulk change (14 pages > 10)`). The rails only
  add proposals; canon and lifecycle stay proposals whatever they say.
- **Pack tool switches** (Packs page; a new version, approved as usual): `arkona_create_character`, `_owner` and
  `_relationship` always propose; `arkona_add_character_art` and F3c's `arkona_appraisal_fix` follow the agent's scope
  (the appraisal fix reads its switch from the approved version; the Appraisal page's Propose a fix always proposes). The seed
  `arkona-2026-11-17-f3-4` supersedes F3.3's mislabelled `arkona-2026-11-17-f3d`.
- **A direct `updateBlock` is measured for Last Major Revision**: read first (one read) when the page has the row and the
  mode is `auto`, so a typo fix at scope `write` is minor.
- **Write scope audited tool by tool** (ADR 0055's table). Fixed: `updateAsset` keeps a pre-image (one more read); a
  chronology date edit that re-makes its event is not a "delete" for the rail and is revertible; placing a staged image
  is not an "asset move" for the rail.
- **The write-scope rehearsal**: `sudo -u lkbridge /opt/lk-bridge/app/deploy/rehearse-write-scope.sh --project test`
  (`npm run rehearse:write-scope -- --project test`), documented in docs/runbook-deploy.md.
- **The bridge guide** has an "At write scope" section for agents: what is made at once, what is still a proposal and
  why, and that the owner reviews afterwards.
- **CI**: this session made the same change as "CI on pull requests only" below (the owner's request); the merge keeps
  that one copy.
- **In the morning**: merge F3c and F3.4 (whichever finished first goes first; the other merges `main` in), deploy once;
  approve the new pack version on the Packs page; run the rehearsal on the test world (every step should PASS); check the
  rails on Clients & Access, then raise each agent's profile to `write` (the test world first, then Arkona); look at the
  Review page as you go.

## Unreleased: CI on pull requests only (17 November 2026)

The owner is near the GitHub Actions minutes cap, so `.github/workflows/ci.yml` now:

- **runs on pull requests to `main`, and by hand** (Actions, CI, Run workflow), no longer on pushes to `main`: the pull
  request's run already tested the merge result, and every session runs the full CI locally before it finishes. A pull
  request that changes only `docs/**` or Markdown files starts no run;
- **cancels the older run** when a newer push arrives for the same pull request (`concurrency`, `cancel-in-progress`);
- **stops a run after 30 minutes** (`timeout-minutes` on the `check` job);
- **caches Playwright's browsers** (`~/.cache/ms-playwright`, keyed on the installed Playwright version): on a cache hit
  the browser test downloads no Chromium and installs only the system libraries it needs.

If `main`'s branch protection requires the CI check, a docs-only pull request will wait for it indefinitely (GitHub skips
the workflow, so no status is reported): run CI on that branch by hand, or do not require the check for such pull
requests.

## Unreleased: v3 F3c (17 November 2026): Arkona appraisal tools and full-text search

[ADR 0054](adr/0054-arkona-appraisal-tools-and-full-text-search.md) (Proposed), carrying out the owner-approved
[F3c design](design/F3c-appraisal.md) (D1 to D4 as written, with the owner's addition, section F; now with an "as built"
section). Migration `3100_appraisal.sql`. Nothing was run against a live system: every test uses the mock LegendKeeper
and fixtures built from the shapes the design quotes.

- **Full-text search over the snapshots (A1).** The bridge keeps the newest full snapshot plus every change snapshot
  since in its own database, with an SQLite FTS5 index of every page's text (blocks, sidebar facts, names and aliases),
  built after each nightly full snapshot, updated page by page from each change snapshot and brought up to date at
  every search and report. **`search` with `content: true` now uses it**: free, complete as of the newest snapshot it
  names, with the operators (phrases, OR, NOT, brackets), each result labelled by lifecycle and branch, a text hit with
  its document, section and snippet. The Legacy Canon Archive and the Design References are left out unless
  `include: ["legacy", "design"]`. **LegendKeeper's own search is now `content: "live"`** (1 read, incomplete), which
  is what `content: true` used to mean.
- **`arkona_appraise_owner` (A2)**: a page, a branch or everything against Source Formatting, in Repository
  Automation's four groups (required defects, optional polish, architectural candidates, blocked cases), each finding
  naming its rule and evidence class. The page's open audit findings are gathered, never re-checked, F3d's "lifecycle
  tag not leading" included (its reorder-only fix handed over to the audit's).
- **`arkona_change_impact` (A3)**: what depends on a page, a planned rename or a pending proposal: proven breakage
  (links to pages that are or will be deleted, archived or Working; mentions and chronology rows a rename breaks) and
  review candidates (incoming links and mentions, chronology rows, textual restatements found through the index).
- **`arkona_working_digest` (A4)**: Working pages with their Status, Scope and age (shown, never judged), pending or
  conflicted proposals, approved sets still `[BWRK]`, declared contradictions; `since` narrows it.
- **`arkona_visual_hygiene` (A5)**: asset names with an extension, non-WebP images, misplaced images, orphans, broken
  image blocks, uninterpreted Art images, conflicting Primary References: candidates only.
- **Acting on a finding (section F).** Every finding carries a `followUp`: `fix`, `judgement` (the tool and what has to
  be decided) or `none`. **`arkona_appraisal_fix { findingId }`** and **Propose a fix** on the dashboard re-read the page
  live (one read), check the finding still holds, and make ONE ordinary proposal for the owner: an em dash in a name,
  headings or prose; decorative blank paragraphs; a link in a heading; an asset name's extension; a Working or Archived
  page in an Authoritative page's Related Sources. Sibling order and tags are handed to the audits' own fixes. Last
  Major Revision follows ADR 0051's rule (these are minor). Nothing is applied without the owner's approval.
- **The dashboard's Appraisal page** (Quality): the index's freshness, size and timings; run A2 to A5 on a page or
  branch; the report in its groups, each page linked to LegendKeeper; Propose a fix only where there is one; the latest
  runs (kept in the bridge's database, never written to LegendKeeper).
- **Changed for every tool**: the Last Major Revision measure reads a mention's label as text, so dropping a heading's
  link is not a reworded heading. The audits' "Propose a fix" records who asked (an agent's handover is the agent's).

**Costs.** The search with `content: true` and the four reports: no LegendKeeper request (`live: true`: A2 2 reads a page,
at most 25; A3 1 read). "Propose a fix": 1 read, then the proposal's own cost when approved. **Measured** on a fixture of
Arkona's size (1,500 pages): the index builds in about 2.0 s, takes a five-page change snapshot in about 37 ms, answers a
phrase in about 1 ms, and takes about 21 MB of the bridge's database.

**After deploying.** Let the next nightly snapshot build the index (or press **Rebuild the index now** on the Appraisal
page once a full snapshot exists), then try the Appraisal page on one branch. Check that a finding's page link opens the
page in LegendKeeper (the link's pattern could not be checked from here). Agents that relied on `content: true` reaching
LegendKeeper now get the index; `content: "live"` keeps the old behaviour.

## Unreleased: v3 F3d (17 November 2026): the lifecycle tag leads on Arkona, AU in the lifecycle, owner routing lines

(this was session F3.3; F3d is the renames session)

[ADR 0053](adr/0053-v3-f3d-lifecycle-tag-leads-au-in-the-lifecycle-routing-lines.md) (Proposed). No migration. Nothing was
run against a live system: mocks and fixtures only.

- **The lifecycle tag leads on Arkona** (the owner's decision; the Controlled Native Tagging Standard v1.8). A setting
  pack now says per project where the four lifecycle tools put the lifecycle tag (`lifecycleTagPosition`, `lead` or
  `append`; a project not named is `append`). Arkona's pack says `lead`: `move_to_working` gives `Working, Culture,
Language` (not `Culture, Language, Working`), `archive_page` `Archived, Magic`, `promote_page` `CANON, Culture`, and
  `unarchive_page` puts what its target needs first. Whole sets alike. Every other project, the test world included, is
  unchanged.
- **AU in the lifecycle tools** (F3b's leftover): on a project whose pack carries the AU ruling, `promote_page` and
  `unarchive_page` (back to Authoritative) give an AU page `AU`, any other page `CANON`; `move_to_working` and
  `archive_page` remove either. The guard now protects `AU` as it does `CANON`. AU pages can be promoted once the new
  pack version is approved.
- **Two new audit findings**: `lifecycle_tag_not_leading` (a `[BWRK]` or `[BARC]` page whose lifecycle tag is not
  first, or which still carries a status tag; "Propose a fix" reorders the tags only) and `au_status_tag_mismatch` (`AU`
  on a non-AU page, or `CANON` on an AU page).
- **`arkona_create_owner` adds a routing line** to the home index it files an Authoritative owner into, as the
  character tool does; with `promoteNation` the Polities index's line for the nation now points to the nation's new
  index. A home with no routing section gets none, and the preview says so. One more read to plan.
- **Raw block edits are measured for Last Major Revision.** An `updateBlock` proposed through `lk_api_write` or
  `lk_api_batch` keeps the block as captured as its "before", so a typo or a KCY-only fix no longer sets the date.
- **The canon banner speaks plainly.** A lifecycle change on the Proposals page reads "Promote: Status would be set to
  Authoritative; name [BWRK] → [BSRC]; tags Working → CANON", not raw JSON.
- **The seed `arkona-2026-11-17-f3d`** supersedes F3b.1's. **After deploying**: approve the new pack version on the Packs
  page; then run the audit and look for "lifecycle tag not leading" (each is a page the bridge archived or moved to
  Working before this fix; its fix reorders the tags). After that, AU pages can be promoted.

## Unreleased: v3 F3b.1 (16 November 2026): the pinned headings, re-mapping a pin, Working owners' specialist

An amendment to [ADR 0052](adr/0052-arkona-pack-owners-relationships-art-and-the-brief.md#f3b1-amendment-16-november-2026)
(no new ADR, no migration). Nothing was run against a live system: mocks and fixtures only.

- **Fixed: the new Arkona pack version could not be approved** ("Source Formatting has no section “Approved
  Hierarchy”…"). The F3b handoff abbreviated three headings. The seed now pins the six headings exactly as the pages
  have them: Page Names and Templates, Nation-Centred Territorial Navigation, Approved Hierarchy and Standardised
  Navigation, Active Template Suite and Sidebar Collections (Source Formatting); Exact Tag Grammar, Closed Primary
  Categories and Specialist Functions (Tagging Standard). Matching stays whole-heading: no prefix or fuzzy match.
- **Re-map a pinned heading on the Packs page.** When approval fails with `GOVERNANCE_SECTION_MISSING`, or a governance
  page renames a pinned heading, each missing heading is shown beside a picker of that page's actual headings (in
  order, with their levels). Choosing one asks for the password again, is audited (`pack.remap_section`, old and new
  heading) and makes a new pack version, so the mapping is approved with the version. API:
  `POST /api/admin/packs/:id/sections`.
- **A Working owner keeps its specialist tag** (the owner's ruling): `Working, Culture, Language`, not
  `Working, Culture`; nothing is held any more. An owner archived with `archive_page` keeps its primary and specialist
  (only the status tag is swapped; the bridge-wide tool still adds `Archived` last).
- **The seed `arkona-2026-11-16-f3b1`** supersedes F3a's and F3b's seeds: start-up offers it as a new version (token
  maps kept). After deploying, approve it once on the Packs page; it should succeed first time.

## Unreleased: v3 F3b (16 November 2026): Arkona pack: owners, relationships, art and the brief

[ADR 0052](adr/0052-arkona-pack-owners-relationships-art-and-the-brief.md) (Proposed), carrying out the owner-approved
[F3b design](design/F3b-owner-tools.md) (now with an "as built" section). No migration: the additions live in the
pack's rules, which reach the stored Arkona pack as a new version for the owner to approve. Nothing was run against a
live system: every test uses the mock LegendKeeper and fixtures built from the shapes the design quotes.

- **`arkona_create_owner`**: one non-character owner page by Arkona's rules, typed by the pack's new **owner table**
  (19 types, from Polity to Condition and the inter-polity Relationship: template, primary and specialist tags, allowed
  homes). `home` is required and checked: a home the type does not live in is refused with the allowed homes and up to
  five suitable indexes nearby; `homeOverride` with the owner's reason places it anyway, the reason in the proposal.
  Reference Type, Scope and Temporal Scope are required (ask the owner). The template's unfilled placeholder headings
  are left out.
- **Nations.** A nation that is only a compact Reference is refused (`NATION_NEEDS_INDEX`) until `promoteNation: true`
  makes its `[INDEX]`, moves the Reference in (id kept) and places the owner beside it, in one canonical proposal;
  `createSubindex` makes one national subindex as its own step.
- **The race roster** (the owner's ruling): a race, racial group or subrace (`type: "Species"` with `kind`) lives on
  Races of Arkona and its racial group and race pages; any other species and every creature in the Bestiary.
  `createCharacterNavigation` adds a new race's Characters index and its taxonomy entry so characters can be placed.
- **`arkona_create_relationship`**: a joint relationship page for two existing characters, added to both Related
  Sources in one proposal; a missing character or an existing pair is refused, naming what exists.
- **`arkona_add_character_art`**: art for an existing character (staged id, prepared upload or ChatGPT file), placed in
  its folders (found or made when the job runs) under semantic names, on its Art page, made or extended under
  "Reference Images" with each image's interpretation.
- **`arkona_character_brief`** (read): who a character is, from the bridge's own records: free, or one read with
  `live: true`.
- **The AU ruling** for every pack tool: an AU page carries `AU` in place of `CANON` (`arkona_create_character`
  changed with it); recorded in the pack with its date.
- **The staged-image takeover**: a package that names an image whose only pending activity is its own placement
  proposal (what `upload_image` with a destination does at scope `propose`) withdraws that proposal ("superseded by
  package prop_…") and places the image itself; anything else is still `STAGED_IMAGE_BUSY`, now with the hint to stage
  with no destination.
- **Governance**: the approval pins six sections of Source Formatting and the Tagging Standard by digest and is refused
  when one is missing; drift still fails closed, and now names the section. The job re-checks before it writes: a
  same-named sibling, an existing relationship, a nation index made meanwhile, a moved Reference, a staged image taken.
- **Last Major Revision by ADR 0051's rule** (F3c, merged in): every pack tool that changes an existing page
  (`arkona_create_character` with `target`, a relationship's Related Sources, an Art page extended, `promoteNation`'s
  move) dates it only for a major revision by the owner's rule, and takes `lastMajorRevision: "auto" | "set" | "skip"`;
  pages a package makes are always dated. The preview, the answer and the proposal say which applied and why.
- **The Packs page** shows the owner table, the AU rule and rulings, and each source's pinned sections with their state.
- **Docs**: the agents' guide's pack section is now "Setting packs (Arkona)", a part per tool (F3a's name still leads to
  the character part), with tested owner examples; tools.md (costs measured against the mock), packs.md, dashboard.md;
  four new evaluation scenarios (35 to 38, marked `pack: "arkona"`).

## Unreleased: v3 F3c (16 November 2026): Last Major Revision only for real revisions, same-day ties, image restore without the staging folder

[ADR 0051](adr/0051-v3-f3c-major-revisions-same-day-ties-and-image-restore.md) (Proposed; the owner approves decision 1's
rule as worded there). No migration. Nothing was run against a live system: every test uses the mock LegendKeeper and
fixtures. Nothing in `src/packs/`, the pack tools or the Packs page was touched (F3b's).

- **Last Major Revision only for real revisions** (the owner: "Tiny edits like this aren't enough for a major
  revision"). F2's "substantial" test is replaced by the owner's rule: 8 words or more of page text in the whole edit; a
  heading's wording; a real change to a fact other than the housekeeping keys; a Dependency added or removed; a
  chronology row's date or description. A trimmed value (a prefix, a descriptive tail or a parenthetical removed),
  punctuation, dashes, whitespace or capitalisation, a typo fix (at most 2 characters in at most 3 words, never a
  number), a KCY alone, tags, aliases, the name or a move do not count. Measured when the edit is planned from what the
  tool read (`write_page`, `set_facts`, the chronology tools), or when the job runs from the journal's pre-images
  (`lk_api_*`, restores, the dashboard's fixes). The two Arkona cases (a trimmed Subject, a KCY fix) no longer set it;
  Nezrin's seven-fact rewrite does. F2's per-project switches stay; Dependencies moved from the link-collection switch to
  the set_facts one ([docs/tools.md](tools.md#last-major-revision-only-for-real-revisions-v3-f2-v3-f3c)).
- **`lastMajorRevision: "auto" | "set" | "skip"`** on `write_page`, `set_facts`, `lk_api_write`, `lk_api_batch`, the four
  chronology tools and `restore_snapshot`. The answer (`lastMajorRevision`) and the proposal say which applied and why
  (`Last Major Revision skipped: Subject: a trimmed value, not a major revision`).
- **Same-day pairing without guessing** ([docs/archive/chronology.md](archive/chronology.md#same-day-pairing-without-guessing-v3-f3c)):
  a day with two or more rows and as many events pairs by unique names and stored links only; what is left pairs by the
  date only when it is one row and one event, and otherwise is a tie shown with F2.1's buttons. Never paired by order.
- **A deleted image is restored without `LK-Bridge staging`** ([docs/archive/snapshots.md](archive/snapshots.md)): its bytes wait on the
  bridge's server; the proposal names the image, its folder and its name; approval uploads it straight into its folder
  (found, or made again by its path) and rewrites the pages that showed it in the same job, with If-Match. A page edited
  meanwhile stops the job after the upload with an `image_relink_failed` follow-up (on the restore's record too), never
  retried. The upload steps of a server-staged placement are shared (`ImageService.serverPlacementSteps`); `bindAssetUrls`
  can bind an asset's id (`field: "id"`, a map image).
- **The C2a browser test passes again**: its fixture makes Inae canon through `promote_page` (the C2c lifecycle guard
  rightly refuses a raw Status write). Stable across 5 fresh runs, so CI now runs it in a step of its own; `npm run ci`
  stays browser-free.

## Unreleased: v3 F3c (16 November 2026): a grouped sidebar

A UI change only: no ADR, no migration. Nothing was run against a live system.

- **The sidebar** keeps Overview, Jobs and Proposals (with its pending count) at the top, and files every other page
  into expandable groups: Access & Account, Assets, Backups & Recovery, Limits, Monitoring, Quality, Repository and
  Setup. Groups and pages are sorted by code, not by hand. The current page's group is open; the owner's choices are
  remembered in this browser; a closed group shows its pages' counts. Group headers are buttons with `aria-expanded`,
  work by keyboard, and keep the existing look in light and dark; narrow screens keep the same structure.
- **Evaluation** has its own page (`/evaluation`, under Quality), with the helper open. It is still also a panel on
  Tool calls.
- **The router** is now a table (`ROUTES`), and a test fails when a page is neither in the sidebar nor a listed
  sub-page of one.
- See [docs/dashboard.md](dashboard.md#the-sidebar-v3-f3c).

## Unreleased: v3 F3a (16 November 2026): setting packs and the Arkona character tool

[ADR 0050](adr/0050-setting-packs-and-the-arkona-character-tool.md) (Proposed), carrying out the owner-approved
[character pack design](design/F3-character-pack.md) (now with an "as built" section). Migration `3000` (packs, their
projects, versions and reservations). Nothing was run against a live system: every test uses the mock LegendKeeper and
Arkona-shaped fixtures.

- **Setting packs** ([docs/archive/packs.md](archive/packs.md)): a setting's rules held as data (types, roles, templates by role, names,
  placement, sidebar facts, the closed tag grammar with its token maps, text rules), versioned, attached to projects
  (template ids worked out per project from the home project's template names), and approved by the owner against the
  governance pages they were derived from. A changed governance page, or rules edited since the approval, fails closed:
  no tags are computed and every package is refused until the owner approves again. A pack's tools carry its prefix and
  are listed only for a project it is attached to.
- **`arkona_create_character`**: one package becomes a character's whole set of linked pages (a Compact Character
  Reference, or an index with a Character Core and one page per domain given; Art pages with staged images; joint
  relationships), each from its template, named, placed under its race, its sidebar filled in template order, its tags
  computed, links resolved, then verified. A full preview first (`dryRun`); then one proposal for the owner, whatever
  the agent's scope, in the pack's first weeks. The completion gate refuses a new character without its six identity
  fields and tells the agent to ask the owner. Em dashes (and en dashes used as separators) are replaced by hyphens and
  listed; CANON or a date in a page name is refused. Last Major Revision is set on every page it creates or
  substantially changes.
- **Existing characters** (`target`): found by id, name or alias, never duplicated; new pages take the character's
  standing (Working, canon, its AU continuity); a Compact Reference that gains pages gets its own index (its id kept),
  and `upgradeToCore` makes it a Core; the index's routing section gains a line per page; blank gated fields are warned
  about and fixed when given; an Archived character, a domain it already has and a monolith split are refused. Two
  approved packages for one new character: the second job stops before writing.
- **Type-driven**: the engine reads the pack's rules; small hooks hold what data cannot say. A type defined only as data
  (a test's dummy "Polity") plans, previews, proposes and verifies through the same engine, served by a generic pack
  tool. The extension points for F3b are named in the ADR.
- **The Packs page** (dashboard, after Repository Mappings): each pack's state, governance sources and versions, projects
  and template ids, token maps, rules and versions; **Approve this pack version** and **Save token maps**, each
  re-authenticated and audited.
- **The general bridge** gained registered checks in a job's lock and verify step, a filler for a template copy's text,
  image-address binding, a tool's `listed` predicate with a live tool list, and a lifecycle guard that judges a move into
  a page made earlier in the same request.
- **Docs**: the agents' guide has a "Setting packs (Arkona characters)" section (when to use the tool, a compact and a
  developed example, the gate, `target`); tools.md, dashboard.md and four new evaluation scenarios (31 to 34, marked
  `pack: "arkona"`).

## Unreleased: v3 F2.1 (16 November 2026): chronology ties settled

[ADR 0048](adr/0048-chronology-ii.md)'s F2.1 amendments (no new ADR, no migration). From the owner's Arkona run of 16
November 2026. Nothing was run against a live system: every test uses the mock LegendKeeper and fixtures.

- **A plain row beats a qualified anchor.** An event of a plain row's exact date and shape is that row's, before any
  qualified row anchored on the same day (`pairedBy`: "plain row preferred over qualified anchor"); the qualified rows
  are offered new events. A name decides between two plain rows only when it names exactly one; ranges of the same start
  are told apart by the year they end in.
- **A caller's choice is remembered.** `sync_timeline_event` with `event_id` on an agreeing event records the link and
  answers `linked` (no LegendKeeper write; still a proposal at scope `propose`, "link row … to event …").
- **`create_new: true`** makes a new event although candidates exist, naming those passed over.
- **Refusals name their candidates** (name, date, id) in the message; the Chronology and Audits pages show **Use this
  event** for each and **Make a new event**.
- **A row by its opening words** (a unique prefix of 20 characters or more); `ROW_NOT_FOUND`, `ROW_AMBIGUOUS`,
  `ROW_PREFIX_TOO_SHORT`, `ROW_HAS_EVENT`.
- **Event in a tie.** An unpaired event that unpaired rows could own is `event_in_tie` (audits:
  `chronology_event_in_tie`) with **Pair with this row** per candidate, never a delete; the orphan refusal says "This
  event is not an orphan".
- **Six more date forms:** `On or after / On or before X`, `Before or during X`, `During or after X`, `4A 614-617` and
  `Across`, `Early / Mid / Late <year>` (approximate; `… onward`), a same-instant gloss in another era, ranges of mixed
  precision.
- **KCY of a range inside one year:** the single value by default; the range form is accepted too, never "written
  differently".

## Unreleased: v3 F2 (16 November 2026): Last Major Revision, Make default, snapshot follow-ups, server-side staging, ChatGPT files, folders found at run time

[ADR 0049](adr/0049-v3-f2-last-major-revision-default-project-and-staging.md) (Proposed); [ADR 0048](adr/0048-chronology-ii.md)
accepted with the owner's decisions A–C; PLAN-v2's E6 note says "also called v3 F1". Migrations `2800` (a chronology
link's name tail) and `2900` (server staging, migrate-staging requests). Nothing was run against a live system: every test
uses the mock LegendKeeper and fixtures.

- **A qualified event's name stays true to its row.** The date tail the bridge wrote after an event's last `–` follows
  the row's Date cell when a sync or "Propose a fix" changes the date (dropped when the row becomes plain); wording alone
  is a new `name_drift` finding with a name-only fix. Only tails the bridge wrote count; the opening words are never
  touched.
- **Last Major Revision on every substantial edit** (owner, 16 November 2026). `write_page`, block edits through
  `lk_api_write` / `lk_api_batch`, chronology table rows, restores that change text, pack tools and `set_facts` (except
  the housekeeping keys) set the page's row to today (Europe/London, `YYYY-MM-DD`) in the same job and proposal, with
  their own If-Match; a proposal is dated the day it is approved. Pages without the row are skipped silently; already
  today writes nothing; a failure after the edit is a follow-up (`lmr_failed`), never a rollback. Each category is a
  per-project switch.
- **Make default** on the Projects page stores the default project (re-authentication, audited, no restart);
  `LK_DEFAULT_PROJECT` is an override the page names; `env-sync.sh --retire-default-project` retires the line once the
  stored default agrees.
- **A partial snapshot's missing pieces** are listed on the Snapshots page and, in summary, by `list_snapshots`.
- **Pages deleted in the app** are restored from the snapshot that holds them, judged by its state (an Authoritative page
  as a canonical proposal). Every restore proposal names its snapshot and when it was taken.
- **A recreate that stopped part-way** is finished by the same request again, or **Finish** on the Snapshots page: only
  what is missing is written, never a second page or document (E4-OPEN-1 closed).
- **Unapproved images wait on the bridge's server** (owner, 16 November 2026; supersedes ADR 0041 decision 7). Staging
  sends nothing to LegendKeeper; placing uploads the image straight into its final folder with its final name and verifies
  it; the Staging page shows the bridge's own copy; discard removes it; `IMAGE_STAGING_MAX_DAYS` (90) warns, then removes;
  `IMAGE_STAGING_MIN_FREE_GB` refuses a new staging upload on a low disk. Staged images are in no snapshot or off-site
  copy. `npm run images -- migrate-staging --project <name>` moves the old `LK-Bridge staging` folder's images to the
  server and proposes deleting them and the folder. An image is never placed in the library's root, and a name already in
  the folder is numbered.
- **ChatGPT files.** `upload_image` takes a conversation attachment as `file` (`_meta["openai/fileParams"]`; the SDK passes
  `_meta` through unchanged): downloaded during the call through the guarded transport, at every scope; the magic bytes
  decide; the link is never logged, stored, journalled or returned; an expired link is `FILE_URL_EXPIRED`.
- **Folders found or created when the job runs** (the owner's report of 16 November 2026: two approved placements made
  two identical folder chains). Under a per-project asset-folder lock, byte-exact names; the job's result and journal say
  "found existing folder" or "created folder". A new audit finding, duplicate asset folders, with a merge fix.
- Small items: LS1 treats "removed with its throwaway page" as a pass with a note (`deleteFeature` is refused on such a
  map too; the LegendKeeper bug report says so); a region's old `polygon` is cleared (`polygon: []`) when `polygons` is
  written; the maintenance jobs test runs on the fake clock alone.

## Unreleased: E6 "Chronology II" (16 November 2026): qualified dates, better pairing, events without a row, named proposals

[ADR 0048](adr/0048-chronology-ii.md) (accepted 16 November 2026: owner decisions A–C as built); the new [docs/archive/chronology.md](archive/chronology.md); a
PLAN-v2 note after D1.1. Migration `2700` (`chronology_table_only`). Nothing was run against a live system: every test
uses the mock LegendKeeper and fixtures built from Arkona's real date forms.

- **Qualified dates read by their anchor** (src/calendar/qualified.ts). A Date cell the plain forms cannot read, such as
  `c. 4A 563; exact date unresolved`, `After Isar 6th and before Zarzakh 29th, 4A 610; …` or `Approximately House Year 8
(c. 4A 578); …`, is read by its anchor: a year, a month, a day, a range, or one bound of an open date, approximate or
  not, with everything else kept verbatim as the qualifier. A reading must be certain: relative offsets (`about nine
months after …`), two possible days, a qualifier on a day and bounds that look like dates but are not stay
  unreadable, and the check says why. The table is never rewritten; the reading is used for pairing, the row's event and
  the KCY check, never for ordering. Of the owner's 26 example forms, 25 are read; of an Arkona-shaped set of 63, 54.
- **The check.** A qualified row's KCY is checked where it is computable, its words (`(approximate)`, `onward`,
  `Unassigned - approximate date`) counted as text. An unreadable row is reported once, as an unreadable date (it was
  also a row without an event), so every row without an event is now fixable. Each age shows how its dates were read
  and how each row and event were paired.
- **Qualified rows' events.** `sync_timeline_event` and "Propose a fix" make them from the anchor: a year event, a month
  event, a range, or one point at the known bound. LegendKeeper's events have no text but the name, so a qualified
  row's event is named with the row's opening words, then `–` and its Date cell as written (owner decision A).
- **Scored pairing.** Links; the same date (with the name, then alone); then the same start and end, the same start and
  shape, the name, the same start, each taken only when it is the single best on both sides. A one-day row never takes
  a range event while a range row starts at the same minute: the Fourth Age's Divan Heirage event pairs with its own row
  and the Viziers' vote is offered its own. Every pair records how it was made (`pairedBy`).
- **A fix that changes an event's shape** (`range → single day`, or the reverse) is never one click: the finding warns,
  the dashboard asks, and `sync_timeline_event` refuses (`SHAPE_CHANGE_UNCONFIRMED`) until `confirm_shape_change: true`.
- **Table-only rows.** A row the owner never wants on the timeline is marked on the Chronology page (audited
  `chronology.table_only`): hidden from the check while its text is unchanged, back when it changes, never given an
  event, still counted in the Main count. A new **Table-only rows** card lists the marks with **Clear the mark**.
- **Events without a row.** "Propose a fix" (the Chronology and Audits pages, fix `chronology_orphan`) proposes deleting
  only the event, naming it, its date and the three rows nearest it by date; the ordinary chronology job, journalled with
  the event. Through MCP: `delete_timeline_event { event: { event_id }, orphan: true, confirm: true }` (no new tool).
  Refused when the event has a row after all (`EVENT_HAS_ROW`) or a row could be its own (`PAIRING_AMBIGUOUS`).
- **Named low-level proposals** (src/policy/op-names.ts). A proposal made by `lk_api_write` or `lk_api_batch` names the
  page, the document and the entity (an event's name and date, a feature's type and name, a block's first words, a
  property's title, a row's key with its property's title) from the pre-image it reads anyway (a row's property title
  costs one read). The summary, **Pages affected** and each operation's card show them; a name that cannot be found
  falls back to the ids and never blocks the proposal.
- **Audits.** A chronology refusal through the audits page is a 409 with its reason (it was a 500).
- **Tests.** `test/calendar/qualified.test.ts` (every form, read or deliberately unread, table-driven; the KCY words; the
  63-cell set), `test/chronology/qualified.test.ts` (the check, a sync of each shape, the Divan Heirage fixture, the
  table-only mark, the orphan fix and route, the Arkona-shaped counts), `test/chronology/pairing.test.ts` (scoring and
  the guard), `test/policy/op-names.test.ts` (deleteEvent, deleteFeature, updateBlock, the property-row writes, and the
  real capture), and the Chronology, Proposals, Audits and admin tests.
- **Docs.** ADR 0048; docs/chronology.md; the bridge guide's chronology section; docs/dashboard.md (Chronology,
  Proposals); docs/tools.md; PLAN-v2.

## Unreleased: E5.5 (16 November 2026): learned operation limits, and honest estimates (backlog 16 done)

[ADR 0047](adr/0047-learned-operation-limits.md); PLAN §1.2, §5.1 and §5.4 notes and amendment 9. Migration `2600` (an
index on `steps (project_id, finished_at)`; no data changes). Nothing was run against a live system: every test uses the
mock governor and the mock LegendKeeper, which can now model the asset routes' own tiers. The sandbox probe LIM1 is for
the owner to run.

- **The finding (the owner's sampled rehearsal, 15–16 November).** It estimated about 10 minutes and ran for over 40. The
  test world's footer read `writes 10/20·min`. LegendKeeper reports `X-RateLimit-*` for the tier with the fewest requests
  left, and its asset routes have tiers its spec does not list (about 20 a minute for asset folders and image uploads,
  about 60 for asset deletes). The governor found no tier with that limit, fell back to "match by window", took the 20
  for `write-min`, and kept it until a restart, so every write in the project went at 20 a minute (P3's share 10).
- **An unrecognised limit never lowers a documented tier.** A header is matched to a documented tier by its limit as
  before. A new limit counts as a documented tier's change only when the window its reset implies is that tier's, its
  count is near the bridge's own, and the operation is not an asset route. Otherwise it becomes a **learned tier of the
  operation's rate group**: `assets` for `createAssetFolder`, `createImageUpload`, `createImageAsset`, `updateAsset`,
  `deleteAsset` and the signed upload PUT (which joins only once it carries the headers itself); any other operation is
  a group of its own. The window comes from the reset (up to 60 s a minute, up to an hour an hour, otherwise a day). A
  learned tier paces only its group, a 429 on it blocks only its group (honouring `Retry-After`; a long one parks the
  call with the tier `group:<name>`), and it expires once its window has passed twice without being reported. A header
  at a documented tier's configured limit now clears a limit learned for it. `UPLOAD_RATE_EXCEEDED` still blocks the
  bridge-only `upload` tier; that tier is not the `assets` group's home (ADR 0047 decision 4).
- **Visible.** The Request Budgets page has a **Learned operation limits** card (group, operations seen, limit, window,
  remaining, last seen, expiry, and "refused for N s"), and the All projects view a line per project. `bridge_budget`
  adds `learnedOperationLimits` when there are any. The footer is unchanged apart from `| blocked <group> <s>s` while a
  group is refused. The first sighting of a group and limit is logged once per process (info), naming the project, the
  operation and the figures.
- **Honest estimates (backlog 16, done).** `governor.estimate` uses each tier's effective limit and, for the operations
  the caller names (`ops`), the learned tiers of their groups, and only for those. A write takes at least the project's
  **measured per-write duration**: the median wall time of its last 200 succeeded write steps (`steps`, read at most once
  a minute), floored at the configured spacing; `perWrite` says which was used, and `bridge_estimate` reports
  `secondsPerWrite` and `perWriteFrom`. The engine's job ETAs pass their operations too.
- **The rehearsal and restore plans** name their operations (a rehearsal's asset folder, uploads, PUTs and the folder's
  delete), so a learned `assets` limit paces those steps only and every other write goes at the documented limit. They
  say which figures they used (`estimate.figures`: the per-write duration and its source, each tier's limit and the
  class's share, each learned group's limit, steps and time). A restore plan now carries its estimate at P1 (the
  dashboard's Preview shows it; `restore_snapshot` says it in a few words).
- **A running rehearsal's progress.** It saves its stage and its writes, reads and uploads every few seconds, and the
  Snapshots page shows them against the plan with the time elapsed and a projected finish.
- **The sandbox probe LIM1** (`npm run test:sandbox -- assumptions`, run first in the file): an asset folder, one 70-byte
  PNG uploaded into it, both deleted by id even after a failure, and the `X-RateLimit-*` headers of every answer recorded
  as NOTED with the window each implies, then what the bridge learned. Its dry run against the mock checks the line.
- **Tests.** `test/unit/governor-learned.test.ts` (a 20 header on `createImageUpload` and a 60 on `deleteAsset` leave
  `write-min` at 120 and pace only the group; 120 and 3,000 headers match as before; a consistent new limit still lowers
  `write-min` and 120 restores it; a far-off count goes to the operation's own group; an asset route never teaches a
  documented tier; widening; expiry; a 429 blocks only the group; the first-sighting log; estimates with the group and
  the measured figure), `test/contract/learned-limits.test.ts` (the owner's sequence replayed against the mock with the
  asset routes' tiers: a root, a folder, 3 uploads, then 200 writes in under 4 minutes, not 19), `test/jobs/durations.test.ts`,
  `test/snapshots/e5-5.test.ts`, `test/admin/learned-limits.test.ts`, and the Budgets and Snapshots page tests.
- **Docs.** ADR 0047; PLAN §1.2, §5.1, §5.4 and amendment 9; `docs/dashboard.md` (Request Budgets, Snapshots);
  `docs/snapshots.md` (estimates and progress); the E4 review's assumptions (the undocumented asset tiers);
  `docs/tools.md`; the bridge guide's budgets section; `src/lk/README.md`; `test/sandbox/README.md` (LIM1).

## Unreleased: E5.4 (15 November 2026): label sizes are never sent, unreadable maps, and faster sampled rehearsals

[ADR 0046](adr/0046-e4-owner-decisions.md) decision 14 (it supersedes decision 11's label-size mapping); notes in ADR 0040
and ADR 0042; new [docs/archive/snapshots.md](archive/snapshots.md) and the bug report for LegendKeeper,
[docs/reviews/lk-bug-labelsize.md](reviews/lk-bug-labelsize.md). No migration. Nothing was run against a live system:
every test uses the mock LegendKeeper, which now reproduces the bug. The sandbox check LS1 is for the owner to run.

- **The finding (Arkona's second rehearsal).** E5.2 mapped the app's label sizes on write (`small` → `sm`). The rehearsal
  then wrote all 1,066 writes and failed at the comparison: `listFeatures 400 VALIDATION_ERROR`, issue `labelSize`,
  "Invalid enum value. Expected 'small' | 'medium' | 'large', received 'md'". LegendKeeper's writes take only `xs` to
  `3xl`, but `listFeatures` returns only `small`, `medium` or `large` and refuses to list a map holding anything else. So
  writing any label size makes the whole map unreadable through the API.
- **`labelSize` is never sent.** Restores (creates and updates), recreated pages and rehearsals leave it out, so a feature
  takes LegendKeeper's default. Each lists it once per map with a count: "label size not restorable: LegendKeeper's API
  can't write the app's values (small/medium/large) and can't read its own (xs–3xl)". This is neither a failure nor a
  difference. The engine refuses any `createFeature` or `updateFeature` that carries one (`lk_api_write` too), before
  anything is sent. `iconSize` is untouched.
- **The map tools refuse it.** `create_map_feature` and `update_map_feature` refuse a caller's `style.labelSize`, whatever
  the value, with `LABEL_SIZE_UNSUPPORTED`. The message gives the reason, and says to set the size in the app. Nothing
  is read or written. One constant, `LABEL_SIZE_WRITABLE` in `src/maps/features.ts`, lifts all of this when LegendKeeper
  fixes the API.
- **Comparisons ignore it:** the restore plan's same-check, the checks and verify inside the lock, the rehearsal's
  comparison, and the map tools' `holds` and compare-and-swap hash. E5.2's `small` = `sm` equivalence is removed: with
  nothing written, nothing needs it.
- **A map LegendKeeper cannot list.** In a full snapshot, that map document is the missing piece, with the reason "its
  features: LegendKeeper can't list this map's features: a feature holds a label size its API refuses to return (set its
  label size in the app)". The page and the snapshot carry on, and the snapshot is partial. A restore from it refuses
  that map rather than read it as empty. In `read_document`, `update_document`, the map tools and a restore plan, it is
  `MAP_FEATURES_UNREADABLE`, with the same advice.
- **A rehearsal never fails on one read.** Any read error in its comparison is a difference naming the page and the
  piece. The comparison carries on, and the run finishes and deletes its root as usual.
- **Faster sampled rehearsals.** A sample now copies at most 25 events of each timeline (spread over it, with every lane
  they use) and at most 40 features of each map (with their folders; a region and a path kept first). The plan's new
  `cuts` say what was left out, and the dashboard lists them under the estimate. Full mode is unchanged. The owner's
  sampled run took over two hours against an estimate of about 20 minutes, with about 730 chronology event writes.
- **A realistic estimate.** The time shown is at least the writes one after another at P3's write rate, plus the reads at
  its request rate. The rates come from the governor's own estimate (the spacing, or P3's share of a tier once the work
  needs more than a window's share). The plan shows them (`estimate.pacing`), and the dashboard says "Paced at about …
  a write and … a read".
- **The newest complete full snapshot by default.** The rehearsal picker preselects it and marks a partial one
  "(partial)".
- **The sandbox assumption LS1** (`npm run test:sandbox`, the assumptions file). It writes one label with `labelSize: 'md'`
  and expects `listFeatures` to refuse the map. If it does not, it reports NOTED: LegendKeeper has fixed it. It then
  deletes that feature by id, even after a failure, and checks that the map lists again. The dry run against the mock
  checks it passes. The error parser now also reads an issue path given as a list.
- **Docs.** ADR 0046 decision 14 (with a note on decision 11), ADR 0040 and ADR 0042 notes, the E4 review's assumptions
  (E5.2's mapping note replaced), `docs/snapshots.md` (new), `docs/dashboard.md`, `docs/tools.md`, the bridge guide's
  maps section, `test/sandbox/README.md`, and the bug report.

## Unreleased: E5.3 (15 November 2026): Arkona's first audit; Reference Types that resemble, race values by their anchor, and areas without CANON

[ADR 0046](adr/0046-e4-owner-decisions.md) decisions 12 and 13; [ADR 0044](adr/0044-audits.md)'s note of 15 November; new
[docs/archive/audits.md](archive/audits.md). No migration. Nothing was run against a live system: every test uses the mock and the audit
fixtures; no sandbox run is needed.

- **`unknown_reference_type` no longer flags every "… Reference" value** (588 of Arkona's 589 Facts warnings, with
  strict mode off). Sharing any word of three letters counted as resembling a registry value, so the generic "reference"
  matched "Compact Character Reference". With strict mode off, an unknown value is now flagged only when (a) it is a
  registry value in other letters, (b) the page's name carries a registry page-name pattern ("{name} - Character Core"),
  or (c) its distinctive words (without `reference`, `references`, `the`, `and`, `of`, `a`, `an`) are a non-empty subset
  of one registry value's. "Character Reference" is still flagged; "Historical Character Reference" on a "… - Character
  Core" page still expects "Character Core" with a `set_facts` fix; "Continent Reference", "Character Biography" and
  "Relationship" are not flagged. Strict mode, the known values and when a fix is offered are unchanged.
- **Qualified race values are read by their anchor** (11 Taxonomy warnings). When the whole Race / Species value matches
  no taxonomy entry, the text before the first `(`, `;` or `-` is tried ("Therian (Aggeloi)" matches Therians; a
  hyphenated name such as "Half-Elf (Northern)" is also tried whole). The page is never rewritten and no word is guessed:
  "Fire Genie (…)" stays a finding, whose message and evidence (`anchor`) name the anchor tried, so the owner can add it
  as an alias in Repository Mappings. A match by anchor is checked for placement (`race_index_mismatch`) as before.
- **Areas that are Authoritative without CANON** (ADR 0046 decision 13; the owner's rule for `[INDEX] Design References`).
  A new lifecycle setting, "Indexes whose pages are Authoritative without CANON" (index ids, empty by default; the
  Projects page's Lifecycle section, with the same confirmation and re-authentication): every page beneath a listed index,
  at any depth and outside the Working and Archived areas, is `[BSRC]` and Authoritative without the CANON tag. The
  lifecycle audit accepts that shape and reports CANON there ("no CANON (Design References area)", the area in the
  evidence); `promote_page`, `unarchive_page` and Authoritative creates landing there add no CANON; `archive_page` removes
  only what it finds. No guard assumed `[BSRC]` means CANON, so none changed.
- **Docs.** `docs/audits.md` (new: the three rules, the generic-word list, the anchor), ADR 0044's note, ADR 0046
  decisions 12 and 13, `docs/dashboard.md` (the setting) and the bridge guide (the page lifecycle).
- **After deploying**, list `[INDEX] Design References` (`b034ef351290dfba28e292b0`) in Arkona's lifecycle settings, then
  run the audit again for Arkona from the Audits page. It reads the newest snapshot, so it costs no API requests. Facts
  should drop from 589 to about 2, Taxonomy warnings from 11 to about 3, and Lifecycle errors from 3 to 1.

## Unreleased: E5.2 (15 November 2026): Arkona's map image from `assets2`, and old label sizes on map features

[ADR 0041](adr/0041-image-pipeline.md)'s note of 15 November and [ADR 0046](adr/0046-e4-owner-decisions.md) decision 11;
no new ADR and no migration. Nothing was run against a live system: every test uses the mock; no sandbox run is needed.

- **Arkona's full snapshot is complete again.** Its map's background image (page `bwrldgeo`) is served from
  `assets2.legendkeeper.com`: `assets` answers `302` to the same path there, and the bridge refused every redirect, so
  the snapshot came out partial (2 missing) and the audits, which need a complete full snapshot, never ran.
  `assets2.legendkeeper.com` is now a default asset host (`LK_ASSET_HOSTS` unset: both hosts; the dashboard's CSP
  `img-src` lists both; an image URL already on `assets2` is recognised by the snapshot). **If `LK_ASSET_HOSTS` is set,
  it is kept as it is: add `assets2.legendkeeper.com` to it.**
- **An asset download follows a redirect, and only an asset download.** `downloadAsset` follows 301, 302, 303, 307 and 308
  with a `Location`, at most 3 hops, a relative `Location` resolved against the URL that answered; every hop is checked
  as the first (https, no credentials, a host in `LK_ASSET_HOSTS`, then public addresses, the port allowlist and the
  pinned DNS) and goes through the governor; another host, `http:`, a loop or a fourth redirect is refused with the
  reason (naming the host). No key or other credential is sent on any hop. The upload's verify, the bytes kept before a
  delete, snapshot capture and image restores all download through it. The API client, OAuth and the upload PUT still
  refuse every redirect. The snapshot and the kept bytes record the URL the page holds; the page is never rewritten; the
  upload verify names the URL the file came from (`servedFrom`).
- **Old label sizes on map features no longer break restores** (Arkona's first rehearsal: `Invalid params for
createFeature: steps[1].body.labelSize`). Features drawn in the app may hold `small`, `medium` or `large`, which a write
  refuses. Restores, recreates and rehearsals now write them as `sm`, `md`, `lg`; a value that is neither old nor new is
  left out (its default applies) and listed, naming the feature, rather than failing the write. `iconSize` is
  untouched. Old and new compare as equal in the restore plan, the checks inside the lock, the rehearsal's comparison and
  the map tools, so a restored `sm` is no difference and is not "updated" again. An agent's own `labelSize: "small"` is
  still refused, now with the hint to use `sm`.
- **A refused write names what it writes.** A planned step the engine refuses gives the page, the document and the
  feature (its name and id), not only `steps[1]`; the rehearsal names its feature writes the same way.
- **Docs.** ADR 0041's note, ADR 0046 decision 11, `docs/tools.md` (`LK_ASSET_HOSTS`), `docs/dashboard.md` (the CSP), the
  runbook's outbound note, `.env.example`, and the E4 review's assumptions.

## Unreleased: E5.1, hotfix during E5 (15 November 2026): the round trip on Arkona, a fix for a count mismatch, Run now for one project, and documents in one order

[ADR 0046](adr/0046-e4-owner-decisions.md) decision 9; [ADR 0039](adr/0039-date-styles-timeline-repair-and-etag-versions.md)'s
note of 15 November; no migration. Nothing was run against a live system: no call to the owner's LegendKeeper bridge
connector, the live dashboard or any other live service. Every test uses the mock; no sandbox run is needed.

- **The Markdown round trip runs on any registered project, read-only by construction.** `deploy/markdown-roundtrip.sh
--project arkona` now works without marking Arkona as a sandbox (never mark Arkona): the script resolves its project with
  the new `resolveReadOnlyTarget` (any registered, not removed project; the key handling and every refusal as before), and
  its runtime (`createReadOnlyRuntime`) has `LK_READ_ONLY=true`, a governor allow-list (`listProjects`, `listResources`,
  `getDocumentBlocks`; anything else is refused with `OPERATION_NOT_ALLOWED` before a request) and a transport that sends
  only GET. The report's header says whether the project is a sandbox and that the run was read-only. The sandbox, soak
  and spike scripts and every sandbox test still refuse a project not marked as a sandbox (tested). It shares the
  project's hourly budget, at P3.
- **"Propose a fix" for a count mismatch.** The Chronology page's `count_mismatch` findings (when the Main table has a row
  for the age) and the audits' `chronology_count_mismatch` (`fix: 'chronology_count'`) offer it: ONE ordinary proposal
  setting that age's Event count cell in the Main table to the age table's row count, both re-read live, its summary
  showing both figures (`Fourth Arkonan Age: Main 337 → 336 (table rows 336; timeline events …)`). Approved, it changes
  only that cell, in the Main table's writing style (thousands separators, the cell's marks); a Main document changed
  before approval, or the table's row count, conflicts and writes nothing. A count that already matches answers "nothing
  to fix"; a Main table with no row for the age has no fix.
- **Maintenance: Run now for one project, and per-project status** (the owner's report of 15 November: Run now of the
  tree check with Arkona selected ran `test` first, and the page showed `test`'s result and job link while Arkona's pass,
  about 1,500 reads at P3, was still running). `POST /maintenance/:id/run` takes an optional `project`; the dashboard
  sends the selected project for a per-project job, so only that project runs, and the job's schedule is not moved.
  Without `project` every project runs, as before; scheduled runs still cover every project; a bridge-wide job ignores
  it. The audit record names the project. `GET /maintenance` gives a per-project job's line for each project (last run,
  outcome, summary, running now) and the project running now (`runningProjectId`, in memory); each job link opens in its
  own project (`?project=`); the history shows the selected project's runs, or every project's with each row named.
- **The tree no longer "corrects" a page's documents for their order** (Arkona's first check: 4 pages corrected twice
  each, the same documents swapped between name order, from `listResources`, and tab order, from `getResource`). The
  documents are compared as a set of `{ id, name, type }`, and stored in LegendKeeper's tab order: sorted by `rank` from
  `getResource`; a listing keeps the stored order (new documents after the others). A document added, removed or renamed
  is still one correction. `factsVersion`, snapshots, audits and the chronology were checked: order alone changes none.
  ADR 0046 decision 10.
- **Docs.** The E4 checklist item 3, the runbook's "Going live" and PLAN-v2 section 7: the bridge-wide `LK_READ_ONLY` is
  already `false` (the test world takes writes); Arkona stays read-only by its own Read-only setting on the Projects page,
  which item 21 lifts. Item 16 names the command. `docs/projects.md` and the runbook: only the sandbox, soak and spike
  scripts refuse a project not marked as a sandbox; a new runbook section, "Markdown round trip". `docs/maintenance.md`
  and `docs/dashboard.md`: Run now acts on the selected project; per-project status.

## Unreleased: v2 E4: the second independent review, block-by-block page writes, and the concurrency acceptance tests

[reviews/E4-2026-11.md](reviews/E4-2026-11.md); [ADR 0046](adr/0046-e4-owner-decisions.md) (proposed); no migration; PLAN-v2
phase E, the E4 row. Nothing was run against a live system: no call to the owner's LegendKeeper bridge connector, Google or any
other live service, not even a read. Every test uses the mock; the sandbox tests are written and dry-run, not run.

- **27 findings, 26 fixed, each with a test that fails on the old code** (`test/e4/`, and beside the code). Critical: a
  `restoreResource` (through `restore_resource`, `restore_snapshot` or `lk_api_write`) was never judged by the lifecycle guard,
  so a restore could bring a `[BWRK]` page into canon or a canon page into the archive (now judged as a move from the page's
  own area to where it lands; every delete keeps the page in its journal pre-image; one read more per delete); promoting one
  Core moved Working pages under its index into canon unlisted, and pages added after the proposal (now refused,
  `SET_HAS_OTHER_PAGES`, with an in-lock subtree check: ADR 0046 decision 2); verify left full snapshots partial for good
  after one damaged object was repaired, and retention then deleted every weekly full, or every full (now set complete again,
  and the newest full of any state is always kept). High: look-alike status tags and Status values could replace the genuine
  ones unseen; a full snapshot's pieces were dated at the run's end, so restores could revert writes made during it (each page
  now records `capturedAt`, an optional manifest field); abandoning a running full snapshot wrote an empty complete one; a
  restored image was re-encoded (now its stored bytes exactly: ADR 0046 decision 5); `update_timeline_event` dropped an
  event's styling when it re-made it; a disk error during `POST /uploads/<id>` stopped the bridge (now a 507 `storage`
  refusal); backup protections switched off without re-authentication (ADR 0046 decision 3; the dashboard asks); a set job
  held after its first write, and two `update_resource` calls at once, overwrote or lost tags (now an in-lock name and tag
  check, no extra request); chronology stops misreported and a resume replayed a stale plan; a stopped recreate said the page
  "already matches"; a re-proposed paragraph split duplicated text. Medium and low: one `upload_id` used twice at once, the
  tool-call log storing an unknown tool's name as sent, missing pre-images (`updateEvent`, `updateLane`, a restore's
  `updateFeature` and sidebar rows), documents taken from an older snapshot, the CLI sign-in's checks, `PLACE_FAILED`'s
  report. **Open:** finishing a stopped recreate (E4-OPEN-1).
- **Block-by-block `write_page` and restores** (backlog 1; src/pages/blockwise.ts, blockwise-job.ts, undo.ts). A page with an
  inline icon is no longer `PAGE_NOT_WRITABLE`: only the blocks the edit changes are written (`insertBlock`, then
  `replaceBlock`, then `deleteBlock`), as one job with an in-lock content check, If-Match chained from the write before (a
  delete's from its ETag), journal pre-images and a whole-page verify; the plan is replayed on a copy first. An edit of the icon
  paragraph itself, a move, or an `unsupported` loss is still refused. A write that stops part-way is undone automatically,
  only when the page is exactly as it was left (`undo` in the answer). Restores of such pages work the same way, the icon
  paragraphs left as they are. The mock now models nested blocks, `parent` inserts and ETags.
- **PLAN-v2 10.6's concurrency acceptance tests:** many simultaneous writes to one page through mixed tools (every answer
  written or an explicit conflict, nothing lost; it found the `update_resource` tag loss); an outside write between the read
  and the write for blocks, sidebar, map features, board, resource and events. **New sandbox test** `concurrency`: same-version
  writes sent straight to LegendKeeper through the governor's raw client, recorded, not fixed (about 14 writes).
- **The off-site copy carries a fresh database copy** (backlog 3): each copy run starts with `deploy/backup.sh offsite`
  (newest 3 kept, apart from `nightly` and `pre-deploy`); the verify and `offsite-restore.sh` take the newest copy of any label.
- **Regions** (backlog 4): one consistent form (a region that still carries `polygon` gets it set to the first of its new
  `polygons`); `read_document` and the snapshot text name regions that carry both; the maps sandbox gains the M6e probe.
- **Footnotes are refused** (`UNSUPPORTED_MARKDOWN`, naming each; ADR 0046 decision 7). **Guides:** task sections rank above
  the reference sections ("chronology", "timeline", "event", "date", "map", "image", "snapshot", "audit" each lead to one).
  **Scenarios:** 4 asks for the first section; 21 records `deduplicated` as right (ADR 0046 decision 8).
- **Node 24:** `.nvmrc` pins `v24.22.2` (the server's, `deploy/install-node.sh`) and CI reads it and fails on another major.
  **Tests:** realistic defaults (20 s a test, 60 s a hook); timeline change snapshots are unchanged and proposed to the owner
  (ADR 0046 decision 6).
- **The E5 checklist** (the review, section 8): everything that must be true before the Arkona key goes into the bridge.
- **Tests:** 3,672 pass (4 skipped; 3,592 before), three full runs in a row with no failure or timeout, one on Node 22 and
  two on Node 24.22.2; the full CI passes on Node 24.22.2.

## Unreleased: v2 E3b: the owner's evaluation applied, forgiving guides, steering to the Core, and the evaluation helper

[ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md) (section "E3b"); migration `2500_evaluation`; PLAN-v2 phase E, the E3b
row. The owner's results: [reviews/E3-results.md](reviews/E3-results.md) (scenarios 1 to 8 in both assistants, then a shortlist;
**every run ended right**). Nothing was run against a live system: no call to the owner's LegendKeeper bridge connector, not even
a read. Every test and measurement uses the mock.

- **The owner's answers on P1 to P11 ([reviews/E3-tools.md](reviews/E3-tools.md) section 3.2).** Applied: **P1** `get_resources`
  merged into `get_resource` (`resource`, or `resources` for up to 25 as one job; `RESOURCE_REQUIRED` if neither or both); **P2**
  `bridge_proposals_mine` merged into `bridge_proposal_status` (no `proposalId` lists yours); **P3** `bridge_job_wait` merged into
  `bridge_job_status` (`wait_seconds`, 1 to 25, with a `jobId`); **P4** `lk_upload_image` and **P5** `create_bare_resource` hidden
  by default; **P6** the checkbox reads "Show low-level and rarely used tools". Not applied: P7 (`create_many_resources` stays
  visible), P8 (`lk_api_batch` stays), P9 (`baseVersion` and `baseFactsVersion` stay optional: agents passed them every time),
  P10 (two guides), P11 (the map `style` schema).
- **The old names fail helpfully for one release.** `get_resources`, `bridge_proposals_mine` and `bridge_job_wait` stay
  registered but are never listed; a call from a cached tool list answers `TOOL_RENAMED` ("renamed to get_resource: pass
  `resources` …") and does nothing. Hidden tools (`lk_upload_image`, `create_bare_resource`) still work when called, under the same
  policy; the profile setting shows them. A `propose` or `write` profile now sees **56** tools (61 before), a `read` profile
  **25** (28 before); with the setting on, 61 and 28. Sizes are in [reviews/E3-tools.md](reviews/E3-tools.md) section 6.
- **Instead of P9: "write without a base version" on the Tool calls page.** A `write_page` call that edits existing content
  without `baseVersion`, or a `set_facts` call without `baseFactsVersion`, is badged and can be filtered, so the owner can see
  whether it ever happens.
- **Forgiving guide sections** (`get_bridge_guide`, `get_markdown_guide`). Six or more `SECTION_NOT_FOUND` in the evaluation ("find
  pages", "Read a page's text (or one section)", "Promote", …). A miss is now matched loosely (case, punctuation, spacing, a
  heading's key words, synonyms such as promote / promotion / lifecycle and find / search / read, and the labels of the "Which tool?"
  table): one clear match is returned and names the exact section; several return `SECTION_AMBIGUOUS` with the candidates; none
  returns `SECTION_NOT_FOUND` with `sections`, every exact name (this replaces the `headings` list in that error). "How to decide"
  lists the exact names to ask for.
- **Steering towards the Core.** `AMBIGUOUS` for one character's pages lists each with its role and adds "a character's facts and
  Scope live on its Character Core (or Character Reference for a compact character)"; `get_resource` on a character's `[INDEX]`
  (Working and Archived ones too) adds a `character` note naming the Core or Reference with its id; the bridge guide says so.
  Writes stay strict: a name that matches several pages is never resolved for the agent.
- **`upload_image` for Working, Archived and specialist pages.** `for_page` now works for a character's Core, Reference or index
  outside the Characters index, and for a specialist page (`{name} - …`), taking the race from the character's Race / Species fact
  (the repository tree, else one live read of that page; nothing is written). The D3 race rules are unchanged. When neither route
  works the refusal says exactly what to pass (`for_character { name, race }` or a `folder`): `FOLDER_REQUIRED`,
  `CHARACTER_AMBIGUOUS`, `RACE_NOT_FOUND`.
- **New: the Evaluation panel** on the Tool calls page, and the scenarios as data
  ([reviews/scenarios.json](reviews/scenarios.json)). Choose core or all and ChatGPT or Claude; copy each prompt, Start, paste
  into a fresh chat, Done: the bridge attributes that assistant's tool calls between Start and Done. Auto-grade hints (expected
  tools present, mistake tools present, error codes seen); the owner confirms Right, Partly or Wrong. Saved runs, a results table in
  the owner's format to copy, and a comparison of two runs. Owner only; no agent tool; prompts never name a tool. See
  [dashboard.md](dashboard.md).
- **For the owner after deploying:** refresh both assistants' tool lists (ChatGPT: Plugins, the bridge, **Refresh**; claude.ai:
  disconnect and reconnect). Run the core set once with the new helper, in Claude at least, to confirm the guide misses and the
  index-first habit are gone, and that scenario 21 places the image first time.

## Unreleased: v2 E3: the tool review, shorter and steering descriptions, and the tool-call log

[ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md); migration `2400_tool_calls`; PLAN-v2 phase E, the E3 row (and a new E3b
row). The review: [reviews/E3-tools.md](reviews/E3-tools.md). The owner's evaluation script:
[reviews/E3-evaluation.md](reviews/E3-evaluation.md). Nothing was run against a live system: no call to the owner's
LegendKeeper bridge connector, not even a read. Every measurement and test uses the mock.

- **Wording only on the tools** (no tool, argument, schema type or behaviour changed): every description rewritten (what it
  does; when to use it and what to use instead; the scope behaviour; the cost line; the mistake to avoid); the repeated
  argument texts shortened (`project` is in all 61 tools); the guide tools' generated description fixed ("Returns the lk-bridge
  guide guide:"); `archive_page`, `unarchive_page`, `move_to_working` and `promote_page` now describe `subtree: true`;
  `lk_api_read` and `lk_api_write` say they are the fallback. A `propose` or `write` profile's tool list went from about 146,000
  to about 124,000 characters (about 36,500 to 31,000 tokens, an estimate); a `read` profile from about 10,400 to 9,100.
- **The bridge guide is organised around tasks.** "How to decide" first (five rules, a which-tool table with a "not this"
  column, what a scope means), then find and read, edit text, change facts, create a page or a character (Working first),
  rename and delete, the lifecycle, chronology, maps, images, snapshots, audits, budgets and proposals, canon, when the
  low-level tools are right, then the reference. Read it by `section`. The generated Operations section is unchanged.
- **The server instructions** are the ten-line version of the guide: read `get_bridge_guide` ("How to decide") first, then four
  rules.
- **The Markdown guide, checked against the converter.** Corrected: `UNSUPPORTED_BLOCK_LOSS` pointed at an
  `allowUnsupportedLoss` that `write_page` does not have; a trailing backslash or two spaces also make a line break; text after
  a callout marker joins the first paragraph; a bare URL stays text; the map header's wording. Footnotes are not supported (the
  converter reads `[^1]` with a definition as a link: **not changed**, for E4 or E3b).
- **Refusals name the next step**: the engine's typed errors without a hint (`READ_ONLY`, `DRAINING`, `MEMBER_ADMIN_DISABLED`,
  `CASCADE_CONFIRM_REQUIRED`, `CANONICAL_APPROVAL_REQUIRED`, `JOB_NOT_FOUND`, `UNKNOWN_PROJECT`) get one from a table; the hints
  of `POLICY_DENIED`, `VERSION_CONFLICT`, `BUDGET_EXHAUSTED`, `UNSUPPORTED_BLOCK_LOSS` and `waiting_budget` are sharper;
  `PAGE_NOT_WRITABLE`, the lifecycle refusals (`LIFECYCLE_INDEX`, `INDEX_PAGE`, `ALREADY_ARCHIVED`, `NOT_ARCHIVED`,
  `NOT_AUTHORITATIVE`, `NOT_WORKING`, `LIFECYCLE_NOT_CONFIGURED` and its kin), the batch `WORKING_PARENT`, `PAGE_EXISTS`,
  `PARENT_NOT_INDEX` and `ROOT_PAGE` say what to do instead.
- **New: the Tool calls page** (dashboard, after Journal) and `GET /api/admin/tool-calls`. Which tools each connection really
  called: time, connection, profile and scope, tool, a summary of the arguments (names and sizes; values only for booleans,
  numbers and a short list of reference arguments; never page content or secrets), outcome (success, error code, proposal
  captured, waiting, queued), duration and the request budget used. Recorded at the MCP SDK's own `tools/call` handler, so
  invented arguments, unknown tools and read-only refusals are in it. Kept 7 days by default (a setting, 0 to 90; 0 switches
  recording off); filters by connection, tool, outcome, error code and time. Owner only; no agent tool. `scripts/tool-surface.ts`
  measures the tool list as each client receives it.
- **For the owner after deploying:** refresh both assistants' tool lists (ChatGPT: Plugins, the bridge, **Refresh**; claude.ai:
  disconnect and reconnect), run [the evaluation](reviews/E3-evaluation.md), fill in its results template and send it back
  (E3b applied it, above).

## Unreleased: v2 E2: audits (findings only, read from the snapshots)

[ADR 0044](adr/0044-audits.md); migration `2300_audits`; PLAN-v2 4.12 and the E2 row. Nothing was run against a live
system: no call to the owner's LegendKeeper bridge connector, not even a read. Every test runs against the mock; the
sandbox test is written and dry-run against the mock, not run; the owner does the live checks (below).

- **Audits read the snapshots, never LegendKeeper.** The newest complete full snapshot plus every later change snapshot,
  from the snapshot store (E1a) and the bridge's own database (registry, lifecycle records, the chronology check's last
  run). A run makes **0 requests** (tested against the mock's request log). Each finding records its source snapshot and
  that snapshot's age; a full snapshot older than 36 hours (a setting) is flagged `stale_snapshot`; with no complete full
  snapshot the run is skipped and commits nothing.
- **When they run:** after each nightly full snapshot completes (in the background), from the dashboard's **Run an audit
  now**, and from the new maintenance job `audit-run` (off by default). The placeholders `orphan-and-link-audit` and
  `tag-audit` are gone (migration 2300 removes their rows).
- **Findings**, per run: code, category, severity (error, warning, info), page, document and block, evidence (expected and
  found), source, fix. **Tracked across runs:** new, still present (with "first seen"), gone (with when); a gone finding that
  returns is new. **Acknowledge** with a reason: hidden while the same evidence persists, back (marked "evidence changed") if
  it changes; kept if the finding goes and returns unchanged. Nothing is pre-acknowledged.
- **Rules** (a per-project list, edited on the dashboard, audited, needing re-authentication like the canon rules; seeded
  from the registry: Character Core, Compact Character Reference, the Index template): selectors Reference Type, name
  prefix, ancestor name, and, new, registry type with a role, and kind; a template by registry role, name or id. The old
  bridge's codes keep their meanings (`no_matching_rule`, `ambiguous_owner_rule`, `incomplete_owner_ancestry`,
  `property_kind_mismatch`, `property_order_mismatch`, `property_presentation_mismatch`, `property_row_order_mismatch`,
  `document_type_mismatch`, `document_order_mismatch`, `missing_required_tags`, `tags_outside_definition`, `duplicate_tags`,
  `missing_target`, `inaccessible_target`, `deleted_target`); new: `ambiguous_ancestor`, `ambiguous_template`,
  `template_not_found`, `rule_selector_unknown`, `property_missing`, `property_row_missing`, `document_missing`,
  `tag_definition_invalid`, `tag_rule_unknown`. Templates are compared for structure, **never values**. The tag-definition
  source (a page and one document with exactly one `json` code block) is chosen on the dashboard.
- **The checks:** template and tag rules; internal references (missing, deleted and inaccessible kept distinct from the
  bridge's own knowledge, since a 404 does not prove deletion; **`canon_refers_to_archived`**: an Authoritative page linking
  to a `[BARC]` page); unclassified pages; ordering (reported, never moved); taxonomy drift on the snapshot (the registry's
  own drift walk, plus races not in the taxonomy, entries with no pages, entries waiting for review); fact consistency
  (Reference Type values the registry does not know, Subject and Canonical Display Name against the name); lifecycle
  consistency exactly as the E2 row states, C2d's set exception included, and incomplete lifecycle and set records with
  their pages (**never fixed**); keep-region health (paragraphs with line breaks, inline-icon pages, `unsupported` blocks
  per page, collection blocks); and D1's chronology findings folded in as their own category.
- **"Propose a fix"** (the dashboard; never applied by an audit): re-reads its target live, refuses a finding that is out of
  date, then creates ONE ordinary proposal through the machinery of an existing tool, with every guard (the owner approves it
  on the Proposals page): a paragraph with line breaks split into paragraphs **block by block** (`insertBlock` for the new
  parts, then `replaceBlock` cutting the original to its first part, so a refused write loses nothing; the compare-and-swap inside the lock, a verify step; never the whole page, so it works
  beside inline icons); `set_facts` **only when the right value is unambiguous** (Kamigawa Miyuki's Reference Type is
  `Compact Character Reference`; Mehrana al-Khalid, Founder's Subject is reported with no fix); `move_resource` under the same
  parent; an additive tag fix (never a removal; a status tag is refused by the lifecycle guard); and D1.1's
  `sync_timeline_event` through the chronology module. An optional **Re-check now** reads the finding's page live.
- **The full snapshot now also takes the templates** (they sit outside the AI REPOSITORY; an additive manifest field,
  `templates`; about 2.3 reads each, 35 a night for 14 templates) so templates can be compared without a live read
  (ADR 0042 amendment). The snapshot cost test counts them.
- **Dashboard:** the **Audits** page (after Snapshots): the latest audit (snapshot, age, stale), the summary by category and
  severity, filters (category, code, severity, page path, new, acknowledged, resolved), per-page grouping, each finding's
  evidence with a link to the page's snapshot history (`/snapshots?page=<id>`, new), acknowledge, Propose a fix, Re-check now,
  the runs with their duration and snapshot, the rules editor, the tag-definition source and the settings. Admin routes under
  `/api/admin/audits`.
- **MCP:** `audit_findings` (read, free): filters, paging, `detail: full` for the evidence. There is no agent tool to run, edit
  or acknowledge an audit. The tool counts become 62 (151 with the per-operation tools); the no-agent-escalation test's name
  pattern exempts `audit_findings` (the policy audit log stays unreachable).
- **Tests** (3,437 pass in all; `test/audits/`, `test/ui/audits.test.tsx`, `test/chronology/audits.test.ts`): every check with hand-made worlds;
  the reader over base and change snapshots; the store (new, still, gone, back; acknowledge, hide, reappear); the real stack
  on the mock world (zero requests, snapshot age, a stale snapshot, the owner's first findings, all four fixes against the real
  engine including the paragraph split beside an inline icon and the in-lock conflict, the dashboard API, `audit_findings`,
  the maintenance job); the chronology fold-in with D1.1's fix; the dashboard. The mock gained `replaceBlock`.
- **Docs:** ADR 0044, [tools.md](tools.md#audits-v2-e2), [bridge-guide.md](bridge-guide.md#audit-findings),
  [dashboard.md](dashboard.md#audits-v2-e2), [maintenance.md](maintenance.md#audits-v2-e2), PLAN-v2 (the E2 row, 4.12, the
  tool table).

**Live checks for the owner (after deploying):** run an audit from the dashboard right after a nightly or manual full snapshot;
acknowledge one finding; "Propose a fix" for one line-break paragraph and approve it; run an audit again after the next
snapshot and check that it is gone. The sandbox test (`deploy/sandbox-test.sh --project test -- audits`) is written, not run.

## Unreleased: v2 E1b: the encrypted Google Drive copy

[ADR 0043](adr/0043-google-drive-offsite-copy.md); migration `2200_offsite_copy`; the one-off Google set-up in
[drive-setup.md](drive-setup.md). Nothing was run against a live system: no call to Google, Drive or the owner's
LegendKeeper bridge connector. Every test runs against a mock Google OAuth and Drive server and a fake `rclone` that
records its arguments and acts on a local directory; the owner does the live checks.

- **Public `/about` and `/privacy` pages** (ADR 0043 addendum): Google needs a home page, a privacy policy link and
  authorised domains before it lets an external app be published; `drive-setup.md` wrongly said to leave them empty
  (corrected: step 3 now sets them, and explains the greyed-out **Publish app** button's tooltip). The bridge serves both
  pages itself: static, no sign-in, no cookie, no script, the dashboard's CSP, stylesheet at `/public.css`. New dashboard
  setting **Contact email** (no default; applies at once; the `/privacy` contact line is omitted when unset). `GET /` and
  the dashboard are unchanged; Caddy needs no change. Owners who published with a temporary link: switch the Branding
  links to the new pages; the published status is unaffected.
- **The connection, on the dashboard** (new **Off-site copy** page): the owner's own Google app (`drive.file` only,
  published so its refresh token does not expire after 7 days); the client ID and secret, the refresh token and the
  encryption keys kept in the encrypted secret store (scope `offsite`), never in the env file. Sign-in with PKCE (S256)
  and a `state` bound to the dashboard session (10 minutes, once), `access_type=offline`, `prompt=consent`; the callback
  `/admin/drive/callback` refuses a mismatched, expired or session-less answer, checks the scope, and names the account
  (`about.get`). Disconnect revokes at Google and deletes. Saving the client, connecting, disconnecting and setting keys
  need re-authentication within 5 minutes. Tokens, the client secret and the keys are never logged or shown.
- **Encryption keys:** rclone crypt with a password and a salt, names encrypted too. Generated (shown once, saved only
  after the last 6 characters of each are typed back) or the owner's own. A change after a copy exists starts a fresh full
  upload into a new folder (`copy-<n+1>`), after the owner confirms; the old folder is kept until deleted on the page.
- **The runner:** `lk-bridge-offsite.service` (separate from the bridge, `lkbridge`, idle I/O, `Nice=15`,
  `MemoryMax=768M`), started by `lk-bridge-offsite.timer` (every quarter hour; the daily copy's time, 04:45 by default,
  and the monthly verify are dashboard settings in the database) and `lk-bridge-offsite.path` (Copy now, Verify now, and
  after each nightly full snapshot). `deploy/offsite.sh` runs `dist/offsite/cli.js`. A temporary 0600 rclone config in the
  unit's private `/tmp`, removed after success, failure, a crash or a stop. Copies `objects/`, then `manifests/` (only
  those older than the run), then removed objects, `STORE.json`, then the nightly database copies; `--backup-dir` keeps
  what a sync replaces or removes in `deleted/<date>` for 30 days, then the runner purges it. Bandwidth limit and
  transfers are settings. A refresh token rclone renews during a run is saved back. Refuses an empty store, a folder this
  database never copied into (until adopted), and rclone missing or older than 1.60.
- **rclone:** the runbook installs rclone's current release from rclone.org (one line); Ubuntu 24.04's 1.60.1 works but is
  not recommended.
- **Proof:** a **verify** job (monthly, and Verify now): every manifest and 1% of the objects (at least 50) downloaded,
  decrypted and re-hashed against their names, every manifest's pieces checked present, the newest database copy through
  SQLite's `integrity_check`; findings in red. **`deploy/offsite-restore.sh`** pulls the store and the newest database
  copy for a disaster recovery, checks every object and the database, and prints the commands that put them in place.
  `offsite.sh set-client`, `connect` and `set-keys` enter the Google client, the sign-in and the keys when the dashboard
  is not up.
- **Health:** the Overview turns red when the Google sign-in is refused (Reconnect), the last good copy is older than 2
  days (a setting), or the last verify found problems.
- **Deploy:** `deploy.sh --update-self` now also installs the backup and off-site units when they differ or are missing
  (an installed copy backed up first), reloads systemd and enables the timers and the path unit, without restarting the
  bridge when nothing else changed.
- Docs: [drive-setup.md](drive-setup.md), the runbook ("Off-site copy to Google Drive", "Disaster recovery from Google
  Drive"), [dashboard.md](dashboard.md#off-site-copy-v2-e1b), [maintenance.md](maintenance.md#the-off-site-copy-v2-e1b),
  PLAN-v2 (4.11, the E1b row, settled item 4).

## Unreleased: v2 E1a follow-up: the owner's sandbox run (13 November 2026)

[ADR 0042](adr/0042-snapshots-restore-rehearsal.md) (amended: decisions 4, 7 and 9); migration `2100_snapshots_nightly`.
What the owner's sandbox run showed: every restore type, undelete, the full snapshot and the clean-up passed; U.a to U.e
(`updatedAt`), D2 (the icon name) and H (the rehearsal) failed. Nothing was run against a live system (the owner's
LegendKeeper bridge connector was not called, not even for reads); every test is against the mock, and the sandbox script
is written and dry-run against the mock, not run against LegendKeeper.

- **Full snapshots are nightly** (`snapshot-full`, every night at 00:30 London time, was Sunday), because app edits must be
  caught within a day and **LegendKeeper's `updatedAt` does not move when content changes** (U.a to U.e all failed:
  resources and documents, for blocks, sidebar rows, map features, timeline events and board content). About 2.24 reads a
  page: roughly **3,400 reads a day on Arkona against the 60,000 cap, about 340 on the test world**, at P3. A deployment
  that had not changed the schedule works out its next run again from the new default (the migration).
- **The daily changed-pages pass is removed**, not left as a dead switch: the `snapshotDailyPass` and
  `snapshotDailyPassDocuments` project settings (dashboard and settings), the `snapshot-daily` maintenance job, its service
  method, its run kind, its memory table and a manifest's per-page `updatedAt`. Migration 2100 drops the table and the stored
  settings and the job's row. The sandbox script keeps one NOTED line (`U`) with the fact.
- **Retention by age** (all settings): every full snapshot for `SNAPSHOT_KEEP_FULL_DAYS` (**30**) days, then one per ISO week
  (the latest of that week, London time) for `SNAPSHOT_KEEP_WEEKLY` (**8**) weeks, then none; the newest complete one is
  never removed; change snapshots `SNAPSHOT_KEEP_DAYS` (**30**). The Snapshots page says so. `SNAPSHOT_KEEP_WEEKLY` now means
  weeks of one-a-week, not a count of fulls. The collector and GC are unchanged and tested after a prune.
- **Images are not downloaded every night:** a library asset whose id and URL are as an earlier snapshot recorded them is
  recorded from that hash, without a download (LegendKeeper's asset URLs are content-specific, so a replaced image has a new
  URL and is downloaded, like a new one). A second full snapshot of the mock world with nothing changed: 132 reads,
  **0 downloads, 0 new objects, 0 new bytes**. An image whose stored bytes an open verify finding calls damaged is fetched
  and written again (the repair). The weekly `snapshot-verify` is where stored bytes are re-checked.
- **Icon names on writes (D2).** LegendKeeper reads an icon as `fas fa-book` and writes it as `book` (400 otherwise). Every
  place the bridge writes back what it read now converts (`fas`, `far`, `fab`, `fal`, `fat`, `fad`, `fa-solid`,
  `fa-regular`, `fa-brands`… and `fa-` removed; a bare name unchanged): a restore and a recreate (the page, map pins,
  timeline events), the rehearsal, `update_resource`'s icon and the map-feature tools' `style.iconGlyph`. **A name
  LegendKeeper still refuses no longer fails the restore:** the write is sent again once without the icon, the restore
  finishes, and the Snapshots page and the restore record list it under "couldn't be restored exactly" (new step option
  `dropIfRefused`, bridge code only). The sandbox's D2 now reports which form LegendKeeper accepts, how it reads back, and
  whether the icon came back, before the original-id check.
- **The rehearsal's refusal of itself (H).** Not the nesting first suspected (it makes one page a job): a page whose
  creation was refused (the icon) left its children naming a parent that did not exist, which the guard read as "outside the
  root" and aborted the whole run. A refused page is now a difference, its descendants are "not attempted", the rest goes
  on; and the guard (`assertInsideRoot`) also counts ids created by earlier steps of the same job as inside, while still
  refusing a foreign parent. A test with a refused parent fails on the old code with the owner's exact message.
- Tests (mock): the retention table over 120 nights and a prune with the collector and verify; the image reuse (zero
  downloads, a replaced asset, a new asset, a damaged object); every icon prefix form, a bare name, a refused icon dropped
  and listed, a recreate that succeeds; the guard over three levels in one job and a foreign parent; the removed pass in the
  settings, the jobs, the admin API and the dashboard; migration 2100.

## Unreleased: v2 E1a: snapshots, restores as proposals, the rehearsal

[ADR 0042](adr/0042-snapshots-restore-rehearsal.md); migration `2000_snapshots`. E1 is split: E1a (this) is the bridge's own
snapshots, restore and the rehearsal; E1b, next, copies the store and the database copies, encrypted, to Google Drive.
Nothing was run against a live system (the owner's LegendKeeper bridge connector was not called, not even for reads): every
test runs against the mock; the sandbox check is written and dry-run against the mock, not run against LegendKeeper.

- **The snapshot store** (`/var/lib/lk-bridge/snapshots`, `SNAPSHOT_DIR`; 0700 / 0600): every piece (a page's settings,
  its sidebar in C2a.1's form, each document by type, each image's bytes) stored once, gzip, named by the SHA-256 of its
  canonical form; `manifests/<project>/<id>.json.gz` on disk, indexed in the database; write-once files, objects before
  manifests: **the layout is E1b's contract**. D3's kept bytes are merged into it (adopted at start-up).
- **Full snapshots** weekly (Sunday 00:30, `snapshot-full`): every page under the AI REPOSITORY and the whole asset
  library, P3, giving way to agents, resumable, refused below `SNAPSHOT_MIN_FREE_GB` (**10 GB**). **Change snapshots** at
  the end of every bridge write's job, from its verify reads (they never download an image: the bridge's own uploads hand their bytes to the store, and any other image the store lacks is named by URL and taken by the next full snapshot). A **daily changed-pages pass** (`snapshot-daily`), off per
  project until the sandbox check confirms `updatedAt`. **Retention** (8 weekly, 30 days) and a collector
  (`snapshot-prune`); **verify** with findings and partial snapshots (`snapshot-verify`). Weekly schedules on the
  Maintenance Jobs page.
- **Three tools:** `list_snapshots` (free), `snapshot_diff`, `restore_snapshot` (**always a proposal**, at every scope:
  a page's documents, its sidebar, one document, a deleted page undeleted or recreated with its original or new ids, a
  deleted image back as a new asset with its references updated when the owner ticks it). The canon, lifecycle and
  decision-5 guards apply; what cannot be restored (`unsupported` blocks and inline icons no longer on the page) is listed.
  A sidebar restore covers the facts property, the link collections and every other key-value property, row by row.
- **The rehearsal:** a full snapshot of one project restored into a throwaway root of a sandbox project, with new ids,
  compared exactly (Markdown and blocks ignoring ids, sidebars, map features, timeline events, board shapes, image bytes),
  then deleted; sampled (about 50 pages covering every kind) or full with its estimate first; never into its source.
- **The Snapshots page:** the store against the disk (size, deduplication, free space, the next full snapshot's
  estimate), findings, runs, each page's history with diffs, Propose a restore, a deleted image, the rehearsal and its
  results, the snapshots, and the nightly database copies with their age. The Proposals page shows a restore's diff and
  what it cannot restore. The dashboard shows sizes in GB and TB.
- **The opt-in sandbox check** (`deploy/sandbox-test.sh --project test -- snapshots`): every piece type restored and read
  back exactly, undelete, recreate (does LegendKeeper take the original id?), `updatedAt` on (a) a block, (b) a sidebar
  row, (c) a map feature, (d) a timeline event, (e) the board, a sampled rehearsal; about 300 reads and 70 writes.
- **Fixed on the way:** the dashboard's page search in the snapshots matched documents' names, not pages'.
- **Costs** (mock): a full snapshot 2.24 reads a page; change snapshots 0 to 4 reads a write (`write_page` 1, `set_facts` 0);
  a full rehearsal about 4.3 writes and 2.2 reads a page.

## Unreleased: the owner's live checks of 12 November 2026: root moves on maps, the sandbox image folder, outsiders on archive and move to Working

Notes in [ADR 0040](adr/0040-map-feature-tools.md) (root moves), [ADR 0041](adr/0041-image-pipeline.md) (the image directory) and
[ADR 0037](adr/0037-whole-set-lifecycle-and-page-scoped-ids.md) (outsiders); no migration, no new decision. Nothing was run
against a live system (the owner's LegendKeeper bridge connector was not called, not even for reads): every test runs against
the mock, and the sandbox changes are written and dry-run against the mock, not run against LegendKeeper.

- **Moving a map feature to the top level now works.** `update_map_feature` with `folder: null` failed live with
  `VALIDATION_ERROR` (nothing written). The owner's probe on the real API: `updateFeature` with `parentId: null` is a 400
  (`parentId: "Expected string, received null"`: the schema's "(null = root)" is wrong, its `type: string` is enforced);
  `parentId: ""` with a rank succeeds and the feature reads back with `parentId: ""`; the bridge's base-62 midpoint ranks are
  accepted; a feature created at the top level reads back with no `parentId` at all. So **a move to the top level sends
  `parentId: ""`, never `null`**, and the bridge's own validation of `updateFeature` no longer lets `parentId` be null (a raw
  `lk_api_write` with null is refused locally, before it spends budget).
  - **One reading of a feature's parent** (`parentOf`, `src/maps/features.ts`): absent, `""` and `null` are the top level.
    Planning, siblings, the checks inside the lock, verify, `read_document`'s tree, the cascade, `featureFolder: null` and the
    journal summaries all use it. Asking for the top level of a feature already there sends nothing.
  - **The mock reproduces the real API**: a moved-to-top-level feature reads back with `parentId: ""`, one created there has no
    field, and `null` on `updateFeature` is refused with the same 400 and issue.
  - **Sandbox M6c** asserts `""` works (also with a midpoint rank between two siblings); a new **M6c-null** sends a raw
    `parentId: null` through the governor and records the refusal as **NOTED**, a fact about LegendKeeper and not a failure
    (the report has a new NOTED verdict and count; INCONCLUSIVE if LegendKeeper starts to accept it).
  - **Tests:** pure functions (`parentOf`, `holds`, `siblingsOf`, `findFeature`, `descendantsOf`, `verifyFeatures`,
    `buildUpdate` for the top level plain and with `after` / `before`, `buildCreate`, the registry's refusal of null), and
    through the tools: move to the top level plain and beside a named sibling, into a folder and back, verify reading `""` as the
    top level, siblings with `""` and with no field, a cascade, `read_document`, the dry run, and the mock refusing null.
- **The sandbox runtime no longer touches the app folder.** All five sandbox files failed in their first second with
  `EACCES: mkdir '/opt/lk-bridge/app/data/images/upload-tmp'`: `createSoakRuntime` passed the default tool settings
  (`images.dataDir: null`) and the runtime resolved "next to the database" from the config's `./data/bridge.db`, under the
  read-only app folder, not from the temporary database it was given. The live bridge was unaffected; CI did not notice because
  its working directory is writable (every test with default settings had been creating `./data/images/` there).
  - `createSoakRuntime` sets the image directory inside its own temporary directory.
  - **The runtime derives the default image directory from the database it was actually given** (`databaseFile`, from
    `PRAGMA database_list`), never from a working-directory-relative default. The live bridge's directory is the same.
  - **`upload-tmp/` and `kept-bytes/` are created lazily** (my call): by the first binary upload and the first kept file. A
    runtime that handles neither touches no folder at all; the start-up clean and the sweep treat a missing directory as empty.
  - **CI:** `test/tools/sandbox-runtime-readonly.test.ts` builds the sandbox runtime, and the real boot path with default
    settings, under Node's permission model with the app folder read-only, as the loader test does (it fails on the old code);
    `test/images/directory.test.ts` covers the derivation and the lazy creation.
- **Outsiders on `archive_page` and `move_to_working` with `subtree: true`.** C2d.1 listed same-subject Working pages outside a
  set only for `promote_page`; it was **not** present for the other two, so it is now: the same `outsiders` listing and flag in
  the dry run and the proposal. Archiving a Working character would have left its flat specialist pages Working, behind it. The
  advice depends on the set: move them in first (promote, archive of a Working set); a Working page cannot be moved into an
  Authoritative set, so archive each as well; after `move_to_working`, bring them in once the set is Working. `unarchive_page`
  lists none. Tests in `test/lifecycle/working-sets.test.ts`.
- **The Staging page follows agents' uploads** (owner's addendum, 12 November 2026). The page reloaded only after the owner's
  own actions in that tab (there was no stream event for staging, and it neither polled nor listened). The image service now
  sends a **`staging` event** on the engine's bus, which the dashboard's stream relays, from its own store whenever a staged
  upload is created, finishes converting or verifying (`uploaded`), is placed, discarded or fails: whatever the route (an MCP
  tool, `upload_image` with `stage: true` or any upload at `propose`, a proposal's approval, a job ending, the binary
  endpoint, the dashboard), not from the dashboard's routes. The data is `{ projectId, stagedId, change, name, state, source,
staged, old }` (the counts after the change, for the old-images report and any badge; there is no navigation count yet).
  The service now also follows a placement proposal itself: on the proposal's own events, and when any job ends, it settles
  open placements, so an approval is announced when it happens and not when someone next reads the list (a proposal approved
  with nobody looking left the record stale until then). The page listens (`useProjectReloadOn`), ignores other projects'
  events and reloads once for a burst; `staging` is in the UI's event list. Tests: `test/images/staging-events.test.ts` (an
  MCP stage, a propose-scope stage, an approval's placement, a rejected proposal, a failed upload, a discard: each on the
  engine's bus and in the real `/api/admin/stream` frames) and `test/ui/staging.test.tsx` (the list gains, loses and recounts
  without a reload; another project's event is ignored; a burst is one reload).
- **A subfolder for character and page destinations** (owner's addendum 2, 12 November 2026). Placing a staged image in, say,
  a character's Wardrobe folder was awkward: the Place form had no subfolder. It now has a **Subfolder** field for a character
  and for a page (not for a folder path, which already says where), written like the folder chain, `Wardrobe` or
  `Wardrobe / Qipao`. The bridge splits it on `/`, trims each part and refuses an empty part, `.` and `..` with a message that
  shows how to write it (`INVALID_SUBFOLDER`, one parser, `parseSubfolders`, used by every route), and passes the result as the
  existing `subfolders` list, so the folder rules are untouched (reuse, create in order, a non-folder of the same name is
  `ASSET_NAME_CONFLICT`). **Preview:** as the owner types, the form asks `POST /api/admin/staging/preview` (a dry run of the same
  planner, nothing written) and shows `Characters / Beastkin / Qishen / Mehrana al-Khalid / Wardrobe / Qipao (2 new folders)`,
  each new folder marked, or the reason it would be refused. **`upload_image`** (and so a staged image's intended destination)
  also takes `subfolders` as one path string as well as a list. The dashboard's upload box has no destination options (an
  upload is staged in the staging folder and placed afterwards), so there was nothing to add there. Tests:
  `test/images/subfolders.test.ts` (the parser, one and two levels, existing and missing folders, a non-folder conflict, bad
  paths, the string form in the MCP tool, for_page, the preview and placing), and `test/ui/staging.test.tsx` (the field, the
  preview with new folders marked and counted, the refusal shown, the body sent). Docs: dashboard, tools, bridge guide.
- **Docs:** ADR 0040 (the probe results and a corrected decision 9), ADR 0041 (the image directory), ADR 0037 (outsiders),
  `docs/tools.md`, the bridge guide, the runbook (the image directory is created on first use), `test/sandbox/README.md` and
  PLAN-v2.

## Unreleased: v2 C2d.1, Working sets built one page at a time, and moves within a lifecycle area (12 November 2026)

Notes in [ADR 0035](adr/0035-page-lifecycle.md) and [ADR 0037](adr/0037-whole-set-lifecycle-and-page-scoped-ids.md); no
migration, no new decision. Nothing was run against a live system: every test runs against the mock LegendKeeper. It
answers the owner's live test of 12 November: a Working character with a Core and two specialist pages could not be built
up one page at a time, so the set promotion covered only the index and the Core.

- **Single Working creates follow the batch rule.** `create_resource` and `create_bare_resource` with
  `status: "working"` take a `parent` that is `[INDEX] Working` (the default, unchanged) or an `[INDEX]` page inside a
  Working set (a character's own index, or any index within a Working set kept together), and place the page
  alphabetically among that index's children. Any other parent, including a `[BWRK]` page, a normal-tree index and
  anything in the Archived area, is `WORKING_PARENT`, naming the allowed ones (`allowedParents`). `create_many_resources`
  now uses the same rule (it allowed only a character index directly under Working). To build a Working character:
  `create_character` (Working), then `create_resource` (Working) with `parent` = the character's index.
- **Moves within a lifecycle area are ordinary moves** (owner, 12 November). `move_resource` of a `[BWRK]` page (or a
  Working set's `[INDEX]`, with its pages) between `[INDEX] Working` and an `[INDEX]` inside a Working set, and of a
  `[BARC]` page or an archived set's `[INDEX]` with its pages between `[INDEX] Archived` and an `[INDEX]` inside an
  archived set, and back: no lifecycle change, no canonical approval, prefix, Status and tags never change. The lifecycle
  guard is unchanged and still refuses a move into or out of either area and between the two. A move writes no record, so
  each page's record keeps its original previous place and `unarchive_page` (single or `subtree`) still returns it there;
  a Working page or set now goes back to the Working-set index it came from when that still exists, else to
  `[INDEX] Working`.
- **The set promotion lists outsiders.** The plan and dry run of `promote_page` with `subtree: true` list under
  `outsiders` the `[BWRK]` pages flat directly under `[INDEX] Working` that share the set's subject (`subjectOf`), with a
  `suggestion` to bring each in with `move_resource` first and a flag in the proposal, so the owner does not approve a
  partial promotion by accident. Nothing is moved for the agent.
- **Guidance.** The bridge guide, `docs/tools.md` and the `create_resource`, `create_bare_resource`,
  `create_many_resources`, `create_character`, `move_resource` and `unarchive_page` descriptions explain how to build a
  Working character and what a move within an area is. PLAN-v2 gains a C2d.1 row.
- **Unchanged:** the status-tag, canon and decision-5 guards, the lifecycle marker and record, and `create_index` (no
  index under a lifecycle index).
- **Tests (mock):** `test/lifecycle/working-sets.test.ts`, 13 tests: single Working creates under a Working character
  index, a nested Working set index and `[INDEX] Working`, alphabetical, refused under a `[BWRK]` page, a normal-tree
  index, `[INDEX] Archived` and an archived set; moves within each area with no approval (a page, and a set's index with
  its pages), refused into, out of and between the areas, and `unarchive_page` restoring from the record after a move
  within the archive (a page and a set); the dry run's outsiders, then a promotion that covers them once moved in; and
  the owner's scenario end to end (a Working character, two specialist pages one at a time, one approval, all four pages
  under the race index as `[BSRC]`).

## Unreleased: v2 D2, the map tools, map images and pixel coordinates (12 November 2026)

[ADR 0040](adr/0040-map-feature-tools.md). No migration. Nothing was run against a live system (the owner's LegendKeeper
bridge connector was not called, not even for reads): every test runs against the mock, and the sandbox test is written and
dry-run against the mock, not run against LegendKeeper.

- **`create_map_feature`, `update_map_feature`, `delete_map_feature` (W).** A pin, label, region, path or folder on a map
  document of a page inside the AI REPOSITORY, identified by `page` plus `document` (optional when the page has one map; a
  blank document, a page, a timeline or a board is refused with the tool to use). One job (one proposal at `propose`), with
  `dryRun`, `operation_id`, verify and the journal. 53 → 56 bridge tools.
  - **Coordinates:** `latlng` or `pixel`, never both; `points` / `polygons` for regions and paths. Pixels count from the
    image's top-left corner and are converted with the map's **live image, read inside the job**, by the schema's own formula
    (checked against the SDK's `pixelToPos` / `posToPixel`, the schema's text and the app's frame `[-y/2^z, x/2^z]` as a
    property test at 10,000 runs over random sizes, and again over random bounds); refused if the image changed since the
    pixels were chosen. Pixels are refused on a legacy tiled map and on a map with no image (naming `latlng`); outside the
    image or the bounds is refused unless `allowOutside: true`.
  - **The compare-and-swap inside the lock.** LegendKeeper does not version features, so `bridge.expect` gains a `map` check
    (a map checker, registered by name, run on the map read again inside the lock) that judges the plan's resolved request
    (the feature's hash, the folder, the sibling, the frame) and works out the body to send from the map as it is then;
    `bridge.verify` gains `mapChecked`. A feature edited, a folder or sibling gone, an image replaced, or a feature added
    under a folder being deleted since the plan is a conflict with nothing sent (a proposal ends `conflicted`).
  - **Order, folders, links, styles.** At the end of the parent by default, or `after` / `before` a named sibling; the rank is
    fractional indexing between the real neighbours (reference vectors and a property test); never alphabetical. Folders by name
    or id (several of one name refused with their paths); `folder: null` moves to the top level (assumed from the spec's
    "null = root"; the registry's validation lets `parentId` be null for `updateFeature`; to verify). `link` is a page by name
    or id, optionally a document (an ambiguous name refused with each candidate and its role, checked live, `link: null` clears);
    `style` checked against the schema's enums and formats, and refused on a type it does not apply to.
  - **Delete.** `confirm: true`. LegendKeeper leaves a folder's features when it deletes the folder, so a folder that holds
    features needs `cascade: true`: the features are deleted deepest first, then the folder, as one job; the answer lists
    everything removed, and the journal keeps every removed feature in full (each delete's own entry, and the folder's entry
    holds all that went with it, `StepOptions.journalPreImageWith`, the lane-delete lesson). A stopped cascade is resumed by
    asking again, never replayed. No record table (one document, atomic writes), so no migration.
  - **Canon:** feature edits are ordinary edits, on an Authoritative page too (ADR 0036 decision 6, option (a); tested);
    deleting the whole map document stays canonical.
- **`update_document` sets a map's image.** `mapImage` is a library asset by id or name (a name matching several is refused
  with each candidate and its folder); a **blank document becomes a map** when given one (still refused without); a
  replacement with a different pixel size **needs `confirm: true` when the map has features** (owner decision, 12 November
  2026): without it the call is refused and nothing is written (`CONFIRMATION_REQUIRED`, how many features will sit over
  different pixels and the old and new dimensions); with it the call goes ahead and the warning
  (`FEATURES_OVER_DIFFERENT_PIXELS`) stays in the result. The same size, or a map with no features, needs none. Under
  `propose` scope the proposal shows the count and approving it is the confirmation. It moves nothing; a legacy map replaced
  warns too. Verified (`maps.image`).
- **`read_document` on a map** now costs 2 reads (the document's settings carry the image) and adds the map's `width`,
  `height` and `bounds` to the header and each position in pixels beside its lat/lng (a region's or path's points too; long
  lists summarised unless `detail: "full"`); a legacy tiled map and a map with no image say so. The JSON form is unchanged.
- **Measured against the mock:** `create_map_feature` and `update_map_feature` 5 reads and 1 write; `delete_map_feature` of one
  feature 6 and 1, a cascade of 6 features 11 and 6; setting an image 7 and 1; a map read 2 reads.
- **Tests:** 127 map tests (unit, create, update, delete, propose and conflicts, canon, image, read, and the sandbox script's dry
  run) on a mock map world (a 2048×1024 map, a legacy tiled map, a blank document, folders, every type, linked and unlinked
  features, names that occur twice). The existing `read_document` map test moved from 1 read to 2.
- **Merged `main` (D3) and the sandbox wait helper.** Every write of `test/sandbox/maps.ts`, its clean-up included, now goes
  through D3's `test/sandbox/wait.ts` (`runSettled`, `waitForJob`), as the smoke, assumptions and images scripts do, so a write
  parked for budget (`waiting_budget`) or queued is waited for and never sent again. The dry run was extended: with three
  writes really held for budget on the mock (a map job's `createFeature`, a document write and the clean-up's page delete,
  each throttled for 31 s) it waits for all three, sends none twice and leaves nothing behind. D3 keeps an asset's bytes
  before any `deleteAsset`, so the dry run stands in for that download, and the clean-up now believes "already gone" only
  after a read says so (a failure that merely sounds like it no longer counts as cleaned). Tool counts: 56 → 58 bridge tools
  with D3's two (147 with the per-operation tools).
- **Sandbox (written, dry-run, not run).** `deploy/sandbox-test.sh --project test -- maps`: a throwaway page and map, two
  generated PNGs, a feature of every type by pixel position, links, a folder with a nested pin, a move, a cascade delete, an
  image replacement; PASS / FAIL / INCONCLUSIVE per check; cleans up everything (a 404 counts as cleaned). See
  test/sandbox/README.md.
- **Docs:** ADR 0040, docs/tools.md, the bridge guide (maps: pixels against lat/lng, links, folders, legacy maps), the
  Markdown guide (how maps read), docs/policy.md, test/sandbox/README.md, PLAN-v2's D2 row and notes.

## Unreleased: v2 D3, the image pipeline (12 November 2026)

[ADR 0041](adr/0041-image-pipeline.md) (with the threat review of the new endpoint). Migration 1950. Nothing was run
against a live system: every test runs against the mock LegendKeeper, and the sandbox test is written, not run.

- **`upload_image`** (W): exactly one source: `data_base64`, `url`, `upload_id` (the binary endpoint) or `staged_id`.
  The image is converted with **sharp 0.35.5** (pinned; a prebuilt binary, no compiler): WebP at quality 90, dimensions
  kept, the EXIF orientation applied, metadata dropped, transparency and every animation frame kept; a WebP is stored
  byte for byte. The type comes from the file's first bytes only. Bytes, pixels (`IMAGE_MAX_PIXELS`, 100 MP, all frames
  together) and frames (`IMAGE_MAX_FRAMES`) are capped from the header; truncated files and decompression bombs are
  refused with precise codes; one conversion at a time with a time limit.
- **One job per upload**: missing folders, the upload, then a **verification** that downloads the stored file
  (anonymously, governed and guarded, from `LK_ASSET_HOSTS`) and compares its SHA-256 (`storedBytesVerified`).
- **Deduplication** per project by the original's SHA-256 (`deduplicated: true`; `deduplicate: false` needs a new
  `operation_id`). Every upload records the original's and the WebP's hashes and sizes, dimensions, frames, alpha,
  orientation and the conversion mode.
- **Destinations** by the old bridge's rules: `folder` (id or path), `for_character` (name and race as in
  `create_character`; the taxonomy's asset folder names; an existing character folder reused wherever it is),
  `for_page`, `subfolders`; missing folders created in order, never moved; conflicts and ambiguities refused.
- **`prepare_image_upload`** (W) and the public **`POST /uploads/<upload_id>`**: a 256-bit, single-use, 5-minute
  capability bound to the file's hash, length and type, the project and the connection, sent in a header; streamed to a
  private temporary file; one generic refusal; rate limits per connection and per address; ready-made Python and curl
  scripts.
- **Staging**: `stage: true` uploads, verifies and hides an image in the project's staging folder (`imageStagingFolder`,
  default `LK-Bridge staging`); `staged_id` places it (move, unhide, rename, read back). **At scope `propose` uploads
  are staged** and the placement is the proposal (no bytes in it): the one, narrow change to chunk 8's rule.
- **The dashboard's Staging page**: upload (choose or drag), list with thumbnails, place, discard, old ones reported,
  allow a delete without bytes (re-authenticated). The CSP allows images from `assets.legendkeeper.com`.
- **Asset deletes keep their bytes** on every route (the CR-2026-11 open item): downloaded and stored
  content-addressed before `deleteAsset` is sent, referenced from the journal's pre-image; a folder's children listed
  and kept; refused (`ASSET_BYTES_NOT_KEPT`) unless the owner allows it; kept 90 days (`ASSET_BYTES_RETENTION_DAYS`).
- **Reading**: `list_assets` and `browse_asset_tree` show `bridgeUpload` (original format, dimensions, frames,
  `storedBytesVerified`, staged).
- **Engine**: `StepOptions.bindFrom` (an id an earlier step created, bound before sending; kept by proposals), the
  `upload_image` job kind's folders, verify and hide steps, a `bridge.verify` `asset` target, and the delete keeper hook.
- **Deploy**: the unit's memory ceiling is raised to `MemoryHigh=1400M` / `MemoryMax=1536M` (a conversion at the pixel
  limit peaks at about 0.5 GiB of native memory); twelve new optional settings (env.template, "Images"). No Caddy change.
- **Sandbox (the owner's run of 12 November 2026)**: the sandbox files run one after another (`fileParallelism:
false`); `smoke.ts`, `assumptions.ts` and the new `images.ts` wait for parked or queued writes, the clean-up's too
  (`test/sandbox/wait.ts`), checked against the mock with a write parked for budget. New: `images.test.ts`
  (`deploy/sandbox-test.sh --project test -- images`).
- Tools: 54 visible to a `write` or `propose` profile with the low-level tools hidden (was 52).

## Unreleased: v2 D1.1, two date styles, timeline repair from the table, and versions from the ETag (11 November 2026)

[ADR 0039](adr/0039-date-styles-timeline-repair-and-etag-versions.md). No migration. Nothing was run against a live
system: every test runs against the mock LegendKeeper, and the sandbox tests are written, not run. It answers the
owner's full sandbox run of 11 November 2026 (smoke passed; assumptions 27 of 28, B12 failed; chronology 243 failures,
242 of them one formatting difference and one real finding of data drift on the test world).

- **Two date styles.** LegendKeeper writes a year with no thousands separator on events (`Kumikas 1st, AA 1988119`);
  the tables write one (`AA 1,988,119`). The engine used the table style for both. `CalendarEngine.format` is now
  LegendKeeper's style only (`formatTable` and the parser's `render` with a style are the table's); `ParsedDate` carries
  `formatted` (LegendKeeper's) and `text` / `tableFormatted` (the table's); `calendar_date` returns both and reads
  either. Table writes use the table style, every comparison with an event's text LegendKeeper's. Engine tests
  re-pinned: the oracle, new fixtures for years over 1,000 in both styles (the Archon, First and Second Ages), and
  property tests that round-trip both styles (10,000 runs per calendar and style). The chronology check compares
  minutes, never text, so it never reported the 242; a regression test covers years over 1,000 in both styles. The
  sandbox chronology test now compares event text in LegendKeeper's style.
- **`sync_timeline_event` (W), the repair of timeline drift with the table as the authority.** Creates a table row's
  missing event (minutes, `detail`, `uri` to the age's table), or corrects the paired event's minutes, `detail`, shape
  and `uri`; never touches the table or the Main count, never renames an event. `nothing_to_do` for a correct event; an
  ambiguous pairing is refused with the candidates. One job (or one proposal under `propose`) holding the age's table
  and timeline, with `dryRun`, `operation_id`, the compare-and-swap inside the lock (including a new **row assertion**:
  the row must still be as planned), verify, the journal and resume. 52 → 53 bridge tools.
- **The chronology check** pairs rows and events in four passes (links; date and name; date alone; the same event with a
  different date) and reports a row and an event that disagree about the date as their own finding kind,
  **`date_mismatch`**; a wording difference alone is no finding. A linked pair that disagrees about its date is drift,
  not a pair. `CHRONOLOGY_DRIFT` now points at `sync_timeline_event`.
- **Dashboard: "Propose a fix"** on each `row_without_event` and `date_mismatch` finding: ONE `sync_timeline_event`
  proposal (`POST /chronology/propose-fix`, `BatchSubmit.forceProposal`, bridge code only), approved as normal on the
  Proposals page; audited `chronology.propose_fix`.
- **Versions from the `ETag` (B12).** The governor captures a response's `ETag` (unquoted); for a write LegendKeeper
  versions, a step keeps it beside its result, and the next chained If-Match takes the body's version, else the ETag
  (row writes and deletes, B13 and D25), so a chained row write needs no read of its own; with neither, the bridge
  still re-reads. Behind the per-project setting **`useEtagVersions`** (default on) until the owner's next sandbox run
  confirms it. Measured against the mock: `set_facts` changing two facts 4 reads (6 without), a four-write call 6
  reads (10 without); `archive_page` 4 reads fewer, `unarchive_page` 3, `promote_page` 2, `move_to_working` none.
- **Sandbox (written, not run).** **B12** now asserts, for a row create, update and delete, that the ETag equals the
  version the next `listPropertyRows` gives AND that LegendKeeper accepts it as If-Match; PASS only if both hold, and it
  says plainly which half did not and that `useEtagVersions` should be switched off. The chronology test reports
  table and timeline drift under its own heading, apart from the engine's failures.
- **For the owner after deploying:** run the sandbox again (`sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh
--project test`); then "Run the check now" on the Chronology page, "Propose a fix" on each finding and approve;
  then run the check again: no findings. ChatGPT: refresh the tool list (Plugins page).

## Unreleased: v2 D1, the calendar engine, chronology sync and the timeline tools (11 November 2026)

[ADR 0038](adr/0038-calendar-engine-and-chronology-sync.md). Migration **1800** (chronology calendars, records, links
and checks; after C2d's 1750). Nothing was run against a live system: every test runs against the mock
LegendKeeper; the owner runs the read-only sandbox check on the server.

- **The calendar engine** (`src/calendar`), built from a LegendKeeper calendar definition alone: months every N years,
  leap-day rules, year 0 or none, the negative era counting down, `none` / `year` / `calendar` era resets and the
  format templates. It matches LegendKeeper on all 330 oracle events (start, end, detail, shape, formatted text, parsed
  date), round-trips 10,000 random dates per calendar in every form and era, and refuses unknown months and eras,
  impossible days, dates outside their era and reversed ranges precisely. All the owner's date forms are accepted.
- **New tools.** `calendar_date` (R; free while the calendar is cached), `create_timeline_event`,
  `update_timeline_event`, `delete_timeline_event` and `create_timeline_lane` (W). A chronology event's table row, its
  timeline event and its age's Main count change together in one job (one proposal under `propose`), with `dryRun`,
  `operation_id`, the documents' locks held in sorted order, the row's place and the new count decided inside the lock,
  block-level writes (an inline icon elsewhere on the page is untouched), verify, journal pre-images, and resume (never
  replay) after a part-way stop. 47 → 52 bridge tools (51 for a write profile with the low-level tools hidden).
- **Chronology settings** found by naming convention and confirmed by the owner on the new **Chronology** dashboard page
  (with how the tables write dates and KCY values, learned from the rows); audited `project.set_chronology`. Until
  confirmed, the timeline tools refuse.
- **The `chronology-check` maintenance job** (weekly, P3) and "Run the check now": findings only (rows without events,
  events without rows, rows out of order, wrong KCY values, count mismatches, wrong event links), never repairs.
- **Engine** (bridge code only): `BatchSubmit.holdDocuments` (several job-level document locks, sorted, with or without
  a page lock); `bridge.expect` checks of a whole document by a registered checker, of an event and of a lane;
  `bridge.verify` targets `checked` (with `inputFrom`), `event` and `lane`; `StepOptions.bindBody` (a write's body
  worked out by the check inside the lock) and `judgedInLock` (a proposal captures no version for such a write);
  `bridge.record` steps name their store (`lifecycle`, `chronology`). **A lane's delete now keeps its events in the
  journal pre-image, on every route** (the CR-2026-11 note).
- **Owner decision 6 of ADR 0036 recorded (option (a)):** timeline events, lanes, map features and board shapes on an
  Authoritative page are ordinary edits, not canon; only deleting a whole map, timeline or board document of one is.
- **Sandbox.** `test/sandbox/chronology.test.ts` (read-only): every row, event and age of the real chronology against
  the engine. `deploy/sandbox-test.sh --project test -- chronology` runs only the chronology check (anything after
  `--` is passed to vitest as a filter), so nothing that writes runs with it.
- **For agents:** see the bridge guide's new "Dates and the chronology". ChatGPT: refresh the tool list (Plugins page).

## Unreleased: C2d, whole-set lifecycle, the owner's CR decisions, and the sandbox run's findings (11 November 2026)

Session C2d ([ADR 0037](adr/0037-whole-set-lifecycle-and-page-scoped-ids.md);
[ADR 0036](adr/0036-cr-2026-11-owner-decisions.md) decisions 1 to 5 and 7 accepted). **Migration 1750** (deploy
normally; it adds the set record table, links page records to it, and adds the status-tags canon rule to projects that
store their own rules). Refresh both assistants' tool lists after deploying (ChatGPT: Plugins, the bridge, Refresh).
Nothing was run against a live system; every test runs against the mock.

- **Whole sets (owner, 11 November).** `archive_page`, `unarchive_page`, `move_to_working` and `promote_page` take
  `subtree: true`: a page and every page beneath it (a character's index, Core and specialist pages) change together as
  ONE canonical proposal listing every page's plan and a set summary. The set stays together (its root moves as a
  group, alphabetically; nothing beneath it moves); content pages get the single-page treatment by their own previous
  state; an index keeps `[INDEX]`, gets no Status, changes its status tag and gets a short note on archiving (a new
  lifecycle setting, "Note on an index archived with its set": **the default wording is a proposal for the owner to
  confirm**). At most 100 pages; a mixed, inconsistent or unclassified set is refused, listing pages; the dry run shows
  the page count and the estimated reads and writes. One job holds every page's lock; a part-way stop leaves an
  incomplete set record and calling the same tool again resumes. Related pages are listed for every page, without the
  set's own links. The dashboard shows a set proposal page by page, and the Archive and lifecycle page marks each page's
  record with its set.
- **An approval covers only the pages it listed** (decision 5). A cascade delete's pages, a template copy's children
  and a whole set are listed when the proposal is captured and again at approval and inside the lock: a page added,
  gone or moved since makes the proposal `conflicted`, nothing written, whatever tool made it. A cascade over 500 pages
  is refused at capture.
- **The status tags are guarded** (decision 7, a per-project canon rule `status-tags`, on by default). `CANON`,
  `Working` and `Archived` (any case; look-alikes caught) change only through the lifecycle tools and creates by their
  status; `update_resource`, `updateResource` on every route and create bodies that add one are refused, naming the
  tool. **Behaviour change:** an agent can no longer remove `CANON` from a page with `update_resource`, and
  `lk_api_write createResource` with a `CANON` tag is refused (the same create without the tag is still a canonical
  proposal, decision 1). Other tags are free.
- **Signing in again for the canon rules and the lifecycle settings** (decision 4): saving either needs the dashboard's
  re-authentication within the last 5 minutes, as keys do; the dashboard asks for it.
- **Ids below a page are keyed by the page** (the sandbox run's A1: LegendKeeper reuses a template's property, row and
  item ids in every copy). `factsVersion` is now `fv2_…` and unique to its page (a version read before the upgrade is a
  conflict once: read the page again); the copy check's id map and the check's versions are kept per page; the journal's
  `targetId` matches a row, property or block id only with its `resourceId`; the dashboard and proposal summaries name a
  row with its page. The test mocks now reuse ids too.
- **Row values are planned as LegendKeeper stores them** (the sandbox run's B16): every leading and trailing line break
  is trimmed before planning (`set_facts` plain and Markdown values, identity facts, a new page's Status, lifecycle
  facts) and in every comparison, so a value sent with a trailing new line verifies true and causes no later conflict; a
  value of only line breaks clears the row.
- **The sandbox harness (the owner's first server run).** `npm run test:sandbox` loads its config with
  `--configLoader runner` and the sandbox config switches off Vitest's file caches, so it runs as `lkbridge` without
  writing to `node_modules` (no workaround needed); a CI test runs it under Node's permission model with every write
  outside a temporary directory refused. The sandbox runtimes keep no secrets, so the four `SECRETS_MASTER_KEY` warnings
  are gone (the key still never enters the environment). The assumptions check: A1 reports reused ids as a note, B12
  makes its own create and update, B16 expects the trimmed form (and says if only one break is trimmed), and the
  clean-up counts a 404 or "already deleted" page as cleaned. The soak, spike and round-trip scripts use no TypeScript
  config (tsx caches in the system's temporary directory), so they needed no change.
- Tests: about 100 new, among them two copies of one template written at once, trailing breaks, re-authentication,
  decision 5 on a cascade and on a set (at approval and inside the lock), the status tags through every route, and for
  each set operation a 4-page character set with a nested index, the layout, the index treatment, each page's variant,
  the refusals, related pages, and a fault after every write followed by a resume (52 fault-and-resume cycles).

## Unreleased: CR-2026-11, the mid-point review of the write layer (11 November 2026)

An independent review of C1, C2a, C2b, C2c, the connections and bulk-canon hotfixes and the engine beneath them, before
phase D builds on them ([docs/reviews/CR-2026-11.md](reviews/CR-2026-11.md); owner decisions in
[ADR 0036](adr/0036-cr-2026-11-owner-decisions.md), proposed). 18 findings (8 critical, 6 high, 3 medium, 1 low), all
fixed, each with a test that fails on the old code. No migration; deploy normally. Nothing was run against a live
system.

- **The canon and lifecycle guards close every side route the review found.** A caller's `If-Match` no longer skips
  the check inside the lock; an `onError: "continue"` batch is judged on the page as it is as well as on its
  simulation; cascade deletes list and read their pages live, at entry and again in the lock; a template copied with
  its children is judged page by page; a page mention in Status is a protected change (refused by the lifecycle guard);
  look-alike keys, values and prefixes (fullwidth, zero-width, soft hyphen, Cyrillic, `[barc]`, a missing space) are
  read as what they look like; moves are judged from the page's parent as LegendKeeper holds it; a template copy without
  a name or id is fully judged; `[INDEX] Working` and `[INDEX] Archived` cannot be renamed, moved, deleted or imitated
  through the bridge. (CR-08 to CR-15, CR-17.)
- **Behaviour change for agents:** a page created or renamed `[BSRC] …` through `lk_api_write`, `lk_api_batch` or
  `lk_op_*` is now a canonical proposal at every scope, as an Authoritative create through `create_resource` already
  was (CR-16; ADR 0036 asks the owner to confirm). A Status written as a page mention is refused: write it as plain
  text. `bridge_job_cancel` refuses a job the owner approved (`OWNER_APPROVED_JOB`, CR-19).
- **Data.** `deleteProperty`, `updateProperty` (with `children`) and their infobox equivalents are guarded against
  dropping `unsupported` content, as page and block writes are (CR-02); `deleteProperty`, `deleteEvent`,
  `deleteFeature`, `deleteLane` and `deleteAsset` keep a pre-image in the journal, since LegendKeeper cannot restore
  them (CR-01; a lane's events and an asset's bytes stay open for D1, D3 and E1). How to restore from each kind of
  journal entry is in the review, section 4.
- **The engine.** A job that holds its page's lock checks the page again when it takes the lock back after a hold,
  budget wait, pause or restart, if nothing was sent yet, so an edit made meanwhile is never overwritten (CR-06); the
  scheduler walks the whole queue, so held writes never hide a job that can run (CR-04).
- **Answers.** A write whose outcome is unknown is reported as `OUTCOME_UNKNOWN` with `uncertain`, never as "not
  written" (CR-07); a lifecycle, set_facts or resource proposal stopped by its own check after approval, with nothing
  written, ends `conflicted`, not `failed` (CR-05).
- **Cost.** Every lifecycle job reads 4 times less (`archive_page` and `unarchive_page` 19 → 15, `move_to_working` and
  `promote_page` 15 → 11): the guards use the approval's re-read, and the tree re-reads the page once (CR-03). A
  cascade delete of N pages now reads about 4N times (the price of CR-09).
- **Sandbox (opt-in, for the owner):** `test/sandbox/assumptions.ts` checks on the real API the 28 assumptions the
  write layer had only checked against the mock (`npm run test:sandbox -- assumptions`; what it creates, cleans up and
  costs is in [test/sandbox/README.md](../test/sandbox/README.md)); its dry run against the mock is
  `test/tools/assumptions-dryrun.test.ts`.
- Docs: [policy.md](policy.md) (both guards), [tools.md](tools.md) (costs, `bridge_job_cancel`, `OUTCOME_UNKNOWN`),
  [bridge-guide.md](bridge-guide.md) (the two new codes), ADR 0035 (costs and an amendment), [PLAN-v2](PLAN-v2.md) (CR's
  results).
- Tests: `test/lifecycle/cr-*.test.ts`, `test/facts/cr-*.test.ts`, `test/jobs/cr-held-backlog.test.ts`,
  `test/admin/cr-proposal-routes.test.ts`, `test/tools/assumptions-dryrun.test.ts`; `test/lifecycle/costs.test.ts`
  updated.

## Unreleased: bulk "Accept selected as canon" (11 November 2026)

The owner asked for a bulk version of "Approve and accept as canon" ([ADR 0032](adr/0032-set-facts-and-canon.md), the
note on bulk; [policy.md](policy.md#protected-canonical-facts-v2-c2a); [dashboard.md](dashboard.md#proposals-the-bulk-actions-11-november-2026)).
All four lifecycle tools, Authoritative creates and the two delete rules always produce canonical proposals, which had to
be accepted one at a time. No migration; deploy normally. Rebuild the UI (`npm run build`) as usual.

- **`POST /api/admin/proposals/bulk` takes `action: "approve-as-canon"`**, with `confirm: true` (without it: `400`), at
  most 100 ids, owner only (session, CSRF and same-site checks as on every admin route). It is `approveAsCanon` for each
  id, one at a time and in order, exactly like the bulk Approve: each approval re-reads its targets, an earlier one may
  change a later one's, and a target changed after capture ends _conflicted_, not executed. Each accepted proposal has
  its own `proposal.approve_as_canon` audit row with `canonicalApprovedBy` and `bulk: true`.
- **The two kinds of approval stay distinct.** An ordinary proposal in the canon action is refused ("ordinary proposal;
  use Approve", `NOT_CANONICAL`) and left pending. A canonical proposal in the ordinary bulk Approve is still refused and
  now reported as `skipped: true` rather than as a failure.
- **The bulk bar on the Proposals page**: "Approve selected (N)" counts only ordinary proposals and says when it skipped
  canonical ones; "Accept selected as canon (M)" appears when the selection holds canonical proposals and opens a
  confirmation listing each (page-level summary line, canonical reasons, related-pages count for lifecycle proposals)
  with an "I accept these M changes as canon" box that must be ticked before the button enables. It sends the ids it
  showed, so nothing ticked afterwards is accepted, and a proposal decided elsewhere meanwhile is left out. Results
  appear per proposal: done, conflicted, skipped, or refused with the reason. The confirmation dialog gained an optional
  acknowledgement box for this.
- **Bulk reject on canonical proposals** works (rejecting needs no canon decision); now covered by a test.
- Tests: `test/lifecycle/bulk-canon.test.ts` (three canonical kinds in one bulk, one conflicted after capture, ordinary ids
  refused, plain bulk approve skipping canonical ones, bulk reject, owner only), the route's input checks in
  `test/admin/actions.test.ts`, and the confirmation in `test/ui/canon.test.tsx`.
- **Plan** ([PLAN-v2](PLAN-v2.md)): owner decisions of 11 November recorded: subtree archiving is wanted (new session
  C2d, "Subtree lifecycle", after CR, Opus 5.5 · high, can run alongside D1); related pages stay listed only by
  `archive_page` and `move_to_working`; no legacy lifecycle-inconsistent pages exist on Arkona, so no "adopt" tool is
  needed.

## Unreleased: v2 C2c, the page lifecycle (10 November 2026)

The page lifecycle as the owner decided it on 10 November 2026: Authoritative (`[BSRC]`), Working (`[BWRK]`) and
Archived (`[BARC]`) pages, four tools to move a page between them, a guard that refuses every other route, and the
related pages of a page leaving canon ([ADR 0035](adr/0035-page-lifecycle.md); the tools in
[tools.md](tools.md#the-page-lifecycle-v2-c2c); the guard and rules in [policy.md](policy.md); the agent guide's "The
page lifecycle" in [bridge-guide.md](bridge-guide.md); the link sweep in [maintenance.md](maintenance.md)). Migration 1600. Deploy normally; `--update-self` is not needed. Then, **before anything else, confirm each project's two indexes**
on the dashboard (Projects page, Lifecycle: **Confirm these indexes**): until then the lifecycle tools and Working
creates refuse. ChatGPT: refresh the bridge's tools (Plugins, the bridge, Refresh); claude.ai: disconnect and
reconnect the connector to see the new tools.

- **Behaviour change: new pages are Working by default.** `create_resource`, `create_bare_resource`,
  `create_many_resources` (per item) and `create_character` take `status: "working" | "authoritative"`, default
  `working`. A page created without a status is now `[BWRK] {name}` directly under `[INDEX] Working` (alphabetical),
  with Status `Working` and the `Working` tag, where C2b made a `[BSRC]` page under the given parent. `authoritative`
  makes the `[BSRC]` page in its normal place with Status `Authoritative` and the `CANON` tag, always as a canonical
  proposal. Working characters: a Core under its own `[INDEX] {name}` under Working, a compact page directly under
  Working; the race is still validated. `create_index` takes no status, gives an index no Status any more (C2b gave it
  `Working`), and is refused under the lifecycle indexes. The canon section's `agentDefaultStatus` ("Status of pages
  agents create") is superseded by the lifecycle settings and gone from the dashboard (the API still accepts it).
- **Four tools** (`access: write`, always the owner's canonical approval at every scope): `archive_page` (to
  `[INDEX] Archived` as `[BARC]`, with a dated note at the top of the page, Status `Archived`, Continuity Type
  `NON-CURRENT`, the Scope and Temporal Scope texts, Last Major Revision, `Archived` tag), `unarchive_page` (back from
  the lifecycle record: place, prefix, facts, tag; the note removed only if unchanged), `move_to_working` (an
  Authoritative page back to Working; its place remembered) and `promote_page` (a Working page to Authoritative under a
  destination, the remembered place suggested; a Working character's index goes with its Core). The proposal shows the
  whole plan; `dryRun` shows it without proposing; every check runs again at execution; a change that stopped part-way
  is resumed by calling the same tool again (only what is left, never replayed).
- **New kinds everywhere:** `bwrk` and `barc` in the tree, `browse_repository_tree`, `search` (`kind:bwrk`,
  `kind:barc`), `get_resource` and the dashboard's tree; names handled like `[BSRC]`; a name matching several pages of
  one subject prefers `[BSRC]` (or an index), then `[BWRK]`, then `[BARC]`. A tree built before re-derives its kinds
  from the stored names once, without a walk.
- **The lifecycle guard** (in the engine, every write path): Status changes to or from Working or Archived (and Working
  to Authoritative), renames that add, remove or change `[BWRK]` / `[BARC]`, and moves into, out of or between the
  lifecycle indexes are refused (`POLICY_DENIED`), naming the tool to use, through `set_facts`, the resource tools,
  `lk_api_write`, `lk_api_batch`, `lk_op_*` and approved proposals alike. Only the four tools' own steps pass, through a
  marker an agent's request can never carry.
- **Two recommended canon rules, switchable:** deleting an Archived `[BARC]` page, and deleting a map, timeline or board
  of an Authoritative page, need canonical approval (`delete-archived`, `delete-document-authoritative`; on by default,
  added by migration 1600 to projects that store their own rules). Every canon rule now has `enabled` and a **Switch
  off / Switch on** button on the dashboard.
- **Lifecycle settings per project** (dashboard, Projects page, Lifecycle; audited as `project.set_lifecycle`): the two
  indexes found by name and confirmed by the owner, the Status values, tags, fact names, Continuity Types and archive
  texts.
- **The lifecycle record** (`lifecycle_records`, never pruned): every lifecycle change with its page, action, date,
  principal, approver, jobs, state (complete or incomplete) and everything needed to reverse it (the previous state,
  parent, rank, name, prefix, the five facts, the tags, the note's block id and exact content). The dashboard's new
  **Archive and lifecycle** page lists it, each change linked to the journal.
- **Related pages** of a page being archived or moved to Working: the pages that link to it or mention it, from a new
  **link index** kept up to date from the bridge's own writes and refreshed by a new maintenance job, `link-sweep`
  (daily at 01:15, P3, gives way to agents, resumable; about one read per page plus one per page document), with "link
  index as of …"; plus one LegendKeeper content search, its hits marked "found by text search (may be incomplete)".
  Related pages are reported, never edited.
- **Dashboard:** a **Lifecycle change** panel on lifecycle proposals (the move and name, facts before and after, tags,
  the note as a Markdown diff, flags, related pages); the Archive and lifecycle page; the Lifecycle section of the
  Projects page; the Journal page takes `?jobId=`.
- 47 bridge tools (136 with `MCP_EXPOSE_PER_OP_TOOLS=true`), 14 maintenance jobs.

## Unreleased: v2 C2b, resources, documents and characters (10 November 2026)

The resource, document and character tools, request coordination, a base version for facts, and mention targets for
characters ([ADR 0034](adr/0034-resources-documents-characters.md); the tools in
[tools.md](tools.md#resources-documents-and-characters-v2-c2b); the rule in [policy.md](policy.md); the agent guide's
"Creating and changing pages" in [bridge-guide.md](bridge-guide.md)). Migration 1500. Deploy normally; `--update-self`
is not needed. ChatGPT: refresh the bridge's tools (Plugins, the bridge, Refresh); claude.ai: disconnect and reconnect
the connector to see the new tools.

- **Twelve tools** (`access: write`): `create_index`, `create_resource`, `create_bare_resource`,
  `create_many_resources` (up to 100, nested with `key` / `parent_key`), `create_character` (core or compact, by the old
  bridge's rules), `update_resource` (a rename keeps the prefix and re-places the page), `move_resource`,
  `delete_resource` (`confirm`, and `cascade` for children; lists every page removed), `restore_resource`,
  `create_document`, `update_document` (settings only), `delete_document` (never the last or only page document).
- **One shape for all of them:** inside the AI REPOSITORY only; ONE job, or ONE proposal under `propose` (ids minted at
  capture and kept at approval; the page-level summary first, `New page [BSRC] X - Character Core under [INDEX] X: 6
facts`); every guard again at execution; `dryRun` everywhere; each new or moved page in its alphabetical place in the
  same write; nothing else moved or reclassified; Status `Working` on pages made from a template with a Status row; the
  template recorded in the tree at once; every write verified (pages by their parent's listing, facts by a read).
- **`create_character`:** reuses an existing `[INDEX] {name}` or makes it; `{name} - Character Core` beneath it, or
  `{name} - Character Reference` under the race; an existing page is returned, not duplicated; Reference Type, Subject,
  Canonical Display Name, Race / Species (exactly as given, `Unestablished` for an unknown race) and Status written in the
  same job; an unknown race goes to Undetermined / Unknown, a declared one that does not resolve fails; nothing is
  ever invented.
- **`operation_id`** on every create (kept per project and connection with a hash of the normalised request): a repeat
  returns the earlier result (the job or its outcome, or the proposal), a different request with the same id is
  `OPERATION_ID_REUSED`. **Duplicate characters:** a second overlapping request for one character, from any connection,
  is `DUPLICATE_REQUEST` naming the first's job or proposal.
- **Failed work is never replayed:** `WRITTEN_IN_PART` lists what was written, what was not, and the journal entries.
- **Canon:** deleting a page whose Status is Authoritative (or a cascade holding one) needs canonical approval: a new
  canon rule kind, `delete`, seeded by default and added once by migration 1500 to projects that store their own rules
  (Projects page, Canon: "deleting a page with these values"). Restoring needs none. A create that sets Status
  Authoritative becomes a canonical proposal (the guard judges a new page's facts on its template's copy).
- **`factsVersion`:** the bridge's own version of a page's sidebar facts (rows by rank and id, link collections), on
  `get_resource`, `get_resources`, `set_facts` (before and after) and the creates. **`set_facts` `baseFactsVersion`:**
  any change to the sidebar since is `VERSION_CONFLICT` with what changed, nothing written, checked at planning and
  inside the lock (not kept in a proposal: its captured state protects it).
- **Mentions of a character:** `[[Name]]` matching several pages of one character goes to its Character Core, else its
  Reference, else its index, and `write_page` and `set_facts` say which (`mentions`). Different subjects stay ambiguous;
  a write target is never chosen this way (an ambiguous `page` lists each candidate's role).
- **Engine** (bridge code only): `bindIds`; `bridge.expect` checks `copy` and `sidebar` (`directOnly`); `bridge.verify`
  targets `facts`, `gone`, `document` and a `resource` `placement`; proposal capture leaves out direct-only checks and
  pages an earlier operation creates. **Tree:** `setTemplate`, a `tombstone` query, one deferred re-read per page.
  **Registry:** `characterRole`, `preferredMention`; the character page names default to `{name} - Character Core`
  and `{name} - Character Reference`.
- **Flagged for the owner:** deleting a map, timeline or board of an Authoritative page is not guarded (the result
  notes it).
- Tests: `test/resources/` (each tool, placement and ranks, names and prefixes, Status, template ids, verify, dry runs,
  proposals with minted ids, 100 nested pages and the 101st refused, a bad parent_key refused before anything is sent,
  every character case, operation_id, duplicates from two connections, canon on create, delete and restore, factsVersion
  across endpoints and in the lock, mentions, documents, measured costs, and unit tests of the planner and stores).

## Unreleased: hotfix, sidebar rows compared in rank order by id (10 November 2026)

`set_facts` on Asagiri Miyabi - Biography failed with `VERSION_CONFLICT` every time (fresh read or not, one fact or
two, nothing else editing the page), naming a row partway down the sidebar ("Scope", later "Last Major Revision").
LegendKeeper returns a key-value property's rows in **different orders from different endpoints**: `listProperties`,
`getProperty` and `getResource` in stored order, `listPropertyRows` sorted by `rank`. The plan read the first, the check
inside the lock the second, and compared them **position by position**; on any page where a row was ever inserted
between two others, every position after the first out-of-order row "changed", permanently. The mock LegendKeeper
returned one order everywhere, so the tests never saw it ([ADR 0032](adr/0032-set-facts-and-canon.md), Consequences).

- **One row order everywhere** (`src/lk/row-order.ts`): by `rank` as a plain string in code-unit order (what `<` does,
  never `localeCompare`; `a` < `aR` < `af`), ties by id. A planned new row (no id, no rank) keeps its place next to the
  row it is anchored to.
- **Rows are compared by id** (`compareRows`): a row on one side only is added or removed; a changed rank is a reorder
  and still conflicts; a planned new row is matched by key and must stand where the plan put it; rows with no id fall
  back to position. Differences name the row: `PROPERTIES “Scope” (row id).value`.
- **Every reader of sidebar rows uses it**: the planner's sidebar model (`rowsFrom`, so the plan, the template's key
  order and the canonical guard see rank order), the check inside the lock (`bridge.expect`, `listPropertyRows`), the
  verify step (`bridge.verify`, `getResource`), the in-lock expectation hash of row writes (`rowsContentHash`,
  `expectCurrent: { state: 'rows' }`), the proposal capture's fingerprint of `getProperty`, `getResource` and
  `listProperties` targets (low-level and ChatGPT proposals), the facts table and before/after rows on set_facts
  results and proposals, `get_resource`'s facts, `read_document`'s sidebar and the repository tree's sidebar summary.
  Expectations now keep each row's `rank` (optional, so older stored ones still parse and match by id).
- **Placement**: a new template fact is anchored as before (`after` / `before` a row that stays); LegendKeeper ranks it
  between the anchor and the anchor's **rank-sorted** neighbour, and the plan now expects it exactly there, so on
  Rheashira Aela's page a fact after Subject (`a`) lands before Life State (`aR`), not before Canonical Display Name
  (`b`). The verify step reports a row ranked anywhere else (`(order)`).
- **The mock behaves like LegendKeeper**: `listPropertyRows` rank-sorted; `listProperties`, `getProperty` and
  `getResource` in stored order; `createPropertyRow` ranks between rank-sorted neighbours and appends to the stored
  order, without renumbering other rows. A fixture seeds Rheashira Aela's real order and ranks.
- **Tests**: set_facts on that fixture (one changed fact, two, a new template fact and a non-template fact, Mood as a
  dry run then for real), real conflicts still caught (an outside value edit naming the row, a reorder, an added and a
  deleted row), the verify step catching a misplaced row, `lk_api_write`, proposals approved with and without an outside
  change, the canonical guard (Status still canonical, Scope not), and unit tests of the order, the comparison and the
  ranks. They fail on the previous code.
- **Upgrading**: a set_facts proposal captured before this release on a page whose two orders differ was already
  doomed to conflict; reject it and propose again. A pending low-level proposal of `updateProperty` or `deleteProperty`
  on such a page may show as conflicted at approval (its fingerprint is now taken in rank order); propose it again.

## Unreleased: v2 C2a, set_facts, protected canon and the multi-page groundwork (10 November 2026)

Sidebar facts and relationship links, the protected canonical facts rule on every write path, and the proposal and job
groundwork C2b's multi-page tools build on ([ADR 0032](adr/0032-set-facts-and-canon.md); the tool in
[tools.md](tools.md#facts-and-links-set_facts-v2-c2a); the rule in [policy.md](policy.md#protected-canonical-facts-v2-c2a);
the agent guide's "Editing facts and links" and "Canon and approval" in [bridge-guide.md](bridge-guide.md)). Migration 1300.

- **`set_facts`** (`access: write`, `destructiveHint: true`): `facts` (key → plain text, `{ "markdown": "…" }` inline
  Markdown with `[[mentions]]` resolved through A3, or `null` to remove), `links` (collection title → `{ add, remove }`
  of pages or `{ page, document }`), `property` (default the project's `factsPropertyName`, `PROPERTIES`), `dryRun`.
  Existing rows keep their key, id and place; new template facts go in template order (the tree's recorded template, or
  the Reference Type mapped through the type registry; keys cached a day), others at the bottom (with a note when no
  template can be determined). Collections keep every item's id, rank and order and their filter; adds are appended,
  "already linked" reported; one `updateProperty` with the full items list per collection. Typed refusals throughout;
  an empty plan writes nothing.
- **One job under the page's lock**: the bridge's own check of every property it changes (`bridge.expect`, inside the
  lock: any difference is a conflict and nothing is written), the row writes chaining each new version into the next
  If-Match (a write with nothing to chain from, or an unversioned `updateProperty`, compares what it reads in the lock
  with the plan first), then the generic verify step (`bridge.verify`): "written but not as planned" is recorded on the
  job, the errors table and the proposal, never retried. The journal keeps every write with the high-level operation,
  and the key-value property's pre-image on the first; the tree re-reads the page once per job.
- **Protected canonical facts** (PLAN-v2 10.3 as refined): per-project rules (Projects page, _Canon_; audited
  `project.set_canonical_rules`), seeded with `Status` = `Authoritative` (both directions), and changing an existing
  `Continuity Type` or `Continuity` (setting them where empty is allowed); the default status for pages agents create
  is `Working` (`agentDefaultStatus`, for C2b). Enforced by a write guard in the engine on EVERY path: at entry (a
  request's sidebar writes simulated in order: set_facts, `lk_api_write`, `lk_api_batch`, every `lk_op_*` property and
  property-row operation, `createResourceFromTemplate`, C2b's tools), again when an approved proposal's batch is
  submitted (a protected change without canonical approval is refused, nothing written), and inside the lock before each
  sidebar write. A protected change becomes a proposal flagged `requiresCanonicalApproval` whatever the scope, with the
  reason in the agent's result; a `read` connection is refused as before. `assessFactChange` is the shared function.
- **"Approve and accept as canon"**: the only approval of such a proposal (dashboard banner listing the protected
  changes; `POST /api/admin/proposals/:id/approve-as-canon` with `{ confirm: true }`; audited
  `proposal.approve_as_canon`; records `canonicalApprovedBy`). The ordinary Approve and bulk approval refuse it
  (`CANONICAL_APPROVAL_REQUIRED`); Reject works as normal.
- **Proposal groundwork** (PLAN-v2 10.2): a list of high-level operations per proposal; client ids minted at capture
  and used exactly at approval; a page-level summary of every proposal, shown first on the dashboard
  (`Asagiri Miyabi: sidebar, 3 facts changed, 1 link added`); set_facts proposals show a before/after facts table and
  the links added and removed; `bridge_proposal_status` shows the pages and `requiresCanonicalApproval`.
- **Engine** (bridge code only, src/jobs/README.md): `BatchSubmit.holdLock` (a job-level lock), `internal` (the bridge's
  own steps `bridge.expect` and `bridge.verify`), `proposal` (extras for a batch); step options `ifMatchFrom`,
  `expectCurrent`, `deferTreeReread`, `journalPreImage`; `engine.setWriteGuard`; `StateConflictError`,
  `CanonicalApprovalRequiredError`; generic verification gathered on the job from every verify step; observers'
  `flushDeferred`.
- Settings: `factsPropertyName`, `canonicalRules`, `agentDefaultStatus` (project settings).
- Tests: `test/facts/` (every fact and link case, template order at first, middle and last positions, unknown template,
  inline Markdown and mention errors, empty plan, dry run; the check in the lock, chained versions, the fallback after a
  removal, verify matching and mangled; the journal and the tree; protected canon through set_facts, `lk_api_write`,
  `lk_api_batch` and the per-op tools at write and propose scope, ordinary Approve refused, accept as canon, the
  re-check refusing a forged expansion, the backstop in the lock; ids minted at capture, the page-level summary, generic
  verification recording a difference; two projects isolated, the admin routes), `test/ui/canon.test.tsx`, and the
  Playwright smoke test's canonical approval.

## Unreleased: hotfix, removing connections, replace on reconnect, operation discovery (10 November 2026)

Found by the owner while testing C1 and B2 ([ADR 0033](adr/0033-removing-connections-replace-on-reconnect-and-operation-discovery.md);
the owner-facing rules in [policy.md](policy.md)). Migration 1400. Deploy normally; `--update-self` is not needed.

- **Removing connections.** A revoked or expired connection (grant or PAT) can be removed from Clients & Access:
  one transaction deletes its credentials (a grant's token family with every refresh token, access token and code; a
  PAT's row; `auth_clients` untouched), writes a **tombstone** (`removed_connections`) and the audit row
  `connection.remove` (`before`: the tombstone fields, `after`: `null`). An active connection is refused
  (`409 CONNECTION_ACTIVE`). Single Remove needs no confirmation; "Remove all revoked and expired (N)" (only when N > 0)
  lists the rows first. API: `POST /api/admin/clients/connections/:id/remove`, `POST .../remove-inactive` (returns the
  count), `PUT /api/admin/clients/settings/auto-remove-days`.
- **History still names them.** The journal, proposals, jobs and errors pages and `bridge_journal_lookup` (new `principal`
  field) name a removed connection from its tombstone, for example "ChatGPT (removed 10 Nov 2026)"; never a bare id.
- **Automatic removal.** `connections.auto_remove_days` (default 30, `0` = never; the count starts at `revoked_at`, or at
  `expires_at` for a connection that expired unrevoked); new maintenance job `connection-removal`, daily at 04:00 London,
  audited as `connection.remove` by the system. The auth prune no longer deletes grants silently.
- **Stale.** `connections.stale_after_days` (default 14, `0` = never): a "stale" badge, and "Revoke stale (N)" per
  profile with a confirmation (`PUT .../settings/stale-after-days`, `POST .../connections/revoke-stale`).
- **Replace on reconnect.** The consent page lists the same application's active connections (same `client_id` for a CIMD
  client, else the same verified redirect origin; the name never decides), ticked by default. Nothing is revoked at
  approval: the ticked ids ride on the authorisation code (`auth_codes.replaces`) and are revoked only when the code is
  exchanged successfully (re-checked: still active, still the same application; `replaced by <new grant>`; audited
  `connection.revoke`, `via: 'replaced'`). The access token is now signed before anything is stored.
- **Consent page clarity.** The new-profile label and kind show only when "New profile…" is selected (CSS `:has()`, no
  script; visible under "Only for New profile…" without `:has()`). A first scope radio, "Keep the chosen profile's
  current scope" (`keep`), is preselected whichever profile is chosen: the profile's current scope, or the default for a
  new one, never a scope-change confirmation. An explicit read, propose or write still asks (F-15). CSRF unchanged.
- **Dates.** `fmtTime` adds the year when it is not the current one ("3 Nov 2027, 02:12:35"). The revoked "Claude Code
  (PC)" PAT's expiry is 3 Nov 2027 (8 Nov 2026 + 360 days, checked against `auth_pats.expires_at`). The consent page's
  connection list always shows the year.
- **Operation discovery without the low-level tools.** `UNKNOWN_OPERATION` (in `lk_api_read`, `lk_api_write`,
  `lk_api_describe_operation`, `lk_api_paginate_all` and now `lk_api_batch`, which refuses the batch up front naming the
  call) suggests up to 5 close ids (edit distance plus append/add/create → insert, edit/set → update, remove → delete,
  fetch → get/list: `appendDocumentBlocks` → `insertBlock`, …) and names the low-level tools only when the profile shows
  them. `get_bridge_guide` (and the MCP resource) ends with an **Operations** section generated from the registry: every
  operation, grouped by tag, with kind and risk.
- **Tool-list caching** is documented (Clients & Access, `policy.md`, the bridge guide): claude.ai keeps its own copy of a
  connector's tool list, so a visibility change shows only after disconnecting and reconnecting the connector (observed on
  10 November 2026, not a guarantee); ChatGPT: Plugins, the bridge, Refresh.
- **Conflicted proposals can be rejected** (addendum). `reject` accepts `pending` or `conflicted` as one compare-and-set; the
  audit row's `before` records the real state; any other state: "Proposal … is X; only pending or conflicted proposals can
  be rejected"; `bulkReject` follows. A rejected conflicted proposal keeps its `conflict` details, gets the reason,
  `decided_by: 'owner'` and `finished_at`, moves to History, is prunable after the retention, and the proposer sees
  `rejected` with the reason. They were stuck for good before.
- Tests: `test/admin/connections.test.ts`, `test/policy/replace.test.ts`, `test/policy/mcp.test.ts` (consent),
  `test/tools/discovery.test.ts`, `test/ui/units.test.ts`, `test/ui/access.test.tsx`, `test/policy/proposals.test.ts`,
  `test/pages/proposals.test.ts`, `test/maintenance/jobs.test.ts`.

## Unreleased: v2 C1, write_page (10 November 2026)

The main way agents change the owner's pages ([ADR 0031](adr/0031-write-page.md); the tool in
[tools.md](tools.md#writing-pages-write_page-v2-c1); the agent guide's "Writing pages" in [bridge-guide.md](bridge-guide.md)).
Migration 1200.

- **`write_page`** (`access: write`, `destructiveHint: true`): `append`, `prepend`, `replace`, `replace_section`,
  `append_to_section` on a page document of the AI REPOSITORY, in Markdown, through B1's converter and A3's name
  resolution. Every converter refusal is a typed error with its details; an empty plan writes nothing; `dryRun` returns
  the plan and the Markdown diff; `detail: "full"` adds the diff. Maps, timelines and boards are refused with a pointer
  to their tools. There is no `allowUnsupportedLoss`: `unsupported` blocks are always kept.
- **Versions.** `baseVersion` (strongly recommended): an older version refuses a whole-page edit, and lets a section
  edit through only when that section is unchanged since then (the bridge remembers recent page versions it read:
  `document_versions`, filled by `read_document` and `write_page`). Never a silent merge: a conflict gives the current
  version and the section's current Markdown.
- **The bridge's own compare-and-swap.** One job, under the document lock: the version is read again inside the lock;
  a section edit whose section is unchanged is re-planned there (new: step planners, `engine.registerPlanner`),
  anything else is a conflict and nothing is sent. Then ONE `replaceDocumentBlocks` with `If-Match`, every unsupported
  block echoed.
- **Verify.** The page is read back inside the lock and compared with what was sent (ids included; the fields
  LegendKeeper may change are listed). A difference is recorded on the job, in the errors table (`VERIFY_MISMATCH`) and
  in the result ("written but not as planned"), with the journal entry for recovery; never retried.
- **Journal**: entries carry the high-level `operation` (mode, section, a SHA-256 of the Markdown, the version planned
  on, a re-plan in the lock); `bridge_journal_lookup` and the Journal page show it.
- **Proposals** (scope `propose`) hold the high-level operation and its expansion; the dashboard's proposal page shows
  the page's Markdown diff (keep regions as labelled placeholders) beside the block diff, and after approval whether
  the write was verified. Approval executes the stored expansion through the same lock, compare-and-swap and verify;
  a version change since capture, or between the approval's re-read and the write, ends `conflicted` (new transition
  `executing → conflicted` for page writes). `bridge_proposal_status` shows the operation briefly.
- **`PAGE_NOT_WRITABLE`**: a page that already holds content LegendKeeper's write schema has no form for (B1's model of
  an inline icon) cannot be written by a whole-document replace; refused at planning, naming the blocks. To verify on
  the test world.
- **`npm run roundtrip -- --list-keep <kind>`** lists every keep region of a kind (`paragraph`, …, or `all`) with its
  page, document, block id and the characters that made it read-only as escapes (`\n`, `\u0007`). Read-only. Rendering
  a newline in a text run as `<br>` was checked and does not round-trip (ADR 0031); not proposed.
- Engine: step options `verifyAfterWrite`, `journalOperation`, `replan` (bridge code only), `RunOptions.proposal`
  (`ProposalExtras`), `compareStoredBlocks`, `WriteJournal.entryIdForStep` (src/jobs/README.md).
- Tests: `test/pages/` (planning, every mode and refusal, sections at every level, the version rules, the
  compare-and-swap, verify, unsupported blocks, the journal, B1's real-page fixtures including the 335-row Fourth Age
  table, twins, proposals, concurrency, two projects, all through the real server and the official MCP client), the
  round-trip `--list-keep` dry run, a dashboard component test and a Playwright check of the Markdown diff. Tool counts:
  32 tools (29 shown to a profile without low-level tools).
- **For the owner:** ChatGPT keeps its own copy of the tool list. After deploying: Plugins, the bridge, **Refresh**.

## Unreleased: hotfix, the sandbox scripts read keys from the encrypted store (10 November 2026)

After OPS2's rollout, with the env file's key lines retired (`env-sync.sh --retire-imported-keys`), the sandbox, soak,
spike and round-trip scripts stopped with `LK_PROJECT_TEST_API_KEY is empty in /etc/lk-bridge/lk-bridge.env`: they still
read project keys from the env file only ([ADR 0030](adr/0030-sandbox-scripts-find-keys-as-the-bridge-does.md)).

- **The scripts find a key exactly as the bridge does** (`resolveProjectKey`, new in `src/secrets/project-key.ts`,
  used by `test/sandbox/target.ts`): the key in the encrypted store, opened with `SECRETS_MASTER_KEY` from the env file;
  only when nothing is stored for the project, the env file's `LK_PROJECT_<NAME>_API_KEY` (`LK_API_KEY` in the
  single-project form); a stored key that cannot be opened is refused, never replaced by the env file's. A key in
  neither place is refused with a message naming the dashboard's Projects page. Every earlier rule stands (registered,
  marked as a sandbox, the key's own project exactly the registered one), and a project removed on the dashboard is now
  refused too. Each script says on stderr where the key came from (never the key).
- **`sandbox_project_env` (deploy/lib.sh) reads no key.** It exports only `DB_PATH` and the env file's path
  (`LKB_ENV_FILE`), and drops any key or master key the caller's environment holds; the script reads just the names it
  needs from the file, so no key or master key is put in any process's environment. Without `LKB_ENV_FILE` (a
  developer's checkout) the values come from the environment as before. `project_key_var` is gone (no other user).
- **Checked, nothing else to fix:** no other script or command reads a project key from the env file. `deploy.sh`
  reads only `LK_PROJECT_ID` and `LK_PROJECT_NAME` (for migration 0600); env-sync manages the key lines and asks the
  bridge's `env-tool` (the store) to compare them; `config:check` only checks the format of keys still in the file;
  `lk-run.sh`, `healthcheck.sh`, `backup.sh` and `restore.sh` read no key.
- Tests: `test/unit/sandbox-wrappers.test.ts` runs all four wrappers end to end on a fake server (a fake LegendKeeper
  preloaded into each Node process, logging only a hash of the bearer token): the stored key with no env key, the env
  fallback, a key in neither place, a non-sandbox project, the stored key over a different env key, a stored key that
  cannot be opened, a removed project, and one end-to-end dry run of the round trip in the retired-keys state. Every run's
  stdout and stderr, every process's environment and the report are scanned for every key and master key.
  `test/unit/sandbox-target.test.ts` covers `resolveSandboxTarget` and `resolveProjectKey` directly.
- **For the owner:** nothing to change in the env file. `deploy/lib.sh` changed, so the deploy stops once to show the
  difference; run it again with `--update-self`. Then run the round trip as before:
  `sudo -u lkbridge /opt/lk-bridge/app/deploy/markdown-roundtrip.sh --project test`.

## Unreleased: v2 B2, the Discover and Read tools (10 November 2026)

The first v2 tools agents use ([ADR 0029](adr/0029-discover-and-read-tools.md); every tool in
[tools.md](tools.md#discover-and-read-tools-v2-b2); the agent guide in [bridge-guide.md](bridge-guide.md)).

- **Twelve new read tools**, all `readOnlyHint: true`, all taking `project` and ending with the budget footer:
  `browse_repository_tree`, `browse_asset_tree`, `search`, `get_resource`, `get_resources`, `list_tags`,
  `list_templates`, `list_calendars`, `list_assets`, `read_document`, `get_markdown_guide` and `get_bridge_guide`. They
  answer from the repository tree, the asset tree and the type registry (no LegendKeeper request) except where a
  description says it reads live. Every answer from the tree states its status and when it was last confirmed; a tree
  that cannot answer is refused with nothing spent. Only the AI REPOSITORY is reachable; a page outside it is refused with
  a message that `lk_api_read` can still reach it.
- **`search`** has a real query language (words, `"phrases"`, `OR`, `NOT` or `-`, parentheses, `name:` `tag:` `type:`
  `kind:` `under:` `scope:`), ranked results that say why they matched, and parse errors with a position.
  `content: true` also asks LegendKeeper's own (incomplete) search once and merges, de-duplicates and marks its results.
- **`read_document`** returns B1's Markdown with the document version and keep regions, or `outline`, or one `section`
  (a duplicate heading is refused with the options), or `format: "json"`; maps, timelines and boards are rendered
  read-only. A long page is stored and returned as a handle.
- **The guides** are tools and MCP resources (`lk-bridge://guides/bridge`, `lk-bridge://guides/markdown`). The server
  instructions are now a few sentences pointing to `get_bridge_guide`.
- **`showLowLevelTools`** (new, per profile, default off; migration 1100; audited as `profile.set_low_level_tools`;
  a checkbox on Clients & Access): when off, `lk_api_list_operations`, `lk_api_describe_operation`, `lk_api_paginate_all`
  and every `lk_op_*` are left out of the tool list. Calls to them are refused or allowed by policy exactly as before.
- Engine: `JobEngine.stepResults(project, jobId)` (the stored result of each step of a finished job), used by
  `get_resources`.
- Tests: `test/discover/` (the language, every tool through the real server and the official client on a 1,200-page
  world with the spike's asset library, a tree that is not ready or stale, result sizes, two projects, visibility), the
  tool-enumeration security test now covers the new tools and shows every tool to its attacker, and the tool-list tests
  count 31 tools (28 shown to a profile without the setting).
- Built on A4's branch while PR #23 was open; `main` (with A4 squash-merged) has been merged in.
- **For the owner:** ChatGPT keeps its own copy of the tool list. After deploying: Plugins, the bridge, **Refresh**.

## Unreleased: hotfix, the Markdown converter's matching of identical blocks (10 November 2026)

The property test "editing one paragraph changes that block only" failed once in CI on an `unsupported` block followed
by two empty paragraphs, and passed on a re-run. It was a real bug in `src/markdown/align.ts`, not a flaky test.

- **Cause.** A keep region gets a fingerprint of its own on each side, so the common-prefix step stops at it and
  identical neighbours ("twins") go into the exact LCS. With twins, several longest subsequences exist; the traceback
  broke ties by skipping a current block first, which matched the first twin in the Markdown with the **last** twin on
  the page. Editing the second of two empty paragraphs therefore kept the second's id in the first's place, removed the
  first, and wrote the edit as a new block (`removed` + `added` instead of one `changed`). Ids and attributes the
  Markdown does not show (an image's width and layout, say) could move between twins the same way. Separately, two
  identical blocks both edited in place were never paired as edits (an empty text is similar to nothing), so both lost
  their ids.
- **Fix.** Ties are broken by position, deterministically: of all longest common subsequences, the one with the least
  total displacement (|i − j| per pair) wins, and the same rule settles ties in `pairGap`. A run of identical current
  blocks with as many candidates of its kind on each side pairs in order, as a single block of its kind already did.
  Unchanged blocks keep their own ids; an edit changes exactly the block edited. The exact LCS keeps its size limit and
  speed (about 40 ms at 4 million cells, now about 24 MB at the limit instead of 8 MB).
- **Tests.** `test/markdown/twins.test.ts` (308 cases): the CI counterexample, two to four identical paragraphs (empty
  or not) between every pair of keep regions, headings, lists, tables and paragraphs, with every single and pair edit;
  twins on both sides of and between keep regions; twin images whose hidden attributes differ; twins at the start and
  end of quotes and callouts and after a keep region inside them; identical list items, table rows, lists and tables;
  `applyEdit` on a section; and the tie-breaking of `lcsPairs` and `pairGap` directly. The edit property now requires
  the edited block itself to be the one changed and the result to equal the edited page (it used to accept the edit
  landing on either twin), runs at the full `FC_RUNS` instead of a third, and keeps the counterexample as a fixed
  `examples` case.
- **Reproducible property failures.** The converter's properties go through `assertProperty` (test/markdown/helpers.ts):
  a failure logs the seed, the path, the shrunk counterexample (ready for `examples`) and the command that replays it;
  `FC_SEED` and the new `FC_PATH` replay it. CI stays at 300 runs per property.

## Unreleased: v2 A4 follow-up, the registry wiring and two deploy fixes (10 November 2026)

- **The planner uses A3's type registry** ([docs/archive/assets.md](archive/assets.md#placement-planning), ADR 0027). The project's
  `character` type supplies the **asset root folder name**, the **Characters index page** (below the project's own
  `charactersRootId` setting), the **unknown-race folder** (`unknownIndexName`) and the **Core Reference Type**; each
  falls back to the old bridge's literal ("Characters", "Undetermined / Unknown", "Character Core") when the project has
  no such type or leaves it empty. The folder labels still come from the character page's real ancestry in the tree,
  limited to A3's race search depth (two). Tests: both unset and set (`test/assets/plan.test.ts`), and on the real
  runtime with the real registry (`test/assets/registry.test.ts`).
- **`healthcheck.sh` waits for the bridge.** Before its first check it retries `http://127.0.0.1:<PORT>/healthz` every
  second for up to 30 seconds (`--wait SECONDS` or `LKB_HEALTH_WAIT`; 0 does not wait), so a check straight after a
  restart does not report false failures, and prints one line saying how long it waited. A bridge that never answers is
  still reported by the first check.
- **`deploy.sh --update-self` covers the systemd unit.** If `/etc/systemd/system/lk-bridge.service` differs from the
  release's `deploy/lk-bridge.service`, it shows the difference and asks, then (just before the start, so an earlier
  failure leaves the unit untouched) backs up the installed copy as `lk-bridge.service.bak.<time>`, installs the
  release's (`root:root`, 0644) and runs `systemctl daemon-reload`; the deploy's own start uses it, and a deploy with
  nothing else to do still restarts. Without the flag the end-of-deploy warning is unchanged. New setting
  `LKB_UNIT_DIR` (default `/etc/systemd/system`) for tests. Tests in the fake-root harness
  (`test/unit/deploy-env-gate.test.ts`, `deploy-health-wait.test.ts`); shellcheck is clean (its test now has a 30 s
  timeout; it takes about 4 s).
- Merged `main` (A3, then OPS2): the conflicts were the ADR index, the e2e navigation list and the proposal-prune test
  (main's 20 s timeout replaces mine).

## Unreleased: OPS2, projects, keys and the owner's sign-in on the dashboard (10 November 2026)

Projects and their API keys, the owner password and the authenticator app are managed on the dashboard; the env file
keeps only the bootstrap secrets ([ADR 0028](adr/0028-secrets-on-the-dashboard.md); how to use it in
[runbook-deploy.md](runbook-deploy.md#managing-projects-from-the-dashboard-ops2), [projects.md](archive/projects.md) and
[auth.md](auth.md)).

- **Encrypted secret store** (migration 1000, `src/secrets/`). AES-256-GCM under a key derived from the new
  `SECRETS_MASTER_KEY` (env-sync generates it: `@generate:base64:32`), a fresh nonce per value, the project and purpose
  as associated data, a key id per row. A missing or wrong master key stops only the secrets it cannot open (their
  projects, or the owner's sign-in, fail closed with the reason); nothing crash-loops. `npm run secrets -- status`,
  `rotate-master-key` (backup first, one transaction, refuses while the bridge runs) and `reset-owner --yes`.
- **Projects on the dashboard, at runtime.** Add a project (the key checked with LegendKeeper first: project name, id
  and the key's role shown before anything is stored; then served by a new governor at once, no restart). Replace a key
  (same LegendKeeper project only; atomic; the governor is kept; a reminder to revoke the old key). Pause and drain, then
  remove (refused while jobs or proposals are pending; the project is archived, its key deleted, its history kept
  read-only). Keys are shown by their last four characters only.
- **Env keys move across once.** `LK_PROJECTS`, `LK_PROJECT_<NAME>_API_KEY` and `OWNER_PASSWORD_HASH` become optional;
  at the first start with a master key every env key and the owner's hash and TOTP secret are imported (logged and
  audited by name only). The stored value wins over the env file afterwards, with a warning on the dashboard.
- **Re-authentication** for adding, replacing or removing a key, the password and the authenticator: the password (and
  code) within the last five minutes, rate-limited together with sign-in, on top of the session, Origin and CSRF checks.
- **Account page:** password change (current password required; other sessions signed out), the authenticator app (QR
  code drawn in the browser with `qrcode-generator`, a new bundled dashboard dependency; confirmed by a code; ten
  recovery codes shown once, each usable once at sign-in), the store's state. The Overview recommends the authenticator
  strongly while it is off.
- **env-sync:** `--retire-imported-keys` (the bridge, as the service user, compares each env value with the store;
  only equal or since-replaced values are commented out; mismatches refused; names only), `--rotate-master-key`, and a
  refusal to generate a new master key over a database that holds secrets. The project rules accept a key line that is
  commented out.
- **Audit:** `project.key_check`, `project.add`, `project.replace_key`, `project.drain`, `project.undrain`,
  `project.remove`, `project.key_import`, `owner.reauth`, `owner.password_change`, `owner.totp_enrol_start`,
  `owner.totp_enable`, `owner.totp_remove`, `owner.recovery_codes_regenerate`, `owner.credential_import`,
  `owner.credentials_reset`: names and last four characters, never a value.
- **Tests:** `test/secrets/` (store, associated data, missing and wrong master keys, rotation; runtime add, replace and
  remove with governor isolation; re-authentication; the password; TOTP and recovery codes; import across restarts; a
  scan of logs, responses, events, the audit log, the error table, the HTML and the database files for every secret),
  `test/ui/account.test.tsx`, and the env-sync planner and shell tests. Existing tests that listed every migration now
  check the earlier ones only.

## Unreleased: v2 A3, the type registry, taxonomy, name resolution and ordering (10 November 2026)

Where each kind of page lives, and how the bridge finds and places pages ([docs/PLAN-v2.md](PLAN-v2.md) 4.3, 4.4, 4.5
and section 9; design in [ADR 0026](adr/0026-type-registry-and-name-resolution.md); how to use it in
[docs/archive/registry.md](archive/registry.md)). No MCP tools and no LegendKeeper writes: the services, storage and dashboard the
phase C write tools will use.

- **Storage (migration 0800).** Per project: types, taxonomy entries, the last read of the project's templates, and
  taxonomy drift reports. Types are stored to grow into recipes (PLAN-v2 10.2): page templates as named roles, a
  versioned, empty `recipe` document, a `pack_id` for later; nothing about Arkona is in code (the old bridge's
  conventions are seed defaults and per-type settings).
- **Type registry.** Singular and plural, root index, index template, page templates by role (`core`, `compact`, …),
  asset root folder, placement rule (`character`, with section 9's settings, or `generic`). Created and edited on the
  dashboard (audited). **Seed the Character type** finds `[INDEX] Characters` directly under the root and the templates
  by name (one `listTemplates` read through the governor; the word "Template" ignored, as LegendKeeper's copies drop
  it), and marks anything not found, or found twice, as needing review.
- **Taxonomy.** Each type's categories (plural, singular, parent, aliases, source index, asset folder, status and
  notes). Seeded once per type on request: every index under the root except character indexes (an index holding a
  Core or Compact page about itself) and the unknown-race index. Singulars from the old bridge's race list, otherwise
  simple rules, each marked for review; empty, unread, deep and duplicate indexes are marked too, with the reason.
  **Add missing** creates entries for new indexes only and never changes existing ones.
- **Drift report.** After each completed nightly tree check (a new `tree.onPassFinished` hook) and on request: indexes
  with no entry, entries whose index was deleted, renamed or moved, entries whose parent no longer matches the tree.
  Reported with links into the Repository Tree page, never fixed automatically.
- **Name resolution.** `resolve(project, query, { scope, kinds })`: ids always, raw and display names, aliases and the
  Canonical Display Name, any case; stray `[INDEX]` / `[BSRC]` prefixes cleaned (repeats collapse). Exactly one match,
  or a typed `ambiguous` with every candidate and its path, or `not_found` with near names as a hint only. No fuzzy
  matching decides anything. It is also the Markdown converter's `ctx.resolveMention` (B1).
- **Character placement.** `planCharacterPlacement` (no write): the race index (children and grandchildren of the
  type root, by the taxonomy's plural, singular and aliases), a character index to reuse or create, an existing Core or
  Compact page returned rather than duplicated, the unknown-race index with Race / Species `Unestablished` for an
  unknown or omitted race, the species value otherwise kept as given, and each new page's template and ordering slot.
  A race that does not resolve, is ambiguous or is still waiting for review is a typed refusal.
- **Ordering.** `placementFor` gives the `after` / `before` neighbour (`[INDEX]`, then `[BSRC]`, then unclassified;
  alphabetical with a base-sensitivity, numeric collator), landing next to the right neighbour even among siblings
  out of order. `outOfOrder` reports the fewest siblings that break the rule (never moves anything).
- **Dashboard.** The Repository Mappings page gains _Types_, _Taxonomy_ (a tree view and the review queue), _Drift_ and a
  read-only _Try it_ panel (resolve a name, plan a character placement, compute an ordering slot). The Repository Tree
  page opens at a page linked with `?node=<id>`. Admin routes under `/api/admin/registry`.
- **Tree (additive):** `tree.onPassFinished(fn)` and `tree.queries.sidebars(project, ids)`.
- **Tests** (`test/registry/`, `test/ui/registry.test.tsx`): seeding against a tree shaped like the test world (both
  character layouts, Humans' mix, one unknown-race index), singular forms, every resolution, placement and ordering
  case, drift (on request and from the real nightly check), and two projects fully isolated. Tests that list every
  migration now include 0800.
- **Housekeeping:** CLAUDE.md now says to work only on the session's own branch, never force-push, and merge `main` in
  rather than rebasing.

## Unreleased: v2 A4, the asset tree (10 November 2026)

The bridge's own model of each project's asset library, and the old bridge's folder placement rules as a pure planning
function ([docs/PLAN-v2.md](PLAN-v2.md) 4.6 and section 9; design in [ADR 0027](adr/0027-asset-tree.md); how to use it
in [docs/archive/assets.md](archive/assets.md)). No MCP tools, no uploads and no writes to LegendKeeper: D3 (images) and B2 (Discover
tools) build on its query layer and planner.

- **Storage (migration 0900).** Per project: folders (id, name, parent, depth, cached path) and assets (id, name,
  folder, type, url, width, height, size, SHA-256, hidden, created), each with when and how it was last read and a
  stale flag; an asset and a child folder reference their folder by `(project_id, id)`, so nothing can cross projects.
  Also tombstones, passes with their progress, the walk queue, the staged listing of a folder in progress, owed
  re-reads and the correction log. **Size** stays empty (LegendKeeper's `Asset` carries none) and the **SHA-256** is
  left empty for E1; a recorded hash survives a refresh and is dropped when the image's `url` changes.
- **Build.** `listAssets` returns one folder level at a time, so the build walks every folder, paged, at P3: it lists
  the root level, **shows an estimate** (a minimum of one request per folder found so far; a rebuild also a figure from
  the last inventory) and walks the rest once the owner confirms. A folder's pages are staged and applied together; a
  restart continues where it stopped (finished folders are not listed again, an interrupted one continues from its
  cursor). The test world (18 folders, 559 images) costs **22 requests**.
- **Regular refresh** (`asset-refresh`, every 6 hours, per project, background, can be switched off with the new
  project setting `assetRefreshEnabled`) and **nightly check** (`asset-check`, 02:50 London time, always runs, also
  audits the cached paths): the same walk, paced (250 ms after each request) and at P3 so it gives way to agents' work.
  What they correct goes to the correction log. A row a listing does not show is read with `getAsset` before it is
  removed (absence is not proof of deletion); a refresh never undoes what the bridge's own write changed after the
  folder was listed (the repository tree's observation order, ADR 0025).
- **Updates after the bridge's own asset writes.** `createAssetFolder`, `createImageAsset`, `updateAsset` and
  `deleteAsset` are each followed, in the same job, by a `getAsset` of what changed; the model stores LegendKeeper's
  answer, never a prediction (a create with no id in the response lists its folder; a deleted folder goes with
  everything inside it, as LegendKeeper documents). Failed re-reads are marked stale, logged and retried; a crash
  between a write and its re-read is caught up at the next start.
- **Query layer** (`runtime.assets.queries`): a folder by id or path (`foldersByPath`), children, the subtree with a
  depth limit, the assets in a folder (paged, by type), and exact-name lookups of folders and assets that return **all**
  matches (case ignored unless asked), each answer stating the model's status.
- **Placement** (`planAssetDestination`, `runtime.assets.plan`): pure, reads only the two stored trees. Reuses a folder
  named after the character wherever it is (exactly one); otherwise `Characters / Group / Race / Character` (or without
  the group when the race sits directly under Characters) from the character page's ancestry, `Undetermined / Unknown`
  for an unknown race, then the literal `subfolders`. It lists the folders reused and those that would be created, in
  order. A non-folder asset in the way is `ASSET_NAME_CONFLICT`, several folders of the name `AMBIGUOUS_FOLDER`; folders
  are never moved. The asset root folder name, the Characters index, the unknown-race folder and the Core Reference Type come from A3's character type (defaults: the old bridge's literals); the labels are the page's real ancestry.
- **Dashboard.** An **Asset Tree** page per project (status, counts, build with estimate and progress, last build,
  refresh and check, stale rows, failed re-reads, correction log, a folder browser, **Refresh now** and a read-only
  **Try it** panel for placement) and `GET|POST /api/admin/asset-tree/…` (build, confirm, cancel and refresh are
  audited; the planner is read-only).
- **Tests** (`test/assets/`, `test/ui/assets.test.tsx`): a mock library shaped like the test world; build, estimate,
  resume after a crash; refresh detecting outside changes and never undoing newer writes; every write followed; every
  placement case; two projects isolated; the maintenance jobs; the admin API and page.
- Two existing tests changed: the lists of maintenance jobs and of applied migrations name the new job and migration,
  and the proposal-prune test (91 virtual days, close to the 5 s default on a slow machine) has a 30 s timeout.

## Unreleased: v2 A2, the repository tree (10 November 2026)

The bridge's own model of each project's AI REPOSITORY ([docs/PLAN-v2.md](PLAN-v2.md) 4.2; design and concurrency rules
in [ADR 0025](adr/0025-repository-tree.md); how to use it in [docs/archive/tree.md](archive/tree.md)). No MCP tools yet: later
sessions (A3, B2) build on its query layer.

- **Storage (migration 0700).** One row per page under the project's root (the root included), every row with
  `project_id`: id, raw and display name, kind (`[INDEX] ` → `index`, `[BSRC] ` → `bsrc`, otherwise `unclassified`;
  the root is `root`), parent, rank, depth, path (ids and display names), tags, aliases, documents, hidden and locked,
  Reference Type, Scope, Index Scope, Canonical Display Name, a sidebar summary, the template id (for C2), when and how
  it was last read, and a stale flag. Also: every name a node answers to (for exact lookups), links for later sessions
  (A3's types and taxonomy), tombstones, passes with their progress, the listing a pass is working from, owed
  re-reads, and the correction log. The `tree-snapshot` placeholder's rows are removed.
- **Project settings are editable** (`src/projects/settings.ts`): the AI REPOSITORY root, the key-value property and the
  four row names the tree reads, and a per-project switch for the hourly sweep. On the Projects page (audited
  `project.set_setting`) and with `npm run projects -- set <project> <key> <value>` (and `settings <project>`).
  `parseSettingValue` validates both. Until a root is set the tree is `not_configured` and does nothing. When no root
  is set, the Repository Tree page looks by itself (once, one listing at P3) for exactly one top-level page named
  "AI REPOSITORY" and offers it.
- **First build.** A resumable background job at P3: it lists every resource (paged, the cursor persisted), stops to show
  the estimate (`bridge_estimate`'s arithmetic), then reads each node under the root with getResource once the owner
  confirms. A restart continues where it stopped. It never runs below the governor's P3 floor, and P1 work is served at
  once while it runs. A finished build is recorded as a job.
- **Updates after the bridge's own writes.** The job engine tells write observers before each write step and after its
  outcome (`engine.observeWrites`, awaited inside the job). For the 17 operations that can change the tree, the tree
  re-reads the affected resource(s) with getResource in the same job (descendants too for moves into the root, restores
  and template copies with children) and stores LegendKeeper's answer, never a prediction. A failed re-read marks the
  node stale, is logged and retried; a crash between a write and its re-read is caught up at the next start. Page
  content writes do not touch the tree.
- **Structural sweep** (`tree-sweep`, hourly, per project, can be switched off) and **daily consistency check**
  (`tree-check`, 02:30 London time, P3) replace the `tree-snapshot` placeholder. Each correction (old and new value,
  which pass) goes to the correction log. A page missing from a listing is read once before it is removed (a listing
  paged during changes can skip one).
- **Concurrency.** Observations are ordered by a strictly increasing stamp taken when each read is sent; an observation
  never replaces a later one, so a sweep or check never undoes a newer after-write update. Updates for one project are
  serialised; projects are fully isolated.
- **Query layer** (`runtime.tree.queries`): node, root, children (sibling order), subtree with a depth limit, path,
  documents, nodes by kind, unclassified and stale nodes, counts, and exact-name lookups (raw, display, alias,
  Canonical Display Name; every match). Every answer states the tree's status and when it was last confirmed.
- **Dashboard:** a **Repository Tree** page per project (status, counts by kind, depth, unclassified list, build
  progress and estimate, last build, sweep and check, failed re-reads, correction log, a browsable tree); editable
  settings on the Projects page. Admin routes under `/api/admin/tree` and `PUT /api/admin/projects/:name/settings`.
- **Job engine** (additive): `observeWrites` and `internalRead` (one governed read for the bridge's own bookkeeping,
  not policy-gated, never queued as a job), documented in `src/jobs/README.md`.
- **Maintenance:** a job may be `background` (its scheduled runs go alongside the others, so a long check never holds up
  the 10-second sampler) and may report `skipped` with its reason.
- **Tests** (`test/tree/`, `test/ui/tree.test.tsx`): a 2,000-node world nine levels deep with resources outside the root;
  resuming after a crash in the listing and in the reading; budget priority; every followed operation compared with the
  mock's state; sweep detection of every outside change; the check's property detection and correction log; a sweep and
  a check that must not undo newer after-write updates; two projects with the same ids, fully isolated; status
  transitions; the dashboard and the CLI.
- **Independent review:** eleven issues found by a read-only review of the tree code are fixed, with regression tests
  in `test/tree/review.test.ts` (ADR 0025, "Review").
- Existing tests that listed every migration or maintenance job now include 0700 and the two tree jobs.

## Unreleased: OPS1, env-sync and the deploy's self-check (10 November 2026)

The env file is kept in step with each release's template, and moved to the multi-project form, without anyone
hand-editing secrets ([ADR 0024](adr/0024-env-sync.md); runbook:
[Updating the env file](runbook-deploy.md#updating-the-env-file)). No change to the bridge's behaviour.

- **Markers in `deploy/env.template`.** Every variable has exactly one: `@default`, `@generate:<enc>:<bytes>`
  (`SESSION_SECRET`, `JWT_SIGNING_KEY`), `@secret` (the LegendKeeper keys, `OWNER_PASSWORD_HASH`, `OWNER_TOTP_SECRET`)
  or `@optional`. A test requires one for every variable the config loaders read, and no value on a secret.
- **`deploy/env-sync.sh`** (planner in `deploy/env-sync.mjs`), run as root from `/opt/lk-bridge/bin`: adds missing
  defaults, generates missing or blank secrets from `crypto.randomBytes`, adds a commented-out placeholder and
  `ACTION NEEDED: fill in X` for an owner-only secret, adds optional settings commented out, and comments out (with a
  dated note) settings the template no longer lists. It never changes an existing value and never prints one. `--check`
  reports only (0 in step, 1 changes needed, 2 error); otherwise it shows the summary and asks, unless `--yes`. Every
  edit: a timestamped backup beside the file, an atomic write keeping `root:lkbridge 0640`, then the bridge's own
  configuration check as `lkbridge`, with the backup put back if the edit made the file invalid.
- **`--migrate-projects`** moves `LK_API_KEY` to `LK_PROJECT_<NAME>_API_KEY` (the value moved, never shown), adds
  `LK_PROJECTS` and `LK_DEFAULT_PROJECT`, and comments out `LK_PROJECT_ID`, `LK_PROJECT_NAME` and the retired sandbox
  settings. It refuses a mixed or unexpected state and changes nothing the second time. The runbook's
  [Moving to several projects](runbook-deploy.md#moving-to-several-projects-v2-a1) now uses it.
- **`npm run config:check -- --file <env file>`** (`src/config/check.ts`): runs every start-up config loader on an env
  file and checks each project key's format (no network, no database); one `issue:` line per problem, names only.
- **`deploy.sh`**: after fetching, compares its installed copies (`deploy.sh`, `lib.sh`, `env-sync.sh`,
  `env-sync.mjs`) with the release's and stops with the difference, or installs them and re-runs itself with
  `--update-self` (a warning only with `--current`, so a rollback never downgrades them). Then runs env-sync `--check`
  against the release's template: a missing secret stops it with `ACTION NEEDED`; other differences stop it with the
  exact command, or are applied after the build with `--sync-env`. Every deploy now runs the new build's configuration
  check before the migrations and the start. `--yes` answers its questions. The drift warnings moved out of `deploy.sh`
  (the health check keeps them).
- `migrate-to-build-user.sh` installs the env-sync files too. `tsconfig.json` type-checks `deploy/*.mjs`.

## Unreleased: v2 session B1, the Markdown converter (9 November 2026)

The library every v2 Markdown read and write goes through ([docs/PLAN-v2.md](PLAN-v2.md) 4.7; decisions in
[ADR 0022](adr/0022-markdown-converter.md); the agent-facing guide is [docs/archive/markdown.md](archive/markdown.md)). It is a library
only: no MCP tools, no database tables, no LegendKeeper calls. No existing behaviour changes.

- **`src/markdown`.** `toMarkdown(document)` writes a page in the owner's schema (headings, paragraphs, lists, task
  lists, quotes, callouts, secret and expand blocks, code with its language, rules, simple GFM tables, images, every
  text mark, `<br>`, mentions as `[label](lk://resources/<id>)` or `…/docs/<documentId>`), and everything else as keep
  regions with a readable rendering, listed in `regions`. `fromMarkdown(markdown, base)` reads it back against the
  current page: unchanged blocks are restored verbatim (ids and every attribute), moved ones keep their ids, edited ones
  keep their ids and the settings Markdown cannot show, keep regions restore their block exactly, fenced `lk-block` JSON
  is taken as given, and `[[Name]]` goes through a resolver interface (`resolveMention`, for A3). The result is the new
  tree, a write plan (kept, changed, added, removed, moved, keep regions dropped) and warnings; an unchanged page gives
  an empty plan. `applyEdit` adds `append`, `prepend`, `replace`, `replace_section` and `append_to_section`, with
  sections addressed by heading path (`Biography > Early Life`, `Notes [2]`); `outline` and `getSection` work on
  Markdown. `renderMap`, `renderTimeline` and `renderBoard` give read-only Markdown for the other document types.
- **Refusals, never silent loss.** Typed errors (`MarkdownError`) for a missing keep region in a replace (unless named
  in `dropRegions`), the job engine's unsupported-block guard (`allowUnsupportedLoss`), unknown or repeated regions,
  unresolved or ambiguous mentions, invalid `lk-block` JSON, duplicate ids, editor limits (a documented, extensible
  list), the spec's field limits and nesting depth of 64, image URLs that are not project assets, images inside text,
  unknown HTML, and section paths that match nothing or several headings.
- **Exactness checked at run time.** Lines whose marks CommonMark would misread are written with HTML tags, and the
  whole page is parsed back before it is returned; a block that would not survive is shown as a keep region instead.
- **Parser:** micromark through `mdast-util-from-markdown`, with the GFM table, strikethrough and task-list
  extensions, plus the converter's own `[[…]]` construct (new dependencies; `fast-check` for the tests).
- **`npm run roundtrip`, with `deploy/markdown-roundtrip.sh`.** Reads every page of a project (or a subtree,
  `--root`) through the real engine at P3, read-only, about one read per page, and checks each: blocks → Markdown →
  blocks identical, and an empty plan for the unchanged write-back. It reports totals, keep regions and self-check
  fallbacks, and for each failing page the resource, the first difference and a minimal reproduction in
  `/var/lib/lk-bridge/roundtrip/`. Project selection is A1's, as for the spike and the soak: `--project <name>`, a
  project the bridge has registered and marked as a sandbox (`deploy/markdown-roundtrip.sh --project test`).
- **Tests** (`test/markdown`): property-based tests (fast-check) that generate pages within the spec's schema and prove
  blocks → Markdown → blocks is the identity with an empty plan, that the parser reads every expressible page back as
  exactly what it shows, and that the Markdown is stable; an escaping fuzz over every Markdown-significant character in
  every position and place, nested marks, whitespace at run edges, CJK, right-to-left text, combining characters, emoji
  and 100,000-character paragraphs; fixtures modelled on the test world (a `[BSRC]` article, the Fourth Arkonan Age table
  page at about 3,000 blocks, the Main chronology page with document mentions, a page with an infobox, a collection and
  an unsupported block); a test for every error and warning; the round-trip script's dry run against the mock and its
  wrapper.
- **Independent review.** A fresh agent tried to break the converter; the seven ways it found for an edit or a legacy
  page to change data without a refusal are fixed, with regression tests (ADR 0022, "Review"). Notably, a block moved
  into or out of a quote, callout, secret or expand block now keeps its id and settings.
- `docs/PLAN-v2.md` is left out of the Prettier check, as `docs/PLAN.md` already was.

## Unreleased: v2 A1, several LegendKeeper projects in one bridge (9 November 2026)

One bridge now serves several LegendKeeper projects at once (PLAN-v2 4.1; [ADR 0023](adr/0023-project-model.md),
[projects.md](archive/projects.md)). Moving the live env file: [runbook](runbook-deploy.md#moving-to-several-projects-v2-a1).

- **Configuration.** Keys stay in the env file: `LK_PROJECTS` (names), `LK_PROJECT_<NAME>_API_KEY` (one key each),
  `LK_DEFAULT_PROJECT`, and `REQUIRE_PROJECT_FOR_WRITES` (default `true`). Everything else is in the new `projects`
  table: name, LegendKeeper id (learned from the key and checked at every start), display name, default, sandbox and
  read-only flags, and JSON settings with a typed accessor. The single-project form (`LK_API_KEY`, `LK_PROJECT_ID`,
  `LK_PROJECT_NAME`, default name `test`) still works, with a start-up warning.
- **Start-up checks per project.** Each key must authenticate and prove its project. A refused key, an unpaid plan, or a
  key that now belongs to another project stops **that project only** (shown on the Overview and the new Projects page,
  logged by variable name, never the key); an unreachable LegendKeeper is retried. The bridge listens at once and serves
  each project from the moment its check passes.
- **One governor per project** (its own key tiers and project tier, its own saved counts); the writer pool stays global
  (`WRITERS_MAX`) with turns across projects. Locks are keyed by project and entity.
- **Data.** Migration **0600** (`0600_projects.sql`) adds a required `project_id` to every table holding LegendKeeper
  data (jobs, steps, artefacts and their items, errors, budget samples, the journal and its targets, proposals and their
  operations, governor counters, maintenance runs, mapping sets, rules and field maps), with foreign keys that keep a
  child in its parent's project, project-first indexes, and the `bridge_instance` table. Existing rows go to the project
  in `LK_PROJECT_ID`; ids and sequences carry on. `npm run db:migrate` reads `LK_PROJECT_ID` from the bridge's env file
  when its environment lacks it (an older installed deploy script), and `deploy.sh` now passes it.
- **One bridge process per project** (ADR 0023): a second process on the same database is refused at start-up
  (`INSTANCE_LOCKED`), with a heartbeat and a safe take-over of a holder that is gone.
- **Tools.** Every tool takes an optional `project` (name or id): unknown projects are refused with the registered
  names (`UNKNOWN_PROJECT`); reads default to the default project; writes without `project` are refused when several
  projects are registered (`PROJECT_REQUIRED`); a project not served now is `PROJECT_UNAVAILABLE`. Every result names its
  project and ends with that project's budget line (`budget (test): …`). New **`list_projects`**. `bridge_info` and
  `bridge_budget` are per project (`allProjects: true` shows every budget). Proposals record their project and execute
  there only. The server instructions describe projects.
- **Policy** is unchanged (profiles and scopes are per connection); listings are filtered by project.
- **Maintenance.** The budget sampler samples every governor; journal and proposal pruning, proposal expiry and the
  SQLite optimise cover every project and are recorded as bridge-wide runs (`*`).
- **Dashboard.** A project switcher scopes Overview, Jobs, Errors, Budgets, Journal, Proposals and Mappings; Budgets
  shows every project side by side; the Overview lists every project's status; a new **Projects** page shows flags,
  ids, whether each key is configured and valid, and the settings (read-only), with an audited per-project **Read-only**
  switch and **Check again**.
- **Sandbox settings retired.** `LK_SANDBOX_API_KEY`, `LK_SANDBOX_PROJECT_ID` and `--allow-bridge-project` are gone. The
  sandbox, soak and spike scripts and their wrappers take `--project <name>` and refuse any project not marked as a
  sandbox; `npm run projects -- sandbox <name> on|off` (audited) is the only way to mark one. `deploy/env.template`,
  `.env.example` and the env drift check follow the new form.
- **Tests.** `test/projects/`: two mock projects with different keys behind one URL (`test/contract/multi-mock.ts`)
  checked for isolation on every surface (queries, tools, dashboard) for jobs, journal, proposals, budget counters and
  samples, errors and mappings; independent governors; writer fairness; `REQUIRE_PROJECT_FOR_WRITES`; the per-project
  read-only flag; start-up checks (wrong key, mismatched id, single-project form); the instance guard; migration 0600 on
  a v1.0.2 database built from this repository's own migrations; configuration parsing and the projects CLI. Existing
  suites now name their project.

## Unreleased: v2 phase 0 spike (9 November 2026)

A server script that checks the assumptions in [docs/PLAN-v2.md](PLAN-v2.md) against the real test world before any v2
code is built on them (PLAN-v2, section 6, session 0). It changes no application behaviour: no file under `src/` is
touched, and nothing is deployed to the running bridge.

- **`npm run spike:v2`**, with the wrapper `deploy/spike-v2.sh`. Ten checks, each reported PASS, FAIL or INFO with its
  evidence: (1) whether `createManyResources` accepts a parent minted in the same batch (and, if not, whether three
  ordered calls work); (2) search with limit 100 and 50 on a rare, a broad and a very common query, repeats per matching
  document and any hidden cap; (3) downloading three image assets through the bridge's outbound fetch guard (host,
  authentication, status, content type, length, SHA-256); (4) the Fourth Arkonan Age timeline's lanes, the first 30
  events, the raw fields of five samples and how year-only, month-range and date-range events are stored, plus the event
  schema's field list from the vendored OpenAPI spec; (5) the calendar (months, eras, formats) and LegendKeeper's own
  minute values and formatted text for sampled events, the date engine's test data; (6) the structure of the age table
  page and the Main page's index table (block kinds, header cells, run structure of a row, multi-paragraph cells, rows
  around a year-only and a range row); (7) map images and features, and whether the documented pixel formula reproduces
  the reported bounds; (8) a preview of the AI REPOSITORY tree (kinds, depth, outside count, sidebar properties of five
  articles, sibling order); (9) the Characters index, its children and grandchildren, the templates, and whether exactly
  one `[INDEX] Undetermined / Unknown` exists; (10) the asset folder tree under `Characters`.
- **Same safety rules as the soak.** It reads only `LK_SANDBOX_API_KEY` and `LK_SANDBOX_PROJECT_ID`, refuses unless the
  key's own project is exactly the sandbox project, needs `--allow-bridge-project` while the bridge serves the test
  world, uses a temporary database, and prints no secret. Every LegendKeeper call goes through the real job engine and
  governor at priority P3. **Only check 1 writes**, under one throwaway root resource that is deleted (cascade) at the
  end of the check, with a second attempt as a last safety net; the rule is enforced in code (no write outside check 1,
  only `createResource`, `createManyResources` and `deleteResource`, only under the throwaway tree), and `--skip 1` makes
  the whole run read-only.
- **Output.** The Markdown report on stdout (progress goes to stderr) and in
  `/var/lib/lk-bridge/spike/spike-v2-<timestamp>.md`, with the calendar oracle beside it as
  `spike-v2-<timestamp>-oracle.json`. Every sample is capped at 40 lines (`--sample-lines`).
- **Tests.** `test/tools/spike-v2-dryrun.test.ts` runs the whole script against the mock LegendKeeper with a stateful
  test world (`test/tools/spike-world.ts`): the guard, all ten checks and the report, the write rules, a refused nested
  batch, the clean-up after a forced failure (check 1 stopping with an error, and a failing fallback), a hidden search
  cap, and the outbound guard refusing a port or an address. `test/tools/spike-wrapper.test.ts` runs the wrapper against
  a temporary env file. CI runs both (an explicit step, as well as `npm test`), and shellchecks the wrapper with the
  other deploy scripts.

## 1.0.2 (8 November 2026): ChatGPT's `private_key_jwt` client authentication

ChatGPT's custom connector was refused at the consent page ("The application could not be verified: client metadata
document must use token_endpoint_auth_method "none""). Its client metadata document (`https://chatgpt.com/oauth/client.json`)
authenticates at the token endpoint with `private_key_jwt` (RFC 7523), signed RS256 with keys at its `jwks_uri`. The
bridge now supports that ([ADR 0021](adr/0021-private-key-jwt-client-authentication.md)). No tag is pushed from here.

**Upgrading:** deploy as usual; migration `0101_client_assertion_jti.sql` (new table `auth_client_assertion_jtis`) is
applied at start. No settings change. To fetch ChatGPT's key set the server needs outbound HTTPS to `chatgpt.com:443`,
which the document fetch already uses.

- **Metadata.** `token_endpoint_auth_methods_supported` (and the revocation equivalent) now list `private_key_jwt` after
  `none`, which stays first so Claude keeps choosing its metadata document. New
  `token_endpoint_auth_signing_alg_values_supported` (and revocation): RS256, RS384, RS512, PS256, PS384, PS512, ES256,
  ES384, ES512; never `none` or HS*.
- **CIMD validation.** `token_endpoint_auth_method` may be `none` or `private_key_jwt`. A `private_key_jwt` document needs
  exactly one of an https `jwks_uri` or an inline `jwks` of public keys; a declared `token_endpoint_auth_signing_alg` must
  be a supported asymmetric algorithm and is then the only one accepted. The non-standard
  `token_endpoint_auth_methods_supported` in a client document is ignored: it cannot make ChatGPT's client a `none`
  client. Other methods are refused with the same `client.metadata_rejected` line as before. DCR is unchanged.
- **Token and revocation endpoints.** A `private_key_jwt` client must send a valid `client_assertion` (both grants, and
  revocation) and cannot fall back to `none`; a `none` client cannot send one. Checks: signature against the client's key
  set chosen by `kid` (an unknown `kid` refetches the set once, at most once a minute), the declared algorithm, `iss` and
  `sub` equal to the `client_id`, `aud` the issuer or the token endpoint (canonical), `exp` present and at most 5 minutes
  ahead with 60 seconds of skew, `nbf` and `iat`, and a single-use `jti` kept in SQLite until it expires (so a restart
  does not allow a replay). Failures are `401 invalid_client`.
- **Key-set fetch** through the existing SSRF guard (https, port 443 unless allowlisted, public addresses, no redirects,
  4-second deadline), 64 KiB cap, cached per `Cache-Control`/`Expires` for at least 30 seconds and at most an hour,
  `User-Agent: LK-Bridge/1.0.2 (OAuth client key fetcher)`. A non-JSON answer (an HTML challenge) fails closed and is
  logged with the status or content type received. The SSRF fetcher's content-type refusal now names the type it got.
- **Logging.** `client.assertion_rejected` gives the specific reason (`no_assertion`, `bad_signature`, `wrong_alg`,
  `alg_not_allowed`, `wrong_aud`, `expired`, `exp_too_far`, `replayed_jti`, `unknown_kid`, `jwks_fetch_failed`, …),
  never the assertion. `client.jwks_fetched` and `client.assertion_accepted` record successes; `client.metadata_fetched`
  carries `auth_method`, `jwks_uri` and `signing_alg`.
- **Tests** (`test/auth/private-key-jwt.test.ts`): ChatGPT's real document shape with a local HTTPS key-set server on an
  allowlisted port and per-run RSA and EC keys; the full flow (authorise with `iss`, consent with the `chatgpt` profile,
  code exchange, refresh, revocation); every refusal; replay across a restart on the same database; key rotation; an
  HTML key-set response; Claude's and Claude Code's real documents still working with `none`.
- Docs: [auth.md](auth.md) (client authentication, ChatGPT), [auth-live-checklist.md](auth-live-checklist.md) §9,
  PLAN amendment 7.

## v1.0.1 follow-up hotfix, shipped in 1.0.2 (8 November 2026)

- **Fixed: `migrate-to-build-user.sh` always stopped at the deploy-key check** ("lkbuild cannot authenticate to
  GitHub"), even with a working key. It piped `ssh -T git@github.com` into `grep` under `set -o pipefail`, and GitHub
  ends `ssh -T` with exit status 1 even when it accepts the key. The check is now `git ls-remote <origin> HEAD`, run as
  `lkbuild` in exactly the environment `deploy.sh` uses for git (same clean environment, `PATH`, key and SSH options);
  exit status 0 passes, and on failure git's own error is printed. Nothing is removed from `lkbridge` unless it passes,
  as before. Running the script again after this fix is safe: it picks up where it stopped (the key is then already in
  `lkbuild`'s home; it completes a partly copied SSH set-up, checks the key, and only then removes the key, its SSH
  config and `known_hosts` from `lkbridge`'s home, the same files a first run removes).
- `deploy.sh` now runs git as `lkbuild` with `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=15'`, so a deploy
  fails at once instead of waiting for an SSH prompt; the migration's check uses the same setting.
- Runbook: the manual key checks use `git ls-remote … HEAD` (meaningful exit status) and say that `ssh -T` is to be read
  by its message only. Nothing else in `deploy/` used `ssh`.
- Tests (`test/unit/deploy-files.test.ts`): the script's own check runs against a stub GitHub whose `ssh -T` exits 1
  with the success message and whose upload-pack serves a real repository (passes; the old pipe fails against the same
  stub); a refused key fails with git's message; the check's environment must match `deploy.sh`'s `as_build`; no script
  relies on `ssh -T`.

## 1.0.1 (8 November 2026)

The open items of the chunk 8 hardening review ([docs/review/2026-11-hardening.md](review/2026-11-hardening.md)): F-14,
F-15, F-16, F-17, F-19 and F-21 are fixed. No tag is pushed from here; the owner creates the release.

**Upgrading the live server needs a one-off migration** (the deploy now uses a separate build user): follow
[runbook › Migrating an existing install to v1.0.1](runbook-deploy.md#migrating-an-existing-install-to-v101). From then on
deploy with `sudo /opt/lk-bridge/bin/deploy.sh`.

**Security and operations**

- **F-17: a separate build user** ([ADR 0020](adr/0020-separate-build-user.md)). `lkbuild` owns the checkout and the
  read-only deploy key and cannot read `/etc/lk-bridge` or `/var/lib/lk-bridge`; `lkbridge` can read and run the app but
  not write it. `deploy.sh` runs as root from a root-owned copy in `/opt/lk-bridge/bin` (it refuses to run from the
  checkout) and drops to `lkbuild` for git, `npm ci` and the build, and to `lkbridge` for the backup, migrations, health
  check and restart, each with `runuser` and an empty environment. New `deploy/migrate-to-build-user.sh` (idempotent,
  `--check` mode) moves an existing install. `healthcheck.sh` gains six PASS/FAIL permission checks. No new sudo rule:
  `lkbridge` keeps exactly start, stop, restart and status; `lkbuild` has none.
- **F-19: outbound port 443 only.** The CIMD document fetch, the image source fetch (every redirect hop) and the signed
  upload PUT refuse any other port, before DNS or connecting, unless the exact `host:port` is listed in the new setting
  `OUTBOUND_EXTRA_PORTS_ALLOWLIST` (default empty; a malformed entry stops the bridge at start-up).
- **F-14: the governor keeps its counts across restarts.** Every tier's recent counts (compact buckets, stamped late so
  they can only over-count) and any active 429 block are saved at most every 10 s while they change and on shutdown, and
  restored at start without anything older than the tier's window. Missing or corrupt data starts empty with a warning.
  Migration `0500_governor_counters.sql` (one new table). The governor's interface is unchanged apart from one optional
  constructor option (`persistence`); `src/lk/README.md` documents it.

**Policy and retention**

- **F-15: consent keeps an existing profile's scope** ([ADR 0019](adr/0019-consent-keeps-existing-scope.md), the owner's
  decision). An existing profile's current scope is preselected; a new profile still starts at the default (`read`). A
  change to an existing profile's scope is applied only after a confirmation page that shows the warning that it affects
  every connection on the profile, and is audited as before.
- **F-16: `proposal-prune`.** A new daily maintenance job (03:45 London, after `journal-prune` at 03:30) deletes
  executed, rejected, expired and failed proposals that finished more than `POLICY_PROPOSAL_RETENTION_DAYS` (new, default 90) days ago, with their stored pre-state. Pending, approved, executing and conflicted proposals are never pruned. Jobs,
  journal entries and audit rows keep the proposal id as text.
- **F-21:** `bridge_info`'s shared, cached project lookup now runs as the bridge's own work, so a failure there is
  recorded against `system`, not against the caller that happened to refresh it.

**Behaviour you will notice**

- Deploying is `sudo /opt/lk-bridge/bin/deploy.sh`; `sudo -u lkbridge …/deploy.sh` stops with a message. The health
  check prints twelve PASS lines instead of six. After a failed health check the deploy now says the new version is
  still running (it used to say "stopped").
- Re-approving a connection on an existing profile no longer lowers it to `read`; changing its scope asks for a second
  confirmation.
- Image URLs, their redirects, signed upload URLs and client metadata documents on a port other than 443 are refused
  (`UPLOAD_URL_REFUSED`, `UPLOAD_TARGET_REFUSED`, or a refused CIMD client) unless allowlisted.
- The Maintenance Jobs page lists `proposal-prune` (enabled); finished proposals older than 90 days disappear from the
  Proposals page and from `bridge_proposal_status` (they answer as unknown ids). One `proposal.pruned` audit row per run
  that removed anything.
- Straight after a restart the governor may make a call wait that it used to send at once (the counts it now remembers).
  The budget page shows the remembered counts at once.
- New env names (optional, commented in `deploy/env.template`): `OUTBOUND_EXTRA_PORTS_ALLOWLIST`,
  `POLICY_PROPOSAL_RETENTION_DAYS`. The env drift check mentions them until they are copied across.

**Tests changed, and why** (none weakened)

- `test/policy/mcp.test.ts`: the existing "pick an existing profile and set its scope" test now goes through the
  confirmation page, which is the new rule; six new tests cover F-15.
- `test/tools/policy-e2e.test.ts`: "every tool sends the real principal" allows exactly one exception, `bridge_info`'s
  two cached reads with the fixed system origin (F-21); every other tool is checked as before.
- `test/auth/cimd.test.ts`, `test/tools/upload.test.ts`: their local HTTPS servers listen on random ports, so their
  guards now list those exact `host:port` pairs, as `OUTBOUND_EXTRA_PORTS_ALLOWLIST` would; the address checks are
  unchanged and new tests cover the port rule.
- `test/unit/deploy-files.test.ts`: "deploy.sh refuses to run as root" became "runs only as root, from the installed
  copy" (the new design), with new tests for the per-step users and the migration script.
- `test/maintenance/*`: the registry has five implemented jobs; `test/policy/defaults.test.ts` lists migration 0500.

## 1.0.0 (8 November 2026)

The first versioned release: everything below, from chunk 0 to the hotfix, plus chunk 8's review. The owner creates the
release and its tag on GitHub; no tag is pushed from here.

### Chunk 8: independent hardening review

Findings, threat model and statuses: [docs/review/2026-11-hardening.md](review/2026-11-hardening.md). Decisions that
extend earlier ones: [ADR 0018](adr/0018-chunk-8-hardening-decisions.md). PLAN amendment 6 (the bridge stays on the test
world).

**Security and data safety**

- **F-01 (High): owner sign-in limit.** Each attempt is counted before the Argon2 check and given back on success; a burst
  of concurrent wrong passwords used to be verified in full before the limit noticed.
- **F-02: queued work follows the live scope.** Before each new step of a job acting for an agent the policy gate is asked
  again (`phase: 'execute'`); a revoked connection or a lowered scope stops the job (`POLICY_DENIED`, rest cancelled).
  Owner-approved and internal work is not asked again.
- **F-03: `deleteBlock` is guarded** against removing `unsupported` blocks in its subtree (`allowUnsupportedLoss` overrides).
  **F-06:** an `unsupported` block without an id always counts as lost (run `assignBlockIds`).
- **F-04: proposal limits.** At most 4 MiB of pre-state per proposal (cut by bytes) and 50 pending proposals per principal.
- **F-05: the `/mcp` body limit fits `UPLOAD_MAX_BYTES` as base64** (about 13.6 MiB for the default 10 MiB; it was the MCP
  SDK's 4 MiB, so base64 images over about 3 MiB never reached the tool). Fastify's 1 MiB limit never applied to `/mcp`.
- **F-07:** at scope `propose`, `lk_upload_image` is refused before a URL source is downloaded.
- **F-08:** `/api/admin` refuses requests a browser marks `Sec-Fetch-Site: cross-site` or `same-site`, reads included.
- **F-13:** `engine.stop()` releases pending `bridge_job_wait` calls, so a shutdown never waits for a long poll.

**Required changes**

- **A: the journal records every write**, not only destructive ones: operation, target (a create's new entity), resource
  and document, principal, profile, approver, job, time, capped params (upload keys redacted) and outcome. Pre-images stay
  with the destructive writes. Migration `0201_journal_every_write.sql` (indexes on `(column, id)`, and
  `write_journal_targets` for `createManyResources`). `bridge_journal_lookup` gains `principalId`, `profile`, `outcome`,
  `withPreImage` and the `before` cursor (`nextBefore`); so does `GET /api/admin/journal`; the Journal page pages with
  **Older** / **Newest** and filters by outcome and destructive writes.
- **B: the sandbox soak**, `npm run soak:sandbox [-- --writes N]` and `deploy/soak-sandbox.sh`: about 1,000 writes and a
  matching mix of reads through the real engine and governor under one throwaway root (deleted at the end), with a report
  of time, writes per minute, 429s (target zero), retries, budget waits and peak memory. Refuses unless the key's project
  is `LK_SANDBOX_PROJECT_ID`; the wrapper also refuses the bridge's own project without `--allow-bridge-project`.
- **C: the browser smoke test** runs again (`npm run test:e2e`, all four checks pass); how to run it is in the runbook.
- **D: version 1.0.0.**

**Operations**

- **F-09: request logging.** One compact `request completed` line per served request (method, path without query, status,
  time, address) through a `LogController` subclass; unmatched paths (scanner probes) get a plain JSON 404 and are logged at
  debug only. Auth events keep their levels; Fastify's error logging is unchanged.
- **F-10: env drift.** `deploy.sh` and `healthcheck.sh` warn, by variable name only, when the env file lacks a template
  variable, misses a new optional one, or keeps a removed one.
- **Restore is a script:** `deploy/restore.sh` checks the backup first, moves the live database and its WAL files aside
  (never deletes), and puts the backup in place; `test/unit/backup-restore.test.ts` backs up a live WAL database and
  restores it. The runbook gains "Soak test", "Browser smoke test" and "Memory" sections and a rollback note for 1.0.0.
- **F-18:** the systemd comment on `EnvironmentFile=` precedence is corrected (values unchanged).

**Tests changed, and why** (none weakened)

- `test/jobs/policy.test.ts` recorded every gate call; the gate is now also asked at execution, so the recorder separates
  the two phases, and a new test pins the execution calls.
- `test/policy/defaults.test.ts` lists every migration applied after 0200; it now includes 0201.
- `test/policy/no-agent-escalation.test.ts` also runs with all 89 `lk_op_*` tools (F-12). Its "no tool administers policy"
  name check matched `lk_op_revokeInvite` (a LegendKeeper invite operation, refused unless `LK_ALLOW_MEMBER_ADMIN=true`);
  per-operation tools must instead be exactly `lk_op_<registry operation id>`.

### Hotfix: claude.ai's grant types (CIMD and DCR)

claude.ai's custom connector was refused through both "Use Claude's published identity" (CIMD) and "Register
automatically" (DCR), because it lists `urn:ietf:params:oauth:grant-type:jwt-bearer` alongside `authorization_code`
and `refresh_token` ([ADR 0017](adr/0017-unsupported-client-grant-types-ignored.md)).

- **CIMD:** a document is accepted if its `grant_types` include `authorization_code` and its `response_types`, if
  present, include `code`. Other values are ignored and logged at info level (`client.grant_types_ignored`); the
  stored registration holds only the supported ones.
- **DCR:** the client is registered with the intersection of the requested and supported grant types, and the
  registration response returns the adjusted values (RFC 7591 §3.2.1). Only a request without `authorization_code`
  is refused. Requests listing, for example, `implicit` beside `authorization_code` were refused before and are now
  registered with `authorization_code` only.
- **Token endpoint:** unchanged; the JWT bearer grant, like any other, gets `unsupported_grant_type`.
- **Diagnosable refusals:** `client.metadata_rejected`, `client.registration_rejected` and `authorize.rejected` now
  carry the `field` at fault and its offending `value` (cut to 300 characters; never a secret) beside the `client_id`
  or `client_name`. DCR refusals other than redirect URIs were not logged at all before.
- Every other check is unchanged: exact `client_id`, redirect allowlist, SSRF guard, `token_endpoint_auth_method`.
- **Tests:** a fixture with claude.ai's and Claude Code's published documents, verbatim
  (`test/auth/fixtures/claude-client-metadata.ts`); claude.ai's document accepted through consent, token issuance and
  refresh, with the JWT bearer grant still refused at the token endpoint; documents and registrations without
  `authorization_code` still refused; the DCR intersection; and the new log fields.
- **Docs:** [docs/auth.md](auth.md) (grant types and refusal logging), the live checklist, PLAN amendment 5, and
  ADR 0007's status line.

### Chunk 6: maintenance framework, repository mappings, two fixes

- **Maintenance framework** (`src/maintenance/`, [docs/maintenance.md](maintenance.md), [ADR 0016](adr/0016-maintenance-and-mappings-choices.md)):
  a registry (id, name, description, schedule, enabled, implemented, last and next run) and a scheduler that keeps its
  state in SQLite. Schedules are a fixed interval or a daily time on the Europe/London clock (23 or 25 hours apart across
  the clocks change). No backlog: at most one overdue run per job after a restart. Every run goes through the job engine
  at P3 as the `system` principal with an origin naming the job; jobs that write to LegendKeeper are skipped, and the skip
  recorded, under read-only mode or a writes pause. Owner commands (enable, disable, change schedule, run now) are
  audited and evented.
  - Implemented: `budget-sampler` (every 10 s; replaces chunk 5's interim sampler, sparklines unchanged),
    `journal-prune` (daily 03:30), `proposal-expiry` (every 5 minutes; the proposal service's own timer is now off),
    `sqlite-optimise` (weekly).
  - Placeholders, not implementable: `assign-block-ids-sweep`, `tree-snapshot`, `orphan-and-link-audit`, `tag-audit`.
  - New settings `MAINTENANCE_ENABLED`, `MAINTENANCE_DEFER_SECONDS`, `MAINTENANCE_HISTORY_RUNS`
    (`src/config/maintenance.ts`). **Removed:** `ADMIN_BUDGET_SAMPLE_SECONDS` and `AdminSettings.budgetSampleMs`.
- **Repository mappings** (`src/mappings/`, [docs/archive/mappings.md](archive/mappings.md)): mapping sets (at most one active), type rules
  (subtree, template or tag → semantic type, with priority), field maps (sidebar property, infobox row, or heading/block
  → expected kind), notes and timestamps; owner CRUD (audited, evented); versioned JSON export and validated import;
  a readable summary; a read-only preview through the governor at P0. No inference engine and no MCP tool.
- **Pages:** Maintenance Jobs and Repository Mappings replace chunk 5's placeholders. Admin routes under
  `/api/admin/maintenance` and `/api/admin/mappings` keep chunk 5's owner-session, Origin and CSRF rules.
- Migration `0400_maintenance_mappings.sql`.
- **Fix: `bridge_info`** called `getProject` and `listMembers` with `{ path: … }`, which the registry rejects, so it always
  reported an unknown role and no project name. It now calls them with `{}` like the dashboard's health check
  (`test/tools/info.test.ts`).
- **Fix: member and invite operations under `propose` scope.** Checked end to end for every member and invite operation at
  every scope, with and without `LK_ALLOW_MEMBER_ADMIN` (`test/policy/member-admin.test.ts`): with it off, the three
  administrative operations were already refused with `MEMBER_ADMIN_DISABLED` at capture (the dry-run of the engine's
  guards), never captured as a proposal; the matrix now pins that. It did find a real bug with it **on**: capturing a
  proposal for `removeMember`, `revokeInvite` (and calendar writes) failed with `INVALID_PARAMS`, because the target read was
  sent with an empty `path` object. Fixed in `src/policy/proposals.ts`.
- **Changes outside chunk 6's own files** (all small; each commented in the code):
  - `src/runtime.ts`: builds and starts the maintenance scheduler and the mappings layer, stops it on shutdown, removes the
    interim sampler. `src/server.ts`: `loadMaintenanceConfig` at start-up and a `maintenanceSettings` option.
  - `src/admin/sampler.ts` deleted; `src/admin/index.ts`, `src/config/admin.ts`: sampler export and setting removed.
  - `src/admin/plugin.ts`, `types.ts`, `http.ts`: the two route groups, `maintenance` and `mappings` on `AdminRuntime`,
    status codes for the two new error types.
  - `src/jobs/engine.ts`: `recordResult` takes an optional `failure` (a failed maintenance run is a `failed` job).
  - `src/policy/proposals.ts`, `src/policy/index.ts`: the `externalExpirySweep` option; the empty-`path` fix above.
  - `src/mcp/tools/bridge.ts`: the `bridge_info` fix.
  - `src/config/index.ts`: one export line. `vitest.config.ts`: the two new test directories.
  - Tests: `test/admin/helpers.ts` (scheduler off by default, `maintenance` option), `test/admin/data.test.ts` (interim
    sampler tests removed; the job is tested in `test/maintenance/`), `test/policy/helpers.ts` (`externalExpirySweep`),
    `test/policy/defaults.test.ts` (migration 0400 is applied too), `test/ui/pages.test.tsx` and `test/e2e/dashboard.spec.ts`
    (the placeholder expectations), `test/e2e/server.ts`.
  - `ui/src/app.tsx` (routes, nav), `ui/src/pages/placeholder.tsx` deleted, `ui/src/styles.css` (one rule).
  - Docs: `docs/dashboard.md`, `.env.example`, and `deploy/env.template` (chunk 7a's test requires it to list every
    `.env.example` variable: `ADMIN_BUDGET_SAMPLE_SECONDS` out, the three `MAINTENANCE_*` in).

### Chunk 7a: deployment files and the runbook

No application behaviour changed. Everything is under `deploy/`, `docs/`, `test/unit/` and the CI file.

- **`deploy/`**: `install-node.sh` (private Node 24 LTS under `/opt/lk-bridge/runtime/node`, version pinned and
  overridable, SHA-256 checked against `SHASUMS256.txt`, idempotent), `lk-bridge.service` (hardened, `TimeoutStopSec=45`
  for the engine's 20 s drain), `Caddyfile.lk-bridge` (one site block; `flush_interval -1`; no redirects, rewrites,
  `encode` or headers), `deploy.sh` (stop-to-drain, pre-deploy backup, fast-forward only, `npm ci`, build, migrate, start,
  health check; `--current` for rollback), `backup.sh` with `lk-bridge-backup.service` and `.timer` (04:15 Europe/London,
  integrity-checked, gzip, 14 nightly copies kept), `healthcheck.sh`, `sudoers.lk-bridge` (four `systemctl` commands for
  `lk-bridge`), `env.template`, and helpers `lib.sh`, `lk-run.sh` (runs the owner CLIs with the private Node and
  `DB_PATH`) and `sandbox-test.sh`.
- **`npm run test:sandbox` cannot read the bridge's env file** (vitest loads no env files, and the file is not safe to
  `source`). `deploy/sandbox-test.sh` reads only `LK_SANDBOX_API_KEY` and `LK_SANDBOX_PROJECT_ID`, exports only those, prints
  neither, and refuses to run if they equal the production key or project id.
- **[docs/runbook-deploy.md](runbook-deploy.md)**: the step-by-step deployment for this server, with every `sudo` step marked.
  [ADR 0015](adr/0015-deployment-layout.md) records the departures from PLAN §9 (private Node, `/opt/lk-bridge/app`,
  stop-to-drain because the admin API accepts only the owner's browser session).
- **Tests:** `test/unit/deploy-env-template.test.ts` derives the variables the config loaders read and require from the
  zod schemas and checks `env.template` has them all, holds only the documented production defaults and no secret;
  `test/unit/deploy-files.test.ts` checks the scripts (strict mode, executable, shellcheck when installed), the sudoers rule,
  the units (and `systemd-analyze verify` when available) and the Caddy block. CI runs `shellcheck -x deploy/*.sh`.

### Chunk 5: dashboard, admin API and live stream

- **Dashboard** at `/ui` (`ui/`, Vite + React, TypeScript strict, light and dark, bundled with no external fonts or
  scripts): Overview, Jobs (live progress, history, filters by status, origin, profile and principal, detail with steps,
  attempts, request ids, artefacts and the `uncertain` flag, controls), Errors (grouped, detail with the full LegendKeeper
  body and a request-id copy button, mark resolved), Request Budgets (a gauge per tier, upload as "reactive only", 24 h
  sparklines, observed-against-modelled drift, queue depth, editable reserve floors), Concurrent Writers (slots, locks,
  waits, `WRITERS_MAX`, pause, drain, writes per minute), Proposals (readable diffs, approve, reject with a reason, bulk,
  conflicted proposals reject-only), Clients & Access (profiles, scopes with a confirmation when raising, default scope,
  grants and PATs by profile with last use and revoke, PAT creation shown once), Journal (view only), Settings (every
  change confirmed and audited), and placeholder pages for Maintenance and Repository Mappings ("Coming in a later chunk").
- **Admin API** `/api/admin/*` and the **live stream** `/api/admin/stream` (`src/admin/`,
  [docs/dashboard.md](dashboard.md), [ADR 0013](adr/0013-dashboard-and-admin-api.md)). Owner session only (OAuth tokens
  and PATs are never accepted), Origin and CSRF on every state-changing request, strict CSP and security headers on `/ui`,
  every change through the owner commands, engine controls or runtime settings functions (audited, evented), secrets
  redacted. The stream has heartbeats, `Last-Event-ID` replay and `resync`.
- `npm run build` now builds the UI too (`ui/dist`, served at `/ui` with an SPA fallback); `npm run test:e2e` is an opt-in
  Chromium smoke test; `typecheck` also covers `ui/` and `test/ui/`. React, Vite and the test tooling are dev
  dependencies.
- **Interim budget sampler** (`src/admin/sampler.ts`): every 10 s `engine.recordBudgetSample(governor.snapshot())`,
  stopped on shutdown. Chunk 6 replaces it with the `budget-sampler` job.
- New settings `ADMIN_STREAM_HEARTBEAT_SECONDS`, `ADMIN_STREAM_REPLAY_EVENTS`, `ADMIN_BUDGET_PUSH_SECONDS`,
  `ADMIN_BUDGET_SAMPLE_SECONDS` (`src/config/admin.ts`).
- **Changes outside chunk 5's own files** (all small and additive unless noted):
  - `src/auth/http.ts`, `src/auth/pages.ts`: `Referrer-Policy: same-origin` on the sign-in, consent and sign-out pages.
    **Bug fix:** under `no-referrer` a browser sends `Origin: null` on form POSTs, so owner sign-in was refused in a real
    browser ([ADR 0014](adr/0014-auth-pages-referrer-policy.md)).
  - `src/lk/governor/governor.ts`: `setReserveFloors()` (floors change live; `settings` is now a getter).
  - `src/jobs/journal.ts`: an optional `id` filter on `journalLookup` (the journal detail view).
  - `src/runtime.ts`: applies stored dashboard settings, starts and stops the sampler, exposes `config` and `envConfig`.
  - `src/server.ts`: mounts the admin plugin (`admin` option), `loadAdminConfig` at start-up.
  - `src/config/index.ts`: one export line. `tsconfig.json`, `vitest.config.ts`, `package.json`, `.gitignore`,
    `.prettierignore`: UI build, typecheck and test wiring.
- **Known issue found, fixed in chunk 6:** `bridge_info` called `getProject` and `listMembers` with `{ path: … }`
  parameters, which the registry rejects (`INVALID_PARAMS`), so it always reported an unknown role and no project name.

### Chunk 2b: identity, scopes and proposals

- **Integration with chunk 3** (merged from `main`):
  - `createRuntime` builds the policy layer and passes the live gate and the proposal sink to the engine
    (`policy.attach(engine)` after start); new `createBridge()` in `src/server.ts` is the boot path `main` runs, so the
    runtime and the HTTP server share one policy layer. Every engine-backed tool uses `mcpOrigin(ctx, tool)` (chunk 3's
    placeholder `principalFor` is gone).
  - Visibility: `bridge_job_status`, `bridge_job_wait`, `bridge_job_cancel`, `bridge_result_page` and
    `bridge_errors_recent` show only the caller's own work; another principal's id answers like an unknown one.
    `bridge_journal_lookup` shows every principal's entries with principal, profile, approver and `mine`; job ids on
    your own entries only.
  - Uploads are not proposable: at `propose`, `lk_upload_image` and raw `createImageUpload` / `createImageAsset`
    are refused before anything is sent.
  - `UPLOAD_PUT_TIMEOUT_MS` (default 120000, 5000-600000, validated at start-up): the signed-URL PUT's own per-attempt
    deadline; `governor.execute` takes an optional `timeoutMs` (**interface addition** in `src/lk`).
  - `bridge_info` reports the caller's `profile`, `scope` and `canWriteAs`.
  - Hidden write tools stay callable so a direct call gets the read-only message; only `tools/list` is filtered.
  - Member admin is refused by the engine guard (`MEMBER_ADMIN_DISABLED`), not the gate, so agents see that code.
  - List summaries over 24,000 characters reduce items to id, name, type and parent: `listResources` at limit 100
    stays inline (it had become a stored handle). Measured default results: getDocumentBlocks on a 3,000-block page
    about 2,300 tokens, listResources at 100 about 3,900, search at 100 about 1,100 (`test/tools/result-size.test.ts`).
  - The proposal tools return compact JSON with the budget footer, like every tool; `proposal_captured` results
    carry the summary and point to `bridge_proposal_status`.
  - ADR renumbered: live policy evaluation is ADR 0012 (chunk 3's tool layer keeps 0011).

- `src/policy` ([docs/policy.md](policy.md), [ADR 0012](adr/0012-live-policy-evaluation.md)): profiles
  (`agent_profiles`: label, kind `claude` · `chatgpt` · `claude-code` · `other`, scope), scopes `read` · `propose` ·
  `write`, the default scope for new connections (`read`), and the audit log. Migration `0300_policy_init.sql` adds
  the tables and a `profile_id` on auth codes, grants and PATs; grants and PATs from before this chunk move to a
  `legacy` profile at `read`.
- The real `PolicyGate` (`LivePolicyGate`), evaluated live (≤ 1 s cache, cleared on any change): `read` denies writes
  with a clear message, `propose` turns writes into proposals, `write` allows; member admin refused unless
  `LK_ALLOW_MEMBER_ADMIN=true`; `system` allowed except on MCP origins; unknown, revoked or expired principals denied.
- The real `ProposalSink` (`ProposalService`): capture with validation, dry-run guards and governed reads of each
  target (version, fingerprint, pre-state); one proposal per request; compare-and-set states (`pending`, `approved`,
  `rejected`, `conflicted`, `expired`, `executing`, `executed`, `failed`); approval re-reads and detects conflicts,
  then submits a `batch_ops` job (stop on error) as the proposer with `approvedBy: 'owner'` and a single-use approval
  token bound to the proposal, so approval never loops and cannot be forged; restart reconciliation; expiry timer
  (`POLICY_PROPOSAL_EXPIRY_DAYS`, `POLICY_EXPIRY_SWEEP_SECONDS`); rejection with a reason.
- Owner command layer (`createPolicy().commands`, `actor: 'owner'`): profiles, scopes, default scope, connections
  (list, move, revoke), proposals (list, detail with diff data, approve, reject, bulk). Audited and evented; not
  reachable from MCP.
- Agent tools `bridge_proposal_status` and `bridge_proposals_mine` (read; own proposals only).
- Auth: the consent screen offers profile and scope (suggested from the redirect host; `read` preselected; the client
  name marked untrusted); grants and their tokens inherit the profile; `CallerIdentity.principalId`;
  `npm run pat -- create --profile <label> [--scope …]` and the profile in `list`.
- MCP: `McpToolProvider.access` (`read` | `write`), `ctx.principal` / `ctx.scope` in tool handlers, per-principal
  `tools/list`, call-time refusal of write tools for `read` connections; `buildServer({ policy })`.
- **Interface changes (src/jobs):** `JobOrigin.approval` (opaque), `ProposalCaptured.summary`, sink `JobsError`s are
  passed through, `policy` and `proposal` events on `JobEngineEvents`.
- Config: `src/config/policy.ts` (`loadPolicyConfig`).
- Tests: `test/policy/` (scope matrix over all 89 operations, live changes, capture without writes, exactly-once
  approval including double approval and crash/restart, conflicts, the unsupported-block guard at execution, partial
  failure, expiry, read-only and paused approval, forged approvals, tool lists per scope, consent, the `legacy`
  migration, PAT profiles, and an escalation test over every registered MCP tool). Chunk 4 tests updated for the
  consent fields and per-scope tool lists.

### Chunk 3: operation coverage, MCP tools, result shaping and image upload

- **Tools** (`src/mcp/tools/`, reference in `docs/tools.md`, ADR 0011): `lk_api_list_operations`, `lk_api_describe_operation`, `lk_api_read`, `lk_api_write`, `lk_api_batch`, `lk_api_paginate_all`, `lk_upload_image`, and `bridge_info`, `bridge_budget`, `bridge_estimate`, `bridge_job_status`, `bridge_job_wait`, `bridge_job_cancel`, `bridge_errors_recent`, `bridge_journal_lookup`, `bridge_result_page`; optional `lk_op_<operationId>` (89) with `MCP_EXPOSE_PER_OP_TOOLS=true`. Every tool has an `access` tag and annotations; reads are `readOnlyHint: true`, writes `false` (`lk_api_write` and `lk_api_batch` are `destructiveHint: true`).
- Result shaping: budget footer on every result; summaries by default and `detail: "full"`; results over `MCP_RESULT_MAX_CHARS` (40,000) become artefact handles paged by `bridge_result_page`; typed errors. The MCP server `instructions` carry the agent guidance.
- Image upload: new job kind `upload_image` (createImageUpload, signed-URL PUT, createImageAsset) with one custom step type; SSRF-guarded PUT and URL source; `UPLOAD_MAX_BYTES`, `UPLOAD_ALLOW_URL_SOURCE`, `UPLOAD_FETCH_TIMEOUT_MS`; crash recovery.
- Wiring: `src/runtime.ts` builds governor, LK client, engine (restart-resume before the endpoint opens) and tools; `src/server.ts` uses it, passes the MCP `instructions`, and drains the engine before closing HTTP and the database on SIGTERM.
- **Interface changes outside the tool layer** (flagged for review): `src/jobs`: `SubmitRequest` gains `UploadImageSubmit`; `createJobEngine({ customSteps })`; `engine.recordResult(...)`; `UPLOAD_PUT_STEP` and the custom step types are exported; `JobsRepo.setStepParams` and `stepResult`. `src/lk`: `defaultTransport` is exported (the platform fetch under the governor). `src/mcp/server.ts`: optional `access?: 'read' | 'write'` on `McpToolProvider`. `.env.example`: the new setting names.
- Tests (`test/tools/`): all 89 operations through `lk_api_read` / `lk_api_write` against a mock LK answering from the OpenAPI spec; the official MCP client end to end with a PAT; read/write refusals and engine guards; uploads (success, SSRF, size and type, backoff, crash and resume); tool counts with per-operation tools off and on. `npm run test:sandbox` has an opt-in smoke script (`test/sandbox/`), dry-run against the mock in `test/tools/sandbox-dryrun.test.ts`.

### Chunk 2 follow-up: principals, policy hooks and batch-create recovery

- Principals: `origin.principal` (`{ principalId, profile, label }`, default `SYSTEM_PRINCIPAL`) and optional
  `origin.approvedBy`. `principal_id` and `profile` are stored on jobs, errors and journal rows (`approved_by` on jobs
  and journal rows; migration `0200_jobs_init.sql` edited in place, as it was never deployed), shown in views, the
  `step` event and writer slots, and filterable in `listJobs`, `listErrors`, `listErrorGroups` and `journalLookup`.
- Policy hooks (no policy store or proposal workflow yet): an injectable `PolicyGate` (`allow` / `deny` / `propose`;
  default allows everything) asked about every operation, reads included, at entry of `run` and `submit`, before
  anything is queued. Batches are evaluated up front (any deny denies the batch; any propose makes one proposal).
  Deny throws `PolicyDeniedError` and records an error with classification `policy`; propose calls an injectable
  `ProposalSink` and returns `{ status: 'proposal_captured', proposalId }` (the default sink treats propose as deny).
  A gate that throws counts as a deny.
- **Interface change:** `engine.submit` is now async and may resolve with `proposal_captured`.
- `createManyResources` recovery: LK's batch create is not atomic, so after an ambiguous outcome every minted id is
  verified and only the missing items are re-submitted, with their same ids, as a new step inserted to run next. The
  step is `uncertain` only when verification cannot complete (it was: first and last item checked, partial =
  uncertain). A budget wait during verification now parks the step and keeps it ambiguous.
- ADR 0010: answers to the request-id and block-version questions from LK's spec (to be confirmed by chunk 3's sandbox
  script); batch recovery updated.
- Tests: `test/jobs/policy.test.ts`, `test/jobs/batch-recovery.test.ts` (including a batch half-created at a crash);
  the stateful LK model can fail a batch part-way.

### Chunk 2: persistence, job engine, writers, locks, journal and guards

- `src/jobs`: the job engine (`createJobEngine`). Every LK call runs as a persisted step through `lk.call` /
  `governor.execute` (one request per call, `jobId` passed for fair round-robin). Job kinds `single_op`, `batch_ops`
  (`stopOnError` or `continue`) and `paginate_all` (one governed call per page, items in a pageable artefact with
  item, page and size caps). Interface in `src/jobs/README.md`.
- `engine.run(op, params, { priority, origin })`: single reads inline (not recorded), single writes inline as one-step
  jobs; queued with `{ jobId, status: 'queued', eta }` when the estimate exceeds 20 s or writes are paused.
  `engine.wait(jobId, ms)` is bounded at 25 s.
- Idempotency keys `lkb.{jobId}.{stepNo}.{attempt0}`, reused across retries and restarts. Client ids (cuid2 shape) are
  minted for every create that accepts one and persisted before the first send.
- Restart-resume with verify-before-resend for each operation family; `governor.execute` `verify` hooks for 412,
  `DUPLICATE_ID` and `NOT_FOUND` after ambiguous retries. New step status `uncertain` (job ends `failed` with
  `uncertain: true`) when an outcome cannot be established without risking a duplicate (ADR 0010).
- `BudgetWaitError` parks a job in `waiting_budget` with a persisted resume time; resumes automatically, also after a
  restart. `waiting_lock` while a step waits for its lock.
- Writer pool (`WRITERS_MAX` 1–8, live and persisted), in-process FIFO locks per document, resource, parent, calendar
  and asset, with lock-before-slot ordering (no deadlock).
- Guards (PLAN §4): `If-Match` read immediately before versioned writes (caller versions honoured; 412 is a typed
  `VersionConflictError` with the current version, never retried); the unsupported-block guard on
  `replaceDocumentBlocks` / `replaceBlock` (nested included, `allowUnsupportedLoss: true` to override), sharing one read
  with the version and the journal pre-image; cascade confirmation; member-admin refusal; read-only mode with a
  persisted runtime override.
- Write journal with pre-images, `journalLookup(filter)` and `pruneJournal` (30 days or 2 GB). No rollback in v1.
- Controls: pause all writes (persisted), drain, cancel, pause and resume a job, retry a failed step.
- Errors table (every failed call with status, LK code, `errors[]`, `requestId`, retryable, classification), grouped by
  fingerprint with count, first and last seen and a resolved flag. Event emitter and query layer for chunk 5;
  `recordBudgetSample(snapshot)` for chunk 6's sampler.
- `src/config/jobs.ts` (`jobsSettingsFrom`, `defaultJobsSettings`), exported from the config index. Migration
  `0200_jobs_init.sql`: `jobs`, `steps`, `job_artifacts` (+ `job_artifact_items`), `errors`, `budget_samples`,
  `write_journal`, `runtime_settings`.
- Per-operation engine metadata for all 89 operations (`src/jobs/op-meta.ts`). The generated registry already carries
  `risk`, `concurrency` and `versioned` for every operation, so no registry overlay was needed.
- Test support outside `src/jobs`: chunk 1's mock LK takes an optional `respond` state model (`test/contract/mock-lk.ts`;
  default behaviour unchanged, and LK's rule that 400/401/403/404 and 5xx are not stored for idempotency replay is now
  applied); `vitest.config.ts` includes `test/jobs`.
- Tests: `test/jobs/` (crash-resume with no duplicates for creates, deletes, versioned and key-only writes; guards;
  locks and slots; controls; budget waits across restarts; job kinds; metadata for all 89 operations).
- ADR 0010 (verification families, the 23-hour window, `uncertain`, write holds, lock keys).

### Chunk 4 follow-up: ChatGPT support and review fixes

- ChatGPT is a supported client (OAuth only; ADR 0008). Redirect allowlist adds `https://chatgpt.com/connector_platform_oauth_redirect` and `https://chatgpt.com/connector/oauth/<id>`. `OAUTH_EXTRA_REDIRECT_URIS` adds exact URIs without a code change (validated at start-up; replaces the never-deployed `AUTH_EXTRA_REDIRECT_URIS`). Refused and registered redirect URIs are logged in full. `https://chatgpt.com` joins the default `/mcp` Origin allowlist.
- RFC 9207: `iss` is on every authorization response (success, denial and every error redirect) and equals the metadata `issuer`; tested for each kind.
- Scopes: `openid` and `email` are never advertised; requesting them is ignored at the authorization endpoint and now also on refresh (previously `invalid_scope`).
- DCR (and CIMD) client registrations are never expired or pruned; only explicit deletion removes them (was: unused DCR clients pruned after 24 hours).
- Tool seam: explicit `McpToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`); `title` also sent as `annotations.title`; contradictory hints refused; `bridge_info` fully annotated as read-only.
- Refresh-token grace window (`AUTH_REFRESH_GRACE_SECONDS`, default 10; ADR 0009): a just-rotated token presented again within the window gets the same successor tokens; outside it reuse still revokes the grant.
- `TRUST_PROXY` (default `loopback`): `request.ip`, the login rate limit and the logs use the real client address from `X-Forwarded-For`; trusting every address is refused.
- Tests: `test/auth/chatgpt.test.ts` (ChatGPT-style DCR and CIMD flows, `iss` everywhere), `test/auth/grace.test.ts`, TRUST_PROXY and annotation tests, five-year client retention.
- `npm audit` triaged (`docs/dependency-audit.md`): one dev-only `minimatch` advisory via ESLint, unreachable, no non-breaking fix; production has none.
- Docs: ADRs 0008 and 0009 (ADR 0007 marked partly superseded), ChatGPT sections in `docs/auth.md` and `docs/auth-live-checklist.md`, PLAN amendments (7 November 2026).
- Rebased onto `main` after chunk 1.

### Chunk 4: MCP transport and OAuth 2.1 authorization server

- `/mcp`: Streamable HTTP through the MCP TypeScript SDK v2 (`createMcpHandler` + `toNodeHandler`), serving the 2025-era stateless protocol and the 2026-07-28 protocol. A bearer gate answers `401` with `WWW-Authenticate: Bearer resource_metadata="…"`, never redirects, validates `Origin`, and accepts OAuth access tokens or personal access tokens from the `Authorization` header only.
- Tool seam (`src/mcp/server.ts`): `McpToolProvider`, `registerTools(server, deps)`, and a stub `bridge_info` tool. Chunk 3 passes its tools to `buildServer({ tools })`.
- Authorization server (`src/auth`): RFC 9728 and RFC 8414 metadata (both paths each), Dynamic Client Registration, Client ID Metadata Documents fetched through an SSRF-hardened HTTPS client with HTTP-cache lifetimes, authorization with mandatory PKCE S256, RFC 8707 `resource` with canonical audiences, RFC 9207 `iss`, form-encoded token endpoint, rotating refresh tokens with reuse detection, `401 invalid_client` for unknown clients, RFC 7009 revocation.
- Owner login and consent: Argon2id password, optional TOTP, `__Host-` session cookie, CSRF tokens, `Origin` checks, login rate limits. The consent page shows the client, the scopes and the redirect host, with a warning for loopback-only clients.
- Personal access tokens (shown once, stored hashed) and `npm run pat`; `npm run setup:owner` prints the owner hash and optional TOTP secret.
- Auth audit events in the log, with no tokens, codes or passwords.
- `src/config/auth.ts`: zod-validated auth environment (`BRIDGE_PUBLIC_URL`, `OWNER_*`, `SESSION_SECRET`, `JWT_SIGNING_KEY`, optional `AUTH_*`).
- New shared infrastructure: `src/db/open.ts`, the migration runner `src/db/migrate.ts` (`npm run db:migrate`), migration `0100_auth_init.sql` (`auth_*` tables), and the composition root `src/server.ts` (`npm start`, `npm run dev`).
- Tests (`test/auth`, 200+ cases): a scripted OAuth client end to end, negative tests for every requirement, a real HTTPS CIMD server, and the official MCP SDK client's OAuth flow. The MCP Inspector CLI completed both PAT and OAuth flows.
- Docs: `docs/auth.md`, `docs/auth-live-checklist.md`, ADRs 0006 and 0007.

### Chunk 1: LegendKeeper client and Rate Governor

- `src/lk/governor`: the single gateway to LegendKeeper. Exact sliding-window counters for all eight counted tiers
  (write, key and project tiers plus `createManyResources` items), reactive-only upload tier, priority classes
  P0 to P3 with configurable reserve floors, FIFO per job with round-robin across jobs, write pacing (500 ms,
  stretching to 1.2 s past a projected 3,000 writes/hour), header capture on every response with snapping of
  the reported tier, 429 handling with Retry-After, refunds for requests LK never counted, and an in-flight cap.
- Retry matrix from PLAN §5.3 as a pure, tested function, including `verify` hooks for ambiguous retried writes
  and `BudgetWaitError { tier, retryAtMs }` for long waits.
- `BridgeLkError` with LK `code`, `requestId`, `errors[]`, `retryable`, `ambiguous` and a classification; the
  whole LK error catalogue is mapped by code.
- `createLkClient`: `@legendkeeper/sdk` 4.1 on the governed fetch (`maxRetries: 0`, `idempotencyKeys: false`),
  plus a registry-aware `call`. Guards: no LK request outside `execute`, one request per call, `If-Match`
  required on versioned writes.
- `governor.estimate(...)`, `formatBudgetFooter(...)`, `governor.snapshot()` and `sample` / `throttled` /
  `budget-wait` events. Injectable clock (`FakeClock` for tests).
- `idempotencyKeyFor(jobId, stepNo, attempt0)` and `costSpecFor(op, input)`.
- `src/config/lk.ts`: governor settings derived from the existing env config, plus code-level retry defaults.
- Tests: unit tests for every part above; a Fastify mock LK and contract tests (1,000-call workload at published
  and tight limits with an injected 429, a harness self-check, and fault injection through the real SDK).
- Interface documented in `src/lk/README.md`.

### Chunk 0: repository bootstrap and spec ingestion

- Scaffold: TypeScript strict ESM, ESLint (type-checked), Prettier, Vitest, `.nvmrc`, `.gitignore`, `.env.example` (names only).
- CI (`.github/workflows/ci.yml`): typecheck, lint, format, registry up-to-date, spec drift, tests, build.
- Vendored LegendKeeper OpenAPI spec (SDK 4.1.0) and `scripts/gen-registry.ts`, which generates the 89-operation registry.
- `scripts/check-spec-drift.ts`.
- Config loader (`src/config`) covering the PLAN defaults, with strict env parsing.
- ESLint guards for the governor-only rule (no raw `fetch`, no LK host literals outside `src/lk`).
- ADRs 0001 to 0005, including the MCP SDK pin (v2).
