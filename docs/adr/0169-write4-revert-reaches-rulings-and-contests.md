# ADR 0169 — WRITE-4: Revert reaches rulings and contests, and says what it couldn't put back

**Accepted, from the owner's decision of 23 December 2026** (the audit of how canon is written, findings 5, 8, 9 and
14): Revert puts back everything it can, and says in plain words what it couldn't. **Reverting an answer withdraws its
ruling.** Issue #302. Amends Revert (W3a, [ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md)) and the
withdrawal of questions by a revert (W4h, [ADR 0147](0147-w4h-what-the-third-round-of-agents-found.md)). One migration
(0056), no start-up pass, no new setting.

## Context

A revert went through the journal for most records, but not for three operations that wrote directly: `create_ruling`,
`open_contest` and `settle_contest`. Reverting a settlement left the contest settled and said “nothing needed putting
back”; reverting the opening of one left it open with no facts; reverting an answer that became a ruling reopened the
question but left the ruling standing, so answering “blue”, reverting, then answering “green” left both rulings, and an
agent could still cite the first.

A revert also put every old value through today's rules, so one value that no longer fitted (its field converted to
pages, its rule tightened) refused the whole revert, passages included. The Review page's “Put the earlier version
back” showed the passage as it stood when the revert ran, labelled “now”, and its button overwrote whatever stood there
later. And some reverts of reverts were refused for a problem that the state they restore already had: a folded page
keeps its own name, and a deduction may cite a source retracted before.

## Decisions

1. **Contests go through the journal.** `open_contest` inserts its contest as a side effect (the same statement the
   merge's contests use), so a revert settles it and keeps the row; `settle_contest` settles as a side effect, so a
   revert opens it again. The revert's report lists each contest it opened or settled (`contests`), and its words say so.
2. **Reverting the revision that made a ruling withdraws it.** That is an answer that became a ruling, and also the
   owner's own `wiki_ruling`, since a revert puts back everything it can. A withdrawal is a row of its own
   (`ruling_withdrawals`, migration 0056: the ruling, the reverting revision and when), written as a side effect, so
   reverting the revert takes it away and the ruling stands again. A withdrawn ruling:
   - is kept, with its words and scope;
   - can't be cited again: a fact, an image's authority or an image note that newly cites it is refused, saying when
     and by which revision it was withdrawn. A record that already cited it keeps it, and may be edited otherwise;
   - no longer holds up deleting a page in its scope (the owner's page, the delete operation and a revert's removal
     plan count standing rulings only), and no longer supersedes the ruling it superseded;
   - is marked `withdrawn` (`by`, `on`, a note) in `wiki_entity`'s rulings and `wiki_why`'s, and a question whose
     ruling it was says `rulingWithdrawnBy` (a badge on the Questions page).
     What already rests on it (a fact citing it, an image's authority, an image note) stays, and the revert lists it for
     the owner (`rulings[].restingOnIt`, and in its words).
3. **An old value that no longer fits leaves that fact, asking.** Before a fact goes back, its old state is checked
   against its subject's type today. If it no longer fits, the fact is left as it stands, a question quotes the old
   value and says why it no longer fits, and everything else goes back. The report lists it (`notRestored`) and its
   words begin “Reverting r_… (partly: not everything could go back)”.
4. **“Put the earlier version back” shows what stands now.** A revert's overlap question shows the record as it is
   today (`now`), with a token of it (`nowVersion`); the dashboard sends that token back (`seen`), and putting the
   earlier version back is refused (409, `CONFLICT`) if the passage has changed since, with its words now. Without a
   token, the passage as the revert left it is what was shown.
5. **On a revert, a problem the state being restored already had doesn't stop it.** The integrity check, for a revert,
   lets a reference to a record, a fact's subject or owning document, or a document's page stand when that record was
   already deleted, merged away or retracted just before the earliest revision the revert reverts. Any new problem is
   refused as before.

## Consequences

- A ruling whose revision was reverted before migration 0056 stays as it is: nothing stored is rewritten. A later
  ruling can supersede it. (Amended on 25 December 2026, below: one made by an answer is withdrawn by a start-up pass.)
- A partial revert leaves a question per fact it could not put back; the owner settles it as any overlap (keep what
  stands, or change the fact by hand).
- The overlap question reads the record when it is listed, not only when it was asked.

## Tests

`test/wiki/write4-revert-reaches.test.ts` (contests both ways; the ruling withdrawn, refused as a citation, shown as
withdrawn, holding nothing up, restored by reverting the revert, and the second answer's ruling standing alone; a
converted field, a merge made before the conversion and a tightened rule; the question showing the passage now and
refusing a changed one; a fold and a deduction reverted twice), `test/admin/wiki-review.test.ts` (a stale version
refused, 409, with the words now), `test/ui/w4c5-review.test.tsx` (the dashboard sends the version shown and shows the
refusal), and the migration lists in `migration-0015` and `migration-0028`.

## Amendment of 25 December 2026 (WRITE-4b, issue #423): rulings of answers reverted before this

**The owner's decision of 25 December 2026**, answering the question the review of #415 left: “When an answer was
reverted before this change, should the ruling it made be withdrawn too?” Yes.

- A once-only start-up pass (`write4b-reverted-answers-rulings-withdrawn`, in `UPGRADES`, so before the server listens)
  withdraws every ruling made by an answer (a revision with `answer_question`: an agent's answer or the owner's on the
  Questions page) whose revision is reverted by a revert that stands (applied, and not itself reverted), and that has no
  withdrawal yet.
- It makes **one revision per wiki**, by `bridge (write4b-reverted-answers-rulings-withdrawn)`, on Review with Revert.
  Each withdrawal is a side effect of that revision, with the same undoing as a revert's, and names it, not the old
  revert, since that is what withdrew it. Reverting it puts every ruling back; the revert's report lists them
  (`standAgain`, “put back the ruling … it stands again”), as does any revert of a revision that withdrew rulings.
- What rests on a ruling stays, as above; the revision's words list it per ruling. Questions, answers, facts, prose and
  scopes are unchanged, no ruling is deleted, nothing is made due for enrichment and no finding is raised.
- A ruling recorded with `wiki_ruling` whose revision was reverted before 0056 is **left standing**: the decision covers
  answers only. The pass counts them (`rulingsLeft`, with their uids in `left`) for the owner to decide.
- Its start-up line gives the rulings checked, those withdrawn (`withdrawn`, `rulings`), the revision (`revisions`,
  empty when there were none) and those left. The rulings are few, so it needs no sliced write.

Tests: `test/wiki/write4b-reverted-answers.test.ts`.
