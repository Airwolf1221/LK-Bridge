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
