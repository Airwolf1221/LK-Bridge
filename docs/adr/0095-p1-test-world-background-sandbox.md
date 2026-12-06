# ADR 0095 — P1: the test world as a background sandbox

**Status** Proposed, 5 December 2026.

## Context

The bridge serves two LegendKeeper projects: Arkona (the live world) and the test world, which the owner marked as a
sandbox so the sandbox, soak, spike and rehearsal scripts may write to it (ADR 0030, v2 A1). Until now the test world
was a full second world:

- agents saw it in `list_projects`, and a write had to name its project because two were registered;
- every scheduled job ran for it as well (change snapshots, nightly full snapshots, audits, the full-text index, the
  inconsistency sweep queue, the chronology automation, the budget sampler, the structural sweep), spending its own
  budget and the writers' time on a world nobody reads;
- the dashboard showed two worlds in the switcher, on the Overview and on every per-project page.

The owner wants one world. The test world stays, as a quiet background tool for the scripts, and nothing about it
should reach an agent or the owner's attention unless asked for.

## Decisions

1. **What a sandbox project becomes.** A project marked as a sandbox is **kept in the background**. Three rules follow,
   each one a single choke point rather than a scattering of checks:
   - **Invisible to agents.** The agent surface asks the registry for what an _agent_ may see
     (`agentNames`, `agentResolve`, `agentConfigured`, `agentDefault`, `visibleToAgents()` in `src/projects/types.ts`).
     `list_projects`, `bridge_info`, the `registered` list of every refusal and the pack and art tools' project lists
     name only those projects. A hidden sandbox project is not in `registered`, does not resolve by name or id and is never the default:
     asking for it is refused with `UNKNOWN_PROJECT`, word for word as for a project that does not exist, and nothing
     reaches LegendKeeper.
   - **A write must name its project** only while more than one project is _visible to agents_. With Arkona alone,
     `project` is optional on every tool and defaults to Arkona. The parameter stays on every tool, and its description
     and the tools' instructions (and the bridge guide) no longer tell an agent to name a project when only one is
     served.
   - **No background work.** `runsBackgroundWork()` (not a sandbox) is the one test. The maintenance scheduler builds
     its targets from `backgroundIds()`, so no per-project job is scheduled for a sandbox project, and a manual **Run
     now** for every project skips it. **Run now** for the sandbox alone is refused (`PROJECT_IS_SANDBOX`, 409). The
     budget sampler, change snapshots (the write observer), nightly and manual full snapshots, audits, the full-text
     index (after a full snapshot), the inconsistency sweep queue and the chronology automation (after an edit) each
     skip it. Its summary says so: "skipped: sandbox project kept in the background".
2. **The scripts keep working exactly as now.** `resolveSandboxTarget` (`test/sandbox/target.ts`), the sandbox, soak,
   spike and rehearsal scripts and every check they make are unchanged: they open the bridge's database read-only,
   find the project by its stored flag, and run on their own temporary runtime, which does not carry the sandbox flag, so
   it behaves exactly as before. The snapshot rehearsal (restore a full snapshot into a sandbox project) still
   restores into it; it is a deliberate use, not background work. Everything a script needs at run time (building or
   refreshing the repository tree for the run, re-reading what a write changed) stays.
3. **Visible to agents: a temporary, audited opt-in.** A new per-project setting `visibleToAgents` (the registry's
   "Sandbox: visible to agents", default off, editable on the Projects page and with `npm run projects -- set`) lifts
   rule 1 only: agents can be asked to rehearse something on the test world, `list_projects` names it and the "must
   name its project" rule counts it again. It is accepted only for a sandbox project. Switching it on or off is audited
   (`project.set_setting`, with the old and new value), and **the time it was switched on is recorded**
   (`projects.agent_visible_since`, migration 5710) and shown plainly on the dashboard: a banner on every page while it
   is on, and the Projects page's Test world section. Switching it off, clearing it, or removing the sandbox flag forgets
   the time. It never lifts rule 3.
4. **The dashboard shows one world.** The project switcher, the Overview, the budgets, the proposal and Review counts,
   the job, error, journal and mapping pages (through the switcher) and the live event stream list only non-sandbox
   projects, and with no project
   named the dashboard never defaults to the sandbox. The **Projects** page keeps a small section, "Test world
   (sandbox, background)": the project's name, its sandbox status, when the sandbox tooling last used it
   (`projects.sandbox_last_used_at`, stamped by the scripts through `recordSandboxUse` and by a rehearsal) and its
   existing controls (read-only, Check again, Pause and drain, Replace key, settings). The sandbox flag is still set
   only from the server's shell.
5. **Nothing is deleted.** Snapshots, audit findings, journal entries, backups and the like that exist for the sandbox
   project are left to expire under their own retention rules. The old maintenance runs for it drop out of the
   per-project lines.

## What is deliberately kept

Three paths still touch the sandbox project, because removing them would break a script or has no per-project
dimension:

- the tree and asset tree's **write-path re-reads and builds**: a script (or an agent, while the project is made
  visible) that writes needs the tree to verify its write. Only the _scheduled_ refresh and sweep are gone;
- the bridge-wide **image sweeps** (they only remove temporary data);
- the **offsite backup** to Google Drive, which is bridge-wide (one archive of the bridge's database and files); it is
  triggered only after a full snapshot, so it now follows Arkona's.

## Consequences

- One world for agents and the owner; the test world costs no scheduled budget and no scheduled attention.
- A sandbox project that is made visible stays free of background work, so a rehearsal's pages are never snapshotted,
  audited or indexed. A rehearsal that needs a snapshot of it (the restore rehearsal's source is Arkona's full
  snapshot, restored _into_ the sandbox) is unaffected.
- A project that stops being a sandbox (`npm run projects -- sandbox test off`) becomes ordinary at once: agents see it,
  and the scheduled jobs pick it up at their next run.
- `list_projects` no longer says whether a project is a sandbox, as before; a hidden one is simply not there.
- Migration 5710 adds two nullable columns; nothing is rewritten.

## Tests

`test/projects/sandbox-background.test.ts` (two mock LegendKeeper projects behind the real bridge): the agent surface
(`list_projects`, the refusal word for word, a write with no project, tool descriptions); the opt-in (off by default,
audited, records and forgets the time, refused for an ordinary project); no background work (scheduler, Run now, the
budget sampler, change snapshots, audits, the index, the sweep queue, the chronology hook; Arkona unaffected) and the
rehearsal's guard; the dashboard (one world; the Projects page's facts). The UI tests cover the switcher, the Test
world section and the opt-in toggle. The sandbox scripts' own tests are unchanged and pass.
