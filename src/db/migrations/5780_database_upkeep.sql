-- OPS2 (ADR 0112): the bridge database stops growing without limit.
--
-- 1. A finished job whose undo information has left the write journal keeps its row, its summary and its steps' rows
--    (status, operation, error, timings), but its artefacts and its steps' payloads (params, results) are deleted;
--    `payloads_pruned_at` records when, so every reader can say so instead of showing an empty step.
ALTER TABLE jobs ADD COLUMN payloads_pruned_at INTEGER;
CREATE INDEX jobs_payload_prune ON jobs (finished_at) WHERE payloads_pruned_at IS NULL AND finished_at IS NOT NULL;

-- 2. A retag audit run beyond the newest RETAG_RUNS_KEPT of its project keeps its row (its counts, policy and scope) but
--    loses its pages (the verdicts); `pages_pruned_at` records when.
ALTER TABLE retag_runs ADD COLUMN pages_pruned_at INTEGER;

-- 3. The last result of each prune, the last vacuum and the last measurement of the largest tables (the Maintenance
--    page's Database card). One row per name; `result` is JSON.
CREATE TABLE database_upkeep (
  name   TEXT PRIMARY KEY,
  at     INTEGER NOT NULL,
  result TEXT NOT NULL
);
