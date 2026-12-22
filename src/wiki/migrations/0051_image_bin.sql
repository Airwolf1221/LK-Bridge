-- FB-140 (ADR 0162): deleting an image for good, through a bin. An image the owner deletes (or an agent, on the owner's
-- word) is taken off everything that uses it in one revision, its entity marked deleted, and a row put here. While the
-- row waits its file stays; Revert (or "Take out of the bin") puts everything back and marks the row `restored`. Once
-- due, a background job removes the file, its thumbnails and tiles and its `images`, `image_sources` and `image_files`
-- rows, and marks the row `deleted`: the row is the record that it was deleted on purpose.
--
-- 1. `image_bin`: one row per image put in the bin (an image put back and binned again has a row for each time).
--    `file_sha256` is the file's fingerprint (kept after its `image_files` row has gone); `name` and `bytes` are as
--    they were when it was binned. `asked_by` is the revision's author; `owner_words` the owner's words an agent cited
--    (null for the owner's own). `revision_id` is the revision that binned it (null for a leftover: a file whose
--    image was deleted before this change, put in the bin with nothing to take it off). `state`: `waiting` (the file stays),
--    `deleting` (the job has started: finished on its next run if stopped), `deleted`, `restored`. `reason` says why a
--    row went back to waiting (something uses the image again). `restored_rev` is the revert that took it out. `forced`:
--    1 for an image a restored older database still held although it had been deleted for good (deleted-images.json):
--    it is deleted again without waiting, whatever uses it, as it was deleted on purpose.
-- 2. Two expression indexes, so every use of an image in a block is found without reading every block: by the image
--    entity's uid (`$.image`) and by its file (`$.file`). They index image blocks only.
--
-- Only additions: every record held is carried forward untouched.

CREATE TABLE image_bin (
  id            INTEGER PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  wiki_id       INTEGER NOT NULL REFERENCES wikis (id),
  image_id      INTEGER NOT NULL REFERENCES entities (id),
  file_sha256   TEXT NOT NULL CHECK (length(file_sha256) = 64),
  name          TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  asked_by      TEXT NOT NULL,
  owner_words   TEXT,
  revision_id   INTEGER REFERENCES revisions (id),
  binned_at     INTEGER NOT NULL,
  due_at        INTEGER NOT NULL,
  state         TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'deleting', 'deleted', 'restored')),
  reason        TEXT,
  forced        INTEGER NOT NULL DEFAULT 0 CHECK (forced IN (0, 1)),
  deleted_at    INTEGER,
  restored_at   INTEGER,
  restored_rev  INTEGER REFERENCES revisions (id)
);
CREATE INDEX image_bin_due ON image_bin (state, due_at);
CREATE INDEX image_bin_image ON image_bin (image_id, state);
CREATE INDEX image_bin_revision ON image_bin (revision_id);
CREATE INDEX image_bin_restored ON image_bin (restored_rev) WHERE restored_rev IS NOT NULL;
CREATE INDEX image_bin_file ON image_bin (file_sha256, state);

CREATE INDEX blocks_image_uid ON blocks (json_extract(content, '$.image'))
  WHERE json_extract(content, '$.type') = 'image';
CREATE INDEX blocks_image_file ON blocks (json_extract(content, '$.file'))
  WHERE json_extract(content, '$.type') = 'image';
