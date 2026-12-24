# Maintenance jobs

A registry of scheduled housekeeping jobs, a scheduler that keeps its state in SQLite, and the **Maintenance Jobs**
page. Code: `src/maintenance/`, routes in `src/admin/routes/maintenance.ts`, page in `ui/src/pages/maintenance.tsx`,
migration `src/db/migrations/0400_maintenance_mappings.sql`. Tests: `test/maintenance/`,
`test/ui/maintenance.test.tsx`. The framework's choices are in [ADR 0016](adr/0016-maintenance-and-mappings-choices.md);
W7a left the four jobs below ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)).

## The jobs

Each job has an id, a name, a description, a default schedule, an enabled flag and (kept in SQLite) its last run (time,
outcome, duration) and next run. A schedule is **a fixed interval** (10 seconds to 31 days), **a daily time on the
Europe/London clock**, or **a weekly day and time** on the same clock (`{ "kind": "weekly", "day": "sun", "time":
"00:30" }`; days `mon` to `sun`; shown as "Weekly on Sunday at 00:30 (London time)"). Every schedule is edited on the
Maintenance Jobs page.

| Job                  | Default schedule        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budget-sampler`     | every 10 seconds        | Stores one snapshot of each project's request budgets (each project has its own governor) for the Request Budgets sparklines. A sandbox project is not sampled.                                                                                                                                                                                                                                                                        |
| `connection-removal` | daily at 04:00 (London) | Removes revoked and expired connections (OAuth grants and personal access tokens) dead for `connections.auto_remove_days` days (default 30, 0 = never, set on Clients & Access), counted from `revoked_at`, or `expires_at` if never revoked ([ADR 0033](adr/0033-removing-connections-replace-on-reconnect-and-operation-discovery.md)). Their credentials are deleted and a tombstone kept; audited `connection.remove` by `system`. |
| `sqlite-optimise`    | every 7 days            | `PRAGMA optimize` and a passive checkpoint of the write-ahead log (`PRAGMA optimize` also runs at shutdown).                                                                                                                                                                                                                                                                                                                           |
| `database-prune`     | daily at 03:50 (London) | Deletes budget samples older than `BUDGET_SAMPLE_RETENTION_DAYS`, then an incremental vacuum, then measures the largest tables again for the Database card ([below](#database-prune)). A background job.                                                                                                                                                                                                                               |

All four are **bridge-wide**: one run covers the whole bridge and is recorded with project `*`. None calls
LegendKeeper or writes to the wiki. The framework still takes a per-project job (one run for each project served now,
each recorded with its project, with **Run now** for the selected project only), but none is registered.

A **placeholder** (a job registered with `implemented: false`) cannot be enabled, run or rescheduled: the toggle says
"Not implemented yet" and the API answers `409 NOT_IMPLEMENTED`. None is registered now. A job may also say why it
cannot be enabled (`canEnable`); enabling it is then refused with `409 PREREQUISITE_MISSING` and the reason.

Run records of jobs that are no longer registered stay in the database, and their settings are retired and warn
at start-up.

## Sandbox projects (P1)

A project marked as a sandbox (the test world) is kept in the background
([ADR 0095](adr/0095-p1-test-world-background-sandbox.md)): no job runs for it, scheduled or by hand. The budget
sampler leaves it out, and a run asked for the sandbox alone is refused (`409 PROJECT_IS_SANDBOX`).

## How the scheduler behaves

- **Persistence.** Enabled flags, edited schedules, last runs and next runs are in `maintenance_jobs`; run history
  (the last 50 per job, `MAINTENANCE_HISTORY_RUNS`) is in `maintenance_runs`. A new install enables the implemented
  jobs, each with its next run one interval (or the next daily time) away. A job a release adds is registered the same
  way on an existing install, at its first start after the upgrade.
- **No backlog.** A next run is always computed from _now_, never from a missed slot. After a restart a job that is
  overdue runs **once** (trigger `catch-up`); 25,920 missed 10-second slots are one run. Changing a schedule or
  enabling a job also counts from now.
- **A run the process died in** is recorded as `interrupted` ("The bridge stopped while this was running") at the next
  start, and is not repeated.
- **Daily times and the British clock changes.** 03:50 is 03:50 GMT in winter and 03:50 BST in summer, so across the
  change the gap between runs is 23 hours (spring) or 25 hours (autumn). A time that does not exist on the spring day
  (01:00 to 01:59) runs at the same reading after the gap (02:30 BST for 01:30); a time that happens twice on the
  autumn day runs at the first. The tests pin all of these (`test/maintenance/schedule.test.ts`, `scheduler.test.ts`).
- **Gives way.** A job marked `usesLk` waits while P1 or P2 work is queued at its project's governor, looking again
  after `MAINTENANCE_DEFER_SECONDS` (15 s); that wait is not recorded as a skip. No current job is marked so.
- **Skipped, and the skip recorded.** A run may decide not to work (for example `database-prune` when the database
  upkeep is not running); it is recorded as **skipped** with the reason, on its last run and in its history.
- **One timer.** The scheduler arms a single timer for the earliest due job. Due jobs run one after another, except
  **background** jobs (`database-prune`), whose runs go alongside the others, so the 10-second sampler keeps sampling.
- **Run history only.** Every run, scheduled or by hand, is in the job's run history on the page; there is no separate
  jobs list.

## `database-prune`

[ADR 0112](adr/0112-ops2-the-database-stops-growing.md). Daily at 03:50 London time, before the 04:15 nightly backup.

- **Budget samples** older than `BUDGET_SAMPLE_RETENTION_DAYS` (14; at least 2, for the Budgets page's 48 hours).
- Each prune's result (table, rows deleted, bytes of data, space freed) is kept in `database_upkeep` and shown on the
  **Database** card, with the last incremental vacuum and the largest tables (measured in a worker thread).
- **Space**: with incremental auto-vacuum (new databases; an existing one after `npm run db:vacuum`, runbook
  "Reclaiming the database's space"), the vacuum after each prune gives the freed pages back to the disk; without it,
  the vacuum says so and the pages are reused.

| Route (owner session)                          | Does                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /api/admin/maintenance/database`          | The Database card: file, pages, mode, largest tables, prunes, vacuum.   |
| `POST /api/admin/maintenance/database/measure` | Measures the largest tables again (worker thread). Answers 202 at once. |

## The off-site copy

The copy to Google Drive is **not** a maintenance job of the bridge: it runs in a separate service,
`lk-bridge-offsite.service`, so a long upload never shares the bridge's process, memory or event loop
([ADR 0043](adr/0043-google-drive-offsite-copy.md)). Its timer wakes it every quarter hour; what is due comes from the
schedule on the **Off-site copy** page (stored in the database):

| What   | Default                                         | Setting                                    |
| ------ | ----------------------------------------------- | ------------------------------------------ |
| Copy   | daily at 04:45 London                           | `copyTime`                                 |
| Verify | monthly, on day 1 at 05:30 London               | `verifyEnabled`, `verifyDay`, `verifyTime` |
| Purge  | every copy: `deleted/<date>` older than 30 days | `deletedRetentionDays`                     |

A run is due when nothing of its kind has started since its latest scheduled time, so a time missed while the server
was off runs at the next wake. "Copy now" and "Verify now" leave a request file that `lk-bridge-offsite.path` turns
into a run within seconds. Runs are listed on the Off-site copy page, not on this one.

## Owner commands

`src/maintenance/commands.ts`, on the owner command layer pattern (`actor: 'owner'` first, audited, a `policy` event
each, not reachable from MCP): `enable`, `disable`, `setSchedule` (`null` restores the default), `runNow`. Audit
actions: `maintenance.enable`, `.disable`, `.set_schedule`, `.run_now`.

## Admin API (owner session, Origin and CSRF as everywhere)

| Route                                                | Does                                                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/admin/maintenance`                         | The registry with status, schedule, last and next run; `schedulerEnabled`.                                                                               |
| `GET /api/admin/maintenance/:id`                     | One job and its recent runs (`?project=` narrows a per-project job's history).                                                                           |
| `POST /api/admin/maintenance/:id/enable` / `disable` | Toggle. `409 NOT_IMPLEMENTED` for a placeholder; `409 PREREQUISITE_MISSING` for a job whose prerequisite is missing.                                     |
| `PUT /api/admin/maintenance/:id/schedule`            | `{ schedule: { kind: 'interval', everySeconds } \| { kind: 'daily', time: 'HH:MM' } \| { kind: 'weekly', day, time } \| null }`. `400 INVALID_SCHEDULE`. |
| `POST /api/admin/maintenance/:id/run`                | Starts a run and answers `202` at once. `409 ALREADY_RUNNING`. An optional `project` runs a per-project job for that project only.                       |

## Settings

| Variable                       | Default | Meaning                                                                                 |
| ------------------------------ | ------- | --------------------------------------------------------------------------------------- |
| `MAINTENANCE_ENABLED`          | true    | `false`: the scheduler never runs anything by itself (the page and Run now still work). |
| `MAINTENANCE_DEFER_SECONDS`    | 15      | How soon a job that calls LegendKeeper looks again when P1 or P2 work is queued.        |
| `MAINTENANCE_HISTORY_RUNS`     | 50      | Run records kept per job.                                                               |
| `BUDGET_SAMPLE_RETENTION_DAYS` | 14      | How long the budget samples are kept; `database-prune` deletes older ones. At least 2.  |

All four are on the Settings page, from `src/config/registry.ts`.

## Adding a job

Add a `MaintenanceJobDef` to `builtinJobs` (`src/maintenance/jobs.ts`), set `implemented: true`, give it a `run`, and
say whether it `writes`, whether it `usesLk`, and its `scope` (`bridge` or per project). A job that runs for minutes
sets `background: true`; a run may return `skipped: true` with its reason. A job that reaches LegendKeeper does so only
through `src/lk/governor`, never by calling LegendKeeper directly.
