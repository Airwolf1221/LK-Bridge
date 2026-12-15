-- W4d.1 (ADR 0128): data fidelity and integrity.
--
-- 1. The upgrades run once at start (src/wiki/upgrades.ts): a data change that needs the calendar or the store's
--    writers (and so cannot be plain SQL), recorded here by name with its counts when it has run, so it never runs
--    twice. The first is the conversion of the import's LegendKeeper timeline ranges from bounded dates (“at some moment
--    between”) to spans (“lasting from–to”), made as one revision by the import, revertible.
CREATE TABLE wiki_upgrades (
  name       TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL,
  -- What it did, in counts (JSON).
  report     TEXT NOT NULL DEFAULT '{}'
) WITHOUT ROWID;

-- 2. The sweeps (W4b.2): when a run last did anything (started, handed entities out, recorded a review), so a run
--    begun elsewhere leaves out the entities another unfinished run still holds while that run is active (6 hours).
ALTER TABLE sweep_runs ADD COLUMN active_at INTEGER;
UPDATE sweep_runs
   SET active_at = MAX(started_at, COALESCE((SELECT MAX(r.reviewed_at) FROM sweep_reviews r WHERE r.run_id = sweep_runs.id), 0));
