-- W4g.2 (ADR 0137): a fact's value may be a recurring date (FB-013, FB-010: a festival every year on Azah 16th, a
-- market every week on one weekday). Its parts are kept in value_date as JSON, with no position of its own; the fact's
-- start and end say when it applies, as for any fact.
--
-- And an entity-valued fact may say whose side it was on (FB-017: a battle's participants, each on a side, which is
-- words or an entity), in two new columns, empty for every fact the wiki holds.
--
-- facts is rebuilt to widen value_kind and add the side; every row is carried forward as it is, with its id, so the full-text index
-- (whose rowids are fact ids) and every reference to a fact stay right. Nothing else changes.
--
-- hint: facts is rebuilt to widen its value kinds; knowledge refers to it, so the check waits for the commit.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE facts_copy AS SELECT * FROM facts;
DROP TRIGGER facts_fts_insert;
DROP TRIGGER facts_fts_update;
DROP INDEX facts_subject;
DROP INDEX facts_value_entity;
DROP INDEX facts_contest;
DROP INDEX facts_when;
DROP INDEX IF EXISTS facts_subject_rev;
DROP INDEX IF EXISTS facts_point;
DROP TABLE facts;
CREATE TABLE facts (
  id           INTEGER PRIMARY KEY,
  uid          TEXT NOT NULL UNIQUE,
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  subject_id   INTEGER NOT NULL REFERENCES entities (id),
  property     TEXT NOT NULL,
  role         TEXT,
  value_kind   TEXT NOT NULL CHECK (value_kind IN ('text', 'entity', 'date', 'number', 'enum', 'recurring')),
  value_text   TEXT,
  value_entity INTEGER REFERENCES entities (id),
  value_number REAL,
  value_date   TEXT,
  value_lo     INTEGER,
  value_hi     INTEGER,
  start_date   TEXT,
  end_date     TEXT,
  start_lo     INTEGER NOT NULL,
  start_hi     INTEGER NOT NULL,
  end_lo       INTEGER NOT NULL,
  end_hi       INTEGER NOT NULL,
  -- A date of this fact the current calendar does not have: the open question about it (never moved silently).
  date_problem INTEGER REFERENCES questions (id),
  status       TEXT NOT NULL DEFAULT 'established' CHECK (status IN ('established', 'deduction', 'unresolved')),
  contest_id   INTEGER REFERENCES contests (id),
  document_id  INTEGER REFERENCES documents (id),
  -- A deduction's source facts and the rulings a fact cites: uids (JSON), versioned with the fact; indexed in `refs`.
  sources      TEXT NOT NULL DEFAULT '[]',
  rulings      TEXT NOT NULL DEFAULT '[]',
  -- A deduction one of whose sources changed since (design 3A: flagged automatically).
  stale        INTEGER NOT NULL DEFAULT 0,
  version      INTEGER NOT NULL DEFAULT 1,
  deleted      INTEGER NOT NULL DEFAULT 0,
  created_rev  INTEGER REFERENCES revisions (id),
  updated_rev  INTEGER REFERENCES revisions (id),
  note         TEXT,
  point_id     INTEGER REFERENCES points (id),
  side_text    TEXT,
  side_entity  INTEGER REFERENCES entities (id)
);
INSERT INTO facts (id, uid, wiki_id, subject_id, property, role, value_kind, value_text, value_entity, value_number,
                   value_date, value_lo, value_hi, start_date, end_date, start_lo, start_hi, end_lo, end_hi,
                   date_problem, status, contest_id, document_id, sources, rulings, stale, version, deleted,
                   created_rev, updated_rev, note, point_id)
  SELECT id, uid, wiki_id, subject_id, property, role, value_kind, value_text, value_entity, value_number,
         value_date, value_lo, value_hi, start_date, end_date, start_lo, start_hi, end_lo, end_hi,
         date_problem, status, contest_id, document_id, sources, rulings, stale, version, deleted,
         created_rev, updated_rev, note, point_id
  FROM facts_copy;
DROP TABLE facts_copy;
CREATE INDEX facts_subject ON facts (subject_id, property) WHERE deleted = 0;
CREATE INDEX facts_value_entity ON facts (value_entity) WHERE value_entity IS NOT NULL AND deleted = 0;
CREATE INDEX facts_contest ON facts (contest_id) WHERE contest_id IS NOT NULL;
CREATE INDEX facts_when ON facts (wiki_id, property, start_lo, end_hi) WHERE deleted = 0;
CREATE INDEX facts_subject_rev ON facts (subject_id, updated_rev);
CREATE INDEX facts_point ON facts (point_id) WHERE point_id IS NOT NULL;
CREATE INDEX facts_side_entity ON facts (side_entity) WHERE side_entity IS NOT NULL AND deleted = 0;
CREATE TRIGGER facts_fts_insert AFTER INSERT ON facts WHEN new.deleted = 0 AND new.value_text IS NOT NULL BEGIN
  INSERT INTO facts_fts (rowid, value_text) VALUES (new.id, new.value_text);
END;
CREATE TRIGGER facts_fts_update AFTER UPDATE OF value_text, deleted ON facts BEGIN
  INSERT INTO facts_fts (facts_fts, rowid, value_text)
    SELECT 'delete', old.id, old.value_text WHERE old.deleted = 0 AND old.value_text IS NOT NULL;
  INSERT INTO facts_fts (rowid, value_text)
    SELECT new.id, new.value_text WHERE new.deleted = 0 AND new.value_text IS NOT NULL;
END;
