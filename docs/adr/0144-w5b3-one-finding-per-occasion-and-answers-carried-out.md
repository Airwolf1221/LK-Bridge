# ADR 0144 — W5b.3: one finding per occasion, and answers carried out

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record
([W-wiki](../design/W-wiki.md)), with the owner's decisions of 17 December 2026: one finding per occasion, and answers
carried out. It follows W5b.2's likely duplicate events ([ADR 0141](0141-w5b2-the-timeline-block-and-likely-duplicate-events.md)),
the live checks' findings ([ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md)), the owner's
questions and rulings (ADR 0114, part 9) and the once-only passes ([ADR 0128](0128-w4d1-data-fidelity-and-integrity.md)).

## Context

**Occasions.** The deploy of W5b.2 raised 846 `same_event` findings on Arkona: 254 for similar names, about 75 where a
point is likely a span's start or end, and 517 for “the same date, and a participant in common”. Those 517 come from
192 occasions: 126 pairs of two events, and 66 larger groups. A large group is a big day told as many sub-events, and
every pair of them was raised, so a day of n events made n(n−1)/2 findings, nearly all of them different events:
Fangyi's coronation (Jehet 13th, 4A 424), 13 receptions and pledges, made 78; the Kurogane settlement (Umbaeos 27th,
4A 29) paired its partition, vassalages and recognitions with each other.

**Answers.** The owner answers questions on the Questions page, and the wiki keeps the answer (with its ruling when the
owner says it settles canon). Nothing recorded whether an answer had been carried out into the wiki, so the nightly
sweeps either never acted on one or had to re-read every old answer. There are 377 answered questions; some were
carried out by the chat that asked, and nobody could tell which.

## Decisions

### 1. An occasion (`src/wiki/checks/same-event.ts`)

- **A participant-only match**: both dates written to the day (or finer) and the same, a participant in common (a life
  counts as its person), names not similar. W5b.2's rule, unchanged; only how it is raised changes.
- **An occasion** is the connected group such matches form. It is **one `same_event` finding**, for any group of two
  events or more. Its details say `occasion: true` and list every event (`events`, `names`, `dates`, `participants`, the
  participants in common first), the pairs still to decide in it (`pairs`, each in uid order), the pairs within it
  raised for similar names (`similar`), and how many pairs within it were already decided (`decided`). Its text lists
  every event with its date (once, when they share the day) and participants, names those pairs, and says what to do.
  It stands on its first event (the lowest row id); when that one leaves (merged away), it moves to the next.
- **Pairs by similar names and span edges stay pair findings**, even when both events belong to an occasion: they are
  the stronger sign. A names pair is never also a link of an occasion (a participant-only match needs names unalike).
- **Its key stays the same while the occasion lasts.** An occasion is keyed `same_event:occasion:fi_…`, a token minted
  when it is first raised (the store's own uid source, never reused). Each check matches the groups it finds to the
  stored occasions (open, or dismissed by the owner) by the events they share, oldest first, open before dismissed: a
  stored occasion keeps its key for the group holding most of its events. So:
  - an event joining the day updates the occasion's finding (its events, pairs and text); it never raises a second;
  - a merge, a redate or a changed participant that takes events out updates it; a group split in two leaves the key
    with the part holding most of the occasion, and the other part is a new occasion;
  - below two events it is found no more, and closes on its own (resolved by the revision that did it);
  - two occasions joined by a new event become one finding: the older keeps its key, and the other is resolved with the
    reason “joined into fi_…”;
  - an occasion the owner dismissed keeps its key, so it is not raised again (as a dismissed pair is not); a pair the
    owner dismissed, like one found different, is no link.
- **The live check** (`sameEventFindings`, `reconcileSameEvents`, used by `revisions.ts` and the owner's Reopen) reads
  whole the events changed, the partners of their pair findings and the event each stored occasion stands on, and
  follows the rest of an occasion by its links alone (the events dated to exactly the same day, by the date index), so
  a big day costs one index read per event instead of a scan of every event its date overlaps. The groups are their
  connected components. A stored occasion holding a linked event has its own event read whole, so it is resolved there
  when found no more. `findings.reconcile` now moves an open `same_event` finding found again to the event it is found
  on (no other kind's place changes).

### 2. Working one

- **Merging**: an agent merges the duplicates among an occasion's events (`wiki_merge`); each merge updates the finding.
- **Resolving the rest**: `wiki_findings` `resolve` with the reason “different events: …”, saying in one sentence what
  the occasion was and why its events differ (any other reason is refused, saying so). It records every pair still to
  decide in it in `same_event_distinct` (each under the occasion's finding; a pair already there is left to the finding
  that recorded it). So a new event on that day later raises an occasion whose pairs are only its own (the text says how
  many pairs among its events were already found different).
- **Reopening**: the owner's **Reopen** on Wiki review forgets every pair the finding recorded (by the finding, not the
  key: one rule for pairs and occasions), opens it and checks its events again at once. **Different events** shows an
  occasion as one line, its day and its events. The reopen route says which it was.
- **Listing**: `wiki_findings` returns each occasion with its events (`occasion`: events with uid, name, date and
  participants; the number of pairs; the names pairs within it), and `group` lists `same_event` `pairs` or `occasions`
  apart (the description stays under 900 characters: 894).

### 3. The stored findings (`w5b3-same-event-occasions`, `src/wiki/upgrades.ts`)

A once-only pass at the first start after deploy reads every dated event at once (as W5b.2's pass does), builds the
occasions, raises each one (or keeps the one stored, by its events), and closes each open participant-only pair
finding by the system, **resolved** with the reason “regrouped into fi_…” (the occasion holding both its events; “no
longer found” for one whose pair no longer holds), never dismissed. Pairs in `same_event_distinct` (an agent may have
resolved some by then) or dismissed by the owner join no occasion, and stay as they were. It logs `closed`, `unmatched`,
`occasions`, `raised`, `largest` and `sizes` (“2 events: 126”, …). On Arkona, expect about 192 occasions in place of
517 pairs; on the imported fixture world, none (its two dated events are unalike). W5b.2's own pass, on a file that has
not had it, now raises as the live check does (names pairs and occasions), so this one then finds nothing to regroup.

### 4. Answers carried out (migration 0027, `src/wiki/answers.ts`)

- **An answered question has a state of its own**: `to_carry_out`, `carried_out` (with the revisions that did it) or
  `nothing_to_change` (with a reason: canon already said so). Stored in `answer_outcomes` (the question, the answer's
  time, the outcome, reason, who and when) and `answer_outcome_revisions`. No row, or one about an earlier answer (the
  answer reverted and given again), is to carry out. Only an answer the owner gave counts: a revert's overlap is settled
  by its own choice, and a date the calendar can place again is answered by the bridge itself.
- **Who sets it**: an agent, with `wiki_open_questions` action `mark` (question, outcome, revisions or reason). Not a
  revision: like resolving a finding, a record about canon, not canon. The revisions must be applied, of this wiki, not
  reverted, and applied after the answer; a recorded answer is not marked again. The owner sets any back to “to carry
  out” on the **Questions page** (`POST /api/admin/wiki/questions/:question/to-carry-out`), which shows each answer's
  state, its revisions as links to Review (`/review?revision=r_…` shows that revision first) and its reason.
- **The queue**: `wiki_open_questions` state `to_carry_out` lists the answers not yet carried out, oldest first;
  `answeredBefore` (a time) keeps only those given before it, so a run leaves answers given while it works for the
  next run. The admin route takes the same state.
- **The once-only pass** (`w5b3-answers-carried-out`) marks as carried out every answer a later revision already cites:
  applied after the answer (not the answering revision itself, nor one reverted), touching the question's items (one
  of them; a fact, document or block of an entity among them; or the point it asks about), and naming the question's
  uid in its summary, a fact's note it wrote, or a point's text or settlement it wrote. It records those revisions (by
  “bridge (w5b3-answers-carried-out)”) and logs `carriedOut`, `revisions` and `toDo`. On the imported fixture world with
  one answer cited (the test): 1 carried out, 0 to do.

### 5. For agents

- `wiki_guide` topic **`same-event`** explains a pair and an occasion: read the day's events together with the page
  that tells the day (the coronation, the treaty: what refers to them); merge any duplicates among them; resolve the
  rest in one, as different events, saying what the occasion was; settle names pairs inside it first; ask the owner
  when the pages cannot settle it (1,462 characters).
- Topic **`nightly`**: answers first: the queue (`to_carry_out`, `answeredBefore` the run's start) before anything
  else; carry out exactly what each answer says and no further (it may settle a point, retype, rename or merge: the
  owner decided it); cite the question in each revision; then mark it; before asking anything with `wiki_ask`, look for
  an answer already given about it (1,578 characters).
- Topic **`findings`** names the occasion, the queue and looking before asking (1,281 characters).
- `bridge_info`'s newest are W5b.3's: `wiki_findings`' `group` and an occasion's resolve; `wiki_open_questions`' queue
  and `mark`.

### 6. Performance

On the fixture world at three times Arkona's size, with 24 big days added (13 events each sharing one person, stored as
W5b.2 left them: 78 pair findings a day), `test/wiki/perf/w5b3.perf.ts`, measured in this session:

| Operation                                                                                   | Budget      | Measured |
| ------------------------------------------------------------------------------------------- | ----------- | -------- |
| The live check for one changed event, through its occasion (p95; 1 in 5 on a big day)       | under 25 ms | 14.4 ms  |
| The once-only pass over every stored event (9,942 events, 1,872 pairs closed, 24 occasions) | under 5 s   | 1.0 s    |

The first version read every event of an occasion whole (each a scan of the events its date overlaps): 32 ms at p95.

## Consequences

- A big day is one finding an agent can finish in one go: merge its duplicates, resolve the rest with one sentence.
- The nightly sweep works the owner's answers first, from a queue, and the owner sees on the Questions page what was
  carried out, by which revisions, and can send any back.
- **Deploy:** migration 0027 adds `answer_outcomes`, `answer_outcome_revisions` (both empty) and the index
  `questions_answered`; nothing is rebuilt (`findings` is not touched by a migration). The two passes log their counts:
  `w5b3-same-event-occasions` (Arkona: about 517 pairs closed and 192 occasions raised; their sizes listed) and
  `w5b3-answers-carried-out` (those of the 377 answers a later revision cites, and the rest to do). No new setting.
  **No re-import**; `IMPORT_VERSION` unchanged. Migration 0027 of W5b's 0025–0029.

## Not done

- An occasion is told by its events' display names only.
- An answer is marked by an agent, or by the pass from a citation; nothing marks one from a revision applied later that
  cites it (the agent marks it).
