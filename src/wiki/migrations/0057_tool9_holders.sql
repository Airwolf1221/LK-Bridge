-- TOOL-9 (brief #342, ADR 0170): a sweep run and a draft are their connection's.
--
-- One agent summarised another's sweep and so closed it with two pages unreviewed; another added to a draft that was
-- not its own and then abandoned it. A run now keeps the connection that began it (its principal id, as handouts and
-- revisions keep it, never a credential) and its author label for the refusal's words. A draft already keeps its
-- creator (`revisions.creator_principal`, migration 0049, which never changes); who holds it now, and when it was
-- last touched, are kept beside it, so that a stale draft can be taken over and each takeover recorded.
--
-- Runs and drafts from before have no connection recorded and are left as they are: anyone may use them, as before.

ALTER TABLE sweep_runs ADD COLUMN principal_id TEXT;
ALTER TABLE sweep_runs ADD COLUMN author TEXT;
CREATE INDEX sweep_runs_open_principal ON sweep_runs (principal_id, wiki_id)
  WHERE finished_at IS NULL AND principal_id IS NOT NULL;

-- A draft's holder now (absent: its creator) and its last change by that holder (absent: when it was opened).
CREATE TABLE draft_holds (
  revision_id  INTEGER PRIMARY KEY REFERENCES revisions (id),
  principal_id TEXT NOT NULL,
  touched_at   INTEGER NOT NULL
);

-- Each takeover: from whom, by whom, when and why (`removed`: its connection is gone; `stale`: untouched for a day).
CREATE TABLE draft_takeovers (
  id             INTEGER PRIMARY KEY,
  revision_id    INTEGER NOT NULL REFERENCES revisions (id),
  from_principal TEXT NOT NULL,
  by_principal   TEXT NOT NULL,
  by_author      TEXT NOT NULL,
  why            TEXT NOT NULL CHECK (why IN ('removed', 'stale')),
  at             INTEGER NOT NULL
);
CREATE INDEX draft_takeovers_revision ON draft_takeovers (revision_id);
