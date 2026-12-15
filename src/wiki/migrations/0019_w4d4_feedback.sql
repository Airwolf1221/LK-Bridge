-- W4d.4 (ADR 0131): a feedback log in the bridge. Agents report what the bridge's tools did wrong or made hard (a
-- defect, data lost, friction, a gap in the guide, a schema they need); the owner reads it on the dashboard's Feedback
-- page and turns it into build briefs. It lives in the wiki's file, so it is backed up with the wiki, but it is never
-- canon: no revision makes or changes an entry, no check reads it, and nothing writes it to the repository.
--
-- An entry is numbered per wiki (FB-001, FB-002 …). Its report is JSON: what was done (the tool and the smallest
-- arguments), what happened, what was expected, its effect on canon (none, prevented, or changed, with the revisions),
-- the workaround and how sure the reporter is. The server stamps the tools version, the build, the connection and the
-- time; for a fix, the version it was fixed in.
CREATE TABLE feedback (
  id          INTEGER PRIMARY KEY,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  number      INTEGER NOT NULL,
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('defect', 'data loss', 'ergonomics', 'documentation', 'schema request')),
  severity    TEXT NOT NULL CHECK (severity IN ('wrong or lost canon', 'blocks work', 'friction')),
  status      TEXT NOT NULL DEFAULT 'observed'
              CHECK (status IN ('observed', 'reproduced', 'fixed', 'retested', 'not a defect', 'won''t fix')),
  -- The tool the report is about (report.did.tool), for filtering.
  tool        TEXT,
  report      TEXT NOT NULL,
  -- For "fixed": the bridge version (or build) it was fixed in.
  fixed_in    TEXT,
  author      TEXT NOT NULL,
  tools_hash  TEXT,
  build       TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (wiki_id, number)
);
CREATE INDEX feedback_status ON feedback (wiki_id, status, number);

-- What an entry is about: revisions, entities, documents, blocks, facts, findings, questions and points, by uid
-- (checked when linked). A uid, so it still names the item after the item is deleted.
CREATE TABLE feedback_items (
  feedback_id INTEGER NOT NULL REFERENCES feedback (id),
  uid         TEXT NOT NULL,
  PRIMARY KEY (feedback_id, uid)
) WITHOUT ROWID;
CREATE INDEX feedback_items_uid ON feedback_items (uid);

-- Notes added later (a retest, a second occurrence, the owner's reply), each a status change when it is one.
CREATE TABLE feedback_notes (
  id          INTEGER PRIMARY KEY,
  feedback_id INTEGER NOT NULL REFERENCES feedback (id),
  text        TEXT NOT NULL,
  status_from TEXT,
  status_to   TEXT,
  author      TEXT NOT NULL,
  tools_hash  TEXT,
  build       TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX feedback_notes_entry ON feedback_notes (feedback_id, id);
