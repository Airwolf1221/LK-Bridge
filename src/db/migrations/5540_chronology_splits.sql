-- v3 F15 (ADR 0090): the split of an age table into parts, as the owner approved it, and how far it has got. One row
-- per split; its phase advances as each ordered step is done and verified, so a split stopped at any point resumes
-- where it stopped (every phase is also idempotent against what LegendKeeper holds). While a split is running or
-- stopped, the chronology automation and the row tools leave its age alone. No data changes.
CREATE TABLE chronology_splits (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id         TEXT NOT NULL REFERENCES projects (id),
  age                TEXT NOT NULL,
  source_document_id TEXT NOT NULL,
  plan               TEXT NOT NULL,
  phase              TEXT NOT NULL,
  state              TEXT NOT NULL CHECK (state IN ('running', 'stopped', 'complete', 'cancelled')),
  progress           TEXT NOT NULL DEFAULT '{}',
  error              TEXT,
  jobs               TEXT NOT NULL DEFAULT '[]',
  actor              TEXT NOT NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  completed_at       INTEGER
);
CREATE INDEX chronology_splits_project ON chronology_splits (project_id, state);
