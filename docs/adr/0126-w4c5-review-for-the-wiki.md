# ADR 0126 — W4c.5: Review, rebuilt for the wiki

**Status** Proposed, 15 December 2026. The fifth part of W4c. It goes out in one PR with W4c.3
([ADR 0124](0124-w4c3-collections.md)) and W4c.4 ([ADR 0125](0125-w4c4-sections-in-place.md)), each part with its own
commits. The owner decided on 15 December that this lifts W4's "don't extend the Wiki review page" rule. It builds on
[ADR 0055](0055-write-scope-review-revert-rails.md) and [ADR 0081](0081-v3-f12-direct-writes-review-safety-net.md) (the LegendKeeper-era Review
page, whose structure it takes), [ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md) (revisions, Revert, the
trial wiki) and [ADR 0119](0119-w4a-the-reading-view-and-the-trials-loose-ends.md) (Revert of several together).

## Context

Since the wiki became primary, agents change the canon through revisions, and the nightly sweep makes its own. The owner
looks at them afterwards, as they looked at agents' direct writes to LegendKeeper on the Review page (ADR 0055). But the
Review page in the navigation was still LegendKeeper's, which is frozen; the wiki's revisions were on W3a's "Wiki
review" page, built for the trial: one long list, no record of what the owner had already looked at, no filters, the
changes in words only, and no way to tell an agent's connection from its profile or the sweep from an agent. The owner
asked for Review to be rebuilt for the wiki, on the old Review page's structure.

## Decisions

### 1. Every revision, newest first, with who made it and how

- Review lists every **applied or verified** revision of the wiki, newest first, 50 to a page (drafts and abandoned
  revisions changed nothing and are not listed).
- Each shows **who made it**: an agent's **connection and profile** ("Claude desktop (writer)"), "you" for the owner,
  "the import", and **the nightly sweep** as an author of its own (a revision a sweep review lists among its fixes),
  named with the connection that ran it.
- **The tool** an agent used (`wiki_edit`, `wiki_set_facts`, `wiki_create`…), recorded on the revision from the MCP
  dispatch (`McpToolContext.tool`); `reader` for the owner's own changes, `import` for the import's. Agents' revisions
  made before this part have no tool recorded; Review leaves it out for them.
- **Its summary and the entities it touched** (the first eight, then "and N more"); an entity's name filters Review to
  it.
- A revision that was **reverted shows as reverted**, with the revision that reverted it; a revert says what it reverts
  (several together, named).

### 2. Each opens to its changes

"Show the changes" opens the revision (`GET /wiki/review/:revision`): **prose as a word-level diff** for each document
it changed (the words that changed, highlighted, reusing `TextChangesList`; the whole Markdown diff on request, reusing
`MarkdownDiffView`), **facts as sentences** (new, changed, retracted or restored, before and after in words), everything
else in words (entities made, renamed or merged; documents; collections), and the revision's findings, each with Dismiss.
A large revision (an import) shows its first 400 changes and says how many more.

### 3. Grouped by workstream, then by connection

As ADR 0081 D2: the revisions are grouped by **workstream**, then by **connection**, in the list's order, each group with
its own **Mark reviewed** (its unreviewed revisions). Within a group, a run of **housekeeping** revisions (formatting,
spelling, link targets) stays grouped and collapsed, as on W3a's page.

### 4. Filters

**Unreviewed / Reviewed / All** (Unreviewed by default); **by author** (each connection and profile, the owner, the
import and the sweep, with their counts); **by entity** (a name or `e_…`: the revisions that touched it or any of its
lives).

### 5. Reviewed, and how a revision becomes so

- A revision is **reviewed** when the owner marks it (**Mark reviewed** on one, or on a group), or by **Mark all
  reviewed** on the filtered set. As on the old page, Mark all reviewed is **confirmed with the set's fingerprint**: the
  list gives the count and a fingerprint of the unreviewed revisions in the filter, the dialog says the count, and the
  route refuses (409) if the set changed meanwhile (a revision arrived, or one was marked).
- **The owner's own revisions are reviewed when made**, and so are the import's (the wiki's starting state).
- **A reverted revision is reviewed by its revert**: the owner has seen it.
- Marking changes no record of the wiki: it is not a revision, and it is allowed on the live wiki in shadow too.
- **Migration 0016** adds `revisions.tool`, `sweep`, `reviewed_at` and `reviewed_via` (`marked`, `own`, `import` or
  `revert`), and an index for Review. It carries the live data forward: the owner's revisions and the import's are
  reviewed (`own`, `import`) with tool `reader` or `import`; a revision an applied revert reverted is reviewed by it, at
  the revert's time; a revision a sweep review lists is the sweep's; every other revision (agents') starts unreviewed,
  as no review was recorded before. Tested on the imported fixture world, every record of every table carried forward.
  No re-import.

### 6. Revert, with a preview first

- **Revert** asks for **a preview first** (`GET /wiki/revert-preview`): the revert is applied inside a transaction that
  is rolled back, saying nothing to the dashboard, so the preview is exactly what Revert will do now: **what goes
  back** (in words), **what overlaps a later edit** (left as a question with both versions, nothing overwritten) and
  later work that depends on it. A revert the wiki would refuse says why and sends nothing.
- **Revert of several together** stays (ADR 0119): the owner ticks the revisions and reverts them as one revision, all
  or none, with the same preview (`POST /wiki/revisions/revert-together`).
- While the live wiki is a shadow of LegendKeeper, its revisions cannot be reverted here (the trial's can).

### 7. Live: the dashboard's `wiki` event

The wiki says when it changed (`src/wiki/events.ts`): a **revision applied or reverted** (every question opened or
answered and every finding raised or resolved by the checks happens in one), a **finding dismissed**, or a **sweep**
leaving a finding or a fix. The dashboard's stream relays it as a `wiki` event with the wiki's slug, and **Review and
Wiki questions reload on it**, as does the navigation's Review count. A preview says nothing.

### 8. Which wiki

**The live wiki by default in primary, the trial in shadow**, carried in the address (`/review?wiki=trial`), so a link
opens the same wiki; Wiki questions reads the same. The routes take the same default when no wiki is named.

### 9. Where it sits

- The page takes the **Review** place at the top of the navigation, with the wiki's unreviewed count.
- **The open findings** and **the open-questions count** stay on the page; the count links to Wiki questions, in the same
  wiki. The questions a revert left open stay on the page with both versions, and W3a's trial card (clone, throw away)
  too.
- **The LegendKeeper-era Review moves** to `/lk-review` ("LegendKeeper review", in a LegendKeeper group of the
  navigation), still readable: in primary it shows under the frozen notice like the other LegendKeeper pages, and in
  shadow it works as before. The Overview's and Automation's links to direct writes point there.
- W3a's "Wiki review" address (`/wiki-review`) goes to Review, its wiki kept.

### 10. What it leaves behind

The old page's LegendKeeper-only machinery is not carried over: splits, resume, follow-ups (bringing back what a revert
of a LegendKeeper job could not), and journal entries. A wiki revert is one revision, all or none.

## Consequences

- One wiki migration, 0016. No new setting. No re-import; `IMPORT_VERSION` unchanged.
- New admin routes: `GET /wiki/review`, `GET /wiki/review/:revision`, `POST /wiki/review/mark`,
  `POST /wiki/review/mark-all`, `GET /wiki/revert-preview`, `POST /wiki/revisions/revert-together` (the POSTs classified
  in the routes inventory: none asks for a step-up). W3a's `GET /wiki/revisions` stays (the questions a revert left
  open).
- A new stream event, `wiki` (docs/dashboard.md).
- The migration tests of 0013–0015 build their "before" wiki with 0016 too, as today's code writes its columns when it
  imports.
- Tests: the migration on the imported fixture world; Review's server side (who, tool, reviewed, detail, preview,
  events); the routes; the page (jsdom); and in a real browser, an agent's revision arriving live, opened, previewed and
  reverted.

## Amendment of 20 December 2026 — All findings and all changes (P-02, P-13)

Owner approval, 20 December 2026

> the owner approved amending ADR 0126, so all of a large revision's changes can be shown. Keep the fast first view.

Open findings have a kind filter and their own pages of 50. Different events has its own position. Neither moves the revisions. Defer live refreshes while the owner writes a dismissal reason.

The first 400 collapsed changes are the initial view. Further requests use the first journal position of each record for stable ordering and the last edit for its final state. Group passages by document across pages and keep their full before and after text available. Show the revision id and reviewed state beside a jump to facts. Mark reviewed still covers the entire revision. Group marking, confirmation and Revert are unchanged.
