-- W4h.2 (ADR 0147, amendment 1; FB-062): a question withdrawn by reverting the revision that asked it.
--
-- `questions.state` allows only `open` and `answered` (a CHECK), and `answer_outcomes` refers to `questions`, so the table
-- is not rebuilt: a withdrawal is a row of its own, naming the question and the revert that withdrew it. A question
-- with a withdrawal is no longer open: it leaves `wiki_open_questions` and the Questions page's open list, and stays in
-- history with the revision that withdrew it. A revert of that revert deletes the row (a side effect undone), and the
-- question is open again. An answered question is never withdrawn.
--
-- Nothing existing changes: every question is carried forward as it is. The once-only pass `w4h-questions-withdrawn`
-- withdraws a question still open whose asking revision was reverted before this.
CREATE TABLE question_withdrawals (
  question_id  INTEGER NOT NULL PRIMARY KEY REFERENCES questions (id),
  revision_id  INTEGER NOT NULL REFERENCES revisions (id),
  withdrawn_at INTEGER NOT NULL
);
CREATE INDEX question_withdrawals_revision ON question_withdrawals (revision_id);
