# ADR 0090: v3 F15: chronology ages in parts (the size warning and the split job)

- Status: **Proposed** (v3 F15, 2 December 2026). It builds the owner's F15 brief (Parts A to F) as written. Every
  decision is implemented and tested against the mock LegendKeeper; nothing in this session touched a live system (no
  LegendKeeper, no bridge connector, no sandbox run). Running the real split of the Fourth Arkonan Age is the owner's:
  [the runbook](../archive/runbook-chronology-split.md). Where the brief was silent the choice is marked **chosen**.
- Why: LegendKeeper refuses a document near 1 MB (`413` over a 1 MB request body; `422 DOCUMENT_TOO_LARGE`). The Fourth
  Arkonan Age table (`pwezhnyw`) holds 742 events in 5,209 blocks, about 822,822 characters; the other ages are under
  about 225,000. Each new Fourth Age event brings it nearer the point where no edit of it can be saved at all.
- Amends: [ADR 0038](0038-calendar-engine-and-chronology-sync.md) and [ADR 0048](0048-chronology-ii.md) (an age's
  table may be several documents), [ADR 0078](0078-v3-f10-chronology-repair.md) (the repairs and the automation work per
  part; one new repair) and [ADR 0084](0084-v3-f14-chronology-prose-clean-up.md) (the prose check, the undated scan and
  the migration map read every part). F14's behaviours are kept: a table document replaced moves its records, "this
  document is gone", "This is row N's event".
- Migration `5540_chronology_splits.sql` (the split journal). Four settings, in the registry's Chronology group:
  `CHRONOLOGY_TABLE_WARN_BYTES` (400 KB), `CHRONOLOGY_TABLE_SPLIT_BYTES` (500 KB), `CHRONOLOGY_SPLIT_TARGET_BYTES`
  (300 KB) and `CHRONOLOGY_SPLIT_TARGET_ROWS` (350). No pack seed.

## Decision 1 (Part A): an age has parts

An age's table is one or more **parts**, each a document on the Universal Chronology page with its own Main row and a
contiguous range of years. The age keeps **one timeline**.

- Settings (src/chronology/settings.ts): `parts: [{ tableDocumentId, mainRowId, fromKcy, toKcy, range }]`, at least two
  when present. The first part starts with the age (`fromKcy: null`), the last is open (`toKcy: null`), each next part
  starts the year after the previous ends (no gap, no overlap), no two parts share a document or a Main row, and the
  first part is the age's own `tableDocumentId` and `mainRowId`. `range` is the words of the part's name.
- **Backward-compatible migration** (**chosen**: in code, no data migration). An age stored before F15 (no `parts`) reads
  as one part made from its own table and Main row; an unsplit age is stored back exactly as it was, with no `parts`
  field. So every stored setting, link record, mark and test fixture made before F15 keeps working unchanged.
- **Names**: a part is `<Age> - Table (<range>)`, `range` being `4A 1 to 4A 380` or `4A 381 onwards` (the table's own
  year style; "to" and "onwards", never a dash, so a range can never be read as a date range). Its Main row's Age cell is
  `<Age> (<range>)`. An unsplit age keeps its plain names.
- The lookup ("Read the chronology") recognises the parts by their names: a plain-named table beside ranged ones is the
  first part (until a split renames it last), the ranges must be contiguous with the last open, and each part's Main row
  is found by its label.

## Decision 2 (Part C): size decides, measured as LegendKeeper's limit applies

- **The measure**: the UTF-8 bytes of the document's blocks in the write shape, as a whole-document write sends them
  (`{"blocks":[…]}`; `documentBytes`, src/chronology/parts.ts). The API contract publishes no measure for
  `DOCUMENT_TOO_LARGE`; the one published limit is the 1 MB request body, and a document's whole-document write is
  exactly its blocks. Bytes, not characters: `–` and `’` count three each, as the body limit counts them. KB on the
  dashboard is 1,024 bytes.
- **Thresholds** (settings, live): past `CHRONOLOGY_TABLE_WARN_BYTES` the check reports `table_size_warning` (audit code
  `chronology_table_size_warning`, info); past `CHRONOLOGY_TABLE_SPLIT_BYTES` it reports `table_split_due`
  (`chronology_table_split_due`, warning). Each finding carries the part's document, its range, its bytes, its rows and
  the threshold it passed. The check's per-age summary carries every part's size, rows and count; the Chronology page
  shows them (the "Size" column) and the ages due to be split.
- The age summary's `bytes` is its largest part's.

## Decision 3 (Part B): every chronology path works across parts

A row belongs to the part holding its **start year** (a range row by its start, whatever its end); a year is never
split between parts.

- **Read and confirm, the check and its codes**: each part is read and checked (rows, pairing, order and count per
  part). A row in a part its start year is not in is `row_in_wrong_part` (code `chronology_row_in_wrong_part`, warning).
  Count and order findings carry their part's document.
- **The timeline tools and sync**: a new row, or a row whose date moves, goes to the part holding its start year (the
  event's `uri` names that part); a date moved across a cut moves the row between parts and changes both parts' counts.
  A delete takes the row from its own part.
- **The repairs and automation**: count and order per part; the KCY, style and link repairs find the row's part; the
  new **part fix** (`chronology_part_fix`, automation code `chronology_row_in_wrong_part`, Propose by default) moves a
  row to its part as one job: the row copied whole (its id, cells, marks and mentions kept) into the right part, then
  deleted where it was, its event's link repointed, and each part's Main count set to its rows after the move (so a row
  pasted by hand in the app, which moved no count, moves no count back). A row in two parts at once is refused
  (`ROW_IN_TWO_PARTS`), as is a table-only row.
- **After-edit, prose, undated scan, `arkona_as_of`, coverage, orphans, the migration map, the consistency check, topic
  briefs, renames, the chronology note**: every place that read "the age's table" reads every part
  (`tableDocumentIds`, `allTableDocumentIds`, `readAgeParts`).
- **F14's behaviours are kept**: a confirmation that replaces a part's document moves its link and table-only records
  to the new document; a part whose document has gone says so; "This is row N's event" names the row in its part.

## Decision 4 (Part D): the split plan is free and read-only

`GET /chronology/split-plan` (and "Plan the split" on the Chronology page) reads the part (default: the age's largest)
and its calendar, and writes nothing.

- **Its own cuts** aim for parts of at most `CHRONOLOGY_SPLIT_TARGET_ROWS` rows or the smaller of
  `CHRONOLOGY_SPLIT_TARGET_BYTES` and `CHRONOLOGY_TABLE_SPLIT_BYTES`, whichever comes first, cutting only where a year
  begins (a part that would overflow ends before the year that overflows it).
- **The owner's cuts**: each cut can be moved to any year with rows (the plan lists them with their row counts), cuts
  added or removed, and the plan worked out again. A cut outside the part, at its first year, or giving an empty part is
  refused with the reason.
- Each planned part shows its name, range, rows, first and last row, and its estimated size (the source's own other
  content counted in the first part; a later part's heading and sentence in each later one). A part past the split size
  is warned; one past 900 KB cannot be approved.
- **Rows that cannot be copied stay in the first part.** LegendKeeper echoes an `unsupported` block back only by its id
  within its own document, and never takes an inline icon in a write; a row holding either cannot be copied to another
  document without losing it. The plan lists such rows (`kept`), and no cut may move one (**chosen**: never drop
  unsupported content, so the cut moves instead).
- **The estimate**: at most so many reads and writes (the copies, each moved event's link, the Main rows, the deletes in
  chunks).
- **`planKey`** fixes the plan the owner approves: its age, source document, the document's version and the cuts. An
  approval whose table changed since (or whose cuts differ) is refused, `PLAN_CHANGED`: plan again.

## Decision 5 (Part D): the split job is journalled, verified and resumable

Approved (`POST /chronology/split`, owner only, audited `chronology.split`), the split runs in the background as one
journal entry (`chronology_splits`: its plan with every new id minted up front, its phase, its state, the documents it
made, its jobs, its error). Each phase checks what is already there before it writes, so a stop anywhere resumes with
nothing lost and nothing doubled.

1. **create**: each new part's document (adopted by name when a create's answer was lost; two of the same name stop
   the split).
2. **fill**: each new part's blocks, one whole-document write with If-Match from the read just before: the age's heading
   (the source's own heading words), **one sentence** naming its range and pointing (a mention) to the first part
   ("This part of the Fourth Arkonan Age table holds the events from 4A 381 onwards. The age's introduction, its Source
   Boundaries and its Unresolved Material are in …"), and a table of the source's header and its rows (same ids, cells,
   marks and mentions). Skipped when the part already holds exactly that.
3. **verify**: each new part read back: every planned row present once, no extra.
4. **links**: the events paired with moved rows repointed to their new part (`updateEvent`, 50 a job), then the link and
   table-only records moved to the new documents.
5. **main**: a Main row per new part after the source's (its label, count and table mention, the age's one timeline),
   then the source's own label and count. If-Match chained from the read just before.
6. **settings**: the age's parts stored (the source replaced by the split's parts; audited `project.set_chronology`).
7. **remove**: only now are the moved rows deleted from the source, in chunks, If-Match chained; a copy edited in the
   meantime is written to its part first.
8. **rename**: the source renamed to its range; a later part split again has its sentence rewritten to its new range.

- **Never without If-Match** on a versioned write; **never dropping** an `unsupported` block (the source's own blocks
  are never rewritten whole: rows are deleted block by block, so its introduction, Source Boundaries and Unresolved
  Material, inline icons and unsupported blocks stay exactly as they are).
- **The first part keeps everything that is not a row**: the introduction, Source Boundaries and Unresolved Material.
- **While a split is running or stopped**, its age waits: the automation and the check leave it alone (the age summary
  says `splitInProgress`), the repairs refuse, and the timeline tools refuse `CHRONOLOGY_SPLITTING`. Other ages carry on.
- **Stopped** (a failed write, a stop of the bridge: a split left `running` at start is marked stopped), it shows on the
  Chronology page with its phase and error: **Resume** runs it again from its phase; **Cancel** is offered only before
  the links phase (nothing outside its new documents has changed: the new documents are left for the owner to delete).
- **Any part can be split again**, the open last part included: its own range is divided and the age's other parts are
  untouched; a new later part's sentence points to the age's first part.

## Decision 6: costs

The plan's estimate (requests, at most): reads `1 + 2n + 6 + ⌈rows / 50⌉`, writes `3n + 3 + moved + paired`, for `n` new
parts, `moved` rows leaving the source and `paired` of them with an event. Tested against the mock: the 9-row fixture
age into three parts, 12 reads and 16 writes. For the Fourth Arkonan Age (742 rows, about 1.1 KB a row by its measured
size) the plan's own cuts fall by size first, near 277 rows a part, so about 465 rows move: about 26 reads and about
940 writes, almost all of them one link per moved event (50 to a job) and one delete per moved row (in chunks). That is
**an estimate from the measured row size, not a measurement**: the plan shows the real figure before the owner
approves, and the governor paces the jobs as any other.

## Amendment 1 (v3 F15.1, 3 December 2026): Main link labels and the tab order of the parts

Two things the first split left rough, both tested against the mock LegendKeeper only (no live system was touched).

**1. The Main table's links are labelled with their documents' names.** A Main row's table link and timeline link are
mentions. A mention shows its `text` label, else the read-only `name`, which is the **page's** name: that is why older
rows read `[BSRC] Universal Chronology - Chronology` twice. Every Main row the bridge writes now sets `text` to the
linked document's name (`Fourth Arkonan Age - Table (4A 101 to 4A 423)`, `Fourth Arkonan Age - Timeline`), the mention's
target untouched: the split (the source's row too, which it renames), a re-split, the confirm, every count update (the
timeline tools, the count fix) and the wrong-part fix. The label edit is one `updateBlock` of the link cell's paragraph
with the If-Match chained from the in-lock read, and the in-lock check refuses the job (nothing written) if the cell is
no longer that paragraph, its mention no longer that document, or its label no longer the one read.

- **Repair.** `chronology_main_link_label` (info; automation Propose by default, Apply allowed): "Main link label not the
  document's name", one finding per age with each row, cell and the label it would take. "Propose a fix" or "Apply fix"
  (`chronology_label_fix`, one job) relabels that age's rows and nothing else: no target, count or Age cell changes.
  A link whose mention names no document of this page, or whose cell holds more than one paragraph, is left alone.
- **Cost.** Each plan and each check reads the page's documents once more (`getResource`) to learn the names; the check's
  cost is `3 + 2 * ages` reads rather than `2 + 2 * ages`. A count update's job adds one write per link to relabel, and
  none once the labels are right.

**2. Tab order.** A document's place in the page's tabs is its `rank`. **Contract finding:** the API contract
(`DocumentUpdateParams.rank`) accepts a document's `rank` on `updateDocument`; there is no `after` or `before`, and
`createDocument` appends at the end. The contract describes the rank's semantics only for resources (a fractional index
compared as a plain string). The bridge treats a document's rank the same way, as its tree already does; this is relied
upon, not proven against the live API, so the first live reorder should be looked at by the owner before it is trusted.
A rank is worked out between the real neighbours with the existing fractional-index helper.

- **The split** now places each new part directly after the part it came from, in range order (a re-split of a middle
  part puts its new parts between it and the next). A part made out of order is not a failure: the placement is one
  `updateDocument` per part after the create phase, recorded as `progress.placement`; if no rank can be worked out
  between the neighbours (`RANK_UNUSABLE`) the split still finishes and says so.
- **Repair.** `chronology_parts_out_of_order` (info; automation Propose by default, Apply allowed): the age's parts are not
  in range order directly after the first part. "Propose a fix" or "Apply fix" (`chronology_tab_fix`, one job) writes a
  rank for each part **not already in place** and moves no other document. Where no rank can be placed it refuses with
  `RANK_UNUSABLE` and writes nothing. An age never split has one part and is never touched.
- A document's metadata is not versioned, so no If-Match applies to a rank write; the job's in-lock check compares the
  page's order (the registered `chronology.documentRanks` check) and the read-back after the writes.

Side fix found while testing: the count fix of one part of a split age compared the Main row's Age cell with the bare age
name and so always conflicted; it now compares the Age cell as read.

## Appendix: the governance paragraph for Source Formatting (draft; not written to LegendKeeper)

> **Chronology tables in parts.** An age's table may be split into parts when it grows near LegendKeeper's document
> limit. Each part is a document on the Universal Chronology page named `<Age> - Table (<first year> to <last year>)`,
> the last `<Age> - Table (<first year> onwards)`, with its own row on the Main table (`<Age> (<range>)`, its own event
> count and table link); every part links to the age's single timeline. A row belongs to the part holding its start year,
> a range row included; a year is never split between parts. The age's introduction, Source Boundaries and Unresolved
> Material stay on its first part; each later part opens with the age's heading and one sentence naming its range and
> pointing to the first part. Parts are made only by the bridge's split (planned, reviewed and approved by the owner on
> the Chronology page), never by hand, and any part, the last included, may be split again the same way.
