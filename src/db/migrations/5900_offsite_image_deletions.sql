-- FB-140 part 2 (ADR 0162, amendment 1): an image deleted for good goes from the off-site copy on Drive too.
--
-- The wiki deletes an image's file once its wait in the bin is over, lists its fingerprint in `deleted-images.json` in
-- the image directory, and leaves the off-site runner (lk-bridge-offsite.service) a `delete_images` request naming the
-- fingerprints. The runner checks each again (64 hex characters, on the list, gone from the image directory), builds the
-- path itself (`wiki-images/<aa>/<bb>/<sha>.webp` in the current folder) and deletes that one file from Drive. One row
-- per fingerprint: what the runner last did with it. The runner writes the rows; the bridge only reads them (the
-- Gallery's Bin: "Removed from Drive on <date>", "Waiting for the next off-site run", or the error).
--
-- `state`: `waiting` (to be deleted at the next run), `removed` (gone from Drive: deleted, or not there to delete),
-- `failed` (the last try failed: `error` says why in plain words; every run tries again). `requested_at` is when the
-- runner learnt of it (a request, or the list); `removed_at` when it was gone. No image's name, and nothing secret, is
-- ever stored here: only the fingerprint.
CREATE TABLE offsite_image_deletions (
  sha256        TEXT PRIMARY KEY CHECK (length(sha256) = 64),
  state         TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'removed', 'failed')),
  requested_at  INTEGER NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  tried_at      INTEGER,
  removed_at    INTEGER,
  error         TEXT
);
CREATE INDEX offsite_image_deletions_state ON offsite_image_deletions (state);
