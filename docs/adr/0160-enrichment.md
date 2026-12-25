# ADR 0160 - Enrichment history and checks against later changes

**Proposed, 20 December 2026.** The owner wants to spend agent quota on the pages that need attention. Extends [sweep handouts](0121-w4b2-primary-and-nightly-sweeps.md), [checklists](0146-e1-enrichment-checklists-in-the-bridge.md), [live views](0154-live-entity-pages.md), [workstreams](0155-owner-workstreams.md) and [application order](0157-revision-history.md).

## Credit

Migration 0043 adds a history of outcomes, holds, owner flags and pointers into the existing immutable type definitions. For each type, track the last version to change the checklist separately from the last to change fields, lives or lifecycle stages. Start at the version in force on migration. A label alone leaves both unchanged. A revert that changes the checklist or fields advances the corresponding version.

The unit of work is the page, including its lives. A handout captures the wiki's latest applied sequence in the same immediate transaction as selection, reservation and reading. That sequence covers both the page and its neighbours. A single-use token belongs to one page, connection and wiki for six hours. Return it with `wiki_enrichment record`. Cite only your own applied revisions that touched the page or a life after handout. Keep credit at handout and exclude the exact citations, so an unseen change remains due even between two cited edits.

A completed check closes the reasons seen at handout. Partly and skipped require a sentence explaining what remains or why. Keep these attempts in history and offer the note and previous workstream to the next agent. Keep the last completed baseline where one exists. The first partial attempt gives an initial point from which to report later changes. Owner flags apply to the individual page or to the current members of a type. Each page clears independently on completion. An instruction given after handout survives. Removing a type flag preserves individual requests.

## Selecting and checking

Start with `wiki_enrichment next`. With a type, an optional workstream attributes the run. With a workstream alone, use the pages its applied revisions touched, as in Workstreams. Return up to five by default, twenty at most. Give priority to owner flags, then never enriched and unfinished pages, own changes, checklist changes and finally connected checks. Within a group prefer older attempts. `status` counts each page once per reason, even for several changed neighbours. Total due includes never enriched pages.

Use the historical subjects in `revision_entities` for edits, including departures and deletions. Follow current indexed references and typed links in both directions. Resolve documents and facts to their owners and lives to their person. Only participants of the same event or relationship share a direct connection through that record. Never propagate a due state. A connected-only handout asks for agreement with the supplied change. It gives the revision and summary, a combined diff of up to twelve affected items per neighbour, a truncation indicator and the mentioning passages. Compare old type definitions with the current ones to show added checklist lines, new and altered fields, removals and new stages.

Browse and the type lists share the same reader. The entity page shows history and links to Review. Overview lists counts and links to the inference report. The existing replayable wiki stream refreshes mounted views. Enrichment metadata makes no canon revision.

## Meaningful changes

Read the before and after images for each affected page within a revision. Skip housekeeping, start-up and repair authors of the form `bridge (…)` and text changes confined to dashes or spacing. This includes the [separator dash pass](0159-wiki-dashes.md). Versions still advance when a pass changes a type. A pass alone cannot make the type due.

An edit to the page itself counts even when it changes only a note, a source, a name kind or a document title. Tags carry no page content. Treat assigning categories to several events in one revision as mechanical, including on Revert. A single category edit stays local to its event. Other changes in a batch keep their own effect.

For a neighbour, compare prose and descriptions, names, lives, identity, relationships, participation, dates and places. Ignore changes to classification, sources and notes alone in either direction. Use the same selection for the handout diff. For example, moving one event to another year in a batch of category edits gives its participants a date check. The other events produce no checks.

## Existing work

The once-only `enrichment-workstreams` upgrade reads workstreams whose titles begin with “Enrichment:”. It matches type keys and labels, singulars, plurals and lists, or resolves one entity by name. Ambiguous or unknown subjects give no credit. Revision summaries alone give none. Use the last applied subject revision and its author and time, retaining the stream's citations. Exclude incidental work on other subjects, link-only edits and stubs created in the stream. An open stream gives partial credit only.

For a closed, unnumbered type stream with a recorded close and no indication of unfinished work, infer unchanged coverage for other members already present at close. Use the last application sequence at or before that time. A numbered batch or range cannot prove which untouched members belonged to it. Hand-offs are free text. The pass recognises common expressions of unfinished work and the older journal's close sentences. It logs record counts by type and kind and the number of pages still without a record.

On Overview, **Review inferred records** groups these inferences by workstream and type. Clearing a page removes its inferences across workstreams. Clearing a workstream removes only its inferences. Cancel affected handouts, keep direct records, and leave the upgrade marked complete. A page without remaining history returns to “Never enriched”.

## Amendment of 20 December 2026 · Stored due reasons and grouped checks

Migration 0044 adds a replaceable row per page. The type counts, state, priority and reasons come from this index. A revision leaves a pending id in its transaction. Only after commit does the background task expand the affected subjects to their current neighbours, using the same journal filter as the check. Changes to links and references also retain the departing endpoints. Type definition changes invalidate that type's pages when the checklist, fields, lifecycle or lives change. Flags, records and cleared inferences queue their pages directly. A rollback leaves no work.

The wiki runtime rebuilds after the start-up passes, retaining the previous rows until replaced. It logs the elapsed time and yields between slices (see the amendment below). Counts can lag a write while the queue drains. The dashboard receives an enrichment event when the rows change. Overview combines live updates over three seconds per tab and asks for the affected parts together. A handout rechecks only its selected pages inside the reservation transaction.

Group own changes once per page and connected changes once per neighbour. Keep the uncited revision ids in application order and the latest id for the summary. Each neighbour gets one diff of up to twelve items, from the credited application sequence to the present. Edits that cancel each other leave no difference. The type list shows at most three reasons and the number left. Expand a reason on the entity page for links to Review.

## Amendment · Enriching a subject and its circle (FB-114)

Record the subject and its circle in one workstream. When checking own content or connections, ignore agent revisions in the workstream of the page’s latest record. Compare the workstream ids for each page, even when its completed baseline is older. The order of recording and editing makes no difference, nor does closing the workstream. Two missing ids never match. Owner edits, sweep fixes and edits in other workstreams retain the usual checks. Recheck fixes when the sweep identifies them. Owner flags remain independent. Apply the same workstream check to retyping and checklist revisions so they cannot reintroduce a suppressed edit.

The existing start-up rebuild replaces stale reasons in batches. Log the number of previously due pages that become enriched as `noLongerDue`.

Show a current handout as **In progress** with the connection and expiry on the type list, entity page and in `status`. Exclude it from due and reason counts. Keep calculating reasons underneath so recording can account for intervening edits and releasing or expiring the handout reveals the current state.

## Amendment · Keeping the due drain responsive

The watchdog names the due task, the revision or page batch and its elapsed time. This includes time waiting for the reader. Measure main-thread stalls separately with a timer through application and the entire drain.

Use the bridge’s 20 ms slice for seeding the rebuild, expanding a revision, walking neighbours and saving results. Keep the revision pending until the last slice commits. Size the next page query from the time the previous one took. A single page with thousands of connections can take seconds, so run the graph and journal queries on a worker with its own read-only connection. In-memory fixtures share their sole connection.

Only the main thread writes. Take pages off the dirty queue before dispatch so another change can queue them again. Skip a result if its page has reappeared, and restore the batch on failure. A restart still rebuilds every page. The synchronous recheck at handout stays in its reservation transaction.

## Amendment of 21 December 2026 · Finishing a type and checking its circle

The owner reported that Polities and Characters could reopen each other indefinitely. FB-114 covered work within one workstream. The owner's decision replaces that test across all workstreams.

Work `wiki_enrichment next` until empty. A page is due only if it has never been enriched, has an outstanding owner flag, needs a changed checklist or fields, or has a meaningful edit of its own from the owner, an ordinary chat or an answer carried out. Partial and skipped attempts keep their notes and leave the previous credit in force. They add no reason of their own. Ignore classification alone, including a single event category or name kind, sweeps, housekeeping and start-up passes.

A workstream that uses `next` or `record`, or has a title beginning “Enrichment:”, counts as enrichment throughout. Reconsider earlier revisions when a run is identified. Every revision in it is exempt from own-content reasons, including edits to the subject's circle. A change to the type's checklist or fields still applies independently.

### Checks

Keep a separate check for each page and changed neighbour. Ordinary edits use the meaningful neighbour changes above. For enrichment and cited check fixes, only a change to the words of prose or a description qualifies. Adding a fact, link or participant from canon leaves the circle alone. Merge revisions in application order and use the same combined diff and mentioning passages as before.

Use `wiki_enrichment checks`, optionally with a type. Reserve the oldest pairs first for six hours on the same connection and wiki. Compare the supplied change with the passages. Use `resolve` with the handout or the entity. If holding several checks for that entity, add the neighbour or use the token. Give outcome `consistent` or cite your own applied fixing revisions to the page or its lives since handout. Only the selected pair advances to the handout sequence. Later edits survive, including during a reservation. Enrichment credit and check resolution advance independently.

Overview and the type list show enriched, due (including never), never and a separate link to the checks. A completed type shows **Enriched** even with open checks. The page lists its checks beside its enrichment history.

### Conversion

Migration 0047 saves the existing connected groups and their baselines once, with the application sequence at conversion. Start new checks after that sequence or the page's creation, whichever is later. If a page enters the index with an imported history, respect its initial completed coverage too. Store the handout token on new records so no interactive completion can move that starting point. The sliced start-up rebuild recomputes own reasons from the journal, retaining ordinary edits in mixed groups. Log the number of converted checks as `checksCreated` alongside `noLongerDue`. Retain resolved handout sequences across rebuilds so the conversion cannot reopen a check.

The conversion took every connected group untested, so a converted check survives even when every contributing revision is an enrichment run's fact, link or participation addition, which the rules above say creates no check. The once-only `enrichment-checks-231` upgrade re-derives each open, unreserved check from its contributing revisions under the current rules, by the derivation's own journal classification, and keeps it only if at least one contributing revision would create it now. The rest it closes as **superseded by the #231 rules**, never as consistent: one revertible revision per wiki records each closing as a resolved check hold whose baseline covers exactly the revisions examined, its revisions naming the closing revision as the superseding one, so a Revert restores the checks and nothing later is suppressed. Reserved checks and already resolved checks are left untouched. The pass logs the numbers checked, kept and closed, split by the source of each check's deciding revision (the owner, an ordinary chat, an answer carried out, an enrichment prose change, or an enrichment run's facts, links and participations).

## Amendment of 21 December 2026 · Checks only for real changes to passages about the entity

The owner narrowed checks again after the `enrichment-checks-231` pass kept 18,788 checks from enrichment prose changes, most of them from linking names or mechanical rewrites, or concerning passages that never mention the checked entity. A revision's prose change to one page now creates a check on a connected page only when the block's words changed: its plain text differs after removing mention markup, link targets, formatting, and dash normalisation (the rule of ADR 0050, as the journal's comparison already applies it). A link-only or dash-only edit therefore creates no check. A revision whose summary begins "Design history removed (owner's rule" counts as changing no words, since design history is not canon.

The sources differ. The owner's own edits keep the rule above unchanged: any meaningful neighbour change, one hop. An ordinary chat, or an answer carried out, keeps that rule for facts, links and participations, but a prose change of theirs counts only when the block's words changed. An enrichment run needs a word change and more: the changed block, before or after, must mention the checked page, by mention markup or by one of its names (its display name, or a name or alias of it or one of its lives) appearing in the block's words.

The once-only `enrichment-checks-real-changes` upgrade, after `enrichment-checks-231`, re-derives each open, unreserved check under these rules and closes the rest as **superseded by the 21 December rules**, never as consistent, in one revertible revision per wiki on the same terms as the earlier pass, logging the numbers checked, kept and closed split by the same five sources. It also carries the guard the #232 review suggested: a pair that already has a resolved check hold at or after its latest contributing revision is skipped and counted as already resolved, never also recorded as superseded.

## Amendment of 22 December 2026 · Enrichment runs raise no connected checks (FB-132)

The `enrichment-checks-real-changes` pass reported on deploy that it checked 13,295 checks from enrichment prose and kept every one. A connected check is only raised for pages the changed block links to, so the test "the changed block mentions the checked page" was true by construction: every worded enrichment edit passed it. The owner decided that **enrichment runs raise no connected checks at all**. A page's own enrichment, and the checks raised by the owner's edits, ordinary chats and answers carried out, cover real changes.

The derivation keeps its order of sources. The owner's own edits still check their whole circle, an answer carried out and an ordinary chat keep the 21 December rules, and a revision of an enrichment run (or a cited check fix, which counts as one) is never a connected check. Its own page's due state is unchanged: a run is still exempt from own-content reasons. A check converted by migration 0047 still stands on its frozen citation, as before. The handed-out diff no longer filters an enrichment run's items, since a check cites one only as such a converted reason; it shows the changes the check's revisions made.

The once-only `enrichment-run-checks-closed` upgrade, after the earlier passes, closes every open, unreserved check whose contributing revisions are all enrichment runs (by the derivation's order: an answer carried out, or the owner's own edit, is that source even inside a run) as **superseded by the 22 December rule**, never as consistent, in one revertible revision per wiki on the same terms as the earlier passes. A check with any other contributing revision is kept as stored; the pass does not re-test the other sources. Reserved checks are untouched, and the #233 guard applies: a pair resolved at or after its latest contributing revision is counted as already resolved, never also superseded. It logs the numbers checked, kept and closed split by the same five sources, with `reserved`, `unexamined` and `alreadyResolved`; a closed check's run revision counts as enrichment prose when it changed the words of one of the neighbour's blocks, and as enrichment facts otherwise.

## Amendment of 23 December 2026 · An enrichment edit queues only what it can change (PERF-2)

The performance audit of 22 December found that, since FB-132, an enrichment run's edit raised nothing on its neighbours but still recomputed its page's whole circle in the background, and that `record` waited behind that queue (14.2 s of queue work after a one-block edit to a page with 1,050 neighbours). Three changes, with no change to what raises a check or makes a page due.

**The derivation leaves those revisions out in the SQL.** `changesSince` no longer returns a neighbour's enrichment revision, to be classified by the journal only to be dropped. The query keeps the filter's precedence exactly: a neighbour's row stays when it is legacy (whoever made it), carried out an answer, is the owner's, or is not a run's. The flags are worked out once in a materialised step and only tested after it, because testing them in the main query's WHERE as well cost about half as much again on a hub's circle. The filter's line stays as a guard. A page's own rows are unchanged.

**The queue knows why a revision waits.** A revision's first time through, as it is applied, waits in `enrichment_pending` as its id negated (migration 0052 changes only the `enrichment_applied` trigger). Every other way in, unchanged, inserts the plain id: the trigger `enrichment_run_used` (a workstream that becomes a run), `enrichment_answer`, `resolve` citing a fix and a sweep naming a revision. A plain id is the whole circle, as before, so a revision counted as an ordinary edit and later reclassified loses the checks it raised; a plain id waiting beside its negated one is taken first and removes both, so a revision reclassified while it still waits is never left narrow, and a revision reclassified during its first pass keeps its plain id for next. A negated id of a run's revision (not the owner's, carrying out no answer) queues its own page and the ends of the edges it changed. Mentions, fact references and typed links are already marked by migration 0044's triggers, which fire on every rewrite of a block's or fact's references (a retired document's lifted references and re-pointed links included). Two edges of the neighbourhood are not: a shared event's or relationship's other participants, which the walk queues itself, and a fact that changed its subject, which takes the whole circle. An entity change (a retype, a life's membership) and a moved document take the whole circle, as before. Rows waiting at the upgrade are plain ids. Code that reads the queue on a database without migration 0052 behaves as before.

**One reader between drains.** The queue keeps its reader, and its worker, between drains; nearly all of an empty-queue `record`'s time was the worker's start-up (417 ms of 420 at the scale world). The worker is referenced only while a read waits, so it never holds up a shutdown or a script, and holds no cursor while idle. It is ended after a minute idle, after a failed drain, once the database has closed, when the wiki runtime closes, and when another service is attached in its place; a drain still running when it is ended fails rather than start a worker nothing would end. `JournalCache` empties itself whenever a revision is applied, so the start-up is all it saves.

The budgets (`test/wiki/perf/perf2.perf.ts`, a hub of 1,000 typed links built in its set-up): the queue's time after a run's one-block edit to it, under 1 s (34 ms at the scale world, from 437 ms); `record` with an empty queue, p95 under 100 ms (12 ms, from 491 ms).

## Amendment of 23 December 2026 · A type change is compared by version (FB-150)

The deploy of 23 December put 170 finished pages back in the queue for a type change, though nothing about their types had changed but the reverse labels of FB-135, which make nothing due. A page was due for its type when the type had a newer version than its record and the last ordinary type edit came after the record in application order. For a handed-out record both come from the same moment; an inferred record (Existing work) keeps the old work's application sequence but the versions in force when it was inferred, so it can be older in sequence than an edit its versions include. The label pass advanced the fields version, and the older, already covered edit met the second condition.

The comparison is now by version: a type makes a page due only for the latest ordinary edit that changes what counts (the checklist, fields, lives or lifecycle stages, reverse labels left out) when the version that edit wrote is later than both the checklist and the fields version of the page's record. Each applied type change wrote one approved version, in application order, so the version is found by matching the changes, newest first, to the versions holding their definitions; versions written without a revision are passed over. Where that cannot be told (a type removed and added again), the application sequence decides, as before. A pass, or a change to reverse labels alone, therefore never makes a page due, whatever ordinary edits came before it, and an ordinary edit after the recorded version still does, citing that edit. No migration and no pass: the start-up rebuild puts the pages right and counts them in `noLongerDue`.

## Amendment of 24 December 2026 · A type change makes pages due only when it asks to (FB-145)

The owner wants to give events a "part of" field, and about 2,170 finished events would have come back into the queue: any difference in a type's checklist, fields, lifecycle stages or lives made every page of the type due, so one new field or one reworded label sent thousands of finished pages back. In a test world: three enriched places, one `add_field` by an agent, three due with reason `checklist`. The owner decided the rule below.

- **How a field is shown or described never makes a page due by itself:** its label, its line for agents, its reverse label, its colours, the main portrait, the order of its values and the order of the fields.
- **What a field can hold doesn't either:** a new field, new vocabulary values, new entity types, `single` or `lifelong` changed, a new lifecycle stage.
- **Unless whoever makes the change says so.** `wiki_type` takes `enrichAgain: true` (the owner's ask only, like every type change; refused for a new type, which has no pages), and the Types page's forms for adding a field, editing one and editing the type carry a tick box, "Enrich every <type> again for this", off by default and showing how many finished pages that is. The answer is kept with the change in the journal: migration 0053 adds `type_changes.enrich_again` (1 asked, 0 not), so a rebuilt due index gives the same answer. Review says it ("…, every place to be enriched again").
- **The checklist's own words changing still makes every finished page due**, as before: the owner edits the checklist for that.
- **A page that comes due for any other reason is still told what is new** in its type since it was last enriched (`checklistChanges` on the handout, a field added quietly included), whenever its type has changed since and something is new.
- **Type changes already in the journal keep the meaning they had:** their `enrich_again` is empty, and for them any change to the checklist, fields, lifecycle stages or lives (reverse labels aside, FB-135) still counts. So no page that was due before this change stops being due because of it, and no start-up pass is needed. The background queue recomputes a type's pages only for a change that can make them due.
- **`wiki_type` and the Types page say which happened:** "No pages were made due." or "2,171 events are due again." (the type's finished pages: enriched, neither a life nor deleted).

A pass (`bridge (…)`), housekeeping or a sweep still never makes a page due, and FB-150's comparison by version is unchanged: the change cited is the latest that makes pages due, and a page is due when its record's versions are older than the version that change wrote. Lives (`incarnations`) can only be set when a type is added, so they need no rule of their own. A Revert of a type change is a new change by whoever reverts and asks nothing on its own; the pages a reverted change made due stay due, citing it, until enriched.

## Amendment · Managing open handouts (FB-119, FB-122, FB-126)

The owner approved a configurable limit, recovery by the holding connection and release from the dashboard.
The owner chose **both page and neighbour-check reservations**. Apply one `WIKI_ENRICHMENT_CAP` to the sum
of active `next` and `checks` handouts per connection across types, workstreams and projects.
The default of 100 allows five parallel chats to take a full batch of twenty each. Check inside the reservation
transaction, give only the remaining allowance and refuse when full. Lowering the setting leaves existing holds
valid. A record, resolution, release or expiry frees a slot. Returning an unresolved check discards only
its reservation, as at expiry. It gives no credit and leaves the pair available to check again.

Use `wiki_enrichment recover` in the original project. Return only active page and check handouts with the caller’s
principal id. A label alone cannot recover or release a handout. Keep tokens out of status, dashboard and refusal logs.
The owner can release a specific current handout on Enrichment, including one predating principal ids.
Check the page and a fingerprint of the reservation token together so an old view cannot release a newer
handout, even when the database reuses a row number. Identify each check by its page and neighbour.

The connection can release its own handout with a reason after a merge, fold or deletion. Keep the original
page identity and record the release reason. Never follow a redirect to give credit or alter the survivor’s
reservation. Recording still requires a live page.

## Citation provenance (FB-120 and FB-081)

For both page handouts and connected checks, the owner requires verified provenance and rejects unverifiable legacy citations. A cited revision must originate from the verified connection that holds the handout, contain only that creator's draft contributions, and have been applied in the same wiki after handout. Applying someone else's draft gives the applier no authorship. Changes of display label preserve credit for the same verified connection. Handouts may still be recorded without citations.

Alongside the historical page and life subjects, citation validation reads map changes by map identity and feature changes by the owning map recorded on each side of the change. Point journal images record the owning entity, and an applied point creation may also name it directly. A life belongs to its person at the cited revision. Later moves, deletion and merges preserve this attribution. These reads are specific to citations. Review, Workstreams and due selection retain ADR 0157's shared subject relation.

## Amendment of 24 December 2026 · Enrichment comes to an end (TOOL-5)

The December audit of the tools agents use found three ways enrichment never finished (findings T-8, T-9 and T-19, brief #338). The owner agreed the fixes below on 24 December 2026.

**Cited edits are enrichment.** A revision counted as enrichment only inside a run's workstream or once `resolve` cited it as a fix, and `wiki_edit`, `wiki_set_facts` and `wiki_create` could name no workstream, so 200 connected pages enriched with those tools raised 1,488 checks. `record` now marks every revision it cites in `enrichment_fixes`, whatever the outcome, exactly as `resolve` does, and queues each one's whole circle again so the checks it raised as an ordinary edit go. `wiki_edit`, `wiki_set_facts`, `wiki_create`, `wiki_rename`, `wiki_merge` and `wiki_rehome` take an optional `workstream` for a change applied at once (a draft keeps the workstream it was opened with, and refuses another). The guide's enrichment topic says to cite every revision made for the page, or name its workstream. The once-only `enrichment-citations-marked` upgrade marks the revisions past records already cite and that aren't marked, on the checks `record` makes (the holder's own, unmixed, applied after handout, touching the page); records inferred from before tracking began cite nothing and are skipped. It logs the records, citations, revisions marked and refused, and `openChecksBefore`; the start-up rebuild that follows recomputes every page the ordinary way and logs `openChecks` beside `noLongerDue`. It changes no canon, so it makes no revision.

**An event made for a page can be cited for it.** For citing only, a revision also touches a page when it creates, changes or removes a fact whose value is that page or one of its lives (a participant above all), before or after the change. This never makes a page due or raises a check. A refused citation names every refused revision at once, with its reason, and says to leave them out and send the rest.

**A skipped page waits** (the owner's decision). A page whose latest attempt from a handout was `skipped` or `partly` (an inferred partial record, unfinished work found in an old workstream, is not an attempt and never waits) is still due, keeps its note and its reasons, and is counted apart as **waiting** (`state` `waiting`; `status`, Overview, the type list and the entity's page show it, and due includes it). `next` leaves it out until, since that attempt: the page or one of its lives was changed by a revision the record doesn't cite (never a housekeeping or start-up pass); its type changed in a way that makes finished pages due, or it was retyped; the owner flagged it or its type after its handout; or a question about it was answered (an answering revision queues the question's pages). `next` with `retry: true` hands out the waiting pages, oldest attempt first. When `next` has nothing to give it says why (`nothing`): finished; N waiting (use `retry`); N held by other connections, and until when; or N already handed to this connection. This replaces "partial and skipped pages stay due and come back" and the guide's "until empty".
