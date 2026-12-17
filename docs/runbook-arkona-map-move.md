# Runbook: moving the Arkona map to “Arkona - Map” (M1)

> **Withdrawn in W7a.2 ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)), never run.** `add_map_tab`
> and its setting `MAP_TAB_COPY_MAX_FEATURES` are withdrawn: LegendKeeper is frozen, and the wiki's maps are
> `wiki_map`'s. The steps below are kept as history.

[ADR 0093](adr/0093-m1-map-pages.md). **Not run yet.** The owner's steps, in order; an agent makes a call only when
the owner asks for it in that conversation.

LegendKeeper's API cannot move a document between pages (`updateDocument` has no parent; `moveResource` moves pages).
So the map is **recreated**: a new map tab on the new page, on the **same image asset**, with **every feature copied**
(new ids, the same folders, nesting, order, positions, links and styles) and **read back feature by feature**. The
original, “Arkona Map” (`pi75x7lh`) on `[BSRC] Arkona Geography - World` (`bwrldgeo`), is **left in place**.

1. **Approve the pack's new version** (Packs page): the Arkona seed `arkona-2026-12-03-m1`, with the Map type, Map
   Reference and the map rules. Check that `[BSRC] AI Map` (`ax6hat2p`) is mapped to the `map` role.
2. **Make the map page**:
   `arkona_create_owner` with `type: "Map"`, `name: "Arkona"`, `home: "Arkona"`, the status, scope, temporal scope and
   the Main tab's text (coverage and conventions). Check the dry run first: `[BSRC] Arkona - Map`, Reference Type Map
   Reference, Subject Arkona, Dependencies `[BSRC] Arkona Geography - World`, placed directly after it.
3. **Check the label sizes**: LegendKeeper's API cannot write a label size, so the copy leaves every feature's size at
   the app's default. Note which labels have a size set in the app; the dry run counts them (`labelSizesLeftOut`).
4. **Dry run the move**:
   `add_map_tab` with `page: "Arkona - Map"`, `name: "Geography"`,
   `copyFrom: { page: "bwrldgeo", document: "pi75x7lh" }`, `dryRun: true`. It shows the image (`the copied map’s image`,
   the same asset id), the number of features, where the tab goes (after Main) and `original: "left in place"`. It
   costs about 4 reads and writes nothing. A map of more than `MAP_TAB_COPY_MAX_FEATURES` (2,000) features is refused:
   raise the setting first.
5. **Run it**: the same call without `dryRun`. One job: it confirms the source is as planned (anything changed in the
   app since the plan stops it before any write: plan again), makes the tab, gives it the image and its place, copies
   each feature, and reads back the tab, its image and every feature. Cost: about 2 + one write per feature.
6. **Check the result** (`read_document` on `Arkona - Map` / `Geography`): the same image and size as the original,
   every folder and feature present. Set the noted label sizes again in the app.
7. **Retire the original** when satisfied (the owner's decision, not part of this job): delete “Arkona Map” from
   `Arkona Geography - World` with `delete_document`, which keeps a copy for Revert. Links elsewhere that point at the
   old map document then need repointing to the new tab.

If the job stops part-way (a refused write, a restart): the new tab holds some of the features and the original is
untouched. Delete the partial tab (`delete_document`) and run step 5 again.
