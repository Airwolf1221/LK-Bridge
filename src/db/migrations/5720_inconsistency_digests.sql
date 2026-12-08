-- I1.1: each sweep subject's digest, computed in the background after the full-text index changes (sliced, one subject
-- at a time), so the sweep queue compares stored digests with the checks instead of recomputing every subject.
--
-- `generation` names everything the answer was computed from (the index's newest snapshot, the rules, the tree, the
-- declarations): while it is current the row is the answer. `fingerprint` names what this subject's passages depend on
-- (its names, the pages holding them, each page's content and scope): after a change elsewhere, a row whose fingerprint
-- still matches is reused without recomputing its passages. The digest is the one inconsistency_subject_context gives and
-- inconsistency_mark_checked records, unchanged.
CREATE TABLE inconsistency_subject_digests (
  project_id   TEXT NOT NULL REFERENCES projects (id),
  subject_key  TEXT NOT NULL,
  generation   TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  digest       TEXT NOT NULL,
  passages     INTEGER NOT NULL,
  computed_at  INTEGER NOT NULL,
  PRIMARY KEY (project_id, subject_key)
);
