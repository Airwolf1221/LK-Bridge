-- W2b.2 (ADR 0110, item 2): a third kind of owner's ruling the import obeys, `grouping` (these pages, or this index's
-- subtree, are one entity of this type and name, with these other names). The ruling record itself (`rulings`) is
-- unchanged; only the instruction table's CHECK constraint widens, so the table is rebuilt (SQLite cannot change a
-- CHECK constraint in place).
CREATE TABLE ruling_instructions_copy AS SELECT * FROM ruling_instructions;
DROP TABLE ruling_instructions;
CREATE TABLE ruling_instructions (
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  -- The owner's name for the ruling (stable across re-runs of the rulings file).
  key        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('identity', 'image_authority', 'grouping')),
  ruling_id  INTEGER NOT NULL REFERENCES rulings (id),
  -- The instruction (JSON), as the rulings file gave it.
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, key)
) WITHOUT ROWID;
INSERT INTO ruling_instructions (wiki_id, key, kind, ruling_id, body, created_at, updated_at)
  SELECT wiki_id, key, kind, ruling_id, body, created_at, updated_at FROM ruling_instructions_copy;
DROP TABLE ruling_instructions_copy;
