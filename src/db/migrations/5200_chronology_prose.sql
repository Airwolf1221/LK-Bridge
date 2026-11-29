-- v3 F14 (ADR 0084): the chronology prose clean-up.
--
-- 1. The migration map: one stored, permanent map per build, one row per chronology row, giving the row's date and KCY
--    before a calendar migration (from a chosen full snapshot) and now (the newest snapshot and its change overlays).
--    Built from snapshots only: no LegendKeeper request. One ACTIVE map per project; a rebuilt or discarded map is kept
--    (findings made from it name it in their evidence).
CREATE TABLE chronology_migration_maps (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects (id),
  state               TEXT NOT NULL CHECK (state IN ('active', 'replaced', 'discarded')),
  before_snapshot_id  TEXT NOT NULL,
  before_taken_at     INTEGER NOT NULL,
  now_snapshot_id     TEXT NOT NULL,
  now_taken_at        INTEGER NOT NULL,
  now_base_snapshot_id TEXT NOT NULL,
  previous_map_id     TEXT,
  counts              TEXT NOT NULL,
  notes               TEXT NOT NULL,
  built_by            TEXT NOT NULL,
  built_at            INTEGER NOT NULL,
  ended_at            INTEGER
);
CREATE INDEX chronology_migration_maps_project ON chronology_migration_maps (project_id, state);

CREATE TABLE chronology_migration_rows (
  map_id              TEXT NOT NULL REFERENCES chronology_migration_maps (id) ON DELETE CASCADE,
  row_id              TEXT NOT NULL,
  age                 TEXT NOT NULL,
  -- null: the row is only in "now" (added) or only in "before" (deleted or replaced)
  old_document_id     TEXT,
  new_document_id     TEXT,
  old_date_text       TEXT,
  old_shape           TEXT,                    -- JSON: the structural reading of the old Date cell (null: unreadable)
  old_kcy_text        TEXT,
  old_kcy             TEXT,                    -- JSON: { start, end } (null: no value)
  new_date_text       TEXT,
  new_shape           TEXT,                    -- JSON
  new_reading         TEXT,                    -- JSON: the current engine's reading (null: unreadable)
  new_kcy_text        TEXT,
  new_kcy             TEXT,                    -- JSON: the engine's KCY for the new date (null: not determined)
  old_description     TEXT,
  new_description     TEXT,
  description_changed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (map_id, row_id)
);

-- 2. The prose check's runs (the nightly audit's and "Run the prose check now"): what each covered, and its counts.
CREATE TABLE chronology_prose_runs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id          TEXT NOT NULL REFERENCES projects (id),
  trigger             TEXT NOT NULL,
  map_id              TEXT,
  snapshot_id         TEXT,
  snapshot_taken_at   INTEGER,
  coverage            TEXT NOT NULL,
  counts              TEXT NOT NULL,
  summary             TEXT NOT NULL,
  started_at          INTEGER NOT NULL,
  finished_at         INTEGER NOT NULL
);
CREATE INDEX chronology_prose_runs_project ON chronology_prose_runs (project_id, id);
