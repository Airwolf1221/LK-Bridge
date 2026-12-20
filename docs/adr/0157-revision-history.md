# ADR 0157 — Revert safety and application order

**Proposed, 20 December 2026.** Extends ADRs 0113, 0119, 0121 and 0126.

## Reverting a journal entry

Keep reverse replay within the apply transaction. Each new side effect records its selection and before and after values. Compare the current record with the last result and the original state before reversing its statements. Skip a record already restored. Leave any other difference alone and raise a revert overlap. A point includes its scope and a question includes its withdrawal. Reversing an entry records the change actually made, so the revert can itself be reverted. Treat an older entry as an overlap unless the recorded values establish what its inverse would change.

## Migration 0041

`revisions.application_seq` is the global application order within one wiki database. SQLite assigns the next integer in the apply transaction, on first transition to applied or verified or insertion in either state. Verification preserves it. A rollback leaves no allocation. Drafts and abandoned revisions have no sequence. Public revision UIDs and foreign keys stay unchanged. Use the sequence for grouped replay, Review, sweep change detection and later-edit checks.

For existing history, order by application time and then by the first recorded change. A missing time or a tied group lacking change order has `order_uncertain` set. The row ID gives a stable final tie-break. Review labels approximate order.

`revision_entities` stores the subjects of changes to entities, facts, documents and passages, including both owners when a document moves. Keep each life and its person at the time. Review filters and lists, Workstreams and sweep change detection share this relation. Display names and links still lead to today's records. For earlier changes, use before and after images, looking up the document and person at that point in the change log. Flag a contribution inferred from present ownership when history is missing.

The migration builds these indexes and the answer identities in ADRs 0144 and 0156. It makes no canon edits and needs no start-up pass.
