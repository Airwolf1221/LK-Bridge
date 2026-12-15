# ADR 0124 — W4c.3: collections

**Status** Proposed, 15 December 2026. The third part of W4c, after [ADR 0122](0122-w4c1-the-prose-editor.md) (the
prose editor) and [ADR 0123](0123-w4c2-facts-and-new-pages.md) (facts and new pages). It goes out in one PR with W4c.4
([ADR 0125](0125-w4c4-sections-in-place.md)) and W4c.5 ([ADR 0126](0126-w4c5-review-for-the-wiki.md)), each part with its
own commits.

## Context

The design record's topic 4 C asks for collections: the owner's own groupings of entities, beside the structure the
wiki has of itself (types, containment, membership). The owner decided on 14 December that **collections are made by the
owner in the reader**, and that **a chat may make or change one only when the owner asked in that conversation**.

Collections are not canon. They say nothing about the world; they are how the owner keeps the world to hand ("the
duellists", "everything in the Salahad"). So no canon check runs on them, and no finding comes of them. But they are the
owner's work, so each change is a revision, on Wiki review, with Revert, as every other change to the wiki is.

## Decisions

### 1. What a collection is

A collection has a **title**, a **description**, and one of:

- a **list**: entities in the owner's order, each with an optional **note** (shown beside it);
- a **saved query** over Browse's filters: type, race, naming culture, life state, member of, hide stubs, and words in a
  name. A saved query is read **as of the reader's date**, as Browse is: the members change with the date.

Collections live in the wiki (`collections`, migration 0015), one wiki's at a time: the trial's and the live wiki's are
separate. A list keeps entity uids; an entity merged since is read as the one it went into (shown with the name it was
listed under), and an entity deleted since is counted as "no longer in the wiki", never silently dropped from the list.

Browse gains the words filter to serve the saved query (and Search's "Save as collection"): every word must be in the
entity's display name or in any name or alias it, or one of its lives, has had.

### 2. Revisions, not canon

Three revision operations: `create_collection`, `change_collection` and `delete_collection`. Each records the
collection's whole state before and after (`collection_changes`), so a revert puts back exactly what was there.

- A change names the **version** it was made on. A change on an older version is refused with the collection's name and
  "changed while you had it open": the owner reads it again and makes the change again. Never overwritten.
- A revert of a collection change that a later revision has changed since is refused, naming that revision, as any
  other revert is; reverted together, newest first, they go back.
- No canon check runs, no finding is raised, and the revision's words say what happened ("makes the collection “Rivals”,
  a list of 2"; "changes the collection “Rivals”: reordered; notes on Tarek Voss").

### 3. In the reader

Where the wiki is writable (the trial always, the live wiki once it is primary):

- **Save as collection** on Browse (the filters shown) and on Search (the words and the type);
- **Add to collection** on an entity's page (in the sidebar's Add): its lists, each with Add or "already in it", a note,
  and **A new list with …**;
- the collection's own page: **Edit title and description**, **Edit the search** (a saved query's filters), **Delete**;
  on a list, each entity's **note**, **↑**/**↓** to reorder, and **Take out**;
- a **Collections** section in the reader's navigation: every collection, a list with its count, a saved search in
  words; **New list**.

A collection's page shows each entity with its type and the facts its header shows (race, culture, life state, as of the
date), a hundred at a time. Where the wiki is not writable the pages are read only.

Each save is one owner revision, and the page says it is on Wiki review with Revert.

### 4. The tool

`wiki_collection` (actions `list`, `read`, `make`, `change`; a change can add, remove, reorder, note, change the query,
or delete). Its description says that reading is always allowed and that **make and change are only for when the owner
asked in this conversation**, never on the agent's own initiative or to organise its own work. It works on the trial,
and is refused on the live wiki while it is a shadow, as the other wiki tools are. A short note in `wiki_guide`'s
structure topic says the same.

**Primary mode**: `wiki_collection` is added to ADR 0121's tool table as **kept** (group Collections), for its rule;
the count becomes 18 kept and 110 withdrawn. Its stage in `bridge_info` is W4c.

### 5. Not in this part

The Wiki review and Wiki questions pages' default wiki (asked for here on 15 December) is not changed here: W4c.5 rebuilds
Review for the wiki and carries the choice in the address, which replaces that fix.

## Deployment

- **Migration 0015** (`0015_w4c3_collections.sql`): two new tables, nothing else. Every record the wiki holds is carried
  forward untouched; tested on the imported fixture world.
- **No new settings.**
- **No re-import** (`IMPORT_VERSION` unchanged).

## Consequences

- The owner can keep working sets of entities in the reader, and an agent can read them ("what's in my Rivals list?").
- An agent can make a collection when the owner asks it to, but its description and the guide tell it not to on its own;
  every such change is on Wiki review with the agent's name, and revertible.
- A saved query costs a Browse read when opened; a list costs one header read per entity shown (a hundred a page).

## Tests

- `test/wiki/w4c3-collections.test.ts`: a list made, read in order with notes and header facts, reordered, noted, added
  to; an old version refused; a merged entity followed; a saved query in words, following the date, changed or turned
  into a list; no canon changes or findings; make, change and delete reverted (and the reverts reverted); a revert
  refused when changed since, and reverted together.
- `test/wiki/migration-0015.test.ts`: on the imported fixture world at schema 0014, every table row for row, the
  database clean, then collections made, read and reverted.
- `test/wiki/w4c3-collection-tool.test.ts`: the tool's description says when; make, read, change and delete on the trial
  by the agent; refused on a shadow.
- `test/admin/w4c3-wiki-collections.test.ts`: the endpoints (owner only, refused in words while a shadow, a 409 on an
  old version, the trial).
- `test/ui/w4c3-collections-ui.test.tsx`: Browse saved as a collection, its page and the Collections list; Add to
  collection on an entity's page and "already in it"; reorder, note and take out as owner revisions; a refused change;
  read only.
- `test/e2e/reader.spec.ts`: the same in a real browser on the trial, at desktop and phone width.
