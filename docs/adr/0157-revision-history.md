# ADR 0157 — Revert safety and application order

**Proposed, 20 December 2026.** Extends ADRs 0113, 0119, 0121 and 0126.

## Reverting a journal entry

Keep reverse replay within the apply transaction. Each new side effect records its selection and before and after values. Compare the current record with the last result and the original state before reversing its statements. Skip a record already restored. Leave any other difference alone and raise a revert overlap. A point includes its scope and a question includes its withdrawal. Reversing an entry records the change actually made, so the revert can itself be reverted. Treat an older entry as an overlap unless the recorded values establish what its inverse would change.

## Migration 0041

`revisions.application_seq` is the global application order within one wiki database. SQLite assigns the next integer in the apply transaction, on first transition to applied or verified or insertion in either state. Verification preserves it. A rollback leaves no allocation. Drafts and abandoned revisions have no sequence. Public revision UIDs and foreign keys stay unchanged. Use the sequence for grouped replay, Review, sweep change detection and later-edit checks.

For existing history, order by application time and then by the first recorded change. A missing time or a tied group lacking change order has `order_uncertain` set. The row ID gives a stable final tie-break. Review labels approximate order.

`revision_entities` stores the subjects of changes to entities, facts, documents and passages, including both owners when a document moves. Keep each life and its person at the time. Review filters and lists, Workstreams and sweep change detection share this relation. Display names and links still lead to today's records. For earlier changes, use before and after images, looking up the document and person at that point in the change log. Flag a contribution inferred from present ownership when history is missing.

The migration builds these indexes and the answer identities in ADRs 0144 and 0156. It makes no canon edits and needs no start-up pass.

## Amendment of 21 December 2026 · One guard per record per revision

The owner approved consolidating guard images within a revision. Group statements by their exact selection query and parameters, even when edits to different records interleave. The first entry keeps the rows before the first edit and after the final edit. Later entries keep the selection and a hash of their own before and after rows. Keep every forward and inverse statement permanently in order. The hash never authorises a revert.

Revert compares the current record with those two endpoints once for the whole group. A later edit matching an intermediate value still raises an overlap. Other groups can revert independently. Reverting the revert restores the final values through its own journal.

After migration 0048 and the enrichment checks, the once-only `side-effects-slim` upgrade applies the same representation to existing journals. The rewrite and its completion marker share a transaction so an interrupted pass can retry from the original rows. The report records revisions, groups, slimmed entries, bytes saved and unreadable entries. Expect zero unreadable entries. A malformed statement is left in place and counted.

## Verified authorship of revisions (FB-120)

The owner requires verified provenance for enrichment citations and rejects unverifiable legacy citations. Wiki migration 0049 adds the creating and applying connections and a marker for drafts edited by more than their verified creator. MCP supplies the stable PAT ID or OAuth family ID from the authenticated request. A refreshed credential in the same family retains that identity. The author label remains available for display.

Opening a revision fixes its creator. Adding, removing or replacing operations through another connection, or without a verified connection, permanently marks the draft as having other contributions. Applying a draft records its applier separately in the application transaction. Preview rolls back, and reading or verifying a revision preserves both identities. A revert is a new revision with its own creator and applier. Existing revisions retain unknown provenance. The migration makes no canon edits.

## Amendment of 25 December 2026 · Older journal entries and new columns (WRITE-3)

The owner agreed this on 23 December (the audit of how canon is written, findings 4 and 15). Revert reaches for ever.

**Entries written before #216.** Before 20 December the journal kept each statement and its inverse with no rows before
and after. Such an entry is now read from its statements (`src/wiki/side-effects-legacy.ts`), every form the old code
wrote: plain updates of a record by its key, a key column re-pointed, rows removed and put back, a contest opened, a
question's withdrawal reason, and the mentions of a retired document's passages. A statement says what it wrote, so a
record still holding exactly that, with nothing now where a move would put it back, is reversed, and the reverse is
checked to have taken effect. A record already as the reverse would leave it is skipped. Every old entry of one record
in a revision (a point with its scope, a question with its withdrawal and reason, a contest by id or by uid) is reversed
together or not at all, latest first, inside a savepoint. A later value matching one between two of its statements is
an overlap, as with the new journal. Never guess: anything else is left alone and the owner asked. The question names
the tag, link, point, question, finding or contest, the pages concerned (on the question) and what it would have
become, never an internal id; Review's revert preview says the same. A statement in no form read here is refused, as
before. Old entries are read better when a revert needs them, never rewritten: no migration, no start-up pass.

The forms come from the code before #216, not today's. An old revert journalled every inverse without looking, so in a
revision that was itself a revert, an insert that may have done nothing (`INSERT OR IGNORE`, or `WHERE NOT EXISTS`, as
for links) can't be told from one that added the row: someone may already have put it back. Its row is left in place
and the owner asked; the question says the old journal can't tell whether that revert added it or found it already
there. A forward revision's inserts always happened (the old code checked before journalling them) and are reversed as
above.

**A new column.** Revert compares a record's rows now with the rows an entry recorded, but only over the columns the
entry recorded. A column added to `points`, `questions` or any journalled table later is not part of what an earlier
entry changed, so it no longer makes every earlier revert refuse. Entries written since #216 otherwise behave exactly as
before.
