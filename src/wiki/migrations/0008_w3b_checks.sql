-- W3b (ADR 0114): live checks, names, and the wiki's mode.
--
-- 1. Findings (design 3C, W3 part 7): what a live check found after a revision applied. A revision with an open finding
--    stays `applied`; one with none is `verified`. A finding is about one record (`item_kind`, `item_id`) on one entity
--    (`entity_id`, where it shows), and `key` says what it found in a form that is the same each time the check runs, so
--    a check that finds it again does not raise it twice. It closes as `resolved` when a later revision's checks no longer
--    find it (`closed_rev`), or `dismissed` by the owner on the Review page; a dismissal is remembered (below), so the
--    same finding is never raised again. `revision_id` is the revision whose checks raised it (NULL: the import).
CREATE TABLE findings (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  kind        TEXT NOT NULL CHECK (kind IN ('lifespan', 'prose', 'deduction', 'identity_copy')),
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
CREATE UNIQUE INDEX findings_open_key ON findings (wiki_id, key) WHERE state = 'open';
CREATE INDEX findings_entity ON findings (entity_id, state);
CREATE INDEX findings_revision ON findings (revision_id) WHERE revision_id IS NOT NULL;
CREATE INDEX findings_item ON findings (item_kind, item_id) WHERE state = 'open';
CREATE INDEX findings_kind ON findings (wiki_id, kind, state);

-- Which revisions' checks found each finding (the one that raised it, and any later one that found it again): a
-- revision is `verified` once none of the findings its checks found is still open.
CREATE TABLE finding_revisions (
  finding_id  INTEGER NOT NULL REFERENCES findings (id),
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  PRIMARY KEY (finding_id, revision_id)
) WITHOUT ROWID;
CREATE INDEX finding_revisions_revision ON finding_revisions (revision_id);

-- The owner's dismissals, by the finding's key: never raised again in that wiki.
CREATE TABLE finding_dismissals (
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  key          TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT '',
  dismissed_at INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, key)
) WITHOUT ROWID;

-- 2. Names (W3 part 8): a proper name an author marked "not an entity", with the reason, remembered per wiki so it is
--    never asked about twice. `norm` is the name normalised (case, diacritics, hyphens and spacing; src/wiki/checks/
--    names.ts). Written by a revision's `resolve_name` operation as a side effect, so reverting the revision forgets it.
CREATE TABLE name_decisions (
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  norm        TEXT NOT NULL,
  name        TEXT NOT NULL,
  reason      TEXT NOT NULL,
  revision_id INTEGER REFERENCES revisions (id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, norm)
) WITHOUT ROWID;

-- 3. The wiki's mode (W3 part 10): when the bridge first started with this wiki primary (WIKI_MODE=primary), so the
--    switch-over check can say whether going back is a setting or a restore (any revision applied since).
ALTER TABLE wikis ADD COLUMN primary_since INTEGER;

-- 4. Questions answered on the dashboard (W3 part 9): the ruling an answer became, in the owner's words, when the owner
--    said it settles canon.
ALTER TABLE questions ADD COLUMN ruling_id INTEGER REFERENCES rulings (id);
