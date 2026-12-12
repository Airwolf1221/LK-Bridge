-- W1 (ADR 0104): the wiki's own database. A separate SQLite file (WIKI_DB_PATH) with its own numbered migrations
-- (src/wiki/migrations/); the bridge's database is never opened by the wiki, nor this one by the bridge.
--
-- Conventions:
-- * `id` is the internal integer key (joins, indexes); `uid` the permanent identity shown outside (src/wiki/ids.ts).
-- * Versioned records (entities, facts, documents, blocks, knowledge) carry `version` (bumped by every change, the base
--   a revision is checked against), `deleted` (a soft delete: history keeps everything) and the revisions that created
--   and last changed them. Every change is in `changes` with the record's state before and after.
-- * Dates are JSON date specs (src/wiki/dates.ts); their positions (minutes, [lo, hi)) are derived from the current
--   calendar and recalculated when it changes. An open side is ±9007199254740991.

-- ------------------------------------------------------------------------------------------------------- wikis

CREATE TABLE wikis (
  id               INTEGER PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  calendar_version INTEGER,
  created_at       INTEGER NOT NULL
);

-- The calendar is data, per wiki and versioned (design 2A): the engine's definition (src/calendar/definition.ts).
CREATE TABLE calendars (
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  version    INTEGER NOT NULL,
  definition TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, version)
);

-- Types are data, per wiki and versioned (design 1A): fields, lifecycle stages (1F), room for export levels (topic 6).
CREATE TABLE types (
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  key        TEXT NOT NULL,
  version    INTEGER NOT NULL,
  definition TEXT NOT NULL,
  approved   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, key, version)
);

-- ------------------------------------------------------------------------------------------- workstreams, revisions

CREATE TABLE workstreams (
  id         INTEGER PRIMARY KEY,
  uid        TEXT NOT NULL UNIQUE,
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  title      TEXT NOT NULL,
  -- The creative decisions agreed so far: [{text, at}].
  decisions  TEXT NOT NULL DEFAULT '[]',
  state      TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'closed')),
  created_at INTEGER NOT NULL
);

-- A revision: a list of operations, applied in one transaction (design 3C, 5C). `bases` holds the version of every
-- existing block and fact (and entity, document) it touches, recorded when each operation was added: applying fails only
-- when one of those has changed since, and the error names it.
CREATE TABLE revisions (
  id           INTEGER PRIMARY KEY,
  uid          TEXT NOT NULL UNIQUE,
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  workstream_id INTEGER REFERENCES workstreams (id),
  author       TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  state        TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'applied', 'verified', 'abandoned')),
  housekeeping INTEGER NOT NULL DEFAULT 0,
  reverts      INTEGER REFERENCES revisions (id),
  ops          TEXT NOT NULL DEFAULT '[]',
  bases        TEXT NOT NULL DEFAULT '{}',
  -- What applying it made: the uids its local `$refs` became, and the revert's report.
  result       TEXT,
  created_at   INTEGER NOT NULL,
  applied_at   INTEGER
);
CREATE INDEX revisions_state ON revisions (wiki_id, state, applied_at);
CREATE INDEX revisions_workstream ON revisions (workstream_id) WHERE workstream_id IS NOT NULL;

-- History: every change to a versioned record, its state before and after (JSON; NULL before a creation).
CREATE TABLE changes (
  id             INTEGER PRIMARY KEY,
  revision_id    INTEGER NOT NULL REFERENCES revisions (id),
  item_kind      TEXT NOT NULL CHECK (item_kind IN ('entity', 'fact', 'document', 'block', 'knowledge')),
  item_id        INTEGER NOT NULL,
  before         TEXT,
  after          TEXT,
  before_version INTEGER,
  after_version  INTEGER NOT NULL
);
CREATE INDEX changes_item ON changes (item_kind, item_id, id);
CREATE INDEX changes_revision ON changes (revision_id);

-- ---------------------------------------------------------------------------------------------------- entities

CREATE TABLE entities (
  id           INTEGER PRIMARY KEY,
  uid          TEXT NOT NULL UNIQUE,
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  type_key     TEXT NOT NULL,
  -- An incarnation's person (design 1E), and its place among the person's lives.
  person_id    INTEGER REFERENCES entities (id),
  ordinal      INTEGER,
  -- The current readable address and name (derived from the name facts; kept for addresses and lists).
  slug         TEXT NOT NULL,
  display_name TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  deleted      INTEGER NOT NULL DEFAULT 0,
  created_rev  INTEGER REFERENCES revisions (id),
  updated_rev  INTEGER REFERENCES revisions (id)
);
CREATE INDEX entities_type ON entities (wiki_id, type_key) WHERE deleted = 0;
CREATE INDEX entities_person ON entities (person_id) WHERE person_id IS NOT NULL;

-- Every readable address an entity has had: the current one and each former one, which redirects (design 4E).
CREATE TABLE addresses (
  wiki_id   INTEGER NOT NULL,
  slug      TEXT NOT NULL,
  entity_id INTEGER NOT NULL REFERENCES entities (id),
  PRIMARY KEY (wiki_id, slug)
) WITHOUT ROWID;
CREATE INDEX addresses_entity ON addresses (entity_id);

-- ------------------------------------------------------------------------------------------ questions, rulings

-- Open questions (design 3A): an explicitly unresolved fact, a revert's overlap, a date a calendar change removed.
-- Answering one closes it everywhere it is attached.
CREATE TABLE questions (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  wiki_id       INTEGER NOT NULL REFERENCES wikis (id),
  kind          TEXT NOT NULL CHECK (kind IN ('open', 'revert_overlap', 'calendar_date', 'date_conflict')),
  text          TEXT NOT NULL,
  details       TEXT NOT NULL DEFAULT '{}',
  state         TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered')),
  answer        TEXT,
  workstream_id INTEGER REFERENCES workstreams (id),
  created_rev   INTEGER REFERENCES revisions (id),
  created_at    INTEGER NOT NULL,
  answered_at   INTEGER
);
CREATE INDEX questions_open ON questions (wiki_id, state);
CREATE TABLE question_items (
  question_id INTEGER NOT NULL REFERENCES questions (id),
  item_kind   TEXT NOT NULL CHECK (item_kind IN ('entity', 'fact', 'block')),
  item_id     INTEGER NOT NULL,
  PRIMARY KEY (question_id, item_kind, item_id)
) WITHOUT ROWID;
CREATE INDEX question_items_item ON question_items (item_kind, item_id);

-- The owner's rulings (design 3B): what was decided, when, its scope and the owner's words; a later ruling supersedes.
CREATE TABLE rulings (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  decided_on  TEXT NOT NULL,
  summary     TEXT NOT NULL,
  words       TEXT NOT NULL,
  supersedes  INTEGER REFERENCES rulings (id),
  created_rev INTEGER REFERENCES revisions (id),
  created_at  INTEGER NOT NULL
);
CREATE TABLE ruling_scope (
  ruling_id INTEGER NOT NULL REFERENCES rulings (id),
  item_kind TEXT NOT NULL CHECK (item_kind IN ('entity', 'fact')),
  item_id   INTEGER NOT NULL,
  PRIMARY KEY (ruling_id, item_kind, item_id)
) WITHOUT ROWID;
CREATE INDEX ruling_scope_item ON ruling_scope (item_kind, item_id);

-- Contested claims (design 2D): competing facts about one subject and property; none is taken as the truth.
CREATE TABLE contests (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  subject_id  INTEGER NOT NULL REFERENCES entities (id),
  property    TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  state       TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'settled')),
  created_rev INTEGER REFERENCES revisions (id),
  created_at  INTEGER NOT NULL
);

-- --------------------------------------------------------------------------------------------- documents, blocks

-- An entity's named documents (design 1D), each with the scope of facts it owns (property keys).
CREATE TABLE documents (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  entity_id   INTEGER NOT NULL REFERENCES entities (id),
  name        TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT '[]',
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id)
);
CREATE UNIQUE INDEX documents_name ON documents (entity_id, name) WHERE deleted = 0;

-- Blocks: a permanent uid from creation; ordered by a fractional key (src/wiki/order.ts) so one can be inserted
-- between two others without renumbering; content in our own schema (src/wiki/content.ts); `text` its plain words.
CREATE TABLE blocks (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  document_id INTEGER NOT NULL REFERENCES documents (id),
  position    TEXT NOT NULL,
  content     TEXT NOT NULL,
  text        TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id)
);
CREATE INDEX blocks_order ON blocks (document_id, position) WHERE deleted = 0;

-- Full-text search of blocks, kept current as each block is saved (the triggers below), never rebuilt by a scan.
CREATE VIRTUAL TABLE blocks_fts USING fts5 (
  text,
  content = 'blocks',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2',
  -- Prefix indexes for the last word of a query (matched as a prefix): measured on the 3x fixture world, a two-word
  -- query ending in a short prefix went from 65 to 30 ms, for 6% more file.
  prefix = '2 3'
);
CREATE TRIGGER blocks_fts_insert AFTER INSERT ON blocks WHEN new.deleted = 0 BEGIN
  INSERT INTO blocks_fts (rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER blocks_fts_update AFTER UPDATE OF text, deleted ON blocks BEGIN
  INSERT INTO blocks_fts (blocks_fts, rowid, text) SELECT 'delete', old.id, old.text WHERE old.deleted = 0;
  INSERT INTO blocks_fts (rowid, text) SELECT new.id, new.text WHERE new.deleted = 0;
END;

-- ------------------------------------------------------------------------------------------------------- facts

-- A fact: subject, property, a typed value, start and end (dates or event anchors), a status, the rulings it cites and
-- the document that owns it. Names, participants (with a role), relationship phases, an event's date and the four place
-- relations are all facts, so they share one history, one conflict rule and one revert.
CREATE TABLE facts (
  id           INTEGER PRIMARY KEY,
  uid          TEXT NOT NULL UNIQUE,
  wiki_id      INTEGER NOT NULL REFERENCES wikis (id),
  subject_id   INTEGER NOT NULL REFERENCES entities (id),
  property     TEXT NOT NULL,
  role         TEXT,
  value_kind   TEXT NOT NULL CHECK (value_kind IN ('text', 'entity', 'date', 'number', 'enum')),
  value_text   TEXT,
  value_entity INTEGER REFERENCES entities (id),
  value_number REAL,
  value_date   TEXT,
  value_lo     INTEGER,
  value_hi     INTEGER,
  start_date   TEXT,
  end_date     TEXT,
  start_lo     INTEGER NOT NULL,
  start_hi     INTEGER NOT NULL,
  end_lo       INTEGER NOT NULL,
  end_hi       INTEGER NOT NULL,
  -- A date of this fact the current calendar does not have: the open question about it (never moved silently).
  date_problem INTEGER REFERENCES questions (id),
  status       TEXT NOT NULL DEFAULT 'established' CHECK (status IN ('established', 'deduction', 'unresolved')),
  question_id  INTEGER REFERENCES questions (id),
  contest_id   INTEGER REFERENCES contests (id),
  document_id  INTEGER REFERENCES documents (id),
  -- A deduction's source facts and the rulings a fact cites: uids (JSON), versioned with the fact; indexed in `refs`.
  sources      TEXT NOT NULL DEFAULT '[]',
  rulings      TEXT NOT NULL DEFAULT '[]',
  -- A deduction one of whose sources changed since (design 3A: flagged automatically).
  stale        INTEGER NOT NULL DEFAULT 0,
  version      INTEGER NOT NULL DEFAULT 1,
  deleted      INTEGER NOT NULL DEFAULT 0,
  created_rev  INTEGER REFERENCES revisions (id),
  updated_rev  INTEGER REFERENCES revisions (id)
);
CREATE INDEX facts_subject ON facts (subject_id, property) WHERE deleted = 0;
CREATE INDEX facts_value_entity ON facts (value_entity) WHERE value_entity IS NOT NULL AND deleted = 0;
CREATE INDEX facts_question ON facts (question_id) WHERE question_id IS NOT NULL;
CREATE INDEX facts_contest ON facts (contest_id) WHERE contest_id IS NOT NULL;

-- Full-text search of text-valued facts (names above all: every name an entity has had).
CREATE VIRTUAL TABLE facts_fts USING fts5 (
  value_text,
  content = 'facts',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER facts_fts_insert AFTER INSERT ON facts WHEN new.deleted = 0 AND new.value_text IS NOT NULL BEGIN
  INSERT INTO facts_fts (rowid, value_text) VALUES (new.id, new.value_text);
END;
CREATE TRIGGER facts_fts_update AFTER UPDATE OF value_text, deleted ON facts BEGIN
  INSERT INTO facts_fts (facts_fts, rowid, value_text)
    SELECT 'delete', old.id, old.value_text WHERE old.deleted = 0 AND old.value_text IS NOT NULL;
  INSERT INTO facts_fts (rowid, value_text)
    SELECT new.id, new.value_text WHERE new.deleted = 0 AND new.value_text IS NOT NULL;
END;

-- When each fact is true (the as-of index; ADR 0104 records the measurement behind this shape). A B-tree on property,
-- earliest start and latest end: "which facts of a property may hold at a date" is a range on start_lo with end_hi
-- checked inside the index. Measured on the 3x fixture world against an R*Tree over [start_lo, end_hi] and against no
-- interval index: p95 0.1-2.5 ms here, 2-17 ms for the R*Tree (it has no property dimension and its 32-bit float
-- coordinates need a recheck), 7-10 ms scanning; and a sixth of the R*Tree's write cost. One entity's facts as of a
-- date use facts_subject instead.
CREATE INDEX facts_when ON facts (wiki_id, property, start_lo, end_hi) WHERE deleted = 0;

-- References both ways (impact analysis; design: "follows links stored both ways"): a block's mentions and fact
-- references, a fact's entity value, a deduction's sources, the rulings a fact cites, and event anchors.
CREATE TABLE refs (
  from_kind TEXT NOT NULL CHECK (from_kind IN ('block', 'fact')),
  from_id   INTEGER NOT NULL,
  to_kind   TEXT NOT NULL CHECK (to_kind IN ('entity', 'fact', 'ruling')),
  to_id     INTEGER NOT NULL,
  rel       TEXT NOT NULL CHECK (rel IN ('mention', 'factref', 'value', 'source', 'ruling', 'anchor')),
  PRIMARY KEY (from_kind, from_id, to_kind, to_id, rel)
) WITHOUT ROWID;
CREATE INDEX refs_to ON refs (to_kind, to_id, rel);

-- ------------------------------------------------------------------------------------------------- knowledge

-- Who knows what (design 1G): the schema only in W1; tools and checks come after the LegendKeeper tie.
CREATE TABLE knowledge (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  holder_id   INTEGER NOT NULL REFERENCES entities (id),
  fact_id     INTEGER NOT NULL REFERENCES facts (id),
  state       TEXT NOT NULL CHECK (state IN ('knows', 'believes', 'believes_false', 'unaware')),
  -- What a holder who believes something false believes instead (a value as facts hold one).
  believed    TEXT,
  start_date  TEXT,
  end_date    TEXT,
  start_lo    INTEGER NOT NULL,
  start_hi    INTEGER NOT NULL,
  end_lo      INTEGER NOT NULL,
  end_hi      INTEGER NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id)
);
CREATE INDEX knowledge_holder ON knowledge (holder_id) WHERE deleted = 0;
CREATE INDEX knowledge_fact ON knowledge (fact_id) WHERE deleted = 0;
