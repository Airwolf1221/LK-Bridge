-- BACKUP-1 (issue #321): bridge.db records that this installation has a wiki, so that a missing wiki.db is never
-- mistaken for a new installation.
--
-- With WIKI_ENABLED=true and no wiki.db, the wiki's store used to create an empty file and the bridge started as if all
-- were well; after a restore of the bridge's database alone, the nightly backup then copied the empty wiki, and after
-- 14 nights the good copies were gone. One row, written at each start from the wiki that is open: its slug and since
-- when it has been primary (null while it is in shadow). It travels with every copy of bridge.db. At the start, with
-- this row present, a wiki.db that is missing or holds no wiki stops the bridge before anything creates the file;
-- `npm run wiki:forget` (the bridge stopped) clears it for the rare case of wanting an empty wiki on purpose.
-- deploy/backup.sh reads it too: a recorded wiki whose file is missing is an ERROR there.
CREATE TABLE wiki_installation (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  slug          TEXT NOT NULL,
  primary_since INTEGER,
  recorded_at   INTEGER NOT NULL
);
