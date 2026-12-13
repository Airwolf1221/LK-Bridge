-- W3a (ADR 0112): merging entities and the trial wiki.
--
-- 1. An entity merged into another becomes a redirect to it (design 5D, `merge_entities`): it is marked deleted (lists
--    leave it out) and `redirect_id` names the entity it was merged into, so its addresses and old names still resolve.
--    Reverting the merge clears both.
ALTER TABLE entities ADD COLUMN redirect_id INTEGER REFERENCES entities (id);

-- 2. What a revision changed outside the versioned records (links, tags, question and ruling scope, contest subjects,
--    knowledge holders, image records): each change with the statement that undoes it, so a revert puts it back (and a
--    revert of the revert does it again). Statements are JSON: {"sql": "...", "params": [...]}.
CREATE TABLE side_effects (
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  seq         INTEGER NOT NULL,
  do_stmt     TEXT NOT NULL,
  undo_stmt   TEXT NOT NULL,
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
