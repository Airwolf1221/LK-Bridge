# The chronology: dates, qualified dates, pairing and repairs

> **Archived.** This page describes a feature withdrawn in W7a ([ADR 0145](../adr/0145-w7a-retiring-the-legendkeeper-era-code.md)); it is kept as history. What the bridge is now: [now.md](../now.md).

The Universal Chronology has, for each age, a **table** (`Historical Event | Date | KCY`, in calendar order), a
**timeline** (one lane, "Historical Events") and a **count** on its Main table. **The table is the authority**; the
timeline is a view of it, and the Main count is the table's row count. The decisions are in
[ADR 0038](../adr/0038-calendar-engine-and-chronology-sync.md) (the engine and the timeline tools),
[ADR 0039](../adr/0039-date-styles-timeline-repair-and-etag-versions.md) (two date styles, `sync_timeline_event`) and
[ADR 0048](../adr/0048-chronology-ii.md) (qualified dates, pairing, table-only rows, events without a row; its F2.1
amendments: ties, links by choice, `create_new`, more forms) and
[ADR 0051](../adr/0051-v3-f3c-major-revisions-same-day-ties-and-image-restore.md) (same-day pairing without guessing; Last
Major Revision only for a row's date or description). The tools are in
[tools.md](../tools.md), the dashboard's Chronology page in [dashboard.md](../dashboard.md#chronology-v2-d1).

## Plain dates

The owner's forms, made from the calendar's own templates (for the Kumikan calendar, day `MMMM D^, E YYYY`, month
`MMMM E YYYY`, year `E YYYY`). A plain date is what the timeline tools write, and the only kind that orders a table.

| Form              | Example                                       | Stored on the timeline as |
| ----------------- | --------------------------------------------- | ------------------------- |
| a day             | `Kumikas 1st, 1A 159`                         | a day (`detail` 3)        |
| a year            | `4A 881`                                      | a year (`detail` 1)       |
| an unknown day    | `Unknown, 4A 101`                             | a year (`detail` 1)       |
| a month           | `Zahras 4A 367`                               | a month (`detail` 2)      |
| a range           | `Kumikas 19th, 4A 100 - Meshaph 10th, 4A 102` | a range of days           |
| days of one month | `Jehet 11th - 18th, 4A 424`                   | a range of days           |
| across months     | `Isar 20th - Pahan 31st, 4A 32`               | a range of days           |
| months            | `Kumikas - Azaakh, 4A 180`                    | a range of months         |
| months, in full   | `Zahras 4A 367 - Attina 4A 367`               | a range of months         |
| years             | `4A 881 - 4A 900`                             | a range of years          |

Matching ignores case, an ordinal suffix or none, extra spaces and the kind of dash, and reads a year with or without
thousands commas (the tables write `AA 1,988,119`, LegendKeeper `AA 1988119`). `Unknown` alone is refused.

## Qualified dates (v2 E6)

Some rows give their date with its declared precision. They are the owner's on purpose, never errors, and **the table is
never rewritten**: the bridge reads such a cell by its **anchor**, the calendar date it is pinned to, and keeps
everything else as the **qualifier**, verbatim. The reading is used to pair the row with its timeline event, to make
that event, and to check the row's KCY. It is not used to order the table: the owner places qualified rows.

A reading must be **certain**. Anything else stays unreadable, and the check says why.

### The forms read (examples from Arkona's tables)

| Cell                                                                                       | Read as                                                    |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `c. 4A 563; exact date unresolved`                                                         | year 4A 563, approximate                                   |
| `c. 4A 564-565; exact date unresolved`                                                     | years 4A 564 – 4A 565, approximate                         |
| `4A 565; exact date unresolved`                                                            | year 4A 565                                                |
| `Late 4A 565; exact date unresolved`                                                       | year 4A 565 ("Late" kept as qualifier, not a month)        |
| `Third week of Isar, 4A 566; exact day unresolved`                                         | month Isar 4A 566 (the week is qualifier)                  |
| `Isar-Selaphos, 4A 566; exact sessions undated`                                            | months Isar – Selaphos 4A 566                              |
| `Approximately House Year 8 (c. 4A 578); exact dates unresolved`                           | year 4A 578, approximate (the bracketed era date wins)     |
| `Approximately House Years 19-30 (c. 4A 589-600); …`                                       | years 4A 589 – 4A 600, approximate                         |
| `After Pardis-an placement and before Selyros 40th, 4A 605; …`                             | before Selyros 40th, 4A 605 (an open start)                |
| `After Selaphos 35th, 4A 617 and before Surion 10th, 4A 618; …`                            | range Selaphos 35th, 4A 617 – Surion 10th, 4A 618          |
| `After Isar 6th and before Zarzakh 29th, 4A 610; …`                                        | range Isar 6th – Zarzakh 29th, 4A 610 (the year is shared) |
| `Between Isar 30th and Azah 27th, 4A 607; …`                                               | range Isar 30th – Azah 27th, 4A 607                        |
| `From Surion 30th, 4A 618 to Isar 3rd, 4A 619; …`                                          | range                                                      |
| `Isar 3rd, 4A 619 to Selaphos 1st, 4A 620`                                                 | range                                                      |
| `Isar 3rd, 4A 619 through the final personal debrief Camue 8th, 4A 624; …`                 | range Isar 3rd, 4A 619 – Camue 8th, 4A 624                 |
| `Isar 13th, 4A 607; Divan post follows`                                                    | day Isar 13th, 4A 607                                      |
| `Isar 30th, 4A 607 (start of first MSO investigator period)`                               | day Isar 30th, 4A 607                                      |
| `Kumikas 25th, 4A 630; first coronation proceeding, approximately four hours`              | day Kumikas 25th, 4A 630 (not approximate: after the `;`)  |
| `Camue 10th, 4A 624 departure; Sarayi Halid arrival … afterwards, precise day unassigned`  | day Camue 10th, 4A 624                                     |
| `Less than two days after Isar 6th, 4A 610; exact trial day unresolved`                    | after Isar 6th, 4A 610 (an open end)                       |
| `From Kumikas 25th, 4A 630 through the subsequent reign; no exact peace-onset date or end` | from Kumikas 25th, 4A 630 (an open end)                    |
| `By 4A 623; exact comparison date recorded separately`                                     | by 4A 623 (an open start)                                  |
| `Days following Isar 19th, 4A 613; exact date unresolved`                                  | after Isar 19th, 4A 613 (an open end)                      |
| `After Zahras 15th, 4A 220, before Camue 33rd, 4A 325; precise date unresolved`            | range Zahras 15th, 4A 220 – Camue 33rd, 4A 325             |
| `In 4A 645; exact month and day unassigned`                                                | year 4A 645                                                |

**More forms (v3 F2.1, the owner, 16 November 2026).** Each is read only when it is unambiguous; anything else stays
unread with its reason.

| Cell                                                        | Read as                                                                       |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `On or after Selaphos 9th, 4A 643` (Arkona row 443)         | from Selaphos 9th, 4A 643 (an open end), as `After X`                         |
| `On or before Selaphos 9th, 4A 643`                         | up to and including Selaphos 9th, 4A 643 (an open start), as `Before X`       |
| `Before or during the third week of Isar, 4A 566` (row 288) | an open start ending at the end of Isar 4A 566 (the event: the month)         |
| `During or after Isar 4A 566`                               | an open end from the start of Isar 4A 566                                     |
| `4A 614-617`, `Across 4A 614-617; …` (row 340)              | years 4A 614 – 4A 617 ("Across" is a qualifier like "From")                   |
| `Early 4A 621`, `Mid 4A 621`, `Late 4A 565; …`              | the year, approximate (a year event; its name tail carries the cell as usual) |
| `Late 4A 621 onward` (row 358)                              | an open end from 4A 621, approximate                                          |
| `Camue 1st, 5A 1 (4A 950)`                                  | day Camue 1st, 5A 1 (the gloss names the same instant, so it is qualifier)    |
| `Camue 4A 624 - Kumikas 25th, 4A 630`, `… to …`             | each end at its own precision; the event takes the coarser (month) detail     |

`4A 614-617` needs the second part to be a bare number greater than the first, in the same era. A bracketed gloss in
another era is ignored for the anchor only when both read to the same instant (a year: the same KCY; a month or day: the
same minutes); otherwise the row stays unread, as before.

### The rules, in order

1. The text before the first `;` (or the whole cell) is the date part; the rest is qualifier.
2. `c.`, `ca.`, `circa`, `approx.`, `approximately`, `about` or `around` at the start of the date part mean approximate.
3. A bracketed date (`(c. 4A 578)`, `(c. 4A 589-600)`) wins over an in-world phrase such as "House Year 8". A trailing
   bracket with no date is qualifier.
4. `After X and before Y`, `After X, before Y`, `Between X and Y`, `From X to Y`, `X to Y` and `X through … Y` are
   ranges with bounds. A year after the second end applies to both ends. Both ends have the same precision.
5. `After X`, `Following X`, `Since X`, `From X`, `On or after X`, `X onward`, `Shortly after X`, `Less than two days
after X`, `Days following X` give an **open end**; `Before Y`, `By Y`, `Prior to Y`, `No later than Y`, `On or before
Y` an **open start**. `Before or during X` is an open start ending at the end of X; `During or after X` an open end
   from its start. A side that is not a date (`After Pardis-an placement and before …`) is open.
6. `Late`, `Early`, `Mid`, `Third week of`, `First half of`, `End of` and the like qualify a year or a month. They never
   invent a month or a day; on a day they are refused. `Early`, `Mid` and `Late` make a year approximate.
7. `In X`, `During X` and `Across X` read X; words after a full date are qualifier when they hold no other date.
8. A range whose ends differ in precision is read with each end at its own; its event takes the coarser detail. A
   bracketed gloss in another era that names the same instant is qualifier.

### Left unread, and why

| Cell                                                                       | Why                                                         |
| -------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `Approximately nine months after Isar 1st, 4A 623; precise day unassigned` | a relative offset (an amount of time after a date)          |
| `Two days before Isar 3rd, 4A 619`, `Some months after the coronation`     | relative offsets                                            |
| `Isar 3rd or 4th, 4A 629`                                                  | two possible days                                           |
| `Late Kumikas 2nd, 4A 631`                                                 | "Late" qualifies a year or a month, not a day               |
| `After the Isar accords and before Selaphos 9th, 4A 632`                   | "Isar" is a month of the calendar: the bound is not certain |
| `Isar 4A 566 to Isar 3rd, 4A 566`                                          | a range that ends in the month it begins                    |
| `Camue 1st, 5A 1 (4A 949)`                                                 | the gloss names another instant                             |
| `After the Altun Sahra War in 4A 633`                                      | an event used as a date                                     |
| `Spring of 4A 633`, `Shortly before the second coronation`                 | no date of the calendar the reader can place                |

Of the owner's 26 examples, 25 are read and 1 (the relative offset) stays unread. (`From Isar 4A 566 to Selaphos 3rd,
4A 566`, left unread in v2 E6 as a month to a day, is read since v3 F2.1 with each end at its own precision.) The reader
never works out a relative offset (`nine months after …`) or an event used as a date.

### The KCY of a qualified row

Where a KCY is computable (a day, a month, a year or a range; not an open bound), the cell's value is checked against
the anchor's. Its words are text, not errors: `1,250,870 (approximate)`, `1,250,926 - 1,250,931`, `1,250,872 (year
only)` and `1,250,937 onward` are read for their numbers, and `Unassigned - approximate date` is fine.

**A range inside one KCY** (v3 F2.1, the owner, 16 November 2026: `Kumikas 17th - 24th, 4A 611`). The confirmed style is
now the single value, `1,250,918` (the default for a project that has not confirmed its style). `1,250,918 - 1,250,918`
is accepted too. Neither is reported as "written differently"; another value is still a wrong KCY.

## The timeline event of a qualified row

`sync_timeline_event` (and the dashboard's "Apply fix", named "Propose a fix" before v3 F12) makes it from the anchor:

| Reading       | Event                                              |
| ------------- | -------------------------------------------------- |
| a year        | a year (`detail` 1)                                |
| a month       | a month (`detail` 2)                               |
| a day         | a day (`detail` 3)                                 |
| a range       | from its start to its end, at its precision        |
| an open start | one point at the known bound (`By 4A 623`: 4A 623) |
| an open end   | one point at the known bound (`After X`: X)        |

LegendKeeper's events have no text but their name (`detail` is the precision, a number). So a qualified row's event is
named with the row's opening words, as every event is, then `–` and the row's Date cell as written: `The Menkhet
charter is sealed – c. 4A 563; exact date unresolved`. The timeline then shows the owner's own wording, "after" or
"before" for an open bound, and `c.` or `Approximately` for an approximate date. Plain rows' events are named as before.

**The tail follows the row** (v3 F2, [ADR 0049](../adr/0049-v3-f2-last-major-revision-default-project-and-staging.md)
decision 1). The link between a row and its event records the tail the bridge wrote. When the owner later edits the Date
cell, the next sync or "Apply fix" that changes the event's date also rewrites the tail (after the name's **last**
`–`) to the cell, in the same change (`name: "… – c. 4A 563; exact date unresolved" → "… – Isar 3rd, 4A 563; exact
day disputed"`); a row that has become plain drops the tail and its `–`. If only the wording changed (the date did not),
the check reports **name drift** on the row, fixed by a name-only update. The opening words are never touched, and an
unlinked event, an event the owner renamed, or a `–` written by anyone else is never treated as the bridge's tail.

## Pairing a row and an event

The check, the repair and the timeline tools pair them the same way: the bridge's own links; the same date with the
event's name the row's description (or its start cut short); the same date alone, one to one. A row and an event that
disagree about the date are then scored: the same start and end (two ranges) first, then the same start with a
compatible shape, then the name, then the same start alone. A candidate is taken only when it is the single best on
both sides. **A row with one date never takes a range event while a range row starts at the same minute** (and the
reverse): in the Fourth Age the Divan Heirage event is the Heirage row's, and the Viziers' vote is offered its own.
Every pair says how it was made (shown on the Chronology page).

### Ties (v3 F2.1)

The owner's Arkona run of 16 November 2026 found rows refused because several rows and one event shared a day. The
pairing now settles every tie it safely can, and the owner settles the rest on the dashboard:

- **A plain row beats a qualified anchor.** An event whose date and shape exactly equal a plain row's date is that row's
  before any qualified row anchored on the same day (`Before Selyros 40th, 4A 605; …`); the pair says **plain row
  preferred over qualified anchor**. The qualified rows are then rows without an event, each offered a new event of its
  own (named with its Date-cell tail), as the Viziers' vote is in the Divan Heirage case. This applies when the plain
  rows of that day are exactly as many as its events.
- **Two plain rows and one event on a day**: the event's name decides, if it names exactly one of them; otherwise it
  stays a tie. A cut-short name that names both decides nothing.
- **Ranges that start the same day** (the Divan Heirage against the other ranges starting on Isar 3rd, 4A 619): the one
  whose end falls in the same year as the event's end wins (**the same start and final year**).
- **A caller's choice is remembered.** `sync_timeline_event` with `event_id` on an event that already agrees records the
  row–event link (`pairedBy: "chosen by the caller"`) and answers `linked`. It is a bridge-side record with no
  LegendKeeper write, audited as a chronology change: at scope `write` it is direct, on the owner's Review page, whose
  Revert takes the link off (ADR 0081 amendment 1, decision 3); at scope `propose` it is a proposal (summary
  `link row … to event …`). Until that amendment it was a proposal at every scope, because a direct link was never on
  the Review page (CR-2026-11-R2, R2-08; ADR 0057 decision 3). The check honours stored links first, as it does the links the bridge makes, so a
  later tie on that day no longer touches the pair.
- **None of these: make a new event.** `create_new: true` (never with `event_id`) creates the row's event even though
  candidates exist; the change (the job, or the proposal at `propose`) names the candidates it passed over.
- **Refusals name the candidates.** `PAIRING_AMBIGUOUS` gives every candidate's name, date and id in its message, not
  only in its details. On the Chronology and Audits pages a refused fix shows each candidate with **Use this event**,
  and one **Make a new event** button.
- **A row by its opening words.** `row: { date, description }` accepts a description that is a prefix of exactly one row
  of that date (at least 20 characters, compared after trimming and collapsing whitespace). An exact match still wins;
  an ambiguous prefix is refused with the rows it matched (`ROW_AMBIGUOUS`); a shorter one is refused
  (`ROW_PREFIX_TOO_SHORT`); no match is `ROW_NOT_FOUND`, with the rows of that date in the message.

Anything still tied is refused, with the candidates shown as above.

### Same-day pairing without guessing (v3 F3c)

[ADR 0051](../adr/0051-v3-f3c-major-revisions-same-day-ties-and-image-restore.md) decision 2. Up to F2.1 a day with as
many rows as events (two or more of each) was paired one to one in table order: a guess. Now, inside such a day:

1. **a unique name match pairs first**: the event's name names exactly one row of that date (F2.1's rule);
2. **stored links are respected** (the bridge's own, and the ones the owner chose with **Use this event** or **Pair
   with this row**);
3. **what is left pairs by the date only when it is one row and one event.** Two or more rows and as many events left
   on that day are a **tie**: each event is reported as an **Event in a tie** with its candidate rows and **Pair with
   this row**, and `sync_timeline_event` on one of the rows is refused with `PAIRING_AMBIGUOUS`, naming the candidates
   (**Use this event**, **Make a new event**). Never paired by order.

A day with exactly one row and one event is unchanged. "A plain row beats a qualified anchor" (above) likewise applies
only to one plain row and one event. Once the owner pairs one row of a tie, the one row and one event left are unique
and pair by the date at the next check.

A repair that would turn a range event into a single day, or the reverse, says so (`range → single day`) and needs a
confirmation.

## Rows that stay off the timeline

A row the owner never wants on the timeline is marked **table-only** on the Chronology page. The check stops reporting
it while its text is unchanged; if the row changes, it comes back. A table-only row is never given an event, and still
counts in the Main count.

## Events without a row, and events in a tie

An event no row accounts for is the check's "event without a row". Its fix (**Delete the event…** on the dashboard, one
confirmed job since v3 F12; before, **Propose a fix**) deletes only the event (no row,
no count change), and names it, its date and the three rows nearest it by date. The same through MCP:
`delete_timeline_event { event: { event_id }, orphan: true, confirm: true }`. Both refuse when the event has a row after
all, or a row could be its own. A row whose Date cannot be read can only be matched by its name, so it could be any
event's own: **while the age's table has an unpaired row whose date cannot be read, no event of that age is deleted as
an orphan** (`ORPHAN_NEAR_UNREADABLE`, naming each such row; CR-2026-11-R2, R2-49, and ADR 0057 decision 2, the owner's
of 17 November 2026). Mark the row table-only (it has no event), or fix its date, and the delete can go ahead; a row
whose date cannot be read that appears after the delete was planned stops it inside the lock.

**An event with candidate rows is not an event without a row** (v3 F2.1, the owner's report of 16 November 2026: all
four of Arkona's "events without a row" were real events caught in ties). An unpaired event that any unpaired row could
own (the same date, the same start, or its name) is reported as **Event in a tie** (`event_in_tie`; in the audits
`chronology_event_in_tie`). It lists its candidate rows (date and opening words) with **Pair with this row** for each,
which is `sync_timeline_event` with that row and the event's id. It is never offered for deletion. A delete reached
anyway is refused: "This event is not an orphan: N rows of the table could be its own (…). Pair it with one instead of
deleting it."

## Repaired soon after an edit (v3 F10)

[ADR 0078](../adr/0078-v3-f10-chronology-repair.md). The table is the authority; every repair below sets the timeline from
its table, a table cell from the calendar engine, or the rows' order from their own dates. Nothing reads the timeline to
change a table.

- **When.** The chronology check runs nightly at 05:00 (after the night's full snapshot and its audit), and also
  `CHRONOLOGY_CHECK_DELAY_MS` (10 minutes by default) after the last change snapshot that touched a chronology document
  (the Main table, an age table or an age timeline): a burst of edits is one check. The chronology's own changes (the
  timeline tools, the fixes) schedule nothing: they keep the table and the timeline in step themselves.
- **What then.** The automation's chronology codes act on the check's findings at once (Automation page; Propose by
  default, Apply when the owner switches a code): `chronology_row_without_event`, `chronology_date_mismatch`,
  `chronology_name_drift` (the sync), `chronology_count_mismatch` (the count), and four deterministic repairs:

  | Code                           | Repair                                                                          | Only when                                                   |
  | ------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
  | `chronology_wrong_kcy`         | the KCY cell set to the engine's value, in the confirmed style (its words kept) | every date the check computes a KCY for (not an open bound) |
  | `chronology_wrong_uri`         | the event's link set to its age's table                                         | always (the age is the finding's)                           |
  | `chronology_row_out_of_order`  | the fewest rows moved into calendar order                                       | strict: plain dates, no ties, no partial date either side   |
  | `chronology_date_text_differs` | the Date cell as the engine writes it; a right KCY in the style                 | a plain readable date (a qualified one is never rewritten)  |

- **Always a proposal, even at Apply**, with the reason: a sync that changes the event's shape, a row whose date is
  qualified, a row whose table-only mark has lapsed. **Left for the owner**: an ambiguous pairing, a date the engine
  cannot read, an order that is not strict, the KCY of an open bound or of a KCY cell holding more numbers than one value
  or range (v3 F13 C7: a partial or qualified date's KCY is fixed, its words kept). A row marked table-only gets nothing. Events without a
  row, events in a tie, unreadable dates and documents not found stay judgements, as before.
- **Seen.** The Chronology page's "Repairs by the automation"; each proposal shows the text before and after;
  `bridge_workstream_report` puts each repair in the workstream of the table edit that caused it.
- **Agents.** A `write_page` (or a low-level write) that changes an age table carries `chronologyNote`; the guide's
  "Dates and the chronology" says when a direct table edit is right (several rows, or restructuring).

## After a calendar migration: the migration map and the prose (v3 F14)

[ADR 0084](../adr/0084-v3-f14-chronology-prose-clean-up.md). When the owner changes the calendar's ages (the 28 to 29
November 2026 compression of the Archon, First and Second Arkonan Ages), the tables are migrated and checked as above;
the prose across Main CANON is cleaned up as follows, with no LegendKeeper request until a fix is applied.

**The migration map** (the Chronology page's "Migration map"). Pick the last full snapshot before the migration; the
bridge builds the map from it ("before") and the newest snapshot with its change overlays ("now"), joining the rows by
their id (a copied table keeps its row ids). It shows the rows mapped, those whose date changed, those whose only change
was their KCY, those only before (deleted or replaced), those only now (added), and those whose description changed;
it warns when the snapshot is the oldest still kept or within 7 days of expiry. Once built, the map is stored: the
snapshot's expiry no longer matters. Old dates are read by the calendar's own grammar without its era bounds
(`Kumikas 1st, AA 1,988,119` before the Archon Age was compressed), so they can be compared; the current engine decides
every new date and KCY. Rebuild after the next nightly snapshot if the tables were edited in the app since the newest
one.

**The prose check** (the "Chronology prose" card, and with every audit). Every block and sidebar field of current Main
CANON (not the chronology page, the Legacy Canon Archive, the Design References, Working or Archived pages, AU or
non-current continuities, or sections and rows marked non-current) is read for dates, KCYs and long durations:

| Code                          | When                                                                                                                                                                                            | Fix                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `chronology_prose_kcy`        | a KCY the date beside it contradicts (the engine), or an old KCY outside the calendar's range that the map moves to one value                                                                   | the new KCY, written alike    |
| `chronology_prose_old_date`   | a date every row of which moved to ONE new date, and no current row holds                                                                                                                       | the new date, in its own form |
| `chronology_prose_review`     | rows moved to several dates; held by an old and a current row; between two moved rows (interpolated); outside the calendar; a duration of 1,000 years or more; a quotation; a narrative chapter | none: suggestions, as text    |
| `chronology_prose_unreadable` | date-shaped text with a year or an era that no reader reads, or a mention split by formatting, a mention or a line break                                                                        | none: by hand                 |

Dates the map shows unchanged (the Third, Fourth and Fifth Ages') are never findings, and nothing is ever converted by
arithmetic: an interpolated date is only a suggestion. Since v3 F14.1 every comparison is at the mention's own
precision:

- A month and day with **no year** ("Sarias 25th of the same year", "On Camue 1st the…") is no finding: the migration
  changed years only. A legacy era ("Pahan 1st, 3E 139") and a year missing its era ("Selaphos 636") stay unreadable; a
  date with its comma left out ("Camue 20th 4A 90") is read and judged as any other.
- **Held by an old and a current row** only when an old row of that date moved to another date at the mention's
  precision and a current row holds it: a row refined within its year ("Isar - Selaphos, 4A 566" to "Isar 15th -
  Selaphos 10th, 4A 566"), or a row deleted beside a kept one, makes nothing ambiguous.
- **Interpolated** only between two rows that both moved at the mention's precision.
- **A duration** only on a page that mentions a date of a compressed age (one with a row whose year moved: on Arkona
  AA, 1A and 2A), or whose Temporal Scope reaches into one; the run's notes say how many were left out. Each run records what it covered (the snapshot and its age, the
  map, the pages in scope and excluded by reason, any page not fully in the index), and its summary always says so.

Since v3 F14.2:

- **Could be either** is settled by the event's words. When an old row that moved and a current row hold the same date,
  the words of each row's event (its Historical Event cell) are compared with the mention's sentence, the rarer words
  weighing more: the side scoring at least twice the other wins. The current row wins: no finding ("resolved as
  current" in the coverage). The old row wins: an old date, fixable when that row has one new date. Otherwise the
  review finding names both events. A year (or a range of years) that still holds a current row stands as current
  unless a moved row clearly wins.
- **Abbreviated range ends** (`2A 74,488–493`, `1,239–45`) share the start's leading digits; a range that still ends
  before it starts is by hand ("range ends before it starts"). A range holding a current row is never interpolated.
- **More forms**: ranges with `to`, `until` or `through`; a day list with no year (`Umbaeos 1st, 17th and 35th`); a
  decade (`4A 130s`, the years 4A 130 to 4A 139). A date in an era the calendar does not have (`Pahan 1st, 3E 139`)
  stays by hand and says “‘3E’ is not one of the calendar’s eras (AA, 1A … 5A)”.
- **The age tables' description cells** are checked ("row N, description"; never the Date or KCY cells; a row's own
  date in its description is no finding). Their findings are for review only: the fix never writes into a table.
- The coverage line adds "N table description cells", "resolved as current N" and "abbreviated ranges read N".

**The fix.** "Apply fix…" (or "Propose a fix") on a page applies all of its open fixable findings as one job: each
mention found again where the audit found it (a mention changed since is skipped, never searched for), replaced in its
one text run, every other run, mark, link and mention kept, read back. The automation codes `chronology_prose_kcy` and
`chronology_prose_old_date` do the same, one proposal (or, at Apply, one job) per page. Agents use `chronology_prose_fix`.

## Ages in parts: the size warning and the split (v3 F15)

[ADR 0090](../adr/0090-v3-f15-chronology-ages-in-parts.md). LegendKeeper refuses a document near 1 MB, so an age's table
can be split by year into **parts**: documents on the Universal Chronology page named `<Age> - Table (4A 1 to 4A 380)`
and, for the last, `<Age> - Table (4A 381 onwards)` ("to" and "onwards", never a dash). Each part has its own Main row
(`Fourth Arkonan Age (4A 1 to 4A 380)`, its count, its table link); all of them link to the age's **one timeline**. An
age never split keeps its plain names and its one Main row, and its stored settings are unchanged.

**A row belongs to the part holding its start year**, a range row included (`4A 378 - 4A 383` belongs with 4A 378); a
year is never split. The timeline tools put a new row in its part, move a row whose date crosses a cut (both counts
change), and point each event at its row's part. The check reads every part; a row found in the wrong part (pasted by
hand, say) is **Row in the wrong part**, which "Apply fix" (or the automation code `chronology_row_in_wrong_part`)
moves to its part, its event's link with it, each part's count set to its rows.

**Size.** The check measures each table document as LegendKeeper's limit applies (the bytes of its blocks as a
whole-document write sends them) and shows it in the Ages table's **Size** column, every part of a split age listed.
Past the warning size (Settings, `CHRONOLOGY_TABLE_WARN_BYTES`, 400 KB) it reports **Table nearing the size limit**;
past the split size (`CHRONOLOGY_TABLE_SPLIT_BYTES`, 500 KB), **Table due to be split**.

**The split** (the "Table sizes and splits" card). "Plan the split" reads the table and writes nothing: it proposes cuts
at year boundaries for parts of about `CHRONOLOGY_SPLIT_TARGET_ROWS` rows or `CHRONOLOGY_SPLIT_TARGET_BYTES`, whichever
comes first, and shows each part's range, rows, first and last event and estimated size, and the cost. Move a cut to
another year, add or remove one, plan again, then approve. The split then runs as journalled steps, each checking what
is already there: create the new documents; copy each part's rows (same ids, cells, marks and mentions) under the age's
heading and one sentence pointing to the first part; verify the copies; repoint the moved rows' events; add the Main
rows; store the settings; **only then** delete the moved rows from the original; and finally rename it to its range.
The first part keeps the age's introduction, Source Boundaries and Unresolved Material, and any row holding content
LegendKeeper's API cannot copy (an inline icon, an unsupported block) stays there too. While it runs or waits stopped,
the age's automation, repairs and timeline tools wait (`CHRONOLOGY_SPLITTING`). A stopped split resumes from its step
with nothing lost or doubled; before it moves any event link it can be cancelled instead (its new documents are left
for the owner to delete). Any part, the open last part included, can be split again. The owner's steps for the Fourth
Arkonan Age are in [runbook-chronology-split.md](runbook-chronology-split.md).

**Link labels and tab order (v3 F15.1).** The Main table's links read as their documents' names
(`Fourth Arkonan Age - Table (4A 1 to 4A 100)`, `Fourth Arkonan Age - Timeline`), not the page's name. The bridge sets
the label (the link's target is never changed) whenever it writes a Main row. An older row that still shows the page's name
is the finding **Main link label not the document's name** (`chronology_main_link_label`, info): "Apply fix" relabels that
age's rows and changes nothing else. A split puts each new part right after the part it came from in the page's tabs; if
an age's parts are out of order (made by an older split, or moved in the app) the finding **Parts out of order**
(`chronology_parts_out_of_order`, info) has a one-job fix that puts them in range order right after the first part,
moving no other document. A document's place is its rank; if the neighbours' ranks cannot be placed between, the fix says
so (`RANK_UNUSABLE`), writes nothing, and the order is the owner's to set in LegendKeeper. Both codes are Propose by
default in Automation.
