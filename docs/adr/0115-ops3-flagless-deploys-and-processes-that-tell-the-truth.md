# ADR 0115 — OPS3: deploys with no flags to remember, and processes that tell the truth

**Status** Proposed, 14 December 2026. Amends [ADR 0024](0024-env-sync.md) (the deploy now applies env-sync itself) and
the self-check of [ADR 0111](0111-ops1-operations-that-report-what-they-are-doing.md) (the release's deploy scripts and
units are installed once GitHub confirms them); keeps [ADR 0020](0020-separate-build-user.md) whole: root never runs
anything from the checkout.

> **The first deploy of this change** is run by the deploy script installed before it, which still needs its flags,
> once: `sudo /opt/lk-bridge/bin/deploy.sh --update-self --sync-env --yes`. It installs the new scripts (`lib.sh`, which
> holds the GitHub check, among them) and runs the new `deploy.sh`, which then confirms the units with GitHub. Every
> deploy after that is `sudo /opt/lk-bridge/bin/deploy.sh`.

## Context

On 13 December 2026 a deploy failed for want of `--sync-env`. The rest of the pasted commands were then stopped with
Ctrl-Z, and the frozen import, images and shadow commands sat unnoticed for an hour. A restore frozen the same way was
killed, but its parent (`offsite-restore.sh`, itself frozen) never collected it, so it stayed a zombie. `pidAlive()`
asked `kill(pid, 0)`, which succeeds for a zombie, so run 96 showed **Running** for 21 hours, though the timer's check
ran every 15 minutes. The same `kill(pid, 0)` decided the instance check and every other recorded process.

Three more things surfaced the same day: `npm run db:vacuum` refused with "another program has the database open"
without saying which; the runbook's vacuum left the off-site timer running (its copy opens the database); and the
import printed "… 0 of 2403 subjects" 27 times while it created entities in batches, a phase it did not count.

## Decisions

### 1. `deploy.sh` with no flags

`sudo /opt/lk-bridge/bin/deploy.sh` now does what `--sync-env --update-self --yes` did, safely:

- **The env file.** env-sync's check runs on every deploy, as before. When the file is out of step it is updated after
  the build without a question (backup first, the boot check after, each change printed by name, never a value). A
  missing secret still stops the deploy with `ACTION NEEDED` (it adds the commented-out placeholder). With `--current`
  (a rollback) the file is left alone unless `--sync-env` is given: an older template would comment out newer settings.
  Before env-sync writes anything (the update or the placeholder lines), the release's `deploy/env.template` and the
  `package.json` it reads the release from are confirmed with GitHub exactly as the deploy scripts are (below): a
  mismatch is the ALARM, before anything has changed; when GitHub cannot confirm them, the changes env-sync listed are
  shown and the deploy asks (`--yes` answers). Only env-sync's `--check` comes first: the installed env-sync reads the
  template as data there and writes nothing. A file already in step needs no word from GitHub.
- **The deploy scripts and units.** When the release's copies of `deploy.sh`, `lib.sh`, `env-sync.sh`,
  `env-sync.mjs`, the bridge's unit or the backup and off-site units differ from those installed, root confirms they are
  exactly GitHub's before installing them:
  1. `GET https://api.github.com/repos/Airwolf1221/LK-Bridge/commits/main` with `Accept: application/vnd.github.sha`
     (public, no token) must return the commit being deployed;
  2. `GET …/git/trees/<that commit>?recursive=1` gives each file's git blob hash; root computes the blob hash of the
     very bytes it will install (`sha1sum` of `blob <size>\0` and the bytes) and compares.

  Root does this with `curl`, `sha1sum`, `awk` and the root-owned private Node (`/opt/lk-bridge/runtime/node`, reading
  the tree's JSON from stdin with an inline script that lives in `lib.sh`, with an empty environment). Nothing from the
  checkout is run. The check lives in `lib.sh`, which the bootstrap deploy installs before it is needed, so no
  unconfirmed file is ever run as root.

  Confirmed, each file is installed with one line (`Installed /opt/lk-bridge/bin/lib.sh (verified against GitHub's main
at 1a2b3c4d5e6f; +12 -3 lines; the difference is in …)`), and the full difference is appended to
  `/etc/systemd/system/lk-bridge-update.<UTC time>.diff` (root only, `0600`), beside the unit backups.

  A file that is not GitHub's, or a commit that is not `main`'s tip, stops the deploy with an **ALARM** before anything
  changes, naming each mismatch and what to look at. If GitHub cannot be asked (unreachable, rate-limited, an answer it
  cannot read, a truncated tree), the deploy falls back to the old way: it shows each difference in full and asks
  (`--yes` answers). With `--current` GitHub cannot vouch for a commit that is not the tip, so it asks too.

- **Flags.** `--sync-env`, `--update-self` and `--yes` are still accepted (harmless where now implied; they matter
  with `--current`). `--no-sync-env` and `--no-update-self` restore the old stopping behaviour.

**Why GitHub, and why only `main`'s tip.** The checkout belongs to `lkbuild`, and code that ran during a build (a
dependency's install script) can change what `git show` returns there: a replaced object (`git replace`), a planted
pack, a changed remote. The old show-and-ask relied on the owner reading every line. GitHub's answer does not come from
the checkout. Accepting only the tip of `main` (not "any commit GitHub serves") matters because GitHub serves a fork's
commits through the parent repository's API: a commit hash alone proves nothing about which repository it belongs to.

**What it does not cover.** The rest of the release (the bridge's code) is built by `lkbuild` and run by `lkbridge`,
never by root, as ADR 0020 decided; it is not confirmed with GitHub. A push to `main` between the fetch and the check
alarms; running the deploy again resolves it. The sudoers file and the Caddy block are still installed by hand.

### 2. One truthful liveness check

`src/observability/liveness.ts` is the only place a recorded process is judged. It reads `/proc/<pid>/stat` (state,
parent, start time in clock ticks since boot) and answers:

- **gone**: no such process; state `Z` (a zombie, with its parent named, and whether that parent is frozen) or `X`;
  another user's process (`EPERM`, or a different owner in `/proc`); or a **reused pid**: the process's start token
  (`<boot id>:<start ticks>`) is not the one recorded, or (where none was recorded) it started more than 2 seconds after
  the run did;
- **frozen**: state `T` (stopped, e.g. by Ctrl-Z) since the time the scheduler last ran it (`se.exec_start` in
  `/proc/<pid>/sched`, read against the reading thread's own, since in a virtual machine that clock can fall tens of seconds behind the monotonic one), with its frozen ancestors and the command that ends them all (`sudo kill -TERM <pids> && sudo
kill -CONT <pids>`, or `fg` then Ctrl-C in its terminal);
- **running** otherwise.

Off-site runs record their process's start token (migration `5790`, `offsite_runs.pid_start`). The off-site runner, the
instance check (`src/projects/instance.ts`), the "another run is going" checks and `offsite.sh status` all use it. A
frozen run is **not** interrupted: it may be resumed, and only the owner can decide; it is shown as frozen, with the
fix. Without `/proc` (a developer's Mac) it falls back to `kill(pid, 0)`, with `EPERM` read as gone.

### 3. Pages check for themselves

Reading the off-site status (the dashboard's Off-site page, `GET` status, the health check, `offsite.sh status`) first
checks every run marked running: a gone one is marked **interrupted** there and then ("its process had gone (pid N has
ended but was never reaped: its parent, pid M, bash, is frozen), when this was found at …"); a frozen one is shown as
**Frozen** with the command that ends it, and the health check warns. Nothing waits for the timer's next check.

### 4. One writer per wiki

Every command that writes a wiki file takes `<wiki file>.lock` (created with `O_EXCL`, `0600`, JSON: pid, process
start token, command, host, start time): `wiki:import` (with `--check`), `wiki:images`, `wiki:shadow`, `wiki:clone`
(on the trial file) and `wiki:switchover`. A second writer refuses at once (exit status 4) with the holder and the way
to end it, running or frozen. A lock whose process has gone (zombie included) is taken over, with a note naming what
held it; the old lock is renamed aside first, so two newcomers cannot both take it. A lock written on another host is
never judged gone. The lock is released on exit and on SIGINT, SIGTERM and SIGHUP.

The bridge's shadow sync and catch-ups take the same lock (as `lk-bridge: …`). A change re-import that finds the wiki
held defers its pages and retries a minute later; a catch-up says it did not run and why; the drift check skips. The
dashboard's Wiki page names the holder while it is held.

`wiki:roundtrip` opens the wiki read-only and takes no lock; when the wiki is held it says so, since it reads the wiki
as it is at that moment. An agent's single revision through the bridge's write tools is a short transaction under
SQLite's own locking, not a long writer, and does not take the file lock.

### 5. The vacuum names what holds the file

`npm run db:vacuum`'s refusal now names each process with the database (or its `-wal`, `-shm` or `-journal`) open,
read from `/proc/*/fd`: pid, user, command and state (running, or frozen with the command that ends it), then passes
on SQLite's own error, then says what to stop. Where processes could not be inspected (another user's, without root),
it says so and suggests `sudo lsof <file>`. The runbook stops the off-site timer and path unit around it, checks the
off-site service is inactive, and ends by starting both again and confirming with `systemctl is-active`.

### 6. Progress that moves

The import lists its phases at the start ("This import goes through 6 phases: 1. …") and announces each ("Phase 3 of
6: creating the entities the wiki does not have yet (2,403 to create, in batches of 400)"). The entity phase reports
its own count after each batch ("… creating entities: 400 of 2,403") and yields between batches so the progress is
seen; the subject count now counts written subjects too (it counted only updated and unchanged ones). The dashboard's
running card shows the entity count.

## Consequences

- One command to remember. The owner sees what was installed and can read the full difference afterwards.
- A deploy needs GitHub's API for an unattended self-update; without it, it asks, as before.
- The liveness rules apply everywhere a pid is recorded; a new caller uses `inspectProcess`, never `kill(pid, 0)`.
- A frozen command can no longer silently hold a wiki: the next writer says what is holding it and how to end it.
- Migration `5790` adds a column; older rows have no start token and fall back to the start-time comparison.
