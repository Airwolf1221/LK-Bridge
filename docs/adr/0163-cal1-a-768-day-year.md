# ADR 0163 — CAL-1: Highsun and Redfall get thirty days, a 768-day year; a calendar's end keeps its named day

**Proposed for the owner's decision of 23 December 2026 (CAL-1, issue #297). The owner merges**, because it changes
the world's calendar. A start-up pass and this ADR; no migration. Follows ADR 0105 (each Age begins on a named day) and
ADR 0138 (time to the second, whose pass this one is shaped like).

## The decision

In the Kumikan Epochal calendar the months **Highsun and Redfall go from 4 days to 30**. Frostmoot stays at 4. The year
goes from 716 days to **768: exactly 96 eight-day weeks**, so every date keeps one weekday for ever and every year
begins on a Hielyth. Nothing else about the calendar changes.

Dates are kept exactly as written (design 2A); only their derived positions move. Every Age keeps the named day it
begins on (ADR 0105), and so must the calendar's end.

## The trap: the calendar's end was a raw minute

`WikiCalendar` turned each era's start into a named day, so a longer year moved it correctly; `maxMinutes`, the
calendar's end, had no such treatment. The live calendar ends at the world's present (Surion 17th, 5A 931, minute
163917754199): with a longer year and that minute unchanged, it would end on Kusha 21st, 2A 68576. Reproduced on a test
wiki with the live start and end holding the dates of 1,746 real events, 1,457 dates became questions and the labels and
order broke. The calendar fixture (`test/fixtures/calendar/oracle.json`) ends far beyond its dates, so a test on it as
it stands passes and proves nothing; the CAL-1 tests use the live limits.

## Decisions

1. **A calendar's end keeps its named day, in general** (`WikiCalendar`, `src/wiki/dates.ts`). When a version is made
   from a previous one and its definition carries the previous `maxMinutes` unchanged, the end falls on the same KCY
   year, month, day and minute of the day as before (`WikiCalendar.end`, read from the previous version's own engine).
   A different `maxMinutes` is an explicit new end, and wins. A calendar that does not have that day (or that minute of
   the day) is refused, as for an Age: “the calendar's end is never moved silently”. A definition with no `maxMinutes`
   has no end, as before. The day after the end is still refused by the parser, in the calendar's words.

2. **A once-only start-up pass, `kumikan-768-day-year`** (`src/wiki/kumikan-year.ts`), after the last one:
   - It acts only on a wiki whose calendar has one month each named Highsun, Redfall and Frostmoot, each of 4 days, in
     a year of 716 days with an eight-day week (no leap days, every month every year). Anything else is left alone and
     counted: `had` for one whose Highsun and Redfall already have 30, `other` for the rest.
   - It sets the two lengths through `setCalendar`, the only route that writes positions (one housekeeping revision by
     `calendar`, as every calendar change).
   - **It checks itself before it commits, and throws if any check fails**, so that its transaction keeps nothing:
     no question opened; no fact newly without a place (`date_problem`); every dated fact in the same words as before,
     compared one fact at a time in both calendars (recurring values by their words too), never holding every fact's
     text; each Age beginning, and the calendar ending, on the same named day; the wiki's present unchanged. A failure
     at start is logged (“an upgrade failed (nothing of it was kept)”) and the pass runs again at the next start.
   - It makes no page due for enrichment, raises no finding and marks no deduction stale: `setCalendar` writes only
     positions and its housekeeping revision; the tests prove the due index, the findings and the stale marks are as
     they were, and stay so after the due index is rebuilt.

3. **The same pass lists the text that may now be wrong**, reading only, for the owner's chat to correct by hand. It
   changes no text. Its report gives uids (of passages and text facts) only, never words:
   - `counted`: a count of days or weeks that equals the old distance between two full dates in the same text (counted
     either way, with or without the last day; a week is the calendar's eight days), where the new distance differs;
   - `weekday`: a text naming a weekday beside a full date whose weekday has changed;
   - `year`: a text with 716 or 704 days, 88 weeks, or 179 days;
   - `look`: any other count of five days or more, or of weeks, beside a full date: at most 150 uids, with
     `lookTotal`.

   Numbers are read in digits (with or without a thousands separator: “1,746 days”, “a 41-day siege”) and in words
   (“forty-one days”, “a hundred and twenty days”, “a week”). A full date is a day with its Age and year (“Surion 17th,
   5A 931”, “17th of Surion, 5A 931”). It is a list to read through, so a few false hits are fine.

4. **`setCalendar` takes no savepoint inside a caller's transaction.** SQLite rewrote every dated fact's positions
   hundreds of times slower under a savepoint: on the performance world at three times Arkona's size, 37,524 updates
   took 0.6 s in a plain transaction and 239 s under a savepoint, which is what a start-up pass's `setCalendar` used to
   be (the pass's own transaction, then `setCalendar`'s). Inside a transaction it now writes directly, and the caller's
   transaction keeps all or nothing; called alone it opens its own as before. The pass takes 2.2 s on that world
   (`test/wiki/perf/cal1.perf.ts`, budget 10 s as for every start-up pass), so under a second is expected for Arkona.

5. **Anything holding a position rather than a named date** was checked, so nobody is shown an old gap or place after
   the deploy. Positions live only on facts (recalculated by `setCalendar`) and in `timeline_maxima` (reset by it). Saved
   timelines keep their range as written dates; map features keep their periods as written dates in their state; the
   hand order of a day's events (`event_day_order`) keys the day by its named date; the reader keeps timeline ranges in
   the address as written dates, and in the browser only filters; the render and timeline caches are in memory and keyed
   by the calendar's version, and the pass runs before the bridge serves. The `knowledge` table has position columns
   but nothing writes it.

6. **Tests that start a bridge on an Arkona world run every pass**, so they would see the new year. Where a test is
   about something else it keeps the calendar it was written for by marking the pass as done (`keepCalendar`,
   `test/wiki/helpers.ts`): the Review routes, the spans upgrade's fidelity test and the browser tests' server.

## The start-up line to expect

```
wiki upgrade: Highsun and Redfall given thirty days (a 768-day year), every position recalculated, and the text that may now be wrong listed
  { upgrade: "kumikan-768-day-year", wikis: 1, had: 0, other: 0, recalculated: <positions>, questions: 0,
    counted: [...], weekday: [...], year: [...], look: [...], lookTotal: <n>, ms: <time> }
```

## Out of scope

Changing any wiki text or moving any event's date (the owner's chat does both after the deploy, from the four lists), a
page for editing the calendar, and the timeline's wording (#295, which reads month lengths from the calendar).
