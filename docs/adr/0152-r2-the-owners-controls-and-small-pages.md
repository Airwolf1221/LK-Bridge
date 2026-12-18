# ADR 0152 — R2: the owner's controls in the reader, and small pages

**Status** Proposed, 18 December 2026. The owner's decisions of 18 December 2026. Governed by
[PLAN-v4](../PLAN-v4.md) (W4, the reading view) and the design record ([W-wiki](../design/W-wiki.md), topics 4 D and 5,
amended here). It builds on the reader of R1.1 ([ADR 0151](0151-r1-a-reader-thats-easier-to-use.md)), which stays as
it is; the Gallery and image pages of W5a ([ADR 0134](0134-w5a2-the-gallery-thumbnails-and-art-import.md)); retiring a document of
W4e ([ADR 0132](0132-w4e-retiring-documents.md)); and the maps of W5c ([ADR 0142](0142-w5c1-maps.md),
[ADR 0143](0143-w5c2-the-map-editor-wiki-map-the-map-block-and-the-map-finding.md)). R2.1, this record as first written, is the owner's controls and full-size art;
R2.2 (descriptions and small pages) amends it. **No migration** (0035 was reserved and is not used).

## Context

The owner, 18 December 2026, with three screenshots:

- right-clicking a gallery tile (Zhuang Fangyi's Blue-and-White Formal Dress) offers only the thumbnail; right-clicking
  the viewer gives the page's menu, not the image's;
- documents can't be renamed or deleted from the page, and the tabs come in the order they were made;
- an entity can't be deleted from its page, and a map's name, place and art can't be changed from its page;
- a ceremony stub (Ahd al-Shuala) shows a notice, five empty tabs and “+ New document” (R2.2).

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

## Accessibility

Each ⋯ menu is a button (`aria-haspopup="menu"`, `aria-expanded`) opening a `menu` of `menuitem`s: ArrowDown opens it
on the first item, the arrows, Home and End move, Escape closes it and returns focus to the button, Tab closes it.
Dragging a tab has a keyboard alternative (Move left, Move right), after which focus returns to the tab. Dialogs are
modal, take focus on their first control, hold it (Tab cycles inside), and return it on closing. Focus is visible
throughout.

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

## Consequences

- Every page's tabs re-sort on deploy: what was creation order is now a Core document first, then A–Z.
- `wiki_entity` returns documents in the page's order. New ops: `order_documents`, and `delete_entity {plain: true}`.
  The agents' tools gain them in R2.2 (on the owner's instruction only).
- The design record's topic 4 D gains the owner's controls and the order.
