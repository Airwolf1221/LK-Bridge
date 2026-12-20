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

## F1.2 amendment, 19 December 2026

### Names and their records

A dated name must contain both the given name and the surname held on the same calendar day.
Either order is valid. Compare whole components, ignoring case, accents and hyphenation. Skip
aliases, retrospective names, absent or unresolved parts, mononym placeholders and ambiguous
parts. Check the days when a value becomes certain or ceases to be certain, plus the present.
Wiki migration **0037** admits a `name` finding on the full name fact. Editing either part also
rechecks the name. The reader shows an open finding beside the affected name.

On a person's page a dated name held by the open life takes precedence. The heading identifies
the fact and its record, including when the person and a life share the same spelling. Edit opens
that fact. Show the open life's names first, then the person's, with the dates and truth at the
reader's date. The separate list across lives follows life order. A new dated name goes on the
open life unless the owner chooses a name across lives. Each action uses the ordinary fact or
rename revision. Agents see the full history under each life in `wiki_entity`.

### An end known only up to a point

For a fact known to hold through X, `wiki_set_facts` accepts `end: "unknown after X"`. The owner
chooses **Unknown after** under **Until**. Store the end as `{kind: "unknown", after: X}`, where
X is a calendar point at its own precision. Its range is `[pointRange(X).hi - 1, POS_MAX)` in
calendar seconds. The last second of X is included. The ordinary interval rule therefore says
true through X and possibly afterwards, subject to the start and the fact's own standing. Checks
use the same bounds. A saved timeline grades the uncertain end and gives the standing at its
cursor. An absent end stays open. The existing upper bound `by` and this lower bound exclude one
another. Only a fact's end can carry the new bound. The sweep chooses the facts that need it.

### Merge and start-up repairs

For one participation or place on an event, keep the specific role or both distinct roles.
Keep different sides and periods separate. A more precise date within a less precise claim
survives a merge with its own precision. Preserve spans and dependencies on other events.
Retain citations, notes and references when folding a duplicate. Recalculate contests in the
same revision.

Four passes run once per wiki file. Each records counts and the revisions it made. Each wiki
with changes gets one reversible revision per pass.

- `f1-event-roles` combines duplicate participations and places.
- `f1-event-dates` combines compatible dates in open contests.
- `f1-page-titles` retracts only untouched import names and aliases without their own dates.
  The prefix must be another name on the same entity, followed by a spaced hyphen and a
  document title on that entity or a recognised LegendKeeper suffix. The import's unknown
  bounds count as undated. This specific clean-up is housekeeping. The normal restriction on
  housekeeping edits still applies to agents and the owner. Log the first twenty titles.
- `f1-name-parts` checks existing names. Revert withdraws still-open findings raised by the
  pass and respects later dismissals and corrections.

### Dashboard start

A restored tab retries the session request after 0.5, 1, 2, 4 and 8 seconds. Coming online ends
the current wait. Bound the connection attempt including slow requests to about 16 seconds.
A 401 goes straight to sign-in. After other lasting failures show the status and code or
“no network” and let the owner try again in place.

## Amendment of 20 December 2026 — Unplaced events (E-17 and E-18)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Keep every unplaceable date claim with its fact uid and wording. The owner can edit each claim.
Offer “Add its date” only where no date exists. The Chronology loads 50 unplaced entries per row and
appends more on request. In `wiki_timeline`, each such row gives `undatedShown`, `undatedTotal` and
`undatedItems`. Pass `undatedNext` as `undatedAfter` with the same lanes to continue that row.
The marks offset is independent. Date bounds and truth are unchanged.

## Amendment of 20 December 2026 — Reading between phases (P-07)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Read the full history of recorded participations, including ended phases. Check each life’s own participation
against its lifespan and the phase dates. Keep person-level roles on the person. A phase opens a passage
displaying its fact, its owning document or the fact itself. Where successive phases have separate calendar
bounds, link the person’s event lane over that interval. Leave the gap visible. An event supplies no explanation
for a change of phase. Generated timelines still contain events only.
