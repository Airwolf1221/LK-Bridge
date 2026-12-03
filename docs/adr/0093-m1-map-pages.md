# ADR 0093 — M1: map pages in the Arkona pack

**Status** Proposed, 3 December 2026.

## Context

The owner's governance (live in Source Formatting) now has a rule for maps:

- **"Maps"**, under Nation-Centred Territorial Navigation: each mapped area (Arkona, and each continent) has ONE map
  page, `<Subject> - Map` (`Ranalore - Map`), Reference Type **Map Reference**. It stands in the area's navigation
  beside its World or Continent Reference: for a continent, in its `[INDEX]` continent page directly after
  `<Continent> - Continent`; for Arkona, under the Arkona root beside `Arkona Geography - World`. Its Main tab holds
  coverage and conventions. Its map tabs are `Geography` (optionally `Regions`), `Political - <chronology date
expression>` snapshots, and thematic tabs, all on the area's one base image.
- **"Reference Type Scope Notes"**, under Sidebar Metadata.
- **Map Reference (Map)** in the Place category of the Reference Type vocabulary.
- The template **[BSRC] AI Map** (`ax6hat2p`), listed in Active Template Suite and Sidebar Collections.

Arkona's one existing map is "Arkona Map" (`pi75x7lh`) on `[BSRC] Arkona Geography - World` (`bwrldgeo`). Under the
rule it becomes the Geography tab of `Arkona - Map`.

## What LegendKeeper's contract allows for map documents

Read from the vendored spec (`spec/legendkeeper-openapi.json`), 3 December 2026; nothing was called.

| Question                                  | Answer                                                                                                                                                                                                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How is a map made?                        | `createDocument` with `{ name, type: 'map' }` (also `isHidden`, `isFullWidth`, `calendarId`). It takes **no id of the caller's** and appends the document after the page's others. A new map has `mapImage` null.                                                                                 |
| How does it get its image?                | `updateDocument` with `mapImage: { assetId }`: any image asset of the project. So **an image is reused by asset id**: two maps can show one asset. `updateDocument` is not versioned (no If-Match).                                                                                               |
| Its bounds?                               | Not settable. `width`, `height` and `bounds` follow from the image's pixel size (the app's frame).                                                                                                                                                                                                |
| When can an image not be reused?          | When `mapImage.assetId` reads null: a deleted or hidden asset, or a legacy tiled map. There is then nothing to give another map.                                                                                                                                                                  |
| Its place among the page's tabs?          | `Document.rank` (a fractional index compared as a string), set with `updateDocument`; F15.2's `documentRankAmong` works it out between the real neighbours.                                                                                                                                       |
| Can a document move to another page?      | **No.** `DocumentUpdateParams` has no parent or resource id, and `moveResource` moves pages only. A map is "moved" by recreating it.                                                                                                                                                              |
| Can its features be recreated faithfully? | Yes, but not quite all of them: `createFeature` takes a client id (a cuid2 of 8 or 24 characters), `parentId` and `rank`, so folders, nesting and order are kept with new ids. A label size cannot be written (LegendKeeper's own contradiction, ADR 0040 amendment): it takes the app's default. |
| Are features versioned?                   | No. The bridge's own compare (each feature's hash) is the only guard.                                                                                                                                                                                                                             |
| Do list reads show the image?             | No: `listDocuments` and `getResource` omit `mapImage`; `getDocument` gives it.                                                                                                                                                                                                                    |

## Decisions

1. **The pack.** The Arkona seed `arkona-2026-12-03-m1` (it supersedes `-homes`) adds:
   - the owner type **Map**: template role `map` (`[BSRC] AI Map`, `ax6hat2p` on Arkona), primary tag Place, no
     specialist tag, and one home rule of a new kind, `area`: an index holding a page whose Reference Type is World
     Reference or Continent Reference;
   - **Map Reference** (role Map) in the Place vocabulary;
   - a `maps` block (data, so nothing is fixed in code): its source and section (Source Formatting, "Maps"), the type,
     Reference Type and role word, the area Reference Types, the owner's anchors (`Arkona` → `Arkona Geography -
World`, as the Arkona root holds two World pages), the tab words (Main, Geography, Regions, Political) and the
     polity category (Polity);
   - "Maps" and "Reference Type Scope Notes" pinned in Source Formatting's sections.

   Everything map-related reads the **approved** version's `maps` (`approvedMapRules`): until the owner approves this
   version, nothing changes.

2. **`arkona_create_owner` makes map pages.** For type Map, `name` is the area (the home index's own name, refused
   otherwise: `MAP_SUBJECT_IS_AREA`); the page is `<Area> - Map`, its Reference Type Map Reference
   (`REFERENCE_TYPE_FIXED`, `MAP_NAME_FIXED` for anything else), its Subject the area, and its Dependencies begin with
   the area's World or Continent Reference: the owner's anchor, else the only one, else the one whose Subject is the
   area (`AREA_REFERENCE_MISSING`, `AREA_REFERENCE_AMBIGUOUS`). An area has one map page (`MAP_PAGE_EXISTS`). The
   generic creation tools steer a map page (its Reference Type, its `- Map` name or the map template) to
   `arkona_create_owner` with type Map. `arkona_create_territory` does **not** make a map page: a map page is made only
   once there is a map.

3. **Its place.** The sibling order (the runtime's, which every placement and the ordering check use) puts an area's
   map page directly after its area Reference: the page `<Index> - Map` in an index sorts as the anchor's name, just
   after it. The audit's `out_of_order` uses the same order, and its fix carries the anchor in its arguments
   (`mapAnchor`), so "Propose a fix" re-places a map page beside its Reference, never alphabetically.

4. **`add_map_tab`** adds a map tab to a map page as ONE job: (a check of the copied map), `createDocument`,
   `updateDocument` (image and rank, bound to the new id), a `createFeature` per copied feature, and a read-back of the
   tab, its image and every feature.
   - The **name**: `Geography`, `Regions`, `Political - <date>` (the date read **whole** by the chronology's calendar,
     `readDateShape`; the tab sorts by its start) or a thematic name. A reserved name in another case, a political name
     in another form, or `Map` is refused (`TAB_NAME_NONSTANDARD`); an unreadable date `TAB_DATE_UNREADABLE`; `Main` is
     the text tab. One Geography, one Regions, one political tab per date (`TAB_EXISTS`).
   - The **image**: the page's base image (what every map tab shows; tabs that disagree are refused,
     `MAP_TABS_MIXED_IMAGES`). Only the first map tab may take `image` (an asset by id or name; a new one is uploaded
     first with `prepare_image_upload` or `upload_image`); after that another image is refused (`NOT_THE_BASE_IMAGE`).
     With neither, the copied map's image.
   - **`copyFrom`** copies every feature of another map tab (this page, or `{ page, document }` on another), only onto
     the same image (`COPY_IMAGE_DIFFERS`: coordinates are the image's), at most `MAP_TAB_COPY_MAX_FEATURES` (2,000, on
     the Settings page). New ids are minted, parents remapped, folders sent first, ranks kept, a refused icon sent again
     without it, a label size left out (counted in the result). The source is left as it is.
   - The **place**: Main (and any page document before the first map tab), Geography, Regions, political tabs by date,
     then thematic tabs; directly after the last document that belongs before it, by `documentRankAmong`.

5. **No job-level lock for a tab.** The engine lets a job either hold, from its start, every lock it writes under, or
   take each step's own (src/jobs/engine.ts); the new tab's id exists only once `createDocument` answers. So the job
   holds none: its first step confirms the source map is exactly as planned (each feature's hash; changed, gone or
   added meanwhile is a `VERSION_CONFLICT` before anything is written), and each copy is read back against the plan.
   An edit made to the source in the app while the copy runs is not carried over.

6. **The audit's `maps` category** (report only; no fix in M1), from the snapshots (the reader now keeps the map
   documents of map pages: settings and features):
   - `map_page_name_nonstandard`: a map page in an area's index not named `<Area> - Map`;
   - `map_tab_name_nonstandard`: a map tab's name not one of the forms;
   - `map_tab_date_unreadable`: a political tab's date the calendar does not read whole;
   - `map_tabs_mixed_images`: a page's map tabs on more than one image;
   - `map_political_region_unlinked`: a region of a political tab with no link, or a link to a page not tagged Polity.

7. **The Arkona map's move is planned, not run.** No document move exists, so the move is `add_map_tab` on `Arkona -
Map` (made first with `arkona_create_owner`), name `Geography`, `copyFrom: { page: bwrldgeo, document: pi75x7lh }`:
   the same asset, every feature copied and verified feature by feature, the original left in place. The steps are
   [docs/runbook-arkona-map-move.md](../runbook-arkona-map-move.md). It is rehearsed on the mock
   (`test/m1/map-pages.test.ts`), never against LegendKeeper.

## What M2's chronology cross-check will need

Not built in M1; recorded so M2 starts from it:

- each political tab's date (already read by the calendar here) against the chronology's eras and its Main table: a
  snapshot dated outside every era, or before the chronology's first dated event;
- each region's linked polity against that polity's own dated facts (its founding and dissolution, or its Temporal
  Scope): a region shown at a date when its polity did not exist;
- the political tabs' order against the calendar, should two dates read differently after a calendar migration (the
  migration map of ADR 0084);
- the inputs: the audit's map pieces (this ADR), the chronology's configured calendar (`narrativeCalendar`) and the
  facts index (ADR 0064).

## Consequences

- One new MCP tool, `add_map_tab` (scope write), one new setting (`MAP_TAB_COPY_MAX_FEATURES`), one new audit category
  (`maps`, five codes), a new home kind (`area`) and the `maps` pack block. The seed's version moves on: the owner
  approves it on the Packs page, as for every pack change.
- A map's label sizes do not survive a copy: the owner sets them again in the app.
- A copy that stops part-way leaves a partial new tab (the original untouched): the owner deletes the tab
  (`delete_document`) and asks again.
