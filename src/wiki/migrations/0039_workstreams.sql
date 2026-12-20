-- ADR 0155. No reliable attribution exists for earlier openings or decisions.
ALTER TABLE workstreams ADD COLUMN opened_by TEXT;
ALTER TABLE feedback ADD COLUMN workstream_id INTEGER REFERENCES workstreams(id);
CREATE INDEX feedback_workstream ON feedback(workstream_id) WHERE workstream_id IS NOT NULL;
CREATE INDEX questions_workstream ON questions(workstream_id) WHERE workstream_id IS NOT NULL;

-- Earlier reports can identify a workstream through a linked revision or question.
-- An explicit filing takes precedence. UNION counts each report once per stream.
CREATE VIEW workstream_feedback AS
  SELECT workstream_id, id AS feedback_id FROM feedback WHERE workstream_id IS NOT NULL
  UNION
  SELECT r.workstream_id, f.id FROM feedback f
    JOIN feedback_items i ON i.feedback_id=f.id
    JOIN revisions r ON r.uid=i.uid AND r.wiki_id=f.wiki_id
    WHERE f.workstream_id IS NULL AND r.workstream_id IS NOT NULL
  UNION
  SELECT q.workstream_id, f.id FROM feedback f
    JOIN feedback_items i ON i.feedback_id=f.id
    JOIN questions q ON q.uid=i.uid AND q.wiki_id=f.wiki_id
    WHERE f.workstream_id IS NULL AND q.workstream_id IS NOT NULL;
