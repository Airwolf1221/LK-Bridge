# ADR 0140 — W5b.1: timelines

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record's topics 7, 2
and 4D ([W-wiki](../design/W-wiki.md)), with the owner's decisions of 17 December 2026. Saved timelines follow
[ADR 0124](0124-w4c3-collections.md) (collections). Dates are the calendar engine's ([ADR 0128](0128-w4d1-data-fidelity-and-integrity.md),
[ADR 0138](0138-w4g2-the-owners-model-decisions.md): recurring dates, sides, time to the second). Part 2 of the brief,
the timeline block and likely duplicate events, is ADR 0141 (W5b.2).

## Context

The wiki knows when things happened to the second, and at what precision each date was written, but showed time only
as lists: an entity's Timeline tab and the wiki's Chronology, each a column of dates. Nothing drew a life against an
office, a polity's control against its claims, or two people side by side, and agents had no tool that read time as
lanes.

The owner's decisions of 17 December 2026:

1. A lane draws events and dated facts. Events are points or bars. Dated facts are spans: a life from birth to its last
   death without an end; reigns, offices and titles; residence, allegiance and membership; relationship phases; a
   polity's control, sovereignty, claims and capital.
2. Saved timelines, owned like collections. The owner makes them in the reader. A chat makes, changes or deletes one
   only with the owner's words. Agents can read one by name.
3. A timeline tool for agents.
4. Likely duplicate events become findings (ADR 0141).
5. A timeline block in documents (ADR 0141).

## Decisions

### 0. FB-057: a name once

`namesAsOf` listed a name twice for a person with lives (the person's and a life's). Each distinct name is listed once,
case ignored, with the strongest truth any copy has (true, then contested, unresolved, possibly: `NAME_TRUTH_RANK`) and that copy's reason
(`distinctNames`, `src/wiki/asof.ts`), in `wiki_as_of`, `wiki_entity` and the reader's “Also, at this date”.

### 1. Lanes and rows (`src/wiki/timeline.ts`, `src/wiki/timeline-lanes.ts`)

- **A lane** is an entity (a uid or any name it has held; a person's lives each a band, a life alone its own), a
  collection (a row per member, at most 100, the rest counted), a saved search (Browse's filters; its members as of the
  reader's date, as Browse finds them) or the whole wiki (every dated event, narrowed by type, a participant or words).
  A timeline has at most 20 lanes.
- **Rows.** An entity's lane has its life; the events it or its lives took part in, each with role and side; one row
  per field of its dated facts (one per value for a field with many values, so two offices are two rows); its
  relationships, each with its phases; and the facts that name it (`in:controlled_by`: the places a polity controls,
  `in:office`: an office's holders). A relationship phase is drawn on each participant's lane, and a relationship can
  be a lane of its own. A number field draws its values at their dates, not a bar.
- **Defaults, switchable** (the lane's Rows): a character or a life: life, events, offices, titles, residence and
  relationships; a polity: life, events, control, sovereignty and capital; an office: its holders and its dated fields;
  a relationship: its phases and participants; anything else: its life, its events and every dated field. Events are
  on for a character as for everything else: the owner's “events and dated facts” read as every lane drawing its
  events, the default list naming the dated fields. Switched rows are kept in the lane's address (`~office.0,title.1`).
- **Undated** items are listed beside the row they belong to ("Not on the timeline (no date)"), never placed. For the
  owner an undated event keeps "Add its date" there and in the List view.

### 2. Drawing: never more precise than stored

Every mark carries a `shape` that follows its date as written:

| Stored                            | Drawn                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| a day, a minute, a second         | a point (a diamond), or at close zoom the moment's own extent                            |
| a month or a year                 | the extent it falls within, outlined: visibly not a span                                 |
| approximate (± a tolerance)       | a faded bar over the tolerance, its centre marked                                        |
| bounded (between two dates)       | brackets at each bound                                                                   |
| relative (after, before, at)      | a dotted run between the events it is bound by where they are dated, linked in its panel |
| a span                            | a bar, graded across each end at that end's own precision                                |
| a death with an end (a life)      | a gap in the life's bar                                                                  |
| a start with no end               | runs to its subject's end, else the present, with an arrow; else on past the view        |
| a start “unknown (by X)”          | a faded lead-in, possibly, before X                                                      |
| an undated lifelong fact          | across the life (possibly where the life's start is unknown)                             |
| a recurring date                  | ticks where they can be told apart, else a line and its words                            |
| a number field                    | its value at its date                                                                    |
| possibly / unresolved / contested | faded with the reason / dashed and marked “?” / each claim drawn and marked “≠”          |

### 3. The scale (`src/wiki/timescale.ts`, `src/wiki/timeaxis.ts`)

Arkona's Ages differ by three orders of magnitude (AA almost two million years, 5A 931), so a linear overview would
leave 5A a hair beside AA. **The scale is piecewise linear by Age**: each Age is a band of the overview whose width is
`max(1, log10(1 + years))`, and time is linear within each band. A position's place is a continuous, strictly
increasing function of the position, so no mark is drawn at a date it is not at; the axis is labelled from the same
function, and each band says its true length ("1A · 500,000 years"). Zoomed within an Age the view is plainly linear;
across a boundary each side is linear at its own rate, and the bands say so. The server and the reader share the
module, so both place a position at the same x.

- **From the whole span to a single second** of the 30-hour day: the zoom stops at one position (a second).
- **Axis labels come from the calendar engine**: Ages, years at a step that fits, months by name, days, hours, minutes
  and seconds (`WikiCalendar.part`, `format`); the finer unit labelled on one row, the coarser (a month over its days,
  an Age over its years) below. The 30-hour day is the engine's; nothing in the reader works out a date by hand.

### 4. The as-of cursor and the address

The cursor stands at the reader's date across the axis and every lane. Choosing a point on the axis (a click; Enter
for the middle of the view) reads the wiki as of that date, at the axis's detail (a year, a day, a minute). The page's
address keeps the date (`asOf`, the reader's own), the lanes (`lane=`, repeated) and the range (`from`, `to`, as the
calendar writes them), so a shared link opens the same view. With no range given, the view opens on what the lanes
hold.

### 5. Pages

- **Timelines** (`/w/timelines`, in the reader's navigation): the saved timelines; New timeline (`/w/timeline`) adds
  lanes (any name, a collection, a search as Browse, the whole wiki), chooses a range and, for the owner, saves.
- **A saved timeline** (`/w/timelines/<slug>`): its lanes drawn; the owner saves changes to its lanes and range,
  renames or describes it, deletes it.
- **An entity's Timeline tab** is the drawn timeline; its list stays as the **List** view (`view=list`), the accessible
  alternative and where "Add its date" lives. "Open in Timelines" carries its lanes over.
- **Chronology** is the whole wiki's timeline; its list stays as the List view. `wiki:view/chronology` is unchanged.
- **Add to timeline** beside Add to collection on an entity's page.

### 6. Marks

Hovering or focusing a mark says its name, its date as written with its precision, its truth and reason, and its role
and side. Choosing one opens its panel: the event and its participants grouped by side, or the fact and its subject;
where it is told (each passage linked to its block); and for the owner the fact editor (`EditableFact`). **Dates change
only through the fact editor, never by dragging.** Marks are focusable in date order (Tab, or the arrow keys within a
lane); Enter opens, Escape closes and returns focus to the mark.

**Moving the view**: dragging pans; the wheel zooms about the pointer (sideways or with Shift it pans) over a lane or
the axis only, so the page still scrolls beside them; the keyboard pans (arrows), zooms (+, −) and shows the whole
span (0); on a phone a sideways drag pans, a pinch zooms, and a vertical swipe still scrolls the page
(`touch-action: pan-y`); buttons do each as well.

### 7. Saved timelines (migration 0025; the ADR 0124 pattern)

- `timelines` (uid `tl_…`, slug and former slugs, title, description, lanes as JSON, range as written, version,
  deleted) and `timeline_changes` (each change's whole state before and after).
- Operations `create_timeline`, `change_timeline` (the version is required: a change on an older one is refused in
  words, naming both) and `delete_timeline`; each a revision, by the owner from the reader, on Review in words,
  reverted exactly (a revert refused if the timeline changed since). Names in lanes are resolved to uids when saved; a
  lane whose entity was merged follows it, one deleted says "no longer in the wiki" and draws nothing.
- Routes: `GET /wiki/read/timeline-scale`, `timeline-view`, `timeline-mark`, `timelines`, `saved-timeline`,
  `timelines-of`; `POST /wiki/edit/timeline`, `timeline/change`, `timeline/add`, `timeline/delete` (owner, primary).

### 8. `wiki_timeline` for agents

`read` gives lanes as data (paged, 100 marks a page): each mark's uid, date as written, precision, truth and reason,
role and side; undated items under their rows; `together`, the overlaps ("Mehrana alive while Kael the Returned alive:
5A 907–5A 930"). `list` gives the saved timelines; a saved one is read by name. `save`, `change` and `delete` only with
the owner's words from the conversation (`ownerWords`, else `OWNER_WORDS_REQUIRED`), change and delete naming the
version. `wiki_guide` gains topic `timelines`; `bridge_info`'s newest are W5b.1's.

### 9. Performance

- A row with more than 300 marks in the range comes as **bins** (counts over about six pixels each, with a few names);
  the whole wiki at overview is a few hundred elements at most, never thousands. The reader draws only what is in view
  (with a margin) and asks for a window a view wider each side, so panning does not wait.
- **No charting library and no new dependency**: SVG drawn by React from the shared scale and the calendar engine.
- Budgets, at the 95th percentile on the fixture world at three times Arkona's size (`test/wiki/perf/w5b.perf.ts`),
  and in the browser (`test/e2e/timeline.spec.ts`), measured in this session:

| Operation                                                     | Budget       | Measured (p95) |
| ------------------------------------------------------------- | ------------ | -------------- |
| One lane's data                                               | under 100 ms | 1.0 ms         |
| A ten-lane timeline                                           | under 300 ms | 6.2 ms         |
| The whole wiki's lane at overview (9,000 events, 36 elements) | under 500 ms | 36.7 ms        |
| A frame of pan or zoom, the heaviest view (500 elements)      | under 16 ms  | 3.7 ms         |

## Consequences

- The owner sees lives, offices, reigns and control side by side at any scale, and keeps timelines as collections are
  kept; agents read the same lanes as data.
- Deploy: migration 0025 adds two empty tables and an index on dated values; it rewrites nothing, so there is no
  start-up pass and nothing to count. No new setting. **No re-import**; `IMPORT_VERSION` unchanged.

## Not done

- Overlapping events in one row are drawn over each other at overview; zooming separates them. They are not stacked.
- A lane cannot be reordered by dragging (remove and add it again).

## Amendment, 20 December 2026 · P-10 · Events between map dates

> “Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)”

For a place selected in the map comparison, list dated events with explicit `place` and `participant` facts.
Use the timeline's date bounds and sequence, including both chosen dates at their written precision. Read the
interval in chronological order even when the owner moves backwards. An event spanning the interval can appear.
Mark a possible overlap as possible and keep competing dates visible. Leave events without a plottable date out.

Show the participants recorded for that event at its own date, including the particular life, role and side where
given. Participation alone does not establish physical presence. A separate list shows events that name the chosen
polity as a participant and have no recorded place. Never assign a place from a participant's residence, a capital,
a mention or a drawing.
