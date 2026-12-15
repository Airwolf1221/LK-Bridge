-- W4c.5 (ADR 0126): Review, rebuilt for the wiki. Each revision gains what Review shows and filters by:
--
-- - `tool`: the MCP tool an agent made it with (`wiki_edit`, `wiki_set_facts`…), `reader` for the owner's own changes,
--   `import` for the import's. Not recorded before this migration for agents' revisions: those stay NULL ("tool not
--   recorded"); the owner's and the import's are filled in here, as their author says which.
-- - `sweep`: 1 for a revision the nightly sweep made (one a sweep review lists among its fixes), so Review shows the
--   sweep as an author of its own. Filled in here from the sweep reviews already recorded.
-- - `reviewed_at` and `reviewed_via`: when the owner reviewed it, and how: `marked` (Mark reviewed), `own` (the owner's
--   own revision, reviewed when made), `import` (the import's, the wiki's starting state, reviewed when made) or
--   `revert` (reverted: the owner has seen it). Carried forward here: the owner's own revisions and the import's are
--   reviewed; a revision an applied revert reverted is reviewed by that revert; every other revision is unreviewed, as
--   no review was recorded before.
--
-- Only new columns and an index: every record is carried forward untouched, and nothing needs a re-import.

ALTER TABLE revisions ADD COLUMN tool TEXT;
ALTER TABLE revisions ADD COLUMN sweep INTEGER NOT NULL DEFAULT 0;
ALTER TABLE revisions ADD COLUMN reviewed_at INTEGER;
ALTER TABLE revisions ADD COLUMN reviewed_via TEXT CHECK (reviewed_via IN ('marked', 'own', 'import', 'revert'));

UPDATE revisions SET tool = 'reader' WHERE author = 'owner';
UPDATE revisions SET tool = 'import' WHERE author = 'importer';

UPDATE revisions SET sweep = 1
  WHERE uid IN (SELECT j.value FROM sweep_reviews s, json_each(s.revisions) j);

UPDATE revisions SET reviewed_at = COALESCE(applied_at, created_at), reviewed_via = 'own' WHERE author = 'owner';
UPDATE revisions SET reviewed_at = COALESCE(applied_at, created_at), reviewed_via = 'import' WHERE author = 'importer';
UPDATE revisions SET reviewed_via = 'revert', reviewed_at = (
    SELECT MIN(COALESCE(r.applied_at, r.created_at)) FROM revisions r
    WHERE r.state IN ('applied', 'verified')
      AND (r.reverts = revisions.id
        OR EXISTS (SELECT 1 FROM revert_targets t WHERE t.revision_id = r.id AND t.target_id = revisions.id))
  )
  WHERE reviewed_at IS NULL
    AND EXISTS (
      SELECT 1 FROM revisions r
      WHERE r.state IN ('applied', 'verified')
        AND (r.reverts = revisions.id
          OR EXISTS (SELECT 1 FROM revert_targets t WHERE t.revision_id = r.id AND t.target_id = revisions.id))
    );

-- Review lists a wiki's changes (applied or verified), unreviewed first by default, newest first.
CREATE INDEX revisions_review ON revisions (wiki_id, reviewed_at, id);
