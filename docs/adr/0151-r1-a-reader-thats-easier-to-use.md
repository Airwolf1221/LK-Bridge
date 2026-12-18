# ADR 0151 — R1: a reader that's easier to use

**Status** Proposed, 18 December 2026. The owner's decisions of 18 December 2026. Governed by
[PLAN-v4](../PLAN-v4.md) (W4, the reading view) and the design record ([W-wiki](../design/W-wiki.md), topics 4 D and 7,
amended here). It builds on the reader of W4a ([ADR 0119](0119-w4a-the-reading-view-and-the-trials-loose-ends.md)), the
editor in place of W4c ([ADR 0122](0122-w4c1-the-prose-editor.md), [ADR 0125](0125-w4c4-sections-in-place.md)) and the
facts in place of W4c.2 ([ADR 0123](0123-w4c2-facts-and-new-pages.md)). R1.1, this record as first written, is the
reader's layout; R1.2 (the vertical timeline and event categories) amends it. Nothing an agent sees changes: the
tools, the `wiki_entity` shapes and the guide are as they were. No migration.

## Context

The owner, 18 December 2026, after reading the live wiki:

- documents should feel like tabs: “I don't want to cause a tab refresh when swapping from Fangyi's character core to her
  biography”, and with lives (Tamamo, Mehrana) “it's very disruptive”;
- the biggest wish is “a table of contents for the open document (maybe on the left for PC)”, because “it's SUCH a pain
  having to scroll through everything”;
- the sidebar shows notes they don't need: “Member of: Zhen Lineage · from Surion 33rd, 4A 317”, not the paragraph
  after it; “We need to use the space better”, with collapsible sections “because there's so much STUFF”;
- the horizontal timeline is “a pain in my ass to use” (R1.2).

What the reader did: a tab went through `useGo`, which changed the address and scrolled to the top; the document view
refetched and showed only “Loading” until it arrived. Each life was an entity page of its own, and the page was keyed by
the address, so moving between lives rebuilt everything.

## Decisions (R1.1)

### 1. Documents switch in place

- **The page stays mounted.** The header, the tab bar and the sidebar are the same elements before and after a switch
  of document tab, generated tab or life. Only the tab panel changes.
- **A cache per request** (`ui/src/reader/cache.ts`): the reader's API path (the entity or document, the life, the
  as-of date, the project) maps to its answer. A path read before shows at once with no request. An uncached one keeps
  the previous view on screen, dimmed (`aria-busy`), until the new one has arrived and drawn
  (`ui/src/reader/panel.tsx`); there is no blank “Loading” between documents. At most 80 answers are held, the least
  recently used dropped first.
- **Dropped whole** on an owner's save in the reader (a document, a section, a fact, a link, a name), on every `wiki`
  stream event of a revision applied or reverted (by an agent, another tab, a revert), and when the live stream starts
  afresh (it may have missed one). A view on screen keeps what it shows until it is next read; a save still refreshes
  only what it changed, as before.
- **Prefetch.** Once the open view has drawn (and 150 ms more), the page's other documents and its other lives are read
  quietly in the background, **two at a time**, as the dashboard's own requests. Documents over **200,000 characters**
  of text are left out and load when opened (Arkona's largest is about 150,000; the limit keeps out only generated
  giants such as a whole chronology). The entity page carries each document's length (`documents[].chars`, summed from
  its blocks' text). A view opened while its prefetch is on its way waits for that request instead of asking again. A
  prefetch answered after the cache was dropped is not kept.
- **Scrolling never jumps to the top.** If the tab bar is on screen it stays where it is; if it has scrolled off, the
  page scrolls just enough to put it under the sticky header. A `#b_…` link still scrolls to its block, once the
  document holding it is on screen.
- **The address changes with each switch**, so Back returns to the previous document (or life).
- **Budget**: a cached switch on the perf world's largest document (about 150,000 characters) draws in under 100 ms,
  measured in the browser by the Playwright spec `test/e2e/reader-layout.spec.ts` (twenty switches, p95), as the map
  slider's frame is. Measured here: p50 24 ms, p95 28 ms.

### 2. One page per person, with a life switcher

- **The address: `?life=`.** A person's page names its open life in the query, `/w/<person>[/<tab>]?life=<life's
address>`, not in the path. The path's second part stays the tab (a document's slug or a generated tab), as every
  existing link has it; a life in the path would have been ambiguous with a document whose slug is a life's address, and
  would have meant a third path part for a tab. Without `life`, the open life is the one the reader's date falls in,
  else the first.
- **A life's own address** (`/w/mehrana-al-khalid-life-1`, its uid, a name it had) opens the person's page on that life:
  the server answers the person's page with `arrival.life` set, and the reader rewrites the address to the person's
  with `?life=` (replacing the history entry, keeping the tab, the hash and the date). Mentions of a life lead there, so
  every existing link keeps working.
- **The switcher** sits above the document tabs: each life by its name and dates (“5A 880 – 5A 905”, “from 5A 906”),
  the life the reader's date falls in first and marked so, the open life pressed. Arrow keys move between them. Switching
  changes the life's documents, facts and sidebar in place, with part 1's caching and scrolling.
- **The header** shows the person's own facts and the open life's identity facts, in one list; the open life's names are
  listed (and added) with the person's, under “In the life …”.
- **The sidebar** shows the open life's memberships and offices first, then the person's own; the rest of its facts
  likewise. The tabs list the open life's own documents first (drawn dashed), then the person's.
- **The read API only.** `GET /api/admin/wiki/read/entity?ref=&life=` answers with the person's page when `ref` is one
  of its lives (`entityPage(…, { onPerson: true, life })`); each life carries its `address` and `dates`, and the page
  its `openLife`. Without the option `entityPage` is unchanged, and so is everything agents read.

### 3. Contents

- **On wide screens** (1,200 px and up) a left column lists the open document's headings, nested to three levels below
  the topmost; it is sticky, highlights the section being read (the last heading above a line just under the header;
  at the page's foot, the last heading in view), scrolls smoothly to a clicked heading (instantly when reduced motion is
  asked for), scrolls inside itself when long, and collapses to a narrow strip. Whether it is open is remembered per
  browser.
- **On narrower screens** a “Contents” button at the top of the document opens the same list as a drawer (a dialog:
  focus moves into it, Escape and the scrim close it, choosing a heading closes it and scrolls there).
- **It follows the open tab**: a document lists its headings; a generated tab with no sections shows none; R1.2's
  timeline will list its Ages or years (the hook is `[data-toc-level][id]`). Wiki-level documents (`/w/doc/…`) and
  stories (acts and chapters) have it too.
- **It is read from the page as drawn**, not from the document's data: the headings of the visible panel, skipping any
  hidden view and the section editor, re-read when the panel changes. Its links are plain links that scroll; they do not
  change the address and sit outside the prose, so click-to-edit and block links are untouched.

### 4. A quieter sidebar

- **Notes behind a marker.** A fact's note, and a “possibly” reason, are hidden by default behind an ⓘ button: click or
  tap pins it open (Escape closes), and on a pointer that hovers it previews. This holds in the sidebar, the header's
  facts and relationship phases. Short standing labels (“possibly”, “unresolved”, “contested”, “deduction”) stay
  visible. The fact editor still shows everything.
- **Every section folds**, with its count in its heading (Memberships and offices, Within, Maps, Facts, Participants,
  Dependencies, Related sources, Add, Tags, Workstreams). The first two sections present start open and the rest
  closed; each section's state, once changed, is remembered per browser.
- **The whole sidebar folds away** (“Hide the sidebar”; “Show the sidebar” brings it back), remembered.
- **Three columns** on wide screens (contents, the page, the sidebar); compact one-line fact rows and tighter spacing.
  Prose keeps its reading width.

### 5. Remembered choices

`localStorage` holds only per-browser choices (`lkb.reader.contents.open`, `lkb.reader.sidebar.open`,
`lkb.reader.sidebar.<section>`; R1.2 adds the timeline's filters). Every read and write is wrapped: a failure (no
storage, a full one, a value that does not parse) changes nothing but the memory.

## Accessibility

The tab bar keeps its tablist behaviour (arrow keys, Home, End). The life switcher is a group of toggle buttons
(`aria-pressed`) with arrow keys. Section toggles are buttons with `aria-expanded` and `aria-controls`; the note marker
is a button with `aria-expanded` and `aria-describedby`; the contents is a `nav` whose current entry carries
`aria-current="location"`. A dimmed view is `aria-busy`. Focus is visible throughout, and nothing is shown by colour
alone.

## Tests

- `test/ui/r1-reader-layout.test.tsx` (jsdom, the server's own reading functions): the same header and sidebar
  elements after a switch; a cached or prefetched document with no request; the previous document kept, dimmed, while an
  uncached one loads, and a prefetch shared rather than repeated; the scroll rule; Back; a revision applied dropping the
  cache; a block link; the life switcher in place, the date's life first, a life's address; contents nested to three
  levels, a click scrolling there without changing the address or opening the editor, collapsed and remembered, the
  drawer, none for a generated tab, a wiki-level document's; notes behind the marker with standing labels shown;
  sections folding with counts, remembered; the sidebar folding away; the editor still showing the note.
- `test/wiki/r1-reader.test.ts`: `entityPage` with `onPerson` (a life's address, the open life, lives' addresses and
  dates, the order of documents and their lengths).
- `test/e2e/reader-layout.spec.ts` (Playwright, the real bridge): documents and lives switching with no full reload,
  Back; the cached switch budget; the contents column (levels, highlight, click, collapse remembered across a reload)
  and the drawer on a phone; screenshots light and dark, wide and narrow.
- `w4a.perf.ts` measures the entity page's data as the route asks for it (`onPerson`).

## Consequences

- The reader's own read API gains `life` and the fields above; the agents' tools, `wiki_entity` and the guide do not
  change.
- The page is no longer rebuilt per life: anything keyed to the address must follow `page.uid` and `openLife`.
- The design record's topic 4 D (each entity has one page) now says a person's lives share it.
