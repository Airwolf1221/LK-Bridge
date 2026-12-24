# ADR 0136 — W4g.1: what the second enrichment found, the checker and the defects

**Status** Proposed, 16 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W4) and the design record's topics 1
(identity and names), 2 (time) and 3 (checks). The wiki is primary ([ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md),
[ADR 0135](0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)): nothing here needs a re-import, and
`IMPORT_VERSION` stays `w4b-1`.

## Context

The second enrichment filed FB-044 to FB-050, and the retests after the deploy of 16 December 2026 found three fixes
short (FB-027, FB-029, FB-045). The owner's decisions of 16 December 2026 bear on the checker: a later name may refer
back, and only a sentence that says what someone was called is checked against the date (decision 1); the identity-copy
check is retired (decision 2, FB-003). This is the first of two parts; the owner's model decisions (lifelong fields,
order, recurring dates, sides, time to the second, retyping into lives, field conversion) are W4g.2
(ADR 0138).

## Decisions

### 1. The prose checker (FB-049; decisions 1 and 2)

- **Each name is judged against the date of its own clause** (FB-049): the nearest date before it in its clause, else
  a later one in the clause, else the sentence's date only when the sentence has exactly one. "In 2A 60,000 the realm
  was named X; Tianlong renamed it Y on Camue 33rd, 2A 63,361" judges X at 2A 60,000 and Y at 2A 63,361.
- **Only a naming sentence is checked** (decision 1): named, called, known as, took (adopted, received) the name,
  renamed, dubbed, styled, née, born X, "as X then was". Only the name the sentence says they were called is checked.
  A later name used plainly ("In 4A 180 Koharu learnt to ride") refers back and raises nothing. Never findings: a
  sentence about a name change that names the old name, a wedding with a maiden name, an earlier identity ("Raiko …
  containing the willing Xurynth"), a summons ("called her to his side"), an appointment ("named her heir"), a
  negation, a name looked forward to ("later known as"). "In 4A 175 she was named Koharu", for someone named Maria until
  4A 190, is still raised.
- **A name change is known by its shape, not by its verb**: a sentence that names one entity by an old name and a new
  one, with the date that new name starts, is a name change and never a finding for that entity, whatever its verb
  ("Reuna al-Awal earned the Canthan name Fangyi on Surion 15th, 4A 141", `fi_97z7tjekg1yrmf65`, still open after the
  deploy's recheck; was granted, was given, bestowed, assumed, was styled). "earned", "granted" and "bestowed" also
  join the verbs that take "the name X", so a naming dated before the new name begins is still raised.
- **The identity-copy check is retired** (decision 2, FB-003): the import no longer raises it, its kind leaves the
  guide and `wiki_findings`' description (old findings are still listed under it), and a once-only pass resolves every
  open one with the reason "check retired", never dismissed.
- **A once-only pass re-checks every open prose finding** under the new rule and resolves those no longer found with
  the reason "no longer found", logging its counts.

### 2. A fact must be the entity's own (FB-044)

A fact named in `wiki_set_facts`, or in a raw `set_fact` or `retract_fact`, must belong to the entity named, its person
or one of its lives. Otherwise the revision is refused (`FACT_NOT_OF_ENTITY`), saying whose it is and how to find the
entity's own. `wiki_set_facts` passes the entity it was given as `of`; a raw `set_fact` with a `fact` and a different
`subject` used to move the fact silently and is now refused unless the subject is of the same family; `retract_fact`
takes `of` too.

### 3. Mentions are never nested or escaped (FB-047)

- **The Markdown parser refuses** a mention inside another mention's words, or two that overlap (`MENTION_NESTED`),
  quoting where. Before, the inner `[[` failed to parse and was stored as escaped text, silently.
- **The preview shows each block as stored**: `wiki_revision preview` returns `asStored`, each inserted or edited block
  read back from its stored form as annotated Markdown, inside the preview's rolled-back transaction.
- **A block holding mention syntax as text** (`[[` in its stored words) is a finding of the new kind `mention`, raised
  by the live checks and found again until an edit repairs the block. A once-only pass raises one on each such block
  already stored.

### 4. Overlaps are a live finding (FB-048)

Two values of a one-at-a-time field held at once stay a warning in the preview and the apply result, and are now also a
finding of the new kind `overlap`, raised at apply on the older fact and keyed by the pair (a dismissal is remembered for
the pair). The same value twice is named a duplicate ("retract one"). A revision that ends, moves or retracts either
fact resolves it. A once-only pass raises one for each overlap already stored. Never a refusal: two claimants can share
a day.

### 5. The retests' three (FB-045, FB-027, FB-029)

- **FB-045**: every point in `wiki_entity`'s `unresolvedPoints` says its state, open ones too (`state: open`); settled
  ones keep `settledBy`. Nothing else was rebuilt.
- **FB-027**: positions are half-open, so the first moment after a death's end is its `end_hi`; the as-of answer now
  compares with `>=`. A death's end is the last moment dead: at a day's precision the reason says it was undone after
  that day ("undone after Zahras 36th, 4A 950 (the last day dead)"); with a time, at that time. The retest's case
  (Mehrana's second life as of Camue 1st, 5A 1) is the test.
- **FB-029**: words inside any mention are never unlinked text. `wiki_impact`'s `unlinkedText` lists apart, as
  `insideMentions`, the blocks where the name stands only inside a mention of another entity ("inside a mention of
  Jabalian Ulema").

### 6. Every displayed date reads back (FB-050)

Every date an agent gives (the tools' `dateOf`) and the reader's as-of date read every form the wiki shows: a day with
its time ("Azah 16th, 4A 640, 14:30", hours and minutes checked against the calendar: "Arkona's day has 30 hours
(0–29)"), "c. 4A 611 (± 5 years)", "unknown", "unknown (by …)", "by …", "at <event>", "after <event>", "before
<event>" and both, a span whose ends carry times, and an Age's clipped first year inside "between". The `time` topic
gives the forms; the test formats every kind of date, reads the words back and compares.

### 7. The guide

`time` is split (it was at its limit): `time` gives the date forms, the new `order` topic names in order, periods,
overlaps and as-of. `findings` names the new kinds; `markdown` says a mention's words are plain text and nesting is
refused.

## Consequences

- **Deploy**: migration 0022 rebuilds `findings` to widen its kinds (`mention`, `overlap`), carrying every finding
  forward row for row. Four once-only passes run after it, each logging once:

  ```text
  wiki upgrade: open prose findings checked again: a later name may refer back, and each claim takes its own clause’s date {"checked":…,"resolved":…,"name":…,"valueClaims":…,"stillOpen":…}
  wiki upgrade: the identity-copy check retired: its open findings resolved (“check retired”) {"open":…,"resolved":…}
  wiki upgrade: blocks holding escaped mention syntax found, each given a finding to repair {"blocks":…,"raised":…}
  wiki upgrade: overlaps already stored in one-at-a-time fields found, each given a finding (duplicates named so) {"facts":…,"overlaps":…,"duplicates":…,"raised":…}
  ```

  No re-import; `IMPORT_VERSION` unchanged. No new setting, no admin route added or removed.

- Error codes `FACT_NOT_OF_ENTITY` and `MENTION_NESTED`. Finding kinds `mention` and `overlap`.
- After deploy agents repair the blocks the `mention` findings name (one mention for the words that name the entity, any
  name inside them as plain words) and settle the `overlap` findings (end the earlier the day before, or retract a
  duplicate).

## Not done

- The escaped blocks are not repaired by code: which words were meant as the mention is for the agent.
- The owner's model decisions are W4g.2.

## Amendment 1 (24 December 2026, TOOL-7, issue #340): births, appointments, reports and the present tense

From the December audit of the tools agents use (finding T-5); see ADR 0129, amendment 2, for the rest.

1. **“Born to”, “born of”, “born in”** (any preposition after “born”, and “aboard”, “during”, “amid”) name a parent, a
   place or a time, never the name at birth. “Born as X” and “born X” are still namings.
2. **“Named X” followed by an office or a role is an appointment**, not a naming: a plain lower-case noun (“named Koharu
   regent”), a determiner and a noun (“named Koharu her heir”), or a title (“named Koharu High Priestess”). An adverb,
   a participle, a preposition or a conjunction after the name leaves it a naming (“she was named Koharu in 4A 175” is
   still raised for someone called Maria until 4A 190).
3. **A name someone claims, believes or rumours** is theirs, not the page's: not compared (as values, ADR 0129).
4. **A present-tense naming takes no other verb's date** (§1 is amended): the sentence's one date is lent to a clause
   only when that clause is not in the present tense alone. “Is called X” in a sentence dated by another verb is not
   compared at that date.

The life-span check (ADR 0128 and ADR 0147) also changes: **after death**, an event whose category, name or the
participant's role is a funeral, burial, memorial, commemoration, cremation, trial of the dead, resurrection or the
like may include the dead person, and raises nothing. Before birth it is still raised, and so is any other event after
death.
