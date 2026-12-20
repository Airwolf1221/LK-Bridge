-- ADR 0156. Keep the evidence even after another agent marks the answer again.
CREATE TABLE answer_resets (
  id INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  answered_at INTEGER NOT NULL,
  reset_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  previous TEXT NOT NULL
);
CREATE INDEX answer_resets_question ON answer_resets(question_id, answered_at);

-- A named fact, passage or document also identifies its owning record.
CREATE VIEW question_entities AS
  SELECT question_id, item_id AS entity_id FROM question_items WHERE item_kind='entity'
  UNION ALL SELECT i.question_id, f.subject_id FROM question_items i JOIN facts f ON f.id=i.item_id WHERE i.item_kind='fact'
  UNION ALL SELECT i.question_id, d.entity_id FROM question_items i JOIN documents d ON d.id=i.item_id WHERE i.item_kind='document'
  UNION ALL SELECT i.question_id, d.entity_id FROM question_items i JOIN blocks b ON b.id=i.item_id
    JOIN documents d ON d.id=b.document_id WHERE i.item_kind='block'
  UNION ALL SELECT q.id, p.entity_id FROM questions q JOIN points p ON p.id=q.point_id
  UNION ALL SELECT q.id, f.subject_id FROM questions q JOIN facts f ON f.point_id=q.point_id WHERE f.deleted=0;
