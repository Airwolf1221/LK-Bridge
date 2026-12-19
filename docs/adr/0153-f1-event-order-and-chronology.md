# ADR 0153 — F1.1 Event order and the Chronology

**Status** Proposed, 19 December 2026. The owner's decisions of 18 and 19 December amend
[the wiki design, topic 7](../design/W-wiki.md#maps-timelines-and-art) and
[the R1 list](0151-r1-a-reader-thats-easier-to-use.md). Wiki migration **0036**.

## Why

On Malakh 9th, 3A 95 the Chronology put Bailu's victory before Ren Guji's attack because it broke ties
alphabetically. The four events shared a date. The owner knows their order, without knowing their times.
Long cards also lost the bottom line of their dates. The owner wants to read the events themselves, without
hundreds of entries made from names, offices and other facts.

## Evidence and order

An event can have several `after` facts. Each means the event began after the named event ended
(or after it happened, for a moment). Each takes the usual sources, note and Revert. Read “Followed by”
from the opposite end of those facts. An agent records the link only where the prose or the owner gives
the order. Words such as “then” and “following” can supply that evidence. Never guess from list position.

Dates take precedence. The reader, agent tools and checks use one event graph. A link can order tied or
overlapping dates. Compare the earliest possible end of the predecessor with the latest possible start
of the successor. Carry the bounds along chains, retaining the written dates, precision and chart extents.
Report incompatible links and cycles as `sequence` findings naming the events and facts. Ignore the
offending edges for ordering. Leave competing date claims at their own positions.

Within a tie, take an event whose predecessors have been taken. Prefer the owner's provisional order,
then the order of creation (permanent entity id). The margin says “then” when the order within the day
is known, otherwise “the same day, order not known”.

## Hand order and Revert

The event menu offers Move earlier in the day and Move later in the day where possible.
A move checks the neighbour again before applying. Each move is an owner revision.
An agent may use `order_day` only on the owner's instruction, with `ownerWords` and every event on
one exact day once, earliest first. Reject an order that contradicts dates or links.

The event's revisioned state includes its day and rank in `event_day_order`. A provisional place opens
a `sequence` finding, “ordered by hand: record before-and-after links”. When links, including chains,
settle its place relative to every other event that dates leave undecided, close the finding and remove
that rank in the same revision. Revert restores both. A date change invalidates a rank for the old day.

## What the reader shows

Generated lists, charts, document blocks and `wiki_timeline` show event entities. Include participation
through any life, role and side. Keep Age and life dividers and chart bands. Show the generated Timeline
tab only for an entity with events. Filters are event categories and, for several lanes, lanes.

Generated views no longer draw life events made from facts, dated field or value rows, relationship
phases or incoming `in:` rows. Remove the row switches. Saved timelines keep their rows. Only those
saved before 0036 (`timelines.legacy_rows`) need the old per-type defaults to reconstruct implicit rows.
New saves default to events. The saved timeline's own row choices govern what can be drawn.

A virtual row has natural height. Measure its border box before paint and observe changes, including
wrapping and expansion. Keep measurements by entry, estimate unseen rows and compensate for changes
above the first visible row. The category and title share space with the date and precision underneath.

## Upgrade

0036 also widens the finding kinds, preserving ids, indexes and references. The normal start-up log
reports two once-only passes across wikis.

- `f1-event-after` logs `wiki upgrade: added the after field to event types that lacked it` with
  `seeded` and `revisions`. Each affected wiki gets one reversible type edit. New wikis start with the field.
- `f1-saved-fact-rows` logs `wiki upgrade: counted saved timelines with fact rows` with `saved` and
  `withFactRows`. Count each surviving timeline once, excluding life structure. This pass only counts.
