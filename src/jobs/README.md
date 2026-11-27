# `src/jobs`: job engine, writers, locks, guards and the write journal

Everything that talks to LegendKeeper runs as a persisted step, through the governor (`src/lk`), with writer slots,
locks, data-loss guards and the write journal (PLAN §4, §6). Chunks 3 and 5 import from `src/jobs/index.ts` only. The
interface below is meant to stay stable; change it only with a note in `docs/CHANGELOG.md`. Design choices the plan
left open are recorded in [ADR 0010](../../docs/adr/0010-job-engine-verification-and-holds.md).

## Projects (v2 A1)

The engine serves every project the bridge serves (ADR 0023). It takes `projects` (a `ProjectsRuntime`: each project's
`LkClient`, whether it is known and served now, and its read-only flag) instead of one `lk`. **Every** call names its
project: `run(op, params, { project, … })`, `submit({ project, … })`, each control that names a job
(`cancel(projectId, jobId)`, …) and each query (`listJobs(projectId, filter)`, `getJob(projectId, id)`, …). Queries
also accept `ALL_PROJECTS` (`src/projects`), which must be passed explicitly. An unknown project is `UnknownProjectError`
(`UNKNOWN_PROJECT`); one not served now is `ProjectUnavailableError` (`PROJECT_UNAVAILABLE`), and its queued writes are
held (`waitReason.held: 'project_unavailable'`). Every row the engine writes (jobs, steps, artefacts, errors, budget
samples, journal entries) carries the project. Lock keys start with the project id (`{projectId}:doc:{id}`); the writer
pool is shared by every project, with turns across projects.

## Quick start

```ts
import { jobsSettingsFrom, loadConfig } from '../config/index.js';
import { runMigrations } from '../db/migrate.js';
import { openDatabase } from '../db/open.js';
import { createJobEngine } from '../jobs/index.js';
import { createProjectRegistry } from '../projects/index.js';

const config = loadConfig();
const db = openDatabase(config.server.dbPath);
runMigrations(db);
const projects = createProjectRegistry({ db, config }); // one governor per project; checks each key
await projects.verifyAll();
const engine = createJobEngine({ db, projects, settings: jobsSettingsFrom(config) });

const r = await engine.run(
  'getDocumentBlocks',
  { path: { resourceId, documentId } },
  { project: projects.defaultProject().id!, origin: { kind: 'mcp', client: 'claude', tool: 'lk_api_read' } },
);
// { status: 'succeeded', jobId: null, result, requestIds }
```

`createJobEngine` starts at once (pass `autoStart: false` to call `engine.start()` yourself). `start()` performs the
restart-resume; `await engine.stop()` is the clean shutdown (in-flight calls finish, unfinished jobs stay queued).

## Exported interface

| Export                                                                                                | What it is                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createJobEngine({ db, projects, settings, clock?, log?, policyGate?, proposalSink?, customSteps? })` | Builds the engine on a migrated database, an `LkClient` and `JobsSettings` (`jobsSettingsFrom(config)` in `src/config/jobs.ts`). `clock` defaults to the system clock (tests pass chunk 1's `FakeClock`, the same one the `LkClient` uses). `policyGate` / `proposalSink`: see _Principals and policy hooks_.                                                                                                     |
| `engine.run(op, params, opts)`                                                                        | One registry operation. `params` is the registry's caller-facing input `{ path?, query?, ifMatch?, body? }`; `opts` is `{ origin, priority? = 'P1', title?, signal?, allowUnsupportedLoss?, confirm? }`. Returns `RunResult` (below). Throws only `JobsError` subclasses.                                                                                                                                         |
| `engine.submit(req)`                                                                                  | **Async.** Queues a multi-step job and resolves with `{ jobId, status, eta }` at once (or `{ status: 'proposal_captured', proposalId }`). `req` is `{ kind: 'batch_ops', steps: [{ op, params, allowUnsupportedLoss?, confirm? }], onError?: 'stop' \| 'continue', priority? = 'P2', origin, title? }` or `{ kind: 'paginate_all', op, params?, maxItems?, maxPages?, priority?, origin, title? }`.               |
| `engine.wait(jobId, ms)`                                                                              | Bounded wait (at most 25 s, `maxWaitMs`) for the job to finish. Resolves with the `JobView` as it stands then (finished or not).                                                                                                                                                                                                                                                                                  |
| `engine.controls`                                                                                     | `pauseWrites(by?)`, `resumeWrites(by?)`, `drain()` (resolves when nothing runs), `undrain()`, `setWritersMax(1–8, by?)`, `setReadOnly(true \| false \| null, by?)`, `cancel(jobId)`, `pauseJob(jobId)`, `resumeJob(jobId)`, `retryStep(jobId, stepNo, { force? })`. Each returns the new `ControlsView` or `JobView`.                                                                                             |
| `engine.queries`                                                                                      | `listJobs(filter)` (status, origin kind, `principalId`, `profile`, kind, before), `getJob(id)` (with steps and artefacts), `readArtifact(id, { offset, limit })`, `listErrorGroups(filter)`, `listErrors(filter)` (both filter by `principalId`), `resolveErrorGroup(fingerprint)`, `journalLookup(filter)`, `listBudgetSamples(range)`, `runtimeSettings()`, and in-memory `writers()`, `locks()`, `controls()`. |
| `createJobQueries(db)`                                                                                | The database half of `engine.queries`, for code that has only the `db`.                                                                                                                                                                                                                                                                                                                                           |
| `engine.events.on(name, cb)`                                                                          | Typed events for the SSE stream; returns an unsubscribe function. `job` (`{ type: 'created' \| 'updated', job }`), `step` (`{ jobId, principalId, profile, step }`: a step reached a final state), `lock` (`acquired` / `waiting` / `released`), `writers` (`WritersView`), `error` (`ErrorRecordView`), `controls` (`ControlsView`).                                                                             |
| `engine.recordBudgetSample(projectId, snapshot?)`                                                     | Stores one budget sample of a project (defaults to its governor's snapshot). The `budget-sampler` maintenance job (chunk 6) calls it every 10 s.                                                                                                                                                                                                                                                                  |
| `engine.pruneJournal()`, `pruneJournal(db, retention)`                                                | Journal retention (default 30 days or 2 GB). The `journal-prune` maintenance job (chunk 6) calls it.                                                                                                                                                                                                                                                                                                              |
| `journalLookup(db, project, filter)`                                                                  | `{ jobId?, resourceId?, documentId?, targetId?, opId?, principalId?, profile?, since?, until?, limit?, includePreImage? }`, newest first. Backs `bridge_journal_lookup`.                                                                                                                                                                                                                                          |
| Guard helpers                                                                                         | `checkSubmitGuards(op, params, options, { readOnly, allowMemberAdmin })`, `cascadeRequested(params)`, `unsupportedBlockIds(tree)`, `unsupportedLoss(current, incoming)`, `assertNoUnsupportedLoss(...)`.                                                                                                                                                                                                          |
| Other helpers                                                                                         | `lockKeyFor(op, params)`, `matchesIntent(intended, actual, mode)`, `mintClientId()`, `isClientId()`, `OP_META` / `opMeta(op)` (per-operation verify, reader, journal and guard metadata), `LockManager`, `WriterPool`.                                                                                                                                                                                            |
| Typed errors (`JobsError` and subclasses)                                                             | See below.                                                                                                                                                                                                                                                                                                                                                                                                        |

### `RunResult`

```ts
| { status: 'succeeded'; jobId: string | null; result: unknown; requestIds: string[] } // jobId null for reads
| { status: 'queued' | 'waiting_budget'; jobId: string; eta: number | null;
    reason: 'estimate' | 'budget' | 'writes_paused' | 'read_only' }
| { status: 'proposal_captured'; proposalId: string } // the policy gate asked for approval; nothing was queued
```

- A single read runs inline and is not recorded as a job. A single write runs inline and is recorded as a one-step
  `single_op` job (UI and journal).
- When `lk.governor.estimate` predicts more than 20 s (`inlineMaxEstimateMs`), the call is queued instead and the
  agent polls or calls `engine.wait`. A write accepted while writes are paused comes back `queued` with `eta: null`.
- An inline write that meets a long budget wait comes back `waiting_budget`: the job resumes on its own; do not
  re-submit it. An inline read throws `BudgetExhaustedError { tier, retryAtMs }` instead.

### Typed errors

All have `code`, `message`, and `jobId` / `stepNo` when a job recorded the work; `toJSON()` is safe to show.

| Class                              | `code`                     | When                                                                                                                                          |
| ---------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `UnknownOperationError`            | `UNKNOWN_OPERATION`        | Not one of the 89 operations                                                                                                                  |
| `InvalidParamsError`               | `INVALID_PARAMS`           | Params fail the registry's schema (`issues[]` with paths); nothing is queued                                                                  |
| `PolicyDeniedError`                | `POLICY_DENIED`            | The policy gate denied it (or proposed it with no proposal sink); `opId`, `reason`, `principalId`, `stepIndex` for batches; nothing is queued |
| `ReadOnlyError`                    | `READ_ONLY`                | A write while read-only mode is on (refused before it is queued)                                                                              |
| `MemberAdminDisabledError`         | `MEMBER_ADMIN_DISABLED`    | `inviteMember`, `removeMember`, `revokeInvite` without `LK_ALLOW_MEMBER_ADMIN=true`                                                           |
| `CascadeConfirmationRequiredError` | `CASCADE_CONFIRM_REQUIRED` | `deleteResource` with `cascade=true` but no `confirm: "cascade"`                                                                              |
| `DrainingError`                    | `DRAINING`                 | A new job (or inline write) while draining                                                                                                    |
| `UnsupportedBlockLossError`        | `UNSUPPORTED_BLOCK_LOSS`   | A replace would delete `unsupported` blocks; `blockIds` lists them                                                                            |
| `VersionConflictError`             | `VERSION_CONFLICT`         | 412, or a caller version older than LK's; `sentVersion`, `currentVersion`. Never retried.                                                     |
| `UncertainOutcomeError`            | `UNCERTAIN_OUTCOME`        | A write may have applied and that cannot be established; the step is `uncertain`                                                              |
| `LkOperationError`                 | `LK_ERROR`                 | LK (or the governor) failed the call; `lk` is the `BridgeLkError` (`status`, `lkCode`, …)                                                     |
| `BudgetExhaustedError`             | `BUDGET_EXHAUSTED`         | Inline reads only: `tier`, `retryAtMs`                                                                                                        |
| `JobNotFoundError`                 | `JOB_NOT_FOUND`            | Controls and `wait` on an unknown job                                                                                                         |
| `InvalidControlError`              | `INVALID_CONTROL`          | E.g. retrying a step that has not failed                                                                                                      |
| `CancelledError`                   | `CANCELLED`                | An inline write whose job was cancelled before it ran                                                                                         |

### Chunk 3 additions

- `engine.submit({ kind: 'upload_image', contentType, contentLength, contentHash?, dataBase64, name, description?, folderId?, origin, priority? })`:
  three steps, `createImageUpload` (registry), `upload_image.put` (custom, not an LK call) and `createImageAsset`
  (registry). The upload key is bound into the last step just before it runs. The PUT step's handler comes from
  `customSteps` (`{ [UPLOAD_PUT_STEP]: handler }`, `src/jobs/custom-steps.ts`; the MCP tools supply it). A handler
  gets `{ jobId, stepNo, priority, lk, params, resultOf(stepNo), replaceParams(p) }`, must reach the network only through
  `ctx.lk` (the governor), and must be safe to run again. The job result carries the new `asset`.
- `engine.recordResult({ opId, params, value, origin, failure? })`: stores an already-produced value as a succeeded one-step
  `single_op` job with a `result` artefact (oversized MCP results; maintenance runs, chunk 6, with `failure` for a failed
  run); returns `{ jobId, artifactId, bytes }`.

## Write observers and internal reads (v2 A2)

- `engine.observeWrites({ beforeWrite?, afterWrite? })` (returns an unsubscribe function). For every write step a job
  runs (inline writes included): `beforeWrite(info)` is called synchronously before the step is sent (or re-verified
  after a restart), and `afterWrite(result)` after its final outcome, **awaited inside the job** before it moves on.
  `info` is `{ projectId, jobId, stepNo, opId, params (client ids minted), priority }`; `result` adds `outcome`
  (`succeeded` | `failed`), `uncertain`, `value` (LegendKeeper's response) and an abort `signal` (the engine stopping).
  An observer that throws is logged and never fails the job. The repository tree (`src/tree`) uses it to re-read what
  each write changed.
- `engine.internalRead(projectId, opId, params, { priority, jobId?, stepNo?, signal?, notFoundIsAnswer? })`: one governed
  READ for the bridge's own bookkeeping, through the project's governor. Not put to the policy gate (it is the system's
  own work, never an agent's), never queued as a job (a long budget wait throws `BudgetExhaustedError` with
  `retryAtMs`, for the caller to wait out), not recorded as a job; LegendKeeper errors go to the errors table (a 404
  does not, with `notFoundIsAnswer`). Throws only `JobsError` subclasses.

## Page writes (v2 C1)

[ADR 0031](../../docs/adr/0031-write-page.md). Step options that only bridge code sets (the tools never pass an agent's
input into them; `stepOptions` keeps them, proposals keep the first two):

- `verifyAfterWrite: true` (`replaceDocumentBlocks`): after a successful write, still inside the lock and the writer
  slot, the document is read again and compared with the blocks sent (`compareStoredBlocks`, src/jobs/verify-blocks.ts;
  the fields LegendKeeper may change are `VERIFY_IGNORED_FIELDS`). The step's value is then
  `{ document: { id, version }, verification: { status: 'verified' | 'mismatch' | 'not_checked', version?, differences?,
differenceCount?, reason?, journalId, ignored, apiDrift? }, replanned? }`; the job's result gets `verification` and
  `verified`; a mismatch is also an error row (`VERIFY_MISMATCH`, classification `conflict`). Never a retry. R4 A7-01: a
  field LegendKeeper stores that the write did not send and the vendored spec does not define there is not a difference
  (`apiDrift` names it; an `API_DRIFT` warning on the Errors page, once a day).
- `journalOperation`: recorded as the journal entry's `operation` (with `replannedInLock` added when it applies).
- `replan: { planner, input }`: when the read inside the lock shows a version other than the caller's `ifMatch`, the
  engine calls the planner registered under that name (`engine.registerPlanner(name, fn)`, or `planners` at creation;
  src/jobs/planners.ts) with the current document. It returns new params built on the current version (stored with the
  step before anything is sent), `unchanged` (nothing is sent; the step succeeds), or throws a `JobsError` (a
  conflict: nothing is sent). Without a registered planner the plain `VersionConflictError` stands.

`RunOptions.proposal` (`ProposalExtras`: `operation`, `summary`, `prefetched` reads) is handed to the proposal sink
when the gate turns the write into a proposal. `WriteJournal.entryIdForStep(jobId, stepNo)` gives a step's entry.

## Multi-step writes and the write guard (v2 C2a)

[ADR 0032](../../docs/adr/0032-set-facts-and-canon.md). All set by bridge code only (the tools never pass an agent's
input into them; proposals keep them and approval submits them as stored):

- **`BatchSubmit.holdLock: { resourceId }`**: the job takes `res:<id>` before its first step and holds it until it
  stops (finished, or parked for budget, held, paused or cancelled; taken again on resume). Every write step must take
  that same lock or none (`INVALID_PARAMS` at submit otherwise); steps with it do not take it again. The job shows
  `waiting_lock` (with `job: true`) while it waits.
- **`BatchSubmit.internal: true`** allows the bridge's own steps (src/jobs/internal-steps.ts), both reads, put to the
  policy gate as reads and covered by approval tokens like any step:
  - `bridge.expect` `{ body: { checks: [{ label, kind: 'propertyRows' | 'collection', resourceId, propertyId, rows |
collection, version? }] } }`: reads each property inside the lock (`listPropertyRows` / `getProperty`) and compares it
    with the planned state (src/jobs/sidebar-state.ts); a difference is `StateConflictError` (`VERSION_CONFLICT`) and the
    job stops. Held while writes are paused. Its value is `{ checked, versions: { [label]: version } }`.
  - `bridge.verify` `{ body: { targets: [{ kind: 'sidebar' | 'blocks' | 'resource', label, … }] } }`: reads each target
    back and compares it with the plan; never fails, never retries. Its value is `{ verification }` (a
    `WriteVerification` with `targets` and the job's `journalIds`); a mismatch is an error row (`VERIFY_MISMATCH`).
- **`BatchSubmit.forceProposal`** (v2 D1.1, ADR 0039; bridge code only): the batch becomes ONE proposal whatever the
  principal's scope (the dashboard's "Propose a fix"); the policy gate and the write guard still run, and a deny still
  denies. `lk_api_batch` never sets it.
- **Versions from the ETag** (v2 D1.1, ADR 0039): the governor captures a response's `ETag` (unquoted); for a write LegendKeeper
  versions (`versioned` in the registry, never `updateProperty`) a step keeps it beside its result as `etag`, and a step
  chained with `ifMatchFrom` takes the previous write's body `version`, else its `etag`, unless the project switched
  `useEtagVersions` off (`CreateJobEngineOptions.etagVersions`). Neither: the in-lock read, as before.
- **`BatchSubmit.proposal`**: as `RunOptions.proposal`, for a batch (now also `operations`, a list of high-level
  operations, each with its `page` and `pageParts`).
- Step options: **`ifMatchFrom: { step, key? }`** (the If-Match is bound from that step's result `version`, or
  `versions[key]`, just before the step runs and stored; with nothing to chain from, a step with `expectCurrent` reads
  in the lock instead, any other fails with nothing sent); **`expectCurrent: { state: 'rows' | 'collection', hash,
label? }`** (the in-lock read must show that state, or `StateConflictError` and nothing is sent; rows are compared by
  key and value in order, a collection whole); **`deferTreeReread`** (the observers re-read once at the job's end:
  `WriteObserver.flushDeferred`); **`journalPreImage`** (the entry's pre-image when the operation keeps none).
- The job's `result.verification` / `verified` gather every verify step's result (`bridge.verify` as well as C1's
  `verifyAfterWrite`), read whole from the result artefact when the summary was cut.
- **`engine.setWriteGuard(guard)`** (or `writeGuard` at creation; src/jobs/write-guard.ts): `entry(...)` is asked once
  per `run` / `submit` with every operation, after the gate let them through, and returns `allow`, `deny` (nothing is
  queued) or `propose_canonical` (the request becomes a proposal with `ProposalMeta.canonical`, whatever the gate said;
  `RunResult` `proposal_captured` then carries `canonical`); `inLock(...)` is asked before each write step is sent, inside
  its lock, with the read made there, and throws to refuse (`CanonicalApprovalRequiredError`,
  `CANONICAL_APPROVAL_REQUIRED`). A guard that throws at entry counts as a deny. `JobOrigin.canonicalApprovedBy` is set
  only by the proposal service with a canonical approval token (the gate refuses it otherwise).

## Model

**Job** (`jobs`): `kind` (`single_op`, `batch_ops`, `paginate_all`; `upload_image`, chunk 3), `title`,
`origin` (`{ kind: 'mcp' | 'ui' | 'system' | 'maintenance' | 'test', client?, tool?, detail?, principal?, approvedBy? }`),
`principalId`, `profile` and `approvedBy` (copied into columns for filtering), `priority` P0–P3,
`status` (`queued`, `running`, `waiting_budget`, `waiting_lock`, `paused`, `succeeded`, `failed`, `cancelled`),
progress, `resumeAt`, `waitReason`, `uncertain`, `lastError`, `result`, timestamps.

**Step** (`steps`): op id, params (inline, or a `params` artefact above 64 KB) and their SHA-256, options, the
idempotency key `lkb.{jobId}.{stepNo}.{attempt0}` (POST only; reused on every retry and resume), client ids, the
`If-Match` sent, `status` (`pending`, `running`, `succeeded`, `failed`, `uncertain`, `cancelled`), attempts, request
ids, the result summary (whole results above 4 KB go to a `result` artefact), the error, and the first-send time.

**Artefacts** (`job_artifacts`, `job_artifact_items`): `params`, `result`, and `items` (the pageable list a
`paginate_all` job builds; capped by `settings.paginate`, with `truncated` and a reason when a cap is hit).

## Principals and policy hooks

The engine only defines the hooks. The real gate and sink are in `src/policy` (chunk 2b, [docs/policy.md](../../docs/policy.md));
wire them with `createPolicy(...)` and `policy.attach(engine)`.

- **Principal.** `origin.principal` is `{ principalId, profile, label }`: who the work is done for and the policy
  profile it acts under. Omitted, it is `SYSTEM_PRINCIPAL` (`{ principalId: 'system', profile: 'system', label:
'System' }`), the default for internal and UI-initiated work. `principal_id` and `profile` are stored on jobs, errors
  and journal rows, appear in `JobView`, `ErrorRecordView`, `JournalEntry`, the `step` event and writer slots, and
  filter `listJobs`, `listErrors`, `listErrorGroups` and `journalLookup`.
- **`origin.approvedBy`** (optional): who approved the work (when it runs from an approved proposal). Stored on the job
  and on its journal entries.
- **`PolicyGate`** (`policyGate` option; default `ALLOW_ALL_GATE`): `authorize(principal, opMeta, params, ctx)`
  returns (or resolves to) `{ decision: 'allow' }`, `{ decision: 'deny', reason }` or `{ decision: 'propose' }`.
  `opMeta` is `PolicyOpMeta` (operation id, kind, method, tag, risk, concurrency, versioned, paged and the step
  options); `ctx` is `{ origin, jobKind, stepIndex? }`. The engine calls it at entry of `run` and `submit` for EVERY
  operation, reads included, after params are validated and before any other guard, so nothing is queued or sent
  first. A gate that throws counts as a deny (fail closed).
- **Batches**: every step is evaluated up front. Any deny denies the whole batch (`stepIndex` says which step); else any
  propose turns the whole batch into one proposal.
- **Deny**: `PolicyDeniedError` is thrown and recorded in the errors table with classification `policy` (and the
  principal); nothing is queued.
- **Propose**: the engine calls the `ProposalSink` (`proposalSink` option): `capture(principal, ops, meta)` with
  `ops` = `[{ op, params, allowUnsupportedLoss?, confirm? }]` and `meta` = `{ kind, title, origin, priority, onError?,
paginate? }`, and returns `{ status: 'proposal_captured', proposalId }`. Client ids are not minted for a proposal; they
  are minted when the approved work is submitted. The default sink, `DENY_PROPOSALS_SINK`, treats propose as deny.
- A sink may return `summary` with the proposal id; it is passed through in `ProposalCaptured`. A sink that refuses
  with a `JobsError` (a guard, invalid params, a failed read) keeps that error; other failures become `BRIDGE_ERROR`.
- **`origin.approval`** (opaque): proof of the owner's approval, minted only by `src/policy`. The engine never reads
  it; it reaches the gate in `ctx.origin` and is stored with the job's origin (it serialises to `{ proposalId }`).
  The real gate refuses `approvedBy` without a valid approval, so approved work runs only through the owner's
  approval of a proposal.
- Events `policy` (owner commands and policy changes) and `proposal` (captured, state changes) are emitted on
  `engine.events` by `src/policy` once attached.

## How a step runs

1. **Entry**: params are validated against the registry schema, then the policy gate decides (above), then the guards
   (`checkSubmitGuards`): read-only, member admin (registry `risk: admin`), cascade confirmation.
2. **Client ids** are minted (or a caller's well-formed id kept) and persisted with the step before it is ever sent.
3. **Lock, then writer slot** (writes only). See _Locks_.
4. **One read** (when needed) gives the `If-Match` version, the unsupported-block guard's current tree and the journal
   pre-image together. A caller-supplied version is used as `If-Match`; if the read already shows a newer one, the
   write is refused with `VersionConflictError` without sending.
5. **Journal** entry (pre-image) is written, then the step is marked `running` (with its first-send time), then the
   request is sent through `lk.call` → `governor.execute` with `jobId` (fair round-robin), the idempotency key and
   `verify` hooks for 412 / `DUPLICATE_ID` / `NOT_FOUND` after an ambiguous retry.
6. **Outcome**: success; a typed failure (recorded in `errors`); or `BudgetWaitError`, which parks the job in
   `waiting_budget` until `retryAtMs` (persisted, resumed by a timer, also after a restart).

**Restart-resume.** On start, jobs left `running` or `waiting_lock` are re-queued. A step left `running` (or one that
failed in a way that may have applied) is verified before anything is re-sent, per its family in `OP_META`: creates
with a client id GET by that id; deletes check the entity is gone; updates re-read and compare with the intent (an
unchanged version proves a versioned write did not apply, and a re-send reuses the original `If-Match`); POSTs with no
other evidence are re-sent with their original key within 23 hours, and otherwise marked `uncertain`.

**`createManyResources`** is not atomic (LK's SDK guide): if it fails part-way, the items created before the failure
remain, and a retry gets `409 DUPLICATE_ID` for them. After any ambiguous outcome (a crash while it was in flight, a
failure after it may have reached LK, or `DUPLICATE_ID`), the engine GETs EVERY minted id (at most 100 reads, each
through the governor). All present: the step succeeded. None present: it is sent again. Some present: the step is
marked succeeded with `{ partial: true, missing, continuedInStep }`, and a new `createManyResources` step with only the
missing items, under their same ids and a fresh key, is inserted directly after it so it runs next (later steps move
up one place if none of them has been sent yet; otherwise it is appended). An inline `run` returns every created
resource. The step is `uncertain` only if the verification itself cannot complete.

## Locks

In-process mutexes with FIFO wait queues (`LockManager`). Keys:

| Key                            | Taken by                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `{projectId}:doc:{documentId}` | registry `concurrency: document` (blocks, rows, infoboxes, boards, lanes, events, features, document content)       |
| `res:{resourceId}`             | registry `concurrency: resource` (update, move, delete, restore, save-as-template, properties, tags, new documents) |
| `res:{parentId}`               | `createResource`, `createResourceFromTemplate`, `createManyResources` (the parent; `res:@root` at the root)         |
| `cal:{id}`, `asset:{id}`       | calendar and asset updates and deletes                                                                              |

Since v2 A1 every key is prefixed with the project id (shown above for `doc:` only), so two projects never contend for
a lock.

**Ordering rules** (why deadlock is impossible): a step holds at most one lock, only for its own duration; it takes the
lock _before_ its writer slot, and a slot holder never waits for a lock; waiters are served in arrival order. While a
step waits for a lock its job shows `waiting_lock`.

## Writers

`WriterPool`: `WRITERS_MAX` slots (default 2, 1–8, changed live with `controls.setWritersMax`, persisted in
`runtime_settings`), shared by every project. When a slot frees, projects with waiting writes take turns (round-robin);
within a project, writes keep their order. Only write steps take a slot; reads never do. `queries.writers()` shows each slot (idle, or busy
with job, step, op, lock key, resource and document) and the wait queue.

## Controls

- **Pause all writes** (persisted): in-flight steps finish; no write step starts; reads continue. Held jobs show
  `waitReason.held`.
- **Drain** (in memory): running jobs finish; no new job is accepted or started. Resolves when nothing runs.
- **Read-only override** (persisted; `null` falls back to `LK_READ_ONLY`): new writes are refused; queued ones are held.
- **Cancel**: the in-flight step completes, then the job stops; remaining steps are `cancelled`.
- **Pause / resume a job**: pauses after the in-flight step.
- **Retry a failed step**: a definite failure is re-run with a new key (`attempt0 + 1`); one that may have applied keeps
  its key and is verified again; `force: true` re-runs it as new work.

## Errors

Every failed call is recorded (`errors`): time, op, job and step, HTTP status, LK code, message, `errors[]` (and the
first path), `requestId`, retryable flag and the governor's classification. Step refusals that are not LK errors
(unsupported-block loss, early version conflicts, uncertainty) are recorded too. A 404 from a verify read is an answer
("it is gone"), not an error. Groups: fingerprint `op|code|path`, with count, first and last seen, and `resolved` (true
when every occurrence is resolved; a new occurrence reopens the group).

## Write journal

**Every write** gets an entry before it is sent (chunk 8): operation, target (for a create, the new entity: its client
id, or the id LK returns), resource and document, principal, profile, approver, job and step, time, the write's params
(capped at 16 KB; upload keys and signed-URL material are replaced by `[redacted]`), the version and an outcome
(`pending`, then `applied`, `not_applied` or `unknown`). A `createManyResources` lists every created id in
`write_journal_targets`, so a lookup by any of them finds it.

Destructive writes (and `updateResource`, `moveResource`, `updateDocument`, `updateProperty`) also keep a pre-image: the
blocks JSON for document and block replaces and block deletes, the board for board replaces and shape deletes, the
resource / document / property metadata for updates and moves, rows and infobox properties before their deletes, the
calendar before calendar writes, and only the ids for other deletes and member removals. Every other write keeps none.

`journalLookup` pages newest first by id (`before` cursor; `since` becomes an id bound), with filters on job, resource,
document, target, operation, principal, profile, outcome and `withPreImage`; each filter has a `(column, id)` index
(migration `0201`). View-only in v1.

## Testing

`test/jobs/` (SQLite in a temp file, chunk 1's `FakeClock` and mock LK with a stateful model plugged in through
`MockLk({ respond })`):

- `crash-resume.test.ts`: the process dies right after LK committed each kind of write (client-id creates, deletes,
  versioned replaces, key-only POSTs, PATCHes); a new engine on the same file finishes with no duplicates. Also the
  23-hour window, an outside edit after the crash, the in-call 412 and `DUPLICATE_ID` verify hooks, and retry.
- `guards.test.ts`: unsupported-block guard (nested, `replaceBlock`, `allowUnsupportedLoss`, journal pre-image),
  cascade, member admin, read-only (with the persisted override), journal capture and pruning.
- `concurrency.test.ts`: same-document writers serialised, different documents in parallel, slot limits, live
  `WRITERS_MAX`, fair locks.
- `batch-recovery.test.ts`: a batch half-created at a crash (every id verified, only the missing items re-sent, in
  order), a batch failing part-way inline, a fully applied batch, and verification that cannot complete.
- `policy.test.ts`: the default gate, principals on jobs, errors and journal rows (filters, events, `approvedBy`),
  deny (single, batch, throwing gate), propose (single and batch) and the default sink.
- `controls.test.ts`, `budget.test.ts`, `jobs.test.ts`, `inline.test.ts`: controls, budget parking across restarts,
  the >20 s queued path, job kinds, artefacts, events, errors, and metadata for all 89 operations.
