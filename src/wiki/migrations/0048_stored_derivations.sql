-- Performance review of December 2026 (docs/reviews/2026-12-performance-audit.md): store what the
-- bridge used to re-derive on every request.
--
-- 1. The prose check's identity vocabulary (finding 1): a per-wiki version that moves only when a
--    fact the vocabulary reads, or an entity it could name, changes. The triggers below are the
--    vocabulary's true inputs, exactly: facts of the properties vocabulary() and its name
--    dictionary read (culture, species, life_state, naming_culture, name, alias), and the entity
--    columns those reads use (type_key, display_name, person_id, deleted). Any other write leaves
--    the version alone, so a prose-only edit reuses the cached vocabulary.
CREATE TABLE vocabulary_versions (
  wiki_id INTEGER PRIMARY KEY REFERENCES wikis (id),
  version INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER vocabulary_fact_inserted AFTER INSERT ON facts
  WHEN NEW.property IN ('culture', 'species', 'life_state', 'naming_culture', 'name', 'alias') BEGIN
  INSERT INTO vocabulary_versions(wiki_id, version) VALUES(NEW.wiki_id, 1)
    ON CONFLICT(wiki_id) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER vocabulary_fact_updated AFTER UPDATE ON facts
  WHEN NEW.property IN ('culture', 'species', 'life_state', 'naming_culture', 'name', 'alias')
    OR OLD.property IN ('culture', 'species', 'life_state', 'naming_culture', 'name', 'alias') BEGIN
  INSERT INTO vocabulary_versions(wiki_id, version) VALUES(NEW.wiki_id, 1)
    ON CONFLICT(wiki_id) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER vocabulary_fact_deleted AFTER DELETE ON facts
  WHEN OLD.property IN ('culture', 'species', 'life_state', 'naming_culture', 'name', 'alias') BEGIN
  INSERT INTO vocabulary_versions(wiki_id, version) VALUES(OLD.wiki_id, 1)
    ON CONFLICT(wiki_id) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER vocabulary_entity_updated AFTER UPDATE OF type_key, display_name, person_id, deleted ON entities BEGIN
  INSERT INTO vocabulary_versions(wiki_id, version) VALUES(NEW.wiki_id, 1)
    ON CONFLICT(wiki_id) DO UPDATE SET version = version + 1;
END;
CREATE TRIGGER vocabulary_entity_deleted AFTER DELETE ON entities BEGIN
  INSERT INTO vocabulary_versions(wiki_id, version) VALUES(OLD.wiki_id, 1)
    ON CONFLICT(wiki_id) DO UPDATE SET version = version + 1;
END;

-- 2. The sweep ranking (finding 3): the latest applied revision sequence per person (a person's
--    lives count for the person, as revision_entities.person_id already records), maintained by
--    the same bookkeeping that records revision_entities (migration 0041). The queue reads this
--    table instead of re-deriving the maximum over every person's whole history on each handout.
--    A revert is itself an applied revision, so the maximum only ever moves forward and this
--    trigger maintains it exactly. The fill below is the old query's own expression, so the
--    stored values start identical to it.
CREATE TABLE sweep_rank (
  person_id INTEGER PRIMARY KEY REFERENCES entities (id),
  last_seq INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO sweep_rank
  SELECT re.person_id, max(r.application_seq) FROM revision_entities re
  JOIN revisions r ON r.id = re.revision_id WHERE r.application_seq IS NOT NULL
  GROUP BY re.person_id;
CREATE TRIGGER sweep_rank_applied AFTER UPDATE OF application_seq ON revisions
  WHEN NEW.application_seq IS NOT NULL BEGIN
  INSERT INTO sweep_rank(person_id, last_seq)
    SELECT person_id, NEW.application_seq FROM revision_entities WHERE revision_id = NEW.id
    ON CONFLICT(person_id) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq);
END;

-- 3. The timeline scale (finding 5): the maximum dated position, maintained on write instead of
--    three scans over every fact whenever any revision lands. Kept per wiki as the greatest
--    start_hi, value_hi and end_hi below the undated sentinel, over non-deleted facts - exactly
--    what timelineScale() computed. A fact's removal can only lower the true maximum, which the
--    cached scale tolerates (it sizes an axis; the scale is rebuilt exactly whenever the calendar
--    version changes), so only inserts and updates raise it.
CREATE TABLE timeline_maxima (
  wiki_id INTEGER PRIMARY KEY REFERENCES wikis (id),
  max_pos INTEGER NOT NULL DEFAULT -9007199254740991
);
INSERT INTO timeline_maxima
  SELECT wiki_id, max(m) FROM (
    SELECT wiki_id, max(start_hi) AS m FROM facts WHERE deleted = 0 AND start_hi < 9007199254740991 GROUP BY wiki_id
    UNION ALL SELECT wiki_id, max(value_hi) FROM facts WHERE deleted = 0 AND value_hi < 9007199254740991 GROUP BY wiki_id
    UNION ALL SELECT wiki_id, max(end_hi) FROM facts WHERE deleted = 0 AND end_hi < 9007199254740991 GROUP BY wiki_id
  ) GROUP BY wiki_id;
CREATE TRIGGER timeline_max_inserted AFTER INSERT ON facts WHEN NEW.deleted = 0 BEGIN
  INSERT INTO timeline_maxima(wiki_id, max_pos) VALUES(NEW.wiki_id,
    max(CASE WHEN NEW.start_hi < 9007199254740991 THEN NEW.start_hi ELSE -9007199254740991 END,
        CASE WHEN NEW.value_hi < 9007199254740991 THEN NEW.value_hi ELSE -9007199254740991 END,
        CASE WHEN NEW.end_hi < 9007199254740991 THEN NEW.end_hi ELSE -9007199254740991 END))
    ON CONFLICT(wiki_id) DO UPDATE SET max_pos = max(max_pos, excluded.max_pos);
END;
CREATE TRIGGER timeline_max_updated AFTER UPDATE ON facts WHEN NEW.deleted = 0 BEGIN
  INSERT INTO timeline_maxima(wiki_id, max_pos) VALUES(NEW.wiki_id,
    max(CASE WHEN NEW.start_hi < 9007199254740991 THEN NEW.start_hi ELSE -9007199254740991 END,
        CASE WHEN NEW.value_hi < 9007199254740991 THEN NEW.value_hi ELSE -9007199254740991 END,
        CASE WHEN NEW.end_hi < 9007199254740991 THEN NEW.end_hi ELSE -9007199254740991 END))
    ON CONFLICT(wiki_id) DO UPDATE SET max_pos = max(max_pos, excluded.max_pos);
END;
