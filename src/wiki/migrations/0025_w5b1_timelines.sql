-- W5b.1 (ADR 0140): saved timelines, the owner's (design topic 7; owned as collections are, ADR 0124).
--
-- A saved timeline has a title, a description, its lanes (each with its rows switched on or off) and a range. Making,
-- changing and deleting one are revisions (revertible, not canon: no canon checks). Its whole state is kept with each
-- change it takes, so a revert puts back exactly what it was. It has a permanent uid and a readable address (its slug,
-- which follows its title; earlier ones keep leading to it).
--
-- And one index: a moment's stored positions (an event's date, a date-valued fact's value), so a timeline reads the
-- events in a range without scanning them all.
--
-- Only new tables and an index: every record the wiki holds is carried forward untouched, and nothing needs a
-- re-import.

CREATE TABLE timelines (
  id           INTEGER PRIMARY KEY,
  uid          TEXT NOT NULL UNIQUE,
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  slug         TEXT NOT NULL,
  -- Its earlier slugs, which still lead to it: ["old-title", …].
  former_slugs TEXT NOT NULL DEFAULT '[]',
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  -- Its lanes in order (src/wiki/timeline-lanes.ts): [{"kind": "entity", "entity": "e_…", "rows": {"title": true}}, …].
  lanes        TEXT NOT NULL DEFAULT '[]',
  -- Its range: dates as written (src/wiki/dates.ts), or null for the whole span.
  range_from   TEXT,
  range_to     TEXT,
  version      INTEGER NOT NULL DEFAULT 1,
  deleted      INTEGER NOT NULL DEFAULT 0,
  created_rev  INTEGER REFERENCES revisions (id),
  updated_rev  INTEGER REFERENCES revisions (id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX timelines_wiki ON timelines (wiki_id, deleted);
CREATE UNIQUE INDEX timelines_slug ON timelines (wiki_id, slug);

-- Each change a revision made to a saved timeline: its whole state before (null when the revision made it) and after.
CREATE TABLE timeline_changes (
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  seq         INTEGER NOT NULL,
  timeline_id INTEGER NOT NULL REFERENCES timelines (id),
  before      TEXT,
  after       TEXT NOT NULL,
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
CREATE INDEX timeline_changes_timeline ON timeline_changes (timeline_id, revision_id);

CREATE INDEX facts_value_when ON facts (wiki_id, property, value_lo, value_hi) WHERE deleted = 0 AND value_lo IS NOT NULL;
