# ADR 0113 — W3a: agents write the wiki through revisions (in a trial wiki while the live one is a shadow)

**Status** Proposed, 13 December 2026 (stage W3a, the first half of W3). Builds on
[ADR 0104](0104-the-bridge-becomes-the-wiki.md) (revisions, the store, Revert), [ADR 0105](0105-w2a-structural-import-and-read-tools.md)
(annotated Markdown for reading, the shadow period) and [ADR 0110](0110-w2b2-grouping-rules-participants-and-scratch-import-loose-ends.md)
(whatever the import splits wrongly is put right with rehome and merge). Specification: [W-wiki](../design/W-wiki.md),
design 5B (annotated Markdown), 5C (revisions), 5D (agents' writes and Review). OPS1 and OPS2 took 0111 and 0112; the next number, 0114, is kept for W3b.

## Context

W2 filled the wiki and gave agents seven read tools; LegendKeeper stays the source of truth and the shadow sync keeps
the wiki in step with it. W3 is where agents start writing to the wiki. W3a builds the write path itself: Markdown in,
revisions out, structural operations, the tools, a place to try them, and the owner's Review. W3b adds the live checks
(names, identity copies, the others the design lists) and the switch-over.

While the live wiki is a shadow, agents must not write to it: the next change snapshot would re-import over their
work, or worse, their work would make the shadow comparison meaningless. They still need somewhere real to write, on a
copy of the real data, so the owner can judge the tools before the switch-over.

All of it was built and tested on fixtures and the mock only. No live bridge, LegendKeeper, Google Drive or other live
system was called.

## Decisions

1. **Annotated Markdown is read back losslessly, both ways.** The wiki's own parser (`src/wiki/mdparse.ts`) reads the
   Markdown `wiki_read` writes. Each block keeps its anchor line `<!-- b_… -->`, which may carry the block's
   attributes as JSON (its containers, an image's file, a collection, a shape) when Markdown alone cannot say them; a
   new block that needs them is written `<!-- new {…} -->`. The writer checks every block by reading it back and falls
   back (marks as HTML, then the shape attribute) until it does, so whatever the wiki writes it reads back identically.
   Two rules fell out of the property tests: Markdown's whitespace is ASCII only (a non-breaking space is text), and
   a container's opening line (`> [!NOTE]`, `> **▸ Title**`, `> **Secret**`) is a line of its own.
   `npm run wiki:roundtrip -- --wiki <file>` checks a whole wiki, read-only (exit 0 clean, 1 with failures, 2 refused).

2. **An edit is planned, never guessed.** `planEdit` turns Markdown into block operations: a kept anchor is an edit
   (only if the words changed), a block without one an insert, a new order moves (the longest run already in order
   stays), and only a section edit (a heading, or the document) deletes the blocks it leaves out. A mention resolves
   by uid, address or any name the entity has ever had (a merged entity's names lead to where it went); a name that
   finds more than one entity, or none, is refused with the candidates, never guessed. A fact reference keeps its fact
   and its written value is ignored (it is regenerated). Anchors not in the document, written twice, or from a block
   read in parts by character are refused; a table read by rows is edited by those rows, and refused if it has gained
   or lost rows since.

3. **Revisions speak in words, and the store decides housekeeping.** A preview (nothing kept) and every applied
   revision say what they change: facts as sentences, prose as a word diff (`[-old-]{+new+}`), with what depends on
   it. Housekeeping is decided at apply from the changes themselves (formatting, punctuation, link targets, small
   lower-case respellings; never a name, number, date, reference, fact or structural change); a revision that claims
   it falsely is refused (`NOT_HOUSEKEEPING`). Block content is stored in normal form. A conflict names the one block
   or fact another change touched and shows it as it is now. Authors are recorded: `mcp:<connection>/<profile>` for an
   agent, `owner` for the dashboard, `importer` for the import.

4. **Rehome and merge are revisions, and revertible.** `rehome_document` moves a document, keeping its uid; its facts
   move with it or stay. `merge_entities` folds one entity into another: documents (a clashing name told apart),
   facts (duplicates collapsed; two different values of a single-valued field contested, never chosen), names (as
   aliases), references (their words kept), links, tags, depictions, relationship participation, question and ruling
   scope; lives are merged by ordinal. The merged entity is kept, deleted, with `redirect_id` (wiki migration 0007),
   so its addresses and names still lead to the survivor. Rows outside the versioned records (tags, links, scope
   tables) are changed through recorded statements with their undo (`side_effects`), which a revert replays in
   reverse; everything else reverts through the history like any revision. Different types merge only with
   `allowTypeChange`. Tested on the backlog's cases: Salahad Desert split out of its polity, the six pages of
   Devlet-i Aliyye-i Mehraniye merged, the Canthan culture merged, each reverted (and a revert reverted).

5. **Twelve write tools.** `wiki_revision` (open, add, preview, apply, abandon, show), `wiki_edit`, `wiki_set_facts`,
   `wiki_create`, `wiki_rename`, `wiki_rehome`, `wiki_merge`, `wiki_revert`, `wiki_workstream`, `wiki_ask` (question at
   most 200 characters, sides at most 80, context at most 300), `wiki_ruling` and `wiki_guide`. A single change is
   wrapped in a revision of its own and applied; with `revision` it joins a draft. Results are short (the revision,
   its changes in words, what it created) and end with the budget line like every tool.

6. **A trial wiki, in a second file.** While the live wiki is a shadow it refuses every write (`WIKI_SHADOW`); the
   write tools default to the trial wiki, and every result says plainly that it is the trial. The trial is a copy of
   the live wiki in its own file (`WIKI_TRIAL_DB_PATH`, bootstrap, default `wiki-trial.db` beside the wiki), under the
   slug `<wiki>-trial`. The design preferred several wikis per database; a second file is chosen because every uid is
   unique across its table, not within a wiki: a clone in the same file would need a new uid for every record, so the
   trial would no longer be the live wiki's double (Markdown read from one would not apply to the other), and the
   shadow sync, the backups and the import would all have to learn to skip it. A file copy (SQLite's online backup)
   is also the fastest clone, leaves the live file untouched, and shares the image files by fingerprint for free (the
   same `image_files` rows, one image directory). The clone is written beside the trial and renamed over it, so a
   running bridge never sees half a trial; it reopens the file when its inode changes. The shadow sync holds only the
   live wiki and never touches the trial (tested). `npm run wiki:clone -- --from arkona --to arkona-trial` clones from
   the shell (the live wiki opened read-only; `--discard` throws the trial away); the dashboard clones and discards
   too. The trial is not backed up: it is thrown away and cloned again at will.

7. **The Wiki review page.** For the owner: each revision with its author, summary, changes in words, findings (W3b's;
   "No findings." until then) and state; Revert on every applied revision, a revert included; the questions a revert
   leaves where a later edit changed the same thing, with both versions, settled by keeping what stands or putting a
   block's earlier words back; housekeeping revisions grouped and collapsed; the trial's clone and discard. The page
   says what it is doing and ends each action with its result. The live wiki's revisions are listed but its Revert is
   refused while it is a shadow (only the import changes it).

## Budgets (p95, the fixture world at three times Arkona's size; CI multiplies by 2)

| Operation                                                              | Budget       |
| ---------------------------------------------------------------------- | ------------ |
| A one-block edit applied (Markdown planned, applied, said in words)    | under 300 ms |
| A revision across 50 entities (Markdown and facts, previewed, applied) | under 5 s    |
| A merge: an entity with 20 documents and 200 incoming references       | under 2 s    |
| A lossless round trip of a document of about 200,000 characters        | under 1 s    |

They are in `test/wiki/perf/w3a.perf.ts`, in the `perf` job.

## Not in W3a (W3b)

The live checks after each revision and Verified after them, among them the names check (its false-positive rate) and
the identity-copy findings; the findings column is empty until then. The switch-over itself.

## Consequences

- One new setting, `WIKI_TRIAL_DB_PATH` (bootstrap). One wiki migration, 0007 (`entities.redirect_id`, `side_effects`).
- Agents can try every write on real data now, with nothing reaching the live wiki or LegendKeeper.
- `wiki_read`'s Markdown is now a contract: the writer and the parser must stay each other's inverse
  (`test/wiki/markdown-roundtrip.test.ts`, property-tested, and `npm run wiki:roundtrip` on a real file).

## Amendment 1 (24 December 2026): an edit is compared with what its author read

[ADR 0164](0164-write1-an-agents-edit-never-puts-older-words-back.md) (WRITE-1, the owner's decision of 23 December 2026) amends decisions 2 and 3: what `wiki_read` prints carries the moment of the read (`<!-- b_… @48213 -->`), and an
agent's edit is compared with what was read at that mark, not with what stands when it arrives; a conflict shows the
passage with its new mark.
