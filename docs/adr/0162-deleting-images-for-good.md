# ADR 0162 — Deleting an image for good, through a seven-day bin

**Proposed for the owner's decisions of 22 December 2026 (FB-140, part 1 of 2: the server). The owner merges.**

Until now an image could only be retired (a value of `authority`), or have its entity deleted by `delete_entity`, which
left its file, its `image_files` row and its thumbnails for ever, and said nothing about the pages still showing it
(`referencesOf` counts no image block). A restore stopped for any file in `image_files` that was missing.

## Decisions

1. **One function lists every use of an image** (`imageUses`, `src/wiki/images/bin.ts`): image blocks by the image's
   uid or by its file, in every kind of document (chapters and descriptions included); facts of other entities naming
   it (a main portrait, any value or side); links between images and notes pinned to it; maps, as the base image and as
   a painted image; mentions; collections; timeline lanes; typed links to it. The owner's dialog, `wiki_delete`, the bin
   operation and the deleting job all use it. It reads by index, never every block: wiki migration `0051` adds two
   expression indexes on image blocks (`$.image`, `$.file`); the rest use `refs_to`, `image_links_to`,
   `image_notes_image` and `maps_image`. Budget: 50 images' uses under 100 ms at the 95th percentile on the perf world
   (`test/wiki/perf/fb140.perf.ts`; measured about 2 ms).

2. **Into the bin: one revision per image.** The revision operation `bin_image` takes the image off everything in 1
   (its image blocks deleted; a caption or paragraph beside them untouched; facts naming it withdrawn; links and notes
   removed with their records in `image_changes`; painted images taken off maps; mentions unlinked to their words;
   collection entries and lanes removed), deletes its entity, and puts a row in `image_bin` (migration `0051`): the
   file, the image, its name and size, who asked, the owner's words (an agent's), the revision, when it is due and its
   state (`waiting`, `deleting`, `deleted`, `restored`). Rulings naming the image stay as they were made. Each image is
   a revision of its own, so “Take out of the bin” (a revert of that revision) takes out that image alone; a selection is
   binned all or none. **A map's base image is refused, naming the map.** While it waits the file stays; Revert of the
   revision, or “Take out of the bin”, puts everything back and marks the row `restored`; reverting that revert puts it
   back in to wait. The same picture imported while it waits is reported as in the bin (`binned` in the import's
   report, `IMAGE_IN_BIN` to an agent) and no second image is made.

3. **Deleted for good by a background job** (`ImageBin`), once after the server is listening and then hourly: each due
   row is marked `deleting`; `imageUses` is run again and any live use puts the row back to `waiting` with the reason
   shown in the Bin; otherwise the file, every thumbnail size, the tiles (and their `map_tiles` row) and any staged
   original in the art import's folder are removed one at a time with `fs/promises`, then one transaction removes the
   `images`, `image_sources` and `image_files` rows and marks the row `deleted`. A stop after any step is finished on
   the next run; a file already gone is no error. Every path is built from a checked 64-character fingerprint and
   checked to lie inside `WIKI_IMAGE_DIR`. A file another wiki's image still uses is kept (only this wiki's row goes).

4. **Afterwards**: a revert that would bring the image back (its entity, an image block showing it, a fact naming it,
   a map showing it, a note or link of it) is refused: “<name> was deleted for good on <date>.” The reader, History and
   Review say “Deleted image: <name>” where the picture was, and nothing requests the missing file. The same picture
   imported later is a new image with a new uid (a uid is never reused) and comes off the list in 5.

5. **Backups and restores**: the deleted fingerprints are listed in `deleted-images.json` in the image folder (written
   whole to a temporary file and renamed; written before the rows go). The database row is the record; the file is for
   a restore of an older database. `deploy/restore.sh --wiki`, `offsite-restore.sh` (through `checkImageDir`) and
   `checkImageDir` pass over a listed image that is missing and say how many; an unlisted missing image still stops the
   restore. At start-up, an image on the list that the database still holds is deleted again: one revision by
   `bridge (deleted-images)` deletes its entity (`delete_entity`, plain), a `forced` row is made due at once, and the
   job deletes it without the use check (it went on purpose); its blocks read “Deleted image: <name>”. An image whose
   entity was made after its list entry's deletion is never one a restored database held: it is the same picture
   imported again, so it stays and its fingerprint comes off the list. (An import takes the fingerprint off the list
   before it records the new image: a failure between the two records nothing, and the start-up lists it again.) The
   start-up also lists any `deleted` row missing from the list. All three are logged with their counts (“wiki images:
   images deleted for good, put right after a restore”: `again`, `listed`, `unlisted`), and only when there is
   something to do.

6. **The dashboard**: “Delete for good” on an image's page (its header menu and its Image tab) and for a Gallery
   selection (at most 200). The dialog lists each image's uses, says how many are approved reference art, offers “Put
   in the bin (seven days)” and “Delete now”, which asks a second time and says it cannot be undone. The Gallery's
   **Bin** (`/w/gallery?view=bin`): thumbnail, name, size, who asked, when it goes, the reason it came back, “Take out of
   the bin”, “Delete now” and “Empty the bin” (both asked twice); what was deleted, by name and date, with no picture;
   and the **leftovers** (images whose entity was deleted before this change and that nothing uses, with their total
   size) with “Put them in the bin”. An image from LegendKeeper says “The frozen LegendKeeper snapshot may still hold the
   original.”; the snapshot store is not touched. Until part 2 (#266), every dialog says “Its copy on Drive is not
   removed yet.” The entity page's own Delete never deletes an image (it is refused there and on `delete_entity`).

7. **Agents**: `wiki_delete` on an image (as `entity`, or `images`, 1 to 50) goes to the bin, always, and needs
   `ownerWords`, the owner's own words asking for it; without them nothing changes. `preview: true` names each image,
   what uses it and when it would go, changing nothing. The answer names each image, what it was taken off, its
   revision and when it goes. No tool deletes now, empties the bin or shortens the wait. `delete_entity` on an image in
   a `wiki_revision` is refused and points to `wiki_delete`; `bin_image` from an agent without `ownerWords` is refused.
   The `art` guide topic says: retire what is no longer canon; delete only when the owner says delete.

8. **Setting**: `WIKI_IMAGE_BIN_DAYS` (default 7, 1 to 90), read each time an image is put in the bin.

## Consequences

- Revert stays the safety net for seven days; after that a deletion is final by design, and the refusal says so.
- A restore of an older backup no longer fails for an image deleted on purpose, and still fails for a real loss.
- Part 2 (#266) removes the Drive copy, from the same `deleted` rows (amendment 1).

## Amendment 1 (23 December 2026): part 2, the copy on Drive

**Proposed for the owner's decision of 22 December 2026 (FB-140, part 2 of 2, #266): an image deleted for good goes from
the off-site copy too, not only from the server. The owner merges.**

Until now the off-site runner sent the wiki's images with `rclone copy --ignore-existing` and never removed one, and the
bridge never talks to Drive itself.

1. **When**: only for a row of `image_bin` in state `deleted`, never while an image waits in the bin. Once a run of the
   bin's job has deleted files (and listed them; never a file another wiki still uses), it hands their fingerprints to
   the runtime, which leaves the runner a request.
2. **How**: a new request kind, `delete_images`, with the fingerprints only (at most 500 a request; more go in further
   requests). The runner refuses an entry that is not 64 hex characters, on its own, and says how many. It records each
   in the bridge database (migration `5900`, `offsite_image_deletions`: the fingerprint, `waiting`, `removed` or
   `failed`, attempts, when, and the last error in plain words; never a name). Before deleting, each is checked again:
   on `deleted-images.json`, and its file gone from the image folder (one still there waits; one no longer listed, the
   same picture imported again, is forgotten). The runner builds the path itself, `wiki-images/<aa>/<bb>/<sha>.webp` on
   the encrypted remote of the current folder, and deletes that one file with `rclone deletefile … --drive-use-trash=false`:
   never by pattern, folder or prefix, and not into `deleted/<date>/`. A request with no copy due is a pass of its own,
   which checks the folder as every step does (a folder this database never copied into is refused).
3. **Safe to repeat**: a file not there (rclone's exit 3 or 4) counts as done. A failure is recorded and left for the
   next run; every ordinary copy run also takes what is outstanding (at most 500 a pass). Every fingerprint on the list
   whose file has gone and that is not recorded as removed is outstanding, so the images deleted before this change,
   and any whose request was never written, go too.
4. **The runner's guards stay in force**: `refuseForeign` before any deletion, no pattern, folder or prefix.
5. **Never sent again**: each copy leaves out, by an anchored `--filter` rule of its own before the others, every listed
   image whose file is still in the folder (a restored older database's, until the next start deletes it again); the
   rest have no file to send.
6. **The list goes to Drive**: `deleted-images.json` is sent with every copy (`copyto` to `wiki-images/`, replaced when
   it changes; `WIKI_IMAGE_FILTERS` still lets only `*.webp` through the image step), and by a deletion pass before it
   deletes anything, so a restore made in between knows the image went on purpose. A restore pulls it with the images
   (`offsite-restore.sh`, through the runner) and says so; `checkImageDir` passes over a listed image that is missing.
7. **What the owner sees**: the Bin's list of deleted images says, for each, “Removed from Drive on <date>”, “Waiting for
   the next off-site run” (also whenever off-site copies are not set up) or the error. An older Drive folder the owner
   kept is never touched, and the Bin says so, naming it, when one exists. The dialogs and `wiki_delete` now say “Once
   it is deleted for good, its copy on Drive goes too, at the next off-site run.”
8. **Verify**: the verify run checks the snapshot store and the database copies, not the images, so it never reports a
   deleted image as missing (a test keeps it so).

No request file, log line, run record or row holds a secret or an image's name: fingerprints and counts only. Older Drive
folders, database copies on Drive (they hold an image's name and facts, never the picture, and are rotated as now) and
the LegendKeeper archive are out of scope.

## Amendment 2 (24 December 2026): DASH-5, the bin deletes only what it showed

From the December dashboard audit, agreed by the owner on 24 December 2026 (#327).

- **“Empty the bin” sends the images it listed**, as “Delete now” sends its one (`POST gallery/bin/empty`
  `{bins, confirm}`), and only those are made due. One put in the bin since stays, and the answer counts it
  (`addedSince`); one taken out (or deleted) meanwhile is passed over and named (`passedOver`). There is no form that
  makes everything in the bin due: `dueNow` takes a list only.
- **Binning several is several revisions**, one for each image, so the dialog no longer promises one Revert: it says
  “3 images are in the bin until …, each with its own Revert on Review”, with **“Take all of these out”**
  (`POST gallery/bin/restore` `{bins}`), which reverts each one's own revision, and no others.
