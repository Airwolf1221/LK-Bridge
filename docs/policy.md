# Identity and scopes

Every connection to `/mcp` acts **for a principal under a profile**, and the profile's **scope** decides what it may do.
The owner sets both, at consent or later on the dashboard's Clients & Access page. Scopes are evaluated live
([ADR 0012](adr/0012-live-policy-evaluation.md)): a change applies to every existing connection on its next call.

**What changed in W7a** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md), W7a.5). Scopes still work;
proposals do not. There is no proposal queue, no approval and no job engine for a scope to route writes to. Agents write
to the wiki directly, and every change is a revision on the owner's Review page, which the owner can revert
([ADR 0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md)). The rest of the old page (the proposal
lifecycle, protected canonical facts, the page lifecycle guard, write-scope rails and LegendKeeper's Review and Revert)
described LegendKeeper writes, and is kept in git and the ADRs ([below](#withdrawn-in-w7a)).

Code: `src/policy/` (entry point `src/policy/index.ts`; the live gate in `gate.ts`). Tests: `test/policy/`.

## The model

| Term          | What it is                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Principal** | Who a request acts for: an OAuth grant (`grant_…`, one consent for one client) or a personal access token (`pat_…`).                   |
| **Profile**   | A named policy bundle (`agent_profiles`): `label` (unique), `kind` (`claude`, `chatgpt`, `claude-code`, `other`) and `scope`.          |
| **Scope**     | `read` or `write`. Attached to the profile, never to a token.                                                                          |
| **Owner**     | The only authority. Chooses profile and scope at consent, changes them on the dashboard, and reviews and reverts the wiki's revisions. |

- **Identity comes from the server-issued token only.** The bearer token resolves to its grant or PAT; the grant or
  PAT points at its profile. MCP `clientInfo`, a client's registered name and the profile name a caller might claim
  are display labels and never decide anything.
- Every grant and PAT has exactly one profile. Refresh and access tokens inherit the grant's profile.
- New profiles get the **default scope for new connections**, `read` unless the owner changes it.
- Profiles and scopes are per connection and apply to every project the bridge serves.
- Unknown, revoked or expired principals are refused, reads included.
- **Live evaluation.** The gate reads the principal's profile and scope from the database on every request, cached for
  at most one second; any change made through the bridge clears the cache at once. Lowering a profile's scope to
  `read` stops its connections writing from their very next call.

## Scopes

| Scope   | Reads | Writes                                                                                                                               |
| ------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `read`  | allow | refused: the tool says the connection is read-only and that the owner can change its profile's scope                                 |
| `write` | allow | allowed in the wiki: each change is a revision on the Review page, with Revert. `lk_draft` too, for a profile in `LK_DRAFT_PROFILES` |

DASH-4 (issue #326, the owner's decision of 24 December 2026): the `propose` scope has gone with the proposals it
named. Migration 5920 turned every stored `propose` (a profile's, and the default for new connections) into `read`,
never `write`, with an audit-log line for each; any stored value the bridge doesn't know counts as `read`. The wiki's
own checks still apply at `write`: some changes need the owner's words (`ownerWords`), and the live checks raise
findings and questions.

### A read-only project

"Make read-only" on the Projects page refuses every write an agent sends to that project, whatever its scope, read
live from its very next call: each writing tool (and each writing action of a tool that mostly reads, such as
`wiki_findings resolve`) answers `PROJECT_READ_ONLY` before it does anything, and so do the uploads (`wiki_image`
`prepare` and `import`, and `POST /uploads/<id>`, which keeps the slot for later). Reading carries on; `bridge_info`
and `list_projects` say the project is read-only. The owner's own changes on the dashboard, Revert among them, still
work, and a draft revision already open is kept, to be applied once writes are allowed again.

### Tool lists

`tools/list` is built per request: a principal at `read` sees only tools with `access: 'read'` (17); at `write` it
sees every tool. A tool without `access` counts as `write` unless it is annotated `readOnlyHint: true`. The
list is a convenience, not the control: a hidden write tool called directly by a `read` connection is refused at call
time with the read-only message (every tool stays registered; only `tools/list` is filtered). `lk_read` is listed only
for a profile in `LK_READ_PROFILES`, and `lk_draft` only for a write connection on a profile in `LK_DRAFT_PROFILES`
([tools.md](tools.md)).

`bridge_job_status` and `bridge_errors_recent` show only the caller's own work and errors; another principal's id
answers exactly like an unknown one. `bridge_info` reports the caller's profile and scope. Tool handlers get
`ctx.principal` and `ctx.scope`.

## Owner commands

`createPolicy(...).commands` (`src/policy/commands.ts`): plain functions for the dashboard's routes, which must
authenticate the owner (session cookie and CSRF) first. Each takes `actor: 'owner'` as its first argument (typed, and
checked at run time). Every change writes an `audit_log` row.

| Command                                                   | What it does                                                                                                                   | Audit action                         |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `listProfiles(actor)`                                     | Profiles with their count of active connections                                                                                | –                                    |
| `createProfile(actor, { label, kind, scope? })`           | New profile (default scope unless given)                                                                                       | `profile.create`                     |
| `setScope(actor, profileId, scope)`                       | Changes a profile's scope; applies at once to its connections                                                                  | `profile.set_scope`                  |
| `deleteProfile(actor, profileId)`                         | Hides a profile (soft delete; its id and label stay for history). Refused while it has an active connection (`PROFILE_IN_USE`) | `profile.delete`                     |
| `getDefaultScope(actor)`, `setDefaultScope(actor, scope)` | The scope new profiles get                                                                                                     | `policy.set_default_scope`           |
| `listGrantsAndPats(actor)`                                | Every grant and PAT with profile, scope, last use, expiry and revocation                                                       | –                                    |
| `setConnectionProfile(actor, id, profileId)`              | Moves a grant or PAT to another profile                                                                                        | `connection.set_profile`             |
| `revoke(actor, id)`                                       | Revokes a grant (its refresh and access tokens) or a PAT                                                                       | `connection.revoke`                  |
| `removeConnection(actor, id)`                             | Removes a revoked or expired connection (tombstone); an active one: `CONNECTION_ACTIVE`                                        | `connection.remove`                  |
| `removeInactiveConnections(actor)`                        | Removes every revoked and expired connection, in one transaction                                                               | `connection.remove` (each)           |
| `revokeStaleConnections(actor, profileId)`                | Revokes the profile's stale connections                                                                                        | `connection.revoke` (`via: 'stale'`) |
| `getAutoRemoveDays` / `setAutoRemoveDays(actor, days)`    | Days before the daily sweep removes dead connections (0 = never; default 30)                                                   | `policy.set_auto_remove_days`        |
| `getStaleAfterDays` / `setStaleAfterDays(actor, days)`    | Days of disuse before a connection is stale (0 = never; default 14)                                                            | `policy.set_stale_after_days`        |

Errors are `PolicyError` with a stable `code`: `NOT_OWNER`, `INVALID_INPUT`, `PROFILE_EXISTS`, `PROFILE_NOT_FOUND`,
`PROFILE_IN_USE`, `CONNECTION_NOT_FOUND` and `CONNECTION_ACTIVE`.

## Consent and PATs

- **Consent** (chunk 4's screen): after sign-in the owner sees the redirect host in large type, the client's
  self-reported name marked _untrusted name_ (HTML-escaped), and chooses an existing profile or a new one (label and
  kind) and its scope. The suggestion comes from the redirect host only: `claude.ai` and `claude.com` → `claude`,
  `chatgpt.com` → `chatgpt`, `oauth-redirect.googleusercontent.com` → `gemini` (shown as Gemini), loopback →
  `claude-code`, anything else → `other`. An existing profile with the
  suggested label is preselected; otherwise "New profile" with that label. The new-profile label and kind appear only
  when "New profile…" is selected (CSS `:has()`, no script; a browser without `:has()` shows them all the time under
  "Only for New profile…"). **Preselected scope (v1.0.1, [ADR 0019](adr/0019-consent-keeps-existing-scope.md), changed
  by [ADR 0033](adr/0033-removing-connections-replace-on-reconnect-and-operation-discovery.md)):** the first scope
  radio is _Keep the chosen profile's current scope_ (`keep`), preselected whichever profile is chosen. On the server
  `keep` is the chosen existing profile's current scope, or the default scope for a new profile (`read` unless the
  owner changed it), so approving without touching anything changes nothing and `keep` never asks for a confirmation.
  Choosing read or write explicitly still goes through the confirmation below. **A change to an existing profile's scope is confirmed first:** the bridge shows a second page
  with the warning that it affects every connection on that profile (and how many there are), the change (`from` →
  `to`) and two buttons, _Change to … and approve_ and _Keep … and approve_. Only that confirmation, for exactly that
  change, applies it (audited `profile.set_scope`, `via: consent`); picking another existing profile in the list
  without choosing its scope therefore never changes it silently. A bad choice shows an error without using up the
  request; denial is unchanged. **The step-up (CR-2026-11-R4, [ADR 0062](adr/0062-dashboard-sessions-and-step-up.md)
  amendment 1):** a raise (once confirmed), a new profile above the default scope, and a connection on a profile at
  scope `write` also need the owner's step-up within the window (`AUTH_STEP_UP_WINDOW_SECONDS`, 12 hours; ADR 0081),
  asked on the consent page itself ("Confirm
  it’s you": the authenticator code, or the password without one) before anything is applied or any code issued; see
  [auth.md](auth.md#consent-and-profiles-chunk-2b). An ordinary connection at `read` and a lowering do not.
- **Replace on reconnect (ADR 0033).** When the application being approved already has active connections, the page
  lists them in "This application's existing connections", each with a checkbox ticked by default (label, profile,
  created, last used). The same application is the same `client_id` for a Client ID Metadata Document client; for any
  other client (Dynamic Client Registration gives a new `client_id` every time) it is the same verified redirect origin
  (a loopback address compares scheme and host, not the ephemeral port). The client's self-reported name never decides
  it. **Nothing is revoked at approval.** The ticked grants are stored on the authorisation code
  (`auth_codes.replaces`); only when the `authorization_code` grant succeeds at the token endpoint, in the same
  transaction that stores the new grant, each is re-checked (still active, still the same application, else skipped)
  and revoked with `revoked_reason = 'replaced by <new grant id>'`, audited `connection.revoke` with `via: 'replaced'`.
  If the code is never exchanged, or the exchange fails, the old connections are untouched.
- **PATs:** `npm run pat -- create --name "<name>" [--profile <label>] [--scope read|write]`. The profile
  (default `claude-code`) is created if absent, at the default scope unless `--scope` is given; with an existing
  profile, `--scope` changes its scope (audited). `npm run pat -- list` shows each token's profile and scope. Claude
  Code's PAT profile is expected to be `claude-code` at `write`, set deliberately by the owner.

## Removing connections, stale connections and automatic removal (ADR 0033)

- **Remove.** A revoked or expired connection (grant or PAT) can be removed from Clients & Access. Removing deletes
  its credentials in one transaction: for a grant the `auth_token_families` row and every `auth_refresh_tokens`,
  `auth_access_tokens` and `auth_codes` row of that family; for a PAT the `auth_pats` row. `auth_clients` is never
  touched (a registration may serve other grants). The same transaction writes a **tombstone**
  (`removed_connections`: id, type, label, client, profile, created, revoked, expires, removed at, removed by) and the
  audit row `connection.remove` (`before`: the tombstone fields, `after`: `null`; the actor is `owner`, or `system` for
  the sweep). An **active connection is refused**: `409 CONNECTION_ACTIVE`; revoke it first.
- **History stays readable.** The wiki's revisions, the tool-call log and the audit log keep the grant or PAT id.
  Wherever the dashboard shows who, a removed connection is named from its tombstone, for example "ChatGPT (removed 10 Nov 2026)"; one with no tombstone (removed before this hotfix, by the
  old prune) reads "Removed connection". Never a bare id.
- **API:** `POST /api/admin/clients/connections/:id/remove`, `POST /api/admin/clients/connections/remove-inactive`
  (returns `{ removed, ids }`), `PUT /api/admin/clients/settings/auto-remove-days`,
  `PUT /api/admin/clients/settings/stale-after-days`, `POST /api/admin/clients/connections/revoke-stale`
  (`{ profileId }`). The dashboard's single Remove has no confirmation (the row is already dead); "Remove all revoked and
  expired (N)" shows only when N > 0 and lists the rows.
- **Automatic removal.** `connections.auto_remove_days` (in `policy_settings`, default **30**, `0` = never; audited
  `policy.set_auto_remove_days`). The maintenance job `connection-removal` runs daily (04:00 London) and removes revoked
  or expired connections whose dead time is at least that many days ago: `revoked_at`, or `expires_at` for a connection
  that expired without being revoked. The auth prune no longer deletes grants (it used to, silently, 30 days after a
  revocation and one day after an expiry); only this sweep and the owner remove a connection, so there is always a
  tombstone.
- **Stale.** An active connection whose last use (its creation, if never used) is older than
  `connections.stale_after_days` (default **14**, `0` = never; audited `policy.set_stale_after_days`) gets a "stale"
  badge. Each profile table has "Revoke stale (N)", with a confirmation listing them; each revocation is audited
  `connection.revoke` with `via: 'stale'`.

## Tool-list caching (observed 10 November 2026)

Tool visibility (a scope change that hides or shows the write tools, or a change to `LK_READ_PROFILES` or
`LK_DRAFT_PROFILES`) changes the
next `tools/list`, but a client may keep its own copy. **claude.ai** keeps a copy of a connector's tool list: on 10
November 2026 a change showed only after the connector was disconnected and reconnected in claude.ai's settings, and
new chats alone were not enough (observed, not a guarantee). **ChatGPT:** Plugins, then the bridge, then Refresh. The
Clients & Access page says so too.

## Settings

The policy layer has no settings of its own now: `POLICY_PROPOSAL_EXPIRY_DAYS`, `POLICY_EXPIRY_SWEEP_SECONDS` and
`POLICY_PROPOSAL_RETENTION_DAYS` went with the proposals (W7a.5). The scope cache is fixed at one second at most
(`cacheMs`, 0 to 1000, in code). `LK_READ_PROFILES` and `LK_DRAFT_PROFILES` are on the Settings page
([tools.md](tools.md#settings)).

## Hiding the low-level tools (v2 B2, removed)

A profile's **show low-level and rarely used tools** switch hid the raw LegendKeeper tools (`lk_api_*`, `lk_op_*`,
`lk_upload_image`, `create_bare_resource`). They were withdrawn in W7a.2, and no current tool is marked low-level, so
LEFT-2 (#349) took the switch and its route off Clients & Access. A profile's stored flag stays and does nothing.

## Withdrawn in W7a

These parts of the old page described LegendKeeper writes, and went with them
([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): the proposal lifecycle and its approvals, the
proposal tools and settings; protected canonical facts and their canonical approval
(v2 C2a, [ADR 0032](adr/0032-set-facts-and-canon.md)); the page lifecycle guard (v2 C2c,
[ADR 0035](adr/0035-page-lifecycle.md)) and approval scope (C2d); timeline, map and board content on
Authoritative pages; write scope's direct writes, rails, the copy before a delete and LegendKeeper's Review and Revert
(v3 F3.4, F12; [ADR 0055](adr/0055-write-scope-review-revert-rails.md),
[ADR 0081](adr/0081-v3-f12-direct-writes-review-safety-net.md)); queued jobs asked again before each step; and the
upload and staging rules for LegendKeeper's asset library. Their text is in git history and in those ADRs.
