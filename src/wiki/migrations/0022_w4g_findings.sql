-- W4g (ADR 0136): two more kinds of finding.
--
-- `mention`: a block whose stored text holds escaped mention syntax (`\[\[`), left by an edit that wrote a mention
-- inside another mention's words before such an edit was refused (FB-047). Raised on each such block by a once-only
-- pass, and resolved when an edit repairs the block.
-- `overlap`: two values of a one-at-a-time field held over the same time (FB-048), raised at apply by the live checks
-- and, for those already stored, by a once-only pass; identical duplicates are named as duplicates.
--
-- Every finding the wiki holds is carried forward as it is; nothing else changes.
--
-- hint: findings is rebuilt to widen its kinds; finding_revisions and sweep_reviews refer to it, so the check waits
-- for the commit.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE findings_copy AS SELECT * FROM findings;
DROP INDEX findings_open_key;
DROP INDEX findings_entity;
DROP INDEX findings_revision;
DROP INDEX findings_item;
DROP INDEX findings_kind;
DROP INDEX IF EXISTS findings_state_id;
DROP TABLE findings;
CREATE TABLE findings (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  kind        TEXT NOT NULL CHECK (kind IN ('lifespan', 'prose', 'deduction', 'identity_copy', 'sweep', 'unlinked_name', 'mention', 'overlap')),
  key         TEXT NOT NULL,
  entity_id   INTEGER REFERENCES entities (id),
  item_kind   TEXT CHECK (item_kind IN ('entity', 'fact', 'block')),
  item_id     INTEGER,
  text        TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '{}',
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved', 'dismissed')),
  revision_id INTEGER REFERENCES revisions (id),
  closed_rev  INTEGER REFERENCES revisions (id),
  reason      TEXT,
  created_at  INTEGER NOT NULL,
  closed_at   INTEGER
);
INSERT INTO findings SELECT * FROM findings_copy;
DROP TABLE findings_copy;
CREATE UNIQUE INDEX findings_open_key ON findings (wiki_id, key) WHERE state = 'open';
CREATE INDEX findings_entity ON findings (entity_id, state);
CREATE INDEX findings_revision ON findings (revision_id) WHERE revision_id IS NOT NULL;
CREATE INDEX findings_item ON findings (item_kind, item_id) WHERE state = 'open';
CREATE INDEX findings_kind ON findings (wiki_id, kind, state);
CREATE INDEX findings_state_id ON findings (wiki_id, state, id);
