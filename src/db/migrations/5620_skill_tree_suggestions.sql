-- T2 (ADR 0092): agents draft the typed blanks of a skill tree, and the owner approves.
--
-- An agent's submission is a suggestion attached to a node, kept here, apart from the tree's draft: it never changes the
-- draft, its revision, its history or its digest, so the owner's open builder never meets an autosave conflict because
-- an agent wrote. The owner approves one in the builder by copying it into the node (one ordinary, undoable change that
-- the autosave carries); the node then names the suggestion it came from (`skill_tree_nodes.suggestion_id`), and each
-- save brings the suggestions' state in line with the nodes (approved when a node takes one up, open again when an undo
-- drops it). Rejections (with the owner's note) and answers to questions are the owner's decisions recorded here.
--
-- Also two annotations the owner writes for agents to read: the tree's description and a note per region.
ALTER TABLE skill_trees ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE skill_tree_regions ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE skill_tree_nodes ADD COLUMN suggestion_id TEXT;

CREATE TABLE skill_tree_suggestions (
  id              TEXT PRIMARY KEY,                    -- sg_…
  tree_id         TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  node_id         TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('content', 'question')),
  status          TEXT NOT NULL CHECK (status IN ('open', 'approved', 'rejected', 'superseded', 'answered')),
  principal_id    TEXT NOT NULL,                       -- who submitted it (from the server-issued token)
  principal_label TEXT NOT NULL,
  category        TEXT NOT NULL,                       -- the node's category when it was submitted
  content         TEXT,                                -- JSON: the node content it proposes (content only)
  rationale       TEXT NOT NULL DEFAULT '',            -- the agent's reasons for its content
  question        TEXT NOT NULL DEFAULT '',            -- a question for the owner (kind 'question')
  revision        INTEGER NOT NULL DEFAULT 0 CHECK (revision IN (0, 1)), -- proposes a change to approved content
  replaces        TEXT,                                -- an earlier open suggestion of the same agent it superseded
  base_status     TEXT NOT NULL,                       -- the node's status when it was submitted
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER,
  decided_by      TEXT,
  note            TEXT NOT NULL DEFAULT '',            -- the owner's rejection note, or answer to a question
  edited          INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)) -- approved with the owner's edits
);
CREATE INDEX skill_tree_suggestions_tree ON skill_tree_suggestions (tree_id, status, node_id);
CREATE INDEX skill_tree_suggestions_node ON skill_tree_suggestions (tree_id, node_id, created_at);
