-- T1 (ADR 0090): the Skill Tree Builder's drafts. A tree is the owner's design of one skill graph (the engine's
-- definition: identity, kind, currency, scope, roots, nodes, edges), its builder annotations (regions, each node's
-- status, intent and content author) and its layout (positions, groups and orbits, labels, colours), kept apart so the
-- layout never enters the definition or its digest. Everything is in the bridge's own database, so the nightly
-- `sqlite3 .backup` copies (deploy/backup.sh) and the off-site copy carry it.
--
-- Room for what comes next, without rewriting these tables:
-- - T2 (agents fill typed blanks): `skill_tree_nodes.content`, `content_author`, `content_at` and `status` (`drafted`
--   awaiting the owner's approval); `skill_trees.revision` is the optimistic lock both the dashboard and an agent's
--   write use (a stale revision is refused).
-- - T3 (publish to LegendKeeper and load from it): the `published_*` and `lk_resource_id` columns of `skill_trees`,
--   and `skill_tree_nodes.lk_ref` (the engine's own `lkRef`).
CREATE TABLE skill_trees (
  id                 TEXT PRIMARY KEY,                 -- the bridge's id (st_…)
  project_id         TEXT NOT NULL,
  graph_id           TEXT NOT NULL,                    -- the engine's graphId
  version            TEXT NOT NULL,                    -- the engine's version
  title              TEXT NOT NULL DEFAULT '',
  kind               TEXT NOT NULL CHECK (kind IN ('combat', 'profession', 'racial', 'condition', 'ascendant', 'divine')),
  currency           TEXT NOT NULL CHECK (currency IN ('ordinary', 'racial', 'ascendant', 'divine')),
  race_id            TEXT,
  condition_id       TEXT,
  achievement_id     TEXT,
  achievement_mode   TEXT CHECK (achievement_mode IN ('continuing', 'purchase-only')),
  domains            TEXT NOT NULL DEFAULT '[]',       -- JSON list (Divine trees)
  rule_version       TEXT NOT NULL DEFAULT 'skills-v2',
  groups             TEXT NOT NULL DEFAULT '[]',       -- layout: JSON list of groups and their orbits
  revision           INTEGER NOT NULL DEFAULT 1,       -- bumped by every save; a save names the revision it read
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  updated_by         TEXT NOT NULL,
  last_digest        TEXT,                             -- the definition's digest at the last save, once complete
  lk_resource_id     TEXT,                             -- T3: the LegendKeeper page it is published to
  published_digest   TEXT,                             -- T3
  published_revision INTEGER,                          -- T3
  published_at       INTEGER,                          -- T3
  CHECK ((achievement_id IS NULL) = (achievement_mode IS NULL)),
  UNIQUE (project_id, graph_id, version)
);
CREATE INDEX skill_trees_project ON skill_trees (project_id, updated_at);

CREATE TABLE skill_tree_regions (
  tree_id   TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  region_id TEXT NOT NULL,
  label     TEXT NOT NULL,
  colour    TEXT NOT NULL,
  position  INTEGER NOT NULL,
  PRIMARY KEY (tree_id, region_id)
);

CREATE TABLE skill_tree_roots (
  tree_id       TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  root_id       TEXT NOT NULL,
  qualification TEXT NOT NULL,                         -- JSON, the engine's qualification
  mode          TEXT NOT NULL CHECK (mode IN ('continuing', 'purchase-only')),
  region_id     TEXT,
  PRIMARY KEY (tree_id, root_id)
);

CREATE TABLE skill_tree_nodes (
  tree_id        TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  node_id        TEXT NOT NULL,
  category       TEXT NOT NULL CHECK (category IN ('minor', 'ability', 'improvement', 'mastery', 'signature', 'system')),
  region_id      TEXT,
  price          TEXT NOT NULL DEFAULT '1',
  transit        INTEGER NOT NULL CHECK (transit IN (0, 1)),
  hidden_offer   INTEGER NOT NULL DEFAULT 0 CHECK (hidden_offer IN (0, 1)),
  lk_ref         TEXT,
  status         TEXT NOT NULL CHECK (status IN ('blank', 'drafted', 'approved')),
  intent         TEXT NOT NULL DEFAULT '',             -- the owner's free note for whoever fills it
  content        TEXT,                                 -- JSON: effects, Mastery options, predicates, name, description
  content_author TEXT,                                 -- 'owner' or the agent's name (T2)
  content_at     INTEGER,
  approved_by    TEXT,
  approved_at    INTEGER,
  PRIMARY KEY (tree_id, node_id)
);
CREATE INDEX skill_tree_nodes_status ON skill_tree_nodes (tree_id, status, category);

CREATE TABLE skill_tree_edges (
  tree_id TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  a       TEXT NOT NULL,
  b       TEXT NOT NULL,
  PRIMARY KEY (tree_id, a, b)
);

CREATE TABLE skill_tree_layout (
  tree_id    TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  element_id TEXT NOT NULL,                            -- a root's or a node's id
  x          REAL NOT NULL,
  y          REAL NOT NULL,
  group_id   TEXT,
  orbit      INTEGER,
  slot       INTEGER,
  label      TEXT NOT NULL DEFAULT '',
  colour     TEXT,
  PRIMARY KEY (tree_id, element_id)
);

-- The history the owner can go back to: the whole draft (gzipped JSON), taken by the autosave at most every
-- SKILL_TREE_HISTORY_INTERVAL_SECONDS, by the owner's "Save a checkpoint", and before an import or a restore replaces
-- the draft. At most SKILL_TREE_HISTORY_MAX are kept per tree (autosaves go first).
CREATE TABLE skill_tree_revisions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  tree_id    TEXT NOT NULL REFERENCES skill_trees (id) ON DELETE CASCADE,
  revision   INTEGER NOT NULL,
  reason     TEXT NOT NULL CHECK (reason IN ('created', 'autosave', 'checkpoint', 'import', 'before_restore', 'restore')),
  note       TEXT NOT NULL DEFAULT '',
  at         INTEGER NOT NULL,
  by         TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  edge_count INTEGER NOT NULL,
  digest     TEXT,
  body       BLOB NOT NULL
);
CREATE INDEX skill_tree_revisions_tree ON skill_tree_revisions (tree_id, at);
