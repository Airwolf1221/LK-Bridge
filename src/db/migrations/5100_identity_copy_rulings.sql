-- R4 B8: the owner's "Keeps its own identity" for an `owner_identity_copy_drift` page (v3 F7d, ADR 0077 A10). A page of
-- a character's set may differ from its owner's identity on purpose (Mehrana al-Khalid's two incarnations): the owner
-- rules that it keeps its own identity, and the finding is silent for that page. As F6c's "Keep it here" (migration
-- 4820) and F5a's "Keep this tag here" (4100): a ruling for one page, tied to its state when made, a SHA-256 of the
-- page's copyable identity rows and its identity page's (the check's own `state`). While both are unchanged the finding
-- is silent; once either changes, the ruling has lapsed and the check reports the page again. Owner only, audited
-- (`audits.keep_identity`).
CREATE TABLE identity_copy_rulings (
  project_id   TEXT NOT NULL,
  page_id      TEXT NOT NULL,
  page_name    TEXT NOT NULL,
  identity_id  TEXT NOT NULL,                  -- the identity page the copies are judged against
  state_hash   TEXT NOT NULL,                  -- sha256 of both pages' copyable identity rows when the ruling was made
  reason       TEXT NOT NULL,
  by           TEXT NOT NULL,
  at           INTEGER NOT NULL,
  PRIMARY KEY (project_id, page_id)
);
