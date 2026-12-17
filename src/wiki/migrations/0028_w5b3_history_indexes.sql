-- W5b.3 fix (ADR 0144, amendment 1): the indexes a walk of the wiki's history needs. On the first start after W5b.3's
-- deploy, the pass `w5b3-answers-carried-out` asked, for each answer and each revision since it, whether a revision
-- reverted it and which points it created or settled, and nothing indexed either: the start held for over six minutes.
--
-- - `revisions_reverts`: the revision that reverted one (a revert names it in `reverts`; most revisions name none).
-- - `points_created_rev`, `points_settled_rev`: the points a revision created or settled.
--
-- Only indexes: no table is rebuilt, and every record is carried forward as it is.
CREATE INDEX revisions_reverts ON revisions (reverts) WHERE reverts IS NOT NULL;
CREATE INDEX points_created_rev ON points (created_rev);
CREATE INDEX points_settled_rev ON points (settled_rev);
