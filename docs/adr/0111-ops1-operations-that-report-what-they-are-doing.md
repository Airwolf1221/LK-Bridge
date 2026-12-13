# ADR 0111 — OPS1: operations that report what they are doing

**Status** Proposed, 13 December 2026 (OPS1 of December, alongside W3; not the env-sync work of 10 November that the
CHANGELOG also calls OPS1, ADR 0024). The owner's principle of 13 December 2026: every manual operation in the runbook
reports what it is doing while it runs and ends with a clear result; nothing the owner starts is a silent wait or needs
code pasted into a browser console. Amends [ADR 0109](0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md)
(how the owner fetches missing images), [ADR 0108](0108-w2b-images-backups-and-import-refinements.md) (the wiki's
restore) and [ADR 0043](0043-google-drive-offsite-copy.md) (the off-site runner, as amended by v2 E4's fresh database
copy).

## Context

Four things went wrong for the owner on 13 December 2026:

1. **Fetching the missing images** needed two lines pasted into the browser's developer console (runbook, "Images no
   snapshot holds yet"), answered a bare `{"queued": true}`, and then needed two JSON addresses read by hand. The owner
   found it unusable.
2. **The off-site restore rehearsal** took about 90 minutes (26,974 objects, 12,756 manifests) and printed nothing
   until the end.
3. **The off-site copy's fresh database copy** failed in the scheduled runs 94 (00:45, after the full snapshot) and 95
   (04:45), each noting only "the fresh database copy could not be taken (Command failed: bash
   /opt/lk-bridge/app/deploy/backup.sh offsite". The journal of 1 to 13 December shows every failure ending exactly
   10 minutes after its run started (01:33:55 → 01:43:55, 00:45:18 → 00:55:19 and so on), successful copies taking 3½
   to 7½ minutes, and the compressed bridge copy growing from 293,310,188 bytes (1 Dec) to 361,738,451 (9 Dec) and
   396,878,247 (13 Dec), +35% in twelve days. The post-snapshot run began failing on 2 December; every run since 9
   December 04:45 has failed (ten in a row). A manual `offsite.sh copy` at 16:46, in the foreground at normal
   priority, succeeded.
4. **A restore (run 96)** was suspended and then ended by a hang-up when its terminal closed. It left its temporary
   rclone config, which holds the Drive credentials, in `/tmp`, and its run still read "running".

The cause of 3: `backupScriptCopy` gave `backup.sh offsite` a fixed 10 minutes (`execFile`'s `timeout`). Since W2b the
script copies the wiki's database too; under `lk-bridge-offsite.service` it runs at Nice 15, CPUWeight 20, idle I/O and
MemoryHigh 640M, and at 00:45 beside the post-snapshot shadow sync. Node's time-out kill gives exactly "Command failed:
bash …backup.sh offsite" with an empty stderr; the runner took the error's last stderr line, or else its message, and
the message's first line is all there was. A test reproduces it with a deliberately slow script
(`test/offsite/ops1.test.ts`).

## Decisions

### 1. The Wiki page and "Catch up now"

- A dashboard page, **Wiki** (Repository group, `ui/src/pages/wiki.tsx`), reads one new read-only route,
  `GET /api/admin/wiki/status?project=` (`src/wiki/import/status.ts`), and starts a catch-up with the existing
  `POST /api/admin/wiki/images/fetch` (W2b.1). The catch-up is unchanged in what it does: the wiki imported again from
  the snapshots the bridge holds, unchanged pages skipped by their fingerprint, every missing image fetched through
  the governor (P4).
- **The status in plain words**: whether the shadow sync is on; the last run (of any kind, from the wiki's own
  `import_runs`, so it survives a restart), when, from which snapshot and how it ended; what is waiting (pages of the
  change snapshots taken since the last run that wrote, and missing images); the catch-up in progress with its
  progress; the last catch-up's result (kept in memory until the bridge restarts); and the image completeness summary in
  its quick form (files present, not re-hashed), with a link to the full report.
- **Progress**: the importer takes an `onProgress` callback (phase; pages written or found unchanged, of those it will
  write; images settled, of those it holds), and the shadow sync records the run going on (`running()`), whatever its
  kind. The page looks again every two seconds while a run is going or a catch-up is queued, as the dashboard's own
  request, and shows the result when it ends, without a reload.
- **Never a bare 409 or 503**: the status route always answers. When the wiki is off, the shadow sync is off, the wiki
  has not been imported into the bridge's own file or the image directory is unset, `blocked` says which and what to
  do, and the page shows it and greys out **Catch up now**. The action routes keep their codes for API callers.
- **One at a time**: a catch-up asked for while one is queued or running is not queued again (`already: true`).
- The runbook's console lines are replaced by the page.

### 2. The off-site restore says what it is doing

- Each step is printed as it starts and finishes (files, bytes, time taken). During each pull, rclone's own stats line
  (`--stats 1m`, already passed) is printed as progress: files and bytes done, of the total where rclone gives it, the
  time so far and rclone's estimate of the time to go. The checking phase prints its progress each tenth of the way
  and at least once a minute. A summary follows.
- **`--wiki-only`** (`offsite-restore.sh` and `cli.js restore`) pulls and checks just the wiki's newest database copy
  and its images: not the snapshot store, not the bridge's database. It fails, saying why, when the copy holds no
  wiki, and prints the commands that put only the wiki in place.
- The runbook gives a rough duration: about 2½ minutes per thousand files (objects plus manifests), from the 13
  December rehearsal.

### 3. The fresh database copy's time limit scales with the databases

- **The limit** is 30 minutes per GiB of the files the copy reads (`bridge.db` and `wiki.db`, each with its `-wal`),
  at least 30 minutes, at most 8 hours (the unit's own `TimeoutStartSec` is 12 hours): `databaseCopyLimitMs` in
  `src/offsite/runner.ts`. Calibration: the databases on disk are a few times their compressed copies (1.2 to 1.6 GB
  on 13 December), so the slowest success (7½ minutes) ran at about 6 minutes a GiB; the limit is about five times
  that pace, which also covers the post-snapshot run sharing the machine with the shadow sync, and it grows with the
  files, so growth alone cannot bring the failures back. **No setting**: a fixed number is what failed, and a scaled
  limit needs none; the constants are in one place if the owner's evidence ever calls for a change.
- **The reason in full**: `backup.sh` prints `Copying <file> (<bytes> bytes) ...` as each copy starts; the runner
  streams the script's lines to its log, and a failure says "timed out after N minutes while copying wiki.db", or the
  script's own last stderr line (with the file it was copying), or how it ended. Never a bare "Command failed".
- A time-out stops the script's **whole process group** (sqlite3 and gzip too), not only bash.
- The run's other steps carry on as before. The reason is kept in the run's detail (`databaseCopyMissed`), and also
  in its note on a failed or refused run, where it was lost before.
- **The dashboard**: the Copies card shows "Fresh database copy: Missed: <reason>" whenever the last copy went without
  it, and the off-site health (the Overview's warning) says so.
- **`npm run db:sizes -- --db <file>`** (`src/db/sizes.ts`), read-only, for the owner to run on a backup copy (a
  `.db.gz` is unpacked to a temporary file first): the ten largest tables and indexes by SQLite's own page count
  (`dbstat`), with their share of the file and their rows (an index: its table's), `--top N` for more. **No retention
  changes**: the owner decides what to do about the growth once the numbers are in.

### 4. Interrupted command-line runs

- **SIGHUP and SIGQUIT** are handled like SIGTERM and SIGINT: rclone is stopped, this process's run is marked
  interrupted ("Interrupted at <time>: stopped by SIGHUP."), and the exit handler removes the temporary directory. A
  write error on a terminal that has gone (EIO, EPIPE) no longer gets in the way.
- **Stale runs**: every command (not only the timer's `run`), `status` included, first marks a run still "running"
  whose recorded process has gone as **interrupted**, with the time this was found ("Interrupted: its process (pid N)
  had gone when this was found at <time>."), and says so.
- **Leftovers**: each temporary directory now holds a `pid` file. On start, any `lkb-offsite-*` directory in the
  temporary root belonging to this user whose process has gone is removed, and the runner says so. One from an earlier
  release has no `pid` file: it is removed only when no run of another live process is recorded running.

### 5. The runbook

`sudo systemctl start lk-bridge-offsite.service` was listed beside the copy commands as though it made a copy. It only
runs the quarter-hourly check (the dashboard's requests and whatever is due); the runbook now says so and points to
`offsite.sh copy` for a copy now.

## Consequences

- No migration, no new setting, no change to what any operation writes. `IMPORT_VERSION` is unchanged.
- The importer reports progress at the granularity it already yields at (each batch of pages, each image), so a large
  catch-up shows movement every few seconds; a tiny one may finish between two looks.
- The last catch-up's result is in memory: after a restart the page shows the last run from the wiki's record instead.
- All of it was built and tested on fixtures, the fake rclone and the mock Google. No live bridge, LegendKeeper, Google
  Drive or other live system was called.
