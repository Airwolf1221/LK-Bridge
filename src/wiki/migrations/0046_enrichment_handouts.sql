-- Keep single-use tokens after they leave the queue. Existing reservations
-- predate principal ids and continue to use their original author check.
ALTER TABLE enrichment_handed RENAME TO old_enrichment_handed;
CREATE TABLE enrichment_handed (
  token TEXT PRIMARY KEY NOT NULL,
  entity_id INTEGER NOT NULL REFERENCES entities(id),
  author TEXT NOT NULL, principal_id TEXT, expires INTEGER NOT NULL,
  workstream_id INTEGER REFERENCES workstreams(id),
  application_seq INTEGER NOT NULL, type_key TEXT NOT NULL,
  checklist_version INTEGER NOT NULL, fields_version INTEGER NOT NULL,
  flag_id INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'held' CHECK(state IN ('held','recorded','released','replaced','cancelled')),
  recorded_at INTEGER, outcome TEXT, replacement TEXT, release_reason TEXT
);
CREATE UNIQUE INDEX enrichment_hold ON enrichment_handed(entity_id) WHERE state='held';
INSERT INTO enrichment_handed(entity_id,token,author,expires,workstream_id,application_seq,type_key,checklist_version,fields_version,flag_id)
SELECT entity_id,token,author,expires,workstream_id,application_seq,type_key,checklist_version,fields_version,flag_id
FROM old_enrichment_handed;
DROP TABLE old_enrichment_handed;
