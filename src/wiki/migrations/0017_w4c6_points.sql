-- W4c.6 (ADR 0127): unresolved points are not questions (the owner's decision, 15 December 2026).
--
-- A point records what is not established about an entity: its words, its entity, the facts or blocks it concerns
-- where known, and who recorded it and when (its revision). It is recorded, edited, narrowed or settled through
-- revisions; settling closes it with the revision that settled it, so a revert opens it again. A question stays what the
-- owner must decide: an agent's `wiki_ask`, a revert's overlap, a date the calendar could not keep, and the import's own
-- specific questions (the mononym surnames). A question may be about a point (`questions.point_id`); an explicitly
-- unresolved fact cites a point (`facts.point_id`), never a question.
--
-- Carried forward here, nothing re-imported:
--
-- 1. Every question the import made from a page's "Unresolved Material" becomes a point on its entity, with the same
--    words, the facts and blocks it named, and its history: the revision that recorded it and when; an answered one
--    becomes a settled point (the answer its settlement, the answering revision the one that settled it, and that
--    revision's revert opens the point again). The question row stays, marked `became_point`, so older revisions that
--    name it still read; it is no longer listed or counted as a question.
--    The import's questions from unresolved material are those it opened that no fact of the same import revision
--    cites. The mononym questions are cited by their surname fact in that revision, and stay questions.
-- 2. Every question an explicitly unresolved fact cites, now or in its history, and that did not become a point (the
--    mononym questions, and any an agent opened for a fact) stays a question; a point with its words is recorded on its
--    entity, the fact cites the point, and the question is about the point.
-- 3. The facts' recorded states (`changes`) name the point where they named the question, so a revert puts back the
--    point a fact cited.
--
-- `facts.question_id` goes: a fact cites a point, never a question.

CREATE TABLE points (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  wiki_id       INTEGER NOT NULL REFERENCES wikis (id),
  entity_id     INTEGER NOT NULL REFERENCES entities (id),
  text          TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'settled', 'withdrawn')),
  settlement    TEXT,
  ruling_id     INTEGER REFERENCES rulings (id),
  settled_rev   INTEGER REFERENCES revisions (id),
  settled_at    INTEGER,
  created_rev   INTEGER REFERENCES revisions (id),
  created_at    INTEGER NOT NULL,
  -- The question it was made from by this migration (converted, or cited by a fact), for the record.
  from_question INTEGER REFERENCES questions (id)
);
CREATE INDEX points_entity ON points (entity_id, state);
CREATE INDEX points_wiki ON points (wiki_id, state);

CREATE TABLE point_items (
  point_id  INTEGER NOT NULL REFERENCES points (id),
  item_kind TEXT NOT NULL CHECK (item_kind IN ('fact', 'block')),
  item_id   INTEGER NOT NULL,
  PRIMARY KEY (point_id, item_kind, item_id)
) WITHOUT ROWID;
CREATE INDEX point_items_item ON point_items (item_kind, item_id);

ALTER TABLE facts ADD COLUMN point_id INTEGER REFERENCES points (id);
CREATE INDEX facts_point ON facts (point_id) WHERE point_id IS NOT NULL;
ALTER TABLE questions ADD COLUMN point_id INTEGER REFERENCES points (id);
ALTER TABLE questions ADD COLUMN became_point INTEGER REFERENCES points (id);
CREATE INDEX questions_point ON questions (point_id) WHERE point_id IS NOT NULL;

-- 1. The import's questions from unresolved material.
CREATE TEMP TABLE w4c6_material AS
  SELECT q.id AS qid,
         (SELECT i.item_id FROM question_items i
           WHERE i.question_id = q.id AND i.item_kind = 'entity' ORDER BY i.item_id LIMIT 1) AS entity_id
    FROM questions q JOIN revisions v ON v.id = q.created_rev
   WHERE v.author = 'importer' AND q.kind = 'open'
     AND NOT EXISTS (
       SELECT 1 FROM changes c
        WHERE c.revision_id = q.created_rev AND c.item_kind = 'fact' AND json_extract(c.after, '$.question') = q.uid);

INSERT INTO points (uid, wiki_id, entity_id, text, state, settlement, ruling_id, settled_at, created_rev, created_at,
                    from_question)
  SELECT 'u_' || lower(hex(randomblob(8))), q.wiki_id, m.entity_id, q.text,
         CASE q.state WHEN 'answered' THEN 'settled' ELSE 'open' END,
         q.answer, q.ruling_id, q.answered_at, q.created_rev, q.created_at, q.id
    FROM w4c6_material m JOIN questions q ON q.id = m.qid
   WHERE m.entity_id IS NOT NULL
   ORDER BY q.id;

UPDATE questions SET became_point = (SELECT p.id FROM points p WHERE p.from_question = questions.id)
 WHERE id IN (SELECT from_question FROM points);

INSERT OR IGNORE INTO point_items (point_id, item_kind, item_id)
  SELECT p.id, i.item_kind, i.item_id
    FROM points p JOIN question_items i ON i.question_id = p.from_question
   WHERE i.item_kind IN ('fact', 'block');

-- An answered one: settled by the revision that answered it, whose revert opens the point again.
UPDATE points SET settled_rev = (
    SELECT s.revision_id FROM side_effects s
     WHERE json_extract(s.do_stmt, '$.sql') LIKE 'UPDATE questions SET state = ''answered''%'
       AND json_extract(s.do_stmt, '$.params[3]') = points.from_question
     ORDER BY s.revision_id DESC LIMIT 1)
 WHERE state = 'settled';

INSERT INTO side_effects (revision_id, seq, do_stmt, undo_stmt)
  SELECT p.settled_rev,
         (SELECT COALESCE(MAX(s.seq), 0) FROM side_effects s WHERE s.revision_id = p.settled_rev)
           + ROW_NUMBER() OVER (PARTITION BY p.settled_rev ORDER BY p.id),
         json_object(
           'sql', 'UPDATE points SET state = ''settled'', settlement = ?, ruling_id = ?, settled_rev = ?, settled_at = ? WHERE id = ?',
           'params', json_array(p.settlement, p.ruling_id, p.settled_rev, p.settled_at, p.id)),
         json_object(
           'sql', 'UPDATE points SET state = ''open'', settlement = NULL, ruling_id = NULL, settled_rev = NULL, settled_at = NULL WHERE id = ?',
           'params', json_array(p.id))
    FROM points p
   WHERE p.settled_rev IS NOT NULL;

-- 2. The questions facts cite (now, or in their recorded history) that stay questions: a point each, which the facts
-- cite and the question is about.
CREATE TEMP TABLE w4c6_cited (uid TEXT PRIMARY KEY) WITHOUT ROWID;
INSERT OR IGNORE INTO w4c6_cited
  SELECT json_extract(after, '$.question') FROM changes
   WHERE item_kind = 'fact' AND json_extract(after, '$.question') IS NOT NULL;
INSERT OR IGNORE INTO w4c6_cited
  SELECT json_extract(before, '$.question') FROM changes
   WHERE item_kind = 'fact' AND before IS NOT NULL AND json_extract(before, '$.question') IS NOT NULL;
INSERT OR IGNORE INTO w4c6_cited
  SELECT q.uid FROM facts f JOIN questions q ON q.id = f.question_id;

INSERT INTO points (uid, wiki_id, entity_id, text, state, created_rev, created_at, from_question)
  SELECT 'u_' || lower(hex(randomblob(8))), q.wiki_id,
         COALESCE(
           (SELECT i.item_id FROM question_items i
             WHERE i.question_id = q.id AND i.item_kind = 'entity' ORDER BY i.item_id LIMIT 1),
           (SELECT f.subject_id FROM facts f WHERE f.question_id = q.id ORDER BY f.id LIMIT 1),
           (SELECT f.subject_id FROM question_items i JOIN facts f ON f.id = i.item_id
             WHERE i.question_id = q.id AND i.item_kind = 'fact' ORDER BY f.id LIMIT 1),
           (SELECT e.id FROM changes c JOIN entities e ON e.uid = json_extract(c.after, '$.subject')
             WHERE c.item_kind = 'fact' AND json_extract(c.after, '$.question') = q.uid ORDER BY c.id LIMIT 1)),
         q.text, 'open', q.created_rev, q.created_at, q.id
    FROM questions q JOIN w4c6_cited c ON c.uid = q.uid
   WHERE q.became_point IS NULL
   ORDER BY q.id;

UPDATE questions SET point_id = (SELECT p.id FROM points p WHERE p.from_question = questions.id)
 WHERE became_point IS NULL AND id IN (SELECT from_question FROM points);

-- 3. The facts cite the point; their recorded states name it.
UPDATE facts SET point_id = (SELECT COALESCE(q.became_point, q.point_id) FROM questions q WHERE q.id = facts.question_id),
                 question_id = NULL
 WHERE question_id IS NOT NULL;

UPDATE changes SET after = json_set(json_remove(after, '$.question'), '$.point', (
    SELECT p.uid FROM questions q JOIN points p ON p.id = COALESCE(q.became_point, q.point_id)
     WHERE q.uid = json_extract(changes.after, '$.question')))
 WHERE item_kind = 'fact' AND json_type(after, '$.question') IS NOT NULL;

UPDATE changes SET before = json_set(json_remove(before, '$.question'), '$.point', (
    SELECT p.uid FROM questions q JOIN points p ON p.id = COALESCE(q.became_point, q.point_id)
     WHERE q.uid = json_extract(changes.before, '$.question')))
 WHERE item_kind = 'fact' AND before IS NOT NULL AND json_type(before, '$.question') IS NOT NULL;

DROP TABLE w4c6_material;
DROP TABLE w4c6_cited;

DROP INDEX facts_question;
ALTER TABLE facts DROP COLUMN question_id;
