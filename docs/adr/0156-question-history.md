# ADR 0156 — Finding earlier answers

**Proposed, 20 December 2026.** Extends ADRs 0114, 0144 and 0154.

The owner could only see the last 20 answers and 100 open questions. Keep the answering cards and give each list its own page of 50 and a total. Link directly to one question from Workstreams regardless of the saved filters.

The admin route and `wiki_open_questions` use the same filters and wiki service. Count and select with the same predicates before applying the offset. Break date ties by question id in the same direction. Show the newest answers first and retain the agent queue’s oldest-first default. Group profiles by the connection shown in Review. Match literal text in either field. The dashboard includes both local calendar dates by sending an inclusive start and the exclusive start of the following day.

Wiki migration 0040 links questions to entities directly and through facts, points, documents and passages. It also adds an append-only log of owner resets. In one transaction, save the owner’s reason, time and previous outcome including its evidence, then clear the current mark. Key history to the answer time as well as the question so a replacement answer starts afresh. Earlier resets deleted their evidence and cannot be reconstructed.

Use the existing replayable question events and list position handling. Keep filters and offsets in the history entry. Live reads keep the current page and keyed rows. Only an explicit filter or sort change returns the answered list to its first page. Keep draft answers and reset reasons out of browser history.

## Amendment 1 (20 December 2026) — Inspecting reverted evidence

Owner approval, 20 December 2026 (P-11)

> P-11: shows "1 of 2 cited revisions later reverted" on an answer, in the Questions table and in agents' history. It reuses E-19's shared check.

The Questions table and `wiki_open_questions` show the same warning on the current answer. Expand it to follow the original change, each revert and its overlap questions. A warning leaves the decision in place. The owner can set it back with a reason. A stale reset cannot remove a newer decision. Preserve the previous evidence and warning in the reset log.

Migration 0041 ties outcomes and resets to the answering revision as well as the answer time. An answer given again within one millisecond starts afresh. For earlier answers, use an unambiguous matching journal entry where available. Otherwise retain the existing time association, scoped to that question. A new answer always has its own revision identity.

## Amendment 2 (20 December 2026) — Related questions (P-06)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

With `questions: "related"`, `wiki_entity` uses the shared question filters and migration 0040’s
`question_entities` for the subject and its lives. List up to 50 open matches and quote the three
most recent answers. Count the rest. Include matched records and passage ids, any ruling and the
carry-out state. Pass `historyFilter` to `wiki_open_questions` for history, with `state: "open"`
for the open list. A question matching several records appears once. Keep points separate under
ADR 0127. A similar answer about another life cannot settle a point.

## Amendment of 20 December 2026 — Evidence before answering (P-01, E-25)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026): write the amendment into that ADR, quoting the approval.

Open and answered rows share named evidence. Link to available records, label deleted ones in plain text and retain unmatched ids for copying. Settling the entire point remains a separate unticked choice. A failed refresh leaves the editors mounted with a retry message. No draft goes into navigation history.
