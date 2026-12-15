# ADR 0127 — W4c.6: unresolved points are not questions

**Status** Proposed, 15 December 2026. The sixth part of W4c, in the same PR as W4c.3–W4c.5
([ADR 0124](0124-w4c3-collections.md), [ADR 0125](0125-w4c4-sections-in-place.md),
[ADR 0126](0126-w4c5-review-for-the-wiki.md)), with its own commits. It records the owner's decision of 15 December 2026.
It changes [ADR 0108](0108-w2b-images-backups-and-import-refinements.md) amendment D (the import's "Unresolved
Material" items become points, not questions), [ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md)
(the Questions page shows only questions) and [ADR 0120](0120-w4b1-fiction-in-the-wiki.md) (an unresolved fact cites a
point; the import's mononym question stays a question, about that point). Design topic 3A's "explicitly unresolved"
status is kept; what it cites changes.

## Context

The live wiki had **1,309 open questions**, nearly all made by the import: every item of a page's "Unresolved Material"
section became an open question on the page's entity (ADR 0108, amendment D). They are not questions. Most record what
the canon has not established ("Whether her patience survived the second life"), and nobody is waiting on the owner to
decide them. Mixed in with them, the questions that really are the owner's to decide (an agent's `wiki_ask`, a revert's
overlap, a date a calendar change could not keep, the import's mononym surnames) were lost. The owner decided: unresolved
points are not questions.

## Decisions

### 1. The rule

- **A point records what isn't established; a question asks the owner to decide.** Never invent past a point; ask when
  the work needs it settled.
- **A point** (`u_…`) belongs to its entity. It holds its words, the facts or blocks it concerns where known, and who
  recorded it and when (its revision). It is **open**, **settled** (with what settled it, the revision that settled it,
  and the ruling, if one) or **withdrawn** (the revision that recorded it was reverted).
- **A question** stays for what the owner must decide: an agent's `wiki_ask`, a revert's overlap, a calendar change, and
  the import's own specific questions (the mononym surnames). A question may be **about a point**, and the owner's
  answer can settle it.
- **An explicitly unresolved fact cites a point, never a question.** `facts.question_id` is gone; `facts.point_id`
  takes its place.

### 2. Through revisions, each revertible

Four operations, in any revision (`wiki_revision`, and the tools that build on it):

| Operation                                   | What it does                                                             | Reverting it        |
| ------------------------------------------- | ------------------------------------------------------------------------ | ------------------- |
| `record_point {entity, text, items}`        | records an open point on the entity, about the facts or blocks named     | withdraws it        |
| `edit_point {point, text}`                  | rewords it                                                               | puts the words back |
| `narrow_point {point, items, text?}`        | sets the facts or blocks it concerns (and its words, if they narrow too) | puts them back      |
| `settle_point {point, settlement, ruling?}` | settles it with what settled it                                          | opens it again      |

- Only an open point is edited, narrowed or settled.
- `answer_question` gains `settles`: the answer also settles the point the question is about, in the same revision, so
  reverting the answer opens both.
- `open_question` gains `point`: a question about a point. Its entity is what the question is about unless items say
  otherwise.
- `set_fact` takes `point`. Written the way it was before W4c.6, `question` is still read: it cites the point that
  question is about (or became). A question about no point gets one, as the migration gives them: a point is recorded
  with the question's words on the fact's subject, and the question is about it.
- Settling a point does not change the facts that cite it. The same revision sets them as canon now has them.
- Merging entities or facts carries their points with them. Deleting an entity counts its points among what still
  refers to it.

### 3. The migration (0017), on the data as it stands

1. **Every question the import made from "Unresolved Material" becomes a point** on its entity, with the same words,
   items and history: the import's revision recorded it, at the same time.
   - An answered one becomes a settled point: the answer is its settlement, and the answering revision settled it (a
     statement is added to that revision so its revert opens the point).
   - The question row stays, marked `became_point`, so older revisions that name it still read. It is no longer listed
     or counted as a question, and it cannot be answered.
   - "The import's questions from Unresolved Material" means: questions the import's revisions opened (author
     `importer`, kind `open`) that no fact of the same revision cites. The mononym questions are cited by their surname
     fact in that revision.
2. **The mononym questions and every agent-asked question stay questions.** Where an unresolved fact cites one, now or
   in its history, a point with its words is recorded on its entity, the fact cites the point, and the question is
   about the point.
3. **The facts' recorded states** (`changes`) name the point where they named the question, so a revert puts back the
   point a fact cited.
4. `facts.question_id` and its index are dropped.

No record is lost and nothing is re-imported. A re-run of the import finds each converted item by its question's uid and
makes nothing twice. `IMPORT_VERSION` is unchanged.

**Counts.** The live wiki before: **1,309 open questions** (the owner's count). After, nearly all are points. The bridge
logs the live counts once at start ("wiki: unresolved points and questions …": `becamePoints`, `openPoints`,
`settledPoints`, `openQuestions`). Only the mononym surnames, the agents' questions, the revert overlaps and the
calendar's questions remain questions. The fixture world, imported with a page's "Unresolved Material" (three items) and
a mononym surname, then given the owner's answer to one item, an agent's question cited by an unresolved fact, and an
agent's plain question (`test/wiki/migration-0017.test.ts`):

|                                    | Before 0017 | After 0017                                                          |
| ---------------------------------- | ----------- | ------------------------------------------------------------------- |
| Open questions                     | 5           | 3 (the mononym's, the agent's two)                                  |
| Answered questions                 | 1           | 0 (it became a settled point)                                       |
| Points                             | —           | 5: 4 open (two items, the mononym's, the agent's fact's), 1 settled |
| Unresolved facts citing a question | 2           | 0 (both cite a point)                                               |

### 4. Where they show

- **The entity page's tab is "Unresolved"**: its points and its lives' points (open, then settled with what settled
  them), and, apart from them, the open questions for the owner about it, its facts, passages or points, with a link to
  the Questions page.
- **`wiki_entity`** returns `unresolvedPoints` and `openQuestions` separately. A question about a point names it, and a
  fact's line names the point it cites.
- **The Questions page**, `wiki_open_questions` and Review's open-question count show only questions. A question about
  a point shows the point, and the answer settles it unless the owner unticks "My answer settles the point".
- **An as-of answer**: an unresolved fact whose point is open reads "unresolved point u_…: its words". Once the point is
  settled, the fact is judged as written. The live checks' bound reads the same way.

### 5. Tools

- Agents record, reword, narrow and settle points in revisions (the four operations).
- `wiki_set_facts` takes `point` (cite one) or `pointText` (record one with these words and cite it).
- `wiki_ask` takes `point`.
- The owner's fact form (W4c.2), on "Explicitly unresolved", offers the open points of the fact's person and lives to
  cite, or "A new point…" with its words. It no longer opens a question.

### 6. `wiki_guide`

- `overview` gains the line: "A point records what isn't established; a question asks the owner to decide. Never invent
  past a point; ask when the work needs it settled."
- `canon` and `findings` say the difference.
- `operations` lists the point operations.
- `nightly` and `enrichment` say to work within an entity's points, settle one only when canon or the owner's answer
  settles it, and ask about one only when the work needs it settled.
- Both topics also say to check the order of two dates with `calendar_date` rather than assuming the order of the
  months: Kumikas opens the year, and Camue is its twelfth month. An enrichment chat asked about Kupran Heights because
  it assumed Kumikas comes after Camue.

## Consequences

- The owner's questions are the owner's again: the Questions page and Review's count show what waits on a decision.
- What is not established stays visible on each entity, and agents see it before they write (`wiki_entity`), so they
  work within it instead of inventing past it.
- The import report counts points (by page) and questions apart.
- Not included: a button for the owner to settle a point directly on the Unresolved tab. The owner settles one by
  answering a question about it, or an agent does in a revision. Either can be reverted.
- Migration 0017; no new setting; no re-import.
