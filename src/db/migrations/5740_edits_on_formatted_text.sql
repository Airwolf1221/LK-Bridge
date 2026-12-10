-- C1.1 (ADR 0098): automatic edits that work on formatted text; every dashboard item actionable.
--
-- 1. A clean-up finding can stand for an Inconsistencies item (a negated retired mention, `retired_description_negated`):
--    `item_key` names it, so the two panes show one underlying item and an action in either resolves both.
ALTER TABLE cleanup_findings ADD COLUMN item_key TEXT;
-- The words the pattern matched (what "Not design history" excludes), and whether the finding is ambiguous ("rewrite":
-- in-world in some passages), which is never a small edit, only a proposal.
ALTER TABLE cleanup_findings ADD COLUMN matched TEXT;
ALTER TABLE cleanup_findings ADD COLUMN ambiguous INTEGER NOT NULL DEFAULT 0;

-- 2. "Not design history": the owner's exclusions of the clean-up's detection, a phrase on one page (page_id set) or
--    everywhere (page_id NULL). An excluded phrase is never flagged again.
CREATE TABLE cleanup_exclusions (
  id                  TEXT PRIMARY KEY,                    -- cx_…
  project_id          TEXT NOT NULL REFERENCES projects (id),
  phrase              TEXT NOT NULL,                       -- the matched phrase or heading, lower case
  page_id             TEXT,                                -- NULL: everywhere
  finding_text_hash   TEXT,                                -- the finding it was taken on (for the record)
  note                TEXT NOT NULL DEFAULT '',
  created_at          INTEGER NOT NULL,
  created_by          TEXT NOT NULL
);
CREATE INDEX cleanup_exclusions_project ON cleanup_exclusions (project_id);

-- 3. Re-plan what was stuck: an attempt that failed with one of the old "split by a mention, a link or formatting" or
--    "change it by hand" errors goes back to open, its error cleared, so the owner can retry it (the shared editor now
--    makes such edits, or Edit and apply takes them).
UPDATE cleanup_proposals SET state = 'open', error = NULL, job_id = NULL
  WHERE state = 'failed'
    AND (error LIKE '%split by a mention%' OR error LIKE '%by hand%' OR error LIKE '%not in one piece%'
         OR error LIKE '%cleanup_propose%' OR error LIKE '%NOT_ONE_PIECE%');
DELETE FROM inconsistency_decisions
  WHERE decision = 'fix_failed'
    AND (error LIKE '%split by a mention%' OR error LIKE '%by hand%' OR error LIKE '%not in one piece%'
         OR error LIKE '%could not be planned%' OR error LIKE '%whole words%' OR error LIKE '%split by formatting%');
UPDATE legacy_dates SET state = 'open', error = NULL, job_id = NULL
  WHERE state = 'fix_failed'
    AND (error LIKE '%split by a mention%' OR error LIKE '%by hand%' OR error LIKE '%not in one piece%'
         OR error LIKE '%could not be planned%' OR error LIKE '%whole words%' OR error LIKE '%split by formatting%');
