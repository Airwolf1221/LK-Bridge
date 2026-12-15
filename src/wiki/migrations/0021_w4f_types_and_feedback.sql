-- W4f (ADR 0135): types can be changed, as revisions (src/wiki/type-changes.ts). Each change a revision makes to a type
-- keeps the type's whole definition before (null: the revision added it) and after (null: every version removed, a
-- revert of the revision that added it), so a revert puts back exactly what was there and a later change to the same
-- type is reverted first. Nothing already held changes, and nothing needs a re-import.
CREATE TABLE type_changes (
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  seq         INTEGER NOT NULL,
  type_key    TEXT NOT NULL,
  before      TEXT,
  after       TEXT,
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
CREATE INDEX type_changes_type ON type_changes (type_key, revision_id);

-- W4f (ADR 0135, the owner's decision of 15 December 2026): agents may resolve and edit feedback entries, but only on the
-- owner's instruction, in the owner's own words. Three changes, every entry and note already held carried forward:
--
-- 1. A new status, `duplicate`, with the entry it duplicates (`duplicate_of`). SQLite cannot widen a CHECK in place, so
--    the log's three tables are rebuilt (the notes and items first under new names pointing at the new entries table,
--    then the old tables dropped and the new ones renamed; the renames carry the references along).
-- 2. `settled_by`: the revision that settled an entry (a schema request answered by a type change, W4f).
-- 3. `feedback_changes`: each status change and edit an agent made on the owner's instruction, and each undo by the
--    owner: who, when, the owner's words, and the values before and after.
CREATE TABLE feedback_new (
  id           INTEGER PRIMARY KEY,
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  number       INTEGER NOT NULL,
  title        TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('defect', 'data loss', 'ergonomics', 'documentation', 'schema request')),
  severity     TEXT NOT NULL CHECK (severity IN ('wrong or lost canon', 'blocks work', 'friction')),
  status       TEXT NOT NULL DEFAULT 'observed'
               CHECK (status IN ('observed', 'reproduced', 'fixed', 'retested', 'not a defect', 'won''t fix', 'duplicate')),
  tool         TEXT,
  report       TEXT NOT NULL,
  fixed_in     TEXT,
  author       TEXT NOT NULL,
  tools_hash   TEXT,
  build        TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  duplicate_of INTEGER REFERENCES feedback_new (id),
  settled_by   TEXT,
  UNIQUE (wiki_id, number)
);
INSERT INTO feedback_new (id, wiki_id, number, title, kind, severity, status, tool, report, fixed_in, author, tools_hash,
                          build, created_at, updated_at)
  SELECT id, wiki_id, number, title, kind, severity, status, tool, report, fixed_in, author, tools_hash, build,
         created_at, updated_at FROM feedback;

CREATE TABLE feedback_items_new (
  feedback_id INTEGER NOT NULL REFERENCES feedback_new (id),
  uid         TEXT NOT NULL,
  PRIMARY KEY (feedback_id, uid)
) WITHOUT ROWID;
INSERT INTO feedback_items_new (feedback_id, uid) SELECT feedback_id, uid FROM feedback_items;

CREATE TABLE feedback_notes_new (
  id          INTEGER PRIMARY KEY,
  feedback_id INTEGER NOT NULL REFERENCES feedback_new (id),
  text        TEXT NOT NULL,
  status_from TEXT,
  status_to   TEXT,
  author      TEXT NOT NULL,
  tools_hash  TEXT,
  build       TEXT,
  created_at  INTEGER NOT NULL
);
INSERT INTO feedback_notes_new (id, feedback_id, text, status_from, status_to, author, tools_hash, build, created_at)
  SELECT id, feedback_id, text, status_from, status_to, author, tools_hash, build, created_at FROM feedback_notes;

DROP TABLE feedback_notes;
DROP TABLE feedback_items;
DROP TABLE feedback;
ALTER TABLE feedback_new RENAME TO feedback;
ALTER TABLE feedback_items_new RENAME TO feedback_items;
ALTER TABLE feedback_notes_new RENAME TO feedback_notes;
CREATE INDEX feedback_status ON feedback (wiki_id, status, number);
CREATE INDEX feedback_items_uid ON feedback_items (uid);
CREATE INDEX feedback_notes_entry ON feedback_notes (feedback_id, id);

CREATE TABLE feedback_changes (
  id          INTEGER PRIMARY KEY,
  feedback_id INTEGER NOT NULL REFERENCES feedback (id),
  -- status: a status set on the owner's instruction; edit: title, kind, severity or items changed; undo: the owner
  -- undid an earlier change (`undoes`).
  kind        TEXT NOT NULL CHECK (kind IN ('status', 'edit', 'undo')),
  author      TEXT NOT NULL,
  owner_words TEXT,
  before      TEXT NOT NULL,
  after       TEXT NOT NULL,
  undoes      INTEGER REFERENCES feedback_changes (id),
  undone_by   INTEGER REFERENCES feedback_changes (id),
  created_at  INTEGER NOT NULL
);
CREATE INDEX feedback_changes_entry ON feedback_changes (feedback_id, id);
