-- W4a (ADR 0119): the reading view and the trial's loose ends.
--
-- 1. L3: a revert of several revisions together is one revision. `revisions.reverts` names the first (newest) of them, as
--    before; `revert_targets` lists every revision it reverted, newest first, so each shows what reverted it on Review
--    and the revert can itself be reverted as a unit (its own changes are what a revert of it puts back).
CREATE TABLE revert_targets (
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  seq         INTEGER NOT NULL,
  target_id   INTEGER NOT NULL REFERENCES revisions (id),
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
CREATE INDEX revert_targets_target ON revert_targets (target_id);
