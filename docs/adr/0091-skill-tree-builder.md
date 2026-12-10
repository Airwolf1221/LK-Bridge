# ADR 0091 — T1: the Skill Tree Builder

**Status: Superseded** by [ADR 0098](0098-system-mechanics-retired.md) (R1, 9 December 2026). The System mechanics were removed from the bridge; this record is history, and the code and documents it links to are at commit `d82e812`. The status it had before:

**Status** Accepted for T1, 3 December 2026. T2 (agents fill typed blanks) and T3 (publish to LegendKeeper) are not
built; this ADR records what they need from T1.

## Context

Skill graphs (ADR 0088, ADR 0089) are engine definitions: identity, kind, currency, scope, roots, nodes and edges,
checked by `loadGraph` and identified by a digest. Writing one by hand does not scale to a Combat tree of thousands of
nodes. The owner needs to draft a tree visually, lay it out Path of Exile-style, leave typed blanks for agents to fill
later, and see every rule hold as they go, without anything reaching LegendKeeper.

## Decisions

1. **Drafts live in the bridge's database, per project.** Migration `5600_skill_trees.sql` adds `skill_trees`
   (identity, kind, currency, scope, rule set, groups, revision), `skill_tree_regions`, `skill_tree_roots`,
   `skill_tree_nodes`, `skill_tree_edges`, `skill_tree_layout` and `skill_tree_revisions`. Being in the one database,
   they are in every `sqlite3 .backup` and the off-site copy; a test restores a tree from such a copy. Nothing in T1
   calls LegendKeeper.

2. **Definition, annotations and layout are separate.** The definition is exactly the engine's
   (`toDefinition`), in canonical order (roots and nodes by id, each edge's ends sorted, edges sorted), so neither
   the layout nor the order things were placed in changes the digest. Annotations are the builder's own: regions,
   each node's region, status (`blank`, `drafted`, `approved`), intent, content author and approval. Layout is
   positions, groups with concentric orbits, orbit slots, labels and colours. Tests move, group, snap, relabel and
   recolour a tree and check the digest is unchanged; a definition change does change it.

3. **The engine's own rules are the check.** `loadGraph` is refactored into an examiner that either throws at the
   first broken rule (as before: `loadGraph` is unchanged for every caller) or records each one (`inspectGraph`).
   `checkDraft` runs it with the tree's rule set (`skills-v2` by default, `skills-v1` selectable), then adds the
   builder's own: reachability by the engine's path rules (`structuralRoutes`, shared with `purchasePaths`), unknown
   regions, and what is still incomplete. A blank is **incomplete, not an error**: an empty Mastery is checked with a
   placeholder option, and a blank node counts for connectivity. A System node may have no links (it is granted, not
   bought). The digest is reported only once the tree is complete. `pathsTo` gives the cheapest cost of a node from
   each root, by the same rules.

4. **Autosave with an optimistic lock, and a history to go back to.** Every save names the revision it read; a stale
   one is refused (`409 REVISION_CONFLICT`) and the dashboard shows the conflict rather than overwriting. A gzipped
   copy of the whole draft is kept at most once per `SKILL_TREE_HISTORY_INTERVAL_SECONDS`, on every checkpoint, and
   before every restore or import, up to `SKILL_TREE_HISTORY_MAX` per tree. Restore and import-over are confirmed.
   `SKILL_TREE_MAX_ELEMENTS` bounds a tree. The three settings are in `src/config/registry.ts`.

5. **Exchange format `lk-bridge.skill-tree/1`.** An export holds `definition` (the engine's, with its digest when
   complete), `annotations` and `layout` as separate parts. An import takes that, or a bare engine definition (its
   nodes with content become approved, the rest blank, laid out in rings). Before a file replaces a tree, the
   dashboard shows `POST /skill-trees/import/preview`: the file's tree and its check, read exactly as the import
   reads it, saving nothing; the owner then replaces or cancels.

6. **The canvas is Canvas 2D, not WebGL.** One canvas drawn in world coordinates under one transform; only what is in
   view is drawn; stat nodes are batched into one path per colour; labels only when zoomed in; hit-testing uses a
   grid index. Measured in Chromium (`test/e2e/skill-tree.spec.ts`) on a 1600×1000 window with 3,020 nodes, 6 roots
   and 4,210 links all in view, on the (shared, headless) test machine over two runs: a full redraw takes a median
   4.4–7.6 ms (p95 7.1–12.6 ms), and the median frame while panning is 16.7 ms, i.e. 60 frames a second, with the
   occasional slower frame (frame p95 16.8–50 ms). WebGL would add a second rendering path for no measured need. On the bridge, the
   autosave of that tree takes about 100 ms and its check about 30 ms (`test/skilltrees/scale.test.ts`).

7. **The dashboard does not import the bridge's code.** `ui/src/skilltree/model.ts` mirrors the draft's shape and
   holds every edit as a pure function (undo keeps the old drafts); the rules are only ever checked by the bridge,
   whose answer comes back with each save. A test runs the bridge's check on drafts the dashboard's operations made.

8. **Read-only mode** (`?mode=view`) is the same page with no palette and no editing, and saves nothing: the start
   of a viewer.

## T1.1: stat nodes with several effects, and the centre anchor

9. **A stat node holds a list of effects.** The engine always allowed any number on a node; the builder read the first
   and wrote one. The form (`StatForm`) now edits a list (target, flat or percent, value, stack group; add and remove)
   and the node's one price. Targets are shown by name (`apRate` as “AP recovery rate”, `staRate` as “STA recovery
   rate”, `SKL_HP/AP/STA` as “HP/AP/STA maximum”) and stored by the engine's id. The automatic label joins the effects
   (`+1 INT, +10% AP recovery`); a label the owner wrote is kept, and one written by the first version (raw ids) still
   counts as automatic. A stat node whose effects include one the form cannot show (an ability target) is left as it is
   by the form and by “Apply to a selection”. Existing single-effect nodes need no migration, and nothing changes on the
   bridge: the content already allowed up to 64 effects, and the export, import, history and digest take them as they are.
10. **The form resets by value, and one node applies as you go.** `useEffect(() => setC(initial), [initial])` threw away
    every edit, because callers build `initial` afresh on each render. The form now starts again only when its scope (the
    selected node or nodes) or the saved configuration changes by value. For one node a valid change is written at once
    (consecutive edits within two seconds are one undo step); an invalid one shows its problem and is not written. For a
    selection the explicit “Apply to N stat nodes” stays, and so does the stamping tool's “Use this stat”.
11. **A centre anchor.** A node's or root's layout may be attached to a group's centre: `centre: true` with `group` set
    and no orbit or slot (migration `5610_skill_tree_centre.sql`; a draft saved before has `false`, so none is migrated).
    At most one element holds a group's centre and it must be one of that group's own; the bridge refuses a layout that
    breaks either (`400 INVALID_INPUT`). Dragging a node within the snapping reach (36) of a free centre snaps it there;
    the inspector's “Group placement” offers “Place on the slot”, “Anchor to group centre” and “Detach”. Changing a
    group's orbits leaves the centre node where it is; moving the group moves it too; dragging it alone moves the whole
    group (it is the group's handle, and covers the group's own, so its inspector also has “Select its group”).
    Duplicating a group (or a cluster that includes the node) brings the centre node along as the centre of the copy;
    deleting the node leaves the group; removing the group detaches the node. Layout only: the digest never moves, and
    the export's layout part, the history and an import carry the anchor.

## What T2 and T3 need, and where it is

- **T2 (agents fill typed blanks).** A typed blank is a node with `status = 'blank'`, a category (ability,
  improvement, signature, system, Mastery), a region and the owner's `intent`. An agent's write sets `content`,
  `content_author`, `content_at` and `status = 'drafted'`; only the owner sets `approved`. The write goes through the
  same optimistic lock (`revision`), so an agent never overwrites the owner's edit, and the history keeps what was
  there. T2 must add the agent tools, their scope and an approval queue; the data model needs no change.
- **T3 (publish and load).** `skill_trees.lk_resource_id`, `published_digest`, `published_revision`,
  `published_at` and `skill_tree_nodes.lk_ref` (the engine's own `lkRef`) are reserved. Publishing must require a
  complete tree (a digest), go through the governor with If-Match, and record the digest published. The exchange
  format is what T3 can load from.

## Open

- Region labels default to the attribute keys (STR, AGI, END, INT, MND); their display names are the owner's to set.
- Duplicate ids cannot be stored (a primary key); the engine's duplicate rule is still reported when a draft is
  checked without saving (an import preview).
