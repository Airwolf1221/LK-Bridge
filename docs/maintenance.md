# Maintenance jobs (chunk 6)

A registry of scheduled housekeeping jobs, a scheduler that keeps its state in SQLite, and the Maintenance Jobs page
(PLAN §8 page 6). Code: `src/maintenance/`, routes in `src/admin/routes/maintenance.ts`, page in
`ui/src/pages/maintenance.tsx`, migration `src/db/migrations/0400_maintenance_mappings.sql`. Tests: `test/maintenance/`,
`test/ui/maintenance.test.tsx`. Interpretation choices are in [ADR 0016](adr/0016-maintenance-and-mappings-choices.md).

> **W7a (ADR 0145, 18 December 2026).** Four jobs remain: `budget-sampler`, `connection-removal`, `sqlite-optimise` and
> `database-prune`, whose prune is now the budget samples alone (then the vacuum and the measurement). Every other job
> below went with the LegendKeeper-era code it ran ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)):
> the tree, asset, link, chronology, audit, snapshot, block-id and automation jobs in W7a.2 to W7a.4; `journal-prune`,
> `proposal-expiry`, `proposal-prune`, `snapshot-prune` and `snapshot-verify` with the job engine, the proposals and the
> snapshot writer in W7a.5. Their run records stay in the database; their settings are retired and warn. The sections
> below describe them as they were.

## Sandbox projects (P1)

A project marked as a sandbox (the test world) is kept in the background ([ADR 0095](adr/0095-p1-test-world-background-sandbox.md)):
no job runs for it, scheduled or by hand. A per-project job covers every served project that is not a sandbox, **Run
now** for every project skips it, **Run now** for the sandbox alone is refused (`409 PROJECT_IS_SANDBOX`), and the job
lines on the page list only the other projects. The same holds for the budget sampler and for the services the jobs
call (snapshots, audits, the full-text index, the inconsistency sweep queue). Its earlier runs are left to expire.

## The registry

Each job has an id, name, description, a default schedule, an enabled flag, an _implemented_ flag, and (kept in SQLite)
its last run (time, outcome, duration, engine job id) and next run. The schedule is either **a fixed interval**
(10 seconds to 31 days), **a daily time on the Europe/London clock**, or (v2 E1a) **a weekly day and time** on the same
clock (`{ "kind": "weekly", "day": "sun", "time": "00:30" }`; days `mon` to `sun`; shown as "Weekly on Sunday at 00:30
(London time)", edited on the Maintenance Jobs page like the others).

| Job                      | Default schedule                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budget-sampler`         | every 10 seconds                 | Stores one budget snapshot (`engine.recordBudgetSample`) for the Request Budgets sparklines. Replaces chunk 5's interim sampler.                                                                                                                                                                                                                                                                                                                  |
| `journal-prune`          | daily at 03:30 (London)          | `engine.pruneJournal()` with the configured retention (30 days or 2 GB by default; Settings page).                                                                                                                                                                                                                                                                                                                                                |
| `proposal-expiry`        | every 5 minutes                  | `ProposalService.expireDue()`. The service's own timer is switched off (see below). The interval follows `POLICY_EXPIRY_SWEEP_SECONDS`.                                                                                                                                                                                                                                                                                                           |
| `proposal-prune`         | daily at 03:45 (London)          | `ProposalService.pruneFinished()` (v1.0.1): deletes `executed`, `rejected`, `expired` and `failed` proposals that finished more than `POLICY_PROPOSAL_RETENTION_DAYS` (90) days ago, with their operations and stored before-state. See below.                                                                                                                                                                                                    |
| `connection-removal`     | daily at 04:00 (London)          | Hotfix, [ADR 0033](adr/0033-removing-connections-replace-on-reconnect-and-operation-discovery.md): removes revoked and expired connections (grants and PATs) dead for `connections.auto_remove_days` (default 30, 0 = never) days, counted from `revoked_at`, or `expires_at` if never revoked; deletes their credentials, keeps a tombstone, audited `connection.remove` by `system`. A job record only when something was removed.              |
| `templates-refresh`      | daily 04:20                      | Each project's template list read again at P3 (one request per 100 templates) and saved, so a template made in LegendKeeper is known by the next day; a tool that finds a template missing reads the list once first (R4 B5).                                                                                                                                                                                                                     |
| `sqlite-optimise`        | weekly (every 7 days)            | `PRAGMA optimize` and a passive WAL checkpoint (R4 B13: `PRAGMA optimize` also runs after every full snapshot and at shutdown).                                                                                                                                                                                                                                                                                                                   |
| `tree-sweep`             | hourly                           | v2 A2, per project: the repository tree's structural sweep ([tree.md](archive/tree.md)). Skips a project whose tree is not configured or not built, or whose sweep is switched off.                                                                                                                                                                                                                                                               |
| `tree-check`             | daily at 02:30 (London)          | v2 A2, per project: the repository tree's daily consistency check, every page's properties included ([tree.md](archive/tree.md)).                                                                                                                                                                                                                                                                                                                 |
| `asset-refresh`          | every 6 hours                    | v2 A4, per project: the asset tree's regular refresh, a paced walk of every folder ([assets.md](archive/assets.md)). Skips a project whose asset tree is not built, or whose refresh is switched off (`assetRefreshEnabled`); a manual run goes ahead.                                                                                                                                                                                            |
| `asset-check`            | daily at 02:50 (London)          | v2 A4, per project: the asset tree's nightly check, the same walk plus an audit of the cached folder paths ([assets.md](archive/assets.md)). Runs even when the refresh is switched off.                                                                                                                                                                                                                                                          |
| `link-sweep`             | daily at 01:15 (London)          | v2 C2c, per project: the link index's paced refresh, for the related pages `archive_page` and `move_to_working` report ([below](#link-sweep-v2-c2c)). Skips a project whose tree is not built.                                                                                                                                                                                                                                                    |
| `chronology-check`       | daily 05:00, chained             | v2 D1, per project: the chronology check, findings only ([below](#chronology-check-v2-d1)); v3 F10: nightly, after the night's full snapshot and its audit, and also a few minutes after an edit of a chronology document. Skips a project whose chronology is not confirmed.                                                                                                                                                                     |
| `audit-run`              | daily at 06:00 (London), **off** | v2 E2, per project: the audits, findings only ([ADR 0044](adr/0044-audits.md), [below](#audits-v2-e2)). Reads the snapshot store and the bridge's own database, never LegendKeeper. One already runs by itself after each nightly full snapshot, so the schedule is a fallback.                                                                                                                                                                   |
| `snapshot-full`          | daily at 00:30 (London)          | v2 E1a, per project, background: a full snapshot of every page under the AI REPOSITORY and the asset library ([ADR 0042](adr/0042-snapshots-restore-rehearsal.md), [below](#snapshots-v2-e1a)). Refused (recorded, a notice on the Snapshots page) when it would leave less free disk than `SNAPSHOT_MIN_FREE_GB`. Skips a project whose tree is not built.                                                                                       |
| `snapshot-prune`         | daily at 04:40 (London)          | v2 E1a, bridge-wide: the retention (every full snapshot for `SNAPSHOT_KEEP_FULL_DAYS` days, then one a week for `SNAPSHOT_KEEP_WEEKLY` weeks; `SNAPSHOT_KEEP_DAYS` days of change snapshots), then the collector (pieces nothing refers to, keeping the kept-bytes window).                                                                                                                                                                       |
| `snapshot-verify`        | weekly, Sunday 05:10             | v2 E1a, bridge-wide, background: re-hashes every stored piece and reads every manifest; a missing or damaged piece is a finding on the Snapshots page and makes the snapshots that use it partial.                                                                                                                                                                                                                                                |
| `assign-block-ids-sweep` | daily at 05:30 (London), **off** | v3 F3.5, per project, background, **writes**: gives legacy page documents block ids, one `assignBlockIds` each, at most N a run, an approved narrow automation ([ADR 0056](adr/0056-block-id-sweep.md), [below](#the-block-id-sweep-v3-f35)). Cannot be enabled without the sandbox check's PASS for this bridge version, or the owner's override.                                                                                                |
| `automation-run`         | daily at 06:30 (London)          | v3 F5b, per project, background, **writes**: the finding codes the owner switched on (Automation page), after the nightly audit, each finding re-checked live, then one proposal per code or one verified direct write per page as the Automation principal, within the caps ([ADR 0068](adr/0068-v3-f5b-automatic-actions-for-audits.md), [dashboard.md](dashboard.md#automation-v3-f5b)). Every code starts Off: with none on, it does nothing. |
| `database-prune`         | daily at 03:50 (London)          | OPS2, bridge-wide, background ([ADR 0112](adr/0112-ops2-the-database-stops-growing.md), [below](#database-prune-ops2)): budget samples older than `BUDGET_SAMPLE_RETENTION_DAYS`, the artefacts and step payloads of finished jobs that wrote nothing past the write journal's window, the pages of retag runs beyond `RETAG_RUNS_KEPT`; each prune reported; then an incremental vacuum and a measurement for the Database card.                 |

**v2 A2.** Chunk 6's `tree-snapshot` placeholder became the real `tree-sweep` and `tree-check` jobs (migration 0700
removes its old rows). Both are per project, call LegendKeeper at P3 through the tree service's governed reads (the
engine's `internalRead`; a long budget wait is waited out), and are **background** jobs: a full pass takes minutes, so
their scheduled runs go alongside the other jobs instead of holding up the scheduler (the 10-second sampler keeps
sampling during a nightly check). A run that decided not to work (tree not configured, not built, sweep switched off,
a pass already running) is recorded as **skipped** with the reason, and is not recorded as a job.

**Projects (v2 A1).** Each job has a _scope_. A **bridge-wide** job runs once for the whole bridge: the first five implemented
jobs are bridge-wide (`budget-sampler` stores one snapshot per project, from each project's own governor;
`journal-prune`, `proposal-expiry`, `proposal-prune` and `sqlite-optimise` cover every project's rows). Their runs are
recorded with project `*` and are **not** engine jobs (an engine job belongs to one project). A **per-project** job (the
later LegendKeeper jobs) runs once for each project served now, one after another, through that project's governor,
and each run is recorded with its project. The Maintenance page is bridge-wide.

**Run now and per-project status (v2 E5.1).** The scheduled runs of a per-project job still cover every project. **Run
now** acts on the **selected project** only: the page sends it (`POST /maintenance/:id/run` with `{ "project": "<name>" }`),
only that project's pass runs, and the job's next scheduled run is left as it was. Without `project` the API runs every
project, as before; a bridge-wide job ignores `project`. A project the bridge does not serve now is refused
(`409 PROJECT_NOT_SERVED`); a run for one project still waits while that project's P1 or P2 work is queued. The audit
record (`maintenance.run_now`) names the project, or `all`. The page shows a per-project job with **one line per project**
(its own last run, outcome and summary, or **running** for the project being run now), and its status names the project
running (in memory: the scheduler's current target, exposed as `runningProjectId` and `projects` in `GET /maintenance`).
Every job link opens in the run's own project (`/jobs/<id>?project=<name>`), whichever project is selected. The history
shows the selected project's runs (`GET /maintenance/:id?project=<name>`), or every project's with each row named.

A **placeholder** (a job registered with `implemented: false`) cannot be enabled, run or rescheduled: the toggle is
disabled and says "Not implemented yet", and the API answers `409 NOT_IMPLEMENTED`. A placeholder found enabled in the
database is switched off at start-up. Since v3 F3.5 none is registered (the last one, `assign-block-ids-sweep`, became
the block-id sweep); the framework still takes one.

**Prerequisites** (v3 F3.5): a job may say why it cannot be enabled now (`canEnable`); enabling it is then refused with
`409 PREREQUISITE_MISSING` and the reason. The block-id sweep uses it (below).

## How the scheduler behaves

- **Persistence.** Enabled flags, edited schedules, last runs and next runs are in `maintenance_jobs`; run history
  (the last 50 per job, `MAINTENANCE_HISTORY_RUNS`) is in `maintenance_runs`. A new install enables the implemented
  jobs, with their next run one interval (or the next daily time) away. A job a release adds (such as `proposal-prune`
  in v1.0.1) is registered the same way on an existing install, at its first start after the upgrade.
- **No backlog.** A next run is always computed from _now_, never from a missed slot. After a restart a job that is
  overdue runs **once** (trigger `catch-up`); 25,920 missed 10-second slots are one run. Changing a schedule or enabling
  a job also counts from now.
- **A run the process died in** is recorded as `interrupted` at the next start and is not repeated.
- **Daily times and the British clocks change.** 03:30 is 03:30 GMT in winter and 03:30 BST in summer, so across the
  change the gap between runs is 23 hours (spring) or 25 hours (autumn). A time that does not exist on the spring day
  (01:00 to 01:59) runs at the same reading after the gap (02:30 BST for 01:30); a time that happens twice on the autumn
  day runs at the first. The tests pin all of these (`test/maintenance/schedule.test.ts`, `scheduler.test.ts`).
- **Priority P3, `system` principal.** Whatever a job does with LegendKeeper goes through `engine.run` at priority
  **P3**, with the `system` principal and an origin `{ kind: 'maintenance', client: 'maintenance', tool: <job id>,
detail: <name> }`, so the governor's P3 floor (default: keep 50% of each tier) applies and the policy gate treats it
  as internal work. A job that calls LegendKeeper (`usesLk`) also waits while P1 or P2 work is queued (looking again
  after `MAINTENANCE_DEFER_SECONDS`, 15 s); that wait is not recorded as a skip. The five bridge-wide jobs touch only
  the bridge's own database, so they are not held back (the sampler would otherwise leave gaps in the sparklines
  exactly when the budget is busiest).
- **Skipped, and the skip recorded.** A job that **writes to LegendKeeper** (`writes`) is skipped, with the reason on
  its last run and in its history, while read-only mode is on or writes are paused, and while the bridge is draining.
  `assign-block-ids-sweep` (v3 F3.5) is the one job that writes to LegendKeeper; the others only read it (the tree
  jobs) or write only the bridge's own database (`journal-prune`, `proposal-prune` and `sqlite-optimise`, which keep
  running under read-only mode). The rule is also exercised by a test job.
- **Stopped in primary** (W4b.2, OPS4; W5a.3, [ADR 0139](adr/0139-w5a3-agents-import-art-and-the-last-lk-sweeps-stop.md)).
  With the wiki primary, LegendKeeper is frozen and every job that writes to it or reads it on a schedule is stopped
  (`FROZEN_JOBS` in `src/wiki/freeze.ts`): `automation-run`, `assign-block-ids-sweep`, `audit-run`,
  `chronology-check`, `link-sweep`, `snapshot-full`, and since W5a.3 `tree-sweep`, `tree-check`, `asset-refresh`,
  `asset-check` and `templates-refresh`. A stopped job never fires on its schedule (no skip is recorded each time it
  would have) and shows no next run; its row says "stopped: LegendKeeper is frozen (primary)", whether it is enabled
  or paused, and its stored flag and schedule are kept for a return to shadow. **Run now** still records the skip
  ("Skipped: LegendKeeper is frozen"). The Jobs and Maintenance pages and `bridge_info` (`legendKeeper.stoppedJobs`)
  list them. The bridge's own jobs go on, and so do the backups and their off-site copy (systemd timers, outside the
  scheduler) and the nightly wiki sweep (`wiki_sweep`, an agent's).
- **Runs are jobs** (per-project jobs only, since v2 A1). A per-project run is recorded as an engine job in its project
  (origin `maintenance`, priority P3, visible on the Jobs page and linked from the last-run column) when its record
  policy says so. Bridge-wide runs (the five bridge-wide jobs) are in the run history only; the tree jobs' runs are jobs of their
  project when they failed or (the check, always) did their work. Every run, recorded as a job
  or not, is in the run history.
- **One timer.** The scheduler arms a single timer for the earliest due job, on the engine's clock. Due jobs run one
  after another, except **background** jobs (v2 A2: `tree-sweep`, `tree-check`), whose runs go alongside (v2 A4 added `asset-refresh` and `asset-check`, also background).

## `proposal-prune` (v1.0.1)

Review finding F-16: finished proposals, and the before-state captured for their diffs (up to 4 MiB each), used to stay
for ever.

- **What goes:** proposals in `executed`, `rejected`, `expired` or `failed` whose finishing time (`finished_at`, else
  `decided_at`, else `updated_at`) is more than `POLICY_PROPOSAL_RETENTION_DAYS` ago (default **90**, 1 to 3,650), with
  their operation rows (`proposal_ops`: params, pre-state, fingerprints), deleted in batches of 500.
- **What never goes:** `pending`, `approved`, `executing` and `conflicted` proposals, however old (a conflicted proposal
  stays until the owner looks at it).
- **What stays:** the job that executed a proposal (its origin keeps `proposal:<id>` as text), its journal entries
  (`approvedBy` included), its errors, and the audit rows that name the proposal. No foreign key points at `proposals`
  except its own operations, so nothing else is touched.
- **Recorded:** every run is a P3 job on the Jobs page; when anything was deleted, one audit row (`system`,
  `proposal.pruned`, the count and the cut-off).
- **Schedule:** daily at 03:45 London time, a quarter of an hour after `journal-prune` (03:30) and before the nightly
  backup (04:15). After a prune the owner's proposal list and an agent's `bridge_proposal_status` answer for that id as
  for any unknown id.

## `chronology-check` (v2 D1)

The chronology check (ADR 0038; PLAN-v2 4.9 and 4.12): **findings only, never a repair**. Per project whose chronology
the owner has confirmed (others are skipped, saying why), it reads the calendar and the Main table once, then each age's
table and its timeline's events (one request per 100 events): about 18 requests on the test world, at priority **P3**,
waiting while agents' P1 or P2 work is queued. It reports table rows without an event and events without a row, and a
row and an event that disagree about the date or shape (`date_mismatch`: its own finding, not two unpaired ones). A row
and an event are paired (ADR 0039) by the bridge's link, by the same date with the event's name the row's description,
by the same date alone when they are the only two on it (the timeline's short name differs from the table's description
by design, so wording alone is not a finding), and, failing those, by the same event with a different date. Dates are
compared as minutes, never as text, so the thousands separator in a year (LegendKeeper's `AA 1988119`, the tables'
`AA 1,988,119`) is never a finding. It also reports rows out of calendar order, wrong KCY values
and cells written differently from the confirmed style, Main counts that differ from the tables, event links that do
not point at their age's table, and dates the engine cannot read. Default **daily at 05:00** (v3 F10, ADR 0078; it was
weekly), at P3; a scheduled run waits for the night's chain (the full snapshot, then its audit), as F9's night jobs do;
a **background** job. It also runs by itself `CHRONOLOGY_CHECK_DELAY_MS` (10 minutes) after the last change snapshot
that touched a chronology document (the Main table, an age table or an age timeline), and the automation's chronology
codes then act on its findings (Propose by default; see the Automation page). The findings are on the dashboard's **Chronology** page, which can also run
it at once (P2), with **Apply fix…** (named **Propose a fix** before v3 F12) for a row without an event and for a date
mismatch (one `sync_timeline_event` job each, run at once once the owner confirms it; before F12 a proposal; the check
itself still never repairs), and for a count mismatch (one job setting the age's Main count to its table's row count;
hotfix of 15 November 2026). Runs are kept in `chronology_checks`
(migration 1800); a run cut off by a restart is closed as failed by the next.

**Chronology II** (v2 E6, [ADR 0048](adr/0048-chronology-ii.md)): a qualified date (`c. 4A 563; exact date unresolved`)
is read by its anchor for pairing and the KCY check, never rewritten ([chronology.md](archive/chronology.md)); a date that stays
unreadable is reported once, with why. The last pass of the pairing is scored (the same start and end, the same start
and shape, the name, the same start), never pairs a one-day row with a range event while a range row starts there,
and each run stores how every pair was made. Rows the owner marked table-only are not reported while they are
unchanged. An event without a row has a fix too, **Delete the event…** (the event deleted, only the event). The request count is
unchanged.

## `link-sweep` (v2 C2c)

The **link index** (`link_index`, migration 1600; ADR 0035) records which page links to which: a link collection on
a page's sidebar (`kind: collection`, with the collection's title) and a mention in a page document's text (`kind:
mention`, with the document). `archive_page` and `move_to_working` read it to list the pages related to the page they
change ([tools.md](tools.md#the-page-lifecycle-v2-c2c)).

- **Kept up to date from the bridge's own writes.** A write observer on the engine updates the index after every
  successful write the bridge makes (`set_facts`, `write_page`, the creates, the low-level tools, the lifecycle tools):
  a collection written replaces that collection's links, a document written replaces its mentions (a partial block
  write that might remove a mention costs one read of the document), a deleted page or document takes its links away.
  It never holds a write up, and a failure to follow one is logged, not raised.
- **Refreshed by the sweep**, for what changed in the LegendKeeper app: a walk of every page and index of the
  project's repository tree, in id order: one `getResource` per page (its sidebar's collections and its documents),
  then one `getDocumentBlocks` per page document (mentions). Links the pass did not see again are removed at the end.
- **Paced, and gives way to agents.** Every read is at priority **P3**, so the governor's P3 floor keeps half of each
  tier for agents; before each page the sweep waits (up to a minute) while P1 or P2 work is queued for the project; a
  budget wait is waited out, not failed. It is a **background** job: its run goes alongside the other jobs.
- **Resumable.** Progress is stored after every page (`link_sweeps`: the cursor, pages, documents, requests, links);
  a run that stops (a restart, an error) leaves the pass running, and the next run continues after the last page done.
  A pass is never restarted from the start while one is running.
- **Freshness.** Results say `link index as of <the last complete sweep's start> (the last complete sweep), with the
bridge's own writes since`, or that no sweep has finished yet. The dashboard's **Archive and lifecycle** page shows
  the same, and a sweep in progress.
- **Schedule.** Daily at 01:15 London time (a quiet hour, before the tree's nightly check at 02:30), editable on the
  Maintenance Jobs page like any job; switch it off there to rely on the bridge's own writes alone. Every run is a P3
  job of its project (record: always).

**Cost.** About one read per page and index, plus one per page document: on the 1,452-resource test world roughly
2,500 to 2,900 reads a pass; on Arkona (about 3,500 pages) roughly 6,500 to 7,000. No writes. With the default limits
and P3 floor (P3 may use half of each tier: 150 of the 300 reads a minute, 3,000 of the 6,000 an hour), a pass on an
idle test world takes about 20 minutes; on Arkona the hourly half is the limit, so a pass takes about 2¼ to 2½ hours
and shares the P3 half with the tree's nightly check at 02:30 (both continue where they are; agents' work always goes
first). The daily tier (60,000) is not a concern.

## Audits (v2 E2)

`audit-run` (per project, **off by default**, `usesLk: false`, `writes: false`) audits the newest complete full snapshot, plus
the change snapshots after it, against the type registry, the lifecycle records and the chronology check's last run:
the template and tag rules, internal references, unclassified pages, ordering, taxonomy drift, fact consistency, lifecycle
consistency, keep-region health and the chronology's findings ([ADR 0044](adr/0044-audits.md)). It makes **no request to
LegendKeeper**, so it needs no budget and does not wait for agents. **Findings only: it never changes anything.**

An audit runs by itself **after each nightly full snapshot completes** (`snapshot-full`'s last step, in the background);
the job here is for **Run now** and for owners who want a schedule of their own. It replaces the two placeholders
`orphan-and-link-audit` and `tag-audit` (migration 2300 removes their rows, as migration 0700 did for the
`tree-snapshot` placeholder's were). The findings, their runs and the rules are on the dashboard's Audits page
([dashboard.md](dashboard.md#audits-v2-e2)). A run that fails (a check threw) commits no finding, so the earlier findings
stand, and says why on the Audits page; a run with no complete full snapshot to read is recorded as skipped.

**The full snapshot now also takes the project's templates** (about 2.3 reads each, once a night: 14 templates is about 35
reads) so the audits can compare a page with its template without reading LegendKeeper; see ADR 0044 decision 5.

## Snapshots (v2 E1a)

The three snapshot jobs ([ADR 0042](adr/0042-snapshots-restore-rehearsal.md); the Snapshots page shows their schedules and
runs):

- **`snapshot-full`** reads at **P3**, through the project's governor, about 2.2 requests a page (the resource, then each
  document's own reads), plus one listing per 100 assets (**nightly, so about 3,400 requests a day on Arkona and 340 on
  the test world**); image bytes come from the asset host (no request budget), and **only for a new or replaced image**:
  a library asset whose id and URL are as an earlier snapshot recorded them is recorded from that hash, with no download
  (the weekly verify re-checks stored bytes). It also waits **between pages** while agents' P1 or P2 work is queued (up to a minute
  a page), as the tree and link sweeps give way. A run records every page as it goes: a run that stops (restart, stop,
  budget) is **continued** by the next run, never restarted, and its manifest is written only once it is complete. The
  owner can abandon a run on the Snapshots page. Before a new run, the disk is checked: free space less the run's estimate
  must stay above `SNAPSHOT_MIN_FREE_GB`.
- There is **no daily changed-pages job** (it was removed on 13 November 2026): LegendKeeper's `updatedAt` does not move
  when content changes, so edits made in the app are caught by the nightly full snapshot instead.
- **`snapshot-prune`** and **`snapshot-verify`** touch only the bridge's own store and database (no LegendKeeper request),
  so they run under read-only mode too. The collector takes the store's exclusive lock (snapshots wait for it), and keeps
  pieces written in the last hour.

Change snapshots (after each bridge write) are not a maintenance job: they are taken at the end of the write's own job.

## The block-id sweep (v3 F3.5)

`assign-block-ids-sweep` ([ADR 0056](adr/0056-block-id-sweep.md); code in `src/blockids/`) gives legacy page documents
(a block without an id, or an id used twice: the pages `write_page`'s block-by-block path, Revert and the appraisal's
fixes refuse) their block ids, one `assignBlockIds` call per document, a few documents a night. It is an **approved
narrow automation** in the sense of Arkona's Repository Automation: its six-point statement (scope, prerequisites,
transformation, verification, concurrency rules and stop conditions) is on its card on the Maintenance Jobs page, word
for word as in the ADR, so enabling the job is the owner's informed approval.

- **Off by default.** Daily at 05:30 London when enabled, after the night's full snapshot. Per project; it writes, so
  read-only mode, a writes pause and draining skip it (recorded).
- **Prerequisite.** It cannot be enabled (`409 PREREQUISITE_MISSING`) without a PASS of its sandbox check
  ([runbook-deploy.md](runbook-deploy.md#the-block-id-sweeps-sandbox-check-v3-f35)) recorded for the running bridge
  version, or the owner's override (set on the card, audited `blockids.override`). A run without
  either is skipped, saying why.
- **Candidates** come from the latest snapshot (the appraisal's overlay and the snapshot store): every `page` document
  inside the AI REPOSITORY with a block without an id or an id used twice. No LegendKeeper request. The card shows each
  served project's count, and how many are still to do.
- **A run**, per project: documents an earlier run left `unverified` first, then the candidates in tree order, at most
  N (default 20, set on the card, audited `blockids.max_per_run`). For each: a P3 read of the document (its pre-image;
  one that has meanwhile gained ids is skipped), then one P3 job of the system principal (origin `maintenance`, on the
  Jobs page, never on the Review page) holding the page lock: the document checked inside the lock (exactly the version
  read, or nothing is sent and the document is retried next run), `assignBlockIds` journalled with the whole document as
  its pre-image, and the document read back and compared with it, block ids aside. Last Major Revision is never set.
  The run stops early when the P3 budget says wait, or read-only mode, a writes pause or draining begins.
- **Verification failure.** Anything but ids changed (a text, a mark, the order, an `unsupported` block), or a block
  still without an id, or an id twice: the whole sweep stops, the job disables itself (audited `maintenance.disable` by
  `system`), and the card shows the page, the differences and the journal entry to restore from, in red. Runs are
  skipped until the owner enables the job again, which acknowledges the stop.
- **Dry run** (on the card, for the selected project): what the next run would do (documents, counts, estimated cost).
  It reads only the snapshot store and writes nothing.
- **Cost.** About 4 reads (the pre-image, the read in the lock, the read back, the change snapshot) and 1 write a
  document at P3: at most about 80 reads and 20 writes a night by default.
- **State.** Migration `3300_block_id_sweep.sql`: `block_id_sandbox_checks` (the sandbox verdicts), `block_id_sweep_state`
  (N, the override, the stop) and `block_id_sweep_docs` (what the sweep did to each document).

| Route (owner session)                                        | Does                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `GET /api/admin/maintenance/assign-block-ids-sweep/card`     | The statement, the prerequisite, N, a stop, the candidates per project. |
| `POST /api/admin/maintenance/assign-block-ids-sweep/dry-run` | `{ project? }`: the next run's documents and cost. Writes nothing.      |
| `PUT /api/admin/maintenance/assign-block-ids-sweep/override` | `{ on }`: audited (ADR 0081: no fresh code).                            |
| `PUT /api/admin/maintenance/assign-block-ids-sweep/limit`    | `{ maxPerRun }`, 1 to 500. Audited.                                     |

## `database-prune` (OPS2)

[ADR 0112](adr/0112-ops2-the-database-stops-growing.md). Daily at 03:50 London time: after `journal-prune` (03:30) and
`proposal-prune` (03:45), so the job window sees the journal as pruned that night, and before the 04:15 nightly backup.

- **Budget samples** older than `BUDGET_SAMPLE_RETENTION_DAYS` (14; at least 2, for the Budgets page's 48 hours).
- **Finished jobs**: the artefacts and the steps' params and results of a job that finished before the write journal's
  window (`JOURNAL_RETENTION_DAYS`, or the journal's oldest entry when the size cap has cut it shorter), has no entry in
  the journal, no uncertain step, is not resumable (`job_stops`, or `resumable` in its options), is not unreviewed on
  the Review page, and wrote nothing (no `write` or `upload` step, no `bridge.record` or `bridge.lmr`). Its row,
  summary and step rows stay; `payloads_pruned_at` says when.
- **Retag audit runs**: the pages of runs beyond the newest `RETAG_RUNS_KEPT` (3) per project, unless an open
  reconciliation or a batch in `proposed` or `running` names the run. The run's row stays; `pages_pruned_at` says when.
- Each prune's result (tables, rows deleted or emptied, bytes of data, space freed, what was kept and why) is kept in
  `database_upkeep` and shown on the **Database** card, with the last incremental vacuum and the largest tables
  (measured in a worker thread). `journal-prune` records its own result there too.
- **Space**: with incremental auto-vacuum (new databases; an existing one after `npm run db:vacuum`, runbook
  "Reclaiming the database's space"), the vacuum after each prune gives the freed pages back to the disk; without it,
  the vacuum says so and the pages are reused.

| Route (owner session)                          | Does                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /api/admin/maintenance/database`          | The Database card: file, pages, mode, largest tables, prunes, vacuum.   |
| `POST /api/admin/maintenance/database/measure` | Measures the largest tables again (worker thread). Answers 202 at once. |

## The off-site copy (v2 E1b)

The copy to Google Drive is **not** a maintenance job of the bridge: it runs in a separate service,
`lk-bridge-offsite.service`, so a long upload never shares the bridge's process, memory or event loop
([ADR 0043](adr/0043-google-drive-offsite-copy.md)). Its timer wakes it every quarter hour; what is due comes from the
schedule on the **Off-site copy** page (stored in the database):

| What   | Default                                                                       | Setting                                    |
| ------ | ----------------------------------------------------------------------------- | ------------------------------------------ |
| Copy   | daily at 04:45 London, and after each nightly full snapshot (`snapshot-full`) | `copyTime`                                 |
| Verify | monthly, on day 1 at 05:30 London                                             | `verifyEnabled`, `verifyDay`, `verifyTime` |
| Purge  | every copy: `deleted/<date>` older than 30 days                               | `deletedRetentionDays`                     |

A run is due when nothing of its kind has started since its latest scheduled time, so a time missed while the server was
off runs at the next wake. "Copy now" and "Verify now" leave a request file that `lk-bridge-offsite.path` turns into a run
within seconds. The nightly full snapshot (`snapshot-full`, above) asks for a copy when it completes. Runs are listed on
the Off-site copy page, not on this one.

## Owner commands

`src/maintenance/commands.ts`, on the owner command layer pattern of chunk 2b (`actor: 'owner'` first, audited, a
`policy` event each, not reachable from MCP): `enable`, `disable`, `setSchedule` (`null` restores the default),
`runNow`. Audit actions: `maintenance.enable`, `.disable`, `.set_schedule`, `.run_now`.

## Admin API (owner session, Origin and CSRF as everywhere)

| Route                                                | Does                                                                                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `GET /api/admin/maintenance`                         | The registry with status, schedule, last and next run; `schedulerEnabled`.                                              |
| `GET /api/admin/maintenance/:id`                     | One job and its recent runs.                                                                                            |
| `POST /api/admin/maintenance/:id/enable` / `disable` | Toggle. `409 NOT_IMPLEMENTED` for a placeholder; `409 PREREQUISITE_MISSING` for a job whose prerequisite is missing.    |
| `PUT /api/admin/maintenance/:id/schedule`            | `{ schedule: { kind: 'interval', everySeconds } \| { kind: 'daily', time: 'HH:MM' } \| null }`. `400 INVALID_SCHEDULE`. |
| `POST /api/admin/maintenance/:id/run`                | Starts a run and answers `202` at once. `409 ALREADY_RUNNING`.                                                          |

## Settings

| Variable                    | Default | Meaning                                                                                                                                       |
| --------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAINTENANCE_ENABLED`       | true    | `false`: the scheduler never runs anything by itself (the page and Run now still work). The proposal service then keeps its own expiry timer. |
| `MAINTENANCE_DEFER_SECONDS` | 15      | How soon a job that calls LegendKeeper looks again when P1 or P2 work is queued.                                                              |
| `MAINTENANCE_HISTORY_RUNS`  | 50      | Run records kept per job.                                                                                                                     |

`proposal-prune` reads its retention from the policy settings: `POLICY_PROPOSAL_RETENTION_DAYS` (default 90; 1 to
3,650), see [policy.md](policy.md#settings).

`ADMIN_BUDGET_SAMPLE_SECONDS` (chunk 5) is gone: edit the `budget-sampler` schedule on the page instead.

## Adding a job (later chunks)

Add a `MaintenanceJobDef` to `builtinJobs` (`src/maintenance/jobs.ts`), set `implemented: true`, give it a `run`, and say
whether it `writes` and `usesLk`. Reach LegendKeeper only through `ctx.run(op, params)`: it is P3 and governed. Never call
`lk` directly from a job. A job that runs for minutes sets `background: true`; a run may return `skipped: true` with its
reason. (The tree jobs reach LegendKeeper through the tree service, which reads through the engine at P3 too.)
