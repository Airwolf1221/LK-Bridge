-- R2.2 (ADR 0152, as amended by R2.2): an entity's description, one to three sentences of prose kept as a document of
-- its own kind (`description`), so it has blocks, mentions, live checks, history and Revert like any passage, and stays
-- out of the tab bar. An entity has at most one live description; its name ("Description") never clashes with the
-- entity's own documents. The table is rebuilt as migration 0003 rebuilt it (the CHECK constraint cannot change in
-- place); every row, column and index is kept.
-- hint: the rebuild of documents keeps every row; a dangling document_id on a block would roll it back.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE documents_copy AS SELECT * FROM documents;
DROP TABLE documents;

CREATE TABLE documents (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  -- The entity the document belongs to; NULL for a wiki-level document (governance, guide, narrative).
  entity_id   INTEGER REFERENCES entities (id),
  -- `entity`: one of an entity's documents (a tab); `description`: an entity's description (R2.2), never a tab.
  kind        TEXT NOT NULL DEFAULT 'entity'
              CHECK (kind IN ('entity', 'description', 'governance', 'guide', 'narrative')),
  name        TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT '[]',
  -- A wiki-level document's place: the indexes it sat under (a narrative page's story and act), and its order; an
  -- entity's document's place in the owner's own order (R2.1), NULL in automatic order.
  folder      TEXT NOT NULL DEFAULT '',
  position    INTEGER,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id),
  narrative   TEXT,
  superseded  TEXT,
  CHECK ((kind IN ('entity', 'description')) = (entity_id IS NOT NULL))
);
INSERT INTO documents (id, uid, wiki_id, entity_id, kind, name, scope, folder, position, version, deleted, created_rev,
                       updated_rev, narrative, superseded)
  SELECT id, uid, wiki_id, entity_id, kind, name, scope, folder, position, version, deleted, created_rev, updated_rev,
         narrative, superseded FROM documents_copy;
DROP TABLE documents_copy;

CREATE UNIQUE INDEX documents_name ON documents (entity_id, name) WHERE deleted = 0 AND kind = 'entity';
CREATE UNIQUE INDEX documents_description ON documents (entity_id) WHERE deleted = 0 AND kind = 'description';
CREATE UNIQUE INDEX documents_wiki_name ON documents (wiki_id, kind, folder, name) WHERE deleted = 0 AND entity_id IS NULL;
CREATE INDEX documents_entity ON documents (entity_id) WHERE deleted = 0;
CREATE INDEX documents_wiki_kind ON documents (wiki_id, kind, position) WHERE deleted = 0 AND entity_id IS NULL;
CREATE INDEX documents_narrative ON documents (wiki_id, json_extract(narrative, '$.story'))
  WHERE narrative IS NOT NULL AND deleted = 0;
CREATE INDEX documents_entity_rev ON documents (entity_id, updated_rev);
