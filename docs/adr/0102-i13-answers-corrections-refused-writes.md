# ADR 0102 — I1.3: questions the owner can answer and action; clean-up writes LegendKeeper accepts

**Status** Proposed, 11 December 2026. Builds on [ADR 0097](0097-i12-deciding-sweeps-legacy-dates-cleanup.md) (deciding
sweeps, questions, the clean-up), [ADR 0099](0099-c1-1-edits-on-formatted-text.md) (one span editor, Edit and apply) and
[ADR 0101](0101-a1-recheck-multi-page-findings.md) (Run this check now).

## Context

The owner's findings of 11 December:

- **A question could not be actioned.** "Mehrana's MSO crisis and Nahla's MSO support": four passages on four pages
  state an episode another page withdraws. The answer is "the withdrawal stands; correct all four", but the pane's
  Answer only ticked passages, the item then had no Fix, and nothing told the next sweep to file the corrections.
- **A side citing another page showed no passage.** The withdrawing page does not name the subject, so its passage was
  not in the subject's context, and the report kept the side without it.
- **"Dismiss" read as "this is fine"**, while the bridge treated it as "never again".
- **The Ayullid Caliphate - Polity clean-up failed with INVALID_CONTENT**, a dead end, and its item list held junk
  ("Original Non-current Sources Retained", "Original Ak-Orda The", "History Legacy Source") made of headings and of
  words joined across lines.
- **"Run this check now"** read the snapshot and the bridge's own writes only, so an edit the owner made in the app
  did not count.

## Decisions

1. **Three answers to a question**, each an owner decision recorded with the owner's words (`inconsistency.answered`
   in the audit log, `answer.kind` in the item and in `ownerAnswers`):
   - **This side is right** (per side, with an optional note): the other sides' passages lose. Each losing passage is
     its own **correction row** (`inconsistency_corrections`: pending, fixing, corrected or changed), with **Fix…** and
     **Edit and apply…** pre-filled with any correction an agent filed. The item reads **answered: awaiting
     corrections** and its subject goes to the front of the sweep queue.
   - **Both stand: not a conflict** (with a note): decided Not a conflict.
   - **Something else** (free text): the owner's words are the instruction. The item stays answered, the subject goes
     to the front, and the next sweep acts on the text.
2. **The next sweep files the corrections.** `inconsistency_report` takes `answering` (the answered item's key): the
   report is linked to it, its basis is `owner` and the basis checks are skipped (the owner decided), and its
   corrections fill the item's rows. A report naming a passage that is not awaiting a correction is refused
   (`NOT_AWAITING`); an unanswered item (`NOT_ANSWERED`) or another subject's (`OTHER_SUBJECT`) likewise. A duplicate of
   an answered item's report says to pass `answering`. The owner's answers beat every other rule: `rules` in the context
   begins with that, and `inconsistency_decisions` gives, per answered item, the question, the answer, the passages still
   awaiting correction and what to do.
3. **The item closes when every losing passage is settled**: corrected (its Fix or Edit and apply job succeeded and was
   read back) or **changed** (its passage id is no longer on the page as indexed: the owner edited it in the app). A
   "Something else" answer closes once the reports it prompted are settled. A failed correction leaves its row pending,
   with the error and, where LegendKeeper refused a block, which block.
4. **Cite any current-canon passage.** A passage is resolved by its global id anywhere in current canon (the `pageId`
   hint first, then every page in scope), not only among the subject's passages. A passage off current canon (archived,
   Legacy, Design References, non-current) is refused (`PASSAGE_NOT_CANON`). A question needs at least two sides, each
   with a passage: a side never stands without one.
5. **Dismiss is gone.** **Not a conflict** (with an optional note) is never raised again, by the rules or by an agent.
   **Not now** closes the item until one of its passages changes; then it may be raised again. Both have tooltips saying
   so. Every existing Dismissed decision and report becomes Not a conflict (migration 5760); the API still accepts
   `dismissed` and records it as Not a conflict.
6. **Clean-up writes LegendKeeper accepts.** Every edit's output, from every planner (the clean-up's cuts, Edit and
   apply, the chronology prose fix, the consistency Fix), passes one normaliser before it is sent
   (`src/text/normalise.ts`): adjacent runs with the same marks merged, empty runs and empty containers dropped, rule
   separators left dangling by a cut (at the start or end, or beside another rule) dropped unless the page had them that
   way, and the result validated against the editor's rules (`run.emptyText`, `container.empty`). Unsupported blocks are
   never dropped. A block that would still be refused is not sent: the write stops with the block and why.
7. **A refused write is never a dead end.** When LegendKeeper (or the check above) refuses a clean-up write for its
   content, the proposal is open again with the block and why (`refused`, audited `cleanup.refused`), the error says
   "LegendKeeper refused block X: why. Edit and apply it, or Accept again.", and Edit and apply's draft always holds the
   refused blocks. Proposals that failed with INVALID_CONTENT before this release are reopened by migration 5760 with
   that reason.
8. **Item accounting is per block.** The items a removal would lose are found line by line within each block; heading
   text is not an item (a section's headings are what is removed, not what is lost); words are never joined across
   lines; items are de-duplicated. The Ayullid junk cannot arise.
9. **Run this check now counts the owner's app edits.** Before running, it reads live the finding's own page, the pages
   it involves, the pages written since and the pages LegendKeeper lists as updated since the snapshot (up to
   `AUDIT_RECHECK_MAX_PAGES`); above that cap it takes a change snapshot of those pages first. The result says which.

## Consequences

- Migration 5760: `inconsistency_corrections`; `inconsistency_reports.linked_item`; the `not_now` and `answered`
  decisions and the `not_now` report state; `cleanup_proposals.refused`; Dismissed rewritten as Not a conflict; failed
  INVALID_CONTENT proposals reopened.
- Linked reports are hidden from the list (their corrections show on the answered item), except under a "Something
  else" answer, where they are the follow-ups.
- "Run this check now" may cost a list of updated pages (up to 30 reads of 100) and the live reads, or a change
  snapshot: P1, through the governor, like the re-check.
- No new setting.
