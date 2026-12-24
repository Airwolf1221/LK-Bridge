# ADR 0141 — W5b.2: the timeline block in documents, and likely duplicate events

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record's topics 7, 2
and 4D ([W-wiki](../design/W-wiki.md)), with the owner's decisions of 17 December 2026 (decisions 4 and 5 in
[ADR 0140](0140-w5b1-timelines.md)). It follows W5b.1's lanes and saved timelines (ADR 0140), the live checks' findings
([ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md); the pattern of `overlap`, [ADR 0136](0136-w4g1-the-checker-and-the-defects.md)) and
the once-only passes ([ADR 0128](0128-w4d1-data-fidelity-and-integrity.md)).

## Context

W5b.1 drew time as lanes on a page of its own. The owner asked for two things more:

- **A timeline in a document**: a chronicle's page shows the years it tells, drawn, where its prose is.
- **Likely duplicate events as findings**: the import and the enrichment made some events twice, under two names or
  two dates written at different precisions. The owner's examples: “Vokrac Dromvakh invents Manasteel” and “Vokrac
  Shatterback invents Manasteel” (both Azaakh 24th, 1A 34238); “Kumiko loses the ability to create new divinities” (1A 25) and “Kumiko loses the ability to create divinities” (Highsun 4th, 1A 25); “Kawasaki Kumiko ascends as the First
  Goddess” and “Kawasaki Kumiko resurrects and becomes the First Goddess” (Kumikas 1st, 1A 1). Never merged
  automatically: an agent must be able to finish each, either way.

## Decisions

### 1. The timeline block (`timeline`, a block node)

- **Its content** (`src/wiki/content.ts`): either a saved timeline (`timeline: "tl_…"`) or its own lanes (`lanes`, as
  the timeline view takes them, at most 20) with a range (`from`, `to`: dates as the calendar engine stores them), and
  an optional `caption`. Exactly one of the two; a saved timeline takes its own range. The lane and switch schemas moved
  to `src/wiki/timeline-spec.ts`, shared with saved timelines.
- **Annotated Markdown** (`wiki_guide` topic `markdown`): on a line of its own, `::timeline {…}` with JSON:
  `{"timeline":"tl_…","caption":"…"}`, or `{"lanes":["e:Name","all:type=person"],"from":"5A 800","to":"5A 900"}`.
  Lanes name entities by name (a uid where a name would be ambiguous) and dates are written as the calendar writes
  them; both read back to uids and stored dates, so a round trip is lossless and an unchanged block resent is no edit.
  A paragraph that starts with `::` is escaped so it is never read as a block.
- **Refused** (`INVALID`, nothing applied): a uid that is not a saved timeline of this wiki, both a saved timeline and
  lanes, neither, a lane that does not parse, a date the calendar cannot read.
- **A saved timeline deleted** (or never restored by a revert) leaves the block where it is: the reader shows “This
  timeline is no longer in the wiki”; reverting the deletion draws it again.
- **The reader** draws it read-only where it stands (the W5b.1 chart, embedded: no address writes, wheel zoom only
  with Ctrl or ⌘, the as-of cursor fixed), with **Open in Timelines**. The owner inserts one from the editor's toolbar
  (**Timeline**: a saved timeline, or the entity's own lanes, and a caption).
- **Nothing stored changes**: no document is rewritten; a block that was not a timeline is not one now; nothing becomes
  `unsupported`. Inserting, changing or removing one is an ordinary block edit: a revision, on Review, reverted exactly.

### 2. Likely duplicate events: findings of kind `same_event` (`src/wiki/checks/same-event.ts`)

Two live events are a likely pair when their dates **can coincide** (their positions overlap, for any of the dates each
holds: an event with a contested date is compared by each) and:

- **their names are similar**: at least two words of substance in common, and most of them (Dice ≥ 0.6), or the same
  name. Words are folded (case, accents, a possessive, plurals: “divinities” is “divinity”) and the small words left
  out (the, of, and…); or
- **they share a participant on the same day**: a life counts as its person, and both dates are written to the day (or
  finer) and are the same.

**A span and a point** pair only when their names are similar and the point lies within the span's first or last date:
the point is “likely the span's start” (or end): “The Siege of Ashar begins” (1A 100) and “The Siege of Ashar” (1A 100 –
1A 105). A point in a span's middle is something that happened during it, never a duplicate. **An event never pairs with
itself.**

**Calibration.** The owner's rule reads “dates can coincide and (they share a participant or their names are
similar)”. The names half is taken as written. The participant half is narrowed to the same day: on the fixture world
at three times Arkona's size, a participant with dates that merely overlap, or the same year, paired 610 events that
differ (a person's year holds many events of their own), against 243 by names. The three examples are raised by names;
the near misses (one word in common, similar names a year apart, a participant and the same year, a point in a span's
middle) are not, in `test/wiki/w5b2-same-event.test.ts`. The imported fixture world has two dated events, unalike: no
pair.

**One finding a pair**, keyed `same_event:<uid>:<uid>` (in uid order), on the older event, with both names, the dates
that coincide (in the calendar's words) and why. It says what to do: merge them (`wiki_merge`), or resolve it as
different events.

**Raised live at apply** when an event gains or changes a date, a name or a participant (or is merged, deleted or
retyped): the check examines those events and the events their open findings pair them with, and reconciles
`same_event` alone over that scope (`src/wiki/revisions.ts`). So a finding **closes on its own** when the pair no longer
holds: one merged into the other (`wiki_merge`: the merged one is no longer a live event), redated, renamed, a
participant changed. A revert of the merge raises it again.

### 3. Different events: remembered (migration 0026)

An agent that finds the two different resolves the finding with `wiki_findings` `resolve`, the finding and the reason
“different events: …” saying how they differ (no revisions: nothing in the wiki changes). Any other reason is refused,
saying what to do. The pair is remembered in `same_event_distinct` (wiki, key, the finding, reason, who, when): it is
never raised again, by the live check or a pass. The **Wiki review** page's findings section lists these pairs
(**Different events**, with the reason and who decided) with **Reopen**: the owner's reopen forgets the pair and checks
the two events again at once, so it is open again if they are still alike and resolved if not
(`POST /wiki/findings/:finding/reopen`; `GET /wiki/findings?different=1`).

Resolving and reopening are not revisions, as dismissing a finding is not (ADR 0114): a finding is about canon, not
canon, and neither changes an entity, a fact or a block. Each is shown where it was decided (the finding's state,
reason and who), and the reopen is the resolve's undoing.

### 4. The once-only pass (`w5b2-same-event-pairs`, `src/wiki/upgrades.ts`)

At the first start after deploy, every stored dated event is read at once and the pairs looked for only where one can
be (names with two words in common or the same name, through a word index; days shared exactly, among events with
participants), then raised as the live check raises them (the same pairs: a test compares them). Nothing is merged or
changed. It logs `wikis`, `events` (dated), `pairs`, `names`, `participant`, `edges` (a span's likely start or end) and
`raised`. On the imported fixture world: 1 wiki, 2 dated events, 0 pairs.

### 5. For agents

- `wiki_findings`: kind `same_event`; `resolve` of a same_event pair with “different events: …” (revisions only for a
  sweep finding). Its description stays under 900 characters.
- `wiki_guide` topic **`same-event`** (for the nightly sweep or any agent: how to read a pair, merge, keep a span's
  start, resolve as different, or ask; never merge on names alone, never redate to make a finding go away); topic
  `findings` names the kind and `nightly` points to it, each under 1,600 characters; the overview lists it.
- `bridge_info`'s newest are W5b.2's: the timeline block, the resolve and the topic.

### 6. Performance

On the fixture world at three times Arkona's size (`test/wiki/perf/w5b2.perf.ts`), measured in this session:

| Operation                                                            | Budget      | Measured |
| -------------------------------------------------------------------- | ----------- | -------- |
| The live check for one changed event (p95)                           | under 25 ms | 11.0 ms  |
| The once-only pass over every stored event (9,630 events, 243 pairs) | under 5 s   | 0.45 s   |

The live check reads only the events whose dates overlap and whose name is similar or whose date is the same; the first
version read every overlapping event whole (54 ms; each event overlaps about 1,300 others there) and the pass, a query
per event, took 30 s.

## Consequences

- A chronicle shows its years drawn; the owner and agents write the block in the editor or in Markdown.
- Events told twice surface as findings the nightly sweep can finish, either way, and the owner sees and can undo the
  “different” decisions on Review.
- **Deploy:** migration 0026 rebuilds `findings` to widen its kinds (every finding carried forward row for row; tested on
  the imported fixture world) and adds `same_event_distinct`, empty. The once-only pass logs its counts. No new setting.
  **No re-import**; `IMPORT_VERSION` unchanged. Migration numbers 0025–0026 of W5b's 0025–0029; W5c uses 0030 onwards.

## Not done

- A pair is told by its display names only, not every name either has held.
- Three or more copies of one event are raised as their pairs, not as a group.
- A timeline block's lanes are chosen in the editor as a saved timeline or the entity's own; other lanes are written in
  Markdown.

## Amendment (24 December 2026, TOOL-7, issue #340): ordinals

Names that number their events differently are not similar for that reason: “First Siege of Duskcairn” and “Second
Siege of Duskcairn”, or “I” and “II”, no longer pair by their words. Ordinals, Roman numerals (to 39) and numbers are
read as their value, so “Third Council of Isar” and “Council of Isar III” still pair. A real duplicate with the same
ordinal, or with none on either side, is judged as before.
