# ADR 0107 — W2a.2: typed links, tags, body collections and material for agents

**Status** Proposed, 12 December 2026 (stage W2a.2). Amends [ADR 0105](0105-w2a-structural-import-and-read-tools.md)
(links, governance documents, mentions) and [ADR 0106](0106-w2a1-governance-rule-plan-and-sanity-guard.md) decision 1
(the root's unlisted tabs). Records the owner's rulings, copied into
[W-wiki](../design/W-wiki.md#rulings-on-the-first-real-import).

## Context

The first real import after W2a.1 (12 December 2026) made 2,375 entities (1,005 from pages, 1,370 timeline events),
1,287 documents and 32,505 blocks, and resolved 1,747 of 1,841 mentions. It lost or mishandled:

- the sidebar's **link collections** ("Dependencies", "Related Sources": 2,565 collections, about 7,635 items), dropped
  as content not imported;
- the sidebar's **TAGS** block (1,286 pages), which the API returns as `unsupported`;
- 126 **body collections**, dropped;
- the **material for agents**: the Design References pages, the narrative planning pages and the root's ten unlisted
  tabs, filed as unclassified, design or "unlisted tab";
- **shared names**: Shenxia the continent and Shenxia the imperial state;
- event pages beside the timeline events of the same event;
- a summary that said "2,375 created, 2,375 updated" and named none of the 5 unknown sidebar fields, the 163 unmapped
  facts or the 94 unresolved mentions.

## Decisions

1. **Typed links from sidebar link collections.** A sidebar `resourceCollection` (or `resourceLink`) whose title the
   pack maps (`rules.sidebar.dependencies`, `rules.sidebar.related`) becomes links of the page's entity: Dependencies →
   `depends_on`, Related Sources → `related` (kept apart, as ADR 0105 decided). Each item points at the target page's
   entity, or at a document where the item names one: an entity document (the link records both the entity and that
   document) or a wiki-level document (a guide, a narrative document). An item naming the page's own entity, a repeat,
   or a page that was not imported (with its disposition) or is missing from the snapshots is not linked and is
   counted; unresolved items are listed. A collection with a title the mapping does not know is listed with its count
   and examples and **never guessed**. Links are written in a final pass, once every entity and document exists, and
   are replaced as a set on each import. Facts no longer write links.

   Storage: migration 0003 gives `links` an id, makes `to_entity` nullable and adds `to_document`; at least one is
   required (a link to an entity document carries both, a link to a wiki-level document only the document). `wiki_entity` and
   `WikiService.links` show each link's type and document.

2. **Tags from the tree.** A page's tags are read from the repository tree (`tree_nodes.tags`) where it has them, else
   from the snapshot's copy of the page; the TAGS block itself stays `unsupported` content, kept in the report and
   never dropped from the source. Each tag falls into a group: **lifecycle and continuity** (the pack's authoritative,
   working, AU and archive tags: CANON and the like) — dropped; **placeholders** (`rules.tags.never`) — dropped;
   **race** and **naming culture** tags (the pack's race and culture maps and exceptional tags), generated from the
   species and naming culture facts — dropped, and listed for enrichment where no fact of the entity gives that value;
   **type** tags (the Reference Type categories and owner types) — dropped, and listed where they disagree with the
   entity's type; **free** tags — imported, in the new `tags` table. The report counts every group, tag by tag.

3. **Body collections.** A body `resourceCollection` becomes a list block of mentions of the listed pages' entities (or
   links to wiki-level documents), with `collection: {title}` marking it converted; the annotated Markdown says
   "converted from a collection “title”". It is dropped as **navigation** only on evidence: a collection that lists
   exactly the page's children, each once (LegendKeeper's list of children), or a filtered collection with no items
   whose filter names the parent (LegendKeeper computes it). Both counts, and the reasons, are reported. A collection
   with no items left after resolution is content not imported, as before.

4. **Material for agents: wiki-level documents** (no entities, no facts). Migration 0003 widens `documents.kind` to
   `governance`, `guide` and `narrative`, and adds `folder` and `position`; a wiki-level name is unique within its kind
   and folder.
   - **Guide:** the pages under Design References (the Fiction Writing Reference, the Narrative Story Planning &
     Drafting Workflow); the Design References index itself stays navigation.
   - **Narrative:** every page under the Narratives index that is not an index (story maps, act maps, chapter plans,
     chapters, any other planning page), and any page elsewhere whose name the narrative rules parse as one. The folder
     is its path under Narratives ("Main CANON › The Hollow Crown › Story Map"); the position keeps the narrative order
     (story map first, then acts and act maps, then chapters and chapter plans, each by number, then LegendKeeper's
     rank). Narrative indexes are navigation; their order is kept on the documents.
   - **The root's unlisted tabs** become guides, or narrative documents where the tab's name is a narrative planning
     page's name, and are listed by name and kind. The tabs the pack lists stay governance (ADR 0106).

   A mention of one of these pages becomes a link `wiki:document/<uid>` with its words; `wiki_read` reads a wiki-level
   document by uid, by name, or by "folder › name". They are no longer "unclassified" or "design".

5. **Shared names.** Two pages may give one name to entities of different types. Each is its own entity; the second
   address is qualified by type (`shenxia`, `shenxia-polity`); entities of one type sharing a name are numbered. An
   index's subject is matched by the page's Subject text where it has one, and a reference page belongs to an index
   only when its role follows the index's whole name ("Shenxia - Imperial State - Polity Reference" is not Shenxia's).
   A mention resolves by the page it points at, never by name; participants and name lookups skip a name that is
   ambiguous. `WikiService.matches` and `wiki_entity` return every match, labelled by type, with a note, when a name
   names more than one entity. A revived state (the ruling's restored Al-Muqaddas Caliphate, the two Rangawan
   Empires) is the same case: its own page, its own entity, its predecessor link a fact as before.

6. **Event pages and timeline events are never merged.** Likely pairs are listed for enrichment: an event page and a
   timeline event of the same name, or of the same date (from the page's Temporal Scope or Date row; a date shared by
   more than three timeline events pairs nothing).

7. **The report** names the unknown sidebar fields (with counts and examples), the unmapped facts grouped by field, the
   unresolved mentions grouped by reason (the target's disposition when it was not imported; missing), the typed links
   and unknown collection titles, the tag groups, the body collections, the wiki-level documents and the root's
   unlisted tabs, and the event pairs. **"2,375 created, 2,375 updated" was a miscount:** every entity is created in a
   batch first (with an empty import key) and then written with its documents and facts, and that write counted as an
   update. Now an entity written for the first time is not an update, and the line reads "N new (created in batches,
   then filled with their documents and facts); X written for the first time, Y changed since an earlier import, Z
   unchanged".

8. `IMPORT_VERSION` is `w2a-3`, so every page is written again.

## Consequences

- No new settings. The mapping is the pack's existing `rules.sidebar` and `rules.tags`; unknown collection titles are
  for the owner to add to the mapping.
- The shadow comparison now compares guide and narrative pages too. A converted body collection differs from
  LegendKeeper's text (LegendKeeper's collection carries no names), so those blocks show as differences; that is
  expected.
- Tested on fixtures only (`test/wiki/import/w2a2world.ts`): no live bridge or LegendKeeper was called. The evidence
  rules for navigation, the tag groups and the event pairing are untested on the real data until the owner's next
  import; its report is where to check them.
