-- OPS5 (ADR 0148): the feedback log's export on Google Drive, for build sessions.
--
-- The bridge renders the wiki's feedback log to `<data dir>/feedback/LK-Bridge feedback log.md` whenever it changes; the
-- off-site runner (lk-bridge-offsite.service) uploads that file, unencrypted, to a Drive folder of its own (never inside
-- the encrypted copy's folder) when its fingerprint differs from the last one uploaded. One row: what each side last
-- did. The bridge writes the `written_*` columns; the runner writes the rest. Nothing secret is ever stored here.
CREATE TABLE feedback_export (
  id                    INTEGER PRIMARY KEY CHECK (id = 1),
  -- The bridge: when it last wrote the file, the file's SHA-256, and how many entries it holds (open in full, closed).
  written_at            INTEGER,
  written_fingerprint   TEXT,
  written_open          INTEGER,
  written_closed        INTEGER,
  -- The runner: its last attempt, its last good upload (the file's SHA-256 then, the Drive folder, the file's id and
  -- link), and the last error in plain words (cleared by the next good upload).
  attempted_at          INTEGER,
  uploaded_at           INTEGER,
  uploaded_fingerprint  TEXT,
  drive_folder          TEXT,
  drive_file_id         TEXT,
  drive_link            TEXT,
  error                 TEXT,
  error_at              INTEGER,
  updated_at            INTEGER NOT NULL
);
INSERT INTO feedback_export (id, updated_at) VALUES (1, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
