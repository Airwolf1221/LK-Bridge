-- OPS4 (ADR 0137, part 5): LegendKeeper's history leaves bridge.db.
--
-- `npm run db:archive-lk` (src/db/lk-archive.ts) copies the LegendKeeper-era history into a separate SQLite file beside
-- the backups (lk-archive-<date>.db.gz), checks it, then deletes it from this database. Once only.
--
-- 1. The archive's record: one row. `state` is `written` once the file is checked and compressed, `deleting` while
--    the rows go, `done` at the end. The dashboard, bridge_info and the readers of a job, proposal or journal entry
--    that has gone name `file` from here.
CREATE TABLE lk_archive (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  file           TEXT NOT NULL,
  path           TEXT NOT NULL,
  cutoff         INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('written', 'deleting', 'done')),
  sha256         TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  db_bytes       INTEGER NOT NULL,
  counts         TEXT NOT NULL,
  kept_snapshots TEXT NOT NULL,
  finished_at    INTEGER,
  result         TEXT
);

-- 2. What went into the archive, by kind and id (jobs, proposals, journal entries, snapshots, snapshot runs, appraisal
--    and audit runs, audit findings): the deletion works from this list (so an interrupted run continues exactly where
--    it stopped), and a reader asked for one of them says it is archived, and where, instead of "not found". A job's,
--    proposal's or journal entry's project and principal are kept, so an agent is told only of its own (another
--    principal's still looks like one that never was).
CREATE TABLE lk_archive_ids (
  kind         TEXT NOT NULL,
  id           TEXT NOT NULL,
  project_id   TEXT,
  principal_id TEXT,
  PRIMARY KEY (kind, id)
) WITHOUT ROWID;
