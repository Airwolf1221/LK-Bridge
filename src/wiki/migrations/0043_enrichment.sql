-- ADR 0159. Keep the existing immutable types.version as the address of
-- each definition. A label-only edit must not invalidate enrichment.
CREATE TABLE enrichment_versions (
  wiki_id INTEGER NOT NULL, type_key TEXT NOT NULL, version INTEGER NOT NULL,
  checklist_version INTEGER NOT NULL, fields_version INTEGER NOT NULL,
  PRIMARY KEY(wiki_id,type_key,version),
  FOREIGN KEY(wiki_id,type_key,version) REFERENCES types(wiki_id,key,version) ON DELETE CASCADE
) WITHOUT ROWID;
INSERT INTO enrichment_versions SELECT wiki_id,key,version,version,version FROM types;

CREATE VIEW enrichment_types AS
SELECT v.* FROM enrichment_versions v
WHERE v.version=(SELECT version FROM types WHERE wiki_id=v.wiki_id AND key=v.type_key
                 ORDER BY approved DESC, version DESC LIMIT 1);

CREATE TRIGGER enrichment_type AFTER INSERT ON types BEGIN
  INSERT INTO enrichment_versions
  SELECT NEW.wiki_id, NEW.key, NEW.version,
    CASE WHEN json_extract(t.definition,'$.checklist') IS json_extract(NEW.definition,'$.checklist')
         THEN COALESCE(v.checklist_version,NEW.version) ELSE NEW.version END,
    CASE WHEN json_extract(t.definition,'$.fields','$.lifecycle','$.incarnations')
              IS json_extract(NEW.definition,'$.fields','$.lifecycle','$.incarnations')
         THEN v.fields_version ELSE NEW.version END
    FROM (SELECT 1) LEFT JOIN types t ON t.wiki_id=NEW.wiki_id AND t.key=NEW.key
     AND t.version=(SELECT version FROM types WHERE wiki_id=NEW.wiki_id AND key=NEW.key
                    AND version<NEW.version ORDER BY approved DESC, version DESC LIMIT 1)
    LEFT JOIN enrichment_versions v ON v.wiki_id=t.wiki_id AND v.type_key=t.key AND v.version=t.version;
END;

-- One flag per origin per page. A type instruction applies to its current
-- members independently. Never reuse an id after an unflag and reflag.
CREATE TABLE enrichment_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id INTEGER NOT NULL REFERENCES entities(id),
  origin TEXT NOT NULL, -- empty for an individual flag, otherwise its type
  note TEXT, flagged_at INTEGER NOT NULL,
  UNIQUE(entity_id,origin)
);
CREATE TABLE enrichment_handed (
  entity_id INTEGER PRIMARY KEY REFERENCES entities(id),
  token TEXT NOT NULL UNIQUE, author TEXT NOT NULL, expires INTEGER NOT NULL,
  workstream_id INTEGER REFERENCES workstreams(id),
  application_seq INTEGER NOT NULL, type_key TEXT NOT NULL,
  checklist_version INTEGER NOT NULL, fields_version INTEGER NOT NULL,
  flag_id INTEGER NOT NULL
);
CREATE TABLE enrichments (
  id INTEGER PRIMARY KEY, entity_id INTEGER NOT NULL REFERENCES entities(id),
  application_seq INTEGER NOT NULL, type_key TEXT NOT NULL,
  checklist_version INTEGER NOT NULL, fields_version INTEGER NOT NULL,
  author TEXT NOT NULL, recorded_at INTEGER NOT NULL,
  workstream_id INTEGER REFERENCES workstreams(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('enriched','partly','skipped')),
  note TEXT, revisions TEXT NOT NULL,
  inferred INTEGER NOT NULL DEFAULT 0,
  inference TEXT CHECK(inference IN ('enriched','covered','progress')),
  CHECK(outcome='enriched' OR length(trim(COALESCE(note,'')))>0)
);
CREATE INDEX enrichment_history ON enrichments(entity_id,id);
CREATE INDEX enrichment_credit ON enrichments(entity_id,id) WHERE outcome='enriched';
