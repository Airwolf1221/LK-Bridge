-- Derived, replaceable state. The queue index also covers Overview's GROUP BY.
CREATE TABLE enrichment_due (
  entity_id INTEGER PRIMARY KEY REFERENCES entities(id) ON DELETE CASCADE,
  wiki_id INTEGER NOT NULL, type_key TEXT NOT NULL,
  state TEXT NOT NULL, reasons TEXT NOT NULL, mask INTEGER NOT NULL,
  priority INTEGER, last_attempt INTEGER, name TEXT NOT NULL, uid TEXT NOT NULL
);
CREATE INDEX enrichment_queue ON enrichment_due
  (wiki_id,type_key,priority,last_attempt,name COLLATE NOCASE,uid) WHERE priority IS NOT NULL;
CREATE INDEX enrichment_counts ON enrichment_due (wiki_id,type_key,state,mask);
CREATE INDEX overview_unreviewed ON revisions(wiki_id, reviewed_at, state)
  WHERE state IN ('applied','verified') AND reviewed_at IS NULL;

-- Reject pre-baseline edits without fetching the (often large) revision body.
CREATE INDEX enrichment_since ON revisions(id,application_seq,uid)
  WHERE housekeeping=0 AND author NOT GLOB 'bridge (*)';

-- Only committed work reaches the background reader. Previews and failed
-- transactions roll these small hints back along with the changes.
CREATE TABLE enrichment_pending (revision_id INTEGER PRIMARY KEY);
CREATE TABLE enrichment_dirty (entity_id INTEGER PRIMARY KEY);
CREATE TRIGGER enrichment_applied AFTER UPDATE OF application_seq ON revisions
WHEN NEW.application_seq IS NOT NULL AND OLD.application_seq IS NULL BEGIN
  INSERT OR IGNORE INTO enrichment_pending VALUES (NEW.id);
END;

-- Keep disappearing endpoints too. A removed link can take away a reason
-- even though it no longer appears in the post-commit neighbourhood.
CREATE TRIGGER enrichment_unlink AFTER DELETE ON links BEGIN
  INSERT OR IGNORE INTO enrichment_dirty SELECT coalesce(person_id,id) FROM entities
    WHERE id IN (OLD.from_entity, OLD.to_entity, (SELECT entity_id FROM documents WHERE id=OLD.to_document));
END;
CREATE TRIGGER enrichment_link AFTER INSERT ON links BEGIN
  INSERT OR IGNORE INTO enrichment_dirty SELECT coalesce(person_id,id) FROM entities
    WHERE id IN (NEW.from_entity, NEW.to_entity, (SELECT entity_id FROM documents WHERE id=NEW.to_document));
END;
CREATE TRIGGER enrichment_unreference AFTER DELETE ON refs BEGIN
  INSERT OR IGNORE INTO enrichment_dirty SELECT coalesce(person_id,id) FROM entities
    WHERE id=CASE OLD.to_kind WHEN 'entity' THEN OLD.to_id WHEN 'fact' THEN
      (SELECT subject_id FROM facts WHERE id=OLD.to_id) END;
END;
CREATE TRIGGER enrichment_reference AFTER INSERT ON refs BEGIN
  INSERT OR IGNORE INTO enrichment_dirty SELECT coalesce(person_id,id) FROM entities
    WHERE id=CASE NEW.to_kind WHEN 'entity' THEN NEW.to_id WHEN 'fact' THEN
      (SELECT subject_id FROM facts WHERE id=NEW.to_id) END;
END;

CREATE TRIGGER enrichment_record AFTER INSERT ON enrichments BEGIN
  INSERT OR IGNORE INTO enrichment_dirty VALUES (NEW.entity_id);
END;
CREATE TRIGGER enrichment_clear AFTER DELETE ON enrichments BEGIN
  INSERT OR IGNORE INTO enrichment_dirty VALUES (OLD.entity_id);
END;
CREATE TRIGGER enrichment_flag AFTER INSERT ON enrichment_flags BEGIN
  INSERT OR IGNORE INTO enrichment_dirty VALUES (NEW.entity_id);
END;
CREATE TRIGGER enrichment_unflag AFTER DELETE ON enrichment_flags BEGIN
  INSERT OR IGNORE INTO enrichment_dirty VALUES (OLD.entity_id);
END;
