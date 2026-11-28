-- R4 B16 (ADR 0081's deferred item): Revert resets the bridge's own lifecycle record alongside the page.
--
-- A lifecycle change's record (and a whole-set change's set record) is marked reverted when Revert of the job that made
-- it succeeds: `reverted_at` (when) and `reverted_by` (the revert's own job). The row stays (the record is never pruned,
-- ADR 0035): it says the change was made and then undone. The tools no longer take it as the page's last change: an
-- incomplete record of a reverted job no longer asks for a resume, and `unarchive_page` and `promote_page` no longer
-- restore or suggest from it.
ALTER TABLE lifecycle_records ADD COLUMN reverted_at INTEGER;
ALTER TABLE lifecycle_records ADD COLUMN reverted_by TEXT;
ALTER TABLE lifecycle_sets ADD COLUMN reverted_at INTEGER;
ALTER TABLE lifecycle_sets ADD COLUMN reverted_by TEXT;
