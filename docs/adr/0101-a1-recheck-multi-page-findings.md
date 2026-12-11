# ADR 0101 — A1: re-checking multi-page findings; the button only where it works

**Status** Proposed, 11 December 2026. Builds on [ADR 0100](0100-c1-2-layered-list-settings.md) (layered list
settings) and the audit design in PLAN §9.

## Context

The Audits page offered **Re-check now** on every finding, but the re-check only worked for a finding about one page
in a short list of categories. Everything else answered with a refusal, often telling the owner to wait for the next
snapshot, although the check that made the finding could have been run there and then. A finding about an ordering, a
link to another page or a story's chapter dates involves more than its own page, and the re-check had no way to know
which pages.

## Decisions

1. **Each finding code says what a re-check involves** (`src/audits/recheck.ts`, `RECHECK`, one entry per code; a test
   fails if a code is missing). The entry is one of:
   - **pages**: the check that made the finding, and the pages it involves besides its own page: evidence fields that
     name pages (`target`, `belongsAfter.id`, `pages[].id`…), pages whose children are listed (an ordering's parent),
     the page's parent, its parent's children, its own children or subtree, or a named page's whole subtree (a
     story-level narrative finding names its story, so its re-check reads the story's acts, chapters, Story Map, Act
     Maps and plans). Nothing is guessed from a message's text;
   - **check**: the finding cannot be re-checked from pages (a chronology, asset, consistency, prose or write-outcome
     finding), but its check can run now (below);
   - **none**, with the reason (only `stale_snapshot`: it clears at the next audit of a newer full snapshot).
2. **A pages re-check** reads every involved page live through the governor (`internalRead`, P1), lists the parents
   whose children matter (names, ranks and places, for ordering), swaps the live pages into a copy of the snapshot
   model, runs the one check that made the finding, and matches by fingerprint: **still present** (its source becomes
   "read live") or **gone**. A page that no longer exists live is treated as deleted. Nothing is written.
3. **The cap.** `AUDIT_RECHECK_MAX_PAGES` (default 25, Settings → Audits and automation) is the most pages one re-check
   reads. A finding over it is offered **Run this check now** instead, and a direct request over it is refused with
   `RECHECK_TOO_MANY_PAGES`, which says how many pages it involves and offers the check.
4. **Run this check now** runs the finding's check category over the current snapshot, with the pages the bridge has
   written since that snapshot (the journal) read live, up to the cap. The chronology's findings run the chronology
   check itself (the same as "Run the check now" on the Chronology page, in the background; the finding is updated when
   it finishes); the undated-events findings run the undated scan.
5. **Governance findings** re-check like pages: the governance pages are read live, their blocks kept, and the
   governance check runs again.
6. **One field, everywhere.** The findings API returns, per finding, `recheck: { mode: "pages" | "check" | "none",
pages?, reason? }`; the dashboard shows **Re-check** (pages), **Run this check now** (check), or no button with the
   reason as a tooltip (none). The agents' `audit_findings` tool returns the same field (agents still cannot re-check).
   No owner-facing message tells the owner to wait for a snapshot where an action exists.
7. **The layered lists' defaults are guarded** (ADR 0100): a test fingerprints the current defaults of every layered
   list and fails, with step-by-step instructions, if a default list changes without the previous list being recorded
   as an earlier generation.

## Consequences

- A re-check costs one read per page (plus one per page document and per list); the dashboard's tooltip says how many
  pages. The cap bounds it.
- Narrative findings carry their story's id in their evidence (`story`), which the re-check reads; their fingerprints
  are unchanged.
- The re-check of an ordering or story reads pages the snapshot may not have known; a page it did not know and cannot
  find is skipped, not reported deleted.
