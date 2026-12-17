-- W5b.3 (ADR 0144): whether each answer the owner gave has been carried out into the wiki.
--
-- `answer_outcomes`: an agent's record about one answered question (never a revision: a record about canon, not canon):
-- `carried_out`, with the revisions that did it (`answer_outcome_revisions`), or `nothing_to_change`, with a reason
-- (canon already said so). It is about the answer given at `answered_at`: an answer reverted and given again is to
-- carry out again. No row (or one about an earlier answer) means the answer is still to carry out. The owner's
-- “To carry out” on the Questions page deletes the row. A once-only pass (`w5b3-answers-carried-out`) records the
-- answers a later revision already cites.
CREATE TABLE answer_outcomes (
  question_id INTEGER PRIMARY KEY REFERENCES questions (id),
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  answered_at INTEGER NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('carried_out', 'nothing_to_change')),
  reason      TEXT,
  author      TEXT NOT NULL,
  decided_at  INTEGER NOT NULL
);
CREATE INDEX answer_outcomes_wiki ON answer_outcomes (wiki_id);

CREATE TABLE answer_outcome_revisions (
  question_id INTEGER NOT NULL REFERENCES questions (id),
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  PRIMARY KEY (question_id, revision_id)
) WITHOUT ROWID;

-- The queue reads answered questions oldest first.
CREATE INDEX questions_answered ON questions (wiki_id, state, answered_at);
