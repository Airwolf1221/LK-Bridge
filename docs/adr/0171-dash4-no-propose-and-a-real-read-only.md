# ADR 0171 — DASH-4: no `propose` scope, no "Pause and drain", and "Make read-only" covers the wiki

**Accepted, from the owner's decisions of 24 December 2026** on the December audit of the dashboard, brief #326.
Amends [ADR 0145](0145-w7a-retiring-the-legendkeeper-era-code.md) (W7a.5 kept `propose` for stored profiles) and the
policy layer ([docs/policy.md](../policy.md)). One migration in `bridge.db` (5920), no start-up pass, no new setting.

## Context

The `propose` scope and "Pause and drain" belonged to the proposals queue and the job engine, both removed in W7a.5.
`propose` had since meant "write" to the wiki while the consent page still promised "nothing is written until you
approve". "Make read-only" was enforced by the job engine too: with it gone, `readOnly` and `admissionRefusal` had no
caller, so none of the three did anything, and the dashboard, the connection page and `bridge_info` still described
them as they used to work. Removing the project that holds the wiki was allowed, and every agent call then failed with
`PROJECT_UNAVAILABLE`.

## Decisions

1. **Two scopes, `read` and `write`; only `write` writes.** `propose` is no longer offered or accepted (consent page,
   Clients & Access, `npm run pat`, the admin API). A stored value the code doesn't know counts as `read`.
2. **A stored `propose` becomes `read`, never `write`.** Migration 5920 changes every profile at `propose` (removed ones
   too) and a default scope of `propose`, each with an audit-log row by `system` (`via: migration 5920 (DASH-4)`). A
   connection keeps no scope of its own (it points at its profile), so there is nothing else to change. The CHECK list
   on `agent_profiles.scope` stays as it is.
3. **"Pause and drain" goes:** its button, its route (`PUT /projects/:name/draining`), the registry's draining state
   and `admissionRefusal`.
4. **"Make read-only" refuses every write by an agent, read live.** The refusal (`PROJECT_READ_ONLY`, saying the owner
   has made the project read-only) is in `withProject` for `write` access, which every write path of the tools goes
   through, so it comes before the tool does anything; reading actions of the same tools still answer. The binary
   upload endpoint refuses too (`read_only`) and keeps the slot. The owner's own changes on the dashboard, Revert among
   them, never come through the tools and still work; a draft revision already open is kept and can be applied once
   the switch is off. `bridge_info` (`projectInfo.readOnly`, `canWriteAs`, `wiki.canWrite`) and `list_projects` say so.
5. **The project that holds the wiki can't be removed** (`HOLDS_WIKI`, 409): the one bridge.db records
   (`wiki_installation`, migration 5910, BACKUP-1) or the one the open wiki has. The Projects page shows no Remove for it and
   says why.

## Consequences

- An agent whose profile was at `propose` can only read after the deploy, until the owner raises it to `write` (the
  live profiles are at `write` or `read` today, so this is expected to change nothing).
- The read-only switch is off on the live project, so nothing changes there on deploying.
- What else is left of the proposals queue (the Tool calls page's old outcomes, the overview's `Controls`) is for the
  leftovers audit.
