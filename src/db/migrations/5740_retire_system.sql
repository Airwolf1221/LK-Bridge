-- R1 (ADR 0098): the System mechanics are retired. Their tables go, with their indexes; every row was archived first
-- (src/db/system-archive.ts: `archives/system-v1-<UTC timestamp>.json.gz` next to the database, read back and counted
-- before this runs; if that fails this migration is not applied and nothing is dropped). The code is in git history,
-- last commit d82e812. Children before parents, so no cascade runs.
DROP INDEX IF EXISTS skills_one_pending_job;
DROP TABLE IF EXISTS skills_operations;
DROP TABLE IF EXISTS skills_ap_items;

DROP INDEX IF EXISTS skill_tree_suggestions_tree;
DROP INDEX IF EXISTS skill_tree_suggestions_node;
DROP TABLE IF EXISTS skill_tree_suggestions;
DROP INDEX IF EXISTS skill_tree_revisions_tree;
DROP TABLE IF EXISTS skill_tree_revisions;
DROP TABLE IF EXISTS skill_tree_layout;
DROP TABLE IF EXISTS skill_tree_edges;
DROP INDEX IF EXISTS skill_tree_nodes_status;
DROP TABLE IF EXISTS skill_tree_nodes;
DROP TABLE IF EXISTS skill_tree_roots;
DROP TABLE IF EXISTS skill_tree_regions;
DROP INDEX IF EXISTS skill_trees_project;
DROP TABLE IF EXISTS skill_trees;

-- Values of the System's settings saved on the dashboard (every change to them is in the audit log).
DELETE FROM runtime_settings WHERE key IN (
  'dash.cfg.PROGRESSION_LEDGER_DOCUMENT',
  'dash.cfg.PROGRESSION_LEDGER_FORMAT',
  'dash.cfg.SYSTEM_STATISTICS_GROUP_WRITE',
  'dash.cfg.PROGRESSION_NATIVE_JOB_WAIT_SECONDS',
  'dash.cfg.SKILL_TREE_HISTORY_INTERVAL_SECONDS',
  'dash.cfg.SKILL_TREE_HISTORY_MAX',
  'dash.cfg.SKILL_TREE_MAX_ELEMENTS',
  'dash.cfg.SKILL_TREE_OPEN_SUGGESTIONS_MAX'
);

-- The memory of a removed meter item's style (set_meter's "add" uses it) is a generic sidebar feature and stays; it only
-- loses the name it was given beside the System's native layer.
ALTER TABLE progression_meter_styles RENAME TO meter_styles;
