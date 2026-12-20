# ADR 0152 — R2: the owner's controls in the reader, and small pages

**Status** Proposed, 18 December 2026. The owner's decisions of 18 December 2026. Governed by
[PLAN-v4](../PLAN-v4.md) (W4, the reading view) and the design record ([W-wiki](../design/W-wiki.md), topics 4 D and 5,
amended here). It builds on the reader of R1.1 ([ADR 0151](0151-r1-a-reader-thats-easier-to-use.md)), which stays as
it is; the Gallery and image pages of W5a ([ADR 0134](0134-w5a2-the-gallery-thumbnails-and-art-import.md)); retiring a document of
W4e ([ADR 0132](0132-w4e-retiring-documents.md)); and the maps of W5c ([ADR 0142](0142-w5c1-maps.md),
[ADR 0143](0143-w5c2-the-map-editor-wiki-map-the-map-block-and-the-map-finding.md)). R2.1, this record as first written, is the owner's controls and full-size art;
R2.2 (descriptions and small pages) amends it. R2.1 has **no migration**; R2.2 is wiki migration **0035** (0032 is
held for E1 and 0034 for R1.2).

## Context

The owner, 18 December 2026, with three screenshots:

- right-clicking a gallery tile (Zhuang Fangyi's Blue-and-White Formal Dress) offers only the thumbnail; right-clicking
  the viewer gives the page's menu, not the image's;
- documents can't be renamed or deleted from the page, and the tabs come in the order they were made;
- an entity can't be deleted from its page, and a map's name, place and art can't be changed from its page;
- a ceremony stub (Ahd al-Shuala) shows a notice, five empty tabs and “+ New document” (R2.2);
- a link says nothing about where it goes until it is followed, and search and lists give a name and type only (R2.2).

What the reader did: the image page's and viewer's notes layer covered the whole picture and caught every right-click; a
tile was a button around a 320-pixel thumbnail, and the viewer showed the 1,280-pixel version. Documents were ordered by
a stored `position` (null for nearly all) and then by when they were made.

## Decisions (R2.1)

### 1. Full-size art

- **The notes layer catches no right-click.** It takes pointer events only on the notes themselves, and over the whole
  picture only while a note is being drawn or dragged (`.image-notes`, `.image-drawing`, `.image-dragging`), on the
  image page and in the viewer. A right-click on the picture is the browser's image menu.
- **The viewer and the image page show the full-size file.** The large version (1,280 px, usually cached) shows first and
  is replaced by the file as uploaded once it has loaded (`FullImage`).
- **Every tile is a link to the full-size file**: the entity's Gallery tab (its outfit groups included), the Gallery
  page, an image's sequence, and the header's portrait (collections list entities, not image tiles). A plain click still
  opens the viewer; a middle-click, Ctrl- or ⌘-click, or “Open link in new tab” opens the full size. A selectable tile
  on the Gallery page keeps shift-click for selecting a range.
- **The viewer has “Full size”**, a link opening the file in a new tab.
- **The full-size file opens inline** at its uploaded resolution: `Content-Disposition: inline`, `image/webp`, cached
  privately for a year, and only for the owner's session, as before.

### 2. Renaming and deleting documents

- **A ⋯ menu on the open document's tab** (not on right-click, which stays the browser's): Rename, Delete…, Move left,
  Move right. Shown only on a writable page.
- **Rename is inline**: the tab becomes a text field (Enter saves, Escape cancels), saved through `update_document` with
  the version read. A name another of the entity's documents has (case and accents ignored) is refused, saying so. **The
  old address keeps working**: the reader's page carries each document's former slugs (from its change history), so
  `/w/<entity>/<old-slug>` opens the renamed document and the address is replaced with the new one.
- **Delete** confirms with the document's name and size; the passages elsewhere that link into it (`#b_…` links to its
  blocks) are listed first. It is W4e's retiring (`retire_document`, now made with the version read), so Revert undoes
  it. The W4e “Document ▾” menu stays for the redirect choices it offers.

### 3. Document order

- **Automatic is the default**: a Core document first (“Core”, or a name ending in “ Core”, case ignored; several Core
  documents A–Z among themselves), then the rest A–Z. A–Z ignores case and accents and sorts numbers naturally
  (`Intl.Collator('en', {sensitivity: 'base', numeric: true})`: “Book 2” before “Book 10”). A LegendKeeper index
  (routing) document stays last. `src/wiki/document-order.ts`.
- **Manual**: the owner drags a tab onto another, or uses Move left or right, and the order is kept exactly as given.
  While an entity is manual, a new document (made, rehomed, merged or folded in) goes at the end.
- **Sort A–Z** shows only while an entity is manual (“Arranged by hand.” under the tabs), and returns it to automatic.
- **Storage — positions, through an op.** The order is the documents' existing `position` column, which is in each
  document's recorded state, so its history and Revert are the documents' own. An entity is manual exactly when one of
  its live documents has a position. The owner's change is one op, `order_documents {entity, documents: [{uid,
version}…]}` (every live document once, each with the version read; refused if stale or if a document is missing) or
  `{entity, automatic: true}` (clears the positions; refused if already automatic). One revision per change.
- **Lives**: the same rules per person and per life; each is ordered among its own documents.
- **Everywhere the same**: the reader's page (tab bar and contents) and `WikiService.entity` — so `wiki_entity`, and
  `wiki_read`'s default document (the first) — read the order through `inDocumentOrder`. The wiki has no export of an
  entity's documents of its own; the off-site copy is the database, whose positions carry the order.
- **On deploy every entity starts in automatic order**: the once-only pass `r2-automatic-document-order` clears any
  stored positions (one revision per wiki, author `bridge (r2-automatic-document-order)`, on Wiki review with Revert) and
  logs `{entities, documents, cleared, revisions}`. Every page's tabs re-sort whether or not it finds anything, because
  the order is worked out when read.

### 4. Deleting an entity

- **“Delete…” in the owner's ⋯ menu** on the entity's page (and on a map's).
- **The dialog lists what goes with it**: its documents by name and size, its own facts and names, a person's lives, a
  map's features.
- **And what refers to it, grouped**: mentions by document with their counts, facts by subject and property, links,
  collections, timelines, map features, maps of it, and images that depict it.
- **When anything refers to it, the owner chooses**:
  - _send them to another entity_ (the entity picker; the existing redirect of `delete_entity`: mentions keep their
    words, facts and links re-pointed, its uid leading there), or
  - _keep the words as plain text_: a new `delete_entity {plain: true}`. Mentions become their own words, unlinked, with
    their marks; facts naming it are withdrawn; links to and from it and its tags go; collection entries and timeline
    lanes are removed (a timeline left with no lanes is deleted); map features are unlinked and a map of it loses its
    place; images no longer depict it.
- **With nothing referring to it, the dialog simply confirms.**
- **The outcome in words** before confirming: “Deletes Ahd al-Shuala; 5 mentions in 3 documents become plain text…”.
- **One revision; Revert restores exactly** (tested against a dump of every table it touches). The documents are
  retired, a person's lives deleted with theirs, a map's features deleted, then the entity.
- **What the bridge already protected stays protected**: an entity named by an open question or a ruling is refused
  under plain text (resolve or re-point them first); send-to is refused for an image and for a person whose lives are
  referred to (a life cannot lead to something that is not one). The art of an image stays in the library.

### 5. Maps

On a map's page, the owner's ⋯ menu (shown only on a writable page):

- **Rename…**: the entity pages' dated rename (`RenameForm`), unchanged.
- **What it shows…**: the map's `place`, with the entity picker (or none), through the map editor's `place` change.
- **Base image…**: another image from the Gallery, or one uploaded through the Gallery's import. **Features stay where
  they are**: they are placed in the base image's pixels, so every live feature, and the scale's two points, is moved
  with the frame by the new size over the old (the scale per pixel follows). The same picture at another size keeps
  every feature over the same spot. **A different shape** (ratios more than 1 per cent apart) is said before saving —
  features would be stretched — and the button reads “Replace it anyway”.
- **Painted images…**: replace or remove each. A painted image is drawn over the base image's frame whatever its size, so
  nothing moves; a different shape from the base image is said. Adding one stays in the map's editor.
- **Delete…**: the entity dialog of part 4, which lists the map's features and what refers to it, with the same choice.
  The art stays in the library.
- Scale and speeds were already editable (W5c.1, the side panel).
- Each change is one owner revision made with the map's version (a stale one refused: “changed while you had it
  open”), which Revert undoes. Routes: `GET`/`POST /wiki/edit/map/art`, `POST /wiki/edit/map/painted/remove`.

### Rule throughout

Every owner change is a revision on Wiki review, made with the version read, refused plainly when stale (“This changed
since the page was read… Nothing was saved: reload the page and try again.”), undone by Revert, and never a deletion
outright. Owner controls show only on a writable page.

## Decisions (R2.2), amending this record

The owner's decisions of 18 December 2026, the second half of the brief.

### 6. A description on every entity

- **What it is.** One to three sentences saying what the entity is, at most **1,000 characters**: anything longer is
  refused, saying so (“Tarek Voss’s description is 1,214 characters: a description is one to three sentences, at most
  1,000 characters. Shorten it (nothing was saved).”), checked when a revision is applied, whoever writes it.
- **It is prose.** Mentions, live checks (lifespan, prose, deduction, identity), its revisions with Revert, exactly as
  any passage.
- **Storage — a document of its own kind.** `documents.kind = 'description'`, with the entity's `entity_id`, named
  “Description”, no `position`. At most one live description per entity (the person and each life may have one). It is
  never a tab: the tab bar, the document order, `order_documents`, a document's name check and the documents
  `wiki_entity` lists all read `kind = 'entity'`; the canon checks read both kinds. Deleting and merging an entity carry
  its description as they carry its documents: deleted, its description is retired with it; merged, it moves to the
  entity kept unless that one has its own (then it is retired); redirected, it is retired. Migration 0035 rebuilds
  `documents` to widen the `kind` check, keeping every row. _Considered:_ a column on `entities` (no blocks, so no
  mentions, checks or Revert of its own); a fact (a value, not prose); an ordinary document named “Description” (it
  would be a tab, and a name the owner could already have used).
- **On the page.** At the top, where the stub notice was: the person's, then the open life's beneath it (“This life:
  Mehrana al-Khalid”). The owner edits it in place like a section (Ctrl+S saves); one that doesn't exist yet is made
  empty on the first click (`POST /wiki/edit/description`, an owner revision) and opens in the editor. With no
  description a reader sees nothing and the owner sees “Add a description”.
- **Not a stub.** An entity with a description that has words in it (for a life, its own or its person's) is no longer a
  stub and has no Stub badge. An empty description (made and not yet written) doesn't count.
- **In search and lists** as a muted line under the name, cut at the end of a sentence (at most 200 characters, else at
  a word with “…”): the reader's search (names and passages, a description's own passage opening the entity's page at
  it), Browse, a collection's members, a type's list; `wiki_search` (160 characters).
- **The link preview.** On desktop, a pointer resting on a link to an entity for **450 ms** shows a card: name, type,
  span (born–died, or its date), portrait thumbnail and the description (300 characters; a life without one shows its
  person's). Never on touch: only a mouse pointer (`pointerType`) on a device that hovers with a fine pointer. Escape,
  scrolling, a click or the pointer leaving the link closes it. It is placed below the link, or above it when there
  isn't room, never over the line being read, and kept inside the window. Previews are kept for the page's life (a cache
  by address and date), so a second hover is immediate. `GET /wiki/read/preview?ref=&date=`.

### 7. Tabs only when they hold something

- **Generated tabs show only when non-empty**: Gallery (an image depicts the entity or a life), Relationships, Lived
  timeline (an event it took part in, or a date of its own), Unresolved (a point or an open question about it), and
  Mentioned in (a passage on another entity's page mentions it). Each is an indexed `EXISTS`, inside the page's budget
  (the perf test measures them: under 10 ms for the five together).
- **No action is hidden with a tab.** What only a tab offered moves to the sidebar's Add: “An image” (the import dialog,
  the new image depicting this entity), and “A document” when “+ New document” isn't shown.
- **One tab's worth is a section.** With a single tab, its name is a heading (with its ⋯ menu for a document) and there
  is no tab bar; “+ New document” becomes “A document” in Add. With none, the page is its header and description.
- **The stub notice is gone**; the Stub badge stays for an entity with no words at all.

### 8. Agents

- `wiki_entity` returns `description` (`text`, `document`, and its blocks with versions, or null) and the documents in
  the page's order (`documentOrder`: automatic or manual).
- `wiki_search` results carry the entity's description, short (160 characters).
- `wiki_create` takes `description`.
- `wiki_edit` edits a description as a passage: `description` (the entity) and the whole text, made if there is none.
- `wiki_edit` `documentOrder`: the order set, or `automatic: true` to return to it, on the owner's instruction only.
- `wiki_delete` gains `plainText` (references kept as plain words; not with `redirect`) and says it is only for when
  the owner has said so in the conversation.
- `wiki_guide` gains the topic `descriptions`: every entity should have one, written from canon only (for a stub, what
  the passages mentioning it say); what it is comes first; no design history, no dates or claims canon doesn't hold.
  Enrichment does the description first; the nightly sweep gives one to an entity it reviews without one, if canon
  says enough; deletion only when the owner said so in this conversation.

## Accessibility

Each ⋯ menu is a button (`aria-haspopup="menu"`, `aria-expanded`) opening a `menu` of `menuitem`s: ArrowDown opens it
on the first item, the arrows, Home and End move, Escape closes it and returns focus to the button, Tab closes it.
Dragging a tab has a keyboard alternative (Move left, Move right), after which focus returns to the tab. Dialogs are
modal, take focus on their first control, hold it (Tab cycles inside), and return it on closing. Focus is visible
throughout. R2.2: “Add a description” and the Add links are buttons; the import dialog holds and returns focus as the
others do; the preview card is a `tooltip`, adds nothing a keyboard needs (the link itself is reachable and followed as
before) and closes on Escape.

## Tests

- `test/wiki/r2-owner-controls.test.ts`: automatic order (Core, accents, numbers, routing last); manual, new documents at
  the end only while manual, Sort A–Z, Revert; stale and incomplete orders; a person and a life, a document rehomed to a
  manual life; renaming with the version, a taken name, the former slug, Revert; passage links and retiring with the
  version; deleting an entity on the frozen map world (mentions, facts, a link, a collection, a timeline, map features,
  a map of it, an image depicting it): the preview's groups and words, plain text and send-to each reverted exactly; the
  simple confirmation; a person with lives; the once-only pass.
- `test/wiki/r2-map-controls.test.ts`: rename; place with a stale version refused; a base image of the same shape
  moving features and the scale; a different shape warned; painted images replaced and removed; delete; each reverted.
- `test/wiki/serve.test.ts`: the full-size file inline, `image/webp`, at 2,400 × 1,600 as uploaded.
- `test/ui/r2-owner-controls-ui.test.tsx` (jsdom, the server's own functions): the portrait as a link, a modified click
  left to the browser, the viewer's Full size; the notes layer's rules; the tab menu by keyboard, rename and a taken name,
  Move right and Sort A–Z, delete with the size and version; the entity delete dialog with plain text; nothing on a page
  that is not writable. `test/ui/w5a2-gallery.test.tsx` now finds a tile as a link.
- `test/e2e/wiki-owner.spec.ts` (Playwright, the real bridge): the full size from the portrait and the viewer; a
  document renamed, its old address; a tab dragged, then Sort A–Z; an entity deleted as plain text, then reverted on
  Wiki review; screenshots light and dark, wide and narrow.

R2.2:

- `test/wiki/r2-descriptions.test.ts`: the 1,000-character limit; mentions and the live checks; Revert; a person's and
  a life's; made empty and found again; search and list lines.
- `test/wiki/r2-small-pages.test.ts`: each generated tab hidden when empty and shown when not; the Ahd al-Shuala
  fixture end to end (no tabs, made, described, no longer a stub); the preview's fields.
- `test/wiki/r2-agents.test.ts`: `wiki_entity`'s description and order, `wiki_search`'s line, `wiki_create` and
  `wiki_edit` with a description, `documentOrder`, `wiki_delete` with `plainText`, the guide's text.
- `test/ui/r2-small-pages-ui.test.tsx`: the one-section layout, Add carrying An image and A document, Add a description
  for the owner and nothing for a reader, the preview card (hover after the pause, none on touch, Escape, the cache).
- `test/wiki/perf/w4a.perf.ts`: the page's budget with the tab counts, and a preview.
- `test/e2e/wiki-small-pages.spec.ts`: Ahd al-Shuala written from its page; the preview card wide and narrow, and none
  on a phone; screenshots light and dark, wide and narrow.

## Consequences

- Every page's tabs re-sort on deploy: what was creation order is now a Core document first, then A–Z.
- `wiki_entity` returns documents in the page's order. New ops: `order_documents`, and `delete_entity {plain: true}`.
  The agents' tools gain them in R2.2 (on the owner's instruction only).
- The design record's topic 4 D gains the owner's controls and the order.
- R2.2: migration 0035 rebuilds `documents` (every row kept; no once-only pass). Pages lose their empty generated tabs
  and the stub notice; stubs show the Stub badge until described. Topic 4 D gains the description, the small page and
  the preview; topic 4 E the description line.

## Amendment (20 December 2026) — Questions on deletion

This replaces the question guard in part 4. Ordinary deletion lists the ids of open questions naming the entity.
Plain-text deletion withdraws those questions in the same revision because the entity was deleted. Review records
each withdrawal and Revert reopens those questions. Rulings still prevent plain-text deletion.

The withdrawal record from migration 0029 determines whether a question is closed even when its stored state is
open. Answered and withdrawn questions retain their words and item ids. The dashboard labels a deleted entity
“(deleted)”. Existing withdrawals need no repair pass.

## Amendment of 20 December 2026 — Words as written (P-07)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Show each record’s own description. Quote up to 280 characters of a paragraph under an explicit Personality
heading or at the start of a Personality document. Link to the original block. Mark the words “as written”.
Leave missing material out. Keep the existing description editor and its draft on the page. The comparison
adds no tab and writes no biography.
