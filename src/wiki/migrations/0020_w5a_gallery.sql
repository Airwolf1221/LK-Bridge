-- W5a (ADR 0133): the gallery's records. Images have been entities since W2b (ADR 0108): what each depicts, its
-- authority, outfit and period are facts. This migration adds what the gallery needs beside them; every record already
-- held is carried forward, and nothing needs a re-import.
--
-- 1. A note pinned to a region of an image cites the owner's rulings, as a fact does (`rulings`, a JSON array of ruling
--    uids): an agent marks a note canon or not canon only with the owner's ruling.
-- 2. `image_changes`: what each revision did to a note or a link between images (records with no `changes` rows of
--    their own), the whole state before (null: it did not exist) and after (null: it no longer does), so a revert puts
--    back exactly what was there, and a later edit of the same note or link becomes a question, never overwritten.
--    `item` is a note's uid, or a link's key `<from image id>:<rel>:<to image id>`.
-- 3. `image_batches` and `image_batch_items`: the batches images arrived in (the gallery's import, W5a.2, and before it
--    the LegendKeeper import), so the gallery and wiki_image can narrow to one. Every image already held is put in one
--    batch per wiki, "LegendKeeper import" (made below; its items' file names are not known, so the image's own name
--    stands for one).

ALTER TABLE image_notes ADD COLUMN rulings TEXT NOT NULL DEFAULT '[]';

CREATE TABLE image_changes (
  revision_id INTEGER NOT NULL REFERENCES revisions (id),
  seq         INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('note', 'link')),
  item        TEXT NOT NULL,
  image_id    INTEGER NOT NULL REFERENCES entities (id),
  before      TEXT,
  after       TEXT,
  PRIMARY KEY (revision_id, seq)
) WITHOUT ROWID;
CREATE INDEX image_changes_item ON image_changes (kind, item, revision_id);
CREATE INDEX image_changes_image ON image_changes (image_id);

CREATE TABLE image_batches (
  id          INTEGER PRIMARY KEY,
  uid         TEXT NOT NULL UNIQUE,
  wiki_id     INTEGER NOT NULL REFERENCES wikis (id),
  name        TEXT NOT NULL,
  -- `legendkeeper`: the import from LegendKeeper (W2b); `upload`: the gallery's import (W5a.2).
  source      TEXT NOT NULL CHECK (source IN ('legendkeeper', 'upload')),
  -- The owner's choices for the batch (depicts, outfit, period, authority, alsoHeld), JSON.
  choices     TEXT NOT NULL DEFAULT '{}',
  state       TEXT NOT NULL DEFAULT 'done' CHECK (state IN ('running', 'done', 'failed', 'cancelled')),
  -- The job that ran it (the bridge's jobs), and its report (JSON) once done.
  job_id      TEXT,
  report      TEXT,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX image_batches_wiki ON image_batches (wiki_id, created_at);

CREATE TABLE image_batch_items (
  batch_id  INTEGER NOT NULL REFERENCES image_batches (id),
  image_id  INTEGER NOT NULL REFERENCES entities (id),
  -- The file's name as it arrived (null for the LegendKeeper import, whose names the images carry).
  file_name TEXT,
  -- 1: the batch's file was an image the wiki already held (listed, not made again).
  held      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (batch_id, image_id)
) WITHOUT ROWID;
CREATE INDEX image_batch_items_image ON image_batch_items (image_id);

-- The LegendKeeper import's batch: one per wiki that holds images, with every image it holds. Its uid is `ib_` and 16
-- hexadecimal characters (a subset of the uid alphabet).
INSERT INTO image_batches (uid, wiki_id, name, source, created_at, finished_at)
  SELECT 'ib_' || lower(hex(randomblob(8))), w.id, 'LegendKeeper import', 'legendkeeper',
         CAST(strftime('%s', 'now') AS INTEGER) * 1000,
         CAST(strftime('%s', 'now') AS INTEGER) * 1000
    FROM wikis w WHERE EXISTS (SELECT 1 FROM images i WHERE i.wiki_id = w.id);
INSERT INTO image_batch_items (batch_id, image_id)
  SELECT b.id, i.entity_id FROM images i JOIN image_batches b ON b.wiki_id = i.wiki_id AND b.source = 'legendkeeper';
