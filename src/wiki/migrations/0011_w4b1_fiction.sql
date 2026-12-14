-- W4b.1 (ADR 0120): fiction moves into the wiki.
--
-- 1. A narrative document's fields, held as data rather than as conventions of its name and text (src/wiki/narrative.ts):
--    its role (a story, an act, a chapter plan, a chapter, a life map), the story it belongs to, its act and chapter
--    numbers and title, its in-world or planned date (a date spec), the link between a plan and its chapter, the plan's
--    Question Gate, and the rest of the old sidebars. JSON, versioned with the document: a revision changes it, Review
--    shows it, and a revert puts it back like any other part of the document's state.
-- 2. A wiki-level document marked superseded: a LegendKeeper-era guide that names tools the wiki has replaced, with the
--    note that says what replaces them. JSON, versioned with the document.
ALTER TABLE documents ADD COLUMN narrative TEXT;
ALTER TABLE documents ADD COLUMN superseded TEXT;
CREATE INDEX documents_narrative ON documents (wiki_id, json_extract(narrative, '$.story'))
  WHERE narrative IS NOT NULL AND deleted = 0;

-- 3. A question may be about a document (a chapter plan's open questions are its Question Gate: answering them opens
--    the way to drafting). The table is rebuilt to widen its CHECK constraint.
CREATE TABLE question_items_new (
  question_id INTEGER NOT NULL REFERENCES questions (id),
  item_kind   TEXT NOT NULL CHECK (item_kind IN ('entity', 'fact', 'block', 'document')),
  item_id     INTEGER NOT NULL,
  PRIMARY KEY (question_id, item_kind, item_id)
) WITHOUT ROWID;
INSERT INTO question_items_new (question_id, item_kind, item_id) SELECT question_id, item_kind, item_id FROM question_items;
DROP TABLE question_items;
ALTER TABLE question_items_new RENAME TO question_items;
CREATE INDEX question_items_item ON question_items (item_kind, item_id);
