# ADR 0098 — R1: System mechanics retired

**Status** Accepted on merge (R1, 9 December 2026). Supersedes [ADR 0085](0085-progression-ledger.md),
[ADR 0088](0088-skills-native-adapter.md), [ADR 0089](0089-skills-v2.md), [ADR 0091](0091-skill-tree-builder.md) and
[ADR 0092](0092-skill-tree-agent-suggestions.md), and [PLAN.md amendment 32](../PLAN.md#amendments-7-november-2026).

## Context

The bridge carried the mechanics of Arkona's System: the progression engine and its ledger, Skills System Records
written to LegendKeeper, the Skill Tree Builder and agents' suggestions for its blank nodes. The owner is redesigning
the System's mechanics from scratch and wants the bridge back in the state it was in before any of them, with nothing
left behind: no dormant engine, no flag and no compatibility layer.

The System itself stays in Arkona's lore. Pages about it, in-world uses of the word ("The Elysaria System",
System-origin history) and the pack's ordinary rules are untouched; only the bridge's machinery goes.

**The last commit that contains the System mechanics is `d82e812`.** Anything removed here can be read there.

## Decision

### What was removed

- **Modules:** `src/progression/` (the engine, rule sets, the ledger reader and writer, the Skills native adapter,
  its guards, journal and checkers) and `src/skilltrees/` (the T1 builder's model, storage, history and the T2
  suggestions).
- **MCP tools (ten):** `progression_read`, `progression_plan`, `progression_commit`, `progression_reconcile`,
  `read_system_ledger`, `append_system_ledger`, `skill_tree_list`, `skill_tree_nodes`, `skill_tree_node` and
  `skill_tree_suggest`. The tool list is 90 by default (was 100), 124 with every tool (was 134) and 213 with the
  per-operation tools (was 223); the tools version changes with it.
- **Shared code's System branches:** the Skills write fence (`skillsFence` in the job types, the MCP server, the
  policy layer, `set_meter` and the repository write path), the `LEDGER_APPEND_ONLY` error, the whole-group write of a
  System Statistics sidebar group (`SYSTEM_STATISTICS_GROUP_WRITE` in `set_facts` and the facts planner).
- **Dashboard:** the Skill Trees pages, their routes under `/api/admin/skill-trees`, the **Progression** navigation
  group and the builder's styles.
- **Settings:** `PROGRESSION_LEDGER_DOCUMENT`, `PROGRESSION_LEDGER_FORMAT`, `SYSTEM_STATISTICS_GROUP_WRITE`,
  `PROGRESSION_NATIVE_JOB_WAIT_SECONDS`, `SKILL_TREE_HISTORY_INTERVAL_SECONDS`, `SKILL_TREE_HISTORY_MAX`,
  `SKILL_TREE_MAX_ELEMENTS` and `SKILL_TREE_OPEN_SUGGESTIONS_MAX`, with the Settings page's Skill Tree Builder group.
  Values saved for them on the dashboard are deleted by the migration below (their history stays in the audit log).
- **Docs, tests and fixtures:** the bridge guide's "Skill trees" part, `docs/progression/`, `docs/progression-s1.md`,
  the System sections of `tools.md` and `dashboard.md`, and every System test, fixture and end-to-end spec.

### What stays, renamed where its name was the System's

The meter and infobox tools were built beside the System but are generic: `set_meter`, `read_infobox` and
`set_infobox_row` stay, unchanged in behaviour, in `src/mcp/tools/meters-infobox.ts`, with their helpers in
`src/facts/meters.ts` and `src/facts/infobox.ts`. Their names lose the System's prefix:

- the table `progression_meter_styles` becomes `meter_styles` (rows kept);
- the job record store `progression_meter_style` becomes `meter_style`;
- the infobox checker `progression.infobox.verify` becomes `infobox.verify` (a `set_infobox_row` job caught by the upgrade
  between its write and its readback would stop with "The check progression.infobox.verify is not available" and its
  row would need reading again; the deploy's drain waits for running jobs, so this is unlikely);
- the hidden-document setting `HIDDEN_DOCUMENT_NAME` ([ADR 0086](0086-hidden-documents.md)), which sat in the
  progression section of the tools settings, is now a top-level tools setting. Its name, default and behaviour are
  unchanged.

### The data: archived, then dropped

Migration **`5740_retire_system.sql`** drops the System's tables and indexes (`skills_operations`, `skills_ap_items`,
`skill_trees`, `skill_tree_regions`, `skill_tree_roots`, `skill_tree_nodes`, `skill_tree_edges`, `skill_tree_layout`,
`skill_tree_revisions`, `skill_tree_suggestions`; they had no triggers), deletes the removed settings' dashboard
values and renames `progression_meter_styles`. The earlier migrations that made those tables stay as they were.

Immediately before 5740 runs, the migration runner exports every row of every one of those tables:

- **File:** `archives/system-v1-<UTC timestamp>.json.gz` in the bridge's data directory, next to the database (in
  production `/var/lib/lk-bridge/archives/`). Gzipped JSON with a manifest: for each table its name, row count and
  schema (the `CREATE` statements of the table and its indexes). Rows are in rowid order; a BLOB is kept as
  `{ "$base64": … }`. The file records `d82e812` as the last commit with the System. It is written to a temporary
  file, synced, then renamed; the directory is private to the service (0700, the file 0600).
- **Check:** the file is read back, decompressed and its manifest compared with the counts taken from the database.
  If the export fails or a count does not match, the runner stops **before** 5740 with one clear line ("Stopped before
  migration 5740_retire_system.sql: the System archive failed (…). Nothing was dropped; the System tables are as they
  were.") and the bridge does not start; `npm run db:migrate` (and so `deploy.sh`) fails the same way.
- **Audit:** one `audit_log` row, action `system_mechanics.archive`, target the file's path, with the path, the count
  of each table, the file's SHA-256 and its size.
- **Offsite:** the offsite backup copies `archives/` to the encrypted remote's `archives` folder on every run (copy,
  never sync, so nothing there is deleted).
- A database with no System rows (a fresh install, a sandbox) writes no file and no audit row; 5740 runs as usual.

The export is in the migration runner rather than in the server's start, so every path that migrates is guarded:
the server, `db:migrate` and the CLIs.

## Consequences

- The bridge starts on a fresh database and on one that had the System, the latter leaving one archive file.
- Agents no longer see or can call the ten tools; the guide no longer mentions them.
- Nothing about ordinary pages changes: `set_facts`, `set_meter` and the infobox tools behave as before for every page
  (the whole-group write was off by default).
- A redesigned System, when it comes, starts from a new design and its own ADR; the archive and `d82e812` are there
  for reference, not for restoring.
