-- A fresh answer can have the same words and millisecond as its predecessor.
ALTER TABLE questions ADD COLUMN answered_rev INTEGER REFERENCES revisions(id);

-- Global application order in this file. IDs are allocated when a draft opens.
-- The state transition and the allocation share SQLite's writer transaction.
-- Drafts and abandoned revisions have no sequence. Verification never renumbers.
ALTER TABLE revisions ADD COLUMN application_seq INTEGER;
ALTER TABLE revisions ADD COLUMN order_uncertain INTEGER NOT NULL DEFAULT 0;
WITH applied AS MATERIALIZED (
  SELECT id, applied_at, (SELECT MIN(c.id) FROM changes c WHERE c.revision_id=r.id) AS first_change
  FROM revisions r WHERE state IN ('applied','verified')
), numbered AS MATERIALIZED (
  SELECT id, ROW_NUMBER() OVER (ORDER BY applied_at, first_change, id) AS seq,
    applied_at IS NULL OR (COUNT(*) OVER w > 1 AND COUNT(first_change) OVER w < COUNT(*) OVER w) AS uncertain
  FROM applied WINDOW w AS (PARTITION BY applied_at)
)
UPDATE revisions SET application_seq=n.seq, order_uncertain=n.uncertain FROM numbered n WHERE revisions.id=n.id;

CREATE UNIQUE INDEX revision_application ON revisions(application_seq);
CREATE INDEX wiki_application ON revisions(wiki_id,application_seq);
CREATE TRIGGER apply_draft AFTER UPDATE OF state ON revisions
WHEN NEW.state IN ('applied','verified') AND NEW.application_seq IS NULL
BEGIN
  UPDATE revisions SET application_seq=(SELECT COALESCE(MAX(application_seq),0)+1 FROM revisions) WHERE id=NEW.id;
END;
-- Calendar revisions are inserted already applied.
CREATE TRIGGER insert_applied AFTER INSERT ON revisions
WHEN NEW.state IN ('applied','verified') AND NEW.application_seq IS NULL
BEGIN
  UPDATE revisions SET application_seq=(SELECT COALESCE(MAX(application_seq),0)+1 FROM revisions) WHERE id=NEW.id;
END;

-- Keep both the actual subject and the person a life belonged to at the time.
CREATE TABLE revision_entities (
  revision_id INTEGER NOT NULL REFERENCES revisions(id),
  entity_id INTEGER NOT NULL REFERENCES entities(id),
  person_id INTEGER NOT NULL REFERENCES entities(id),
  inferred INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(revision_id,entity_id,person_id)
) WITHOUT ROWID;
CREATE INDEX revisions_by_person ON revision_entities(person_id,revision_id);
CREATE INDEX revisions_by_entity ON revision_entities(entity_id,revision_id);

-- For old passages, find the owning document as it stood at the change,
-- including the before image of its first later edit if creation is absent.
-- Use the same rule to map a life to its person. A missing snapshot is
-- different from a snapshot with a null owner (a wiki-level document).
WITH images AS (
  SELECT id,revision_id,item_kind,item_id,after AS image FROM changes
  UNION ALL SELECT id,revision_id,item_kind,item_id,before FROM changes WHERE before IS NOT NULL
), docs AS MATERIALIZED (
  SELECT i.id, i.revision_id, d.entity_id,
    COALESCE((SELECT after FROM changes WHERE item_kind='document' AND item_id=d.id AND id<=i.id ORDER BY id DESC LIMIT 1),
             (SELECT before FROM changes WHERE item_kind='document' AND item_id=d.id AND id>i.id ORDER BY id LIMIT 1)) AS doc
  FROM images i JOIN documents d ON d.uid=json_extract(i.image,'$.document') WHERE i.item_kind='block'
), subjects AS (
  SELECT id,revision_id,item_id AS eid,image AS entity,0 AS fallback FROM images WHERE item_kind='entity'
  UNION ALL SELECT i.id,i.revision_id,e.id,NULL,0 FROM images i JOIN entities e
    ON e.uid=json_extract(i.image,CASE i.item_kind WHEN 'fact' THEN '$.subject' ELSE '$.entity' END)
    WHERE i.item_kind IN ('fact','document')
  UNION ALL SELECT d.id,d.revision_id,CASE WHEN d.doc IS NULL THEN d.entity_id ELSE e.id END,NULL,d.doc IS NULL
    FROM docs d LEFT JOIN entities e ON e.uid=json_extract(d.doc,'$.entity')
), mapped AS MATERIALIZED (
  SELECT s.*, COALESCE(entity,
    (SELECT after FROM changes WHERE item_kind='entity' AND item_id=s.eid AND id<=s.id ORDER BY id DESC LIMIT 1),
    (SELECT before FROM changes WHERE item_kind='entity' AND item_id=s.eid AND id>s.id ORDER BY id LIMIT 1)) AS snapshot
  FROM subjects s
)
INSERT INTO revision_entities
SELECT m.revision_id,e.id,COALESCE(p.id,CASE WHEN snapshot IS NULL THEN e.person_id END,e.id),
       MAX(fallback OR snapshot IS NULL)
FROM mapped m JOIN entities e ON e.id=m.eid LEFT JOIN entities p ON p.uid=json_extract(snapshot,'$.person')
GROUP BY 1,2,3;

-- Capture each side while the apply transaction still owns the changes.
-- Rehomes and moves therefore keep the departing subject as well as the arrival.
CREATE TRIGGER change_entities AFTER INSERT ON changes
BEGIN
  INSERT OR IGNORE INTO revision_entities(revision_id,entity_id,person_id)
  SELECT NEW.revision_id,e.id,COALESCE(p.id,CASE WHEN NEW.item_kind!='entity' THEN e.person_id END,e.id)
  FROM (SELECT NEW.after AS image UNION ALL SELECT NEW.before WHERE NEW.before IS NOT NULL) i
  JOIN entities e ON e.id=CASE NEW.item_kind
    WHEN 'entity' THEN NEW.item_id
    WHEN 'fact' THEN (SELECT id FROM entities WHERE uid=json_extract(i.image,'$.subject'))
    WHEN 'document' THEN (SELECT id FROM entities WHERE uid=json_extract(i.image,'$.entity'))
    WHEN 'block' THEN (SELECT entity_id FROM documents WHERE uid=json_extract(i.image,'$.document'))
  END
  LEFT JOIN entities p ON p.uid=json_extract(i.image,'$.person');
END;

-- Recover only an unambiguous original answer. Never give an old outcome
-- or reset to a replacement merely because the clock tick was the same.
WITH answers AS MATERIALIZED (
 SELECT q.id, MIN(s.revision_id) AS rev
 FROM side_effects s JOIN revisions r ON r.id=s.revision_id
 JOIN questions q ON q.id=json_extract(s.do_stmt,'$.params[#-1]')
 WHERE r.reverts IS NULL AND r.application_seq IS NOT NULL
 AND json_extract(s.do_stmt,'$.sql') LIKE 'UPDATE questions SET state = ''answered''%'
 AND q.answer=json_extract(s.do_stmt,'$.params[0]') AND q.answered_at=json_extract(s.do_stmt,'$.params[1]')
 GROUP BY q.id HAVING COUNT(*)=1
)
UPDATE questions SET answered_rev=a.rev FROM answers a WHERE questions.id=a.id;
ALTER TABLE answer_outcomes ADD COLUMN answered_rev INTEGER REFERENCES revisions(id);
ALTER TABLE answer_outcomes ADD COLUMN decision_version TEXT;
ALTER TABLE answer_resets ADD COLUMN answered_rev INTEGER REFERENCES revisions(id);
UPDATE answer_outcomes SET decision_version=lower(hex(randomblob(16))),
  answered_rev=(SELECT answered_rev FROM questions WHERE id=question_id AND answered_at=answer_outcomes.answered_at);
UPDATE answer_resets SET answered_rev=(SELECT answered_rev FROM questions WHERE id=question_id AND answered_at=answer_resets.answered_at);
CREATE INDEX overlap_origin ON questions(created_rev) WHERE kind='revert_overlap';
