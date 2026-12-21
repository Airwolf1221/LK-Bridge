# ADR 0138 — W4g.2: what the second enrichment found, the owner's model decisions

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W4) and the design record's topics 1
(identity and names), 2 (time) and 3 (checks). Follows [ADR 0136](0136-w4g1-the-checker-and-the-defects.md) (W4g.1);
planned as 0137, a number OPS4 took first ([ADR 0137](0137-ops4-faster-deploys-shorter-downtime.md)). The wiki is
primary ([ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md)): nothing here needs a re-import, every change to stored
data is migration 0023 or a once-only start-up pass that carries live data forward and logs its counts, and
`IMPORT_VERSION` stays `w4b-1`.

## Context

The owner's decisions of 16 December 2026 settle how the wiki models what the second enrichment could not say: a fact
true for a whole life but never dated, an order without dates for any one-at-a-time field, a festival every year, a
battle's sides, a time to the second, a stub retyped into a person, a text field that should name entities. The owner
then added the undated overlaps (2h) and FB-051 to FB-056 from the third round, and on 17 December 2026 a fault in the
reader ("Also, at this date" piling up names).

## Decisions

### 1. Lifelong fields and undated facts (2a, decision 3)

- A field may be **lifelong** (`wiki_type` `lifelong: true`; the Types page). An undated fact of a lifelong field holds
  across its subject's whole life, never before birth or after death. Species and soul on characters are made lifelong
  by a once-only pass.
- Any other undated fact reads **possibly** before the present: known only as of the present.
- "unknown (by X)" holds from X, possibly before, never before the life begins.

### 2. Order for any one-at-a-time field (2b, decision 4)

`order_names` takes `field`, so any one-at-a-time field (a culture, an office, an allegiance) can be put in order
without dates. An order the dates contradict is refused, naming both. The last placed value not ended is current; at a
past date a value placed only by the order is "possibly". Names keep "formerly" and "also known as".

### 3. Recurring dates (2c, decision 5; FB-013, FB-010)

A value kind of its own: every year on a month and day, every month on a day, every week on one of Arkona's eight
weekdays, with a time or a range of times, written in words ("every year on Azah 16th") and validated against the
calendar. The fact's own start and end say when it applies. Migration 0023 widens `facts.value_kind`.

### 4. Sides on event participants (2d, decision 5; FB-017)

An entity-valued fact may carry a **side** (words or an entity) beside its role (attacker, defender, mediator). The
event's page groups participants by side, `wiki_entity` returns it, a merge carries it, a revert restores it. Migration
0023 adds the two columns, empty for every fact already held.

### 5. Time to the second (2e, decision 6)

Arkona's day has 30 hours of 60 minutes, each of 60 seconds, and positions are counted in seconds. A once-only pass
gives a calendar without seconds 60 a minute and recalculates every stored position from the dates as written (about
9 s on Arkona). A time is shown only where one was given; `calendar_date` reads and writes times.

### 6. Retyping into a type with lives makes the first life (2f, decision 7; FB-012)

A stub retyped into a type with lives becomes a person with a first life: names and life-level facts (born, died,
offices, titles) move to the life; person-level facts and documents stay; the person keeps its present name. Revert
puts everything back exactly. A person into a type without lives stays refused.

### 7. Converting a text field into an entity field (2g)

- `convert_field` (in `wiki_type`, only with the owner's words; on the Types page as Convert) takes the type, the field
  and the entity types the field will name.
- The preview lists each distinct value with the entity proposed for it, matched by name or alias, singular or plural
  ("Faerie" → Faeries), with its count of facts; unmatched and ambiguous values are listed apart, and an ambiguous one is
  never guessed. The preview is also `GET /wiki/read/types/convert` (a read, so not in the routes inventory).
- The conversion is refused while any value is unmapped; a value maps to an entity or to a stub to create.
- One revision converts every fact in place (its uid, dates, status, sources, point and authorship kept) and the
  field's kind; prose is untouched. Revert restores the text values and the field's kind exactly.
- Once a field holds entities, the prose check compares culture and species by the entity's names.

### 8. Undated overlaps (2h)

Two undated values of a one-at-a-time field at once are an overlap whose finding says to put the two in order or give
each its period; ordering them resolves it. A once-only pass rewords the open ones; each keeps its state.

### 9. The third round (FB-051 to FB-056)

- **FB-051**: a block anchor written anywhere but on its own line is refused, never stored as words. A once-only pass
  takes anchor text already stored in prose out, in one housekeeping revision per wiki.
- **FB-052**: `names[].blocks` links a name only in the blocks listed for it (Shenxia the place, Shenxia the polity).
- **FB-053**: `wiki_findings` `resolve`: an agent resolves a sweep finding with a reason and the revisions that fixed it
  (each applied and not reverted). It never dismisses.
- **FB-054**: `wiki_workstream` `list`, by state, most recent first, paged.
- **FB-055**: an image's name is an undated catalogue title. `wiki_rename` on an image needs no date; the old title
  becomes an alias (the image type gains aliases). A once-only pass undates image titles already dated.
- **FB-056**: `order_lives` renumbers a person's lives, earliest first; addresses follow, old ones still redirect.

### 10. The reader's "Also, at this date" (the owner, 17 December 2026)

Yue Bailu's page listed "Tamamo-no-Mae" once per fact that held it (the person's, a life's), with copies of the
heading's own name, and the line grew at each change of date. Two faults: the server compared name objects, not words;
the reader keyed each name by its words, so React kept stale elements across renders. Each distinct name is now listed
once (case ignored), never the heading's name nor the present name already shown, keeping the strongest truth with its
reason; lists keyed by a value that can repeat are keyed by position too. React's duplicate-key warning now fails the UI
tests.

## Consequences

- Migration 0023 rebuilds `facts`, carrying every row forward with its id. Five once-only passes:
  `w4g-lifelong-fields`, `w4g2-undated-overlaps`, `w4g2-anchor-text-removed`, `w4g2-image-titles-undated`,
  `w4g2-calendar-seconds`, each logging "wiki upgrade: …" with its counts.
- Every new operation (`convert_field`, `order_lives`, a side, a recurring value, an order of any field) is a revision
  on Review and reverts exactly.
- The guide's `operations` topic is split, the model operations moving to a new `operations-model` topic, to keep
  each under 1,600 characters.

## Amendment for FB-121 — multi-year ceremonies

The owner approved multi-year cycles with an optional anchor. In the existing recurring JSON,
`every: "year"` may carry an integer `interval` of at least two and an optional `anchorYear` in
continuous calendar years (KCY). For a written anchor, retain its Age id in `anchorEra` and year number in `anchorOrdinal`. Keep its written calendar year label in
`anchorLabel`. Check the saved schedule against the current calendar on read. If a correction
makes it incompatible, show its recorded words with an explanation and suppress its ticks. Without an interval the annual form still needs both month and day.
A cycle may give neither, a month id alone, or a month id and day. Existing time and range rules apply.

Write “every 25 years”, “every 13 years in Azah” or, when fully known, “every 13 years on Azah 18th
(anchor 3A 91)”. The anchor identifies one year in the cycle in either direction. Count calendar years
across Age changes, skipping year zero where the calendar does. The fact's dates only limit when it
applies. Until the anchor, month and day are all known, show the words without timeline ticks
([ADR 0140](0140-w5b1-timelines.md)). Never infer the anchor from a fact's start or the present.

No migration, start-up pass or conversion of existing facts is needed.
