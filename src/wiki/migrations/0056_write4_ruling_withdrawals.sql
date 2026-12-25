-- WRITE-4 (issue #302, ADR 0169): reverting the revision that made a ruling (an answer that became one, or the owner's
-- own) withdraws it. A withdrawn ruling is kept, with when it was withdrawn and by which revision: it can't be cited
-- again, no longer holds up deleting a page in its scope, and says it is withdrawn wherever it is shown or cited. What
-- already rests on it stays. The withdrawal is a side effect of the revert, so reverting the revert takes it away again.
--
-- Nothing stored is changed: a ruling whose revision was reverted before this stays as it is, and a later ruling can
-- supersede it.

CREATE TABLE ruling_withdrawals (
  ruling_id    INTEGER PRIMARY KEY REFERENCES rulings (id),
  revision_id  INTEGER NOT NULL REFERENCES revisions (id),
  withdrawn_at INTEGER NOT NULL
);
CREATE INDEX ruling_withdrawals_revision ON ruling_withdrawals (revision_id);
