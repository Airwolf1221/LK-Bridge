# ADR 0151 — R1: a reader that's easier to use

**Status** Proposed, 18 December 2026. The owner's decisions of 18 December 2026. Governed by
[PLAN-v4](../PLAN-v4.md) (W4, the reading view) and the design record ([W-wiki](../design/W-wiki.md), topics 4 D and 7,
amended here). It builds on the reader of W4a ([ADR 0119](0119-w4a-the-reading-view-and-the-trials-loose-ends.md)), the
editor in place of W4c ([ADR 0122](0122-w4c1-the-prose-editor.md), [ADR 0125](0125-w4c4-sections-in-place.md)) and the
facts in place of W4c.2 ([ADR 0123](0123-w4c2-facts-and-new-pages.md)). R1.1, this record as first written, is the
reader's layout; R1.2 (the vertical timeline and event categories) amends it, below. Nothing an agent sees changes
but R1.2's three additions (an event's `category` field, the category on `wiki_timeline`'s items, and a line of the
guide): the tools, the `wiki_entity` shapes and the rest of the guide are as they were. No migration.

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

## Amendment: R1.2, the vertical timeline and event categories (18 December 2026)

The owner: the horizontal timeline is “a pain in my ass to use”. R1.2 makes a vertical list the default wherever a
timeline is shown, and gives events categories with colours, the list's tracks.

### 6. The vertical timeline

- **Where**: an entity's Timeline tab, Chronology, a saved timeline (and a new one), and a timeline block. A List | Chart
  switch keeps the choice in the address (`view=chart`; the list is the default, and an old `view=list` address opens
  it). A timeline block's choice is its own (the document's address is not the block's). The chart is unchanged. The
  W4c.2 list of the Timeline tab and the W4a list of Chronology are replaced by it; `wiki:view/chronology` is unchanged.
- **Data**: the chart's own view, asked with `list=1` (`timeline-view`): every row rather than only those switched on,
  and every mark rather than bins up to 20,000 a row (`LIST_MAX_MARKS`; 1,000 undated, `LIST_MAX_UNDATED`), with the
  event categories in order and their colours. The timeline's data is not changed.
- **The line**: a marker per item, a card per item: its track's chip, its title (a link), its date as written with its
  precision, and ⋮, which opens the item's panel (where it is told, its participants, and for the owner its date to
  edit) with “Add to timeline”. The margin says the date at the precision it is known to and the time since the item
  before (“571 days later”, “2 years later”, “the same month”), from the calendar engine (`src/wiki/timeline-gaps.ts`):
  at the coarser of the two precisions; days below two years (731 days), else whole years; months below 24, else
  years; KCY years with no year 0 where the calendar has none. No gap where either date is approximate, bounded,
  relative, recurring, a start known only as “unknown (by X)”, or wider than a year.
- **Uncertainty**: approximate is “c.” in the margin and a faded, dashed card with a hollow marker; bounded is “between
  A and B” on the card, its years in the margin and a bracket marker; a span says from and to and how long it lasted
  (“for 2 years”); “possibly” is labelled; a start known only by a bound is “by 5A 830”; the undated come last, under
  “Undated” (the owner adds an event's date there).
- **Tracks**: an event's category, in its colour; uncategorised events on a neutral track; a dated fact by its kind (the
  chart's rows: Office held, Title, Residence…), outlined. Each chip carries its name, so nothing is told by colour
  alone.
- **Filters**: a chip per track with its count (`aria-pressed`), and with several lanes a chip per lane; cards from
  several lanes interleave by date, each marked with its lane's number and name (for a screen reader). The filters are
  in the address (`hide=`, `hidelane=`) and the last choice for a timeline (its lanes) is remembered in the browser
  (`lkb.reader.timeline.filters.<lanes>`), put back into the address when it names none. On the Timelines page the
  list also removes a lane and narrows the whole wiki's, as the chart's lane headers do.
- **Dividers**: each Age and each of a person's lives (“Life: Kael the Returned”), and “Undated”, carry
  `data-toc-level` and an `id`, so the contents column lists them for this tab. A timeline block's do not (they are not
  the document's sections).
- **Long timelines**: from 1,000 entries the list draws only what is near the screen, each entry at its place in the
  line's full height so the page scrolls as if all were there; the dividers are always drawn. In that mode ⋮'s panel
  stands above the line.
- The chart's shared pieces (the server's shapes, the address and scale hooks, a mark's panel, the whole wiki's
  narrowing) move unchanged to `ui/src/reader/timeline-common.tsx`, so neither view imports the other.

### 7. Event categories

- **No migration.** The categories are the event type's own `category` field: a one-at-a-time vocabulary whose values
  are the list, in order, each with a colour (`colours`, a new optional part of a field). They change as any type
  does: a type change, one revision with Revert, refused from a chat without the owner's words (the `wiki_type` rule).
  `change_field` gains `colours` (a value's colour) and `order` (every value, once), with `removeValues`; removing a
  value takes its colour, and one events use is refused, as before.
- **Colours** are checked (`src/wiki/categories.ts`, shared with the reader): at least 3:1 against both themes' card
  surfaces (#ffffff and #21201d), and the chip's text, black or white whichever reads better, at least 4.5:1. A colour
  that fails is refused in words (“too dark against a dark card (2.7:1, at least 3:1)”), by the server and, before it
  is sent, by the Types page.
- **The seed**: the start-up pass `r1-event-categories` adds the field once per wiki, as one revision by `bridge
(r1-event-categories)` saying it was seeded: Historical, Political, Military, Personal, Religious & Divine, Magical,
  Relationships, with colours that meet the rule in both themes. A wiki whose event type already has the field, or has
  no event type, is left alone. It logs `wiki upgrade: the event categories seeded: the event type’s category field,
with seven categories and their colours` with `wikis`, `seeded`, `had`, `noEventType`, `revisions` and `ms`.
- **The Types page** has a section of its own (`ui/src/reader/categories.tsx`, two lines in the page): each category
  with its swatch, its events, and a preview on a light and a dark card with its contrast; add (a name and a colour),
  change a colour, move up or down, remove (not while in use).
- **Agents**: an event's category is a fact like any other (`wiki_set_facts`, one value from the list);
  `wiki_timeline`'s items carry it; the guide's `time` topic says to give an event its category, and `enrichment` to set
  each event's category from what it is (a plain fix). `enrichment` was trimmed to stay under the guide's 1,600
  characters a topic. `wiki_type`'s description names `colours` and `order`.

### Tests (R1.2)

- `test/wiki/r1-categories.test.ts`: the seed (one revision, its author and words, once only; left alone where the
  field exists); the seeded colours' contrast; an owner's add, recolour and move, each reverted in turn back to exactly
  the list before; refusals (too light, too dark, an unknown value, a partial order, removing a category in use); an
  event's category from the list only; `wiki_type` without and with `ownerWords`; the category on timeline marks and
  `wiki_timeline` items.
- `test/wiki/r1-timeline-gaps.test.ts`: gaps in days and years, at the coarser precision, no year 0, none where a date
  is too uncertain, a span's length, the margin's date.
- `test/ui/r1-timeline-list.test.tsx` (jsdom, the server's own reading functions): order, dividers and the contents
  column; gaps and every kind of uncertainty; tracks and their colours and text; filters in the address and
  remembered; lanes interleaved and filtered; List | Chart; an old `view=list`; ⋮'s panel; the timeline block; the
  Types page's categories (previews with contrast, a failing colour refused before sending, an add and a move each one
  change); a 5,000-item timeline drawing only what is near the screen.
- `test/e2e/timeline-list.spec.ts` (Playwright): the filters in a real browser (a track hidden, the address, remembered,
  Show all, the lanes, by keyboard with visible focus); the category's colour; nothing off a phone's screen;
  screenshots light and dark, wide and narrow, and the Types page's categories. `test/e2e/timeline.spec.ts` opens the
  chart with `view=chart`.

## Amendment of 24 December 2026 — How long between, exactly (UI-2, #295)

The owner's request of 23 December 2026; the two rules marked “the owner's” are his. This replaces the margin's
“days below two years (731 days), else whole years; months below 24, else years” in the R1.2 amendment above.

- **Between two dates known to the day**: whole years, then whole months, then the days left over
  (“14 years, 5 months and 1 day later”). Every month counts as a month, however short (the owner's): a month has
  passed when the same day of a later month is reached, or, where that month is too short to have the day (or that
  year lacks it), when it is over, on the first of the month after it. So from Sarias 18th, Highsun 4th is “2 weeks
  later” and Surion 1st “1 month later”.
- **Under a year**, the days left over are said in the calendar's own weeks (`weekdays.length`; eight days in the
  Kumikan calendar) and days; at a year or more, in days. A calendar without weekdays says days. Never more than three
  parts; nothing parts are left out; the last two are joined with “and”.
- **The days elapsed** follow in brackets (the owner's), with thousands separators, except where the words are already
  only days (“3 days later”). The margin puts them on a line of their own under the words, in its muted text, kept on
  one line; in the narrow layout (under 26rem) both stay inline. A span's length on its card reads in one run: “for 2
  months (34 days)”.
- **Known to the month**: years and months (“2 years and 3 months later”), no day count; **to the year**: years. The
  same day, month or year, “then”, “the same day, order not known”, “within a day”, and no gap where either date is too
  uncertain are unchanged.
- **How**: `src/wiki/timeline-gaps.ts` works out the parts once for both the gap and a span's length, from the engine's
  month lengths (`WikiCalendar.monthLength`, 0 where a year lacks the month) and KCY years with no year 0 where the
  calendar has none. Whole years by subtraction, then at most a year's months stepped through, never every month
  between. `arrange` only tells same-day events apart; the words are worked out as a row is drawn.
- **Tests**: `test/wiki/ui2-timeline-gaps.test.ts` (the owner's table, the short months, a gap never going backwards over
  three years of days from several starts, month and year precision across the missing year 0, a calendar without
  weekdays) and the margin in `test/ui/r1-timeline-list.test.tsx`.

## Amendment of 24 December 2026 — The time between any two events (UI-3, #298)

The owner's request of 23 December 2026: to pick any two events, not only neighbours, and see the time between them
(“how long after her coronation did this happen?”). No migration, no start-up pass, nothing written to the wiki, no new
route.

- **Starting**: an event's card in the vertical list (its ⋮) and an event's own page (under its header) offer “Measure
  from here”; while measuring, every other event offers “Measure to here”, and the first says “Measuring from here”.
  They are offered whatever the event's date: one that cannot be measured is said so in the bar.
- **The bar** stays at the reader's foot: “From _A_, Surion 25th, 4A 101. Choose another event”, with a search for
  events by name (the reader's search, `type=event`) and a close button. What is measured is kept in the browser tab's
  `sessionStorage` (`lkb.reader.measure`), so it survives moving between pages, tabs and timelines and goes when closed
  or when the tab is. It is sticky in the page's flow, so it never covers the last card; the reader's floating live
  notices sit above it (`--measure-bar-h`). Its code is a chunk of its own, loaded only while measuring.
- **The answer**: both events with links and dates as written, and the time between in UI-2's words, said from the
  event picked second: “_B_ is 2 weeks (16 days) after _A_”, “… before …”, “… on (in) the same day (month, year) as
  …”. The same time in either order. “Choose another” keeps the first event; there is no swap.
- **An event that lasted** is measured from its start. Where the earlier one lasted, a second line gives the time from
  its end to the start of the later (“From the end of _A_ to the start of _B_: 3 months (92 days).”), says “They
  overlap.”, or says its end is not known closely enough. Where only the later one lasted there is no second line: the
  earlier ended where it began, so it would only repeat the first.
- **Uncertain dates** follow UI-2: known to the month or year, coarser words and no day count; with no date, or one
  approximate, bounded, relative, recurring or known only “by” a date, the bar says so in plain words.
- **How**: `src/wiki/event-measure.ts` (pure, shared with the reader) says the time through `timeBetween` in
  `src/wiki/timeline-gaps.ts`, the function UI-2's gaps already used (`gapOf` now calls it); there is no second count.
  Each event's date comes from an existing read, the timeline of its own lane (`timeline-view?lane=e:<uid>&list=1`),
  which holds the event as a mark or among the undated.
- **Accessibility**: buttons and links throughout; the search takes focus when measuring starts and again after
  “Choose another”, the answer when it arrives; the answer is announced once by a polite live region that holds it
  only while it is shown.
- **Tests**: `test/wiki/ui3-measure.test.ts` (two events that aren't neighbours, in both orders; an event that lasted,
  apart and overlapping; dates known to the month or year, and with no date) and `test/ui/ui3-measure.test.tsx` (the
  bar surviving a move to another page and ending on close; the search, both orders and an undated event; keyboard
  only).

## Amendment of 20 December 2026 — Compare lives (P-07)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Beside the switcher, “Compare lives” opens a read-only comparison on the person’s page. Fetch it on demand
from `GET /api/admin/wiki/read/compare-lives?ref=`. Keep the switcher’s date order, but show the comparison
in recorded life order. Put the person’s own material once above the rows. Stack each life’s name, dates,
portrait and text on a phone. Use an approved portrait of that life within its period or leave the name alone.
