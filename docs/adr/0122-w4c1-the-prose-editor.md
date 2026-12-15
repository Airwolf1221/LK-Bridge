# ADR 0122 — W4c.1: the test-flake tidy, and the prose editor

**Status** Proposed, 15 December 2026. The first of W4c's three PRs ("the editor, facts and new pages, and
collections"), after [ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md). Facts and new pages are W4c.2 (ADR 0123),
collections W4c.3 (ADR 0124).

## Context

The wiki is primary (ADR 0121): the owner's canon lives in it, and the owner reads it at `/ui/w` (ADR 0119). Until now
only agents could write it, through revisions. The owner decided on 14 December how the owner writes it:

- the owner edits prose, facts and new pages **directly in the reader**; regrouping (rehome, merge, fold-in, delete)
  stays with chats;
- **no edit mode**: clicking a passage edits it; saving makes a revision straight away, attributed to the owner, shown
  on Wiki review and revertible;
- formatting never breaks;
- an agent's edit made while the owner edits is shown beside the owner's version, never silently overwritten;
- the owner's own new names are **suggested** for linking, never blocked; the names gate (ADR 0114, 0117) refuses only
  agents' revisions.

The design record (docs/design/W-wiki.md) settles the rest: topic 1 (one schema), 2 (block uids), 3 (the store and
revisions), 4 C (names), 5 A (the editor on the schema), 5 C (concurrent edits) and 5 E (edit in place, pasting).

Before the editor, the suite's flakes: CI failed now and then with no change to the code, and every such failure costs
a session a rerun and a reader's trust in red.

## Decisions

### 1. The test-flake tidy

Each flake was traced to its CI run and fixed where it was wrong, never by retrying:

| Test                                     | Seen                                                              | Cause                                                                                                                                                                                      | Now                                                                                                                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test/wiki/ops3-writer-lock.test.ts`     | the zombie test saw no zombie (run 49387918905, job 152003910428) | a race: it stopped the parent with SIGSTOP and killed the child, and a parent not yet stopped reaped the child first                                                                       | deterministic: the parent forks the holder, prints its pid and `exec`s a `sleep`, so nothing ever waits for the child; once killed it stays a zombie until the parent goes. The state wait polls up to 10 s, a certainty |
| `test/snapshots-scale/scale.test.ts`     | the loop held 105 ms against 100 (run 49387918905)                | a shared runner's own pauses (GC, a neighbour's CPU), not the code                                                                                                                         | 200 ms in the suite (100 ms stays the server's target): still under the route's 300 ms, so a route that held the loop for most of its time still fails                                                                   |
| `test/f6b`, `f6c`, `f6d` `scale.test.ts` | the same kind of pause past 100 ms                                | the same                                                                                                                                                                                   | `LOOP_HELD_MS`, 250 ms, in one place (`test/f6a1/world.ts`): half the 500 ms request limit, so unsliced work still fails                                                                                                 |
| `test/snapshots/page-index.test.ts`      | a slice over 50 ms                                                | a 20 ms slice stretched by the runner                                                                                                                                                      | the evidence that the work is sliced is the yields and ticks the test already counts; a slice's length (250 ms) only guards against chunks grown far too large                                                           |
| `test/narrative/scale.test.ts`           | a stretch of 762 ms against 500 (run 48983138341)                 | the runner                                                                                                                                                                                 | 1,000 ms in the suite: the chapter check before C5 (1.23 to 1.52 s in one stretch) still fails                                                                                                                           |
| `test/f6c/scale.test.ts`, the 10% rule   | failures in runs 46032496240 and 46778843542                      | both before, or beside many other failures (46778843542 failed four shards on another branch); the rule is measured against the standard errors of repeated runs (`test/f6a1/overhead.ts`) | unchanged                                                                                                                                                                                                                |

The targets themselves (F11's 100 ms, R4 B12's 500 ms) are the server's and are not changed; the suite asserts a
bound that a shared runner can hold and that the regression each test was written for still fails.

### 2. The editor is Tiptap on the wiki's own schema

Tiptap 3.35.2 (`@tiptap/core`, `@tiptap/pm`; MIT), created with `schemaSpec: wikiSchema.spec`: the editor's structure
_is_ `src/wiki/schema.ts`, the schema the reader renders with (ADR 0119). Tiptap refuses to start if an extension names
a type the schema lacks or the schema has a type no extension covers; `ui/src/editor/extensions.ts` generates one
extension per node and mark from the schema, adding only behaviour (how each type is drawn while editing, how HTML is
read into it). Tiptap's own attribute parsing and rendering are switched off for every attribute (the schema's
`parseDOM` and `toDOM` decide), and its input rules, paste rules, core keymap and injected CSS are off.

`test/ui/w4c1-editor-schema.test.ts` proves the editor's schema and the wiki's are the same, node by node and mark by
mark (content expressions, groups, attributes with their defaults, marks allowed, flags), so the editor can produce
nothing the wiki cannot hold. Everything the schema has is editable: headings, paragraphs, lists, tables, quotes and
callouts, code, rules, emphasis (bold, italic, underline, strike, code, sub- and superscript), links, mentions, fact
references and images.

One schema change: subscript and superscript no longer exclude each other. The stored form allows both on one run,
the import produced a few, and the editor opens every block, so the schema had to accept what is stored.

The editor runs on its own `Schema` instance (equal in structure, different objects), so every command uses the
editor state's schema, never `wikiSchema`'s node types.

### 3. Edit in place

- **Clicking a passage** (not a link, with no text selected) opens the document's editor with the caret where the click
  was; "edit this document" opens it at the top. The editor is a lazily loaded chunk: the reader's own bundle grew by
  4 kB (1,024.75 to 1,028.76 kB), the editor is 452 kB (137 kB gzipped) and loads only when the owner edits.
- **Blocks**: split, join, add, delete and move (Alt+Shift+↑↓), change kind, undo and redo; tables gain and lose rows and
  columns; Tab moves between cells. **Every new block gets its permanent uid when it is made** (`b_` and 16 Crockford
  base32 characters), and a pasted copy of a block gets a new one, so the save never invents uids and the store never
  sees one twice.
- **Images**: an existing image can be moved or removed; an image pasted or dropped is refused with a line ("Images
  can’t be pasted or dropped yet: adding new images comes with the art import."), the rest of the paste kept.
- **Saving is explicit**: the Save button or Ctrl/⌘+S. One save is one revision, attributed to `owner`, summarised
  "Edited “<document>” in the reader", on Wiki review with Revert like any other. The save sends only the blocks the owner
  changed or made, the order, and the version of each block as the editor opened it.
- **An unsaved edit survives a reload** as a local draft (`localStorage`, every access in `try`/`catch` so a full or
  forbidden storage never breaks editing): reopening says "You have an unsaved edit of this document" with Go back to it
  and Discard. **Leaving** with unsaved changes asks first: the browser's own prompt on unload, and the reader's
  navigation (links, back and forward) through a leave guard in the router.
- **Refusals in words, the edit kept open**: an integrity refusal (ADR 0114) comes back as its sentences with the editor
  still open and nothing lost. **Findings are shown briefly** after a save (15 s), with the count.
- **Phone-friendly**: touch-sized controls; Save and Done on their own row, always in reach, the tools in a strip that
  scrolls sideways under them; nothing widens the page (e2e screenshot `editor-phone.png`).

### 4. Formatting never breaks: round trips and pasting

- **Round trips**: every document of the imported fixture worlds goes stored blocks → editor → stored blocks and comes
  back identical, uids included; 150 generated documents (property-based, every node and mark in random nesting) do the
  same against the schema's own form; the Markdown round trip (ADR 0113) still holds on what the editor produces.
- **Typing keeps references**: mentions and fact references survive typing on either side, split and join, deletes
  around them, undo and redo (`test/ui/w4c1-editor-editing.test.ts`).
- **Pasting is cleaned** (`ui/src/editor/paste.ts`) before the editor reads it: text, structure (paragraphs, headings,
  quotes, lists, tables, code, rules, line breaks), emphasis (including emphasis given only by an inline style, as Google
  Docs and Word give it) and links with allowed schemes are kept; every style, class, script, comment, Word's
  conditional markup and embedded object goes; unknown elements become their text; a list or table pasted into a table
  cell becomes lines; blocks inside a paragraph join it. Tested on hand-made fixtures of LegendKeeper, Google Docs, Word
  and an ordinary web page (`test/fixtures/clipboard/`).
- **The editor's own copies lose nothing**: every element it draws carries its type and attributes
  (`data-wiki-node`, `data-wiki-attrs`, `data-wiki-mark`) and where its content goes (`data-wiki-hole`), and a line break
  is wrapped so ProseMirror does not drop a trailing one. A block cut and pasted comes back as it was.
- **The CSP stays** `style-src 'self'`: Tiptap's CSS is bundled in `ui/src/styles.css` (its licence noted), nothing
  injects a `<style>` element or a style attribute, and the e2e test edits in a real browser with no CSP refusal.

### 5. Mentions and fact references

- **`@` or `[[`** opens a list of entities matched by **every name they have held** (a prefix of any name first, current
  names before former, then the reader's search), each with its type; a former name reads "formerly X". Choosing one
  stores the entity, the words written (the former name when that is what matched) and **follow its current name**, off
  by default; a mention's panel changes the words, switches follow, or removes the link and keeps the words.
- **Fact references** come from a picker over an entity's facts (by any of its names), shown as their value with its
  precision.
- Endpoints, owner-only, under `/api/admin/wiki/edit/`: `document`, `changes`, `save`, `names`, `mentions`, `facts` and
  `refs` (what references show now).

### 6. The owner's new names: suggested, never blocked

While the owner types (debounced), the editor lists the proper names its words bring in that the wiki does not know,
each with **Link to <entity>** (when one is close), **Make a stub** (a type to choose) and **Not an entity**, all
optional. Choices go in the save's revision (`create_entity` and `resolve_name`). A name left alone is saved and
becomes a finding of the new kind **`unlinked_name`** ("“Ysolde Varn” is not linked to an entity (“…”). Link it, make
a stub, or mark it not an entity."), which agents read with `wiki_findings` and enrichment works through; it closes
when a later revision resolves the name. Agents' revisions are still refused by the names gate; both sides are tested.

### 7. Concurrent edits (design 5 C)

The save fails only when another change touched a block **the owner changed** (edited or deleted) since the editor
opened it; nothing is applied, and each such block comes back with both versions and who changed it. The editor shows
them side by side: **Keep mine** (the owner's version over theirs), **Take theirs**, or **Merge by hand** (theirs pinned
beside the owner's passage to copy from). A block an agent changed that the owner left alone is brought into the open
editor as it now stands (the editor asks every 30 s and on focus), and kept by the save; a block added meanwhile stays
where it was put. Tested on the same block and on different blocks, through the store, the endpoint and the UI.

### 8. Budget

A one-block owner save with all the live checks (the passage gains a sentence with a new name, left unlinked, so the
names phase does its full work) at the 95th percentile on the fixture world at three times Arkona's size: **under
300 ms**, in the perf job (`test/wiki/perf/w4c.perf.ts`). Measured here: p50 46 ms, p95 49 ms. Opening a document for
the editor is reported beside it (p95 under 1 ms).

## Deployment

- **Migration 0013** (the wiki's) rebuilds `findings` to allow the kind `unlinked_name`, carrying every row, state and
  link forward (tested on the imported fixture world: rows identical, foreign keys and integrity checked). It runs at
  start.
- **No new settings.** The owner can edit the live wiki only when `WIKI_MODE=primary`; the trial is always editable;
  in shadow the live wiki says so and refuses saves (`WIKI_SHADOW`).
- **No re-import.** `IMPORT_VERSION` is unchanged.

## Consequences

- The owner writes prose in the reader; every save is a revision like an agent's, with the same checks (bar the names
  gate) and the same Revert.
- Enrichment gains a queue: the owner's unlinked names, as findings.
- The editor is the base W4c.2 builds the fact forms on and W4c.3 the collection page on.
