# ADR 0150 — W4i: names, given names and surnames are one at a time

**Status** Proposed, 17 December 2026. The owner's decision of 17 December 2026. Governed by
[PLAN-v4](../PLAN-v4.md) (W4) and the design record ([W-wiki](../design/W-wiki.md), topic 1 C, amended here). It extends
the overlap check of W4d.1 and W4g ([ADR 0128](0128-w4d1-data-fidelity-and-integrity.md) item 5,
[ADR 0136](0136-w4g1-the-checker-and-the-defects.md), FB-048) to names, and follows the order of names of W4f
([ADR 0135](0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)). Nothing here needs a migration or a re-import, and
`IMPORT_VERSION` is unchanged.

## Context

An agent recorded Zhuang Fangyi's birth name, Tiscynyth, with her birth date and no end, then her later names,
Shahrazad al-Misir from Selyros 27th, 2A 68190, and Fangyi from Surion 15th, 4A 141, each with its start and no end.
From 2A 68190 on she held every name at once, and the as-of view quietly showed the newest. The owner fixed it by hand;
nothing had warned the agent.

The guide already treated `name` as one at a time (`order_names` works on it, and “the last not ended is current”), but
the overlap check left it out. That check warns in the preview and the apply result and leaves an `overlap` finding for
the nightly sweeps; culture, nationality, sovereign, capital and the other one-at-a-time fields had it, names, given
names and surnames did not. The Types page and the `types` guide topic said, wrongly, that a name holds many values.

## Decisions

### 1. One at a time (the owner's decision)

A person's (or anything's) `name`, `given_name` and `surname` are each one at a time: a new one ends the old the day
before. Names used alongside one another are aliases (the role `alias`) or epithets.

### 2. The check

- **The mechanism: the standing set.** `name`, `given_name` and `surname` join `SINGLE_VALUED`
  (`src/wiki/revisions.ts`), the default a field follows when its type does not say (`single` absent). Not each
  type's `single`: `name` is a field every type has from code, not from a stored definition, and `given_name` and
  `surname` are in the wiki's stored types, which would each need a type change for the same rule. With the standing set
  the type definitions stay as they are and stay truthful: a type that marks one of these fields `single: false` still
  decides for itself, and the Types page and the `types` topic read the same rule (`f.single ?? SINGLE_VALUED`), so
  both now show the name as one at a time. The special case that showed `name` as many is gone from both.
- **The same per-subject rule as the other fields**: a life's names are compared on the life, a person's on the person.
  The check stays a warning in the preview and the apply result, and an `overlap` finding at apply; it never refuses a
  revision: two names at once can still be written deliberately, and the author decides.
- **Exempt**:
  - an alias (role `alias`), meant to run alongside a name, and a retrospective name (role `retrospective`, “Mehrana I
    al-Khalid”), never lived under: the check skips both roles (`NOT_ONE_AT_A_TIME_ROLES`,
    `src/wiki/checks/overlaps.ts`);
  - values placed in an order (`order_names`): each later value carries `after:<uid>` as its role, and the check
    compares only facts of the same role, so two values of one order never raise an overlap between them.
- **The duplicate stays as W4g made it**: the same value twice at once is named a duplicate, and the sweeps retract the
  copy.
- **Consequences, decided.** `order_names` now accepts `given_name` and `surname` (it orders any one-at-a-time field).
  A merge that brings two different given names or surnames together over the same time contests them, as it does
  every one-at-a-time field (a merged name still becomes an alias, as before).
- **A rename ends the old name the day before.** `rename_entity` ended the names in use on the new name's start. A period
  includes its end day, so with names one at a time every rename from an exact day would have warned of a one-day
  overlap. From an exact start (a day, or a day with a time) the names in use now end the day before, as an exact date;
  a name begun that same day, and a start of any other precision, keep the rule they had (ended at the new start, which
  never certainly overlaps it).
- **The guide**: the `order` topic says “A name, given name or surname is one at a time: a new one ends the old the day
  before (or put undated ones in order with order_names); names used alongside one another are aliases.”, and its list
  of one-at-a-time properties names a name first.

### 3. The clean-up, once (`w4i-names-one-at-a-time`)

A start-up pass (`src/wiki/names-one-at-a-time.ts`, registered in `UPGRADES`). For each subject and each of the three
fields, it takes the live facts subject to the rule (`singleFieldFacts`), leaves out aliases, retrospective names and
values in an order, and takes the rest with a known start in order of start.

- **Ended**: an earlier value with no end, where the next value surely began after it (their starts cannot fall in one
  moment):
  - the day before an exact start (a day, or a day with a time), as an exact date (`WikiCalendar.dayAt`, from the
    engine's own resolution, so a month's or a year's end is crossed correctly);
  - “before” any other known start (a month, a year, an approximate or a bounded date), in the existing “before X” end
    form: a bounded end from the earlier value's own start to X, which reads as ending somewhere between them. X is the
    latest the next value can have begun: the month or year itself, a bounded date's second bound, an approximate
    date's centre plus its tolerance.
- **Left alone**, for the overlap check to raise as it would:
  - a value whose start is unknown, only “by …” (the import's), or anchored to an event;
  - two values starting the same day (or whose starts cannot be told apart, a year and a day in it);
  - an earlier value whose end is already set (dates someone set deliberately), whether or not it reaches the next;
  - the same value twice (a duplicate: the sweeps retract the copy, never split it into periods);
  - values in an order.
- **Never invented**: an end comes only from the next value's own start; no start, value, canon status or end already
  set changes.
- **The note**: each fact ended gets “Ended the day before {next value} began: names are one at a time (the owner’s
  decision, 17 December 2026).”, or “Ended before {next value} began: …” for the “before” form, appended after any note
  it had, never replacing it.
- **One revision per wiki, by the bridge** (author `bridge (w4i-names-one-at-a-time)`). Not housekeeping: it changes
  canon facts' ends. It is on Review, listing each fact changed, and revertible as a whole; the owner can correct any
  single fact in the editor.
- **The findings**: then, as W4g's pass did, `overlapFindings` over `singleFieldFacts` for the three fields, raised
  through `Findings.reconcile` (a dismissed pair stays dismissed).
- **The log** (`wiki upgrade: …`), by field: `<field>.subjects` (subjects examined), `<field>.endedDayBefore` and
  `<field>.endedBefore` (the ends set), `<field>.findingsRaised`, and why, only the reasons found:
  `<field>.findings.unknownStart`, `.sameDay`, `.setDates`, `.duplicate`, `.inOrder`, `.other`; with `revisions` (the
  revision's uid) and `ms`.
- **Once**: recorded in `wiki_upgrades`; run again it finds nothing to end. On the fixture worlds it takes milliseconds;
  the start-up budget test (`test/wiki/perf/startup.perf.ts`) holds it under 10 s on the perf world with every other
  pass.

## Consequences

- An agent adding a dated name while another is current is warned in the preview and the apply result, naming both
  facts and the days they share, and the pair becomes an `overlap` finding for the sweeps unless resolved.
- Existing names that overlap with no start to end them by (an undated current name beside a dated one, the import's
  “by” dates) are raised once, for the sweeps to settle from the pages or ask about. After deploy the owner reads the
  counts from the log, spot-checks a few ended names and findings, and adjusts the sweeps if the number of findings
  needs it.
- The Types page and the `types` topic show `name` as one at a time.
