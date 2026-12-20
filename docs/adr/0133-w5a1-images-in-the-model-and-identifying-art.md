# ADR 0133 — W5a.1: images in the model, outfits, and agents identifying art

**Status** Proposed, 15 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record's topics 7 (art),
3 (revisions and revert) and 4 (the reader). The second half, the gallery in the reader, thumbnails and art import, is
[ADR 0134](0134-w5a2-the-gallery-thumbnails-and-art-import.md).

## Context

Images have been entities since W2b ([ADR 0108](0108-w2b-images-backups-and-import-refinements.md)): what each depicts,
its authority, outfit and period are facts, and `image_notes` and `image_links` were made then but nothing wrote them.
The owner decided on 15 December 2026 that the gallery comes first in W5, that an agent's suggestions about an image
(depicts, outfit, period) land as facts at once and are revertible, that authority stays Unreviewed until the owner
rules (Unreviewed establishes nothing), and that authority the owner states in conversation is applied directly. The
wiki feedback export (FB-001 to FB-014) arrived with the brief.

## Decisions

### 0. Small fixes and the feedback export

- **FB-001.** A retrospective name is listed as retrospective with the date it came into use, never "formerly":
  `wiki_entity` (`retrospective`, `inUseFrom`), `wiki_search`, the reader's search ("later known as “…”, in use from
  …"), its arrival line and a mention's title.
- **The revert's later work** is found by the order revisions were applied (the largest `changes` id each holds), not
  by revision id: a draft opened before the reverted revision and applied after it is later work. The comment on
  `Applier.retireDocument` now says what it does (the blocks are left alone; their references are lifted by one side
  effect; the document is marked deleted last).
- **FB-002.** The prose check's name-at-a-date claim is skipped in a sentence about a name being taken, given or looked
  back on ("became", "born", "adopted the name", "known as", "renamed", "later", …) and in a sentence of several dates
  (a summary). **FB-005.** A stored culture with a qualifier ("Ancient Menkheti") agrees with the plain value written
  ("Menkheti"), and a value written with one ("ancient Draconic") names another form and is never compared. A
  once-only start-up pass, `w5a-prose-feedback-rule`, checks the open prose findings again under the rule and resolves
  (never dismisses) those it no longer finds.
- **FB-004.** `wiki_impact` of an entity mentioned in a wiki-level document (a guide, a narrative) lists the mention
  under the document; it no longer fails with "No entity null".
- **FB-006, its clear part.** `calendar_date` reads the wiki's "between A and B" as the range A - B, marked bounded, so
  a date the guide teaches is never refused there. The rest of FB-006 (an undated office projected back to birth;
  attested-by and uncertain bounds) is the owner's.
- **FB-008.** `wiki_search` with `type` and no text lists every entity of that type by name, paged (`after`).
- **FB-014.** A mention in a draft's Markdown may name an entity the draft creates by its `$ref` (`[[$ref|words]]`); a
  `$ref` the draft does not create is refused in words.
- **Left for the owner** (model decisions, not faults): FB-003 (identity-copy findings with no writable item), FB-006's
  model questions, FB-007 (an undated fact is true at every date), FB-009 (a legal status field), FB-010 (institution
  duty rotations), FB-011 (species fields), FB-012 (retyping to a type with lives), FB-013 (recurring ceremony dates).

A second export (FB-015 to FB-023) arrived during the work:

- **FB-020 (wrong canon).** Answering a question about an unresolved point settled the whole point by default: the
  answer form's "My answer settles the point" started ticked (W4c.6, ADR 0127). It now starts unticked, reads "My answer
  settles all of this point", and quotes the point beside it, so a narrow answer (what type a thing is) leaves a broad
  point open unless the owner says it settles all of it. This amends ADR 0127's default; the operation is unchanged.
- **FB-023.** A lifecycle stage (a polity's founded, reformed, dissolved) is not a field: it is an event whose
  participant fact names the entity with the stage as its role, as `lifecycle` has always been read (design 1F). The
  types guide says so, and writing a stage as a field is refused with how to record it; a dissolved entity keeps its
  names.
- **FB-018.** Raw `set_fact` (and `rename_entity`, `create_entity`) in `wiki_revision` take the forms `wiki_set_facts`
  takes: plain text or a number as the value, `{date: "in words"}`, and a start or end in words. A refused value says
  which forms there are.
- **FB-022.** `wiki_workstream` closes a finished workstream (`close`, with a hand-off summary kept as its last
  decision) and reopens one on purpose (`reopen`); a closed workstream takes no new revision, and the reader's sidebar
  already lists only active ones.
- **FB-021.** The sidebar link operation `set_link` (W4c.2) was missing from the guide's `operations` topic: it is
  listed, with re-pointing after a split (remove, then add).
- **FB-015.** Covered by FB-006's fix: `wiki_rename`'s `from` reads "between A and B" as a moment known only to fall
  between them: before A the entity is read under its earlier name, after B under the new one. Tested.
- **Left for the owner**: FB-016 (a vehicle type), FB-017 (event outcomes, counts and sides), FB-019 (magic fields).
  FB-016's three provisional equipment entities can be retyped with `retype` once the owner adds the type.

### 1. Outfits are entities

- A type `outfit` (alias; `worn_by`, an entity, dated: when it was worn), with documents like any entity, listed by
  `wiki_guide` topic `types`. The image type's `outfit` names an outfit entity, and its `authority` is one at a time.
- **`w5a-outfits`**, a once-only start-up pass, defines both types (approved: the owner's decision) and makes each
  image's text outfit an outfit entity: one per distinct text (case and spacing aside) per wearer, the wearer being each
  person the image depicts (people and lives; when it depicts none, whatever it depicts). The fact keeps its uid, dates,
  sources, status and authorship (its value changes); couple art gains a fact for each further wearer with the same
  dates, sources and status. One revision by the import, revertible; counts logged (text facts, outfits created, facts
  converted and added, facts with no wearer).
- **`w5a-lk-outfits`** carries the LegendKeeper-era records over (`art_outfits`, `art_outfit_aliases`,
  `art_outfit_pieces`, v3 F7, [ADR 0070](0070-v3-f7-guided-character-art.md)) from the bridge's database, read only. Each record
  becomes an outfit entity, or reuses an outfit of that name already worn by the same character (one the first pass made);
  its aliases become alias names; each piece's image, matched through `image_lk`'s asset id, is given the outfit fact.
  The wearer is the character of that name when exactly one bears it, else the one person every matched piece depicts.
  It lists, never guesses: pieces with no image in the wiki, characters it could not match (the outfit is made without
  a wearer), projects with no wiki. It needs the bridge's database, so it waits, unrecorded, for a start that has it
  (the trial wiki's starts do not; a clone of the live wiki carries it). The upgrade interface gains a context for it.
- The import puts each image it brings in the wiki's "LegendKeeper import" batch.

### 2. Images in the model

- **Notes and links are revision operations**, recorded as changes and reverted exactly:
  `add_image_note {image, region, text, canon, rulings}`, `edit_image_note`, `delete_image_note`, where the region is a
  rectangle `{kind: rect, x, y, w, h}` or a polygon `{kind: polygon, points}` in fractions of the image (inside it);
  `link_images {from, rel, to, position}` and `unlink_images`, rel `variant`, `same_outfit` (both ways: the link named
  the other way round is the same link) or `sequence` (ordered by position, the next one by default). Each change is a
  row of `image_changes` (the state before and after); a revert puts back what was there, and a later edit of the same
  note or link becomes a `revert_overlap` question, never overwritten.
- **Authority and canon need a ruling from an agent.** An agent's revision that sets an image's authority to anything
  but unreviewed, or marks a note canon or not canon, cites the owner's ruling (`rulings`), or is refused with
  `RULING_REQUIRED`, saying why and pointing to `wiki_ruling` and the Unreviewed queue. Plain notes, setting unreviewed,
  and the owner's own edits need none.
- **The main portrait** is a dated `main_portrait` fact on the depicted entity (every type but image has the field),
  naming an approved reference that depicts the entity, its person or one of its lives; anything else is refused. As of
  a date the header shows the choice holding then whose image applies then (the entity's own before a life's, the
  latest begun first), else the first approved reference that applies. An agent sets one only when the owner asked in
  the conversation (the guide says so; a ruling is not demanded, as the owner's request is the ruling).
- **As of a date** an image with a dated period applies only within those dates; one with no dated period (a form such
  as vampiric, or none) applies always. The header, the gallery's data (`src/wiki/gallery.ts`) and `wiki_image` follow
  the date.
- **The sweep** hands out no images (`wiki_sweep next`); outfits are handed out like any other entity.

### 3. Agents identifying art

- `wiki_image` gains `queue: 'unidentified'` (images depicting nothing) and `queue: 'unreviewed'` (no ruling on their
  authority), each narrowed to one import batch on request (`batch: ib_…`), oldest first and paged; each image as image
  content with its facts, its batches and the file name it arrived under. `asOf` on every form: an entity's images that
  do not apply then are left out and counted (`notShown.otherPeriods`); one image says `appliesThen: false`.
- `wiki_guide` topic `gallery`: the authority levels and what each establishes; suggest depicts, outfit and period as
  facts (couple art depicts both people and their relationship; a new outfit is made as a stub; a period gets dates
  where known); never set authority or mark a note canon without the owner's ruling in this conversation; plain notes
  and links; and that the owner's one step is the Gallery's Unreviewed queue. The `operations` topic lists the five
  operations; `nightly` says images are worked through the queues.
- `bridge_info` names the new options among the newest (stage W5a).

### Records

Migration 0020: `image_notes.rulings` (the rulings a note cites, `[]` for every note held); `image_changes`;
`image_batches` and `image_batch_items`, with one "LegendKeeper import" batch per wiki holding every image it has. Every
record already held is carried forward; tested on the imported fixture world taken back to 0019. No re-import;
`IMPORT_VERSION` unchanged.

## Consequences

- Deploy: migration 0020 runs at start, then the start-up passes `w5a-prose-feedback-rule`, `w5a-outfits` and
  `w5a-lk-outfits` (once each, logged with their counts). No new setting, no Caddy change.
- An image's outfit can no longer be free text: an agent names an outfit entity (or makes one as a stub).
- The budgets for W5a are in PLAN-v4's table; ADR 0134 measures them on the perf world with images at three times
  Arkona's count.

## Not done

- The gallery in the reader, thumbnails and art import: [ADR 0134](0134-w5a2-the-gallery-thumbnails-and-art-import.md).
- The feedback entries left for the owner, above.

## P-08 amendment — evidence for dress and adornment

Owner approval, 20 December 2026, “the owner has approved it”. On membership the owner confirmed
“No, use only cultural belonging for membership”.

A culture's wardrobe is a read of image `outfit` and outfit `worn_by` facts. Include an outfit image that depicts
the culture directly or has a wearer with established `culture` evidence for the depicted period. An entity reference
must identify that culture. The complete text of a facet must match exactly one culture in this wiki by name or alias,
allowing differences of case, Unicode normalisation and spacing. A person's name and `naming_culture` supply no evidence.
Check the named life or require agreement across possible lives when only the person is known. Omit uncertain joins.
Dated evidence cannot qualify undated art. Count each person once even if several links lead to them.

No facts are written. Approval of a picture establishes no general rule about how the culture dresses.
