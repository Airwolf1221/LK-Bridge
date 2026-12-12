-- W2b (ADR 0108, part 4 item 3): a typed link may point at a generated view of the wiki rather than at an entity or a
-- document. The one view so far is `chronology`: the wiki's chronology, generated from its dated events (LegendKeeper's
-- Universal Chronology was a page generated from the timelines; links to it now point here). Its address in text is
-- `wiki:view/chronology`, which `wiki_read` reads. The table is rebuilt (the CHECK constraint cannot change in place).
CREATE TABLE links_copy AS SELECT * FROM links;
DROP TABLE links;
CREATE TABLE links (
  id          INTEGER PRIMARY KEY,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  from_entity INTEGER NOT NULL REFERENCES entities (id),
  rel         TEXT NOT NULL CHECK (rel IN ('depends_on', 'related')),
  -- The target: an entity, a document of it, a wiki-level document alone, or a generated view.
  to_entity   INTEGER REFERENCES entities (id),
  to_document INTEGER REFERENCES documents (id),
  to_view     TEXT CHECK (to_view IN ('chronology')),
  CHECK (to_entity IS NOT NULL OR to_document IS NOT NULL OR to_view IS NOT NULL)
);
INSERT INTO links (id, wiki_id, from_entity, rel, to_entity, to_document)
  SELECT id, wiki_id, from_entity, rel, to_entity, to_document FROM links_copy;
DROP TABLE links_copy;
CREATE UNIQUE INDEX links_unique ON links (wiki_id, from_entity, rel, ifnull(to_entity, 0), ifnull(to_document, 0), ifnull(to_view, ''));
CREATE INDEX links_from ON links (from_entity);
CREATE INDEX links_to ON links (to_entity);
CREATE INDEX links_to_document ON links (to_document) WHERE to_document IS NOT NULL;
