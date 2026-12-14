# ADR 0120 — W4b.1: fiction in the wiki

**Status** Proposed, 14 December 2026. The first of W4b's two PRs ("the switch-over, with fiction moved into the wiki").
W4b.2 (ADR 0121) completes primary mode and adds the
nightly sweeps. The editor and collections move to W4c.

## Context

The owner decided on 14 December that the switch-over comes before the editor, and that fiction moves into the wiki at
switch-over: once the wiki is primary, LegendKeeper's AI REPOSITORY is frozen (nothing writes to it until W6), so the
narrative tools that write stories, plans and chapters there (`arkona_story_create`, `arkona_chapter_plan`,
`arkona_chapter_save`, `arkona_chapter_insert`, `arkona_chapter_move`, `arkona_promote_from_chapter`) cannot stay.

Until now the import brought the narrative pages in as wiki-level `narrative` documents (W2a.2, ADR 0107), kept in
their folders and order but with nothing structured: a chapter's number, date and plan were words in its name and its
old sidebar. The owner also ruled that "None established (mononym)" is unresolved, not settled.

## Decisions

### 1. Narratives are wiki data

A narrative document carries its fields as data, versioned with the document (migration 0011: `documents.narrative`,
JSON validated by `narrativeSchema` in `src/wiki/narrative.ts`), so every change is a revision and Revert undoes it.

| Role      | Is                                | Fields                                                                                                               |
| --------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `story`   | the story's own document: its map | continuity, title, span (`date`), principal characters, status                                                       |
| `act`     | an act's map                      | story, act number, title, span                                                                                       |
| `plan`    | a chapter plan                    | story, act, number, title, planned date, POV, the chapter it plans, Question Gate, status                            |
| `chapter` | a chapter                         | story, act, number, title, in-world date, place, POV, present, locations, its plan, status, a Drafting Gate override |
| `lifeMap` | a person's life or chronology map | continuity, title, the person (`subject`)                                                                            |

- A story's documents share one folder, `<continuity> › <title>`, and point at the story's document by uid
  (`narrative.story`). Acts and numbers are fields, not folders. Chapter numbers run across the whole story; each act
  holds a run of them.
- Names follow the old conventions and are made by the tools from the fields: `Story Map`, `Act n Map`,
  `Chapter n Plan`, `Chapter n - Title`.
- A question can be about a document (migration 0011 widens `question_items` to `document`), which is how a plan holds
  its questions.
- **The LK-era narrative checks have nothing left to check.** The Narrative Integrity audit's mismatches (number in the
  name against the Chapter Number field, the plan↔chapter links, the dateline against the In-world Date, the narrative
  tags) came from holding one thing in two places on LegendKeeper. In the wiki each is held once: the number is a field
  and the name is made from it; the links are uids, written both ways in the same revision; the dateline is written from
  the date at every save; there are no narrative tags. Duplicate and out-of-act numbers are refused by the tools.

### 2. The import makes them

Where a page sat under Narratives says what it is (`src/wiki/import/narrative.ts`, the pack's own name rules):
`<continuity> › <story index> › Story Map › Act n Map › Chapter n Plan`, and chapters under the story or an act index;
a `Life Map` (or `Chronology Map`) in a continuity or in an index named after the person. The old sidebar gives the rest:
In-world Date, Planned Date, Act Span and Story Span (read by the calendar; unreadable dates counted, never guessed),
POV, Characters Present, Locations and Principal Characters (mentions and collections, to entities), Question Gate,
Draft and Planning Status; an act's title comes from its act index (`Act 2 - Title`); a plan and a chapter of the same
number are linked. A page whose story has no Story Map, and the root's own "Story Map" tab, stay unstructured narrative
documents (with a warning). The report counts stories, acts, plans, chapters, life maps, gates open and closed, and
unreadable dates.

The Empire's Finest Mistake's Story Map, its four Act Maps and Chapter 1 Plan, and Mehrana al-Khalid's Life Map become
these on re-import.

### 3. The fiction tools, rebuilt on the wiki

Nine tools (`src/mcp/tools/wiki-fiction.ts`, over `src/wiki/fiction.ts`), with today's behaviour. Each write is one
revision on the Review page that Revert undoes; in shadow they write to the trial wiki (the live wiki refuses, as for
every wiki write), in primary to the live wiki. Stage `W4b` in `tool-stages.ts`.

| Tool                          | Replaces                      | Does                                                                                                                     |
| ----------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `wiki_story` (read)           | the story layout readers      | the stories and life maps; one story as acts, then each chapter position with its plan and chapter                       |
| `wiki_story_create`           | `arkona_story_create`         | the story's map and its acts' maps in one revision; a new continuity only with `newContinuity: true` (the owner said so) |
| `wiki_chapter_plan`           | `arkona_chapter_plan`         | a plan made or updated in place; its questions for the owner; a new plan's gate starts open                              |
| `wiki_chapter_save`           | `arkona_chapter_save`         | prose saved as a revision of the chapter's document; dateline; Drafting Gate; read-back                                  |
| `wiki_chapter_insert`         | `arkona_chapter_insert`       | every later chapter and plan renumbered, the new plan made, in one revision                                              |
| `wiki_chapter_move`           | `arkona_chapter_move`         | a chapter and its plan moved, those between renumbered, into another act where the place says so                         |
| `wiki_chapter_context` (read) | `arkona_chapter_context`      | the canon a chapter needs as of its date                                                                                 |
| `wiki_chapter_check` (read)   | `arkona_chapter_check`        | a saved chapter against canon at its date                                                                                |
| `wiki_promote_from_chapter`   | `arkona_promote_from_chapter` | canon from a chapter, at the owner's request, as ordinary wiki writes                                                    |

- **Chapter save.** A new number makes `Chapter n - Title` (the plan's working title unless one is given), linked with
  its plan both ways. An existing chapter is revised **in place** only when named (`chapter: d_…`, read first); a save
  that would silently overwrite is refused. The dateline is the first block, written from the in-world date and the
  place (`Isar 27th, 4A 645 · Place`, the calendar's words); a dateline the agent wrote first is replaced, and a revised
  chapter keeps its dateline block's uid. The prose after the dateline is read back from the wiki block by block and
  compared word for word (`readBack`).
- **The Drafting Gate is the plan's own open questions.** A plan's Question Gate is open while any question about the
  plan is open, closed once they are all answered (so the owner answering them on the Wiki questions page opens the way
  to drafting, with no second step), and otherwise its stored gate (a new plan starts open; `gate: closed` once the plan
  is settled in conversation; an imported gate as it was). While it is open the save is refused (`GATE_OPEN`, nothing
  written) unless `overrideGate: {reason}`; the reason is recorded on the chapter (`narrative.override`) and in the
  revision's summary on Review. A chapter with no plan has no gate to check, and the result says so.
- **Renumbering never touches prose.** Insert and move change only names and fields, in one revision. Names are unique
  in a folder, so each renamed document passes through a temporary name inside the same revision. Reverting such a
  revision first removes the documents it created and, where a name is still held by another document of the same
  revert, restores through a temporary name too (a general change to revert, in `revisions.ts`).
- **Context** labels each part: canon (the POV, the characters present and the locations as of the date: names held
  then, facts with their truth, lives, relationships, events, open questions; the dated events about a year either
  side) or narrative (the plan's Canon Constraints and Closing State sections, its Question Gate; the previous chapter's
  closing blocks): a plan or a chapter is never canon evidence.
- **Check** is read-only: a character present, the POV or a character the prose mentions who is not yet born or
  recorded dead at the date (each life of a person read; "possibly" where the dates are not precise enough); characters
  present the prose never names, and characters it mentions who are not listed present; ages written in the prose
  ("aged 14", "a 14-year-old") against the birth recorded; names in the prose that are no entity (new-lore candidates) or
  only a stub; mentions of what is gone; deleted locations. Labels as today: Contradicts canon, Not in canon (candidate),
  Unestablished in canon. The wiki holds one canon, so an AU chapter is read against the main canon, and the result
  says so; AU differences live in the AU's own story documents.
- **Promotion** happens only when the owner asked in this conversation (`ownerAsked`, their words, is required). The
  agent writes the canon (a new entity, facts of an existing one, prose added to a document), never the chapter's prose
  taken as canon by itself; it is one revision, the names check applies, and the summary and each new fact's note cite
  the chapter ("introduced in Chapter n of “Story”"). A chapter is never a deduction's source.

### 4. Fiction is not held to canon's checks

Chapter prose may name what canon does not have yet, and may be wrong about canon on purpose (a character's mistaken
belief). The names gate and the prose check therefore skip narrative documents; `wiki_chapter_check` reports instead,
and nothing becomes canon unless the owner asks. Prose added by promotion is ordinary entity prose, held to both.

### 5. The reader shows a story

`/ui/w/story/<uid>` shows the story's map and span, then each act with its chapter positions in order: number and
title, the chapter with its dateline and status (and a Drafting Gate override, if any), the plan with its planned date
and whether its Question Gate is open. The Documents page lists the stories (and life maps) first. A narrative
document's page links back to its story; a superseded guide shows its note. New endpoint
`GET /api/admin/wiki/read/story?uid=`; `documents` gains `stories`; `document` gains `narrative` and `superseded`.

### 6. The guide

`wiki_guide` gains the topic `fiction` (the model, the tools, the gate, promotion); `overview` points to it. The
LK-era guides that name the old tools (any `arkona_*` narrative tool, `arkona_create_character`, `arkona_name_check`,
`arkona_brief`, `arkona_as_of`, `arkona_consistency`, `write_page`, `set_facts`, `create_resource`,
`get_markdown_guide`) are marked superseded at import (`documents.superseded`: a note pointing to the fiction topic and
the list of old tools named); their craft guidance still stands. `wiki_read` returns the note with the document.

### 7. The mononym ruling

- "None established (mononym)", and any wording saying the surname is not established, recorded, given, known or
  determined (or unknown), becomes an **unresolved** surname: the value `not established`, the source's words as the
  note, and an open question for enrichment ("What is X’s surname? The source says “…”: none is established yet").
- Settling wording ("None — mononym", "None - Old Shenxian adopted mononym") stays an established absence, "no
  surname (mononym)", as in W4a (ADR 0119, L2).
- The import report counts both: "Mononyms, settled" and "Surnames not established". A plain "None established" in a
  surname with no mononym wording stays a W3b.2 placeholder (no fact); the owner can widen the ruling.
- `IMPORT_VERSION` is `w4b-1`.

## Consequences

- **The owner must re-import** (in shadow; `IMPORT_VERSION` `w4b-1`: the narrative model, superseded guides, the
  mononym ruling), then re-clone the trial wiki.
- The old `arkona_*` narrative tools stay in shadow (they still write LegendKeeper); W4b.2 withdraws them in primary.
- One new error code, `GATE_OPEN`. One general change to revert (documents it created go first; names freed through a
  temporary name), which any rename swap benefits from.
- The narrative fields are read by the tools and the reader only; enrichment may later turn the planning prose into
  more fields.
