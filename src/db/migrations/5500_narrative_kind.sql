-- Widen the tree kind constraint. Retain the stored tree, its names and links, and its version triggers.
-- At start-up the tree resolves the approved pack’s Narratives indexes and classifies their descendants locally.
CREATE TABLE tree_nodes_new (
  project_id         TEXT NOT NULL REFERENCES projects (id),
  id                 TEXT NOT NULL,
  raw_name           TEXT NOT NULL,
  display_name       TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('root', 'index', 'bsrc', 'bwrk', 'barc', 'narrative', 'unclassified')),
  parent_id          TEXT,
  rank               TEXT,
  depth              INTEGER NOT NULL,
  path_ids           TEXT NOT NULL,
  path_names         TEXT NOT NULL,
  tags               TEXT NOT NULL DEFAULT '[]',
  aliases            TEXT NOT NULL DEFAULT '[]',
  documents          TEXT NOT NULL DEFAULT '[]',
  is_hidden          INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
  is_locked          INTEGER CHECK (is_locked IS NULL OR is_locked IN (0, 1)),
  reference_type     TEXT,
  scope              TEXT,
  index_scope        TEXT,
  canonical_name     TEXT,
  properties_found   INTEGER CHECK (properties_found IS NULL OR properties_found IN (0, 1)),
  sidebar            TEXT,
  template_id        TEXT,
  template_recorded_at INTEGER,
  struct_observed_at INTEGER NOT NULL,
  props_observed_at  INTEGER,
  props_pass         TEXT,
  last_read_at       INTEGER NOT NULL,
  last_read_by       TEXT NOT NULL CHECK (last_read_by IN ('build', 'write', 'sweep', 'check')),
  stale              INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
  stale_reason       TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  index_role         TEXT CHECK (index_role IS NULL OR index_role IN ('nav', 'subject')),
  PRIMARY KEY (project_id, id)
);
INSERT INTO tree_nodes_new (project_id, id, raw_name, display_name, kind, parent_id, rank, depth, path_ids, path_names,
  tags, aliases, documents, is_hidden, is_locked, reference_type, scope, index_scope, canonical_name, properties_found,
  sidebar, template_id, template_recorded_at, struct_observed_at, props_observed_at, props_pass, last_read_at,
  last_read_by, stale, stale_reason, created_at, updated_at, index_role)
SELECT project_id, id, raw_name, display_name, kind, parent_id, rank, depth, path_ids, path_names, tags, aliases,
  documents, is_hidden, is_locked, reference_type, scope, index_scope, canonical_name, properties_found, sidebar,
  template_id, template_recorded_at, struct_observed_at, props_observed_at, props_pass, last_read_at, last_read_by,
  stale, stale_reason, created_at, updated_at, index_role
FROM tree_nodes;

CREATE TABLE tree_names_new (
  project_id TEXT NOT NULL,
  node_id    TEXT NOT NULL,
  field      TEXT NOT NULL CHECK (field IN ('raw', 'display', 'alias', 'canonical')),
  name       TEXT NOT NULL,
  name_key   TEXT NOT NULL,
  FOREIGN KEY (project_id, node_id) REFERENCES tree_nodes_new (project_id, id) ON DELETE CASCADE
);
INSERT INTO tree_names_new (project_id, node_id, field, name, name_key)
SELECT project_id, node_id, field, name, name_key FROM tree_names ORDER BY rowid;

CREATE TABLE tree_node_links_new (
  project_id TEXT NOT NULL,
  node_id    TEXT NOT NULL,
  link       TEXT NOT NULL,
  target     TEXT NOT NULL,
  detail     TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, node_id, link, target),
  FOREIGN KEY (project_id, node_id) REFERENCES tree_nodes_new (project_id, id) ON DELETE CASCADE
);
INSERT INTO tree_node_links_new (project_id, node_id, link, target, detail, created_at)
SELECT project_id, node_id, link, target, detail, created_at FROM tree_node_links;

DROP TABLE tree_names;
DROP TABLE tree_node_links;
DROP TABLE tree_nodes;
ALTER TABLE tree_nodes_new RENAME TO tree_nodes;
ALTER TABLE tree_names_new RENAME TO tree_names;
ALTER TABLE tree_node_links_new RENAME TO tree_node_links;
CREATE INDEX tree_nodes_children ON tree_nodes (project_id, parent_id, rank);
CREATE INDEX tree_nodes_kind ON tree_nodes (project_id, kind);
CREATE INDEX tree_nodes_stale ON tree_nodes (project_id) WHERE stale = 1;
CREATE INDEX tree_names_key ON tree_names (project_id, name_key);
CREATE INDEX tree_names_name ON tree_names (project_id, name);
CREATE INDEX tree_names_node ON tree_names (project_id, node_id);

CREATE TRIGGER tree_nodes_version_insert AFTER INSERT ON tree_nodes BEGIN
  INSERT INTO tree_versions (project_id, version) VALUES (NEW.project_id, 1)
    ON CONFLICT (project_id) DO UPDATE SET version = version + 1;
END;

CREATE TRIGGER tree_nodes_version_update AFTER UPDATE ON tree_nodes BEGIN
  INSERT INTO tree_versions (project_id, version) VALUES (NEW.project_id, 1)
    ON CONFLICT (project_id) DO UPDATE SET version = version + 1;
END;

CREATE TRIGGER tree_nodes_version_delete AFTER DELETE ON tree_nodes BEGIN
  INSERT INTO tree_versions (project_id, version) VALUES (OLD.project_id, 1)
    ON CONFLICT (project_id) DO UPDATE SET version = version + 1;
END;
