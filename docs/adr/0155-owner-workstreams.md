# ADR 0155 — Workstreams for the owner

**Status** Proposed, 20 December 2026. Extends [live wiki views](0154-live-entity-pages.md).

## Purpose

The owner needs to see which pieces of work are open and leave a hand-off for another conversation. Review groups revisions, so it cannot show a workstream before the first revision or explain what was decided along the way.

## Workstreams

- Workstreams sits beside Review and Questions. It opens on open workstreams. All puts those first, then closed workstreams. Within each group, the latest activity comes first. Opening, journal entries, retirement, revisions, answers and feedback updates count towards activity. Quiet means seven days without activity. The agent's paged list retains its existing ordering.
- The dashboard and `wiki_workstream` share the wiki service. The server supplies the owner or the authenticated connection as actor. A workstream belongs to one wiki. Opening records the actor and time. Rename, decision, close and reopen append to the existing journal. The latest close supplies the current hand-off until reopening. Earlier notes remain in the history.
- A decision's id is its one-based position in that journal. Entries never move, even when two decisions have identical wording. Retirement adds the actor and time to that entry. The owner sees the words struck through. For agents, `show` keeps current text in `decisions`, gives ids and attribution in `decisionRecords` and lists `retiredDecisions` separately. On the owner's instruction, `retire` takes a `decisionId`. Earlier close and reopen messages are read as history. Leave missing attribution unrecorded.
- Each workstream links to its revisions on Review, questions, feedback and the entities identified by Review. Review group headings link back. Count open questions and all feedback entries. Agents can name a workstream when filing feedback. Where no workstream was supplied, count a report once per workstream identified by its linked revisions or questions.
- Use the replayable wiki stream and its pause and position handling. Changes carry workstream ids. Stable row ids preserve the owner's place and local form state protects drafts. Marking one revision, a group or all reviewed publishes the changed revision ids after the write. Review refreshes the navigation count locally too. Overview and navigation use the same count.

## Feedback and dates

Feedback initially shows observed and reproduced entries. Fixed entries have their own retest filter. Retain specific filters from older history entries. A new history key lets the owner choose Open or All again without inheriting those old defaults.

For FB-099, “after Camue 19th, 4A 628” is an unknown start or event date with an exclusive lower bound. The earliest possible moment follows the entire day. A query through that day returns false and a later query allows the possibility. Preserve the wording and keep the existing “unknown after” end convention and event references.

## Deployment and repairs

Apply wiki migration `0039_workstreams.sql` once. It adds the opener, the optional feedback association, indexes and a view for linked reports. Existing journals need no rewrite.

Deleting a block rechecks the document's grouped prose findings alongside individual block checks. A remaining passage can keep a finding open. A match on “former” needs design language in the same sentence or heading, such as archive, approved, superseded, revision, development pass or retired mechanics.

Two start-up passes run in order. Each logs `upgrade`, `checked`, `closed` and `revisions`. Each writes one revertible revision per affected wiki and records completion even if there is nothing to close.

1. `fb-098-deleted-blocks` closes findings whose cited blocks have all been deleted. For a shortened list of passages, recheck the document before closing. The log reads `wiki upgrade: closed findings whose cited blocks were all deleted`.
2. `fb-102-design-history` checks the remaining open design-history findings against current prose and closes those that no longer apply. The log reads `wiki upgrade: rechecked open design-history findings and closed stale ones`.

## Amendment of 20 December 2026 — Workstream replies (E-16)

Owner approval, 20 December 2026

> Where a finding proposes changing an ADR, the owner has approved it (20 December 2026)

Mutations acknowledge the workstream, state, summary and any affected decision id. The agent’s
`show` returns ten recent revisions by default, `revisionTotal` and, when needed, `next.revisionAfter`.
Repeat `show` with `revisionAfter` and optionally `limit`. Keep attribution, stable journal positions,
retired decisions and the full dashboard view.
