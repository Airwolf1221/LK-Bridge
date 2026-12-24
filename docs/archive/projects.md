# Projects (v2 A1)

> **Archived.** This page describes a feature withdrawn in W7a ([ADR 0145](../adr/0145-w7a-retiring-the-legendkeeper-era-code.md)); it is kept as history. What the bridge is now: [now.md](../now.md); what is still true of this page: [legendkeeper.md](../legendkeeper.md).

One bridge serves several LegendKeeper projects, for example `arkona` (the live world) and `test` (the test world). Each project has its own API key, so its own rate budget, and its own jobs, journal, proposals, errors, budget history and mapping sets. Nothing of one project ever appears in another's tools or dashboard pages.

Design: [ADR 0023](../adr/0023-project-model.md) and, for managing projects and keys on the dashboard,
[ADR 0028](../adr/0028-secrets-on-the-dashboard.md). Source: `src/projects/`, `src/secrets/`. Tools:
[tools.md](../tools.md#projects). Moving the live server to this form:
[runbook-deploy.md](../runbook-deploy.md#moving-to-several-projects-v2-a1); managing projects from the dashboard:
[runbook-deploy.md](../runbook-deploy.md#managing-projects-from-the-dashboard-ops2).

## Managing projects on the dashboard (OPS2)

Projects are added, given a new key, paused and drained, and removed on the dashboard's **Projects** page, at runtime:
no env edit, no restart. Keys are kept **encrypted in the database** (table `secrets`, AES-256-GCM, a fresh nonce per
value, the project id and purpose as associated data, under `SECRETS_MASTER_KEY` from the env file). After a key is
saved, only its **last four characters** are ever shown.

| Action          | What happens                                                                                                                                                                                                                                                                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add             | A name (validated as below), then the key in a write-only field. The bridge checks the key with LegendKeeper first, through a throwaway governor (`listProjects`, then `listMembers` for the role), and shows the project's name, id, the key's role and last four characters. Only after the owner confirms is the key stored and the project served, with a new governor of its own. |
| Replace key     | The new key must belong to the **same** LegendKeeper project, or it is refused and nothing changes. The swap is one statement in the store and one swap of the project's client; the project keeps its governor (and so its counts). The owner is reminded to revoke the old key in LegendKeeper.                                                                                      |
| Pause and drain | The project takes no new work (agents and the dashboard alike get `PROJECT_UNAVAILABLE` with the reason); queued and running jobs finish. **Resume** undoes it. Not kept across a restart.                                                                                                                                                                                             |
| Remove          | Refused while the project has unfinished jobs (queued, running, waiting, paused) or open proposals (pending, approved, executing). Otherwise the project is **archived**: not served, its stored key deleted, its governor closed, its history kept and shown read-only. It comes back only under its old name, with a key of the same LegendKeeper project.                           |

Adding, replacing and removing need a **step-up** within the window (ADR 0081: `AUTH_STEP_UP_WINDOW_SECONDS`, 12 hours
by default; the authenticator code when it is on, else the password), on top of the session, Origin and CSRF checks of every admin change
([auth.md](../auth.md#managing-the-owner-account-from-the-dashboard-ops2)). Every action is audited with the project's name
and the key's last four characters: `project.key_check` (refused checks too), `project.add`, `project.replace_key`,
`project.drain`, `project.undrain`, `project.remove`, and `project.key_import` (by the system, at start-up).

Without a usable `SECRETS_MASTER_KEY` keys cannot be managed here (the page says why) and the env file's keys are used
as before. A stored key that cannot be opened (a wrong master key, a damaged row) stops only its project, with the
reason; the env file's key is not used instead, since it may be the old key the dashboard replaced.

## Configuration

OPS2: projects and their keys may live in the database alone (added on the dashboard). The env file's project lines
are optional; when present, each key is **imported into the encrypted store once** (by name in the log and the audit
log), and from then on **the stored key wins**: if the env file's key differs, the stored one is used and the Projects
page and the Overview say so. `sudo /opt/lk-bridge/bin/env-sync.sh --retire-imported-keys` then comments the env lines
out, after the bridge has checked each one is equal to the stored key (or is the value since replaced on the
dashboard), printing names only. Everything but keys is in the database (`projects` table).

| Variable                     | Meaning                                                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LK_PROJECTS`                | The projects, comma-separated, for example `arkona,test`. Names: a lowercase letter, then lowercase letters, digits or `_`; at most 32 characters                       |
| `LK_PROJECT_<NAME>_API_KEY`  | Each project's key: `LK_PROJECT_ARKONA_API_KEY`, `LK_PROJECT_TEST_API_KEY`. OPS2: optional (a listed project without one is served with its stored key, with a warning) |
| `LK_DEFAULT_PROJECT`         | The project reads use when a tool names none. Required when more than one project is listed. Without it, the stored default (the first project added)                   |
| `SECRETS_MASTER_KEY`         | OPS2: the key of the encrypted secret store (generated by env-sync). Missing or short: keys cannot be stored, only read from the env file                               |
| `REQUIRE_PROJECT_FOR_WRITES` | Default `true`: a write that names no project is refused while more than one project is listed                                                                          |

The LegendKeeper project id is not configured: the bridge learns it from each key at start-up, and checks it on every start after that.

**The single-project form** (v1) still works: without `LK_PROJECTS`, `LK_API_KEY` and `LK_PROJECT_ID` are one project named `LK_PROJECT_NAME` (default `test`), and the key must belong to `LK_PROJECT_ID`. The bridge logs a warning at every start naming the variables to move to. `LK_SANDBOX_API_KEY` and `LK_SANDBOX_PROJECT_ID` are no longer read.

## Start-up checks

Each key lists the projects it can see (`listProjects`, one read through that project's own governor) and must see exactly one:

| Status       | Meaning                                                                                                                                                                     | What happens                                                                |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `verifying`  | The check has not finished yet                                                                                                                                              | Refused with `PROJECT_UNAVAILABLE` until it does (usually under a second)   |
| `archived`   | OPS2: removed on the dashboard                                                                                                                                              | Not served; its history is shown read-only                                  |
| `active`     | The key proved its project (and, for a stored project, the same id as before)                                                                                               | Served                                                                      |
| `unverified` | LegendKeeper could not be reached, or answered with a server error                                                                                                          | Refused; checked again after 15 s, then less often, up to every 10 minutes  |
| `stopped`    | The key was refused (401/403), the plan is unpaid (402), the key sees no project or several, or it belongs to another project than the one stored (or than `LK_PROJECT_ID`) | Refused until the next start, or until **Check again** on the Projects page |

A stopped project does not stop the bridge: the other projects are served, the Overview lists every project's status with the reason, and the log line names the variable holding the key (or "the stored key"), never the key. A project added on the dashboard is checked at every start like any other. A stored project whose key now answers for another project is never re-pointed: its rows keep their id until the owner decides.

The bridge listens at once; each project is served from the moment its own check passes.

## The `project` argument

Every MCP tool takes an optional `project` (a name, any case, or a LegendKeeper id). Reads without it use the default project; writes without it are refused while several projects are visible to agents (P1: a sandbox project is not counted, so with Arkona alone `project` is optional). Every result names its project, and the budget line is that project's: `budget (arkona): …`. `list_projects` lists the projects an agent may name; a sandbox project is not one of them (see [Sandbox projects](#sandbox-projects)). Details and error codes: [tools.md](../tools.md#projects).

## Dashboard

- **Project switcher** (top bar): lists the projects but a sandbox (P1: the dashboard shows one world). Overview, Jobs, Errors, Budgets, Journal, Proposals and Mappings show the selected project. The choice is kept per browser. Job, proposal and error actions act within the page's project; another project's ids are "not found".
- **Budgets**: one project's tiers and history, and every project's side by side.
- **Writers**: the pool is shared, so it shows every project's writes, each with its project.
- **Projects page**: a small **Test world (sandbox, background)** section holds a sandbox project: its name, its sandbox status, when the sandbox tooling last used it and its controls, with the temporary **Visible to agents** switch ([below](#sandbox-projects)). Every other project, with its flags (default, sandbox, read-only), its LegendKeeper id and name, where its key comes from (the encrypted store, or the env variable's name) with the key's last four characters and any difference between the env file and the store, whether the key is valid, its status and reason, when it was last verified, what is pending in it, and its settings (editable since v2 A2, audited). **Read-only** can be switched per project here (with a confirmation; audited as `project.set_read_only`). **Check again** re-runs a project's start-up check (audited as `project.verify`). OPS2: **Add a project**, **Replace key**, **Pause and drain** and **Remove** (above). Removed projects are listed as such, and stay in the switcher for their history.

Clients, policy and settings pages are bridge-wide: a connection's profile and scope apply to every project.

## Read-only, per project

A project is read-only when the bridge is (`LK_READ_ONLY`, or the dashboard's bridge-wide switch) or when its own flag is set. The project flag can only make a project stricter. It is stored on the project row and survives restarts. `bridge_info` shows `readOnly.bridge`, `readOnly.project` and `readOnly.effective`.

## Sandbox projects

The sandbox, soak and spike scripts write to LegendKeeper, so they only run against a project marked as a sandbox. Mark the test world once, on the server, as the service user (the dashboard shows this flag but cannot change it):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- sandbox test on
```

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- list
```

The scripts then take `--project test` and refuse any project not marked (`deploy/sandbox-test.sh`, `deploy/soak-sandbox.sh`, `deploy/spike-v2.sh`; [runbook-deploy.md](../runbook-deploy.md)). Never mark Arkona.

**A sandbox project is kept in the background (P1, [ADR 0095](../adr/0095-p1-test-world-background-sandbox.md)).** Marking a project as a sandbox does three more things:

- **Agents cannot see it.** `list_projects` omits it, and every tool refuses it (by name or id) as an unknown project, word for word as for a project that does not exist. A write must name its project only while more than one project is visible to agents, so with Arkona alone `project` is optional and defaults to Arkona. The parameter stays.
- **No background work runs for it.** No scheduled or manual maintenance job (**Run now** for every project skips it; for the sandbox alone it is refused, `PROJECT_IS_SANDBOX`), no budget sample, change snapshot, nightly full snapshot, audit, full-text index update, inconsistency sweep queue or chronology automation. What a script needs at run time stays: the repository tree and asset tree it builds or re-reads to verify a write. The bridge-wide image sweeps and the offsite backup are not per project and carry on. Snapshots, findings and backups it already has are left to expire; nothing is deleted.
- **The scripts are unchanged.** The sandbox, soak, spike and rehearsal scripts (a snapshot rehearsal included) work exactly as before, with the project's own key. Each stamps the time it last used the project (`projects.sandbox_last_used_at`, a best-effort write that never stops a script), which the Projects page shows.

**Visible to agents** is a temporary opt-in for the owner, for a rehearsal an agent is asked to run on the test world: the project setting `visibleToAgents` (default off, only for a sandbox project; the Projects page's Test world section, or `npm run projects -- set test visibleToAgents on`). While it is on, `list_projects` names the project, tools accept it, and a write must name its project again. It is audited (`project.set_setting`), the time it was switched on is recorded (`projects.agent_visible_since`), and a notice shows on every dashboard page. It never lifts the ban on background work. Switching it off, clearing it, or removing the sandbox flag forgets the time.

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- set test visibleToAgents on
```

`npm run projects -- list` shows, for a sandbox project, whether agents can see it and when the tooling last used it.

The one exception is the Markdown round trip (`deploy/markdown-roundtrip.sh`, v2 E5 hotfix, [ADR 0046](../adr/0046-e4-owner-decisions.md)): it only reads, so it accepts any registered project that has not been removed, sandbox or not, for example `--project arkona`. Its runtime is read-only by construction, whatever the project's own flags: `LK_READ_ONLY=true` in its own runtime, and an allow-list in its governor (`listProjects`, `listResources`, `getDocumentBlocks`; any other operation is refused before a request), and it sends only GET. It still refuses a project that is not registered or was removed, and a key whose own project is not the registered one. It shares the project's hourly budget, at the lowest priority (P3).

They find the project's key exactly as the bridge does: the key in the encrypted store (opened with `SECRETS_MASTER_KEY`
from the env file); only when nothing is stored for the project, the env file's `LK_PROJECT_<NAME>_API_KEY`; never the
env file's key in place of a stored key that cannot be opened. So they keep working after
`env-sync.sh --retire-imported-keys`. A project with a key in neither place is refused, with a pointer to the
**Projects** page. The wrappers export only `DB_PATH` and the env file's path, and the scripts read just the names they
need from that file ([ADR 0030](../adr/0030-sandbox-scripts-find-keys-as-the-bridge-does.md)).

## Project settings

Stored as JSON on the project row and read through `projectSetting()` (`src/projects/settings.ts`): `aiRepositoryRootId`, `charactersRootId`, `chronologyResourceId`, `templateIds`, and (v2 A2) the repository tree's `treePropertiesName`, `treeReferenceTypeRow`, `treeScopeRow`, `treeIndexScopeRow`, `treeCanonicalNameRow` and `treeSweepEnabled` ([tree.md](tree.md#settings-per-project)), and (v2 A4) the asset tree's `assetRefreshEnabled` (default on; [assets.md](assets.md#how-it-stays-current)), and (v2 C2a) `factsPropertyName` (the key-value property `set_facts` writes to, default `PROPERTIES`), `canonicalRules` (the protected canonical facts; edited in the Projects page's Canon section, [policy.md](../policy.md#protected-canonical-facts-v2-c2a)) and `agentDefaultStatus` (the Status of pages agents create, default `Working`), and (P1, [ADR 0095](../adr/0095-p1-test-world-background-sandbox.md)) `visibleToAgents` (default off; sandbox projects only: agents can see and use the test world while it is on), and (v2 D1.1, [ADR 0039](../adr/0039-date-styles-timeline-repair-and-etag-versions.md)) `useEtagVersions` (default on: a row write or a delete that gives no version in its body but sends an `ETag` has that ETag used as the next chained If-Match, saving a read each; switch it off, on the Projects page or with `npm run projects -- set <project> useEtagVersions off`, and the bridge re-reads instead, with no deploy; the sandbox's B12 check says whether to).

**Editing (v2 A2).** Every setting but `templateIds` can be changed, one key at a time, on the Projects page (audited as `project.set_setting`, with the old and new value) or from the server's shell:

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- settings test
```

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- set test aiRepositoryRootId h0gczxh7
```

`-` as the value clears a setting (its default applies again). Values are validated (a resource id must look like one; names are 1 to 256 characters; the sweep switch is `on` or `off`). The running bridge reads the tree settings from the database each time, so a change from the shell applies without a restart.

## Data

Every table holding LegendKeeper data has a required `project_id` (migration 0600; the repository tree's tables, migration 0700, too): jobs and their steps and artefacts, errors, budget samples, the write journal and its targets, proposals and their operations, governor counters, maintenance runs (`*` for a bridge-wide run) and mapping sets with their rules and field maps. Child rows reference their parent by `(id, project_id)`. In code, every query takes a project id or the explicit `ALL_PROJECTS` value.

## One bridge process per project

The bridge's per-page and per-resource locks are in-process, and LegendKeeper's `If-Match` is not an atomic compare-and-swap, so two processes serving one project could overlap writes and lose one. A second process on the same database is refused at start-up (`INSTANCE_LOCKED`, naming the other process). Never put one project's key in two bridges' env files.

## The default project (v3 F2)

[ADR 0049](../adr/0049-v3-f2-last-major-revision-default-project-and-staging.md) decision 3. The default project (the one
tools and pages use when no project is named) is stored in the bridge's database. **Make default** on a project's row of
the Projects page stores it (audited `project.make_default`; ADR 0081: no fresh code); it applies at once, with no
restart. `LK_DEFAULT_PROJECT` in the env file is an override: while it is set and names another served project, it wins,
and the page says "The env file's `LK_DEFAULT_PROJECT=…` overrides this; remove that line to use the dashboard's
choice." `sudo /opt/lk-bridge/bin/env-sync.sh --retire-default-project` comments the line out once the stored default
agrees with it (and refuses, naming both, while they disagree). With several projects listed, `LK_DEFAULT_PROJECT` is
optional. `npm run projects -- stored-default` prints the stored default (env-sync uses it).

## Last Major Revision and image settings (v3 F2)

Each project has a switch per category of edit considered for a page's Last Major Revision (only a major revision sets it,
v3 F3c; `lmrWritePage`,
`lmrBlockEdits`, `lmrChronologyTable`, `lmrRestore`, `lmrPackTools`, `lmrFacts`: on by default; `lmrNamesTagsMoves`,
`lmrLinkCollections`, `lmrTimelineMap`, `lmrAuditSplit`: off) and its housekeeping keys (`lmrHousekeepingKeys`, a
`;`-separated list, default `Last Major Revision; Reference Type; Supersedes; Status`); see
[tools.md](../tools.md#last-major-revision-only-for-real-revisions-v3-f2-v3-f3c). `imageStagingMaxDays` (default
`IMAGE_STAGING_MAX_DAYS`, 90) is how long an unplaced staged image is kept on the server. `imageStagingFolder` now only
names the old LegendKeeper staging folder for `npm run images -- migrate-staging`, and can be cleared once that folder is
gone. `fileSourceEnabled` (on by default; ADR 0057 decision 7) says whether ChatGPT's attached `file` is downloaded for
the project (`upload_image` and the setting-pack tools), through the same guarded download as a `url`; it is separate
from `UPLOAD_ALLOW_URL_SOURCE`, which covers `url` only. Switching it on (or clearing it, back to on) asks for a
confirmation (ADR 0081: no fresh code); switching it off is one click. All are edited on the Projects page (audited `project.set_setting`).
