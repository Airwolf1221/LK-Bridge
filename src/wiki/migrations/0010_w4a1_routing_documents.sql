-- W4a.1: which LegendKeeper page each imported document came from, and whether that page was an [INDEX] page. Such a
-- page was routing for the old repository, not a factual owner; the reader shows its document last, as the
-- "LegendKeeper index", and the agents' tools list it as routing. The import writes this beside `import_keys`; a
-- document made in the wiki itself has no row, and so is not routing. Enrichment retires these documents.
CREATE TABLE import_documents (
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  document_uid TEXT NOT NULL,
  page_id      TEXT NOT NULL,
  routing      INTEGER NOT NULL DEFAULT 0 CHECK (routing IN (0, 1)),
  PRIMARY KEY (wiki_id, document_uid)
) WITHOUT ROWID;
CREATE INDEX import_documents_routing ON import_documents (document_uid) WHERE routing = 1;
