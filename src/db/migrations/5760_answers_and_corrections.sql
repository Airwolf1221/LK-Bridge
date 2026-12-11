-- I1.3 (ADR 0102): questions the owner can answer and action; clean-up writes LegendKeeper accepts.
--
-- 1. The owner's decisions gain "Not now" (`not_now`: closed, raised again once the passages change) and `answered`
--    (the owner answered a question: awaiting its corrections, or the sweep acting on the owner's words). "Dismiss" is
--    gone: an item dismissed before reads as "Not a conflict" (`intentional`), which is what the owner meant by it.
--    SQLite cannot widen a CHECK, so the table is rebuilt with every row kept.
CREATE TABLE inconsistency_decisions_new (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  item_key            TEXT NOT NULL,
  source              TEXT NOT NULL CHECK (source IN ('rule', 'agent')),
  decision            TEXT NOT NULL CHECK (decision IN ('intentional', 'dismissed', 'not_now', 'answered', 'fixing',
                                                        'fixed', 'fix_failed')),
  subject             TEXT NOT NULL DEFAULT '',
  subject_key         TEXT NOT NULL DEFAULT '',
  summary             TEXT NOT NULL DEFAULT '',
  note                TEXT NOT NULL DEFAULT '',
  job_id              TEXT,
  proposal_id         TEXT,
  error               TEXT,
  match_keys          TEXT NOT NULL DEFAULT '[]',
  decided_at          INTEGER NOT NULL,
  decided_by          TEXT NOT NULL,
  PRIMARY KEY (project_id, item_key)
);
INSERT INTO inconsistency_decisions_new (project_id, item_key, source, decision, subject, subject_key, summary, note,
  job_id, proposal_id, error, match_keys, decided_at, decided_by)
  SELECT project_id, item_key, source, CASE decision WHEN 'dismissed' THEN 'intentional' ELSE decision END, subject,
    subject_key, summary, note, job_id, proposal_id, error, match_keys, decided_at, decided_by
  FROM inconsistency_decisions;
DROP TABLE inconsistency_decisions;
ALTER TABLE inconsistency_decisions_new RENAME TO inconsistency_decisions;
CREATE INDEX inconsistency_decisions_subject ON inconsistency_decisions (project_id, subject_key);

-- 2. Reports: the `not_now` state, and `linked_item`: the answered item a follow-up report corrects (the sweep filing
--    the owner's answer as stale reports, basis owner). Rebuilt for the CHECK, every row kept; dismissed reads as
--    intentional (above).
CREATE TABLE inconsistency_reports_new (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects (id),
  subject             TEXT NOT NULL,
  subject_key         TEXT NOT NULL,
  aspect              TEXT NOT NULL,
  conflict            TEXT NOT NULL,
  reasoning           TEXT NOT NULL,
  authority_page_id   TEXT NOT NULL,
  passages            TEXT NOT NULL,
  dedupe_key          TEXT NOT NULL,
  state               TEXT NOT NULL CHECK (state IN ('open', 'intentional', 'dismissed', 'not_now', 'fixed')),
  principal_id        TEXT NOT NULL,
  principal_label     TEXT NOT NULL,
  run                 TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  kind                TEXT NOT NULL DEFAULT 'stale'
    CHECK (kind IN ('stale', 'authority_outdated', 'internal', 'unowned', 'question')),
  basis               TEXT,
  question            TEXT,
  answer              TEXT,
  flipped             INTEGER NOT NULL DEFAULT 0,
  linked_item         TEXT
);
INSERT INTO inconsistency_reports_new (id, project_id, subject, subject_key, aspect, conflict, reasoning,
  authority_page_id, passages, dedupe_key, state, principal_id, principal_label, run, created_at, kind, basis, question,
  answer, flipped)
  SELECT id, project_id, subject, subject_key, aspect, conflict, reasoning, authority_page_id, passages, dedupe_key,
    CASE state WHEN 'dismissed' THEN 'intentional' ELSE state END, principal_id, principal_label, run, created_at, kind,
    basis, question, answer, flipped
  FROM inconsistency_reports;
DROP TABLE inconsistency_reports;
ALTER TABLE inconsistency_reports_new RENAME TO inconsistency_reports;
CREATE INDEX inconsistency_reports_project ON inconsistency_reports (project_id, state, subject_key);
CREATE INDEX inconsistency_reports_dedupe ON inconsistency_reports (project_id, dedupe_key);
CREATE INDEX inconsistency_reports_run ON inconsistency_reports (project_id, principal_id, run);
CREATE INDEX inconsistency_reports_linked ON inconsistency_reports (project_id, linked_item);

-- 3. One row per losing passage of a decided item: its own correction, its own Fix or Edit and apply. `pending` until
--    it is written (`fixing` while its job runs, `corrected` once it finished) or its text changed on the page by other
--    means (`changed`). The item closes when every row is corrected or changed.
CREATE TABLE inconsistency_corrections (
  project_id          TEXT NOT NULL REFERENCES projects (id),
  item_key            TEXT NOT NULL,                       -- ir:…
  passage_id          TEXT NOT NULL,
  page_id             TEXT NOT NULL,
  page_name           TEXT NOT NULL,
  lifecycle           TEXT,
  document_id         TEXT,
  block_id            TEXT,
  field               TEXT,
  section             TEXT,
  text                TEXT NOT NULL,                       -- the losing passage as it was decided
  correction          TEXT,                                -- the suggested correction (an agent's, or none yet)
  correction_by       TEXT,                                -- who suggested it (an agent's label; a follow-up report's)
  report_id           TEXT,                                -- the follow-up report that carried the correction
  state               TEXT NOT NULL CHECK (state IN ('pending', 'fixing', 'corrected', 'changed')),
  job_id              TEXT,
  proposal_id         TEXT,
  error               TEXT,                                -- the last write's error (shown; the row is pending again)
  ordinal             INTEGER NOT NULL DEFAULT 0,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  PRIMARY KEY (project_id, item_key, passage_id)
);
CREATE INDEX inconsistency_corrections_state ON inconsistency_corrections (project_id, state);

-- 4. A clean-up write LegendKeeper refused: the block it refused and why (JSON), so the proposal is open again with the
--    reason and Edit and apply offered on those blocks.
ALTER TABLE cleanup_proposals ADD COLUMN refused TEXT NOT NULL DEFAULT '[]';

-- 5. Proposals that failed with INVALID_CONTENT before the writes were normalised go back to open, with the reason.
UPDATE cleanup_proposals
  SET state = 'open', job_id = NULL,
      error = 'Reopened: LegendKeeper refused the earlier write (' || COALESCE(error, 'INVALID_CONTENT') ||
              '). The clean-up now tidies its edits before sending them: Accept again, or Edit and apply.'
  WHERE state = 'failed'
    AND (error LIKE '%INVALID_CONTENT%' OR error LIKE '%invalid content%' OR error LIKE '%Invalid content%');
