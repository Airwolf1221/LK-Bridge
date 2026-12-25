# ADR 0168 — FB-149: search covers fact notes, roles and open unresolved points, artwork last

**Accepted, from the owner's decision of 23 December 2026** (in the triage session for FB-149): search covers fact
notes, fact roles and the text of open unresolved points, each hit marked by where it was found, and artwork (image)
names are ranked last. The owner's words: “I agree with all of that, and your recommendations”. Issue #286, part 2 of
FB-149 (part 1, #284, made a cut list say so and page with `offset`). Amends what `wiki_search` covers (W2a,
[ADR 0105](0105-w2a-structural-import-and-read-tools.md); W3b, [ADR 0114](0114-w3b-live-checks-names-questions-and-the-switch-over.md)).
One migration (0055), no start-up pass, no new setting.

## Context

An agent replacing a character's old name for the owner (live bridge, build 1.0.2, 23 December 2026) found at least
eight further uses in fact notes, a participant's role and open unresolved points that `wiki_search` could not return
at all, and told the owner twice that nothing was left. Its fact results were also mostly artwork names, which pushed
the facts it needed past the limit. `facts_fts` indexed a fact's value only; points had no index; facts were ordered by
rank alone.

## Decisions

1. **A second facts index, not a wider one.** `facts_fts` stays the value index: the names checks and name lookups
   match it as “a value” and must not start matching notes. Migration 0055 adds `facts_extra_fts` (columns `note` and
   `role`, external content over `facts`) and `points_fts` (`text`, over `points`), with insert, update and delete
   triggers like `facts_fts`'s, and fills both from what is stored. Deleted facts stay out of the first; only open
   points are in the second, so a settled or withdrawn point leaves it and a revert that opens it again puts it back.
2. **A fact hit says where.** Search queries the value index and each of `note` and `role` on its own (FTS5 column
   filters), takes each fact once at its best rank, and says `matchedIn` (`value`, `note`, `role`; several when more
   than one). A note or role hit carries a `snippet` of that note or role, the words in brackets (the reader's marks in
   the reader).
3. **Open points are a list of their own,** `points`: each with its uid, its entity (uid, name, short description) and
   a snippet, with the same `limit`, `more` and `offset` as the other lists. Settled and withdrawn points, rulings,
   questions and findings stay out of search.
4. **Artwork last.** Facts whose subject is an image entity are ranked after every other fact hit. They are still
   returned and still counted in `more`; there is no option to leave them out (ranking last was the decision).
5. **The words that teach it.** `wiki_search`'s description and the guide's `finding` topic say what search now covers
   and that a phrase is used nowhere else only when every list is checked and every list `more` names is paged.
6. **The reader** shows the point hits (“Unresolved points”, each opening its entity's page, counted and paged as the
   other kinds) and, on a fact found outside its value, “found in the note” or “found in the role” with the snippet.
   A name or alias whose note or role matched is listed among the facts, since the names list matches names' words only.

## Consequences

- An agent replacing a name finds its uses in notes, roles and open points in one search, and is told where each was.
- Two more FTS5 indexes, about the size of the notes, roles and open points' words; each write of a fact or point
  keeps them in step through triggers.
- The facts list now gathers its hits from two indexes and groups them, rather than reading one index in rank order;
  search's budget (ADR 0104, `test/wiki/perf/budgets.perf.ts`) measures it.
- Left out, as the brief says: an option to leave artwork out, searching settled or withdrawn points, rulings,
  questions or findings, and the per-call scan of every document's scope.

## Tests

`test/wiki/fb-149-search-covers.test.ts` (a note, a role, an open point and not a settled one, points paged, artwork
last but counted, the reader's lists), `test/wiki/migration-0055.test.ts` (filled from stored rows; triggers on insert,
update, settle and reopen, retract and delete), `test/ui/dash10-search-ui.test.tsx` (the reader's “Unresolved points”
and “found in the note”), and the migration lists in `migration-0015` and `migration-0028`.
