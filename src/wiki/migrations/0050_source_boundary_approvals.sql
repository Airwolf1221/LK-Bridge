-- An owner decision binds to one checked reference at the inspected versions.
CREATE TABLE source_boundary_approvals (
  id INTEGER PRIMARY KEY,
  wiki_id INTEGER NOT NULL REFERENCES wikis(id),
  document_id INTEGER NOT NULL REFERENCES documents(id),
  block_id INTEGER NOT NULL REFERENCES blocks(id),
  document_version INTEGER NOT NULL,
  block_version INTEGER NOT NULL,
  sentence TEXT NOT NULL,
  phrase TEXT NOT NULL,
  phrase_start INTEGER NOT NULL,
  patterns TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at INTEGER,
  revoke_reason TEXT
);

CREATE UNIQUE INDEX source_boundary_active ON source_boundary_approvals
  (wiki_id, document_id, block_id, document_version, block_version, sentence, phrase, phrase_start, patterns)
  WHERE revoked_at IS NULL;
