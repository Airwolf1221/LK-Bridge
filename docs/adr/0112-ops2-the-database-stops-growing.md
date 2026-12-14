# ADR 0112 — OPS2: the bridge database stops growing without limit

**Status** Proposed, 14 December 2026 (OPS2 of December; not the dashboard project management of November that the
runbook and CHANGELOG also call OPS2). Follows [ADR 0111](0111-ops1-operations-that-report-what-they-are-doing.md),
whose `db:sizes` gave the numbers, and keeps its principle: every prune reports what it removed. Amends
[ADR 0016](0016-maintenance-and-mappings-choices.md) (the maintenance registry gains `database-prune`) and the retag
store's retention of [ADR 0060](0060-v3-f3f-retag-audit-and-apply.md).

## Context

The owner ran `npm run db:sizes` on the 04:15 nightly copy of 13 December 2026. `bridge.db` was 2,135,375,872 bytes
(516,545 pages, 51 free), and its compressed copy grew 35% between 1 and 13 December. The largest items:

| Item                                                       | Size     | Rows    |
| ---------------------------------------------------------- | -------- | ------- |
| `budget_samples`                                           | 504.6 MB | 491,525 |
| `job_artifacts`                                            | 261.4 MB | 5,176   |
| `steps`                                                    | 256.7 MB | 77,206  |
| `write_journal`                                            | 229.4 MB | 26,732  |
| `retag_run_pages`                                          | 120.6 MB | 48,022  |
| `snapshot_pieces` (+ index `snapshot_pieces_name` 35.7 MB) | 82.5 MB  |         |
| `jobs`                                                     | 40.8 MB  |         |
| `proposal_ops`                                             | 35.5 MB  |         |
| `appraisal_fts_content`                                    | 32.4 MB  |         |

What kept growing, and why:

- **Budget samples.** The `budget-sampler` job stores one sample per project every 10 seconds (8,640 a day a
  project; two projects until P1 stopped sampling the sandbox on 5 December). `JobsRepo.pruneBudgetSamples` existed but
  nothing called it.
- **Finished jobs.** Every job's row, steps and artefacts were kept for ever. Many are reads: every maintenance run's
  stored result (`recordResult`), every `lk_api_paginate_all`, every oversized tool result.
- **Retag audit runs.** The retag store kept the newest 20 runs of each project in full (`KEEP_RUNS`), each with a
  verdict row per page (about 2,400 pages a run: 48,022 rows is 20 runs).
- **The file.** Deleting rows does not shrink a SQLite file: the pages go on its free list. The database had never
  used auto-vacuum.

## What reads what will be deleted

### Budget samples

- **The Budgets page** (`GET /api/admin/budgets` and `/budgets/all`, `src/admin/routes/budgets.ts`) reads samples
  between `since` and `until`, where `hours` is at most **48** (default 24). It is the only reader.
- **The governor** never reads them: its tiers are its own sliding-window counters, corrected by LegendKeeper's
  headers (PLAN §5.1). `bridge_budget` and the Overview read the live snapshot, not samples.
- So no hourly summary is needed: nothing charts a longer period. If a longer chart is ever wanted, a summary table
  comes with it.

### Steps and job artefacts

Found by a reader-by-reader survey of the code. "Pruned" below means the job's `job_artifacts` (and their items) are
deleted and its steps' `params`, `params_artifact_id`, `result_summary` and `result_artifact_id` are null.

| Reader                                                                                                                                                | Reads                                                     | When                                                               | On a pruned job                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `JobsRepo.stepParams` / `stepResult` (`src/jobs/repo.ts`)                                                                                             | params, results                                           | every reader below                                                 | `{}` and `null`: never a crash                                                                                                          |
| `engine.controls.retryStep` (Jobs page Retry, `bridge_job_*`)                                                                                         | every step's params, earlier steps' results               | a failed job, **any age**                                          | **refused** (`prunedWords`): it would re-run with empty params                                                                          |
| `engine.controls.resumeStopped`, `ResumeService.view/resume` (`src/resume`)                                                                           | params, verification results                              | a failed or cancelled job with `resumable` in its options, any age | **never pruned** (resumable); refused if it ever were                                                                                   |
| `ReviewService.record` → `jobTargets`, `revertible`, the Revert preview and plan (`src/review/service.ts`, `targets.ts`, `revert.ts`)                 | every step's params and results (created ids, ranks, LMR) | any direct write, any age (Revert stays possible after review)     | **never pruned**: the job wrote                                                                                                         |
| `ReviewService.laterLmr`                                                                                                                              | `bridge.lmr` steps across every later job                 | Revert of any job                                                  | **never pruned**: an LMR step counts as writing                                                                                         |
| `revertRegistryRecords` (`src/packs/nations/records.ts`), split `pagesMade` / `coreUpgrade` / `afterRevert`                                           | `bridge.record` and create steps                          | after Revert, any age                                              | **never pruned**: the job wrote                                                                                                         |
| Proposals `itemPlanOf`, "propose the rest" (`src/policy/proposals.ts`)                                                                                | `skippedItems`, create params                             | any executed or failed proposal                                    | **never pruned**: the job wrote                                                                                                         |
| Workstream report (`src/workstreams/report.ts`)                                                                                                       | `result_summary` of write jobs                            | a workstream's whole history                                       | **never pruned**: the job wrote                                                                                                         |
| `bridge_result_page` (`src/mcp/tools/bridge.ts`)                                                                                                      | an artefact by handle                                     | any handle                                                         | **pruned** (stored results and paginate_all never write): answers `RESULT_PRUNED`, naming the job and the date, to the job's own caller |
| Jobs page `GET /jobs/:id`, `GET /jobs/:id/artifacts/:artifactId` (`src/admin/routes/jobs.ts`)                                                         | step params, results, artefacts                           | any job                                                            | the job and its steps show; a note says the payloads were deleted and when; an artefact link answers `410 ARTIFACT_PRUNED`              |
| `bridge_job_status`                                                                                                                                   | `resultSummary`                                           | any job                                                            | the result is left out                                                                                                                  |
| `src/jobs/durations.ts`                                                                                                                               | step timings                                              | last 200 writes                                                    | unaffected (timings kept)                                                                                                               |
| `src/jobs/reconcile.ts` `sentParams`                                                                                                                  | params of a journalled step                               | journal entries only                                               | unreachable: a job in the journal is never pruned                                                                                       |
| runtime audit-fix status (`src/runtime.ts`)                                                                                                           | a failed step's params                                    | a fix's job                                                        | a lesser answer (`blockId` null); fix jobs write, so they are kept                                                                      |
| everything else (MCP tools reading their own job's results, chronology, lifecycle, snapshots and restores, images, automation, engine step execution) | own job's steps                                           | while the job runs or just after                                   | unaffected                                                                                                                              |

The finding that changed the design: **Revert, Review and the proposals read a write job's steps whatever the journal
holds.** Revert of a create deletes the page it made, by the id in the step's params; no pre-image is involved. So
"the journal's undo information has gone" does not make a write job's steps safe to delete.

### Retag runs

- The Tagging page lists the newest 20 runs (`runs`), and its holds and exceptions read the **latest** run's verdicts.
- A run is named by an apply batch (`retag_batches.run_id`), and by a reconciliation (`retag_runs.reconciliation_id`,
  `retag_reconciliation_pages.run_id`). A batch being proposed has its pending proposal; one running has its job.
- `planApply` and `correctionBatches` (`src/packs/retag/service.ts`), `arkona_retag_apply` with a `runId`, and the
  Tagging page's run view read a run's verdicts by id.
- The audits do not read retag runs (their tag findings come from the retag engine's context, not a stored run).

## Decisions

### 1. Budget samples: `BUDGET_SAMPLE_RETENTION_DAYS`, default 14

The nightly `database-prune` deletes samples older than the setting, in batches of 5,000 rows, each its own
transaction, yielding between them. The setting's minimum is **2 days** (the Budgets page's 48 hours). No hourly
summary (above).

### 2. Finished jobs: the payloads of jobs that wrote nothing, past the journal's window

- **Kept for ever**: each job's row, its `result` summary and options, and its step rows (operation, kind, status,
  error, attempts, request ids, timings): the Jobs page's history.
- **Deleted**: the artefacts (and their items) and the steps' params and results of a job that
  - finished (`succeeded`, `failed` or `cancelled`), and finished **before the write journal's window**:
    `JOURNAL_RETENTION_DAYS` ago, or, when the size cap has cut the journal shorter (it is at its cap, or the last
    journal prune removed entries by size), the journal's oldest entry, whichever is later;
  - has **no entry left in the journal**;
  - has **no uncertain step** (a person must still check it);
  - is **not resumable** (no `job_stops` row, and no `resumable` in its options: the survey found a resumable job need
    not have a `job_stops` row);
  - is **not on the Review page unreviewed** (a `direct_writes` row with no `reviewed_at`);
  - **wrote nothing**: no step of kind `write` or `upload`, no `bridge.record` and no `bridge.lmr` step (above).
- Each batch of up to 200 jobs is one transaction, and every condition is checked again inside it, so a job retried,
  resumed or journalled since the selection stays.
- `jobs.payloads_pruned_at` records when (migration `5780`); `JobView.payloadsPrunedAt` carries it.
- Retry and resume refuse a pruned job, saying why; `bridge_result_page` and the artefact route say the result was
  pruned, and when; the Jobs page shows a note.
- **What this leaves growing**: the steps of write jobs. Their payloads are what Revert works from; bounding them is a
  decision about how long Revert must stay possible (a revert window), which is the owner's, not a retention detail.
  The Database card shows `steps` among the largest tables so the owner can watch it.

### 3. Retag runs: `RETAG_RUNS_KEPT`, default 3

The nightly prune deletes the **pages** of a project's runs beyond its newest `RETAG_RUNS_KEPT` (at least 1, so the
latest is always kept). The run's **row stays** (policy, scope, source, counts), with `retag_runs.pages_pruned_at`;
the Tagging page lists it with "(pages deleted by retention)" and its view says so. Never pruned: a run named by a batch
in state `proposed` or `running` (an open proposal, or a job under way), or by an **open** reconciliation (its own run
or any of its pages' runs). A done, stopped or rejected batch no longer holds its run: its pages are in the batch row
and Revert reads the batch's job. `planApply`, `correctionBatches` and `arkona_retag_apply` refuse a pruned run with
`RUN_PAGES_PRUNED` ("audit again"), as they already refused a deleted one. The store's own trim of whole runs beyond 20
unreferenced ones is unchanged.

### 4. Reclaiming the space: incremental auto-vacuum

- **A new database** is made with `auto_vacuum = INCREMENTAL` (`openDatabase`, before the first table: SQLite takes
  the mode only then).
- **An existing database** needs one full VACUUM to switch: `npm run db:vacuum -- --db <file> [--dry-run]`
  (`src/db/vacuum.ts`), with the bridge stopped. It prints each of its five steps; checks that nothing else has the file
  open by switching it out of WAL mode (SQLite allows that only to the sole connection: a running bridge makes it stop
  before anything is changed); checks free disk of at least the file's size where the file is and where SQLite writes
  its temporary copy (`SQLITE_TMPDIR`, `TMPDIR`, `/var/tmp`, `/usr/tmp`, `/tmp`), twice that when they are one disk;
  runs the VACUUM in a worker thread with a line every 30 seconds; puts WAL back; and reports the time taken, the size
  before and after and the mode. A failed VACUUM is rolled back by SQLite. Runbook: "Reclaiming the database's space".
- **After each prune** an incremental vacuum gives the free pages back in steps of 2,048 pages, each followed by a
  passive checkpoint so the log does not balloon, then a truncating checkpoint. Without auto-vacuum it changes nothing
  and says how to switch it on. `database-prune` and `journal-prune` always vacuum after; `proposal-prune` when it
  removed something.

### 5. The write journal stays as it is

Its retention (`JOURNAL_RETENTION_DAYS`, 30) and cap (`JOURNAL_MAX_BYTES`, 2 GB) are unchanged. `journal-prune` now
reports the rows by age and by size, the undo information removed and the space freed, and vacuums after. The Database
card shows its entries, its size against its cap, its retention and its oldest entry, for the owner to decide.

### 6. Every prune reports what it removed (the OPS1 principle)

Each prune returns, and keeps in the new `database_upkeep` table (migration `5780`), its tables with the rows deleted
or emptied and the bytes of data, the space it put on the free list (pages × page size), the cutoff, and **why rows
that were otherwise eligible were kept, with counts** ("118 that wrote", "1 named by an open reconciliation"). The
job's run record holds the same as one paragraph.

### 7. The Database card

On the Maintenance page: the file's size and its log's, its pages and free pages, the auto-vacuum mode (amber "none"
with what to do); the largest tables and indexes (`db:sizes`' view, the last measurement, with **Measure now**); each
prune's last result and the last vacuum; the retention in force (the two new settings, the job window, the journal).
`dbstat` reads every page of the file, so the measurement runs in a **worker thread** on its own read-only connection
(`src/db/sizes-worker.ts`), after each nightly prune or on request; `GET /api/admin/maintenance/database` scans
nothing.

### 8. When it runs

`database-prune`: daily at 03:50 London, background, bridge-wide: after `journal-prune` (03:30) and `proposal-prune`
(03:45), so the job window sees the journal as pruned that night, and before the 04:15 nightly backup, which then
copies the smaller file. It is last in the registry so the other jobs keep their positions.

## Consequences

- Migration `5780` (two columns, one table, one partial index). Two settings, both in `src/config/registry.ts`
  (Settings page): `BUDGET_SAMPLE_RETENTION_DAYS` (Governor and budgets) and `RETAG_RUNS_KEPT` (Audits and
  automation), applying at the next start.
- **Measured on a fixture** shaped like the live database (a tenth of its rows at the live average row sizes; ages
  across the bridge's five weeks; 40% of jobs writing, which is an assumption): 161.4 MB before, 108.1 MB after the
  first prune and vacuum (33% smaller). Budget samples freed 32.0 MiB, job payloads 2.8 MiB (175 jobs; 118 kept
  because they wrote), retag pages 16.1 MiB; the vacuum gave 50.9 MiB back.
- **Estimated for the live database** from the 13 December figures: budget samples about 320 MB freed at once
  (samples older than 14 days, counting the two-project period until 5 December), and about 124 MB held from then on
  (one project, 14 days) instead of about 9 MB more a day; retag pages about 100 MB (17 of 20 runs, unless an open
  reconciliation holds some); job payloads small at first (only jobs that wrote nothing and finished before about 13
  November qualify), then everything of that kind older than 30 days. So roughly **2.1 GB → 1.65–1.7 GB** after the
  first night and the one VACUUM, with the budget samples and retag pages no longer growing. Write jobs' steps, the
  journal (capped), the snapshot pieces and the other tables are unchanged.
- No LegendKeeper request, no change to what any write does. Built and tested on fixtures and the mock LegendKeeper
  only; no live system was touched.
