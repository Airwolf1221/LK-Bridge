# ADR 0081: v3 F12: agents write directly at scope `write`; the Review page is the safety net; deletes are recoverable; the step-up only for credentials

- Status: **Proposed** (v3 F12, 26 November 2026). Built and tested against the mock LegendKeeper only; nothing in this
  session touched a live system (no LegendKeeper, no bridge connector, no dashboard, no sandbox run). The sandbox check
  (`f12-direct`) is opt-in and the owner runs it. Where the brief was silent the choice is marked **chosen**.
- Why (the owner, 26 November 2026): at scope `write` an agent's canon and lifecycle changes, its deletes and anything
  a rail caught still became proposals, so a connection the owner had trusted to write spent most of a session waiting
  for approvals the owner gave without reading. The Review page (ADR 0055) already shows every direct write with Revert;
  F12 makes it the safety net and makes the writes it cannot yet undo undoable.
- Amends: [ADR 0041](0041-image-pipeline.md) (an agent's asset delete is direct, its bytes kept for Revert),
  [ADR 0055](0055-write-scope-review-revert-rails.md) (decisions C and D withdrawn: no rails, no per-tool "always
  propose"; decisions A and B extended), [ADR 0062](0062-dashboard-sessions-and-step-up.md) (the step-up only for
  credential changes; its window a setting), [ADR 0068](0068-v3-f5b-automatic-actions-for-audits.md) (unchanged in
  effect: automation codes at Propose still propose; the owner's "Apply fix" is one confirmed action).
- Migration `4900_f12_direct_writes.sql`: drops `agent_profiles.write_rails`; rebuilds `snapshot_restores` (a `job_id`,
  the state `running`, a `follow_up_job_id`); adds `consistency_picks.job_id`; creates `delete_copies`. Pack seed
  `arkona-2026-11-28-f12` (supersedes F5b.1's `arkona-2026-11-28-f5b1` and `arkona-2026-11-27-f6c`; it drops `settings.alwaysPropose` and `settings.tools`).

## Rulings (the brief)

1. A proposal is made only by a connection at scope `propose`, or by the owner's own automation for a code at Propose.
   Nothing else proposes.
2. A refusal of an invalid change stays a refusal: F12 removes proposals, not checks.
3. Agent proposals already open are left as they are; the owner decides them as before.

## D1: direct writes at scope `write`

- **The guards** (`src/facts/canonical.ts`, `src/lifecycle/guard.ts`) answer `allow` or `refuse` for an agent at
  scope `write`, never `propose`. The engine marks such a request `direct` (`directWrite` in
  `src/jobs/write-guard.ts`: the gate allowed it, no approval rides on it, and it is an agent's, or the owner's confirmed
  action); `combineGuards` turns any other verdict on a direct request into a denial, so a guard that still says
  `propose` is a bridge fault, reported, never a silent proposal. Inside the lock the guards accept canon on a direct
  job as they accepted an approved one (`canonAccepted`).
- **The rails are gone** (ADR 0055 decision C): `src/policy/rails.ts`, `list-drops.ts`, `text-removal.ts`, the
  per-profile `write_rails` column, the Clients page's rails card, `PUT /clients/profiles/:id/rails`, the gate's
  `rails`, the resume service's rail check, their docs and tests. What a rail guarded (a large text removal, a list
  shortened, a delete) is now on the Review page with Revert, and a delete is copied first (D3).
- **The pack's per-tool "always propose" switches are gone** (ADR 0055 decision D): `settings.alwaysPropose` and
  `settings.tools` are ignored when read and dropped by the seed upgrade; the Packs page loses the switches and
  `PUT /packs/:id/tools` is removed. `arkona_retag_apply`, the split, the rename, the appraisal fixes, the identity
  reconcile and the narrative tools follow their connection's scope.
- **The owner's dashboard actions are one confirmed action.** Where the dashboard used to make a proposal for the owner
  to approve next (a snapshot restore, an image restore and its "finish", an audit's "Apply fix", a chronology fix, an
  appraisal fix, a consistency pick, a tagging fix), it now asks in a confirmation dialog and runs the job at once. The
  job's origin carries `ownerConfirmed: true`, set only by bridge code on a `ui` origin as the system principal
  (`ownerConfirmedOrigin` in `src/admin/routes/util.ts`); on any other origin the engine refuses it (`POLICY_DENIED`).
  The restore routes require `confirm: true` unless the call is a dry run.
- **Kept as proposals:** a `propose`-scope connection's writes; an automation code at Propose; and, **chosen**, three
  narrow cases listed under [Deferred](#deferred).
- `bridge_proposal_status` and `bridge_proposals_mine` stay; their descriptions say a proposal comes from a
  `propose`-scope connection or the owner's automation.

## D2: Review is the safety net

- **Coverage, enforced by test** (`test/review/f12-coverage.test.ts`): every write operation of the registry is in
  exactly one of two tables in `src/review/write-kinds.ts`: `REVERT_PATHS` (how Revert undoes it, in words) or
  `AGENT_REFUSED` (refused for agents, with why: member administration, which the owner does in the LegendKeeper app).
  A new LegendKeeper operation fails the test until it is classified, so nothing is ever written directly with no way
  back. The policy gate refuses every `AGENT_REFUSED` operation for an agent at scope `write`.
- **The generic undo** (`src/review/entity-undo.ts`): Revert gains an `entity` target, a table of entity kinds (read,
  create, update, delete, restore) for the writes the specialised targets did not cover (map features, timeline events
  and lanes, properties, board shapes, documents, assets), with follow-ups for what a job cannot do inside its lock
  (`recreate_pages`, `restore_document`, `reupload_asset`, run after the revert job succeeds and recorded in
  `job_reverts.targets.followUpsDone`). Pre-images are now kept for `updateBlock`, `updateBlockRow`,
  `updateBlockPropertyRow`, `updatePropertyRow` and `updateBoardShapes`.
- **Deletions the specialised targets hold:** a chronology change that deleted a table row or a timeline event is put
  back from the journal's pre-images (a row where it stood, an event made again under a new id), as a delete paired with
  a creation always was; a block deleted through the low-level tools keeps the document's blocks as they were (one read
  before the delete), so Revert puts the page text back block by block, where the block stood.
- **Order:** the pages a job made are deleted again last, children first, after everything else of the job has gone
  back (a page the job moved under a page it made is moved back first, and is not counted as a stranger under it).
- **Card fixes:** a created page's sidebar rows collapse into one line; Revert is hidden when there is nothing to
  revert (`revertible: false`; a write on a page the same job created says which change covers it, `coveredBy`); Revert
  of a create deletes the Working pages it made that nobody has touched since.
- **Grouping:** the Review page groups items by workstream and connection (Claude or ChatGPT, from the connection's
  client), with "Mark reviewed (n)" for the whole group.
- **Revert of canon and lifecycle:** the revert job is the owner's confirmed action, and carries a lifecycle marker built
  from the original job's marker and the names before (`lifecycleBack`), so the lifecycle guard accepts the way back.

## D3: recoverable deletes

- **A copy before every agent delete** (`src/snapshots/delete-copy.ts`, the `DeleteCopier` hook in
  `src/jobs/step-exec.ts`): before `deleteResource` or `deleteDocument` runs for an agent's job (or a Revert's), the page
  and, for a cascade, its whole subtree (listed breadth-first, at most `DELETE_COPY_MAX_PAGES` = 1,000) are captured into
  a change snapshot at P1 (`SnapshotService.captureNodes`), recorded in `delete_copies` with the journal step. If the
  copy cannot be taken, the delete is refused with the reason (`DELETE_COPY_FAILED`); nothing is deleted uncopied.
- **What it costs (P1, in the job's name):** every page is read live (**chosen** over trusting the last snapshot, which
  may be a day old; the last snapshot still holds the pages as a second copy): per page one `getResource`, its sidebar
  (`listProperties`) and one read per document; a cascade adds one `listResources` per page with children; a document's
  delete reads only the page and that document. On the mock a page with one child took 5 reads, and one map's delete
  went from 4 to 7 reads; the sandbox reports what it measured (`delete_copies.reads`).
- **Revert of a page delete:** LegendKeeper's own restore first (`restoreResource`, which brings the subtree back with
  its ids); if LegendKeeper no longer holds it, the pages are made again from the copy, parents first, by the snapshot
  restore's `recreate`. The result says the ids changed, maps each old id to its new one, and lists the pages that linked
  to the old ids (the link index) for the owner to relink.
- **Revert of an asset delete:** the bytes kept before the delete (the image store's kept references) are uploaded again
  as a new asset in the same folder under the same name (the image restore's own path, given the name and folder it had;
  a folder the asset tree has not read yet is read live once). Pages that showed the old URL and have not changed since
  are relinked; the rest are listed.
- **Retention:** `DELETE_COPY_RETENTION_DAYS` (default 90, 1 to 3,650): the snapshot pruner keeps a delete's copy that
  long, then forgets it.

## D4: guidance

- The MCP instructions' rule 3 is now: "Write directly at your connection's scope. Canon and lifecycle changes
  (promote_page, archive_page, CANON, deleting pages) are direct too, and every change is on the owner's Review page with
  Revert: make them only when the owner has asked for them in this conversation, and say what you changed."
- One line for scope `propose`: every write becomes a proposal; follow it with `bridge_proposal_status` and never
  resubmit.
- Every "always a proposal" sentence is gone from the tool descriptions and `docs/bridge-guide.md`; "How to decide"
  stays within its cap (the guides test).
- The governance pages are not changed by the bridge. The passages for the owner's reviewer are listed in
  [Governance passages](#governance-passages-for-the-reviewer).

## D5: the step-up only for credentials

- Sign-in is unchanged. The fresh code (`requireReauth`, 403 `REAUTH_REQUIRED`) is asked only for: the password change;
  authenticator set-up, reset and removal; viewing or regenerating recovery codes; connections (creating a profile,
  changing a profile's or the default scope in either direction, moving, revoking or removing a connection), MCP tokens
  (OAuth clients have no admin routes; MCP tokens are the PATs); adding, checking, replacing or removing a project's API
  key; the off-site credentials (client, connect, disconnect, keys). The consent page's step-up is unchanged.
- Everything else stopped asking: approvals, resumes and retries, Revert, budgets, settings, maintenance, project
  settings, packs, tagging, automation and the owner's decision pages. CSRF, Origin and the session check are unchanged.
- **`AUTH_STEP_UP_WINDOW_SECONDS`**, default 43,200 (12 hours), 300 to 604,800, replaces the hard-coded
  `REAUTH_WINDOW_SECONDS`; the dialog and the Account page say "within the last 12 hours" from the setting.
- **Route inventory** (`test/auth/stepup-routes.ts`, `test/auth/stepup-inventory.test.ts`): every `requireReauth` call
  in `src` is found statically and mapped to its route; the set must equal the named list, and each listed route answers
  403 to a session that has not stepped up.
- **Chosen:** creating a profile asks whether or not a scope is given; lowering a scope asks; removing a project asks
  (it deletes the stored key); "Make default", the low-level-tools switch and the clean-up day settings do not ask.

## Settings

- **Removed:** the per-profile rails (stored in `agent_profiles.write_rails`, set on the Clients page; never an
  environment setting) and the pack's `alwaysPropose` and `tools` (pack data, dropped by the seed upgrade);
  `REAUTH_WINDOW_SECONDS` (a constant, not a setting) replaced by the setting below.
- **Added** (`src/config/registry.ts`, `.env.example`, `deploy/env.template`, docs): `DELETE_COPY_RETENTION_DAYS`
  (90) and `AUTH_STEP_UP_WINDOW_SECONDS` (43,200).

## Governance passages for the reviewer

The bridge does not edit governance. These passages describe the old flow; the suggested wording is for the owner's
reviewer, who changes the pages and then re-approves the pack (the pack's pinned sections are read at each check, so an
edit there is drift until it is approved).

1. **Controlled Native Tagging Standard, "Bridge and Audit Interface"** (pinned via ADR 0060): "Its intended workflows
   are dry-run preview, read-only policy audit, separately approved guarded apply, and resumable reconciliation…".
   Suggested: "Its intended workflows are dry-run preview, read-only policy audit, guarded apply (a direct write at the
   connection's scope, shown on the owner's Review page with Revert, or a proposal from a `propose`-scope connection or
   the owner's automation at Propose), and resumable reconciliation…".
2. **Source Formatting, the lifecycle text** (where it says promotion, archiving or a change of Continuity Type is a
   proposal the owner accepts). Suggested: "Promotion, archiving and Continuity Type changes are made only when the
   owner asks for them; a Bridge connection at write scope makes them directly and each is on the owner's Review page
   with Revert; at propose scope they are proposals."
3. **Repository Automation, "Default Boundary"** ("A separately approved narrow automation action must identify exact
   scope…"): unchanged in effect (automation is still switched on code by code). If it says an agent's write is a
   proposal, suggested: "An agent's write at write scope is direct and reviewable; automation remains separately
   approved, code by code."
4. **Anything quoting "always a proposal"** for canon, lifecycle or deletes (the reviewer's search on the governance
   root): replace with "made only when the owner asks; on the Review page with Revert".

## Deferred

- **A document LegendKeeper has purged** is not recreated by Revert: the result names the copy's snapshot for a restore
  from the Snapshots page.
- **The lifecycle record** (the bridge's own lifecycle history) is not reset by Revert; the page is. (Done by
  [amendment 4](#amendment-4-28-november-2026-the-r4-review-item-b16-two-deferred-items-done).)
- **The CLI's `migrate-staging`** keeps making a proposal (the owner's own tool, run by hand). (Done by
  [amendment 4](#amendment-4-28-november-2026-the-r4-review-item-b16-two-deferred-items-done).)
- **Re-proposing a proposal's left-out items** keeps its proposal (it is the owner's proposal page).
- **The pre-image's cost** (done by [amendment 3](#amendment-3-28-november-2026-the-r4-review-item-b14-the-pre-images-cost-carried)):
  a sidebar row update after the first now reads its rows for its pre-image (inside the lock).
  The Last Major Revision row write reads the rows its `bridge.lmr` step has just read (it could take that read as its
  pre-image); and the split's preview estimate does not count the pre-image reads yet (a split of 89 writes: 175
  estimated, 209 made). Measured on the mock: the compact character package 20 → 35 reads, the developed one 57 → 88,
  a rename of a character 185 → 194 requests, a split's phase 1 248 → 298. The writes are unchanged.
- (Both items deferred here at first, the link-only chronology change and the dry runs' approval flag, were done by
  [amendment 1](#amendment-1-the-owners-decisions-of-27-november-2026).)

## Tests

- Unit: the gate and guards (direct, refused, a propose verdict on a direct request denied), automation Propose and
  Apply, the pack upgrade (`test/packs/f12-packs.test.ts`), delete copies with the refusal, Revert coverage, the route
  inventory and the window setting.
- Contract (`test/review/f12-direct.test.ts`, at scope `write` through the MCP transport and Revert): promote then
  revert; CANON off then revert; a page with two children deleted then reverted (copy of all three, all three back); an
  asset deleted then reverted (a new asset in the same folder under the same name, the page relinked); the owner's
  restore as one confirmed action; `ownerConfirmed` refused off the dashboard.
- Sandbox `f12-direct` (`test/sandbox/f12-direct.ts`, D0 to D5, `ensureSandboxGovernance`, a `propose`-scope principal
  kept for the proposal path) and its mock dry run (`test/sandbox-mock/f12-direct.test.ts`). The `write-scope` sandbox
  check now expects direct writes and checks the delete's copy.

## Amendment 1: the owner's decisions of 27 November 2026

- Status: **Proposed** (F12 follow-up, 27 November 2026). Built and tested against the mock only.

1. **A rename whose lifecycle prefix would disagree with Status is refused**, at every scope (never direct, never a
   proposal), in the lifecycle guard at entry and again inside the lock (`renameAgainstStatus` in
   `src/lifecycle/guard.ts`). Taking `[BSRC]` off a page whose Status is Authoritative names `archive_page or
move_to_working`; putting `[BSRC]` on a page whose Status is not Authoritative names `promote_page`: the tools that
   set prefix, Status and tags together. A rename that keeps `[BSRC]`, or brings it back into step with Status, is
   unchanged (direct at `write`). Renames into or out of `[BWRK]` and `[BARC]` were refused already; the high-level
   `update_resource` never changes a prefix at all (`PREFIX_CHANGE`). The inside-the-lock check reads the sidebar once,
   only for a rename into or out of `[BSRC]`.
2. **A look-alike of an allowed lifecycle value is an invalid value**, refused at every scope and by every route, the
   allowed values listed: Status (Authoritative, Working, Archived) and Continuity Type (CANON, AU, the non-current
   value), the two lifecycle fields with closed values. Look-alikes are Unicode's own (UTS #39, Unicode Security
   Mechanisms, confusable detection: equal skeletons), from `confusables.txt` vendored unchanged at
   `spec/unicode/confusables.txt` (Unicode 18.0.0) and generated into `src/text/confusables.generated.ts` by
   `npm run gen:confusables` (`-- --check` in `npm run ci`; a test keeps the two in step); invisible characters
   (default-ignorable code points) count as a disguise; case alone does not. The refusal is undeclarable: no lifecycle
   marker carries one through. The canonical guard's older look-alike handling (RV2-3) still judges protected values;
   the lifecycle guard's refusal comes first. **Chosen:** the existing hand list used to fold keys and values
   (`src/facts/rules.ts`) is left as it is: it reads a disguised key or value as what it looks like, which this refusal
   now backs with Unicode's list for the values that matter.
3. **A chronology change that only records a link** (`sync_timeline_event` with `event_id` on an event that already
   agrees; no LegendKeeper write) is direct at scope `write`, on the owner's Review page (a completed chronology record
   with a link now lists a job there, `src/review/store.ts`), and its Revert takes the link off while it still pairs that
   row with that event (`linkOnly`, `src/review/revert-chronology.ts`: the record's own steps, no LegendKeeper write).
   At scope `propose` it is a proposal (the tool asks for one: the job holds only the bridge's own steps, which the gate
   never turns into one); from automation at Propose, a proposal as before. A link that replaced another is not
   revertible (the earlier link is not recorded), with that reason.
4. **Dry runs say what a protected change will do at the caller's scope** (`protectedDryRun`, `protectedDryRunText` in
   `src/mcp/tools/shape.ts`): at `write`, "runs directly and appears on the owner's Review page, with Revert", with
   `protectedChanges` and no `requiresCanonicalApproval`; at `propose`, "becomes a proposal only the owner can accept as
   canon", with `requiresCanonicalApproval: true`. Applied to `set_facts`, `create_resource` and the other creates,
   `delete_resource`, `delete_document`, the four lifecycle tools and their whole-set forms, the pack packages,
   `arkona_rename` and `arkona_split_owner`. Every tool's dry-run text was checked for approval wording at scope `write`.

Tests: `test/lifecycle/f12-rename-status.test.ts`, `test/lifecycle/f12-lookalike.test.ts`,
`test/unit/confusables.test.ts`, `test/chronology/f12-link.test.ts`, `test/lifecycle/f12-dry-run.test.ts`, the dry run
at scope write in `test/resources/resources.test.ts` and `test/packs/character.test.ts`; RV2-3, F3 (cr-canon-bypass),
C2b (canon-lifecycle), and the chronology link tests updated to the new rules.

## Amendment 2 (29 November 2026): the owner's automation at Apply is direct (the owner's ruling, F6d follow-up)

Ruling 1 now reads: a proposal is made only by a connection at scope `propose`, or by the owner's own automation for a
code at **Propose**. At **Apply** the owner's setting is the approval: the automation's requests are direct, canon and
lifecycle changes included, as D1 made an agent's at scope `write`. `directWrite` and `directJob` take a third case, the
Automation principal on a maintenance origin carrying `automationApply` (bridge code only; the engine refuses the marker
anywhere else, as it refuses `ownerConfirmed`); the guards answer it `allow` or `refuse`, never `propose`, and
`combineGuards`' fail-closed rule applies to it as to every direct request. Refusals stay (a prefix disagreeing with
Status, a look-alike value, a lifecycle index): the code pauses for the owner's review and no proposal is made in its
place (the automation's old "guarded" fallback, a forced proposal of a refused change, is removed). Every Apply write is
on the Review page with Revert. The governance paragraphs of codes already switched on that still say an Apply of canon
is a proposal are amended once, through the ordinary paragraph path (as F5b.1's caps wording). Details and tests:
[ADR 0057 amendment 1](0057-cr-2026-11-r2-owner-decisions.md).

Left as it was (**chosen**, for the owner to confirm): the chronology's own "always proposed" cases at Apply (a change of
an event's shape, a qualified date, a lapsed table-only mark: ADR 0078) are the chronology's request for the owner's
confirmation, not a canon or lifecycle guard's verdict, so they still become proposals.

## Amendment 3 (28 November 2026, the R4 review, item B14): the pre-image's cost, carried

- Status: **Proposed**, the owner's R4 list (this ADR's deferred "pre-image's cost"). Built and tested against the mock
  only.
- **One read of the rows serves the job's row writes** (`src/jobs/rows-carry.ts`). What a job has just read of a
  sidebar property's rows (its check's read, a row write's own, or its Last Major Revision decision's) stands as the pre-image of
  each later row write to a row it has not written since, as long as the job sends nothing else to that page in
  between. The carried write sends an If-Match (the decision's version, or the previous row write's new version), which
  LegendKeeper accepts only while the rows are as the job left them, so the carried row is that row's state before the
  write; a write without a version reads as before. In memory only: a resumed job after a restart reads.
- **Measured on the mock** (the writes unchanged, the pre-images kept): the compact character package's job 35 → 20
  reads and the developed one 88 → 57 (what they were before F12), adding an Art page 37 → 29; a compact owner 29 → 20
  (27 → 18 Authoritative), a promoted nation 40 → 31, a relationship 48 → 40; `archive_page` 18 → 15 (19 → 15 from
  Working), `unarchive_page` 19 → 16; a character's rename 194 → 185 requests (a culture's 96 → 95); a split's phase 1
  298 → 248 requests and an owner split's 97 → 84. The tools' own costs (test/resources/costs.test.ts,
  test/facts/etag.test.ts): a Core with a new index 19 → 13 reads, a Compact Reference 13 → 8, `create_resource` with
  two facts and a link 12 → 10, `set_facts` with two facts 5 → 4 (5 still without a version to chain: the second change
  then reads its row for its version, and that read is its pre-image), a change, a change, an addition and a removal
  6 → 5 (7 without a version).
- **The lifecycle guard, as CR-08 has it.** Its in-lock check passes over a row write chained on this job's own
  previous write or check (the If-Match already proves the rows are as the job saw them) only when the engine made no
  read for that write (`src/lifecycle/guard.ts`). F12's pre-image read was such a read, so from F12 to B14 every chained
  Status update was judged again on the whole sidebar (one more read: the Core's and the Compact Reference's sixth and
  fifth). A carried pre-image makes no read, so the chained Status update is passed over again, as before F12. A write
  with a version the caller gave (not a chain) is still judged, with its read; so is a chained write whose pre-image no
  read carries (it reads).
- **The estimates count the reads made.** One rule, `writeReads`, the step executor's own (a guard, a missing version,
  a read asked for first, a pre-image no earlier read carries, a page write's read-back), now gives the engine's estimate
  and the split's preview their reads, and `verifyReads` counts the verify step's as it makes them (a page once however
  many targets read it, a listing once per parent). The split of 89 writes is estimated at 124 reads where its steps read
  131 (the first row write on each page it made reads that page's sidebar again when its rows are not yet the plan's) and
  28 more come with the job (the tree's re-reads of the pages it touched); it was 175 estimated, 209 made.
- **Other places a job read the same rows twice in a row**: the chained row writes (fixed above, the bulk of F12's
  extra reads) and the Last Major Revision write after its decision (fixed above). The others found read different
  things: a page write's guard read and its read-back (before and after the write, both needed), the verify step's reads
  (each page once already, through its own cache), and the tree's re-read after the job (outside the job, once a page).
- Tests: `test/jobs/r4-b14-rows-carry.test.ts` (the carry and the rule), `test/review/r4-b14-carried-pre-images.test.ts`
  (four rows changed on one page: the rows read once, each pre-image the row as it was, Revert puts them all back),
  and the pinned costs in `test/packs/costs.test.ts`, `test/packs/split.test.ts`, `test/resources/costs.test.ts`,
  `test/facts/etag.test.ts` and `test/facts/rank-order.test.ts`.

## Amendment 4 (28 November 2026, the R4 review, item B16): two deferred items done

- Status: **Proposed**, the owner's R4 list. Built and tested against the mock only.
- **Revert resets the lifecycle record alongside the page.** When Revert of a lifecycle job (`archive_page`,
  `unarchive_page`, `move_to_working`, `promote_page`, a whole set) succeeds, the records that job worked on, and its
  set record, are marked reverted by the revert's own job (migration 5120: `reverted_at`, `reverted_by`). The rows stay
  (the history is never pruned) and the dashboard's Archive and lifecycle page shows them as reverted; the tools pass
  them over: the page's last archiving or Working move is the one before (`unarchive_page` and `promote_page` no longer
  restore or suggest from a reverted one), an incomplete record of a reverted job no longer asks for a resume, and the
  lifecycle audit no longer reports it.
- **The CLI's `migrate-staging` runs directly at the owner's request.** The owner ran the command, so the job that
  deletes the old staging folder's hidden assets (their bytes already on the server, and kept by the delete keeper as
  usual) and then the empty folder runs at once, the owner's own action as the dashboard's confirmed ones are (an
  owner-confirmed origin; on the Jobs page and in the journal, not on the Review page, which lists agents' work); it was a
  proposal. While its job is under way, running the command again sends nothing new; a migration proposal made before
  is still honoured.
- **Kept as a documented limit**: a document LegendKeeper has purged is not recreated by Revert (the result names the
  copy's snapshot for a restore from the Snapshots page).
- Tests: `test/lifecycle/r4-b16-revert-resets-record.test.ts` (an archive at scope `write` reverted: the record marked
  reverted by the revert's job, passed over by `latest` and `unarchive_page`, shown on the dashboard's list; an
  incomplete record of a reverted job asks for no resume, and is marked once) and `test/images/migrate-staging.test.ts`
  (one direct job, no proposal, nothing sent again while it waits; the command prints the job).

## Amendment 5 (28 November 2026, the R4 review, item B21): the card fixes, verified

- Status: **Proposed**, the owner's R4 list. Built and tested against the mock only.
- **Checked on the real review data** of a direct create at scope `write` (the compact character package: a Working
  page made from its template, its sidebar rows written one request each), then on the card:
  - **A created page's sidebar rows collapse into one line: it was not so.** The card listed every other write of the
    job to the page it made as a line of its own ("part of a page the job made (updatePropertyRow)", seventeen of them
    and more), and the page's own line listed none of its rows (a row update's body holds no key). Now the page's line
    folds them in (`covers`: "With the job's 18 writes to it (name and tags, sidebar rows, page text): they go with the
    page, which Revert deletes again while nobody has touched it") and lists the rows it set, one line each, by their
    keys (the fact the tool named, or the row's key in the journal's pre-image).
  - **Revert is hidden when there is nothing to revert**: so (`revertible: false`).
  - **Revert of a create deletes the Working pages it made that nobody has touched since**: so; the preview says "a
    page the job made, untouched since: deleted (a copy is kept first)", and the revert deletes it.
- Tests: `test/review/r4-b21-card-fixes.test.ts` (the real data: one line for the page, its rows under it, Revert shown
  on it, the preview and the revert of the create) and `test/ui/review.test.tsx` (the card with those shapes: one change
  for the page with its rows, Revert hidden where nothing can be put back, the create's preview and what Revert sends).

## Amendment 6 (30 November 2026): the owner deletes a profile

- Status: **Proposed**, the owner's fix list. Built and tested against the mock only.
- **The problem.** The owner could not remove a profile they no longer used (the Claude Code profile, for example): the
  Clients page had a list of profiles and no way to shrink it.
- **Decision 1: `DELETE /api/admin/clients/profiles/:id`** (command `deleteProfile`, audited `profile.delete`, the label,
  scope and kind in `before`). It asks for a fresh authenticator code first, as every other change to a profile does
  (decision D5: a profile holds its connections' scope), so it is a step-up route.
- **Decision 2: refused while the profile is in use.** Any active connection (a grant or a personal access token not
  revoked and not expired), or an authorisation code the owner approved for it that has not been exchanged yet (a
  connection being set up, a minute's window), refuses it: `409 PROFILE_IN_USE`, "“Name” still has an active
  connection. Move it to another profile or revoke it first." Revoked and expired connections do not block it.
- **Decision 3: the delete is soft.** `agent_profiles.deleted_at` (migration `5300`) hides the profile from every list
  and picker (the Clients page, the consent page, the new-token picker) and from every owner action: to those it is
  "no such profile" (`404 PROFILE_NOT_FOUND`: no scope change, no token, no move onto it). The row stays, so the revoked
  and removed connections, the journal, the jobs, the proposals, the review queue and the audit log keep its id and label
  (jobs, the journal, proposals and the review queue hold the label as text; a connection's profile id still joins to
  it). The Clients page keeps listing a revoked connection of a deleted profile, under "<label> (deleted)".
- **Decision 4: a label is unique among live profiles only** (a partial unique index, `lower(label)` where
  `deleted_at IS NULL`), so a deleted profile's label can be made again, as a new profile with a new id. A deleted
  profile is never brought back.
- **Decision 5: the default personal-access-token profile can be deleted.** `DEFAULT_PAT_PROFILE` (`claude-code`) is
  made by `ensureProfile` whenever a token without a profile, the `pat` command or the consent page's token path needs
  it, and so is made again on the next use, at the default scope, as today. The confirm dialog says so: "It will be
  recreated if a new personal access token or local client needs it." (`GET /clients` names it, `defaultPatProfile`.)
  Because it comes back at the default scope, deleting it also resets whatever scope the owner had set on it.
- **The Clients page.** A **Delete** button per profile, enabled only when the profile has no active connection (the
  count the table already shows), a confirm dialog naming the profile, the page's own success message
  ("“Name” deleted.") and a reload. If a connection appears between the page loading and the click, the bridge's
  refusal is shown instead.
- **Not changed.** The step-up's window, the other profile routes, the policy gate, and what a connection may do.
- Tests: `test/admin/profile-delete.test.ts` (the code required; refused with an active connection, with several, and
  with a code not yet exchanged; allowed with only revoked ones; hidden everywhere, the row, id and label kept, the
  journal and jobs still showing the label, the audit row; a deleted profile unusable; its label made again; the default
  profile recreated on demand), `test/ui/profile-delete.test.tsx` (the button's state, the dialog, the success message,
  the step-up, a refusal) and the step-up route inventories.
