# ADR 0104 — The bridge becomes the wiki

**Status** Proposed, 12 December 2026 (stage W1). The specification is the design record settled with the owner on 12
December 2026, kept verbatim as [docs/design/W-wiki.md](../design/W-wiki.md); the stages and their exit criteria are
[docs/PLAN-v4.md](../PLAN-v4.md). Where this record and the design record seem to differ, the design record wins.

## Context

LegendKeeper has been the store the agents read and write, through the bridge. The bridge grew a great deal of
machinery to fit it: snapshots, the tree crawler, the block-id sweep, conversion to LegendKeeper's format, request
budgets and pacing, If-Match on every versioned write, the `unsupported` blocks it must never drop. The owner's design
review of 12 December 2026 decided to turn this round: the bridge hosts its own wiki as the store of record for AI work,
and LegendKeeper stays as the owner's writing space, tied to the wiki with two-way sync.

## Decision

1. **Direction.** The bridge becomes the wiki: built from scratch on SQLite (and, later, ProseMirror through Tiptap),
   entity-first, with the time model, canon statuses, rulings and revisions of the design record. Nothing is kept only
   because it works today.
2. **A separate database, in the same repository.** The wiki keeps its own SQLite file (`WIKI_DB_PATH`, default
   `wiki.db` beside the bridge's `DB_PATH`), its own migrations (`src/wiki/migrations`) and its own code
   (`src/wiki`). The file is stamped `PRAGMA application_id = 0x574b4931` ("WKI1"). The wiki refuses the bridge's
   database (same path, or a database holding other tables); the bridge refuses the wiki's (`openDatabase` checks the
   stamp). Neither ever opens the other's file, so the old bridge can be removed cleanly in the last stage.
3. **Off until switched on.** `WIKI_ENABLED` (default off) opens and migrates the wiki store at start; while it is off
   the bridge starts and behaves exactly as before. Both settings are bootstrap settings in the registry, set on the
   server.
4. **Six stages** in the design record's order of building (store, model and time with read tools; the write path and
   live checks; the reading view and editor; maps, timelines and the gallery; the LegendKeeper tie; removal of the old
   code), each with a decision record and a report. PLAN-v4 sets out the stages and their exit criteria. The design
   record's "Building" section names the first three W1 (foundation, harness, CI), W2 (import and read tools) and W3
   (write path); the numbering of the rest is for the owner (PLAN-v4, "Stage numbering").
5. **The current PLAN governs the existing bridge** (docs/PLAN.md, its amendments and ADRs 0001–0103) until the stage
   that removes the old code. Nothing in the wiki changes how the bridge talks to LegendKeeper meanwhile: the governor,
   If-Match, `unsupported` blocks and every other rule still hold for the bridge's own code.
6. **Carried over** into the wiki unchanged: no approval queue (every change applies directly and is revertible); current
   canon only (proposals live in unapplied revisions, superseded material in history); British English in docs, UI and
   messages; every setting in the registry; no secrets in the repository; the calendar engine (`src/calendar`), reused,
   not rewritten.
7. **Performance budgets are acceptance criteria**, measured at the 95th percentile on a seeded fixture world three
   times Arkona's size, by `npm run test:perf` and its own CI job (PLAN-v4, "Performance budgets").
8. **The when-true index** (design, Performance: "as-of queries use an index of when each fact is true") is a B-tree on
   `facts (wiki_id, property, start_lo, end_hi) WHERE deleted = 0`, chosen by measurement (below), not the R*Tree W1
   first wrote.

## W1's choices where the design record leaves the detail open

**Identity and addresses.** Every record has a permanent uid: a kind prefix (`e_` entity, `f_` fact, `d_` document,
`b_` block, `r_` revision, `q_` question, `ru_` ruling, `c_` contest, `w_` workstream, `k_` knowledge) and 16 Crockford
base-32 characters. An entity's readable address is a slug of its current name; every address it has had stays in
`addresses` and resolves to it, so old names redirect. A later life of a person is addressed `name-life-n`.

**Persons and incarnations.** A type with `incarnations: true` (character) creates its first incarnation with it. The
person and each life are entities; a life names its person and its ordinal. Each field declares its level (`person`,
`incarnation` or `any`): soul and divinity belong to the person, birth, death, titles, residence and the rest to one
life. A fact on the wrong level is refused, naming the level.

**Types as data.** A type definition (fields with value kinds, enum values, entity types and roles; lifecycle stages;
room for export levels) is a versioned row per wiki. The starter types are seeded as drafts (not approved): the newest
approved version is used, else the newest. Adding a field is a new version, an edit and not a release.

**Names.** Names are facts with dates. The display name is the open-ended name that began last; a rename ends the open
name at the new one's start (refused if that is before the old name began).

**Facts.** One table for every fact: subject, property, an optional role (a participant's role in an event, a lifecycle
stage), a typed value (text, entity, date, number or enum), start and end dates (each a date specification, possibly an
event anchor), the canon status (established, deduction citing its sources, unresolved attached to its open question),
an optional contest, the rulings cited and the owning document. The four place relations (`contained_in`,
`controlled_by`, `sovereign`, `claimed_by`) are separate fields of places and polities. Relationships and events are
entities; a relationship's phases are dated `phase` facts.

**Dates.** A date specification is JSON of one of eight kinds: exact (day, optionally hour and minute), month, year,
approximate (a centre with a tolerance in years or days), bounded (two points), at an event, relative (after and/or
before events) and unknown. Years are KCY; months are held by their id. Each date is derived into a half-open range of
calendar minutes `[lo, hi)` through `src/calendar`, with sentinels for open starts and ends; the specification is what
is shown, never the range. A fact holds from some moment of its start range until some moment of its end range, the end
included at its own precision (a reign that ends on a day included that day).

**As of a date.** Against the query date's range: false when the fact certainly does not hold at any moment of it, true
when it certainly holds at some moment, possibly otherwise, with the reason (which end is imprecise, and how). Then the
status: an unresolved fact is `unresolved` (its question named), a fact under an open contest is `contested` (each claim
shown, none taken as the truth), and a fact whose dates cannot be placed is `possibly`, saying why.

**Event anchors.** Facts anchored to an event follow it when its date moves, in the same revision (a cascade through
chains of events, a loop refused as `DATE_LOOP`). Following changes derived positions only, so it is not an edit of the
anchored fact and is not in its history; the revision's result counts the facts that moved. A fact the move would make
impossible (its end before its start) is not refused but becomes a question (`date_conflict`), its dates kept as written,
and the question is answered by itself when a later move makes the dates possible again. Written directly, such a fact
is refused.

**Calendar changes.** A new calendar version recalculates every derived position in one housekeeping revision. A date
the new calendar no longer has becomes a question (`calendar_date`) naming the fact; the date is kept as written and
shown as written ("Isar 40th, … (not in this calendar)"), and the question closes itself if a later version has the date
again.

**Documents and blocks.** A document is named per entity, with a scope (the fields it owns). A block has a permanent uid
from creation and an ordering key: a base-62 fractional key, so a block is inserted between two others without
renumbering any. The block schema is the wiki's own (zod): paragraph, heading (levels 1–4), list (ordered or not), quote
and table, with inline text (bold, italic, strike, code, links), mentions (entity, the words written, and the
follow-current-name switch, off by default) and fact references. Images join it with the gallery stage.

**Revisions.** A revision is a list of operations (create, rename and delete an entity; set and retract a fact; link;
create a document; insert, edit, move and delete a block; open and answer a question; create a ruling; open and settle a
contest), with local `$references` between them. Adding an operation records the version of every record it reads or
writes (its base); agents never pass versions. Applying runs every operation in one transaction and fails only when a
based-on record has changed since, naming each such record (`CONFLICT`). Every change is kept (`changes`: the record's
state before and after, and versions), which is each fact's and block's history. A preview applies and rolls back. A
housekeeping revision may only change prose (block operations); anything else is refused (`NOT_HOUSEKEEPING`).

**Reverting.** A revert compares, for each record the revision changed, its state before the revision, after it, and
now. Untouched since: put back. A block changed since by someone else: a three-way merge of its words (diff3 over word
and inline tokens); if the edits overlap, a question. Any other later change to the same record: a question
(`revert_overlap`), nothing overwritten. A record the revision created that later work uses is kept, as a question.
Later facts and blocks that refer to what the revision touched are listed as dependents. A revert is itself a revision.

**Indexes kept on write.** `refs` holds every reference both ways (a block's mentions and fact references; a fact's
entity value, sources, rulings and event anchors), so impact analysis follows links instead of scanning. Full text: FTS5
over blocks and text facts (external content, `unicode61` with diacritics removed, prefix indexes of two and three
characters on blocks), kept by triggers as each block is saved; a search's last word matches as a prefix from three
letters.

**Knowledge facts** (who knows what) have their table, as the design record says: schema only.

**Statements** are prepared once per SQL text and connection (a cache in the store): uncached, the native memory of
statements prepared on every call reached 620 MB under the harness's steady workload; cached, 196 MB.

## The when-true index, measured

On the fixture world at three times the provisional estimate (94,000 facts), "which facts of a property may hold on a
day", 300 queries each over the dated span:

| Property (rows per query) | R\*Tree over [start_lo, end_hi] | B-tree (property, start_lo, end_hi) | No interval index (scan) |
| ------------------------- | ------------------------------- | ----------------------------------- | ------------------------ |
| controlled_by (687)       | p95 2.0 ms                      | p95 0.3 ms                          | p95 8.0 ms               |
| living (146)              | p95 2.2 ms                      | p95 0.1 ms                          | p95 10.4 ms              |
| title (610)               | p95 2.8 ms                      | p95 0.2 ms                          | p95 7.4 ms               |
| residence (916)           | p95 3.2 ms                      | p95 0.5 ms                          | p95 6.9 ms               |
| name (13,681)             | p95 16.5 ms                     | p95 2.5 ms                          | p95 8.9 ms               |

Writing 20,000 rows: 174 ms into the R*Tree, 28 ms into a table with the B-tree. The R*Tree has no property dimension
(so every property's facts are candidates), and its coordinates are 32-bit floats rounded outwards, so its answers need
a recheck. The B-tree wins on both counts and is the index. An entity's own facts as of a date use `facts_subject`
(subject, property) and need no interval index at all. better-sqlite3's SQLite (3.53.4) has FTS5 and R*Tree compiled in.

## Consequences

- W1 adds no tool, no route and no UI: the wiki is reachable only through its TypeScript service layer
  (`src/wiki/service.ts`), which W2's import and read tools build on.
- The bridge's start-up is unchanged unless `WIKI_ENABLED` is set; with it, a wiki store that cannot be opened stops the
  start (logged, exit 1), as a bridge database that cannot be opened does.
- CI gains a `perf` job; the test job is split into nine duration-balanced shards (`scripts/ci-shard.ts`,
  `test/ci-timings.json`), with node_modules cached on the lockfile. `check` remains the single required status.
- One test file is longer alone than a shard may be: `test/f6c/scale.test.ts`, whose 10% rule I1.4 made about three
  times slower (an audit run of the F6c world took 12 s of CPU before and 35 s after, in I1.4's own CI run 48919772608
  and in W1's). The plan gives it a shard to itself. Over three runs it took 456 to 577 s, so its shard takes 8 to
  about 10.5 minutes (8.0 in run 48928676583, where every other shard took 5.0 to 7.6 and the whole run 8.2). The
  10-minute target therefore holds only while that file stays near its better times; making it certain means making
  the F6c audit faster again (or the rule's measurement cheaper), which W1 leaves to the owner.
- The owner's measurement of Arkona (`npm run wiki:measure` on the server) replaces the provisional sizes; the budgets
  are then re-run at three times the measured world.

## Amendment of 20 December 2026 — Relationships at a date (P-09)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Keep each relationship as one junction with its own uid. Judge its participant and phase facts individually
at the reader’s date. Show a possible participation with a dotted line and the reason from the date judge.
Keep the distinction between a person and a particular life at both ends of a path. A role on one participant
never supplies a role for another, and membership of a group establishes no pairwise ties.
