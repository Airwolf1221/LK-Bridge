-- W2b (ADR 0108): the wiki's images, and the owner's rulings the import obeys. Every image is held on the server as WebP at quality 90 (anything already WebP
-- byte for byte), named by the SHA-256 of the stored bytes, and nowhere else (design, "Images"). An image is an entity
-- of type `image` (design topic 7): what it depicts, its authority, its outfit and its period are facts of that entity,
-- with history and revert like any other. These tables hold what is not a fact:
--
-- 1. `image_files`: each stored file (WIKI_IMAGE_DIR/<aa>/<bb>/<sha256>.webp), named by the fingerprint of its bytes.
--    The same file is stored once, whichever wiki or entity uses it.
-- 2. `image_sources`: the fingerprint of the bytes each file was made from, so the same source is never downloaded or
--    converted twice, and an image is compressed once.
-- 3. `images`: the image entity's file (one entity per file per wiki: two LegendKeeper assets with the same bytes are
--    one image, shown in every gallery that uses it without being copied).
-- 4. `image_lk`: where each LegendKeeper image came from, for the completeness report and W6. It holds LegendKeeper's
--    asset id where known and otherwise a fingerprint of the address (`url:<sha256>`): never an address itself, so no
--    LegendKeeper image address remains in the wiki's records.
-- 5. `image_links`: images linked to each other (a variant, the same outfit from another angle, a sequence).
-- 6. `image_notes`: notes pinned to regions of an image, saying what in it is canon (the editor comes in W5).
-- 7. (`ruling_instructions`, below, holds the owner's explicit approvals of a collection's authority.)

CREATE TABLE image_files (
  sha256     TEXT PRIMARY KEY,
  bytes      INTEGER NOT NULL,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  frames     INTEGER NOT NULL DEFAULT 1,
  -- `converted` (WebP at quality 90) or `webp_passthrough` (the WebP received, byte for byte).
  mode       TEXT NOT NULL CHECK (mode IN ('converted', 'webp_passthrough')),
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE image_sources (
  source_sha256 TEXT PRIMARY KEY,
  file_sha256   TEXT NOT NULL REFERENCES image_files (sha256),
  source_format TEXT NOT NULL,
  source_bytes  INTEGER NOT NULL,
  created_at    INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX image_sources_file ON image_sources (file_sha256);

CREATE TABLE images (
  entity_id   INTEGER PRIMARY KEY REFERENCES entities (id),
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  file_sha256 TEXT NOT NULL REFERENCES image_files (sha256),
  UNIQUE (wiki_id, file_sha256)
);

CREATE TABLE image_lk (
  wiki_id       INTEGER NOT NULL REFERENCES wikis (id),
  -- `asset:<LegendKeeper asset id>`, or `url:<sha256 of the address>` for an image with no asset id.
  lk_ref        TEXT NOT NULL,
  asset_id      TEXT,
  -- Where the snapshots name it: any of `library`, `document`, `map`, `sidebar` (a JSON array, sorted).
  origins       TEXT NOT NULL DEFAULT '[]',
  -- `local`: held as a wiki image; `missing`: its bytes are in no snapshot and could not be fetched yet;
  -- `refused`: its bytes are not an image the wiki takes (the reason says why).
  state         TEXT NOT NULL CHECK (state IN ('local', 'missing', 'refused')),
  reason        TEXT NOT NULL DEFAULT '',
  source_sha256 TEXT,
  entity_id     INTEGER REFERENCES entities (id),
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, lk_ref)
) WITHOUT ROWID;
CREATE INDEX image_lk_entity ON image_lk (entity_id) WHERE entity_id IS NOT NULL;

CREATE TABLE image_links (
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  from_image INTEGER NOT NULL REFERENCES entities (id),
  rel        TEXT NOT NULL CHECK (rel IN ('variant', 'same_outfit', 'sequence')),
  to_image   INTEGER NOT NULL REFERENCES entities (id),
  -- A sequence's order.
  position   INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, from_image, rel, to_image),
  CHECK (from_image != to_image)
) WITHOUT ROWID;
CREATE INDEX image_links_to ON image_links (to_image);

CREATE TABLE image_notes (
  id         INTEGER PRIMARY KEY,
  uid        TEXT NOT NULL UNIQUE,
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  image_id   INTEGER NOT NULL REFERENCES entities (id),
  -- The region, in fractions of the image (0 to 1, from its top-left corner): {"kind":"rect","x","y","w","h"} or
  -- {"kind":"polygon","points":[[x,y],…]}.
  region     TEXT NOT NULL,
  text       TEXT NOT NULL,
  -- 1: what the region shows is canon; 0: it is not (for example the background); NULL: a note only.
  canon      INTEGER CHECK (canon IN (0, 1)),
  author     TEXT NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX image_notes_image ON image_notes (image_id) WHERE deleted = 0;

-- 8. The owner's rulings that the import obeys (ADR 0108; design topic 3B): each is a ruling record (`rulings`, with
--    what was decided, when, its scope and the owner's words) and the instruction the import reads from it:
--    `identity` (these entities are incarnations of one person, each document assigned to the person or to one
--    incarnation) or `image_authority` (a collection the owner explicitly approved, and its authority). The import
--    never infers either.
CREATE TABLE ruling_instructions (
  wiki_id    INTEGER NOT NULL REFERENCES wikis (id),
  -- The owner's name for the ruling (stable across re-runs of the rulings file).
  key        TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('identity', 'image_authority')),
  ruling_id  INTEGER NOT NULL REFERENCES rulings (id),
  -- The instruction (JSON), as the rulings file gave it.
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (wiki_id, key)
) WITHOUT ROWID;
