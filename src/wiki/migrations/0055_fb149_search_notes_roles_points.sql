-- FB-149 (issue #286, ADR 0168): search covers fact notes, fact roles and the words of open unresolved points.
--
-- An agent replacing an old name for the owner found eight further uses in fact notes, a participant's role and open
-- points that wiki_search could not return, and told the owner twice that nothing was left. `facts_fts` indexes a
-- fact's value only; it stays as it is, because the names checks and name lookups match it as "a value". Notes and
-- roles get an index of their own beside it, so a hit can say where its words were found, and points get one too.
--
-- Both are external-content FTS5 tables over their rows, kept in step by triggers (insert, update and delete), and
-- filled here from what is stored. Deleted facts stay out, as do settled and withdrawn points.

CREATE VIRTUAL TABLE facts_extra_fts USING fts5 (
  note,
  role,
  content = 'facts',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER facts_extra_fts_insert AFTER INSERT ON facts
  WHEN new.deleted = 0 AND (new.note IS NOT NULL OR new.role IS NOT NULL) BEGIN
  INSERT INTO facts_extra_fts (rowid, note, role) VALUES (new.id, new.note, new.role);
END;
CREATE TRIGGER facts_extra_fts_update AFTER UPDATE OF note, role, deleted ON facts BEGIN
  INSERT INTO facts_extra_fts (facts_extra_fts, rowid, note, role)
    SELECT 'delete', old.id, old.note, old.role WHERE old.deleted = 0 AND (old.note IS NOT NULL OR old.role IS NOT NULL);
  INSERT INTO facts_extra_fts (rowid, note, role)
    SELECT new.id, new.note, new.role WHERE new.deleted = 0 AND (new.note IS NOT NULL OR new.role IS NOT NULL);
END;
CREATE TRIGGER facts_extra_fts_delete AFTER DELETE ON facts
  WHEN old.deleted = 0 AND (old.note IS NOT NULL OR old.role IS NOT NULL) BEGIN
  INSERT INTO facts_extra_fts (facts_extra_fts, rowid, note, role) VALUES ('delete', old.id, old.note, old.role);
END;
INSERT INTO facts_extra_fts (rowid, note, role)
  SELECT id, note, role FROM facts WHERE deleted = 0 AND (note IS NOT NULL OR role IS NOT NULL);

CREATE VIRTUAL TABLE points_fts USING fts5 (
  text,
  content = 'points',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER points_fts_insert AFTER INSERT ON points WHEN new.state = 'open' BEGIN
  INSERT INTO points_fts (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER points_fts_update AFTER UPDATE OF text, state ON points BEGIN
  INSERT INTO points_fts (points_fts, rowid, text) SELECT 'delete', old.id, old.text WHERE old.state = 'open';
  INSERT INTO points_fts (rowid, text) SELECT new.id, new.text WHERE new.state = 'open';
END;
CREATE TRIGGER points_fts_delete AFTER DELETE ON points WHEN old.state = 'open' BEGIN
  INSERT INTO points_fts (points_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
INSERT INTO points_fts (rowid, text) SELECT id, text FROM points WHERE state = 'open';
