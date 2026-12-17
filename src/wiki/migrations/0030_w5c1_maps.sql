-- W5c.1 (ADR 0142): maps in the wiki (design topic 7). A map is an entity of type `map` (its name a fact, found by
-- search like any other); what is not a fact is kept here:
--
-- 1. `maps`: each map's record: its base image (an image entity), the place it depicts, its scale and the owner's named
--    speeds, and its painted political images (each an image with a validity period, chosen by the date). The whole
--    record is one JSON state (`state`), with the image and the place also kept as columns for joins.
-- 2. `map_features`: pins, labels, regions and paths, each with its geometry in the base image's pixel frame (from the
--    top-left corner), its style and group, the entity it shows, what a region means (geography, control, sovereignty or
--    claim), its period (each date at its own precision; `certainty` `at_start` is the owner's decision 1 of
--    17 December 2026: certain at its start, "possibly" until its end) and a hidden flag. The bounding box is kept for
--    drawing only what is in view.
-- 3. `map_changes`: what each revision did to a map or a feature, its whole state before (null: the revision made it)
--    and after, so a revert puts back exactly what was there, and refuses, naming the later revision, when it changed
--    again since.
-- 4. `map_tiles`: the tiles cut from each base image (by the image file's fingerprint): WebP, 256 pixels square, at
--    every zoom level, kept under WIKI_IMAGE_DIR/tiles/ and served from disk. Derived: any can be cut again.
-- 5. `map_sources`: what the once-only import from the kept LegendKeeper snapshot made, by LegendKeeper's ids, so a
--    second run makes nothing twice.
-- 6. `map_features_fts`: feature names, for search.
--
-- Only new tables: every record the wiki holds is carried forward untouched, and nothing needs a re-import.

CREATE TABLE maps (
  entity_id   INTEGER PRIMARY KEY REFERENCES entities (id),
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  image_id    INTEGER NOT NULL REFERENCES entities (id),
  place_id    INTEGER REFERENCES entities (id),
  -- The whole record: {"image","place","scale","speeds","painted","deleted"} (uids; see src/wiki/maps/model.ts).
  state       TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id),
  updated_at  INTEGER NOT NULL
);
CREATE INDEX maps_wiki ON maps (wiki_id, deleted);
CREATE INDEX maps_place ON maps (place_id) WHERE deleted = 0;
CREATE INDEX maps_image ON maps (image_id);

CREATE TABLE map_features (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  map_id      INTEGER NOT NULL REFERENCES entities (id),
  type        TEXT NOT NULL CHECK (type IN ('pin', 'label', 'region', 'path')),
  name        TEXT NOT NULL DEFAULT '',
  entity_id   INTEGER REFERENCES entities (id),
  meaning     TEXT CHECK (meaning IN ('geography', 'control', 'sovereignty', 'claim')),
  hidden      INTEGER NOT NULL DEFAULT 0,
  -- The whole state: {"map","type","name","geometry","style","group","entity","meaning","start","end","certainty",
  -- "hidden","deleted"}.
  state       TEXT NOT NULL,
  min_x       REAL NOT NULL,
  min_y       REAL NOT NULL,
  max_x       REAL NOT NULL,
  max_y       REAL NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_rev INTEGER REFERENCES revisions (id),
  updated_rev INTEGER REFERENCES revisions (id),
  updated_at  INTEGER NOT NULL
);
CREATE INDEX map_features_map ON map_features (map_id, deleted);
CREATE INDEX map_features_entity ON map_features (entity_id) WHERE deleted = 0 AND entity_id IS NOT NULL;

CREATE TABLE map_changes (
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('map', 'feature')),
  -- The map's entity id, or the feature's id.
  item_id     INTEGER NOT NULL,
  before      TEXT,
  after       TEXT NOT NULL,
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
CREATE INDEX map_changes_item ON map_changes (kind, item_id, revision_id);

CREATE TABLE map_tiles (
  sha256      TEXT PRIMARY KEY,
  state       TEXT NOT NULL CHECK (state IN ('waiting', 'running', 'done', 'failed')),
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  tile_size   INTEGER NOT NULL DEFAULT 256,
  max_zoom    INTEGER NOT NULL,
  tiles       INTEGER NOT NULL DEFAULT 0,
  bytes       INTEGER NOT NULL DEFAULT 0,
  ms          INTEGER,
  error       TEXT,
  queued_at   INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
) WITHOUT ROWID;

CREATE TABLE map_sources (
  wiki_id  INTEGER NOT NULL REFERENCES wikis (id),
  -- `map:<page>` (a LegendKeeper map page), `map:<page>:<document>` (a tab showing another area, a map of its own),
  -- `painted:<document>` (a political tab with its own image), `feature:<document>:<feature>`.
  key      TEXT NOT NULL,
  item_uid TEXT NOT NULL,
  PRIMARY KEY (wiki_id, key)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE map_features_fts USING fts5 (name, tokenize = 'unicode61 remove_diacritics 2');
