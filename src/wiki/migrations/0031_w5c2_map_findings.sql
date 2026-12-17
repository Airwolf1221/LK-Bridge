-- W5c.2 (ADR 0143): the `map` finding, a map feature that disagrees with the facts (src/wiki/maps/findings.ts): a
-- political region of a polity that did not exist then; a place's pin inside a polity's control region when the
-- place's own facts name another; a control region when the polity's own facts give that control to another. Raised
-- at apply by the live checks and, for the maps already held, by a once-only pass; a finding is on the feature
-- (`item_kind` `feature`).
--
-- Written from 0026's definition (W5b.2): every kind it admits, `same_event` among them, and `map`; the same columns
-- and every index. Every finding the wiki holds is carried forward as it is, under its own id; nothing else changes.
--
-- hint: findings is rebuilt to widen its kinds; finding_revisions, sweep_reviews and same_event_distinct refer to it,
-- so the check waits for the commit.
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
  kind        TEXT NOT NULL CHECK (kind IN ('lifespan', 'prose', 'deduction', 'identity_copy', 'sweep', 'unlinked_name', 'mention', 'overlap', 'same_event', 'map')),
  key         TEXT NOT NULL,
  entity_id   INTEGER REFERENCES entities (id),
  item_kind   TEXT CHECK (item_kind IN ('entity', 'fact', 'block', 'feature')),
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
