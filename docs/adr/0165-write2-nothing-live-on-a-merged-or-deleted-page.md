# ADR 0165 — WRITE-2: nothing live sits on a merged or deleted page

**Proposed, from the owner's decision of 23 December 2026** (the audit of how canon is written, findings 2, 3, 11 and
13; issue #300). Amends [ADR 0113](0113-w3a-agents-write-the-wiki-through-revisions.md) (what a revert leaves) and
[ADR 0132](0132-w4e-retiring-documents.md) (restoring a retired document). No migration, no start-up pass, no new
setting: the live wiki holds no document on a merged or deleted page today.

## Context

The rule is that nothing live ever sits on a page, or in a document, that is deleted or merged away. Four routes broke
it. A revert of a page's creation asked about the passage the owner had rewritten since, then deleted its document and
page anyway, because it treated everything the reverted revision made as going, including what it had just decided to
leave. A draft's new document or question landed on a page merged away after the draft was written, and a revert of a
retirement put the document back on the merged page. Reverting a page's creation left a later point, tag, link, question
or list entry on the deleted page, and the preview showed no overlap. And a retired document brought back kept the
references its retirement had lifted, as its words stood then, so a mention the revert removed still held a page up,
and a mention of a page deleted since raised nothing.

## Decisions

1. **One list of what sits on a page** (`src/wiki/holdings.ts`, `pageHoldings`): its facts, documents (its description
   among them), lives, the passages and facts that refer to it, other entities' facts naming it, open questions naming
   it, its open unresolved points, tags, typed links from and to it, the lists it is an entry of and the rulings that
   name it. Deleting an entity, a revert and the integrity check all read it. Deleting an entity (without a redirect)
   now takes it out of every list, as it already took its tags (the plain delete did so already); Revert puts it back.

2. **A revert decides what it removes before it removes anything** (`removalPlan`). A record the reverted revision
   made goes unless later work stands on it, to a fixed point: a passage or fact left behind a question counts, so its
   document stays, and a document that stays keeps its page. A page kept keeps its own name facts and, for a person,
   its lives. Later work on a page is everything in the list above that a revision applied after the reverted one put
   there (questions, points and rulings by their revision, tags and links by recorded side effects, list entries by
   collection changes); what the reverted revision or an earlier one put there, a revert of a revert re-merging a page
   included, is not. A revert's own question from an earlier try at the same revert is not later work either: it is
   withdrawn, with its reason, when the revert takes the page away. The question asked names the revisions that put
   later work there, in the preview too.

3. **Documents and questions follow a merge.** `create_document` and `open_question` on a page merged away (once or
   several times) put the document or question on the page that survives, and the answer says so (`followed`); on a page
   deleted outright they are refused. A revert's own question about a merged page is on the page that survives; one about
   a page deleted outright names it in its details only. A revert that brings back a retired document puts it on the
   page its own was merged into, under a name free there (as a merge names it), and says so (`restored[].onto`); if its
   page was deleted outright, the document stays retired and the revert asks, naming the deletion.

4. **A document brought back has its index rebuilt from its words** (`reindexDocument`, a recorded side effect, so a
   revert of the revert undoes it), once everything else is back.

5. **The live integrity check refuses anything live on a page that is gone**: a page the revision deletes or merges
   away may hold no document, open question, open unresolved point, tag or typed link, nor (unless merged, since lists
   are read through a merge) any list entry; a document the revision writes is on no deleted page; a question, point,
   tag, link or list entry it makes, or puts back through its side effects or collection changes, is on none; a
   document it brings back refers to nothing deleted. A revert that would break the rule is refused like any other
   revision, naming what is in the way (reverting the revert of a point after its page was deleted, say).

## Consequences

- Reverting a page's creation never strands later work. Answering the passage's question "keep" or "put it back" leaves
  the document and page standing; reverting the revert puts back everything it took.
- With the live checks on, a revert whose undoing would put a link or tag back on a page merged away since (the journal
  undoes each record by itself) is refused, naming it, instead of leaving it there: revert the later merge first, or
  both together.
- The random edit-and-revert test (`test/wiki/write2-nothing-on-deleted-pages.test.ts`) checks after every step that
  nothing live sits on a deleted page.
- Out of scope: older history entries (WRITE-3) and what Revert says about rulings and contests (WRITE-4).
