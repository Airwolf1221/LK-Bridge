# Arkona wiki — design decisions

> **Status.** The specification for stages W1 to W6 ([ADR 0104](../adr/0104-the-bridge-becomes-the-wiki.md),
> [PLAN-v4](../PLAN-v4.md)). Settled with the owner on 12 December 2026 and copied here verbatim from the W1 brief's
> appendix; only Markdown structure (headings, lists, the table) has been added. Where any other document seems to
> differ from this one, this one wins. Change it only through a decision record.

The plan: replace LegendKeeper as the AI-facing store with a wiki the bridge hosts itself. LegendKeeper stays as the
owner's writing space, tied to the wiki with two-way sync. This record holds what has been decided; open questions are
listed separately. Started 12 December 2026.

Guiding principle: the repository should make creative development easier, not make every conversation feel like
repository administration. The store enforces safeguards quietly, rather than leaving them to conventions that every
conversation has to follow.

## Decided

### Direction

- The bridge becomes the wiki: the store of record for AI work. It is no longer a middleman to LegendKeeper.
- It is built from scratch, not by extending an existing wiki platform. It runs on the bridge, using proven components
  underneath (SQLite, ProseMirror). No off-the-shelf wiki handles entity-first records, the time model or rulings, and
  extending one would bring back someone else's constraints.
- Nothing is kept just because it works today. Anything built only to fit LegendKeeper is up for removal.
- There are no full snapshots. Every write, by an agent or by the owner, updates the wiki and its indexes immediately.
  History is kept as revisions per page, backups are kept off-site, and the change log records what changed.
- There is no approval queue. Agents write what the owner has agreed in conversation; every change applies directly and
  is revertible (topic 3). "Not canon yet" lives in two places only: the owner's Draft pages in LegendKeeper, and a
  revision that has not been applied, which is never visible half-done.
- The owner wants changes to appear where they are reading and to return to the same passage, item or map view.
  [ADR 0154](../adr/0154-live-entity-pages.md) records the live views, pause control, handling of drafts and the
  choice to leave Browse and search in their current order until the owner refreshes them.

### Images

- Images are stored on the server as WebP at quality 90, and nowhere else. No originals are kept.
- Each image is stored under a fingerprint of its contents, so it is backed up once and only once.
- An image is compressed once. Anything that is already WebP is stored exactly as received, never compressed again.
- Backups are cloud-only. A full scratch restore was already proven when backups were introduced; repeat it whenever the
  backup format changes.

### Core model (topic 1)

**A.** Types are data, defined per wiki. Each type (character, polity, place, office, relationship, event, institution,
artefact, …) has its own fields. Types are versioned and approved by the owner, the way the pack works now. Adding a
type or a field is an edit, not a release.

**B.** Facts and prose divide the work by kind.

- Structured facts are authoritative for the structured core: identity, names, species, dates, offices, relationships,
  memberships and events.
- Prose can mention a fact as a live reference, or simply write freely. A live check flags prose that states a
  structured fact in plain words and disagrees with it.
- Personality, motivation and lived experience stay in prose, which is authoritative within its own scope.

**C.** Identity is separate from names.

- Every entity has a permanent identity. Names are facts with the dates they apply.
- A reference stores which entity it points to and the words written. It follows the entity's current name only if it
  was written that way.
- So renaming an entity never rewrites historical wording.
- A name, a given name and a surname are each one at a time (the owner's decision, 17 December 2026; ADR 0150): a new
  one ends the old the day before. Names used alongside one another are aliases or epithets; a retrospective name was
  never lived under. Two lived names at once are warned of and raised as an overlap finding, never refused.
- A dated name contains the given name and surname held on that day, in either order. Ignore case, accents
  and hyphenation. Check only when both parts are known. The reader lists the open life's names first,
  then the person's, and offers every life in order. The heading identifies its own editable name fact
  (the owner's decision of 19 December 2026, ADR 0153).

**D.** One entity has several named documents.

- Each entity holds its identity once, with documents attached (Biography, Personality, Art, …). Each document has a
  defined scope of the facts it owns.
- This replaces separate owner pages that each repeat the identity block.
- Relationships and events are entities in their own right, so they belong to all their participants and are not filed
  under one of them.
- A relationship has a history of phases, not several separate relationships. For example: host-to-be, then husband and
  reigning emperor, then husband and imperial predecessor. Each phase holds the dates it applies, so the page shows what
  the relationship meant at the as-of date.
- Race, culture, nationality, residence and allegiance are separate facts. For example, a Foxian of Black Imperial
  Shenxian culture needs no exception anywhere.

**E.** Incarnations are part of the core model from the start.

- A person has one or more incarnations. Each incarnation has its own birth, death, names and life events.
- A fact attaches to the level it belongs to: the person (for example the soul or divinity) or one life (for example the
  titles held in that life).
- Retrofitting identity would mean migrating everything later, which is why incarnations come first.

**F.** Institution lifecycles need no special machinery. A type definition lists its lifecycle stages (conceived,
planned, established, activated, relocated, reformed, dissolved, …). Each stage is an event in that role, so the
institution's page shows them in order.

**G.** Who knows what is modelled now and built later.

- It is a kind of fact: who holds the knowledge, the fact concerned, the state (knows, believes, believes something
  false, or unaware), and start and end points, which can be events.
- The schema allows it from the first stage. The tools and checks (for example "could this character know this here?")
  come after the LegendKeeper tie.

### Time (topic 2)

**A.** A date is stored as the named date, not as a position on the timeline.

- A date is held as the absolute year (KCY), the month by its identity (not its position in the year), and the day,
  with a precision.
- Ages are only a way of displaying a year, so relabelling the Ages changes no stored data.
- The date's position on the timeline is derived and recalculated whenever the calendar changes. The calendar itself is
  data, defined per wiki and versioned.
- The owner does not expect to change month or year lengths, but did so with Baisheng, so the design must survive it.
- When the calendar's structure changes, any date that no longer exists (for example a day beyond a shortened month, or
  a month that was removed) becomes a question for the owner. It is never moved or adjusted silently.
- Renaming a month changes only its label, because the month's identity stays the same.

**B.** Every date carries its precision. A date can be exact (to the day, or to the time of day), a month, a year,
approximate (a centre with a tolerance), bounded, relative (after or before other events), or unknown.

- Internally each date is stored as an earliest and latest position for queries, but its type is kept and shown. No
  date is ever presented as more precise than the owner made it.

**C.** The start and end of a fact can be events. A fact can hold "until the marriage" instead of a typed date. Relative
dates follow the events they are anchored to, so moving one event moves everything tied to it.

**D.** An as-of query answers true, false, possibly, unresolved or contested, and never invents certainty.

- An end “unknown after X” says that the fact held through X and possibly holds afterwards (ADR 0153).
- Possibly: the dates aren't precise enough to decide. The reason is shown.
- Unresolved: the fact itself is an open question. For example, Purandukht II's disappearance is established but her
  fate is not, so a view after it shows her fate as unresolved, never as alive or dead.
- Contested: competing claims exist. Each claim is shown as an established claim, and none of them is taken as the
  truth.
- Uncertainty is never rounded into a definite statement.

**E.** The chronology is generated from events. Age tables, timelines and event counts are views over event entities.
Nobody maintains them by hand.

**F.** Lived order is separate from presented order.

- A biography may be written in any order (flashbacks, or a structure chosen for effect).
- The order things happened is held by the event entities.
- The wiki can show both: the biography as written, and a generated lived timeline whose events link to the passages
  that tell them.

The calendar engine already in the bridge (month rules, leap rules, eras) is kept.

### Canon and governance (topic 3)

**A.** Canon content has three statuses.

- Established is the default and is never marked.
- Necessary Deduction is marked and cites the facts it follows from. It is flagged automatically when any of those facts
  changes.
- Explicitly Unresolved is an open-question record attached to the fact it concerns. Answering it once closes it
  everywhere.
- Proposals live in unapplied revisions and superseded material lives in history, so neither exists in canon.
  Unsupported content is flagged by a check. "Current canon only" is therefore true by construction.

**B.** The owner's rulings are records. A ruling holds what was decided, when, its scope (the entities and facts it
covers) and the owner's words. Facts can cite rulings, and a later ruling can supersede an earlier one with the history
kept. The answers given through I1.3 become the first rulings.

**C.** Revisions are atomic.

- A revision moves from Draft (the agent working) to Applied (as one transaction: all of it or none) to Verified (the
  live checks pass against the finished change).
- A revision shows its impact and a diff that sets out what it means.
- A workstream groups related revisions with the creative decisions agreed so far and its open questions. It is the
  durable hand-off between conversations.

**D.** Nothing waits for approval, and everything can be reverted.

- There is no approval queue. The owner asked for LegendKeeper's version of one to be removed, and the same reasoning
  holds here.
- Housekeeping (formatting, links, typos that change no fact) applies automatically and is listed quietly.
- Every other change applies directly, appears on Review, and can be reverted.
- Reverting works even after later edits have landed.
  - A revert is a three-way merge of the revision's before, its after, and the current state.
  - Facts the revision changed that nothing has touched since go back to their earlier values. Prose blocks go back the
    same way.
  - Where a later edit changed the same fact or the same words, that overlap becomes a question for the owner and is
    never overwritten.
  - Anything later that depends on the reverted change (a correction citing it, a deduction from it) is listed through
    impact analysis.
  - A revert is itself a revision, so it can be reverted in turn.

### Organisation (topic 4)

Organisation is a set of views over entities, not a place where things are filed. Nothing has a single home, so nothing
is ever moved to express what it is. There is no hand-maintained folder tree: the owner does not think in folders when
writing.

**A.** Most organisation is generated.

- Browsing by type is filtered by fields, so lists are always correct and never kept up by hand.
- Tags that come from facts (naming culture, race, polity, …) are automatic, so they cannot drift from the facts, and
  their order means nothing.
- Free tags remain for things that are not facts: themes, motifs, favourites.
- The geography tree is generated from facts, and it changes with the as-of date.
- Places relate to each other in four distinct ways, each its own kind of fact:
  - physical containment;
  - effective control;
  - legal sovereignty;
  - claims, including disputed ones.
- The geography tree follows physical containment, so a city stays on its continent whoever rules it. The political view
  follows effective control, with legal sovereignty and claims marked where they differ from it. This keeps the default
  view simple without falsifying the world.

**B.** The whole wiki can be viewed as of a date. Choosing a date re-renders everything for that moment: who ruled
where, who was alive and under which name, which offices were held, and which art references applied.

**C.** Curated collections belong to the owner. A collection is either a fixed list or a saved query that stays correct
as the facts change. Collections replace navigation-only pages, and one only exists when the owner wants it.

**D.** Each entity has one page.

- Header: the current name, with earlier names one click away; the main portrait from the approved references; the type
  and key identity facts. All of these are generated and follow the as-of date.
- Tabs: one for each document, plus generated tabs for the Gallery, Relationships, the lived timeline and open
  questions (each only when it holds something: R2.2).
- Sidebar: memberships, offices held, dependencies, and the workstreams active on the entity.
- A person's lives share the person's page (the owner's decision, 18 December 2026; ADR 0151). A switcher above the
  tabs lists each life by name and dates, the life the reader's date falls in first; the open life's identity facts
  join the person's in the header, its memberships and offices come first in the sidebar, and its documents first in the
  tabs. A life's own address opens the person's page on that life.
- Moving between documents, generated tabs and lives is like moving between tabs: the page stays where it is and
  nothing is rebuilt (18 December 2026; ADR 0151).
- A table of contents of the open document sits on the left on a wide screen, and opens as a drawer on a narrow one (18
  December 2026; ADR 0151).
- The sidebar is quiet: a fact's note waits behind a marker, every section folds with its count, and the sidebar itself
  can fold away (18 December 2026; ADR 0151).
- Documents are in automatic order — a Core document first, then A–Z (case and accents ignored, numbers naturally) —
  unless the owner arranges them by hand (drag, or Move left and right); Sort A–Z returns them to automatic. The same
  for a person and each life (the owner's decision, 18 December 2026; ADR 0152).
- On a writable page the owner renames and deletes documents from the open tab's ⋯ menu, deletes the entity from the
  page's ⋯ menu (what refers to it sent to another entity or kept as plain text), and changes a map's name, place and
  art from its page; each change is a revision with Revert (18 December 2026; ADR 0152).
- Art opens at full size: every tile is a link to the file as uploaded, and the viewer has “Full size” (18 December
  2026; ADR 0152).
- Every entity has a description: one to three sentences saying what it is, at most 1,000 characters, prose with
  mentions, checks and Revert, kept as a document of its own kind and never a tab. It heads the page (the person's,
  then the open life's), is edited in place, and shows as a muted line in search and lists; with none, the owner sees
  “Add a description” and readers nothing. An entity with one is not a stub (18 December 2026; ADR 0152, R2.2).
- Generated tabs show only when they hold something; one tab's worth is a headed section with no tab bar; what a tab
  offered moves to the sidebar's Add (“An image”, “A document”). There is no stub notice (18 December 2026; ADR 0152,
  R2.2).
- On desktop, resting the pointer on a link to an entity shows a card after a pause: name, type, span, portrait and
  description; never on touch, Escape closes it, it never covers the line being read (18 December 2026; ADR 0152,
  R2.2).

**E.** Finding things.

- Search covers every name an entity has ever had, with earlier names labelled "formerly".
- Results point at the exact passage or fact, with its status and when it applies.
- Every entity has a permanent address and a readable one. Old names redirect, so links never break.

### Writing and tools (topic 5)

**A.** The editor is Tiptap, on ProseMirror, with a schema we define ourselves.

- Mentions store the entity, the words written, and a "follow current name" switch, which is off by default.
  Suggestions show earlier names, for example "formerly Kamigawa Shirahime".
- Live fact references show a fact's value with its precision and update when the fact changes.
- Every block has a permanent identity from the moment it is created, so no block-id sweep is ever needed.
- The schema changes only through migrations we write and test. There are no "unsupported" blocks.

**B.** Agents read and write annotated Markdown, at the level of blocks.

- Mentions are written as `[[Entity|words written]]`. Fact references and a quiet anchor on each block are included.
- An edit targets a block or a section, never the whole document.
- Conversion between Markdown and the editor's format is lossless in both directions, and tested that way.

**C.** Agents never handle versions.

- A revision records which version of each block and fact it was based on.
- Applying it fails only when another change has touched one of those same blocks or facts, and the error names that one
  block or fact.
- Agents never handle baseVersion or If-Match, and never need to read back what they wrote.

**D.** The toolset is small, roughly 20–30 tools.

- Read: entity (found by any name it has ever had, optionally as of a date), read (a document, section or block), search
  (by fields, text and time together), as_of, impact, why (which rulings and revisions a fact rests on, and its
  history), and open_questions.
- Write: everything goes through revisions. An agent opens a revision within a workstream, adds operations to it,
  previews it, then applies it. A single edit is wrapped in a revision automatically.
- Questions: ask (a structured question for the owner, using the I1.3 model) and rulings.
- Agents connect through MCP as now, from both Claude and ChatGPT. The guide shrinks, because rules the store enforces
  need no convention.

**E.** The owner edits in the wiki, with care spent on robustness rather than features.

- The owner mostly makes small edits in the moment, and these update the wiki at once.
- Edit in place: clicking a block edits it, with no separate edit mode. Saving creates a revision straight away,
  attributed to the owner and revertible.
- Formatting must never break.
  - Round-trip tests run between the editor, the stored form and Markdown, over the real Arkona content and over
    generated edge cases.
  - Pasted content (from LegendKeeper, Google Docs or the web) is cleaned to fit the schema.
  - Mentions and fact references survive edits made around them.
- If an agent changes a block while the owner is editing it, the editor shows both versions and never silently
  overwrites either.
- The features stay simple: headings, paragraphs, lists, tables, quotes, emphasis, links, mentions, fact references and
  images.

**F.** Enrichment checklists live in the bridge (the owner's brief, 18 December 2026; ADR 0146). Each type carries the
owner's checklist, up to 1,200 characters, changed on the Types page or on the owner's ask as a revision with Revert.
`wiki_guide` topic `enrichment` with a type gives it, then the type's fields as its definition says, so the list never
falls behind the schema; the owner's prompt only points there.

### Maps, timelines and art (topic 7)

#### Timelines are generated from event entities.

- Lanes can be a person, a polity, a collection or a saved query.
- Zoom runs from the whole span of the Ages down to single days, and the Ages are drawn as bands.
- Uncertain dates look uncertain: approximate dates as faded bars, bounded dates as brackets, and unknown dates listed
  beside the timeline rather than placed on it.
- A timeline is shown first as a vertical list, the chart a click away (the owner's decision, 18 December 2026: the
  horizontal timeline is “a pain in my ass to use”; ADR 0151). A card per item down a line, the date and the gap since
  the item before in the margin, the uncertain shown as uncertain (“c.” and faded, “between A and B” with a bracket, a
  span's length, “possibly”, the undated last), Ages and lives as dividers in the contents.
- Generated timelines show only event entities, including participation through a life, with role and side.
  Filter by event category and lane. Saved timelines retain their rows. Long lists measure the cards as they wrap
  (the owner's decisions of 18 and 19 December 2026, ADR 0153).
- Dates come first. For ties and overlapping dates an event can record several `after` facts, each meaning that it
  began after the other ended or happened. The other end shows “Followed by”. Record only what the owner or the prose
  gives. The owner can order a day by hand pending links. Creation order breaks any remaining ties. The margin says
  “then” or “the same day, order not known”. Sequence findings flag cycles, links against dates and provisional orders.
- Events have categories (18 December 2026; ADR 0151): a per-wiki list with names, colours and an order, the event
  type's `category` field, edited on the Types page; each change a revision with Revert, a chat changing it only with
  the owner's words. Seeded once: Historical, Political, Military, Personal, Religious & Divine, Magical,
  Relationships. An event has one category at a time; one without is uncategorised. Agents set it from what the event
  is.

#### Maps

- Base images are tiled once, at upload, into WebP tiles at several zoom levels and served straight from disk (a
  Leaflet-style viewer).
- Every map feature (pin, region or path) is linked to an entity and has dates. One map with a date slider replaces
  separate dated political tabs, and the wiki-wide as-of date drives it too.
- Regions are the primary way to show territory. Territories are drawn as regions over a geography base, each tied to the
  polity and to the kind of relationship (control, sovereignty or claim) and the dates it applies. Claims are drawn
  distinctly, for example hatched.
- Painted political images are also supported. Each one gets a validity period, and the slider chooses the right image.
- Facts are canon; the map shows them. A check flags a feature that disagrees with the facts, such as a pin inside a
  region whose sovereignty facts say otherwise.
- Existing LegendKeeper maps are imported with their pins and regions.
- As built in W5c.1 ([ADR 0142](../adr/0142-w5c1-maps.md)): no map library; WebP tiles under an SVG of the features,
  drawn only in view. A political tab's regions are certain at its moment and "possibly" until the next tab's (the
  owner's decision of 17 December 2026), a polity's own dated facts deciding where they exist. A political tab with an
  image of the same area is a painted political image of its map; one of another area, a map of its own.
- As built in W5c.2 ([ADR 0143](../adr/0143-w5c2-the-map-editor-wiki-map-the-map-block-and-the-map-finding.md)): the
  owner draws in the map's editor; agents link, date and rename through `wiki_map`; a document shows a map with
  `::map {"map":"e_…"}`, the timeline block's form; the `map` finding flags a feature that disagrees with dated facts.

#### Art import

- A batch (a ZIP or many files) is converted to WebP once, unless it already is, and deduplicated by fingerprint.
- An agent with vision suggests who is depicted, which outfit and which period.
- The default authority is "Unreviewed", a fifth level, never treated as a reference. Authority stated in conversation is
  applied directly.
- The gallery supports bulk changes (select many images, then set the outfit or authority once) and has a small editor
  for notes pinned to regions of an image.

#### An image is an entity with relationships, not a file in a folder.

- It depicts one or more entities. Couple art belongs to both characters and to their relationship, and appears in each
  of their galleries without being copied.
- It has an authority level.
  - Approved reference: literal, so face, body and proportions are canon.
  - Alternative: a valid take, but not the reference.
  - Mood or inspiration: aesthetic only.
  - Retired: kept, but no longer authoritative.
  - Approved references are returned first when an agent asks what someone looks like.
- It is tied to an outfit and a period. Outfits and artefacts are entities with the dates they apply. An image applies to
  a period or form (for example mortal versus vampiric), so an as-of query returns the references that apply at that
  date.
- It can carry notes pinned to regions of the image, saying what is canon in it and what is not (for example "the
  fastenings are canon; the background is not").
- Images can be linked to each other as a variant, the same outfit from another angle, or a sequence, so a large import
  becomes browsable groups.

### LegendKeeper tie

- A wiki can be tied to a LegendKeeper repository. Several repositories per wiki are supported, not expected. Tied
  repositories that change the same fact meet as an ordinary question for the owner, labelled by the repository each
  side came from.
- The bridge reads every page in a tied repository. An author-facing panel, laid out as the repository's own tree, holds
  each page's state. The states are stored in the bridge, never as tags or prefixes in LegendKeeper.
  - Draft (the default): no reconciliation at all.
  - Complete: the owner's text is the ruling, and reconciling it lines up corrections across the wiki. Anything the wiki
    has changed since the scaffolding was published becomes a question for the owner.
  - Under Revision: the last Complete version stays canon. When the page is marked Complete again, only the changes since
    then are reconciled.
  - Candidates for later: Notes (never reconciled) and Locked.
  - States are inherited down the tree unless a page sets its own.
- The wiki never rewrites the owner's prose in LegendKeeper. When canon changes underneath a Complete page, or underneath
  the scaffolding a Draft was built from, the panel flags it and the owner chooses when to bring the change in.

### LegendKeeper tie in detail (topic 6)

**A.** Scaffolding is published only when the owner asks.

- The owner chooses what to publish: one entity, a collection, or a saved query.
- Each entity becomes one LegendKeeper page, with its documents as tabs.
- The owner chooses where the pages go in the tree. They arrive as Draft.
- What scaffolding contains is defined by an export level per type or document. It is never a blank page, and never
  AI-written prose.
- Scaffolding is generated from facts, not written. The working example is a character's lived timeline as dated bullet
  points, each one an event with its participants. For example: "Born Mehrana al-Azraq in Al-Qudah on [date] to Haitham
  and Waliyya al-Azraq; Leyla al-Azraq is her older sister", then "The Bes Pasha Divani rebel against her family on
  [date]; Haitham is killed. She and Leyla escape, while Waliyya is enslaved".
- Dates show their precision. Unresolved points are marked as unresolved.
- How publishing works is deliberately left open. The owner will test several methods once the wiki exists. The fixed
  rules are: no blank pages, no AI-written prose, and the amount exported is defined per type or document.

**B.** Nothing visible is added to the owner's pages. The bridge records on its own side which LegendKeeper block came
from which wiki block, and the exact content published, for the three-way comparison.

**C.** Watching for changes is cheap. Only pages changed since the last look are read. Draft pages are tracked (the
bridge knows they exist and what they are about) but never reconciled.

**D.** Marking a page Complete starts reconciliation, as an agent task triggered by the change of state.

- The owner's prose is compared with the facts, not with the scaffolding. The scaffolding is a starting point for
  writing, not canon text.
- Leaving something out is not deleting it. Bullet points replaced by prose, or left out of it, never remove facts. Not
  every fact has to appear in prose.
- Where the owner's prose disagrees with a fact, the owner's version wins. The fact is updated, everything anchored to it
  follows, and the change lands on Review, revertible.
- Where the wiki has also changed the same fact or block since publishing, the owner gets a question with both versions.
- Pages the owner created without scaffolding are matched to an existing entity or a new one. The owner is asked only
  when the match is genuinely ambiguous.

**E.** "Bring it in" is always the owner's choice. When canon moves underneath one of the owner's pages, the panel shows
a marker. Choosing to bring the change in updates only the parts the owner hasn't touched; overlaps become questions.
The wiki never pushes changes into LegendKeeper on its own.

**F.** Who can read Draft pages.

- By default, agents see that a draft exists (its title and the entity it concerns) but not its contents.
- The owner can mark individual drafts as "shared with agents".

### Migration (topic 8)

**A.** Migration happens in two passes.

- Structural import, done mechanically.
  - Pages are grouped into entities, and each owner page becomes a named document.
  - The structured data the bridge already holds is carried over: chronology event rows, facts tables, the pack's
    identity store and relationship pages.
  - Mentions are resolved to entities.
- Enrichment, done by agents. Agents work entity by entity, as ordinary workstreams over the following weeks, drawing the
  remaining facts out of the prose while the live checks run. There is no single all-at-once conversion.

**B.** A shadow period comes before the switch-over.

- The wiki is built from LegendKeeper and kept in step with it, while LegendKeeper remains the source of truth.
- Agents read from the wiki and the results are compared with LegendKeeper.
- At the switch-over, agents start writing only to the wiki.

**C.** Every image is proven to be local.

- Every image is listed from three sources: the asset library, images embedded in documents, and the base images of
  maps.
- Each one is downloaded and converted once, then fingerprinted; its bytes are taken from the snapshot store, which
  already holds LegendKeeper's own bytes, wherever they are there; anything missing is fetched through the governor.
- A completeness report shows that every LegendKeeper asset is held locally, every image in the content opens from a
  local file, and no LegendKeeper image address remains. The switch-over is blocked until that report is clean.
- Images embedded in Character Art pages arrive already linked to their character.
- Collections the owner has explicitly approved arrive as approved references. Everything else arrives as Unreviewed.

**D.** Which parts of the bridge survive.

- Removed: the snapshots, the tree crawler, the block-id sweep, the conversion to LegendKeeper's format, and the request
  budgets and pacing.
- Reduced: the LegendKeeper client, which stays only for the sync.
- Kept, reworked to read the live store: the calendar, the chronology logic, facts, the inconsistency and clean-up work
  (which become live checks), rulings, authentication, secrets, off-site backups and Review.

**E.** The order of building.

1. The store, the model and time, with read tools over the imported data (the shadow period).
2. The write path and live checks; agents switch over.
3. The reading view and the editor.
4. Maps, timelines and the gallery.
5. The LegendKeeper tie.
6. Removal of the old code.

The plan document needs a new version, with a decision record for each stage.

**F.** The current LegendKeeper repository at the switch-over.

- Once the migration is verified, the owner freezes the repository, backs it up, and deletes everything under AI
  REPOSITORY.
- The same LegendKeeper project, now empty, becomes the owner's writing space and the repository tied to the wiki.

### Performance

The target is a VPS with 6 cores and 8 GB of RAM. Performance is a design requirement throughout, not something tuned
afterwards. Budgets are set as numbers and checked by tests (see "Performance budgets" below).

- Checks run once per revision, not once per write.
- Impact analysis follows links stored both ways as things are written; it does not scan the wiki.
- As-of queries use an index of when each fact is true.
- Full-text search updates as each passage is saved.
- The whole world is never loaded into memory.
- Each document is rendered to HTML once per revision and cached. Images are served straight from disk by the web
  server, not through Node.

Background work runs with limited concurrency.

#### Performance budgets

These are provisional. Each is measured at the 95th percentile, on a test world three times Arkona's measured size.
Stage W1 measures the real size and confirms the numbers.

| Operation                                     | Budget       |
| --------------------------------------------- | ------------ |
| As-of state for one entity                    | under 50 ms  |
| Full-text search                              | under 100 ms |
| Impact of one change                          | under 200 ms |
| Saving a one-block edit, live checks included | under 300 ms |
| Applying a revision across 50 entities        | under 5 s    |
| W5b: one lane's data (a character)            | under 100 ms |
| W5b: a ten-lane timeline                      | under 300 ms |
| W5b: the whole wiki's lane at overview        | under 500 ms |
| W5b: a frame of pan or zoom (browser)         | under 16 ms  |
| Cold start                                    | under 10 s   |
| Steady memory use                             | under 1 GB   |

### Building

Same repository, separate database. The wiki is built inside LK-Bridge, reusing its authentication, MCP, backups and
calendar. It keeps its own SQLite file, so the old bridge and the new store never become entangled, and the old code can
be removed cleanly.

Stages are short tasks, each ending with tests and a report for review:

- W1: the foundation, the performance harness and a CI split.
- W2: structural import and read tools, which starts the shadow period.
- W3: the write path and live checks; agents switch over.
- Then: the reading view and editor; maps, timelines and the gallery; the LegendKeeper tie; and removal of the old code.

## Changes since W1 (12 December 2026)

> Added by stage W2a ([ADR 0105](../adr/0105-w2a-structural-import-and-read-tools.md)), copied word for word from the
> W2a brief's part 0, dated 12 December 2026. Where this section and an earlier one differ, this section wins. Two
> sentences of the brief that were instructions to the stage rather than design (to change W1's code and add tests,
> and to update PLAN-v4's stage numbering) are carried out, not copied.

### Ages

Each Age begins at a named date, not at a point in time. Most Ages begin partway through a year, so an Age's start is
stored the same way as any other date: KCY year, month identity and day. If the length of a year or a month changes,
the boundary stays on the same named day and no date's Age label shifts. Years within an Age after a mid-year start are
numbered exactly as the current calendar numbers them.

### Stages

There are seven stages:

- W1: the foundation;
- W2: import, read tools and images, split into W2a and W2b;
- W3: the write path and live checks;
- W4: the reading view and editor;
- W5: maps, timelines and the gallery;
- W6: the LegendKeeper tie;
- W7: removal of the old code.

Images arrive in W2, not W4. The import processes in batches under a memory limit.

### Arkona as measured on 12 December 2026

- 1,607 pages and 1,636 documents;
- 36,166 top-level blocks and 9.66 million characters (the largest document is 153,682 characters);
- 2,321 mentions;
- 406 page images (315 MB) and 384 library assets;
- 15,476 infobox rows and 7,635 linked-page items;
- 1,356 timeline events.

W1's test world is larger than three times this on every count, so its budget results stand.

## Rulings on the first real import

> Added by stage W2a.2 ([ADR 0107](../adr/0107-w2a2-links-tags-and-material-for-agents.md)), copied word for word
> from the owner's ruling of 12 December 2026. Where this section and an earlier one differ, this section wins.

**Rulings on the first real import (12 December 2026).** Material for agents is carried over: the fiction-writing
references, the narrative planning workflow, the narrative planning pages (story map, act maps, chapter plans) and the
root's other tabs are imported as readable wiki-level documents, not entities. They exist for agents; the owner does
not use them. A revived state is an entity of its own, such as the restored Al-Muqaddas Caliphate or the two Rangawan
Empires (the ancient one and the 5A one), linked to its predecessor and not merged with it. Two entities can share a
name, such as Shenxia the continent (a place) and Shenxia the imperial state that rules it in 5A 931 (a polity); a
lookup returns both, labelled by type. An event page and a timeline event are usually the same event, but not always:
they are never merged automatically, and likely pairs are listed for enrichment.

## Rulings on W2b (12 December 2026)

> Added by stage W2b.1 ([ADR 0109](../adr/0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md)), copied
> word for word from the owner's ruling of 12 December 2026. Where this section and an earlier one differ, this section
> wins.

Images on an Authoritative Character Art page are approved references, including Nesrin Karahan's; images anywhere
else arrive as Unreviewed. Images are served from disk with the bridge checking access, which is the default
arrangement; the optional Caddy arrangement is not used, because it would mean adding Caddy to the lkbridge group and
loosening the permissions on /var/lib/lk-bridge. This replaces 'not through Node'. CI runs the image performance budgets
only when the image code changes.

## Rulings on the W2b scratch import (13 December 2026)

> Added by stage W2b.2 ([ADR 0110](../adr/0110-w2b2-grouping-rules-participants-and-scratch-import-loose-ends.md)).
> The quoted words are the owner's own; the rest restates the owner's rulings of 13 December 2026 on the scratch
> import's likely splits. Where this section and an earlier one differ, this section wins.

The import need not be perfect: whatever slips through is corrected during enrichment, with the rehome and merge tools
of W3. Pages that belong together are grouped by three rules. G1: pages with the same whole Subject and the same
mapped type, in the same place (the same parent, or nested under a page with that Subject and type), are one
entity. G2: a page whose Subject names exactly one entity of its own type joins that entity wherever the page sits;
through a dropped descriptor only when the page is one of its type's documents, not a page of the kind that defines an
entity of its own. G3: within an entity's own subtree, including through navigation folders, a page of the same type
whose Subject is the entity's name followed by more words is a document of it. None of them merges two entities that
each have their own index, folds a character identity page into another entity, merges across types or merges two lone
pages with one name in unrelated places; a name shared across types names neither. A page kept apart by the type guard
is named by its own page name.

Canthan: "Canthan is the name for the culture, so everything under the Canthan Civilisation header should all be
grouped under the Canthan culture." Vulniras's Historical Territorial Geography page, and pages like it: "All of these
are documents of their polity or continent."

## Open

Topic 6, still to settle: the method for publishing scaffolding and the export levels for each type. These will be
tested once the wiki exists.
