-- ADR 0160. A run stays a run after release, expiry or clearing inferences.
CREATE TABLE enrichment_runs (id INTEGER PRIMARY KEY REFERENCES workstreams(id));
INSERT INTO enrichment_runs
  SELECT workstream_id FROM enrichment_handed WHERE workstream_id IS NOT NULL
  UNION SELECT workstream_id FROM enrichments WHERE workstream_id IS NOT NULL
  UNION SELECT id FROM workstreams WHERE title LIKE 'Enrichment:%';
CREATE TRIGGER enrichment_run_started AFTER INSERT ON workstreams WHEN NEW.title LIKE 'Enrichment:%' BEGIN
  INSERT OR IGNORE INTO enrichment_runs VALUES(NEW.id);
END;
CREATE TRIGGER enrichment_run_named AFTER UPDATE OF title ON workstreams WHEN NEW.title LIKE 'Enrichment:%' BEGIN
  INSERT OR IGNORE INTO enrichment_runs VALUES(NEW.id);
END;
CREATE TRIGGER enrichment_run_used AFTER INSERT ON enrichment_runs BEGIN
  INSERT OR IGNORE INTO enrichment_pending SELECT id FROM revisions
    WHERE workstream_id=NEW.id AND application_seq IS NOT NULL;
END;

CREATE INDEX enrichment_answers ON answer_outcome_revisions(revision_id);
CREATE TRIGGER enrichment_answer AFTER INSERT ON answer_outcome_revisions BEGIN
  INSERT OR IGNORE INTO enrichment_pending VALUES(NEW.revision_id);
END;
CREATE TABLE enrichment_check_holds (
  token TEXT PRIMARY KEY NOT NULL, entity_id INTEGER NOT NULL REFERENCES entities(id),
  neighbour INTEGER NOT NULL REFERENCES entities(id), author TEXT NOT NULL, principal_id TEXT,
  expires INTEGER NOT NULL, application_seq INTEGER NOT NULL, resolved_at INTEGER, revisions TEXT
);
CREATE INDEX check_history ON enrichment_check_holds(entity_id,neighbour,application_seq);
CREATE UNIQUE INDEX check_hold ON enrichment_check_holds(entity_id,neighbour) WHERE resolved_at IS NULL;
CREATE TABLE enrichment_fixes (id INTEGER PRIMARY KEY REFERENCES revisions(id));

-- Identify new interactive records directly. Initial imported credit may
-- predate tracking, but a live handout must never move the check baseline.
ALTER TABLE enrichments ADD COLUMN handout_token TEXT REFERENCES enrichment_handed(token);

-- Freeze the old connected reasons once. Subsequent enrichment records
-- must neither discard outstanding checks nor resurrect resolved ones.
ALTER TABLE enrichment_due ADD COLUMN checks TEXT NOT NULL DEFAULT '[]';
ALTER TABLE enrichment_due ADD COLUMN check_count INTEGER NOT NULL DEFAULT 0;
CREATE TABLE enrichment_check_start (seq INTEGER NOT NULL, converted INTEGER);
CREATE TABLE enrichment_previous_checks (
  entity_id INTEGER NOT NULL, neighbour INTEGER NOT NULL, revisions TEXT NOT NULL,
  baseline INTEGER NOT NULL, PRIMARY KEY(entity_id,neighbour)
) WITHOUT ROWID;
INSERT INTO enrichment_previous_checks
  SELECT d.entity_id,e.id,j.value -> 'revisions',
    coalesce((SELECT application_seq FROM enrichments a WHERE a.entity_id=d.entity_id
      ORDER BY outcome='enriched' DESC,id DESC LIMIT 1),0)
  FROM enrichment_due d,json_each(d.reasons) j JOIN entities e ON e.uid=j.value ->> 'entity'
  WHERE j.value ->> 'kind'='connected';
INSERT INTO enrichment_check_start SELECT coalesce(max(application_seq),0),
  (SELECT count(*) FROM enrichment_previous_checks) FROM revisions;
