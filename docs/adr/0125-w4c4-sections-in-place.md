# ADR 0125 — W4c.4: a section edited where it stands, and the editor's panels at the caret

**Status** Proposed, 15 December 2026. The fourth part of W4c. It **amends [ADR 0122](0122-w4c1-the-prose-editor.md)**
(the prose editor), decision 3 ("Edit in place") and decision 7 (concurrent edits), and checks
[ADR 0123](0123-w4c2-facts-and-new-pages.md)'s fact forms against the same rule. It goes out in one PR with W4c.3
([ADR 0124](0124-w4c3-collections.md)) and W4c.5 ([ADR 0126](0126-w4c5-review-for-the-wiki.md)), each part with its own
commits.

## Context

W4c.1 opened the **whole document** for editing when the owner clicked a passage. On a long document that is the wrong
size of thing: the page turns into an editor from top to bottom, the owner loses their place, and a save sends the
order of every passage, so an agent's change anywhere in the document can meet the owner's save. And what the editor
asked or offered (the `@` and `[[` suggestions, the mention panel, the link panel, the fact picker, the new names)
appeared **after the document**, below the editor, which on a long document is a long way from where the owner was
writing. The owner tried it on the live wiki and asked for both to change.

## Decisions

### 1. Clicking a passage edits its section, where it stands

- **The section** is the deepest heading section the clicked passage sits in: from its heading to the next heading of
  the same or a higher level, so its subsections come with it. **Clicking a heading** opens its own section. **Before
  the first heading**, or in a document without headings, it is the clicked passage alone; passages added after it in
  the editor are saved after it. One function (`sectionOf`, ui/src/editor/sections.ts) says it, for the reader (from
  the page as drawn) and the editor (from the blocks it opens) alike; it is in its own small module so the reader's
  bundle doesn't carry the editor.
- **Only that section becomes the editor, where it stands.** The section's passages make way for it; the rest of the
  document stays as reading text above and below. The page doesn't jump: the passage clicked is kept where it was on
  the screen (within a few pixels; tested in a real browser at the foot of the fixture world's largest document).
- **"Edit the whole document"** stays, as an explicit button: in the hint under the tabs ("Click a passage to edit its
  section, or edit the whole document"), and on the editor's toolbar while a section is open (asking first when there
  are unsaved changes).
- **The toolbar sticks under the reader's own header**, never behind it (the header's height is kept in a CSS
  variable, as it wraps on a phone).

### 2. A section's save touches only the section

- The save sends the section's passages alone: its order, the blocks changed or made, the base version of each, and its
  **neighbours as it was opened** (`section: {after, before}`: the passage before it and the one after it, null at the
  document's start or end).
- **Passages outside the section are never moved, deleted or sent.** A passage in the order that is neither in the
  section's base nor new is refused in words ("outside the section being edited"). The whole-document save is
  unchanged.
- **Placement**: new and moved passages are placed against the section's own passages that kept their place (the
  longest run in order); when none did, against the neighbours, the first after `after` if it still stands, else before
  `before`, else at the document's end. So a passage an agent added beside the section, or a neighbour deleted
  meanwhile, never sends the owner's passages elsewhere.
- **Tested** on the store (test/wiki/w4c4-sections.test.ts): a section save leaves every passage outside it exactly as
  it was, including passages an agent changed meanwhile; moving within the section; adding after a passage before the
  first heading; replacing the section's passages; a gone neighbour; a refused outside passage; a conflict. And through
  the UI over the 112-passage fixture document (test/ui/w4c4-sections-ui.test.tsx).

### 3. Drafts, the leave guard, conflicts and live updates per section

- **Drafts** are kept per section: under the document's key and the section's first passage
  (`lkb.wiki.draft:<wiki>:<document>#<first passage>`), with the section as it was opened. The reader lists each ("You
  have an unsaved edit of a section of this document", Go back to it), and going back reopens **that** section. A
  draft whose section's first passage has gone opens the whole document, saying so.
- **The leave guard** is the editor's, so it guards the section open.
- **Live updates** ask for the section's news only: changes to its own passages, and passages added inside its span.
  Changes elsewhere are left to the reading text, which shows them when the section closes.
- **A conflict appears at the passage in conflict**, inside the editor, just after the passage (a widget the editor
  draws there), with the side by side and Keep mine, Take theirs, Merge by hand, as W4c.1 had them. A passage the owner
  deleted has no place in the text, so its conflict is shown above the text, as before.

### 4. Everything the editor asks or offers appears where the owner is writing

- **The `@` and `[[` suggestions, the mention panel, the link panel and the fact picker float at the caret** (the
  mention panel at the clicked mention), placed from the editor's own coordinates: below, flipped above when there is
  no room below, kept inside the window on every side (a panel taller than either side scrolls inside it), and placed
  again as the caret moves, the page scrolls or the window changes size. One component (`Floating`,
  ui/src/editor/floating.tsx) and one rule (`placeAt`) do it for all of them. Where there is no layout (a test's
  document) a panel stays in the page's flow.
- **The new names**: a count on the sticky toolbar ("3 new names") opens the list beside it. Choosing a name scrolls to
  its words and highlights them (a decoration, mapped through edits, cleared when the list closes).
- **Closing a panel gives the caret back** to the text.
- **W4c.2's fact forms behave the same way**: a form opens where the fact was clicked and, if it opened past the
  window's edge, comes into view by the least scroll there is, below the reader's header.
- **Tested in a real browser** with the caret at the end of the fixture world's largest document ("A history of Arka",
  eight eras of fourteen passages): every one of these opens inside the window, on a desktop and on a phone, and
  nothing widens the page (test/e2e/reader.spec.ts; screenshots `section-suggest.png`, `section-names.png`,
  `section-phone.png`).

### 5. Three faults of W4c.1, fixed on the way

- **The suggestions never had their keys.** The editor passed a key hook for the suggestions' arrows, Enter, Tab and
  Escape, but nothing called it: Enter split the passage instead of choosing the entity (the browser tests had only
  clicked an option). The hook now runs before any keymap; tested with Enter in jsdom and in the browser.
- **After a save, the editor's base took in passages it didn't hold**, so a passage another change had added meanwhile
  would later read as one the owner deleted. The base is now only the passages the editor holds.
- **Closing a panel left the focus on its button**, so typing went nowhere.

## Deployment

- **No migration.** Nothing stored changes: a section's save is a revision like any other owner save.
- **No new settings.**
- **No re-import.** `IMPORT_VERSION` is unchanged.
- The editor's chunk is 460 kB (140 kB gzipped), loaded only when the owner edits; the reader's bundle carries the
  section rule only.

## Consequences

- On a long document the owner edits a section and keeps their place; an agent's changes elsewhere in the document never
  meet the owner's save.
- Drafts made by W4c.1 (under the document's key alone) are still listed and reopen the whole document.
- What the editor asks for is where the owner is looking, on a phone too.
