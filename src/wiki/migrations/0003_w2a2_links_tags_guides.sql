-- W2a.2 (ADR 0107): what the first real import (12 December 2026) lost or mishandled.
--
-- 1. Wiki-level documents of three kinds: `governance` (W2a), `guide` (material for agents: the fiction-writing
--    references, the narrative planning workflow, the root's other tabs) and `narrative` (the narrative planning pages:
--    the story map, act maps, chapter plans). They belong to no entity and hold no facts. A narrative document keeps
--    where it sat (`folder`, the indexes between Narratives and the page) and its order (`position`). The table is
--    rebuilt as migration 0002 rebuilt it (the CHECK constraint cannot change in place).
-- 2. Typed links point at an entity, or at a document where the source named one (a link collection's item with a
--    document, or a page imported as a wiki-level document). The table is rebuilt with both targets.
-- 3. Free tags (design 4A: themes, motifs, favourites): per entity, structure rather than facts. Tags that facts or the
--    type give (race, naming culture, type) are generated and never stored here.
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
  kind        TEXT NOT NULL DEFAULT 'entity' CHECK (kind IN ('entity', 'governance', 'guide', 'narrative')),
  name        TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT '[]',
  -- A wiki-level document's place: the indexes it sat under (a narrative page's story and act), and its order.
  folder      TEXT NOT NULL DEFAULT '',
  position    INTEGER,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id),
  CHECK ((kind = 'entity') = (entity_id IS NOT NULL))
);
INSERT INTO documents (id, uid, wiki_id, entity_id, kind, name, scope, version, deleted, created_rev, updated_rev)
  SELECT id, uid, wiki_id, entity_id, kind, name, scope, version, deleted, created_rev, updated_rev FROM documents_copy;
DROP TABLE documents_copy;
CREATE UNIQUE INDEX documents_name ON documents (entity_id, name) WHERE deleted = 0 AND entity_id IS NOT NULL;
CREATE UNIQUE INDEX documents_wiki_name ON documents (wiki_id, kind, folder, name) WHERE deleted = 0 AND entity_id IS NULL;
CREATE INDEX documents_entity ON documents (entity_id) WHERE deleted = 0;
CREATE INDEX documents_wiki_kind ON documents (wiki_id, kind, position) WHERE deleted = 0 AND entity_id IS NULL;

CREATE TABLE links_copy AS SELECT * FROM links;
DROP TABLE links;
CREATE TABLE links (
  id          INTEGER PRIMARY KEY,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  from_entity INTEGER NOT NULL REFERENCES entities (id),
  rel         TEXT NOT NULL CHECK (rel IN ('depends_on', 'related')),
  -- The target: an entity, a document of it, or a wiki-level document alone.
  to_entity   INTEGER REFERENCES entities (id),
  to_document INTEGER REFERENCES documents (id),
  CHECK (to_entity IS NOT NULL OR to_document IS NOT NULL)
);
INSERT INTO links (wiki_id, from_entity, rel, to_entity) SELECT wiki_id, from_entity, rel, to_entity FROM links_copy;
DROP TABLE links_copy;
CREATE UNIQUE INDEX links_unique ON links (wiki_id, from_entity, rel, ifnull(to_entity, 0), ifnull(to_document, 0));
CREATE INDEX links_from ON links (from_entity);
CREATE INDEX links_to ON links (to_entity);
CREATE INDEX links_to_document ON links (to_document) WHERE to_document IS NOT NULL;

CREATE TABLE tags (
  wiki_id   INTEGER NOT NULL REFERENCES wikis (id),
  entity_id INTEGER NOT NULL REFERENCES entities (id),
  tag       TEXT NOT NULL,
  PRIMARY KEY (wiki_id, entity_id, tag)
) WITHOUT ROWID;
CREATE INDEX tags_tag ON tags (wiki_id, tag);
