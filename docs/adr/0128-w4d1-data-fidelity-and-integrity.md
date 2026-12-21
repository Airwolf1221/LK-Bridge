# ADR 0128 — W4d.1: data fidelity and integrity

**Status** Proposed, 15 December 2026. The first part of W4d, "fixes from the first enrichment", in one PR with W4d.2–W4d.4
([ADR 0129](0129-w4d2-the-prose-check-and-name-resolution.md), [ADR 0130](0130-w4d3-model-additions-and-schema-discovery.md),
[ADR 0131](0131-w4d4-a-feedback-log-in-the-bridge.md)), with its own commits. It follows the enrichment agents' feedback
log (BR-001 to BR-027, a working log, not canon). It adds to design topic 2 (time): a date may be a **span**. It changes
[ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md) (a run leaves out what another active run holds) and
[ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md) (findings follow the facts they cite; contests
follow their facts).

## Context

The first enrichment found places where the wiki lost or misread what it was given, or kept a judgement after the facts
behind it had gone:

- An event that **lasted** ("Surion 17th – 27th, 3A 91") was stored as its first day, silently (BR-023). The import had
  the opposite fault: a LegendKeeper timeline event with an end was stored as a **bounded** date ("at some moment
  between A and B"), so the as-of answer for a day inside a ten-day blackout was "possibly".
- A contest stayed open after one of its two claims was retracted (BR-019).
- Findings raised from a death stayed open after the death was retracted (BR-020), and one claim on one block could
  hold two open findings (BR-026).
- Two Markdown edits in one revision both numbered their first new block `$n1` and the revision was refused (BR-004,
  BR-014).
- A period includes its end day, which surprised an agent who ended one sovereign on the day the next began (BR-015).
- `wiki_entity` as of a date gave the present name, not the one the entity lived under then (BR-024).
- Two nightly runs started close together handed out the same entities.

## Decisions

### 1. Spans

- **A new date kind, `span` (`from`, `to`)**: the thing lasted from one date to the other and is true throughout. Each
  end has its own precision ("5A 900 – Isar 3rd, 5A 910"). It is written "A – B" (`Surion 17th, 3A 91 – Surion 27th, 3A
91`). A **bounded** date stays what it was: one moment known only to fall between two dates ("between A and B").
- **As of a date**, an event whose date is a span is true on every day within it; one with a bounded date is possibly
  true there (`judgeEventDate`, src/wiki/asof.ts). The as-of view's events carry their truth. The chronology and the
  entity's timeline draw a span with a bar (`lasts`).
- **Where a span is allowed**: an event's `date` value, and a date value generally. A fact's start and end are each one
  moment, and so are a birth and a death: a span there is refused in words ("A fact's start is one moment, not a span";
  "A death is a moment, not a span … a resuscitation is the death's end", for W4d.3).
- **Parsing** reuses the calendar's range forms (`calendar_date`'s date-range, day-range, cross-month, month and year
  ranges). "A – B" is a span; "between A and B" is bounded, each side one day, month or year. Anything the calendar
  cannot store is refused in words, naming the three forms, and never cut short to its first day
  (`writtenDateSpec`, src/wiki/import/dates.ts). A chronology table row's range, which the import also cut short, is a
  span too.
- The owner's fact form offers "Lasting from–to" beside "Between".

### 2. Contests follow their facts

A contest stays open only while at least two of its standing (not retracted) facts **compete**: different values over
some common time (src/wiki/contests.ts). Whenever a revision retracts, changes or sets again any fact of a contest, the
contest is recalculated; if its facts no longer compete it is settled, recorded as a side effect so that reverting the
revision opens it again. Recalculation never reopens a contest: one the owner settled stays settled.

### 3. Findings follow the facts they cite

- When a revision retracts or changes a fact, the open findings that cite it are checked again by the check that raised
  them (lifespan, prose, deduction). Those that no longer hold are **resolved**, never dismissed. The cause of BR-020 was
  that the lifespan check skipped a retracted death before adding its person to what it examined.
- One claim on one block is one finding: the prose check emits a claim (block, person, property, phrase, sentence) once,
  and the start-up pass resolves the duplicates already open, keeping the oldest.

### 4. Automatic references never collide

The refs of new blocks (`$n1`, `$n2`, …) are allocated across the whole revision: the draft's own refs, and those of
every Markdown edit and operation in the same call, are taken first (`taken`, src/wiki/edit.ts). This holds for
`wiki_revision add` with several Markdown edits, for successive `wiki_edit` calls into one draft, and for promotion from a
chapter.

### 5. Periods include their end day; overlaps are warned of

- A fact that ends on Isar 20th holds on Isar 20th. This is kept, and said in the new `wiki_guide` topic `time`.
- A revision that leaves two facts of a one-at-a-time property (the default list or a field marked `single`: a
  sovereign, a culture, a home port) of one subject, with different values, both **certainly** holding on some day gets
  a **warning** in its preview and apply result (`overlapWarnings`), naming both facts and the days. It is never a
  refusal: a day of two claimants can be right. A year-only end that only may reach the other's first day is not
  warned of (fewer, surer warnings). Facts already in a contest are not warned of again.

### 6. As of a date, the name it lived under

`wiki_entity` with `asOf` returns `nameAsOf`, the name the entity (or one of its lives) held at that date, beside `name`,
its present name; several names then are listed (`namesAsOf`). The reader's header shows the name held at the page's
date and, beneath it, "Known now as …". A retrospective name (W4d.3) never counts.

### 7. Sweep runs don't double up

`wiki_sweep next` also leaves out the entities another **unfinished** run still holds: handed out there and not yet
recorded, while that run has had activity (start, hand-out or record) in the last 6 hours and is not summarised. A run
idle for longer lets them go. `sweep_runs.active_at` records the activity.

### 8. Migration 0018 and the start-up upgrades

- **Migration 0018** adds `wiki_upgrades` (name, when, what it did in counts) and `sweep_runs.active_at`, set for each
  existing run to its latest review, or its start.
- **Upgrades** are data changes that need the calendar or the store's writers and so cannot be plain SQL
  (src/wiki/upgrades.ts). Each runs once per wiki file, at start, in its own transaction, and is recorded with its
  counts, which the bridge logs ("wiki upgrade: …"). W4d.1 adds three:

| Upgrade                           | What it does                                                                                                                                                                                                                                                                                                                                                                   | Counts logged                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `w4d1-spans-from-timeline-ranges` | The import's timeline events (`import_keys` `subject:event:…`) whose date is bounded become spans, as **one revision by the import**, reviewed as an import's and revertible. Left as they are: a date an agent or the owner wrote since (`notImports`), and the import's Age-year clip ("4A 1" where the Age begins mid-year, one moment within the Age's part) (`ageYears`). | `wikis`, `examined`, `converted`, `ageYears`, `notImports`, `unreadable` |
| `w4d1-contests-recalculated`      | Every open contest recalculated; those whose facts no longer compete settled.                                                                                                                                                                                                                                                                                                  | `checked`, `settled`                                                     |
| `w4d1-findings-follow-facts`      | The open lifespan and deduction findings, and the prose findings citing a retracted fact, checked again; those that no longer hold resolved; duplicate prose findings resolved but for the oldest.                                                                                                                                                                             | `checked`, `resolved`, `lifespanResolved`, `duplicatesResolved`          |

A span covers the same moments as the bounded date it replaces, so no position changes. Other bounded dates (a life
date read from a range, an owner's "between") stay bounded: a birth is a moment.

**Counts.** The live counts are logged once at start. On the fixture world (`test/wiki/migration-0018.test.ts`), with
The Red Ford's range stored as the import before W4d.1 stored it:

|                           | Before    | After                        |
| ------------------------- | --------- | ---------------------------- |
| Timeline ranges           | 1 bounded | 1 span (one import revision) |
| Open contests             | 0         | 0                            |
| Open findings resolved    | —         | 0                            |
| Sweep runs' last activity | —         | latest review, else start    |

`IMPORT_VERSION` is unchanged; a re-run of the import writes spans, so it finds nothing to change.

## Consequences

- An event that lasted reads as lasting, everywhere: the as-of answer, the chronology, the timeline, the agent's tools.
- Contests and findings no longer outlive the facts behind them, and an agent who retracts a fact sees its findings
  resolve in the same result.
- Several documents can be filled in one revision.
- A sovereign who ends the day the next begins is warned of; nothing is refused.
- After deploy, the enrichment chats turn Bailu's four "… blackout begins" events back into spans (W4d.4's report lists
  the post-deploy steps).
- Migration 0018; no new setting; no re-import.

## Amendment · FB-112 · 21 December 2026

The owner approved an event duration whose start is known and whose end is unknown. Its date is
`{ kind: 'ongoing', from, confirmedThrough }`. The written form is “ongoing from A, confirmed through B”.
Each point keeps its own precision. A written month or year naming an Age keeps its Age id, even when the entire point currently lies in
that Age. The engine can then resolve the named part after a boundary correction. A structured month or year
with no recorded Age reads back in KCY, preserving that distinction when edited. Where the calendar uses
“KCY 611” as a named date, the numeric form uses an equals sign, for example “KCY=1250918”.

The as-of index and timeline cover the evidenced stretch through B at its precision. A later query has no
evidenced occurrence. The chart marks the end as unknown at the confirmation, and moving the wiki's present
does not change it. An editor can record later evidence in a revision. The two points use the existing JSON date
column and derived positions. There is no migration, start-up pass or conversion of existing dates.
