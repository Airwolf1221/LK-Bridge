-- W2a (ADR 0105): the structural import, the shadow period and the read tools.
--
-- 1. Governance documents (Source Formatting and the other repository standards) are wiki-level documents: readable,
--    but not entities and holding no facts. `documents.entity_id` becomes nullable and `documents.kind` says which a
--    document is. The column's NOT NULL cannot be changed in place, so the table is rebuilt the way the bridge's
--    migration 5300 rebuilds one inside the runner's transaction: `defer_foreign_keys`, a plain copy, the old table
--    dropped (the blocks' references counted as violations to settle at commit), the new one created under its final
--    name and the rows put back. The runner's `foreign_key_check` rolls the migration back on any dangling reference.
-- 2. A fact's note (`facts.note`): why its dates are as they are, shown beside an as-of answer ("imported without
--    dates"). It is part of the fact's state, so it has history and is reverted with it.
-- 3. The wiki's present (`wikis.present`, a date spec): the date "now" means in the world (Arkona's pack: 5A 931). A
--    fact current in canon but imported without dates began at an unknown time by the present.
-- 4. Lists hold items with nested lists (content v2, src/wiki/content.ts): W1's items (runs of inlines) become
--    `{content}`. Older states in `changes` are read through the same rule, so a revert restores them in the new shape.
-- 5. The import's records: where each LegendKeeper page went (or why it did not), LegendKeeper ids to wiki records both
--    ways (W6's sync needs the block map), the retired descriptions (wiki level, for W3's live checks) and each run's
--    report.
-- hint: the rebuild of documents keeps every row; a dangling document_id on a block would roll it back.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE documents_copy AS SELECT * FROM documents;
DROP TABLE documents;

CREATE TABLE documents (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  -- The entity the document belongs to; NULL for a wiki-level document (kind 'governance').
  entity_id   INTEGER REFERENCES entities (id),
  kind        TEXT NOT NULL DEFAULT 'entity' CHECK (kind IN ('entity', 'governance')),
  name        TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT '[]',
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id),
  CHECK ((kind = 'entity') = (entity_id IS NOT NULL))
);
INSERT INTO documents (id, uid, wiki_id, entity_id, kind, name, scope, version, deleted, created_rev, updated_rev)
  SELECT id, uid, wiki_id, entity_id, 'entity', name, scope, version, deleted, created_rev, updated_rev FROM documents_copy;
DROP TABLE documents_copy;
CREATE UNIQUE INDEX documents_name ON documents (entity_id, name) WHERE deleted = 0 AND entity_id IS NOT NULL;
CREATE UNIQUE INDEX documents_wiki_name ON documents (wiki_id, name) WHERE deleted = 0 AND entity_id IS NULL;
CREATE INDEX documents_entity ON documents (entity_id) WHERE deleted = 0;

ALTER TABLE facts ADD COLUMN note TEXT;
ALTER TABLE wikis ADD COLUMN present TEXT;

UPDATE blocks
   SET content = json_set(
         content,
         '$.items',
         (SELECT json_group_array(json_object('content', json(i.value))) FROM json_each(blocks.content, '$.items') AS i)
       )
 WHERE json_extract(content, '$.type') = 'list'
   AND json_type(content, '$.items[0]') = 'array';

-- ------------------------------------------------------------------------------------------------- the import

-- Each LegendKeeper page the import has seen: where it went, or why it did not, and the fingerprint of what it read
-- (its pieces' hashes), so a re-run over the same snapshot finds nothing to do.
CREATE TABLE import_pages (
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  page_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  -- canon | working | governance | archived | legacy | design | navigation | generated | unclassified | root | deleted
  disposition  TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  entity_id    INTEGER REFERENCES entities (id),
  fingerprint  TEXT NOT NULL DEFAULT '',
  snapshot_id  TEXT,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, page_id)
) WITHOUT ROWID;
CREATE INDEX import_pages_entity ON import_pages (entity_id) WHERE entity_id IS NOT NULL;

-- Stable keys of what the import made, to the wiki's records: `subject:<page>` an entity, `doc:<document>` a document,
-- `fact:<…>` a fact, `event:<document>:<event>` an event entity, `ruling:<item>` a ruling, `work:<page>` a workstream
-- and `draft:<page>` its unapplied revision.
CREATE TABLE import_keys (
  wiki_id   INTEGER NOT NULL REFERENCES wikis (id),
  key       TEXT NOT NULL,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('entity', 'fact', 'document', 'ruling', 'workstream', 'revision', 'question')),
  item_uid  TEXT NOT NULL,
  -- What the record was made from (a fingerprint), so an unchanged source is not written again.
  source    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (wiki_id, key)
) WITHOUT ROWID;
CREATE INDEX import_keys_item ON import_keys (item_uid);

-- LegendKeeper block ids to wiki blocks, both ways (W6's sync). `lk_block` is LegendKeeper's id where it is stable and
-- unique in its document, else `#<path>` (its position); `path` is where inside the wiki block it sits (`` for the
-- block itself, `items.2.children.0.items.1` for a nested list item, `rows.1.0` for a cell).
CREATE TABLE import_blocks (
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  lk_document TEXT NOT NULL,
  lk_block    TEXT NOT NULL,
  block_uid   TEXT NOT NULL,
  path        TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (wiki_id, lk_document, lk_block)
) WITHOUT ROWID;
CREATE INDEX import_blocks_block ON import_blocks (block_uid);

-- The owner's retired descriptions, at wiki level (W3's live checks read them).
CREATE TABLE retired_descriptions (
  id               INTEGER PRIMARY KEY,
  wiki_id          INTEGER NOT NULL REFERENCES wikis (id),
  source_id        TEXT NOT NULL,
  subject          TEXT NOT NULL,
  entity_id        INTEGER REFERENCES entities (id),
  terms            TEXT NOT NULL DEFAULT '[]',
  aliases          TEXT NOT NULL DEFAULT '[]',
  replacement_term TEXT,
  explanation      TEXT,
  note             TEXT NOT NULL DEFAULT '',
  active           INTEGER NOT NULL DEFAULT 1,
  origin           TEXT NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  UNIQUE (wiki_id, source_id)
);

-- Each import run: what it read, what it changed and its report (JSON).
CREATE TABLE import_runs (
  id            INTEGER PRIMARY KEY,
  wiki_id       INTEGER NOT NULL REFERENCES wikis (id),
  project_id    TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('full', 'change', 'check')),
  base_snapshot TEXT,
  last_snapshot TEXT,
  started_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  revisions     INTEGER NOT NULL DEFAULT 0,
  pages         INTEGER NOT NULL DEFAULT 0,
  report        TEXT
);

-- Typed links (structure, not facts): a page's Dependencies and Related Sources, kept distinct. Rebuilt for an entity
-- each time the import writes it.
CREATE TABLE links (
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  from_entity INTEGER NOT NULL REFERENCES entities (id),
  rel         TEXT NOT NULL CHECK (rel IN ('depends_on', 'related')),
  to_entity   INTEGER NOT NULL REFERENCES entities (id),
  PRIMARY KEY (wiki_id, from_entity, rel, to_entity)
) WITHOUT ROWID;
CREATE INDEX links_to ON links (to_entity);
