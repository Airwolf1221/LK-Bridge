-- ADR 0121, amended 20 December. Existing reservations have no known baseline.
-- Keep the last record's unread changes with the handout so later edits cannot
-- alter the report. No canon changes or historical guesses.
ALTER TABLE sweep_handed ADD COLUMN handed_seq INTEGER REFERENCES revisions(application_seq);
ALTER TABLE sweep_handed ADD COLUMN unread TEXT NOT NULL DEFAULT '[]';

-- ADR 0128: only unfinished runs can still hold work. Keep sweep_runs_wiki for history.
CREATE INDEX active_run ON sweep_runs(wiki_id, COALESCE(active_at, started_at))
WHERE finished_at IS NULL;
