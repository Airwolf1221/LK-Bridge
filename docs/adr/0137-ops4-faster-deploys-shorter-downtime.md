# ADR 0137 — OPS4: faster deploys, shorter downtime

**Status** Proposed, 16 December 2026. Amends [ADR 0111](0111-ops1-operations-that-report-what-they-are-doing.md) (OPS1:
the deploy's order), [ADR 0112](0112-ops2-the-database-stops-growing.md) (OPS2: the backups and the snapshot schedule)
and [ADR 0115](0115-ops3-flagless-deploys-and-processes-that-tell-the-truth.md) (OPS3: what a rollback is); keeps
[ADR 0020](0020-separate-build-user.md) and its successors whole: root only orchestrates and never runs git, npm, node or
a script from a checkout; `lkbuild` fetches, installs and builds; `lkbridge` runs the service, cannot write code, and
does the backup, the migrations and the health check.

> **The first deploy of this change** installs the new deploy scripts (confirmed with GitHub, as since OPS3), then
> stops before changing anything else and says to move the server to release directories, once:
> `sudo /opt/lk-bridge/bin/migrate-to-releases.sh --check`, then without `--check`. Every deploy after that builds while
> the bridge keeps running. Runbook, "Moving to release directories (OPS4)".

## Context

A deploy stopped the bridge first and then did everything else with it down: `git merge`, `npm ci` (every time), the
full `tsc` build (31 s) and the dashboard build, a `pre-deploy` backup, the migrations and the start. The backup itself
was slow in two ways. `sqlite3 .backup` copies 100 pages at a time and **starts again whenever another connection
writes**; with the bridge stopped that was harmless, but the nightly ran beside a working bridge, and on an 860 MB copy
of the live database with one write every 50 ms it had not finished after four minutes (killed). Then `PRAGMA
integrity_check` (6.7 s on that copy) and `gzip --best` on one core (40.7 s). On the live server (6 cores, `bridge.db`
1,566 MB and `wiki.db` 243 MB) the bridge was down for several minutes per deploy, most of it spent on work that did not
need it down.

A large part of `bridge.db` is also history that no longer moves: since the switch-over of 16 December 2026 the wiki is
primary and LegendKeeper is frozen (ADR 0131), yet the nightly full LegendKeeper snapshot still ran, and the write
journal, finished jobs, proposals, appraisals and every snapshot's pieces stayed in the live database, copied, checked
and compressed on every backup.

## Decisions

### 1. Release directories: build while the old version runs

- **Layout.** `/opt/lk-bridge/build` is `lkbuild`'s git checkout (it keeps `node_modules`, `dist` and tsc's record);
  `/opt/lk-bridge/releases/<commit>` holds one built commit each (`lkbuild`'s files in root's directory);
  `/opt/lk-bridge/app` is **root's symbolic link** to the running release. The systemd unit is unchanged: its
  `WorkingDirectory=/opt/lk-bridge/app` is resolved when the service starts, so the running process stays on its
  release while the next one is staged. `releases/HISTORY` (root's) records which release ran when.
- **Order.** Pre-flight and the comparisons of OPS1 and OPS3 as before; then, **with the bridge running**: fetch,
  `git merge --ff-only`, the install (below), the build, and the staging. Root makes `releases/<commit>.partial`, gives
  it to `lkbuild`, who fills it (the commit's own files by `git archive`; the build output whose source is in the
  commit, so an output whose source was deleted is left behind; the dashboard; the packages, hard-linked from the
  running release when the install is the same, copied otherwise), and root renames it into place only when complete.
  Then the checks on **what will be started**, still before the stop: the release is complete, `lkbridge` can write
  nothing in it and can read it, the release's own `healthcheck.sh --permissions-only` (as `lkbridge`), env-sync if
  needed (backup first) and the boot check against the release. Only then: stop, backup, switch, migrations, start and
  wait for `/healthz`. Then the health check, and the newest three releases are kept (the running one and the two that
  ran most recently before it).
- **The switch** is one rename of a new link over the old one (`ln -sfn` beside it, `mv -T`): atomic, by root, in
  root's directory.
- **Failure.** A failed fetch, install, build, staging or check changes nothing: the old version keeps running, nothing
  is switched, an env-sync edit is put back. If the backup fails, the old release is started again. After the switch,
  a failure before the start leaves the service stopped with the exact commands (`--previous` to switch back).
- **Rollback** is a switch back: `deploy.sh --previous` goes to the newest other release in the history that is still
  kept, reusing it as built, with the same checks, drain, backup, migrations and health check. `--current` still builds
  the build checkout's commit (for an older commit than the kept ones). A release that exists is always reused, after
  the same checks; going forward again after `--previous` builds nothing. **Database restores are unchanged**: an older
  release may refuse a newer schema, and then the `pre-deploy` backup is restored as before (runbook, "Rollback").
- **The move**, once per server, is `deploy/migrate-to-releases.sh`, run by the owner as root from the installed copy
  (installed by the first deploy of OPS4 after GitHub confirms it, like the other deploy scripts): `--check` changes
  nothing; the move copies the checkout into `build/` as `lkbuild` while the bridge runs, then stops it for a few
  seconds to rename `app` into `releases/<commit>` and make the link, starts it, removes the release's `.git`, and
  verifies as each user. Anything failing in between is undone. The deploy's pre-flight refuses the old layout (after
  installing the scripts) and prints these commands. A fresh install is built in `app` as before and then moved the
  same way, so there is one code path.
- **Permissions.** The pre-flight also checks that the link and `releases/` are root's and that `releases/` is not
  writable by its group or others; `healthcheck.sh` checks that neither user can change the link or `releases/`, and
  judges the release through the link (`find -H`). Every existing check still runs on what will be started, before it
  starts. `lkbuild` writes only inside `build/` and the `.partial` directory root gave it; `lkbridge` writes nothing in
  either. The private Node stays root's; `env -i` everywhere.

### 2. `npm ci` only when it is needed, and incremental builds that cannot go stale

- After each install the deploy records `lock=<sha256 of package-lock.json> node=<node --version>` in
  `build/node_modules/.lkb-deps` (as `lkbuild`). The next deploy runs `npm ci` only when that differs, and says why
  ("no record of the last install", "package-lock.json changed", "the private Node changed"); otherwise it prints
  `install: 0.0 s (reused: package-lock.json and Node v24.x.y unchanged since the last install)`. `npm ci` removes
  `node_modules`, so a failed install leaves no record and the next deploy installs again.
- `tsc` builds incrementally (`tsconfig.build.json`: `incremental`, `tsBuildInfoFile: dist/.tsbuildinfo`). The record
  lives inside `dist`, beside the output it describes, so neither can be lost without the other; a record without
  `dist/server.js` is removed and the build is a full one. Measured (4 cores): full 30.7 s; nothing changed 3.1 s; one
  leaf file 5.0 s; a widely imported file (`src/db/open.ts`) 23.5 s. `package.json` gains `build:server` (tsc and the
  migration copies) and `build:ui` beside `build`, so each is timed.
- **Vite keeps no persistent build cache** (its dependency cache is for the dev server), and the dashboard's build takes
  under half a second with Rolldown, so nothing is cached for it: there is nothing to go stale.
- A commit from before OPS4 (rolled back to with `--current`) has no `build:server`; it is built with its own single
  `npm run build`.

### 3. Faster backups

- **The copy** is `VACUUM INTO` in the `sqlite3` CLI: one read transaction, so a writer cannot make it start again, and
  a compact copy. Measured on the 860 MB copy, with a write every 50 ms: `.backup` did not finish in 240 s, `VACUUM
INTO` 1.4 s, the backup API in one step (`pages=-1`) 1.0 s; with no writer, 1.0 s, 1.3 s and 2.1 s. The two
  single-step copies are about as fast; `VACUUM INTO` needs nothing beyond the `sqlite3` CLI already used, and its copy
  is compact.
- **The check.** The `pre-deploy` backup runs `PRAGMA quick_check` (0.4 s on 843 MB) with the bridge stopped; the
  nightly and the off-site copy keep the full `PRAGMA integrity_check` (6.7 s). `LKB_BACKUP_CHECK=quick|full`
  overrides it.
- **The compression** is `pigz -6` on every core: gzip's format at gzip's default level, so the files stay `.db.gz`
  and `restore.sh`, the off-site copy and the disaster recovery read them unchanged. 5.4 s on 4 cores against 22.0 s
  for `gzip -6` and 40.7 s for the old `gzip --best` (347 MB against 348 MB: no real loss). Without `pigz` it uses
  `gzip -6` on one core and says so, with the one-time `sudo apt install -y pigz`.
- Each copy prints `copied in`, `checked (…) in` and `compressed (…) in`, and the run ends with
  `Backup timings: copy …, check …, compress …`. The nightly and the off-site runs use the same script, so they get the
  same speed-ups. On that copy the pre-deploy path went from about 48 s to about 7 s.

### 4. Timings and the downtime

Every step prints its time as it ends (pre-flight, fetch, install or "reused", the two builds, staging, the permission
and boot checks, stop, backup with its parts, switch, migrations, start to `/healthz`, health check), and the deploy
ends with a table of them and

`The bridge was down for N s (stop …, backup … [copy …, check …, compress …], switch …, migrations …, start …).`

measured from the stop to the first answer on `/healthz`.

### 5. Nothing re-installed

The pre-flight confirms the one-time prerequisites and never installs or downloads them: the private Node (root's),
`git`, `sqlite3` and `curl` (stopping with the one-time command if one is missing) and `pigz` (a warning: the backup
falls back to gzip). The runbook's new section "What runs once and what runs each deploy" lists them: `install-node.sh`
and the `apt` packages once, by the owner; everything else each deploy.

### 6. LegendKeeper history leaves `bridge.db`

The owner's decisions of 16 December 2026.

- **The nightly full LegendKeeper snapshot stops.** `snapshot-full` joins the jobs frozen in primary, and "Take a full
  snapshot now" is refused as a LegendKeeper-era action (409 `LK_FROZEN`). No other LegendKeeper job is started again.
  The last full snapshot of each project is **kept**: recorded in `lk_archive.kept_snapshots`, and snapshot retention
  never removes it whatever `SNAPSHOT_KEEP_*` say, even if verification marks it partial. Its pieces stay referenced,
  so the store's collection keeps them. The Jobs and Maintenance pages and `bridge_info` say so, naming its date.
- **LegendKeeper's history leaves `bridge.db`, once,** through `npm run db:archive-lk`, run by the owner as `lkbridge`
  while the bridge keeps running. It takes the jobs finished before the switch-over (14 December 2026, 22:29 UTC) with
  their steps, artefacts and items, stops, reverts and direct writes; the write journal with its targets and
  reconciliations; proposals in a final state and their operations; the appraisal and audit runs and findings; and
  every snapshot but the kept one, with its pieces, pages, runs and manifests. It copies them into
  `lk-archive-<date>.db` beside the backups, checks the copy (`integrity_check`, and row for row against the source),
  compresses it to a 0600 `.db.gz` and reads it back. Migration 5800 records the archive and every archived id (with its
  project and principal). Only then are the rows deleted, in transactions of about 50 ms that yield between them, with
  incremental vacuum after each family. A run that stops part-way continues from the record; a second run changes
  nothing. `--dry-run` lists each table's rows and megabytes and changes nothing.
- **Foreign keys stay on during the deletion.** A row the bridge still uses that points at one being deleted refuses
  the delete, and `foreign_key_check` runs once at the end; anything it finds stops the run before it reports success.
  The first measurement showed each job delete scanning the whole of `steps` (37 ms a job on the 218 MB fixture,
  growing with the table): without statistics SQLite looked up each job's children through the `project_id` index. A
  sampled `ANALYZE` of the tables involved first (`analysis_limit = 1000`, what the nightly `PRAGMA optimize` keeps up
  to date anyway) lets it use the `job_id` indexes: 0.06 ms a job at 16,000 jobs. Turning the keys off would have been
  as fast, but it would have let the delete go through where a key should stop it.
- **Nothing current is touched:** jobs after the switch-over, art imports, backups, off-site state, `tool_calls`,
  `audit_log`, `budget_samples` and the wiki stay, as do the appraisal's search index (derived from the kept snapshot),
  audit acknowledgements and configuration, the retag tables, snapshot restores, rehearsals and image uploads.
- **Readers of something archived say where it went** instead of failing: the dashboard answers 410 `LK_ARCHIVED`
  naming the file; `bridge_job_status` and `bridge_result_page` answer `LK_ARCHIVED` to the agent whose job it was and
  only to it; `bridge_journal_lookup` adds an `archived` sentence; the engine's controls, revert, resume and proposal
  approval add it to their not-found message. The LegendKeeper-era pages, Jobs and Maintenance say "LegendKeeper's
  history before 16 December 2026 is archived in lk-archive-<date>.db.gz (beside the backups)".
- **Off-site:** the next off-site copy sends `lk-archive-*.db.gz` to `archives/` on Drive once (`copy
--ignore-existing`, never a sync) and never deletes it there. The backups' rotation does not touch it.
- **Space:** the live database has incremental auto-vacuum since OPS2, so the space comes back as the rows go and no
  separate vacuum is needed. If the run finds the database without it, it prints the one-time
  `npm run db:vacuum` command and its expected time (at 60 MB/s, a third of the rate measured).
- **W7 has less to do:** the snapshot, journal, job, proposal, appraisal and audit history it would have removed is
  already out of the live database; the code that reads it remains W7's.

## Consequences

- The bridge is down only for the drain, the backup, the switch, the migrations and the start. Measured estimate on the
  perf world: see "Measurements" below.
- Disk: three releases of about 0.4 GB each, mostly packages, which are hard links between releases with the same
  install (so a deploy that does not change `package-lock.json` costs a few MB), plus the build checkout.
- `lkbuild` now owns `build/` and the release directories' files, as it owned `app` before; root owns `app`, `releases/`
  and `HISTORY`. Nothing `lkbridge` could write before is writable now, and it still can write nothing in the code.
- The runbook's "Updating", "Rollback" and "Backups and restore" are rewritten; "Moving to release directories (OPS4)"
  and "What runs once and what runs each deploy" are new.

## Alternatives considered

- **Building in a temporary clone each time**: a full `npm ci` and a full build every deploy, which is what this
  removes.
- **The backup API from Node** (`better-sqlite3`'s `backup()`): as fast as `VACUUM INTO` in one step, but it would make
  the backup script run Node, and the nightly unit and `restore.sh` need only the `sqlite3` CLI.
- **`zstd`**: faster still, but the files would no longer be `.db.gz`, and the off-site copy, the disaster recovery and
  `restore.sh` would all change. `pigz` gives most of the gain with the same format.
- **Swapping release directories by rename instead of a link**: the running service would have its directory renamed
  under it; a link leaves the running release where it is.

## Measurements

Measured in this change's container (4 cores; the live server has 6), on **the perf world**: the wiki of W1's budgets
at three times the provisional size (`test/wiki/perf/world.ts`: 16,252 entities, 94,366 facts, 179,735 blocks; its
`wiki.db` 527 MB), with an 860 MB `bridge.db` shaped like the live one's largest tables (1.2 million snapshot pieces with
their indexes) standing in for the bridge's database before the archive of decision 6.

| Step, with the bridge stopped             | Before OPS4                                          | OPS4                                              |
| ----------------------------------------- | ---------------------------------------------------- | ------------------------------------------------- |
| drain (`SIGTERM` to exit, idle)           | 0.0 s                                                | 0.0 s                                             |
| `npm ci` (warm npm cache)                 | 4.5 s                                                | while running (or reused)                         |
| build (`tsc` full; dashboard)             | 30.7 s; 0.4 s                                        | while running (`tsc` incremental 3–24 s)          |
| `pre-deploy` backup of both databases     | 64.0 s (`.backup`, `integrity_check`, `gzip --best`) | 17.6 s (copy 2.4 s, check 2.3 s, compress 12.8 s) |
| switch                                    | —                                                    | 0.0 s                                             |
| migrations (none pending)                 | 0.1 s                                                | 0.1 s                                             |
| start to `/healthz` (`WIKI_MODE=primary`) | 0.9 s                                                | 0.9 s                                             |
| **down**                                  | **about 100 s**                                      | **about 19 s**                                    |

The backup is now nearly all of the downtime, and nearly all of that is the compression, which scales with the size
of the databases and the number of cores. On the live server the drain can take longer when requests or jobs are in
flight (at most about 18 s; CR-2026-11-R3, fix A), and its disk is slower than this container's.

The archive, on a fixture shaped like the live database (`test/maintenance/lk-archive-fixture.ts` at scale 200: a
218 MB `bridge.db`, 211 MB of it LegendKeeper history), in this container:

| Phase                                        | Time      |
| -------------------------------------------- | --------- |
| selection, copy and check                    | 0.7 s     |
| compression and read-back                    | 2.2 s     |
| deletion (foreign keys on; 4,000 jobs 0.8 s) | 2.7 s     |
| **whole run**                                | **5.6 s** |

Incremental auto-vacuum gave back 212 MB as the rows went, leaving the file at 7.1 MB; a full `VACUUM` of the same
file took 1.1 s (195 MB/s). The longest pause of the event loop was 0.7 s, in the archive's own process (the
compression), not the bridge's; the bridge's writers wait for one 50 ms deletion slice at most.

**Extrapolated to the live database** (1,566 MB, of which about 1,060 MB is expected to be LegendKeeper history;
`--dry-run` prints the real figure): the copy and check scale with the bytes (a few seconds), the compression with the
bytes and how well real JSON compresses (30 to 60 s), the deletion with the rows (about a minute: `snapshot_pieces` has
far more rows than the fixture's). Allow **5 to 10 minutes** on the server, with the bridge running. `bridge.db` should
end at about **450 to 550 MB**. These are estimates from the measured rates, not a run on the live data.

**The downtime after the archive**, estimated from the rates measured above: the pre-deploy backup of a 500 MB
`bridge.db` and the perf world's 527 MB `wiki.db` at the measured 17.6 s for 1,387 MB is about 13 s, so a deploy would
be down for about **15 s** in this container (stop 0.0 s, backup about 13 s, switch 0.0 s, migrations 0.1 s, start
0.9 s), less with the server's six cores for `pigz`.
