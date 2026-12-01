-- Retain the original wording and cell boundaries alongside the searchable, clipped text.
ALTER TABLE appraisal_fts_rows ADD COLUMN source_parts TEXT;
DELETE FROM appraisal_index_state;

CREATE TABLE undated_reports (
  project_id TEXT NOT NULL REFERENCES projects(id),
  key TEXT NOT NULL,
  actor TEXT NOT NULL,
  quote TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (project_id, key, actor, quote)
) WITHOUT ROWID;

CREATE TABLE undated_decisions (
  project_id TEXT NOT NULL REFERENCES projects(id),
  key TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('dated','unresolved','not_event','duplicate')),
  date TEXT,
  duplicate_of TEXT,
  note TEXT,
  actor TEXT NOT NULL,
  PRIMARY KEY (project_id, key)
) WITHOUT ROWID;
