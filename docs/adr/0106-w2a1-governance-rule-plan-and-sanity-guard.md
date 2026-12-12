# ADR 0106 — W2a.1: the governance rule, the chronology's real shapes, the import's plan and its sanity guard

**Status** Proposed, 12 December 2026 (stage W2a.1). Amends [ADR 0105](0105-w2a-structural-import-and-read-tools.md)
decisions 3, 8, 15 and 16.

## Context

The first real import (12 December 2026, base snapshot `20261212T004512Z-full`) reported 1,592 pages: 1,591 governance
and 1 root; no entities, facts, events (of 1,356 timeline events), life dates or former names; 2,381 mentions, none
resolved; 34,461 blocks written into governance documents. W2a's fixtures had passed.

**The cause.** `plan()` made a page governance when any id on its path was in the pack's governance list
(`path.ids.some(…)`). Every governance source of Arkona's pack (`src/packs/arkona.ts`) sits on resource `cn8v87hh`, which
is the AI REPOSITORY root itself (ADR 0063: "on Arkona, the AI REPOSITORY root `cn8v87hh`"): the governance documents are
the root's tabs. The root is an ancestor of every page, so every page but the root (which the root rule took first)
became governance. W2a's fixture listed a governance page beside the canon, never an ancestor of it, so it could not
show this. `test/wiki/import/realshape.ts` now reproduces the real shapes.

**The zeros.** Events, life dates and former names were zero for the same cause: events were planned only from canon,
generated and index pages; life dates and former names belong to subjects, and there were none. Checked independently,
the chronology path also had faults of its own, which the governance fault hid:

- an event's `uri` of the form `lk://documents/<document>` (one of the three LegendKeeper writes) was read as a page
  named `documents`, so the event lost its participant;
- timeline placeholders (`type` `placeholder`, `invisible-placeholder`) were imported as events;
- the age tables (1,724 rows against 1,356 timeline events) are generated and not imported, so a row with no timeline
  event (undated, or never synchronised) was lost with its table;
- the confirmed Universal Chronology was recognised only by its Reference Type;
- a plan or drift check before any wiki existed had no calendar, so every event would have been "no date" and a life
  date would have failed;
- `LEGACY_ERA_MAP` was read from `runtime_settings` under the bare key, where the Settings page never stores it
  (`dash.cfg.LEGACY_ERA_MAP`): the owner's map was never used, only the default;
- the consistency check's gap rows ("death unestablished") were listed as unreadable dates.

## Decisions

1. **The governance rule** (`src/wiki/import/plan.ts`, `governanceClaim`). A page is governance when:
   - it sits under the **Repository Governance** index (or is that index), whatever it holds; or
   - it is itself on the pack's list; or
   - a listed page above it passes governance down, which it does only through pages that are not barriers.

   **Barriers:** the root; an area index (an index directly under the root, such as Main CANON, or a lifecycle or
   non-current area index: Working, Archived, Legacy Canon Archive, Design References); any page that holds canon pages
   (a `[BSRC]` or `[BWRK]` page anywhere below it). A listed page that is itself a barrier contributes **only the tabs
   the pack names** (`documentId`): on Arkona the root's four governance tabs. Its other tabs are listed in the report
   as "unlisted tab", not imported; a barrier listed with no tab named is not governance. A source found by its page's
   name (`resourceId` empty: the Design References' fiction workflow pages) claims nothing; a source of another project
   is ignored. Each governance page records what claimed it (itself, the index, or which listed ancestor).

2. **The confirmed Universal Chronology** (`settings.chronology.resourceId`) is `generated` whatever its Reference Type
   says.

3. **Events** (amends ADR 0105 decision 8):
   - placeholders are not events: skipped and counted;
   - an `lk://documents/<document>` link names the page that holds the document;
   - an age-table row (`Historical Event | Date`, the chronology's configured columns) that is linked to a timeline
     event (`chronology_links`) or names an event of the same page is that event; any other row becomes an event of its
     own, dated by its Date cell where the calendar reads it (noted "from its chronology table row"; a legacy era date
     converted and noted as such), else undated and listed. If more rows match no event than the timelines' events
     leave room for, the matching has failed: no row is imported as an event and the report warns;
   - a mention in the row's event cell is the event's participant.

4. **The plan comes first and writes nothing.** The import now plans before it creates the wiki or writes anything,
   with the wiki's calendar, else the bridge's copy of LegendKeeper's. `npm run wiki:import -- --plan` opens no wiki file
   at all and prints: the counts by disposition and by type with five example pages each; the dispositions-by-type
   table; the entities and events planned; and each governance page with what claimed it. `--json` gives the plan as
   JSON.

5. **The sanity guard.** A writing import (the command, and the shadow sync's re-imports) refuses when its plan is
   implausible, and writes nothing at all (not the wiki, not the run's record; a wiki file the command created is
   removed). The command exits **3** with the reasons; the sync logs a warning. A drift check reports it as a warning.
   Implausible, in a project of more than `WIKI_IMPORT_GUARD_MIN_PAGES` pages (default 100):
   - governance claims more than `WIKI_IMPORT_MAX_GOVERNANCE_SHARE` of the pages (default 5%), naming the claimers;
   - no entity would be made;
   - one disposition takes more than `WIKI_IMPORT_MAX_DISPOSITION_SHARE` of the pages (default 90%).

   The three are registry settings (group "Wiki", applied at once), read by the import from the Settings page's value,
   else the environment, else the default. The size floor applies to all three, so a small project (and the test
   worlds) is not judged.

6. **The report.** The text summary groups the content not imported by block kind and reason (with how many pieces on
   how many pages; each page stays in the JSON), and ends with the dispositions-by-type table. The reasons no longer
   carry a page's own words (a sidebar block's title, a hidden document's name), so they group. The plan is in the
   report (`plan`), and the shadow comparison compares a listed barrier on its listed tabs alone.

7. **`wiki_read` never serves a block larger than a page whole** (amends ADR 0105 decision 16). The real data has
   single blocks of up to 203,688 characters (a table). W2a cut such a block at the page's limit, and the rest could not
   be read. Now a table larger than a page comes by ranges of rows under its header (`rows: {from, to, total}`; pass
   `nextRow` back as `fromRow`, with `from`), and any other block by ranges of characters (`nextChar` as `fromChar`).
   Each part says where it continues in its anchor. A single table row longer than a whole page is still cut.

8. `IMPORT_VERSION` is `w2a-2`, so the next import re-imports everything once.

## Consequences

- On the real shapes the governance pages are the root's listed tabs and the Repository Governance index; canon is
  canon; events, life dates and former names are imported.
- A fault like the first one cannot write silently again: the plan shows it before anything is written, and the guard
  refuses it.
- The owner deletes the first scratch wiki file and imports into a fresh one. An import into the old file would not mend
  it: nothing removes a governance document that a later plan no longer claims, so the first run's 1,591 would stay
  beside the real ones.

## Not verified

These fixes are proved on fixtures in the real shapes, never on the real data (no LegendKeeper or bridge call was made).
The owner's `--plan` run is the check: governance should be the root's tabs and the Repository Governance index's pages,
a few dozen at most. The number of age-table rows with no timeline event is not known: if the plan reports the matching
as failed, `chronology_links` may need the chronology check to run first.
