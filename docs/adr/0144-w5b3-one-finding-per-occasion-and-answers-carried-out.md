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

## Amendment 1 (17 December 2026): the answers' pass blocked the start

### What happened

W5c.1, W5c.2 and W5b.3 (#185, #187, #188) were deployed together at about 15:55 UTC. The first start never answered
`/healthz`, so the deploy failed and the bridge stayed down. The wiki store had opened (migrations 0027, 0030 and 0031)
and the passes `w5c1-map-type` and `w5b3-same-event-occasions` had run. Then `w5b3-answers-carried-out` ran on the main
thread, in one transaction, and the watchdog reported the event loop blocked for over six minutes and still rising. The
owner recorded that pass by hand as done (its `wiki_upgrades` row, with a report of `{"skipped": …}`) so the bridge
could start.

The cause was `Answers.cited` (decision 4). For each answer to carry out (377 on Arkona) it queried every revision
applied after that answer, and for each of those it ran a `NOT EXISTS` over `revisions.reverts` and looked in `points`
by `created_rev OR settled_rev`. None of the three columns was indexed, and it also ran `instr()` over the revision's
`ops`. That is roughly answers × revisions × (revisions + points). The fixture had one answer, and the perf world had
no history, so neither saw it.

### Decisions

1. **`cited` runs in one pass** (`src/wiki/answers.ts`). The answers to carry out are read once, as a map from each
   question's uid to the question. The reverted revisions are read once (one query). The applied, unreverted revisions
   since the earliest answer are walked once, and each revision's citations are collected with one scan for `q_` uids:
   its summary, the `after` of its fact changes, and the text or settlement of the points it created or settled. A
   uid is kept only if it is in the map and the revision was applied after that question's answer. Whether a revision
   is an answer's own (it answers, and its ops name the question quoted) is decided once per revision, and its ops are
   read only when it also names an answer. The existing item check then runs for each (question, revision) pair found.
   The scan finds a uid exactly where SQLite's `instr` would, even inside a longer word, so the result is the first
   version's, identical (`test/wiki/w5b3-answers-cited.test.ts`, below).
2. **Migration 0028** (from W5b's reserved range) adds three indexes and nothing else: `revisions_reverts` on
   `revisions (reverts)` where it is not null, `points_created_rev` and `points_settled_rev`. No table is rebuilt, and
   `findings` is not touched.
3. **The same fault elsewhere.** Every query run by the W5b and W5c tests (and by the admin, tool, reader, review and
   live-check tests around them, 834 distinct statements) was put through `EXPLAIN QUERY PLAN` on the perf world
   below. Run against the schema before 0028, the check flags the first `cited` query (a correlated scan of
   `revisions` and of `points`). With 0028, nothing W5b or W5c added scans a table in a subquery, and the live checks'
   own lookups are indexed. One query of the same kind turned up outside W5b and W5c, and is fixed here because 0028's
   index is what fixes it. It asks which revisions reverted a revision (`r.reverts = ? OR EXISTS (… revert_targets …)`)
   and is run once per revision Review and the history list show. The `OR` kept any index from serving it, so it
   walked every revision each time: about 0.7 s a page of 50 at 50,000 revisions. It is now a union of two indexed
   lookups (`REVERTED_BY_SQL`, `src/wiki/revisions.ts`), 0.2 ms a page, with the same results.
4. **The pass runs again under a new name**, `w5b3-answers-carried-out-2`, so it runs once on Arkona although the
   first name is recorded as skipped. That record is left as the owner made it, and the first name is no longer in
   `UPGRADES` (a new file runs only the second). The report is the same, plus `ms`, its time. It records the answers
   it marks as by `bridge (w5b3-answers-carried-out-2)`. A file where the first name did run finds nothing more to mark.
5. **Every start-up pass has a budget** (`test/wiki/perf/startup.perf.ts`, in the `perf` job). The perf world now has
   a history at three times Arkona's (`HistorySize`, `test/wiki/perf/world.ts`). The figures are this brief's, because
   this session cannot read the live wiki: 50,000 revisions spread through time, mostly an agent's small edits, with
   1,200 questions opened and answered by the owner among them. 450 of the answers are cited by a later revision (in
   a summary, a fact's note or a point's settlement), some of those citations are reverted, and some revisions name a
   question but touch none of its items.
   - The answers' pass: under 5 s.
   - Every pass in `UPGRADES`, in order, each doing its work for the first time, as a first start runs them: each under
     10 s. The held-names recheck that follows at every start: under 10 s. All of it together, which is what holds a
     start before `/healthz` answers: under 20 s, against the deploy's 60.
   - The map import from a kept snapshot (30 map pages of three tabs, 4,500 features: three times Arkona's estimated
     1,500) and the map findings pass after it: each under 10 s. They run in the background after the start, but each
     map is one synchronous transaction.

   A pass added to `UPGRADES` later is measured by the same test, with nothing to add.

### Performance

Measured in this session (the CI runner's numbers are in the `perf` job's summary):

| Operation (the perf world with its history)                     | Budget     | Measured           |
| --------------------------------------------------------------- | ---------- | ------------------ |
| The answers' pass (1,200 answers, 50,000 revisions; 399 marked) | under 5 s  | 0.32 s             |
| The slowest other start-up pass (`w5b3-same-event-occasions`)   | under 10 s | 0.82 s             |
| Every start-up pass together, the held-names recheck included   | under 20 s | 2.6 s              |
| The map import (4,500 features, 30 maps)                        | under 10 s | 0.63 s             |
| The map findings pass (4,500 features)                          | under 10 s | 0.10 s             |
| Which revisions reverted each of a page of 50 (Review)          | —          | 0.2 ms (was 0.7 s) |

### Tests

- **Identical results**: the first version of `cited` is kept verbatim in the test as the reference, and both run on
  twelve generated worlds. The worlds have answers cited in a summary, a fact's note, a point's text or settlement;
  citations later reverted; answers given with a settlement (cited only by their own revision); citations before the
  answer; revisions naming a question but touching another entity; answers reverted and given again; and answers
  already recorded. Each named case is also checked alone, with its expected result. Breaking either the revert filter
  or the own-answer exclusion fails both.
- **Migration 0028**, on an imported wiki as Arkona holds it (every migration to 0031 but 0028, the first pass recorded
  as skipped): every row is kept, the three indexes are there and serve the lookups, and the renamed pass runs, marks
  the cited answer, leaves the skipped record as it was, and does nothing more when run again.

### Consequences

- **The start cannot now block on this pass.** On a world three times Arkona's history it takes a third of a second,
  and every start-up pass together takes under three seconds. Any pass, present or added later, that takes over 10 s
  on that world fails CI.
- **Deploy:** migration 0028 adds three indexes (seconds at most, no rebuild). At the first start the pass logs
  `wiki upgrade: answers a later revision already cites marked carried out, …` with `{upgrade:
"w5b3-answers-carried-out-2", wikis, carriedOut, revisions, toDo, ms}`: the answers marked carried out, the
  revisions recorded for them, how many of the 377 are still to carry out, and its time in milliseconds. No new
  setting. **No re-import**; `IMPORT_VERSION` unchanged; `findings` not rebuilt.

### Not done

- Most of the earlier passes find little to do on the perf world (its content is written unchecked, so it holds few
  stored findings), so their budgets measure them on a quiet world. They ran on Arkona long ago. The passes that walk
  the whole wiki (overlaps, same-event pairs and occasions, escaped mentions, anchor text, answers) do their full work
  there.
- A revision undone by a revert of several at once, as other than its first target (the rest are in
  `revert_targets`, not `reverts`), still counts as citing an answer, and `mark` accepts it. The first version did the
  same, and this amendment keeps its results exactly.
- Two lookups older than W5b scan `facts` by `document_id`, which has no index: one when a document is deleted (the
  live check) or moved, one when one is retired. Each is one scan when it happens, not a subquery per row, and is left
  as it is.

## Amendment 2 (20 December 2026) — Answer and evidence identity

Owner approval, 20 December 2026 (E-19)

> the owner approved amending ADR 0144, so every target of a grouped revert counts. Flag existing questionable outcomes for the owner to inspect; never reopen them silently.

This supersedes the exception for secondary targets in amendment 1. Review, manual marking, sweep finding resolution and the citation pass use the indexed union of the direct target and every grouped target. A revision that has ever been reverted is ineligible as new evidence, including after a revert of that revert. A partial revert or correction may have changed only some words. The agent can cite the subsequent revision that actually implements the answer.

Migration 0041 records the answering revision. Agents must send the listed `answerVersion` with `mark`. The transaction checks the version, existing decision and evidence before writing. A conflict returns the current answer and version. Evidence must follow the answer in application order, even for two writes in one millisecond. The answering operation cannot carry itself out. Where the original answering revision cannot be established, require a strictly later time and exclude the answering operation.

Existing decisions stay recorded. Compute warnings when reading the current answer, including for previously accepted secondary targets and answers cited as their own evidence. Count each affected citation once, even if several reverts targeted it. Do not rerun the completed citation pass. Only the owner can set a decision back, with a reason and the `decisionVersion` shown for that decision. See ADR 0156 for the history.

## Amendment of 20 December 2026 — Paging remembered occasions (P-02)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026): write the amendment into that ADR, quoting the approval.

Review pages Different events independently of open findings and revisions. Reopening remains the owner’s action. Removing the last row of a page returns to the nearest populated page and announces the count.

## Amendment of 24 December 2026 — An answer is carried out by a related edit (TOOL-6)

The owner's decision of 24 December 2026 (brief #339, audit findings T-7 and T-21). An agent's `mark` with `carried_out`
used to check only that each cited revision came after the answer, was not the answer itself and was not reverted, so a
revision that created an unrelated place could take an answer about a person out of the owner's queue.

- At least one cited revision must have something to do with what the question lists (`relation` in
  `src/wiki/answers.ts`). The test is generous, because a sample of answers carried out on pages the question doesn't
  list found no wrong one. A revision is related when it changed a listed page, one of its lives or its person, or a
  fact, document, passage or point listed or belonging to one of them (redirects followed both ways, so a merge or fold
  counts); wrote a fact whose value is one of those pages, or on a record that depicts or takes part with one; wrote
  prose or a fact that mentions one; made, narrowed or settled a point on one; or names the question's uid in its
  summary, a fact it wrote or a point it made or settled. The once-only pass (`cited`) shares the change-to-item test
  and keeps its narrower rule.
- When none is related the mark is refused, naming what the question is about. Sent again with a `reason`, it is
  accepted, and the outcome carries `elsewhere: true` with the reason, which the Questions page shows as "Cites an edit
  elsewhere" so that the owner can set it back. A question that lists nothing needs no relation. A related mark keeps
  no reason. Existing marks are left as they are.
- The same question is not asked twice (`src/wiki/question-repeats.ts`, checked by `open_question`, so `wiki_ask` and
  a revision alike): the same words, ignoring case, spacing and punctuation, about the same pages as an open question
  are refused, naming it; as an answered one, refused with the answer unless the new question's `context` (one not the
  earlier question's) says what has changed since.

## Amendment of 25 December 2026 — A large revision, and passes after the bridge is listening (PERF-5)

Brief #398. On the deploy of 25 December the once-only pass `event-titles-undated` read in 497 ms, then wrote one
revision of 1,577 `rename_entity` operations in 62,052 ms (about 40 ms an operation) in one synchronous transaction.
The pass runs after `app.listen`, so `/healthz` went unanswered, `healthcheck.sh` got HTTP 000 and the deploy reported
failure although the release was running. The enrichment due-state rebuild that followed took 82,941 ms.

### What scaled with the wiki

Profiled on the perf world (three times Arkona's estimate: 9,000 events, 95,000 facts, 50,000 revisions), with each
event's title given a start as the live ones had, 1,500 renames took 159 s (106 ms an operation). Each rename undates
the title, which is a correction of a one-at-a-time field's start, so its loose ends (FB-146) are looked for.

| Step                                                                                                      | Before  | After     |
| --------------------------------------------------------------------------------------------------------- | ------- | --------- |
| Loose ends: the subject's facts or facts naming it (`places`), one `subject_id IN … OR value_entity IN …` | 75 s    | indexed   |
| Loose ends: phases and offices begun or ended on the old date (`find`), the same `OR`                     | 73 s    | indexed   |
| The same-event check: the dates overlapping each changed event (`candidates`)                             | 9 s     | 0.2 s     |
| The whole revision (1,500 renames)                                                                        | 159 s   | 0.8–1.1 s |
| One rename alone                                                                                          | ~100 ms | ~7 ms     |
| A revision of 20 renames                                                                                  | ~1.9 s  | ~0.1 s    |

1. **An `OR` across two indexed columns walked every live fact.** SQLite chose `facts_when` and scanned it, about 45 ms
   a correction. Both lookups in `src/wiki/loose-ends.ts` are now two indexed lookups (`facts_subject`,
   `facts_value_entity`) joined (`ofOrNaming`), with the same rows. The same fault in a plain delete
   (`subject_id = ? OR value_entity = ? OR side_entity = ?`, about 60 ms a delete) is fixed the same way.
   `test/wiki/perf5-revision-scans.test.ts` puts every statement a correction, a name correction and a delete prepare
   through `EXPLAIN QUERY PLAN`, and none may walk `facts`.
2. **The same-event check asked the date index for thousands of rows per event**, since a wide date overlaps most of
   them. The first four events a check reads still ask the index; past that (`DATES_ASKED`), the wiki's event dates are
   read once and looked up by each word of the name, the plain name and the exact date, since a pair needs two words in
   common, the same name or the same date. The words in common are counted before the ordinals are read, and a name's
   words are kept between checks. The pairs are the same either way
   (`test/wiki/perf5-sliced-write.test.ts`).

What remains follows the records a revision changes: the loose ends' passages for each correction (about 0.25 ms on
this world), the writes themselves (0.12 ms), and the same-event check's reading of the event dates, once a revision
(40–60 ms on this world, a quarter of that at Arkona's size). That last is why a revision of 20 renames takes about
100 ms here. On a world of Arkona's estimated size (3,000 events), 1,500 renames take 0.53–0.60 ms an operation, against
19.3 ms before.

### Passes after the bridge is listening

A pass in `UPGRADES` runs in `attach`, before the server listens, and stays bounded by the budgets above. A pass that
runs after `app.listen` reads in steps (`runSliced`) and **writes in slices** with `writeInSlices`
(`src/wiki/sliced-write.ts`): several revisions, each signed and summarised as the pass's ("part n"), each on Review
with Revert, sized from the last one's pace to take about 80 ms (starting at 10 operations, at most twice the last),
with a turn of the loop between them. It stops between revisions when the wiki is detached, keeping the whole revisions
already applied; the pass is recorded only when every slice is written, so the next start finds only what is left. No
revision may hold the loop for 200 ms. `event-titles-undated` and `names-links-repaired` have run on Arkona and are
left as they are; a new pass of their kind uses `writeInSlices`.

### The enrichment rebuild

It already yields: its reading is in the worker, and each turn of its loop is bounded by `SLICE_MS`. On the perf world,
with every page enriched some way back and 1,500 renames since (14,130 pages, about 44,000 open checks), it took 21 s,
1.5 ms a page, and the longest turn of the loop was 26 to 53 ms. Nothing is sliced further. Live, 82.9 s for 6,670
pages is 12 ms a page: the server's reads are slower than the runner's, but the loop stays free.

### Budgets (`test/wiki/perf/perf5.perf.ts`, the `perf` job)

- a revision of 20 event renames (after one unmeasured revision): under 200 ms (measured 95–101);
- a revision of 1,500 event renames: under 1,500 ms (942–1,051);
- a pass writing 1,500 renames in slices while `/healthz` is asked every 20 ms: every answer within 1 s (slowest
  233–282 ms), and no revision over 200 ms (longest 172–179);
- the enrichment rebuild: no turn of the loop over 200 ms (longest 44–53).

The brief asked for well under 0.5 ms an operation. On the three-times world it is 0.6–0.7 ms, so the budget is set at
1 ms; on a world of Arkona's size it is just over 0.5. The rest is per-record work, listed above, and the timing budget
is what keeps it from growing with the wiki again.
