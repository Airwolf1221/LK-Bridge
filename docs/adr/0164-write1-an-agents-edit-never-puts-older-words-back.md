# ADR 0164 — WRITE-1: an agent's edit never puts older words back over newer ones

**Proposed, from the owner's decision of 23 December 2026** (the audit of how canon is written, finding 1; issue #299).
Amends [ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md) (decisions 2 and 3: how an edit is planned and
what a conflict is). No migration, no start-up pass, no new setting.

## Context

A revision recorded the version of each record it touched when the write _arrived_ (`Revisions.add`), not when its
author read it. `wiki_read` gave no version and `wiki_edit` took none, so a single write was always based on what stood
at that moment, and an agent sending back a document it had read before the owner changed it put the older words back:
a whole-document section edit also deleted the passages added since. On the live wiki 34 agent edits had put a passage
back to exactly the words before the edit in front of it, and 11 passages were deleted within six hours of another
agent adding them. The owner's editor sends its own bases (`owner-edit.ts`) and was safe already. Two chats on one
connection have the same author, so nothing based on authors or connections can tell them apart: only what was read
can.

## Decisions

1. **What an agent reads carries a mark of when.** Every anchor `wiki_read` prints carries the wiki's
   `application_seq` at the moment of the read, after its uid: `<!-- b_… @48213 -->`. Every fact and unresolved point
   `wiki_entity`, `wiki_as_of`, `wiki_why` and `wiki_search` show by uid carries it too (`f_…@48213`, `u_…@48213`).
   Agents send anchors back untouched, so they still never handle versions (design 5C). Every wiki tool takes a uid
   with or without its mark (`src/wiki/read-marks.ts`, `stripMarks`); the marks of one write call are held for that
   call while its operations are added. The marks are only ever written into an agent's read and into a conflict's
   answer (the `MarkdownContext.readMark` option): never into stored text, exports, search, the reader's Markdown or
   fiction word counts (the parser takes the mark off the anchor, `Anchor.mark`, before anything else reads it).

2. **An edit is compared with what its author read**, taken from the history at that mark: the state a record had at
   the mark is the `before` of the first change after it (every version is kept in `changes`), or the record as it is
   when nothing has changed it since. For each passage sent (`planEdit`, with `read`):

   | Sent, compared with what was read | Passage now, compared with what was read | Done                                       |
   | --------------------------------- | ---------------------------------------- | ------------------------------------------ |
   | the same                          | anything (deleted included)              | left as it is now                          |
   | changed                           | the same                                 | the edit is applied                        |
   | changed                           | changed                                  | **the whole edit is refused** (`CONFLICT`) |

   A passage sent changed that already says what it sends (the agent's own earlier edit, sent again) is left too: no
   words are put back. A passage left out of a section edit is deleted only if the earliest read of the edit showed
   it (it was in the document at the smallest mark sent) and it has not changed since; one added since is kept; one
   changed since refuses the edit. Moves are worked out against the order that was read (each passage's place at its
   mark), so another change's moves stand and only the author's own are made. The refusal is the existing `CONFLICT`
   answer: it names each passage, says why, and shows it as it now stands with the mark of that moment
   (`<!-- b_… @48230 -->`), so the agent can redo its change on it and send it back.

3. **Facts and points.** A uid sent with its mark is based on its version at the mark (`ReadHistory.versionAt`), so
   changing, retracting or editing a fact changed since the read is refused the same way. Unresolved points carry no
   version column; a point's base is a fingerprint of its words, state, settlement, ruling and items, and one changed
   since the mark (a recorded side effect on it after the mark) is refused. Before this, the second of two drafts
   editing a point won, untold; now it conflicts.

4. **A write's answer gives the new marks** of what it changed (`marks`: `b_…@48214`, `f_…@48214`, at most 100), so an
   agent's next edit from the same read is not refused because of its own last one.

5. **Text with no mark** (from a chat that read before this was deployed, or an agent that drops it) is accepted where
   nothing it touches has changed in the last 24 hours (`UNMARKED_WINDOW_MS`); otherwise it is refused, saying it
   carries no mark, to be read again, and showing the passage with its mark. A section edit without a mark never
   deletes a passage added in the last 24 hours. A one-block edit by `block` takes the mark given with the uid
   (`block: b_…@48213`).

6. **Drafts.** The mark sets the base when an operation is added, not when the draft is applied (as every base
   already was). A draft retiring a document, or deleting an entity, also records what it holds (its live passages; an
   entity's and its lives' live facts and passages), and conflicts if either gained some since the operation was added
   (or since the mark given with its uid).

## What it does not do

It does not merge two changes to one passage word by word, does not touch the owner's editor, and does not repair the
past cases. Three paths stay as they were, because their text is not a read sent back: a description written whole
(`wiki_edit` with `entity` and `description`, sent without anchors), new documents (`planMarkdownNew`), and the fiction
tools' chapter saves. The service's own `planMarkdown` compares with the document as it stands unless asked
(`asRead`), as the import, the start-up passes and the tests that build edits by hand expect.

## Budgets

On the performance world (`test/wiki/perf/w3a.perf.ts`, CI multiplies by 2): a page of `wiki_read` with its anchors
marked under 100 ms; a one-block edit from a marked read, compared three ways and applied, under 300 ms (W3a's budget);
the ~200,000-character document sent back as read after another change to it, every passage compared with the history
at its mark, under 1 s (W3a's round-trip budget).

## Consequences

- An agent that reads, waits while the owner edits, and sends the document back no longer undoes the owner's words or
  deletes the owner's new passages; it is refused only where both changed the same passage.
- A read is a contract with a moment: the guide's markdown topic says so in a sentence.
- Tests that edited unmarked text of blocks they had just made now read through `wiki_read` first (or give the mark),
  as an agent must.
