# ADR 0132 — W4e: retiring documents

**Status** Proposed, 15 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) and the design record's topics 3
(revisions and revert) and 5 (the toolset).

## Context

The wiki could fold a document into another, rename it, rehome it and delete a whole entity, but it could not remove one
document. The enrichment needs to: the import made about 116 Index documents from LegendKeeper's routing pages
(`import_documents.routing`, shown last as "LegendKeeper index"), which say nothing once what they list is linked from
the entity itself; and clean-up empties documents, such as the four "Sensory Crisis Interval" documents on Bailu's
crisis events.

## Decisions

### 1. The operation

- A raw operation, `retire_document {document, redirect?, facts?: {to}}`, in a revision like any other. `wiki_delete`
  takes a document (`document`, or `documentName` with `entity`) as well as an entity, with `redirect`, `factsTo` and
  `preview`. Only an entity's document is retired; a wiki-level document is refused.
- **Soft.** The document row is marked deleted (one recorded change); it and its blocks stay in history. It leaves the
  entity's tabs, the reader, search and as-of answers, which already skip deleted documents. Its uid answers "“Name” of
  Entity (d_…) was retired, by r_…: Revert on Wiki review restores it", and an operation on one of its blocks is refused
  with the same words.
- **Typed links** (`links.to_document`): refused while any point at it, unless `redirect` names another live document
  or the owner entity itself; then each is re-pointed by its natural key (the new key added unless it exists or would be
  a self-link, the old one removed), recorded as side effects. A link to a document of the same entity that the
  redirect makes a link to the entity itself is absorbed, and the preview says so.
- **Owned facts** move to `facts.to` (another live document of the same entity) or, by default, to the entity; each
  move is a recorded fact change.
- **Points and questions** citing its blocks keep the item; the preview lists them, and the reader shows them as "in a
  retired document".
- **Open findings** on its blocks are resolved (never dismissed), reason "document retired".
- **Routing documents**: the preview warns, never refuses, about entities the document mentions that the owner does not
  otherwise reach: no typed link either way, no entity-valued fact either way, no shared relationship, no mention in the
  owner's other live documents (its own, its person's and its lives').

### 2. How: the blocks are left alone

Deleting every block made the largest fixture document (15,600 blocks) take about 870 ms: the FTS deletes, a change
row per block and its JSON. Instead the blocks are left as they are (not deleted, their history unchanged) and only the
document is marked. Readers of blocks already join their document and skip a deleted one (search, impact, as-of,
mentions); the blocks' rows in `refs` are lifted by one side effect whose undo puts back the exact rows. Retiring the
largest document of the 3× perf world takes p95 126 ms (budget 300 ms); the preview 17 ms.

### 3. Revert

The revert is the ordinary three-way merge: the document comes back with its blocks and their uids (never touched), the
refs rows are restored, the links re-pointed back, the facts back on the document. The restored blocks are checked
again as if their prose had changed, so a finding that still holds is raised again (an `unlinked_name` resolved as
"document retired" is re-examined) and one that no longer holds is not. A later edit elsewhere on the entity does not
block the revert: only blocks of the document changed after the retirement count as later users. Reverting the revert
retires it again.

### 4. The reader

A document's menu (Document ▾) offers **Retire this document**: the same preview in words, what moves, what is
re-pointed and where (a choice of redirect, the entity first, when links need one), where the facts go, what is kept and
resolved, and for a routing document what is not otherwise reached; confirmed, made as one owner revision, revertible on
Wiki review. Only when the wiki is writable.

### 5. The guide

`structure` places retiring beside fold-in and delete; `enrichment` says to retire a routing document once everything it
points to is reached (the preview's list empty, or what is left deliberately left), and emptied documents the same way;
`operations` lists the operation. `bridge_info` names `wiki_delete`'s document form among the newest (stage W4e).

## Consequences

- No migration, no new setting, no re-import, `IMPORT_VERSION` unchanged. Tested on the imported fixture world: a
  routing document retired and reverted, every table equal after.
- The routes inventory gains `POST /api/admin/wiki/edit/retire`.
- Known edges, accepted: a later merge or delete of an entity mentioned only in a retired document does not re-point
  the mention there (its refs were lifted; the revert of the retirement brings them back as they were, and the names
  check then sees them); a shadow re-import's `update_document` could un-delete a retired document, but LegendKeeper is
  frozen in primary, so no re-import runs.

## Not done

- Purging a retired document for good.
