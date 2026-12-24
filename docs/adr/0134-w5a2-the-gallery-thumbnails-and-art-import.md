# ADR 0134 — W5a.2: the gallery in the reader, thumbnails and art import

**Status** Proposed, 15 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record's topics 7 (art),
3 (revisions and revert) and 4 (the reader). The first half, images in the model, outfits and agents identifying art,
is [ADR 0133](0133-w5a1-images-in-the-model-and-identifying-art.md).

## Context

After W5a.1 every image is an entity whose authority, what it depicts, outfit and period are facts, with notes pinned
to regions and links between images as revision operations, a dated main portrait, and batches. The owner had no way
to see or rule on any of it except through agents. The owner's decisions of 15 December 2026 stand: authority stays
Unreviewed until the owner rules, Unreviewed establishes nothing, and the owner's own edits need no ruling. With the
brief came one addition (the same day): a ruling an agent cites for an image's authority, or for a canon note, must be
about that image.

## Decisions

### 1. The gallery in the reader

- **A Gallery tab on every entity page** (the first generated tab): approved references first, then alternatives, then
  mood, each grouped by outfit and period (ungrouped last). A person's gallery includes its lives' images, each labelled
  by its life. Couple art is the one image listed in each depicted entity's gallery, never copied. Unreviewed images sit
  in a collapsed section with their count and a link to review them; retired ones are shown only when asked. It follows
  the reader's as-of date: an image whose period is dated shows only within it, and the tab says how many are from other
  periods.
- **An image's own page** (the Image tab, where an image opens): the image large (the 1,280 px thumbnail), its notes
  drawn as rectangles and polygons over it, and added (drag a rectangle; click a shape's corners, double-click or Enter
  to finish), moved (drag), reworded, marked canon or not, and deleted in place; its facts (authority by a button for
  each level, what it depicts, outfit and period, each added or taken off in place); its links, a sequence's images in
  order; the documents it is embedded in; its batches; and **Make main portrait** of something it depicts, with optional
  from and until dates.
- **The lightbox**: the full-size image with its notes overlaid; the arrow keys move through the group (wrapping),
  Escape or a click outside closes, and focus returns where it was.
- **The Gallery page** (`/w/gallery`, in the reader's bar): every image, filtered by authority, depicts, outfit, period,
  batch or unidentified (depicts nothing); it opens on the Unreviewed queue with its count. Click selects, shift-click
  selects a range, **Select all** selects the page; a bulk change (authority, depicts, outfit, period) is one owner
  revision; keys 1 to 5 set the selection's authority (approved, alternative, mood, unreviewed, retired), ignored while
  typing in a field. Pages of 100.
- **Every owner edit is one revision** by the owner (revertible on Review), announced on the wiki event so every open
  page reloads, and refused with `WIKI_SHADOW` (409) when the wiki is not writable (the live wiki while it is a shadow).
  The routes are `…/api/admin/wiki/gallery/…` (src/admin/routes/wiki-gallery.ts); each changing route is in the routes
  inventory ([ADR 0081](0081-v3-f12-direct-writes-review-safety-net.md)): none asks for the code.
- A period the owner adds (in bulk, on the image's page, or as a batch's choice) is dated when its words read as a date
  of the world's calendar ("4A 300"), as the LegendKeeper import dates one; a form ("her youth") stays words.

### 2. Thumbnails

- Two derived sizes, **320 and 1,280 px** on the longer side, WebP at quality 82, never enlarged, made once: the 320 at
  import, either on first request. They live under `WIKI_IMAGE_DIR/thumbs/<size>/<aa>/<bb>/<sha>.webp`, written to a
  temporary file and renamed, mode 0640. The stored image is never altered, re-encoded or compressed again.
- **Served to the signed-in owner only, in both `WIKI_IMAGE_SERVING` modes**, by the same checks as the images (another
  site 403, no session 401 with `no-store`), the same year-long private cache header, and the ETag `"<sha>-<size>"`. In
  `caddy` mode the bridge makes the thumbnail before granting it, so Caddy always finds the file; the existing
  `/wiki-images/*` block covers the new paths (no Caddy change). Only the two sizes and an exact fingerprint answer.
- Conversion runs in sharp's thread pool, never on the event loop, at most `WIKI_IMAGE_CONCURRENCY` at once; a queue
  beyond 1,000 waiting answers 503 `BUSY` with `Retry-After: 2`.
- **Kept out of the off-site sync**, by ordered filter rules on the images step, first match deciding: `--filter
'- thumbs/**' --filter '+ *.webp' --filter '- **'`, with no `--include` or `--exclude` beside them. rclone takes every
  `--include` before any `--exclude` whatever their order on the command line, so `--exclude thumbs/** --include
*.webp` would have sent the thumbnails (caught in review before merge). The test asserts that list, and the fake
  rclone now applies filter rules as rclone does: a thumbnail and an unfinished file in the image directory never reach
  the copy. Local backups do not copy images; a restore checks only the images the wiki refers to. A lost thumbnail is
  made again on request.

### 3. Art import

- On the Gallery page, **Import** takes image files or a ZIP, dragged in or chosen, with the batch's choices: what they
  depict, an outfit, a period, and an authority (the owner's own choice, default Unreviewed), and **also apply these to
  images already held** (off by default). Each file is streamed to the bridge as the request's body
  (`application/x-wiki-art`, never parsed or buffered) into `wiki-art-uploads/` beside the image directory (never in
  it); an upload left more than a day is removed when the next starts.
- **A background job** with its progress (reading, storing, recording; the batch's state `running`, `done` or
  `failed`), one at a time, tracked by the runtime for a clean shutdown. Each file is converted by the image pipeline
  (WebP at quality 90, WebP kept byte for byte), fingerprinted and deduplicated; its 320 px thumbnail is made.
- **A file already held makes no new image**: the report lists it with the image it is. A file twice in the batch is
  one image (the report lists the duplicate). A file whose image was since removed (a revert) is not made again. The
  batch's choices apply to held images only when "also apply" is ticked. New images are named from their tidied file
  names ("jade_court-dress.v2.png" is "Jade court dress v2").
- **One owner revision per batch** (the new images, their choices, and any applied to held images), with the images and
  the batch's items recorded in the same transaction. Importing the same batch again creates nothing and makes no
  revision.
- **ZIP safety** is the image pipeline's (src/images/archive-zip.ts, [ADR 0075](0075-v3-f7c-image-archives.md)): the
  number of entries (`IMAGE_ARCHIVE_MAX_ENTRIES`), each file's size (`UPLOAD_MAX_BYTES`) and the total uncompressed
  (`IMAGE_ARCHIVE_MAX_UNCOMPRESSED_BYTES`), sizes checked against what is read, entries sniffed as images; entry names
  are never used as paths; the converter's own limits (`IMAGE_MAX_PIXELS`, `IMAGE_MAX_FRAMES`, its timeout) apply.
  Non-images and refused entries are skipped and listed with the reason. The same limits bound loose files (their
  number and total). No new setting.
- A batch a stopped bridge left `running` is marked failed in words ("import the files again: every image already
  stored is reused") the next time a batch or the Gallery page is read.

### 4. A cited ruling is about the image

An agent's change of an image's authority (to anything but Unreviewed), and a note marked canon or not canon, already
needed a cited ruling of the owner's (ADR 0133). The ruling must now have that image, or an entity it depicts (or that
entity's person or lives), in its scope (or a fact of the image); any other is refused as `RULING_REQUIRED`, naming the
ruling, its summary, what its scope names, and why. The `gallery` guide topic says to scope the ruling so. The owner's
own edits are not checked.

### 5. The budgets

On a copy of the perf world at three times Arkona's size given 790 images (406 page images and 384 library assets; one
character depicted by 200), test/wiki/perf/w5a.perf.ts, in the `perf` job:

| Budget                                                      | Limit        | p95 measured (this container)                       |
| ----------------------------------------------------------- | ------------ | --------------------------------------------------- |
| an entity's gallery data, 200 images                        | under 100 ms | 4.5 ms                                              |
| a Gallery page, 100 images, filtered                        | under 150 ms | 24 ms (queue), 17 ms (period), 21 ms (unidentified) |
| a bulk change to 200 images, one owner revision             | under 5 s    | 90 ms                                               |
| a 4K image's first thumbnail (320 px)                       | under 500 ms | 286 ms                                              |
| an import batch's revision, 200 images, conversion excluded | under 10 s   | 199 ms                                              |

The batch's report carries `recordMs`, the revision's own time, so the last budget measures it alone (the whole batch of
200 small files took under 4 s with two converters).

The budget found a fault, fixed before the PR: a new image was created as an ordinary entity, so the near-duplicate
name check refused "Elsa 02" beside "Elsa 01" (and two `portrait.png` in different folders of a ZIP), failing the
batch. An imported image is created as distinct: a picture's name is a caption, not an identity.

### 6. The later feedback exports (FB-024 to FB-041)

The clear faults are fixed, each with its test (test/wiki/w5a-feedback36.test.ts, test/wiki/tools-write.test.ts):

- **FB-036**: a merge no longer adds the merged entity's name as an alias when the surviving entity already has that
  name (as its name or an alias, at the same dates or undated): the fact collapses into the one kept, as duplicate facts
  do. A different name still becomes an alias.
- **FB-034**: an as-of answer lists each relationship once, however many participant facts name the entity; the most
  certain gives its role and participation.
- **FB-030**: merging a person with lives into a type without lives (an artefact) is refused, naming each life and what
  to do: move what should stay, delete the life (`delete_entity`) earlier in the same revision, then merge.
- **FB-035**: a document's scope is seen. A change of it is said with its old and new lines, in the preview (`show`)
  and in the applied changes; `wiki_read` returns `scope` with the document's name; `wiki_search` returns `scopes`, the
  documents whose scope holds every word searched for; the `operations` guide topic gives `update_document {document,
name, scope: [lines]}`.
- **FB-029**: `wiki_impact`'s unlinked text of a life leaves out blocks that mention its person (or another of its
  lives): the name there is linked to who it is.
- **FB-027**: past a death's end (its resuscitation), the as-of answer still holds the death true, as ADR 0130 decided
  (it happened), and now says so in its reason: "It happened, and was undone: resuscitated …".
- **FB-026**: `resolve_name` (and `names` on the write tools) takes `blocks`: the name's plain words in those blocks
  become a mention in place, nothing else in them changing, though the revision does not otherwise edit them. A block
  where nothing would change is refused by name, at once. The `names` guide topic says so.

- **FB-040**: a draft that another writer's change broke (it creates an entity made meanwhile) can be repaired: an
  operation can be taken out while the draft already fails (the answer's `stillFails` says what still does; preview and
  apply check the whole draft again), and a new operation, `use_entity {ref, entity}`, names an existing entity by a
  local ref, so it can replace the `create_entity` that later operations use. The `revisions` guide topic says how.
- **FB-039**: a fact's end known only to come before a date (a reign ended by its state's fall) is written `end:
"before X"` with its start, and read as an end between the start and X: as of a date in between the fact possibly
  holds, after X it does not, and the bound is never taken for the end. Without a start it is refused in words. The
  `time` guide topic says so.
- **FB-037**: already fixed by W5a.1's FB-006 change (the report's build predates it): `calendar_date` reads "between
  Zahras 3rd, 4A 431 and Jehet 18th, 4A 433"; a test now holds that very form.

Left for the owner, with the reason:

- **FB-024, FB-025, FB-031, FB-032, FB-038, FB-041** are schema requests (fields for technology, culture, law, material
  and artefact; a character's dated personal faith, and individual traits and faculties):
  the types are the owner's to define (wiki_guide topic types), and each request lists the fields wanted.
- **FB-028**: which name an incarnation displays when its names are undated is a decision about the display rule
  (dates are never invented); the owner rules on it.
- **FB-033**: the occasional 500 under many parallel calls comes from outside the tools (the answer is the transport's,
  not a tool's refusal); it needs the bridge's error log at those times (`bridge_errors_recent`), which this build
  could not read. Not reproduced.

## Consequences

- Deploy: no migration (W5a.2 uses migration 0020's tables), no start-up pass, no new setting, no Caddy change, no
  re-import. Thumbnails are made under `WIKI_IMAGE_DIR/thumbs` as they are first asked for; art uploads wait in
  `wiki-art-uploads/` beside the image directory, which the bridge's user must be able to write (the data directory, as
  installed).
- The owner reviews art on the Gallery page; agents keep identifying it (`wiki_image`'s queues) and cite only rulings
  about the image.

## Not done

- Moving a single corner of a polygon note (a note is redrawn instead).
- Thumbnails made ahead for images held before W5a.2: each is made on its first request.

## P-08 amendment — Dress and adornment

Owner approval, 20 December 2026, “the owner has approved it”.

Open **Dress and adornment** on a culture to see approved references across periods, earliest first, with undated
examples apart. An explicit reader date narrows the dated periods. Group references by outfit and show a group
portrait once with its wearers. Each caption gives the evidence defined in ADR 0133. Follow the outfit, wearer
or image link, enlarge a picture to inspect pinned details, or select two approved references for an uncropped
side-by-side comparison. Alternatives and mood pieces have separate headings in a closed drawer. Unreviewed and
retired art stay out of this view. The ordinary Gallery is unchanged.

## UI-4 amendment — grouping by outfit first

The owner's decision, 24 December 2026 (brief #308), after one outfit of 57 pictures showed six headings in a person's
Gallery tab because the period's words were compared as written.

- **Outfit first.** An entity's Gallery tab has one heading per outfit, or set of outfits worn together, compared by
  uid (two outfits with the same name stay apart). The heading is the outfit's name. Pictures with no outfit come last,
  under “No outfit given”.
- **A period splits an outfit only when it says something.** Dated (a start or an end): a smaller heading giving the
  dates (“From Malakh 25th, 4A 524”), never the words; pictures with the same dates go together, earliest first. A
  form (undated, at most 40 characters, “Vampiric”): a smaller heading giving the form, compared without regard to
  capitals or spaces. Anything else never makes a heading; it stays on the picture's own page. Pictures with neither a
  date nor a form come first under their outfit, with no smaller heading.
- **The same rule for a culture's clothes.** Dress and adornment names a dated group by its dates and an undated one by
  its form, or “Undated”. One shared function (`src/wiki/period-heading.ts`) serves both.
- **The guide.** A period is a date or a form in a few words, and is left out when neither is known: the `gallery`
  topic, the image type's fields in the `enrichment` topic, and `wiki_image`'s `period` say so. The field's definition
  in the live type is unchanged, so no picture returns to the enrichment queue.
- **A nudge, not a refusal.** A write that sets an undated period of more than 40 characters is saved; its answer's
  `periodNote` says it will not group pictures, and to leave it out if the picture is only undated.

No migration; nothing in the wiki changes.
