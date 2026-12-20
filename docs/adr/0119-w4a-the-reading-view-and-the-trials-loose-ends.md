# ADR 0119 — W4a: the reading view, and the trial's loose ends

**Status** Proposed, 14 December 2026. The first half of PLAN-v4's W4 ("the reading view and the editor"): the reading
view. W4b brings the Tiptap editor on the schema decided here. Collections, the switch-over, nightly tasks, appraising
in place and W5 (gallery, drawn timelines, maps) are not in this stage.

## Context

The wiki (W1 to W3b) can be imported, read by agents and written through revisions, but a person can only read it
through the dashboard's admin pages. W4 asks for an entity page, the whole wiki as of a date, search with earlier names,
and documents rendered to HTML once per revision, with round-trip tests over the whole imported world (PLAN-v4, W4 exit
criteria). The owner's trial of W3b also left five small things (L1 to L5).

## Decisions

### 1. The reader: its own layout at `/ui/w`

- A reader layout without the admin sidebar, at `/ui/w/…`, behind the same owner sign-in (it is a route of the same
  dashboard bundle, rendered without the shell). "Read the wiki" in the Repository group leads to it; "← Dashboard" leads
  back.
- The **live** wiki by default; a switch to the trial wiki when one exists, which then shows the banner "Trial wiki: a
  copy agents write to. Nothing here is canon." The choice is carried in the address (`?wiki=trial`).
- Desktop and phone: the dashboard's palette, a measure of about 70 characters for prose, tables that scroll sideways in
  their own box (the page never does), images at most the column's width with the image entity's name as alt text,
  tabs operable from the keyboard (arrows, Home, End; roving focus). On a narrow screen the header scrolls away rather
  than cover the page.

### 2. Addresses

- `/ui/w/<address>`, where the address is an entity's address, uid or name (exact names first; more than one entity by
  that name lists the choices).
- A **former** name or address lands on the entity with a line saying so ("X was formerly Y."). A **folded, merged or
  deleted** uid lands on its target with a line saying what happened, from the store's whereabouts; a deleted uid with no
  target is "not found", in words.
- `/ui/w/<address>/<document>` opens one document's tab (by its slug); `#b_<uid>` scrolls to the block and highlights it
  (block uids already begin `b_`, so they are the elements' ids). Tabs keep the address as written, so following a
  former name and changing tab does not reload the page.

### 3. The entity page

- **Header**: the name as of the date, with every name it has had and their dates one click away; the type; identity
  facts as of the date (given name, surname, race, naming culture, life state, fate, born, died) with their truth
  labelled: contested, unresolved, deduction, "sources changed", and a note where the fact carries one. Nothing is
  rounded into certainty. A portrait when an approved reference image depicts it.
- **Tabs**: one per document, in order, with its scope under the title; then the generated tabs Relationships (with
  phases), Lived timeline (with each date's precision in words), Open questions (read only) and Mentioned in (each
  passage with the words written and a link to its block).
- **Sidebar**: memberships and offices, what a place is within (the whole `contained_in` chain), dependencies and
  related sources, tags, active workstreams.
- **Lives**: a person with several lives shows each, the one the date falls in first (from born and died).
- **Stubs** are marked, and generated from their facts and mentions.

### 4. Rendering: one schema, HTML once per document version, references filled in when serving

- **One ProseMirror schema module** (`src/wiki/schema.ts`), on `prosemirror-model` (a new dependency, MIT, no DOM).
  Every block type, frame, inline and mark of the wiki's content has a node or mark; `blocksToDoc` and `docToBlocks`
  convert losslessly (tested over the whole imported fixture world, and through JSON). W4b's Tiptap editor reuses it, so
  the reader and the editor cannot disagree about what a document is.
- **HTML on the server.** The schema's `toDOM` specs are serialised by the module's own small serialiser (escaping every
  text and attribute, checking each tag and attribute name), since `prosemirror-model`'s `DOMSerializer` needs a DOM.
- **Cached once per document version** (`src/wiki/render.ts`). A document's own version does not move when one of its
  blocks is edited, so the key is the document's version with every live block's uid, version and position. The cache
  lives in memory beside its service (a trial wiki replaced on disk opens a new service, so a new cache), bounded at 48
  million characters, least recently used out.
- **Fact references never stale: filled in when serving** (the brief's second strategy). Three things depend on records
  elsewhere: a mention's target (renamed, merged, folded or deleted since), a fact reference's value, and an image's name.
  The cached HTML holds only markers for them; every serve fills them in from the records as they stand, in a handful of
  queries however many there are. No write path has to know which documents show a fact. Chosen over invalidation
  because invalidation would make every fact, name and merge write find the documents that show it, and a missed path
  would serve stale truth silently; the serve-time cost is measured (a cached document's HTML, filled, p95 under 1 ms
  on the fixture world against a 20 ms budget).
- **Mentions** link with the words written. Hovering shows the type and current name, with "formerly “X”" when the words
  are a former name, or "X was merged into it" when the mention was redirected; a merged or folded mention leads to its
  target. A mention of a deleted entity with no target is plain text, marked.
- **Images** come from `/wiki-images/aa/bb/<sha>.webp`, lazily loaded, alt text the image entity's name.
- **Safety**: text and attributes are escaped; links are only http(s), `mailto:` and the wiki's own (`wiki:entity/…`,
  `wiki:document/…`, `wiki:view/…` become reader addresses); any other link is kept as text, marked refused. No stored
  HTML is ever emitted, no inline script or style attribute (the CSP's `style-src 'self'` holds; tested on the whole
  imported world: no `script`, `style` or `on*` attributes).

### 5. Finding

Search (names with "formerly", passages with links to their blocks, facts; a type filter; exact names first); browse by
type with identity-fact filters (race, naming culture, life state, member of) and "hide stubs"; a geography tree from
`contained_in`, loaded a level at a time; wiki-level documents in their own section; the chronology in pages.

### 6. The date

One date control in the header, defaulting to the world's present (5A 931). It says back what it understood ("Reading as
of Isar 5A 910") or why it cannot read the date ("I can’t read “X” as a date. Try a year such as “5A 910”, …"). The date
is carried in the address (`?asOf=`). Names, facts, the sidebar, relationships and lives follow it; documents are shown
as written, with a quiet line saying so.

### 7. Endpoints

`GET /api/admin/wiki/read/{info,entity,document,relationships,timeline,questions,mentions,search,browse,geography,documents,chronology}`,
owner session only, each taking `wiki=live|trial` (default live) and `asOf`. An unreadable date is 400 `WIKI_DATE`; a
missing trial 404 `WIKI_NO_TRIAL`. The first page loads the entity, its first document and the date: never the whole
wiki.

### 8. Budgets (p95, fixture world at three times Arkona; `test/wiki/perf/w4a.perf.ts`)

| Operation                                                | Budget       | Measured locally |
| -------------------------------------------------------- | ------------ | ---------------- |
| An entity page's data                                    | under 100 ms | 1.4 ms           |
| A document's HTML from the cache, references filled      | under 20 ms  | 0.8 ms           |
| A cold render of the largest document (about 150k chars) | under 500 ms | 22 ms            |
| The reader's search                                      | under 100 ms | 11 ms            |

The cold render is budgeted on the largest document of Arkona's size (the world's largest at or under 165,000
characters); the fixture's generated chronology, 3.1 million characters, is rendered cold too and reported without a
budget (about 600 ms).

### 9. The trial's loose ends

- **L1**: a placeholder followed by a scope or time qualifier ("None established in this source", "Unknown at present", "Not applicable for this pairing")
  is still a placeholder, not a name.
- **L2**: a mononym's surname is an established fact, "no surname (mononym)", with the note it was imported with, not a
  gap or a placeholder. The import counts mononyms in its report. The value is not a name: the names dictionary reads
  only names and aliases, and the surname field's vocabulary leaves it out, so the prose check never treats it as one.
  `IMPORT_VERSION` is now `w4a-1`.
- **L3**: reverting several revisions together is one revision (migration 0009, `revert_targets`), reverted as one.
- **L4**: "also unlinked" names the entity each name would find ("(e_…, type)").
- **L5**: a document's rename is said in words even when the same change also moves it.

## Consequences

- The owner must **re-import the live wiki** (`IMPORT_VERSION` `w4a-1`), then re-clone the trial wiki.
- A new dependency, `prosemirror-model`; W4b adds Tiptap on top of it.
- The render cache costs memory (bounded at 48 million characters, roughly 100 MB at worst) and is lost on restart; a
  cold document renders in tens of milliseconds.
- Serve-time filling means a document's HTML is never wrong about a name or a fact, at the price of a few indexed
  queries per serve.
- CI's e2e job uploads desktop and phone screenshots of an entity page (`reader-screenshots`).
- The e2e server now opens a reader world in both wikis (live and trial), so every browser test runs with the wiki on.

## Amendment of 20 December 2026 — Around this person (P-09)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

On Relationships, the reader can open “Around this person” for the open life and the person’s own record.
Include a life-only relationship when deciding whether to show the tab. The date control updates the roles
and phases. Expanding one participant fetches that exact record’s relationships in one batch, keeping the
original person visible. Expanding another replaces the previous expansion. Deduplicate by relationship uid.

Show four other participations per junction before “Show remaining participants”. Offer keyboard access to
the same paths as sentences. “Family only” matches whole recorded family role labels on both sides.
An unrecognised role stays available under all roles. Never read kinship from a name or a passage.
