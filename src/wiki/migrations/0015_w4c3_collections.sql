-- W4c.3 (ADR 0124): collections, the owner's curated lists and saved queries (design topic 4 C).
--
-- A collection has a title and a description, and is either a fixed list (entities in the owner's order, each with an
-- optional note) or a saved query over Browse's filters, read as of the reader's date. Making and changing one are
-- revisions (revertible, not canon: no canon checks). Its whole state is kept with each change it takes, so a revert
-- puts back exactly what it was.
--
-- Only new tables: every record the wiki holds is carried forward untouched, and nothing needs a re-import.

CREATE TABLE collections (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL CHECK (kind IN ('list', 'query')),
  -- A list's entities in order: [{"entity": "e_…", "note": "…"}] (entity uids, followed through merges when read).
  items       TEXT NOT NULL DEFAULT '[]',
  -- A query's filters: {"type", "species", "culture", "lifeState", "memberOf", "hideStubs", "text"}.
  query       TEXT,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX collections_wiki ON collections (wiki_id, deleted);

-- Each change a revision made to a collection: its whole state before (null when the revision made it) and after.
CREATE TABLE collection_changes (
  revision_id   INTEGER NOT NULL REFERENCES revisions (id),
  seq           INTEGER NOT NULL,
  collection_id INTEGER NOT NULL REFERENCES collections (id),
  before        TEXT,
  after         TEXT NOT NULL,
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
CREATE INDEX collection_changes_collection ON collection_changes (collection_id, revision_id);
