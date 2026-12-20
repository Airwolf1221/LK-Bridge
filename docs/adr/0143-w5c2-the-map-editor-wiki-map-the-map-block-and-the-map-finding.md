# ADR 0143 — W5c.2: the owner's map editor, `wiki_map`, the `map` block and the `map` finding

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record's topic 7
(maps, [W-wiki](../design/W-wiki.md)). Builds on W5c.1's maps ([ADR 0142](0142-w5c1-maps.md)): the model, the six
operations, the periods, the tiles and the viewer. Uses the revisions of
[ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md), the document model and Markdown of the wiki's editor,
and the findings of the checks.

## Context

W5c.1 brought LegendKeeper's maps into the wiki and showed them; nothing could yet draw on them, agents could not read
them, documents could not show them, and nothing said where a map and the facts disagree. The owner's decisions of 17
December 2026 stand as ADR 0142 records them:

1. A political tab's regions are **certain at the tab's moment and "possibly" until the next tab's** (after the last,
   until the present). A polity's own dated control or sovereignty facts take precedence.
2. **The owner draws.** Agents link, date, set meaning and fix names; they never move, reshape, restyle or delete
   geometry.
3. All the extras are wanted.

And the correction of the same day: a political tab with an image of its own showing the same area is a **painted
political image** of its map, valid from its moment until the next; only a tab of another area is a map of its own.
So the viewer chooses its base image by the date (W5c.1), and the editor here adds a painted political image, with its
period, to a map that exists.

## Decisions

### 1. The owner's editor

`ui/src/reader/map-editor.tsx`, in the viewer's chunk, at the map's own address with `edit=1` ("Edit the map" on the
map's toolbar; only where the wiki is writable). The server side is `src/wiki/maps/editor.ts`.

- **Drawing.** Tools: Select, Pin, Label, Path, Region. A pin or a label goes where the map is clicked; a path or a
  region takes the points clicked, then Finish (or Enter; Escape abandons it). With Select, a feature is chosen (on the
  map or from the features in view), and **the chosen feature, dragged, moves** by the drag in the base image's
  pixels; pressing anything else pans as before, so a slip never moves a feature.
- **Changing.** The chosen feature's panel holds its name, its link (the entity picker), for a region its meaning
  (geography, control, sovereignty, claim), its period (from, until, and "certain only at its start", decision 1's
  `at_start`), its group, its colour (a pin's icon colour, else its colour), whether it is hidden from readers, and
  Delete. Dates are written as the owner writes them and read by the calendar on the server; the page works none out.
- **Hidden features** are sent to the editor only (`GET /wiki/read/map?hidden=1`, marked `hidden: true`) and drawn
  faded; readers still never get them.
- **One save, one revision.** The changes are kept in the page as drafts (drawn in place of the server's features; a
  page left with drafts asks first) until **Save** sends them (`POST /api/admin/wiki/edit/map/save`, at most 2,000
  changes: add, change with only the fields that differ, delete, and the map's place) as **one owner revision**, on
  Review with Revert, reverted exactly by W5c.1's operations. Each change names the version the page read; **an older
  version is refused** (`CONFLICT`). Then the page says so, reads the map again and carries the drafts over what is
  there now: a change keeps only the fields the owner changed, over whatever an agent changed meanwhile (a link, a
  date, a name), and a feature gone is dropped. Saving again keeps both.
- **New moment** (`POST …/map/moment {map, from, at}`) copies the political layer of one moment (the regions meaning
  control, sovereignty or claim whose start is that moment) to a new date: the copies start then, certain then and
  "possibly" until the next moment (`at_start`), and end at the next moment after it, if any; the features of the
  moment before that ran past the new date now end at it. An existing moment, or a moment with no political layer, is
  refused. One owner revision; the owner then redraws what changed.
- **A painted political image** (`POST …/map/painted {map, version, image, name, start, end?}`): an image the Gallery
  holds, of the same area, shown in place of the base image during its period: certain at its start, "possibly" until
  its end, which is by default the map's next moment after its start (decision 1); `null` leaves it open. One owner
  revision; its tiles are cut in the background.
- **A new map** (the Maps page, "New map…"; `POST …/map/new {name, image, place?}`): a map entity (made distinct, never
  merged with a namesake) and its map, of an image the Gallery holds or one uploaded there from the form (through the
  Gallery's own import, streamed, never read into the page). One owner revision. The page then opens it in the editor,
  where its scale is set (W5c.1's scale section).
- **The tiles' progress** (`GET /wiki/read/map-tiles?ref=`): each image of the map, base and painted, with its state:
  waiting (and how many images are ahead), being cut (tiles written so far, counted from the tiler's temporary
  directory, and for how long), ready (tiles and seconds) or failed (why). The map page asks every two seconds while an
  image waits or is being cut, and reads the map again when they are ready.
- **No new setting.** A very large image is held by the existing limits (`UPLOAD_MAX_BYTES`, `IMAGE_MAX_PIXELS`); the
  form says where to raise them.

### 2. `wiki_map`, maps for agents

`src/mcp/tools/wiki-map.ts` (over `src/wiki/maps/agent.ts`), access write, **cost none** (the wiki only). Every read is
as of a date (`asOf`, default the reader's), with each feature's truth as the viewer shows it.

- **read:** a map's summary (its place, image, scale, speeds, moments, painted images, counts) and its features, 100 at
  a time (pins, then labels, paths, regions), by type or group; no geometry.
- **where:** the maps showing an entity, and its features on each.
- **at:** what lies at a point (pixels of the base image) or an entity's pin: the regions containing it and the five
  nearest pins, with how far.
- **held:** a polity's regions (control, sovereignty, claim) and the places pinned inside them.
- **distance:** straight between two points or pins, or along a path; with a scale, the distance in the map's unit and
  the travel time at each of the owner's speeds in the world's days and hours; without one, pixels and a note saying so.
- **link** (a feature's entity, `null` unlinks), **date** (its start, end, certainty and meaning), **rename** (its name):
  each a `change_feature`, one revision on Review with Revert, by the agent; the version given, or the one read, is
  checked.
- **Decision 2:** the tool has no argument for geometry, style, group, hiding, adding or deleting (its input is strict,
  so one is refused as unknown), and the revision refuses them from an agent all the same (`OWNER_ONLY`, ADR 0142).
- `wiki_guide` topic **maps** (1,230 characters) says what maps are, how to read them, what an agent may change, and
  what to do with a map finding; the overview lists it. `bridge_info`'s newest stage is **W5c.2**: `wiki_map`, and
  `wiki_edit`'s map block, `wiki_findings`'s kind `map` and the guide's topic `maps` as options of earlier tools.

### 3. The `map` block in documents

A document block `{type: 'map', map, caption?, date?, centre?, zoom?, layers?}` (`src/wiki/content.ts`): the map's
entity uid; a caption; the date it is shown at, as written (at most 100 characters); the centre in the base image's
pixels; the zoom (1 shows the whole map); the layers shown, by name.

- **Markdown:** the form W5b.2 settled for the timeline block ([ADR 0141](0141-w5b2-the-timeline-block-and-likely-duplicate-events.md)), not a
  second syntax: on a line of its own, `::map` and a JSON object,
  `::map {"map": "e_…", "caption": "…", "date": "4A 400", "centre": [1200, 800], "zoom": 2, "layers": ["Political"]}`,
  all but `map` optional, documented in `wiki_guide` topics markdown and maps. It goes through the same line parser as
  `::timeline` (`src/wiki/mdparse.ts`, one pattern for both kinds), and a paragraph that begins with `::` is escaped
  (`\::`) when written, as it already was for timelines. Round trips are lossless; the JSON's keys are written in a
  fixed order.
- **Checked when written:** the uid must be a live map of this wiki (else `INVALID`, "… is not a map of this wiki"),
  the date must read in the calendar (else `INVALID`, with the calendar's reason), and the view's keys are those above.
- **Shown read-only:** the map's smallest tile once the tiles are cut (its name until then), the caption, and **"Open
  map"**, opening the viewer at the block's date, centre, zoom and layers ("· The Salahad as of 4A 400"). A map deleted
  since shows **"This map is no longer in the wiki."**; the document is not changed.
- **The owner inserts one** from the document editor's Map button (a map from the list, a caption, a date), or writes
  the Markdown. Agents write it through `wiki_edit` like any block.
- **No stored document changes:** the block is new; nothing already stored is rewritten.

### 4. The `map` finding

`src/wiki/maps/findings.ts`. Facts are canon; the map shows them (topic 7). A feature is judged **at its own moment**
(its start: a political tab's date), never at the reader's date, and **only against facts certain then**:

- **a. A political region of a polity that did not exist then:** a region of control, sovereignty or a claim, linked to
  an entity whose life (its founding and dissolution, as the life-span check reads them) is certainly over, or not yet
  begun, at the region's start.
- **b. A place's pin inside a polity's control region when the place's own facts name another:** at the region's
  start, the place's `controlled_by` or `sovereign` facts certainly hold, naming other polities and not the region's.
  Raised on the pin, once per region.
- **c. A control region when the polity's own facts give that control to another:** at the region's start, the
  polity's own `controlled_by` fact certainly holds, naming another: it was itself under that one's effective control,
  so its region is drawn as control the facts say was another's. (The brief's case c, read as the polity's own
  control facts, the only facts a polity has about who controlled it; a sovereignty fact of the polity's names its
  overlord, which does not deny its control, and is not a finding.)

**Only dated facts count.** Without the undated context the as-of reading treats an undated fact as holding at every
date, which would make every imported, undated `controlled_by` disagree with every moment; so a fact counts only when
it has a start or an end date of its own. Hidden and deleted features are not checked (their open findings resolve).
The finding is on the feature (`item_kind` `feature`) and shown on its linked entity; its key (`map:a:<feature>`,
`map:b:<pin>:<region>`, `map:c:<feature>`) is stable, so one dismissed is never raised again.

- **Raised live:** every revision touching a map's features, or a fact of a place or polity a map shows, checks the
  features concerned at apply, with the other live checks; findings no longer found resolve.
- **Raised once for the maps already held:** the once-only pass **`w5c2-map-findings`**, after W5c.1's map import,
  logged as `wiki: map findings raised (W5c.2)` with `{wikis, features, raised, cases: {a, b, c}, ms}` and kept in
  `wiki_upgrades`.
- **Calibrated on the fixture:** the imported fixture map world raises **none** (its regions agree with its facts, and
  its control facts are undated); each case is raised by a test that dates a fact against a drawn region, and resolves
  when the region or the fact is put right.
- **Predicted for Arkona:** few, likely none to a handful. Arkona's control and sovereignty facts came from the import
  almost all undated, so b and c can hardly fire; a, the one most likely, needs a polity whose founding or dissolution
  is dated and falls the wrong side of a political tab's moment. The deploy log's line gives the real count; this
  session never reads the live wiki.
- **What agents do** (`wiki_guide` topic maps): fix a plainly wrong link, period or meaning with `wiki_map`; otherwise
  ask the owner (`wiki_ask`). Never change facts to match the map; never move geometry.

### 5. Stored data

- **Migration 0031** rebuilds `findings` to admit the kind `map` and the item kind `feature`, carrying every finding
  forward as it is (W5c's reserved range). It is written from W5b.2's migration 0026, the table's latest definition:
  every kind 0026 lists (`same_event` included) plus `map`, the same columns, every index (`findings_state_id`
  included), and `PRAGMA defer_foreign_keys = ON` as 0026 has it, so `same_event_distinct`'s references to
  `findings (id)` survive the rebuild. A first draft, written against the table before 0026, lacked `same_event`: on a
  wiki holding such a finding its copy would have failed the check and stopped the bridge at start-up.
- **A guard against that:** `test/wiki/findings-every-kind.test.ts` stores, on a fully migrated database, one finding
  of every kind and item kind the code knows (`FINDING_KINDS`, `FINDING_ITEM_KINDS`), with their revisions and a
  `same_event_distinct` row, so a later rebuild that drops a kind fails CI.
- **Pass `w5c2-map-findings`** as above. Nothing else is written at start: no re-import, no change to `IMPORT_VERSION`,
  no new setting.

**Defaults recorded** (from the brief, as ADR 0142 records them): the geography tab is undated and means containment;
LegendKeeper labels are features; folders become named groups; hidden features stay hidden but are kept; deriving
facts from maps is not in this brief.

### 6. Dated thematic tabs in the import

The owner's Source Formatting guide names a thematic tab "for its theme, with a date when it depicts one moment" (a
Civilisation Band map, say). W5c.1's import left every thematic tab undated; it runs once, at the deploy that brings
W5c.1 and W5c.2 together, so it is changed before it ever runs (`src/wiki/maps/lk-import.ts`, `tabKindOf`):

- **The date** is read from the name as a political tab's is, by the calendar engine: from `<theme> - <date>` (a
  spaced hyphen, a dash or a colon; the longest text after one that reads whole), or else from a date at the end of the
  name (`Civilisation Band 4A 350`: the longest run of its last words that reads, leaving a theme before it). A bare
  number at the end is part of the theme (`Trade Routes 2`), and a date the calendar cannot place (`Unknown`) is no
  moment.
- **The period**, as decision 1 has it: the tab's features are certain at its moment and "possibly" until the next tab
  **of the same theme** (its theme's words, case and spacing aside), or after the last until the present. Political
  tabs and each theme are separate chains: a political moment does not end a theme's tab, nor one theme another's.
- **No date read:** the tab stays undated, as before. A theme is not a question: nothing is asked of the owner.
- **The report** counts them (`tabs.thematicDated`) and lists each (`datedThemes`: "map › tab: theme “…”, from <date>
  until <date | the present>"), in the log line `wiki: LegendKeeper maps imported (W5c.1)` and in `wiki_upgrades`.
- **Fixture case** (`importedMapWorld({ themes: true })`, `test/wiki/maps/import-themes.test.ts`): one theme dated
  twice (`Civilisation Band - 4A 250`, `Civilisation Band 4A 350`), another once (`Trade Routes: 4A 320`), and two
  left undated (`Trade Routes 2`, `Harvests - The Long Night`).

## Consequences

- The owner draws and keeps maps in the wiki; agents read maps by date and put right what a map says about the world,
  never what it draws. Each change of either is a revision with Revert.
- A document can show a map at a moment and open it there.
- Where a map and the dated facts disagree, a finding says so, on the entity, for the owner or an agent to settle; the
  facts are never changed to match.

## Not in this stage

Deriving facts from maps. Editing a polygon's individual points (a region is redrawn, or moved whole). Undo inside the
editor beyond Discard (Revert on Review undoes a save).

## Amendment, 20 December 2026 · P-10 · Comparison and ownership

> “Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)”

The comparison in [ADR 0142](0142-w5c1-maps.md) is a reader view. A pin lives only while comparing that map.
The reader uses `GET /wiki/read/map-comparison` for the places and `GET /wiki/read/map-events` when a list of
events opens. Neither read creates a moment, moves a feature or changes facts. The owner still draws every border.
Physical containment, polygon overlap and painted area supply no evidence of control, sovereignty or a claim.
The editor, the map finding and the permissions of `wiki_map` stay as they are.
