# ADR 0105 — W2a: the structural import and the wiki's read tools (the shadow period begins)

**Status** Proposed, 12 December 2026 (stage W2a). The specification is the design record
([docs/design/W-wiki.md](../design/W-wiki.md), with its "Changes since W1" of 12 December 2026) and
[PLAN-v4](../PLAN-v4.md); where this record and the design record seem to differ, the design record wins, and the
differences found are listed below rather than resolved.

## Context

W1 built the wiki's store (ADR 0104). W2a fills it from what the bridge already holds, keeps it in step with LegendKeeper
while LegendKeeper stays the source of truth, and lets agents read it. Nothing in W2a writes to LegendKeeper or makes a
LegendKeeper request; images are preserved for W2b, not downloaded.

## Decisions

1. **The importer alone reads the bridge's database, read-only.** ADR 0104 decision 2 said neither side ever opens the
   other's file. The import cannot work without the bridge's snapshots and stores, so this record amends it: the
   import (`src/wiki/import/source.ts`) opens the bridge's database with SQLite's read-only open (`readonly`,
   `fileMustExist`) and `PRAGMA query_only = ON`, refuses `:memory:` and refuses a file stamped as the wiki's. It never
   writes the bridge's database and never makes a LegendKeeper request. The bridge itself still never opens the wiki's
   file except through `WikiService`, and nothing else in `src/wiki` opens the bridge's. (Inside a running bridge whose
   database is in memory, which only tests do, the shadow sync reads the runtime's handle through the same reader,
   which only selects.) PLAN-v4's principle "Separate database" is amended to say so.

2. **What it reads.** The newest complete full snapshot, with the change snapshots after it laid over by the audits'
   overlay rules (`layOver`, now exported from `src/appraisal/overlay.ts`), through the snapshot index (`snapshots`) and
   the snapshot store's files, read only. From the bridge's database, read only: `projects` (settings: the root, the
   lifecycle names), `packs` and `pack_projects` (the approved rules: the Reference Type vocabulary, the present
   `consistency.present`, the approximate margin; the governance documents), `runtime_settings` (`LEGACY_ERA_MAP`),
   `registry_types` (each type's root index), `tree_log` and `pack_renames` (renames), `chronology_calendars` (the
   calendar a new wiki is created with), `consistency_facts` (birth and death readings; other kinds counted),
   `retired_descriptions`, `inconsistency_reports` (the owner's answers) and `inconsistency_decisions` (the owner's
   decisions with a note).

3. **What becomes what** (each page gets one disposition; whatever is not imported is in the report by name, with its
   reason and count):

   | Page                                                          | Becomes                                                       |
   | ------------------------------------------------------------- | ------------------------------------------------------------- |
   | Canon source pages (`[BSRC]` and unprefixed sources)          | documents of the entity they belong to                        |
   | A subject index (`[INDEX] Name` with pages that say so)       | the entity, with the index's own text as its "Index" document |
   | Working pages (`[BWRK]`, under Working)                       | an unapplied draft revision, one workstream per page          |
   | Governance (Repository Governance and the pack's documents)   | wiki-level documents of kind `governance` (no entity)         |
   | Archived, Legacy Canon Archive, Design References             | not imported; listed                                          |
   | Navigation (`[NAV]`, registry roots, indexes nobody is about) | not imported; listed                                          |
   | Chronology Reference pages (Age tables)                       | not imported (generated); their timeline events are           |
   | A page whose type cannot be determined                        | an entity of type `unclassified`; listed                      |

   **Grouping** never rests on tree position alone: a page belongs to a subject through its Subject fact (a mention of
   the index, or the subject's name), its templated name (`<Subject> - <Role>`, ADR 0082) matching its parent index's
   subject, or its Canonical Display Name. An index none of whose pages is confirmed to be about it groups them only,
   and is navigation. A relationship page and an event page are entities of their own (participants from the Subject's
   mentions, else the name split on "&" or "and"); a character is one person with one incarnation (several lives and a
   relationship with fewer than two participants found are listed as enrichment cases for the owner, not guessed).

4. **Types** (`src/wiki/import/mapping.ts`, checked in for the owner to review): each primary category of the pack's
   Reference Type vocabulary maps to a wiki type (Character → character, Polity → polity, Institution, Military and
   Education → institution, Culture, Religion, Event, Place, and each other category to a type of its own name), with
   overrides for the joint and political relationship references (→ relationship) and the Chronology Reference
   (generated). A page's type comes from its Reference Type, else from the registry type whose root index it sits under;
   with neither it is `unclassified`. A Reference Type not in the vocabulary is listed, never mapped by a rule. The
   import's types are written as **draft** type versions (W1's starter types plus `alias` everywhere and a person's
   `given_name`, `surname` and `life_state` at the incarnation's level, and the new simple types): the owner approves
   them; nothing is approved for them.

5. **Sidebar fields** (the PROPERTIES block's rows; the same file): structure (Subject, Reference Type, Scope and Index
   Scope as the document's scope, Canonical Display Name as the name, Aliases), typed links (Dependencies → `depends_on`,
   Related Sources → `related`, kept apart in a `links` table, not facts: they have no dates and no canon status),
   dropped with their reason (Status, Continuity Type, Continuity: lifecycle tags; Inheritance, Last Major Revision,
   Supersedes: repository metadata), world facts (given name, surname, species, naming culture, life state, titles,
   offices, affiliations, allegiance, nationality, residence, capital, seat, location and region as `contained_in`,
   sovereign), and Temporal Scope, which is read through the consistency check's readings (decision 6), not as a row. A
   value the owner wrote as a placeholder ("Unestablished", "Unknown", "TBD", "n/a", "-") is not a fact and is counted. A key not in
   the table is listed with its pages; a row naming a page that is not imported is listed as unmapped.

6. **Dates.** No date is invented:
   - Timeline events keep their detail: year, month, day or minute; an event with an end is a bounded date.
   - Life dates come from the consistency check's readings of the subject's own pages, at their precision (a range is
     bounded, "c." is approximate by the pack's margin, "by …" is unknown by that date, "after …" cannot be held yet and
     is listed). Two readings that disagree are listed, not chosen between.
   - A legacy era date (1E–4E) the check left unread is converted through `LEGACY_ERA_MAP`, to the year, and the fact
     says so in its note (`converted from a legacy date: 3E 200 → 4A 200`); the report lists each conversion.
   - **A fact imported without dates** (current in canon, with no date) starts at `{kind: 'unknown', by: <present>}`
     and has no end; its note is "imported without dates". The present is the pack's (`5A 931`), kept on the wiki
     (`wikis.present`). As of the present it is true; as of any earlier date it is "possibly", and the reason says it was
     imported without dates. W1's `unknown` date gains this optional `by`.
   - Renames carry real-world times, never in-world dates: a former name starts unknown and ends unknown by the present,
     with the same note.

7. **Names.** The display name is the current name; former names (from `tree_log` renames and the pack's renames,
   followed through chains) are name facts, found by `wiki_entity` and search and labelled "formerly". A name counts as
   former when it has an end or is not the current name (`isFormerName`).

8. **Events.** The 1,356 timeline events become event entities with their dates (undated ones listed, with no date
   given), their participant from the event's link where it names a page. Age tables are not imported.

9. **Rulings and retired descriptions.** The owner's answers (an answer's note, else the question and the side chosen)
   and decisions with a note become rulings, dated the day they were made. Retired descriptions become a wiki-level list
   (`retired_descriptions`), linked to their entity where it is known.

10. **Content** (`src/wiki/import/blocks.ts`, content v2 in `src/wiki/content.ts`). The block schema is extended, as
    a W2a migration (`0002`) and schema change:
    - marks `underline`, `sub`, `sup`; an inline line break;
    - headings 1–6; list items `{content, checked?, children?}` (nested lists; task lists; a list's `start`), W1's
      items converted by the migration;
    - tables with `headerRow`; `code` (with its language), `rule` and `image` blocks;
    - **frames**: containers (quote, callout with its tone, expand with its title, secret, layout columns) are not
      blocks; each block inside keeps its identity and records its containers, outermost first.

    A key-value block becomes a two-column table, a link block a paragraph holding its mention, a collection a list of
    mentions. Embeds, map blocks, meters, infoboxes, text fields, `unsupported` blocks and unknown kinds are not
    imported: each is listed with its reason (an `unsupported` block stays in LegendKeeper, which the wiki does not
    write in W2a). Text colour and highlight have no wiki mark and are counted; a merged cell's text stays in its
    first cell and is counted. Sidebar images are listed. Images are image blocks `awaiting_download` with their
    LegendKeeper address and asset id, for W2b.

11. **Block identity, both ways.** Each LegendKeeper block is keyed by its id where it is safe and unique in its
    document, else by its position (`#0.3.1`); the wiki block's uid is derived from the document and that key (a hash
    into the uid alphabet), so the same snapshot always gives the same uids. `import_blocks` records key ↔ uid for W6.
    Entities, documents, facts and rulings likewise have uids derived from their sources (`import_keys`).

12. **Mentions** resolve to the entity the page belongs to (a mention of an owner page points at its subject), keeping
    the words written; `lk://` links to pages are mentions too. A mention of a page that is not imported keeps its
    words as text and is listed.

13. **Writing.** Every write is a revision authored `importer`, applied: one per batch of new entities, then one per
    subject with what changed (blocks inserted, edited, moved or deleted by key; facts set or retracted by derived uid;
    documents created or updated: a new operation `update_document` renames, rescopes or deletes a document). The
    content pass reads a batch of pages at a time (default 100), never the whole world. Each subject's target state is
    fingerprinted; a re-run over the same snapshots writes nothing. Each run is recorded in `import_runs` with its
    report.

14. **The shadow sync** (`WIKI_SHADOW_SYNC`, bootstrap, off by default, effective only with `WIKI_ENABLED`): after a
    change snapshot, the subjects of the pages it took are re-imported (changes arriving together are gathered into one
    run); after a full snapshot, the wiki is checked against it without writing (a `check` run whose drift is in its
    report). Nothing happens until the owner's first import. No LegendKeeper request.

15. **The shadow comparison report**: each imported page's documents, as plain text, compared with LegendKeeper's in the
    newest snapshots (matching exactly, or differing with the first difference and a little context), with the last
    import's mentions, facts, unclassified pages and what was not imported. From the command line (`npm run
wiki:shadow`) and as JSON at `GET /api/admin/wiki/shadow` (owner session); `GET /api/admin/wiki/sync` lists the
    sync's recent runs. No dashboard page.

16. **Read tools** (registered only when `WIKI_ENABLED`, read scope, the same authentication; no LegendKeeper request):
    `wiki_entity`, `wiki_read`, `wiki_search`, `wiki_as_of`, `wiki_impact`, `wiki_why`, `wiki_open_questions`. A
    project's wiki is the one whose slug is its name. `wiki_read` serves annotated Markdown (design 5B; the serialiser
    is `src/wiki/markdown.ts`): a quiet anchor `<!-- b_… -->` before each block, mentions `[[Entity|words written]]`,
    fact references `{{f_…|value}}`, containers as block quotes (a callout's tone, an expand's title, a secret named
    where they begin), columns announced by a comment, an image awaiting download said so in its anchor. Pages are cut
    at block boundaries, at most 40,000 characters (default 12,000), with `nextBlock` to read on; a block alone, or a
    heading's section, can be read. The bridge guide has a section for them; during W2 the wiki is a shadow copy: read
    and compare, write nothing to it.

## Performance (12 December 2026, this container)

A LegendKeeper-shaped world (`test/wiki/perf/lkworld.ts`), generated on demand so the generator holds no content, at
Arkona's measured size and three times it, imported in a fresh process with the bridge database opened read-only:

| World                                          | Full import | Peak memory (max RSS) | Unchanged re-run |
| ---------------------------------------------- | ----------- | --------------------- | ---------------- |
| 1× (1,607 pages, 36,166 blocks, 1,356 events)  | 6.8 s       | 248 MB                | 0.8 s            |
| 3× (4,821 pages, 108,498 blocks, 4,068 events) | 24.9 s      | 266 MB                | 2.1 s            |

Budgets: under 10 minutes and 1.5 GB at 3×. W1's reading budgets on the imported 3× world: as-of p95 0.22 ms, search
p95 54 ms, impact p95 0.07 ms (the imported world's links are sparse; W1's own world exercises the heavy case).

## Differences from the design and the brief (reported, not resolved)

- **"W1's test world is larger than three times this on every count"** (design, Changes since W1) is not quite so: W1's
  world has no images (and holds facts where LegendKeeper has infobox rows), so on images it is not larger. Its budget
  results do not depend on them; W2a's LegendKeeper-shaped world has both at three times.
- **"Images arrive in W2, not W4"**: copied word for word as the brief asked. W2a preserves images; W2b downloads them.
- **Ages and KCY years.** A named Age start partway through a year (part 0) means "5A 931" and a KCY year are not the
  same span near a boundary; the importer's year-precision dates are KCY years, so a date written as an Age year in the
  months before that Age's start is one year off in its label (not in its position). Rare in Arkona; reported.
- **The brief's "never opens the other's file"** (ADR 0104) cannot hold for the importer: decision 1 amends it.
- **Approved types.** The design wants types as data the owner approves; W1's starter types were seeded as drafts, so
  the import's additions are new draft versions too. Once the owner approves a version, a later import that needs a
  further field makes another draft rather than changing the approved one.

## Consequences

- The wiki can be filled from the server's snapshots in seconds, re-run safely, and kept in step while LegendKeeper
  stays the source of truth.
- Agents can read the wiki beside LegendKeeper and report where they differ; nothing they do changes it.
- W2b fills the image blocks; W3 adds the write path and the Markdown parser; W6 uses `import_blocks` for the tie.
