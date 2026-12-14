-- W4b.2 (ADR 0121): the nightly sweeps.
--
-- 1. A sweep run: one night's review, handed out to the sweeping agent a few entities at a time, up to the nightly cap
--    (WIKI_SWEEP_NIGHTLY_CAP). `handed` counts the entities handed out so far; `finished_at` is set when the night's
--    summary is asked for.
-- 2. A review: one entity reviewed in a run, at the revision the entity then stood at (the latest revision that changed
--    it, its documents, blocks or facts, or one of its lives'), with what came of it: clean, fixed (the revisions that
--    fixed it), asked (the questions raised with wiki_ask) or left (a finding of kind `sweep`). The next run hands out
--    the entities changed since their last review first, then the least recently reviewed.
-- 3. Findings gain the kind `sweep`: what a sweep could not fix after one retry. A dismissal is remembered by its key,
--    like every finding's, so a dismissed sweep finding is never raised again.
CREATE TABLE sweep_runs (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  cap         INTEGER NOT NULL,
  handed      INTEGER NOT NULL DEFAULT 0,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX sweep_runs_wiki ON sweep_runs (wiki_id, started_at);

CREATE TABLE sweep_handed (
  run_id    INTEGER NOT NULL REFERENCES sweep_runs (id),
  entity_id INTEGER NOT NULL REFERENCES entities (id),
  PRIMARY KEY (run_id, entity_id)
) WITHOUT ROWID;

CREATE TABLE sweep_reviews (
  id          INTEGER PRIMARY KEY,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  run_id      INTEGER REFERENCES sweep_runs (id),
  entity_id   INTEGER NOT NULL REFERENCES entities (id),
  revision_id INTEGER REFERENCES revisions (id),
  outcome     TEXT NOT NULL CHECK (outcome IN ('clean', 'fixed', 'asked', 'left')),
  revisions   TEXT NOT NULL DEFAULT '[]',
  questions   TEXT NOT NULL DEFAULT '[]',
  finding_id  INTEGER REFERENCES findings (id),
  note        TEXT,
  reviewed_at INTEGER NOT NULL
);
CREATE INDEX sweep_reviews_entity ON sweep_reviews (entity_id, reviewed_at);
CREATE INDEX sweep_reviews_run ON sweep_reviews (run_id);

-- hint: findings is rebuilt to widen its kinds; finding_revisions and sweep_reviews refer to it, so the check waits
-- for the commit.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE findings_copy AS SELECT * FROM findings;
DROP INDEX findings_open_key;
DROP INDEX findings_entity;
DROP INDEX findings_revision;
DROP INDEX findings_item;
DROP INDEX findings_kind;
DROP TABLE findings;
CREATE TABLE findings (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  kind        TEXT NOT NULL CHECK (kind IN ('lifespan', 'prose', 'deduction', 'identity_copy', 'sweep')),
  key         TEXT NOT NULL,
  entity_id   INTEGER REFERENCES entities (id),
  item_kind   TEXT CHECK (item_kind IN ('entity', 'fact', 'block')),
  item_id     INTEGER,
  text        TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '{}',
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved', 'dismissed')),
  revision_id INTEGER REFERENCES revisions (id),
  closed_rev  INTEGER REFERENCES revisions (id),
  reason      TEXT,
  created_at  INTEGER NOT NULL,
  closed_at   INTEGER
);
INSERT INTO findings SELECT * FROM findings_copy;
DROP TABLE findings_copy;
CREATE UNIQUE INDEX findings_open_key ON findings (wiki_id, key) WHERE state = 'open';
CREATE INDEX findings_entity ON findings (entity_id, state);
CREATE INDEX findings_revision ON findings (revision_id) WHERE revision_id IS NOT NULL;
CREATE INDEX findings_item ON findings (item_kind, item_id) WHERE state = 'open';
CREATE INDEX findings_kind ON findings (wiki_id, kind, state);
