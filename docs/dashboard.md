# The owner dashboard and admin API

A single-page app at `/ui` and the JSON API behind it at `/api/admin`, with one live stream. They are for the owner
only. Code: `src/admin/` (API, stream, static files), `ui/` (the React app), `src/config/admin.ts` (settings). Tests:
`test/admin/`, `test/ui/`, and an opt-in browser smoke test in `test/e2e/`. Design choices are in
[ADR 0013](adr/0013-dashboard-and-admin-api.md), [ADR 0014](adr/0014-auth-pages-referrer-policy.md) and, for the
dashboard as it is since the wiki became primary, [ADR 0135](adr/0135-w4f-the-dashboard-and-reader-tidied-for-primary.md).
What the bridge is now: [now.md](now.md).

## Running it

| What                  | How                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build (server and UI) | `npm run build` (also runs `npm run build:ui`, which writes `ui/dist`)                                                                                     |
| Serve                 | `npm start`; the bridge serves `ui/dist` at `/ui`. Without a build, `/ui` says so (503) and the API still works                                            |
| UI development        | `npm run dev` (bridge on 8787), then `npm run dev:ui` (Vite on 5173, proxying `/api/admin` and `/oauth`); sign in on 8787 first                            |
| Tests                 | CI runs them all ([ADR 0118](adr/0118-ci1-checks-run-on-github-not-in-the-session.md)); locally, `npm run check:quick`, or `npx vitest run <files>`        |
| Browser tests         | `npm run test:e2e` (builds the UI, starts a real bridge, drives Chromium). If Playwright cannot find its browser, set `CHROMIUM_PATH` to a Chromium binary |

## The sidebar

The top of the sidebar is, in this order: **Overview**; **Read the wiki**; **Review** (with its unreviewed count);
**Workstreams**; **Enrichment**; **Wiki Questions** (with the count of questions waiting for you; unresolved points are
not questions and are not counted); **Feedback** (with its open count). Each count updates live and is labelled for
screen readers ("3 waiting", "2 open"). Every other page is in an expandable group; the code sorts the groups by name
and their pages by label (locale-aware, ignoring case), so a new page only needs its group named in `NAV`
(`ui/src/app.tsx`):

| Group              | Pages                                                  |
| ------------------ | ------------------------------------------------------ |
| Access & Account   | Account · Clients & Access                             |
| Backups & Recovery | Off-site copy                                          |
| Limits             | Request Budgets (not listed while the wiki is primary) |
| Monitoring         | Audit log · Tool calls                                 |
| Setup              | Maintenance Jobs · Projects · Settings                 |

The current page's group opens whenever the page changes. The owner's open and closed choices are kept in this browser
(`localStorage`, key `lkb-nav-open`); on a first visit only the current page's group is open. A closed group shows the
sum of its pages' counts. Each group header is a button (`aria-expanded`, `aria-controls`); the chevron does not
animate when reduced motion is asked for. Pages reached only from a parent page are listed in `SUB_PAGES`; a test fails
when a page module is neither routed nor listed there.

## Sign-in and safety

- **Only the owner session.** The credential is the cookie set by the owner sign-in. OAuth access tokens and personal
  access tokens are never read on `/api/admin` (the `Authorization` header is ignored), so a token that works at `/mcp`
  does nothing here. Unauthenticated API requests get a 401 JSON body with no `WWW-Authenticate` header.
- **Unauthenticated `/ui`** requests are redirected (303) to `/oauth/login?return_to=…` and come back afterwards. No
  dashboard bytes are served first. A session that ends while the page is open sends the page to sign-in (a 401 from the
  API, or the `unauthenticated` stream event).
- **Cross-site requests.** Any `/api/admin` request a browser labels `Sec-Fetch-Site: cross-site` or `same-site` is
  refused (`403 CROSS_SITE`), reads included. The session cookie is `SameSite=Strict`
  ([ADR 0062](adr/0062-dashboard-sessions-and-step-up.md)), so no navigation from another site carries it at all; this
  check is a second line.
- **CSRF.** Every state-changing request (anything but GET, HEAD, OPTIONS) needs the `Origin` header to equal the
  bridge's public URL (a missing or foreign one is refused: browsers always send it on `fetch` POSTs) **and**
  `X-CSRF-Token`, the HMAC bound to the session (`GET /api/admin/session` returns it). Neither is checked on reads.
- **Headers on `/ui`:** `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'
data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none';
base-uri 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, plus
  `Cross-Origin-Opener-Policy` and `-Resource-Policy: same-origin`. The bundle has no inline script or style and loads
  nothing from another host.
- **Every change is audited and evented.** Routes validate input and call `src/admin/actions.ts`, the owner command
  layer (`policy.commands`), the wiki's own services, or the runtime settings functions
  (`src/admin/runtime-settings.ts`). Each leaves an `audit_log` row (actor `owner`) or a revision of yours, and an event
  on the stream.
- **The step-up** ([ADR 0062](adr/0062-dashboard-sessions-and-step-up.md), narrowed by
  [ADR 0081](adr/0081-v3-f12-direct-writes-review-safety-net.md): the owner's ruling of 26 November 2026, "A code at
  sign-in is enough"). Signing in asks for the password and the authenticator code. After that, only the **credential
  changes** ask for a fresh code on the session, within the last **12 hours** (`AUTH_STEP_UP_WINDOW_SECONDS`, 5 minutes
  to 7 days; the dashboard shows the window the bridge reports): the owner's password, the authenticator (set up, reset
  or removed) and its recovery codes; connections (a profile made, deleted or its scope changed, the default scope
  changed, a connection moved to another profile, revoked or removed, the stale or inactive ones in bulk) and personal
  access tokens; a project's LegendKeeper API key (added, replaced or removed with its project); and the off-site
  copy's Google client, Drive sign-in, disconnection and encryption keys. The code is the authenticator's (or a recovery
  code), or the password when no authenticator is set up. Otherwise the answer is `403 REAUTH_REQUIRED`; the dashboard
  asks in one dialog and sends the change again ([auth.md](auth.md#managing-the-owner-account-from-the-dashboard-ops2)).
  A wrong code (`401 REAUTH_FAILED`) stays in the dialog, and a wrong current password (`401 WRONG_PASSWORD`) on the
  Account page is shown there; any other 401 means signed out. **Nothing else asks**: Review and Revert, answers and
  rulings, edits in the reader, settings other than credentials, budgets and floors, maintenance, the tool-call log, the
  feedback log and the off-site copy's settings and folders. The session, Origin and CSRF checks of every change still
  apply to all of them. The OAuth consent page keeps its own step-up, on the page itself, before a scope raise, a new
  profile above the default or a connection at scope `write` ([auth.md](auth.md#consent-and-profiles-chunk-2b)). The
  routes that ask are listed in `test/auth/stepup-routes.ts`, and `test/auth/stepup-inventory.test.ts` fails if any
  other route asks.
- **Sessions (ADR 0062).** A session lasts 30 days from its last use (each use renews it and its cookie), survives a
  restart, and ends at sign-out, at **Sign out everywhere** (the Account page: every session, this one included, and
  those already past their end), at a password change (the other sessions) or after 30 days unused. A link to the
  dashboard, Claude's consent page and Google Drive's return come from another site, which a Strict cookie does not ride
  on: each answers once (a top-level navigation only: never another site's image, fetch or frame) with a small page of
  the bridge's own, never framed, that opens the same address again from the bridge. When the live stream is refused,
  the dashboard checks its session once and, signed out, goes to the sign-in page instead of reconnecting.
- **What counts as a use (ADR 0062 amendment 1).** The owner's own actions and page loads. Not the dashboard's own
  requests: every request it sends without the owner's input carries `X-LKB-Background: 1` (a page's refresh timer, a
  reload for a live event or for the stream starting afresh, the session check after the stream drops, anything sent
  more than a minute after the owner's last key, click or touch), and opening the live stream is never one; the bridge
  checks such a request's session without moving its end or renewing its cookie. An idle open tab therefore ends 30
  days after the owner last used it.
- **One request at a time per address (ADR 0061 amendment 2).** A page that refreshes itself never sends a request
  while its previous one is still pending (that refresh is skipped), and leaving a page cancels what it was still
  waiting for. Two parts of a page asking for the same address share one request.
- **No secrets shown or logged.** An API key goes to the bridge once, from a write-only field; afterwards only its last
  four characters are shown. The authenticator secret (while it is set up) and recovery codes are in one response
  each, marked `shownOnce`. A new PAT is in the response to its creation only (`201`, `shownOnce: true`); only its
  hash is stored and nothing else returns it. Signed upload URLs, upload keys, headers, image bytes and
  credential-shaped fields are replaced by `[redacted]` in every error and stream payload (`src/admin/redact.ts`); very
  long values are shortened. Request logging keeps the path only (no query string).

## Overview

The **Overview** opens with the **Wiki** card: the wiki's name, since when it is primary, and what waits for you
(revisions not reviewed, questions waiting, open feedback entries, unreviewed images), each a link to its page. Under
it, when they apply: the advice to turn on the authenticator app, a problem with the encrypted secret store or a
difference between the env file and the store, the off-site copy's state (red when the connection is broken, no good
copy is younger than the staleness setting, or the last verify found problems; amber for a failed copy or an
unfinished set-up), low disk space, and projects that need attention. Then **Health** (whether LegendKeeper is
reachable with the project's key, the key's role and the plan). LEFT-2 (#349) took away the **Writing** card: it
counted writes to LegendKeeper in the last minute, which only `lk_draft` makes now.

**Last sweep** (on the Wiki card) shows how many pages the agent reviewed out of those handed out. Expand Reviewed,
Clean, Fixed, Asked or Left to see the pages, changes, questions and findings. "Last activity" means the agent has yet
to close the run. A finished run shows how many pages went unread. Opening Overview leaves the run and its
reservations alone. "Changed during review" links to edits that still need checking.

## Read the wiki

The reader, at `/ui/w/…` ([ADR 0119](adr/0119-w4a-the-reading-view-and-the-trials-loose-ends.md)): a surface of its own inside the dashboard,
with a reader's layout and no admin sidebar, for reading on a desktop and a phone. One date control in the header, in
the world's calendar, sets the date everything is shown as of, and is carried in the address. The browser's tab names
the page from the wiki's name ("Arkona", an entity's name as of the reader's date, "Search · Arkona"). Its pages
include search, browse, geography, documents, the chronology, the **Gallery**, timelines, maps and stories; where the
wiki is writable, the owner edits there too, each change one revision of yours on Review with Revert.

The reader's **Types** page (`/ui/w/types`, in the reader's menu) lists every type with its fields and what uses each;
you add types and fields and change them there, each change one revision of yours on Review with Revert
(`GET /api/admin/wiki/read/types`, `POST /api/admin/wiki/types/change`, `{operation, summary?}`). A change that would
leave facts that no longer fit (removing a field or a vocabulary value facts use, changing a field's kind) is refused
with the counts.

## Review

[ADR 0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md),
[ADR 0126](adr/0126-w4c5-review-for-the-wiki.md). **Review** lists every change to the wiki, newest first, for you to
look at afterwards. Nothing here reads LegendKeeper.

- **Revisions**: each with its author (an agent as "connection (profile)", "you", or the nightly sweep), its tool, its
  summary and the entities it touched; each opens to its changes (prose as word-level diffs, deletions struck through
  and insertions marked; facts as sentences; a large revision by its first changes and "…and N more"), its findings,
  its state, what it reverts and what reverted it. Revisions are **grouped** by workstream, then by connection, each
  group with its own **Mark reviewed**; runs of housekeeping revisions (formatting, spelling, link targets) are grouped
  and collapsed.
- **Filters**: Unreviewed (the default), Reviewed or All; by author; by entity (a name or an `e_…` id).
- **Mark reviewed** on one, or **Mark all reviewed** on the filtered set, after a confirmation; the set is compared by
  a fingerprint of its ids, and if it changed in the meantime nothing is marked and the page asks you to look again.
- **Revert** on every applied revision, a revert included, shows a preview first: what goes back, and what overlaps a
  later edit. Several can be reverted together. Where a later edit changed the same thing, the revert leaves a
  **question** with both versions (what the revert would put back, and what stands now): **Keep what stands now**, or,
  for a block, **Put the earlier version back**. Those questions are listed on the page too.
- **Open findings** ([ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md)): what the live
  checks found and left open (a fact outside its subject's life, prose against facts, a stale deduction, an identity
  copy that disagrees), each revision's under it too. **Dismiss**, with an optional reason, for one that is as you mean
  it: it is remembered and not raised again.
- A status line says what the page is doing ("Reverting r_…") and then how it ended. The page reloads on the stream's
  `wiki` event.

## Workstreams

**Workstreams** lists the wiki's workstreams (open, closed or all), each with who opened it, when, and its revisions,
questions and feedback; where the wiki is writable you can open one by its title. A workstream's own page shows its
hand-off, its decisions, its revisions, questions and feedback, the entities it touched and its history. Agents open
and close workstreams with `wiki_workstream` ([tools.md](tools.md#the-wikis-other-tools-w4-to-w5-fb-072)).

## Enrichment

**Enrichment** shows the enrichment work agents do with `wiki_enrichment`: the **open handouts** (a page handed to a
connection to enrich), which you can release one at a time or all of a connection's at once, their history unchanged;
and the **inferred records** from earlier enrichment workstreams, by workstream and type (enriched, covered unchanged,
in progress), with **Clear workstream inferences**. **Open checks** lists, for a type, the checks still open on its
pages.

## Wiki Questions

[ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md). **Wiki Questions** lists the wiki's
questions for the owner: an agent's `wiki_ask` (with its sides and context), a revert's overlap, a date a calendar
change could not keep. Unresolved points, what the canon has not established, are not questions: they are on each
entity's **Unresolved** tab ([ADR 0127](adr/0127-w4c6-unresolved-points-are-not-questions.md)). Nothing here reads or
writes LegendKeeper.

- **Open questions** (`GET /api/admin/wiki/questions?state=open|answered|all`): each with its kind, who asked, when, the
  records it names. Pick a side, or answer **in your own words**; tick **This settles canon: keep my words as a ruling**
  and give a line saying what it decides, and the answer becomes a ruling too
  (`POST /api/admin/wiki/questions/:question/answer`, `{answer, ruling?: {summary}, settles?}`; one revision by you,
  revertible, and reverting it opens the question again). A question about an unresolved point shows the point, and
  **My answer settles the point** (ticked unless you untick it) settles it with your answer in the same revision.
- **Answered**: the answers, with the rulings they became. Agents read them with `wiki_open_questions`. Expand a
  warning about reverted evidence to inspect the change, the revert and any overlap. Use **Set back** with a reason if
  the answer needs work again.

## Feedback

[ADR 0131](adr/0131-w4d4-a-feedback-log-in-the-bridge.md). **Feedback** is the feedback log: what agents found wrong
or hard in the bridge's tools (`wiki_feedback`), each entry (FB-001 …) one issue with its kind (defect, data loss,
ergonomics, documentation, schema request), severity (wrong or lost canon, blocks work, friction) and status
(observed, reproduced, fixed, retested, not a defect, won't fix). It is **never canon**: no revision makes or changes
an entry, and nothing here changes the wiki's content. It updates as agents report.

- **Entries** (`GET /api/admin/wiki/feedback?status=open|<status>&kind=&tool=&item=`): the open ones by default
  (observed and reproduced wait for you; fixed waits for an agent's retest), filtered by status, kind, tool or an item's
  uid.
- **An entry** (`GET /api/admin/wiki/feedback/:entry`): what was done (the tool and its arguments, secrets redacted),
  what happened, what was expected, its effect on canon, the workaround and the reporter's confidence; the items it is
  about, each opening in the reader; its notes; the build and tools version it was reported on. **Your note** with a
  **Status** (`POST /api/admin/wiki/feedback/:entry/note`, `{text, status?, fixedIn?}`): any status, and **fixed** with
  the version it was fixed in, so a retest knows what to test.
- **Changes made on your instruction**: an agent may set your statuses (fixed, not a defect, won't fix, duplicate of
  another entry) or edit an entry's title, kind, severity and items only with your own words from the conversation
  asking for it. The entry shows "set by <agent> on the owner's instruction: '…'" with the values before and after, and
  **Undo** puts them back (`POST /api/admin/wiki/feedback/:entry/changes/:change/undo`, itself recorded). A schema
  request settled by a type change names the revision that settled it.
- **Copy for a build brief** (`POST /api/admin/wiki/feedback/brief`, `{entries}`): the chosen entries (or all shown) as
  Markdown, copied to the clipboard.
- **On Google Drive, for build sessions** ([ADR 0148](adr/0148-ops5-the-feedback-log-on-google-drive.md);
  `GET /api/admin/wiki/feedback/export`): the bridge keeps the whole log as `LK-Bridge feedback log.md` (rewritten
  within a minute of a change), and the off-site runner uploads it, when it has changed, to the Drive folder
  `FEEDBACK_DRIVE_FOLDER` ("LK-Bridge feedback"), its own and never the encrypted copy's. The card shows the file's
  link, when it was last uploaded and written, and the last error in plain words. **Upload now**
  (`POST /api/admin/wiki/feedback/export/upload`) asks the runner to upload at once. While Google Drive is not
  connected it says so and links to the Off-site copy page; with `FEEDBACK_DRIVE_EXPORT` off it says so.

## Account

The **Account** page: the sessions and **Sign out everywhere**, the password, the authenticator app (QR code drawn in
the browser, recovery codes shown once) and the encrypted secret store's state
([auth.md](auth.md#managing-the-owner-account-from-the-dashboard-ops2)).

## Clients & Access

Connections, profiles and scopes ([policy.md](policy.md), [auth.md](auth.md)). Each profile has a **scope**, which
decides what its connections may do; a change applies to its connections at once.

- **Deleting a profile** (ADR 0081 amendment 6). Each profile row has a **Delete** button, enabled only while the
  profile has no active connection (move them to another profile or revoke them first; the bridge refuses a delete that
  would leave one, `PROFILE_IN_USE`, and one being set up on the consent page counts). It asks for the authenticator
  code like every other change to a profile, then for a confirmation naming the profile. The profile is hidden from the
  lists and pickers; the audit log (`profile.delete`) and revoked connections keep its id and label, and a revoked
  connection of a deleted profile is still listed, under "<label> (deleted)". The default token profile,
  `claude-code`, can be deleted too: the confirmation says "It will be recreated if a new personal access token or local
  client needs it", and so it is, at the default scope. A deleted label can be used again for a new profile.
- **Old connections** ([ADR 0033](adr/0033-removing-connections-replace-on-reconnect-and-operation-discovery.md)).
  Above the profile tables, "Remove all revoked and expired (N)" (only when N > 0, with a confirmation listing the
  rows), a **Remove** button on every revoked or expired row (no confirmation: the row is already dead, and the
  tombstone and the audit log keep the record), a **stale** badge on active connections unused for longer than the
  threshold, "Revoke stale (N)" per profile, and the two settings "Remove revoked and expired connections automatically
  after N days (0 = never)" (default 30; the `connection-removal` job, [maintenance.md](maintenance.md)) and "Mark a
  connection stale after N days" (default 14). Dates carry the year when it is not the current one. See
  [policy.md](policy.md#removing-connections-stale-connections-and-automatic-removal-adr-0033).

## Projects

The bridge knows the owner's LegendKeeper projects ([legendkeeper.md](legendkeeper.md)), though LegendKeeper is frozen
and only `lk_read` and `lk_draft` use them. A **project switcher** in the top bar chooses the project the
project-scoped pages show; the choice is kept per browser (`lkb-project` in local storage), and without one the default
project is shown. Every project-scoped route takes `?project=<name or id>` (default: the default project); an unknown
one is a `400 UNKNOWN_PROJECT`.

The **Projects** page lists every project with its flags, LegendKeeper id and name, whether its key is configured (the
variable's name or its last four characters, never the key) and valid, its status and reason, and its settings (since
LEFT-2, #349, only **Images: ChatGPT’s file source**; the sandbox's **Visible to agents** is below; the 33 settings
nothing read went, and a value still stored for one is kept but not shown). It
adds a project by checking a pasted key with LegendKeeper and then confirming it (stored encrypted), replaces a key
(same LegendKeeper project only), removes a project (its history is kept, read-only; never the project that holds the
wiki, which the page marks and the server refuses), **Check again** checks a key, **Make default** chooses the default
project (audited `project.make_default`; the env file's `LK_DEFAULT_PROJECT` overrides it, and the page says so), and
**Make read-only** is switched with a confirmation, audited: while it is on, every write an agent sends to the project
is refused at once, uploads included, and the owner's own changes, Revert among them, still work
([policy.md](policy.md#a-read-only-project); DASH-4, issue #326).

**One world (P1, [ADR 0095](adr/0095-p1-test-world-background-sandbox.md)).** The test world is a sandbox kept in the
background, so the dashboard shows one world: the project switcher, the Overview, the budgets and the live events
leave it out, and with no project chosen the dashboard never defaults to the sandbox. The sandbox flag is shown but
only set from the server's shell (`npm run projects`). The **Projects** page ends with a small section, **Test world
(sandbox, background)**: the project's name, its sandbox status, when the sandbox tooling last used it ("never" until
then) and its controls. Its switch **Visible to agents** (the project setting `visibleToAgents`, off by default, only
for a sandbox project) lets agents see and use the test world for a while, for a rehearsal you ask them to run. It is
audited (`project.set_setting`, with the old and new value), the time it was switched on is shown beside it, and
**while it is on, a notice on every page says so** and links to the switch.

## Tool calls

[ADR 0045](adr/0045-tool-review-and-the-tool-call-log.md). **Tool calls** shows which tools each assistant actually
called, so you can see how ChatGPT and Claude use the bridge without copying transcripts. It is for you only: no tool
lists or names it for agents.

- **A row per call:** when; the **connection** and the **profile** with its scope at the time; the **tool** and the
  project the answer named; a short summary of the **arguments**; the **outcome** (Success, or Error with its code); how
  long it took; the request **budget** it used. A row from before W7a.5 may still say Proposal captured, Waiting or
  Queued, marked "before W7a", until retention removes it; no filter offers those any more (LEFT-2, #349).
- **Names and sizes, never content.** An argument shows as `markdown (1204 chars)`, `facts (3 keys)`,
  `items (12 items)`. Its value is shown only for booleans, numbers and a short list of reference arguments (`page`,
  `mode`, `section`, `query`, `status`, `type`…). Page text, fact values, images, upload ids, versions and URLs never
  reach the log. Click a row for the size of the answer.
- **What it records that other pages cannot:** calls the MCP layer refuses before any tool runs, with these codes:
  `INVALID_ARGUMENTS` (an assistant inventing arguments), `TOOL_NOT_FOUND` (a tool name that does not exist),
  `READ_ONLY_CONNECTION` (a write from a `read` profile) and `MISSING_SCOPE`. Tool errors carry the tool's own code.
- **Filters:** connection, tool, outcome (including "anything but success", the quickest way to find stumbles), error
  code, and time (last hour, 24 hours, 3 days, 7 days). **Newer** and **Older** page through 100 at a time.
- **Retention:** 7 days by default, a setting on the page (0 to 90 days; **0 switches recording off** and removes what
  is kept). It applies at once and is audited (`policy.set_toolcalls_retention`). Old rows are removed by the log
  itself.
- Recording never affects a call: if it fails, the bridge logs it once and the call carries on.

## Off-site copy

The **Off-site copy** page ([ADR 0043](adr/0043-google-drive-offsite-copy.md), the one-off Google set-up in
[drive-setup.md](drive-setup.md)) sets up and watches the encrypted copy on Google Drive: the wiki's and the bridge's
nightly database copies, the wiki's images and the kept LegendKeeper snapshot. The copy is made by a separate service
on the server (`lk-bridge-offsite.service`, with rclone, [maintenance.md](maintenance.md#the-off-site-copy)); the page
writes its requests and shows what it recorded, refreshing itself every few seconds while a run is going.

- **Database copies on the server**: the nightly and pre-deploy copies `deploy/backup.sh` keeps in `BACKUP_DIR`
  (default `backups/` next to the database), newest first, with their age and size, and a warning when the newest
  nightly copy is more than 36 hours old or there is none. The card shows even when the off-site copy is not running.
- **Google Drive**: the connection's state (**Connected**, **Needs reconnecting** in red with the reason, or **Not
  connected**), the Google account's name and email, the **redirect URI** to register at Google (with a copy button),
  and the saved client (its ID, and the secret's last four characters only). **Save the client** (kept in the encrypted
  secret store, never in the env file), **Connect Google Drive** / **Reconnect** (Google's sign-in, then back to this
  page), **Check the connection** (one token refresh now) and **Disconnect** (revokes the access at Google and deletes
  the saved sign-in; the files on Drive stay).
- **Encryption keys**: whether they are set, when, and how (generated or entered); never the keys. **Generate keys**
  shows a password and a salt **once**, with the warning that without them the Drive copy cannot be restored; they are
  saved only after you type their last 6 characters. **Enter my own** takes your own (at least 16 characters each,
  typed twice). When a copy already exists, changing them warns first: the next copy is a fresh full upload into a new
  folder.
- **Copies**: the last copy (when, trigger, size, files, duration, result, rclone's exit code and version, and why it
  failed), the last good copy, the **next scheduled copy**, and **Copy now**. When the last copy went without its fresh
  database copy, **Fresh database copy: Missed** with the reason in full.
- **Verify**: the last verify's result and its **findings** (missing or corrupt pieces, an unreadable manifest, a bad or
  missing database copy, in red), the history, the next monthly verify, and **Verify now** (after a first copy).
- **Drive folder**: where the copy is (`LK-Bridge backups/<server>/copy-<n>`), old folders kept after a key or folder
  change with **Delete** (to Drive's bin), and **Use this folder** when a copy was refused because the folder holds a
  copy this database did not make.
- **Settings**: the folder, the daily copy's time (London), how long removed pieces stay in `deleted/` (30 days), the
  bandwidth limit, parallel transfers, the monthly verify (on or off, day, time, sample percentage and minimum), and the
  Overview's staleness warning (2 days).
- **Runs**: every copy, verify and folder deletion. Each time the page reads the runs it checks the process of every
  run marked running ([ADR 0115](adr/0115-ops3-flagless-deploys-and-processes-that-tell-the-truth.md)): one whose process has gone is
  marked **Interrupted** there and then; one stopped with Ctrl-Z shows **Frozen**, with since when and the command that
  ends it.
- Links to [drive-setup.md](drive-setup.md) and the runbook's
  [disaster recovery](runbook-deploy.md#disaster-recovery-from-google-drive).

Saving the client, connecting, disconnecting and setting keys (the credentials) ask for the step-up if you have not
given it within the window; changing the settings, deleting an old folder and using an existing folder do not. Every
action is audited (`offsite.*`), never with a value.

**Admin API**: `GET /api/admin/offsite`, `GET /offsite/backups`; `PUT /offsite/client`, `POST /offsite/connect`,
`POST /offsite/disconnect`, `POST /offsite/check`; `POST /offsite/keys/generate`, `POST /offsite/keys/confirm`,
`PUT /offsite/keys`; `PUT /offsite/settings`; `POST /offsite/copy`, `POST /offsite/verify`;
`POST /offsite/folders/:generation/delete`, `POST /offsite/adopt`. Google's answer arrives at
`GET /admin/drive/callback` (outside `/api/admin`, because it is a navigation from Google), which redirects to
`/ui/offsite`.

## Request Budgets

Each project's governor keeps LegendKeeper's request budget ([legendkeeper.md](legendkeeper.md)). While the wiki is
primary the page is not in the sidebar and the Overview shows no budget, because almost nothing is sent to
LegendKeeper; it is still at `/ui/budgets`. It shows each tier's gauge and 24-hour history, drawn from the
`budget-sampler` job's samples ([maintenance.md](maintenance.md)); the project tier observed against the model;
**Waiting for budget**, with a sentence per waiting class saying why it waits; the **Learned operation limits**
([ADR 0047](adr/0047-learned-operation-limits.md): limits LegendKeeper reports for a group of operations, which pace
only that group); and the **Reserve floors** for the minute and hour tiers and for the day
([ADR 0074](adr/0074-v3-f9-the-bulk-class-p4.md)), saved at once (`PUT /budgets/reserve-floors`,
`PUT /budgets/reserve-day-floors`) and also on the Settings page. **All projects** shows every project side by side.

## Maintenance Jobs

The scheduled housekeeping jobs, their schedules, last runs and **Run now**, and the **Database** card: see
[maintenance.md](maintenance.md). A run made by the old job engine no longer links to its `/jobs/…` page, which went
with the engine (LEFT-2, #349).

## Settings and when they apply

Since v3 F8 ([ADR 0073](adr/0073-v3-f8-every-setting-on-the-dashboard.md)) the Settings page lists **every setting the
bridge reads**, from the settings registry (`src/config/registry.ts`), one section per group (General; Images and
uploads; Governor and budgets; Audits and automation; Chronology; Wiki; Dashboard and auth; Per-project settings;
Server (bootstrap); Secrets), with a search box over labels and variable names. Each setting shows its label and
variable, a description, its effective value in its display unit (bytes as MB or GB, milliseconds as seconds, counts
as they are), where that value comes from (default, environment, or _saved here_), its range and default, and how a
change applies:

- **Precedence**: a value saved here wins over the environment's, which wins over the default. It is applied where
  the configuration is loaded (`src/config/effective.ts`, at start), so every component sees the effective value.
- **Applies at once** (`now`): read on each use (`src/config/live.ts`), so a change works immediately.
- **Applies at the next restart** (`next_start`): built into a component at start; shown _pending restart_ with the
  value running now until then.
- **Changed on the server** (bootstrap): could stop the bridge starting, or is fixed by systemd, the filesystem or the
  reverse proxy, or is read before the database opens (the list and the reasons are in ADR 0073). Shown with its value
  and "Change on the server: the env file, via env-sync"; the API refuses an edit (`SETTING_BOOTSTRAP`).
- **Secrets** (keys, tokens, signing keys, password and authenticator material): the name and _set_ or _not set_
  only, with a link to where each is managed (the Projects page, the Account page, or env-sync). No route returns a
  value.
- **Per project** (the Projects page's settings): listed with their defaults and a link.

**Edit** (validated against the registry: range, whole numbers, choices, and every loader that reads the setting, so a
rule between two settings is checked too; an amount in the display unit must convert exactly) and **Reset** (back to
the environment's value, or the default) ask for confirmation. Every change is in **Recent changes** with its old and
new value and source (`settings.config`, `settings.config_reset`).

The reserve floors, the day floors, the tier limit overrides and the contact email keep their own stored keys
(`dash.reserve_floors`, `dash.reserve_day_floors`, `dash.tier_limits`, `dash.contact_email`) and routes. The floors
apply at once (and at every start); the tier limits at the next start. Every other value is stored as
`dash.cfg.<KEY>`. A stored value that no longer loads with the environment is left out at start and named at the top
of the page.

**List settings layered over their defaults** ([ADR 0100](adr/0100-c1-2-layered-list-settings.md)). A list setting is
stored as your changes to the built-in defaults (`{"add":[{"value":…,"note":…}],"remove":[…]}`), never as a copy, so a
default added in code reaches you at once. Each has three parts on the page:

- **Built-in defaults**, each with **Remove** / **Restore**;
- **Your additions**, each with its note (optional, free text), editable and removable, and a form to add one (a
  pattern that does not compile is refused, naming it);
- **New since you last looked**: defaults added or changed in code since you last saved or acknowledged the setting,
  highlighted, with **Acknowledge**. The Settings entry in the navigation carries a badge while any are
  unacknowledged.

**Save changes** stores only the additions and removals (`PUT /settings/config/:key/list`, confirmed; audited
`settings.config`). The **effective list** (the defaults less your removals, then your additions, de-duplicated) is
shown in full, read-only. A plain list in the environment is read as the full list it is, with a note that new
defaults do not reach it.

**A changed default under your value.** For a setting you saved here whose built-in default has since changed, the
page says "The default changed from X to Y since you set this" until you **Acknowledge** it (`settings.acknowledged`).
Your value still applies.

### Restart the bridge

The **Restart the bridge** card says how many settings are pending a restart. Its button (a confirmation) runs the
SIGTERM stop the bridge already has: no new tool calls or requests (answered 503 `BRIDGE_RESTARTING`), waits ended,
HTTP and the database closed; then the process exits with code **75**, which systemd restarts (`Restart=on-failure`;
75 is not a clean exit). The log says "restart requested by the owner" before the exit, and the next start records
`bridge.restarted` ("restarted at the owner's request"), which the card shows. Outside systemd (no `INVOCATION_ID` in
the bridge's environment) the button is disabled and says why. Optionally, `RestartForceExitStatus=75` in the unit's
`[Service]` section restarts it whatever `Restart=` says ([runbook-deploy.md](runbook-deploy.md)); the button works
without it.

## Audit log

**Audit log** lists every audited change, newest first, with its actor, action, target and the values before and
after (`GET /api/admin/audit`).

## Admin API

All under `/api/admin`, JSON in and out, errors as `{ "error": { "code", "message" } }`. Routes marked † take
`?project=`; routes marked ‡ need the step-up within the window, as do the connection and token routes (the full list:
`test/auth/stepup-routes.ts`).

| Area        | Routes                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session     | `GET /session` (user, CSRF token, version)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Overview †  | `GET /overview` (the Wiki card, health, security, off-site and disk advice, projects that need attention; `?refresh=true` checks LegendKeeper again, otherwise cached for a minute)                                                                                                                                                                                                                                                                                |
| Wiki        | Under `/wiki/…` (`src/admin/routes/wiki*.ts`): the reader's reads and the owner's edits (`/wiki/read/…`, `/wiki/edit/…`), the Gallery and its bin (`/wiki/gallery/…`), types (`/wiki/types/change`), revisions and Review (`/wiki/revisions`, `/wiki/review`, `/wiki/revert-preview`), findings, questions, feedback, workstreams and enrichment                                                                                                                   |
| Budgets †   | `GET /budgets`, `GET /budgets/all`, `PUT /budgets/reserve-floors`, `PUT /budgets/reserve-day-floors`                                                                                                                                                                                                                                                                                                                                                               |
| Access      | `GET /clients`, `POST /clients/profiles`, `PUT /clients/profiles/:id/scope`, `DELETE /clients/profiles/:id`, `PUT /clients/default-scope`, `PUT /clients/connections/:id/profile`, `POST /clients/connections/:id/revoke`, `POST /clients/connections/:id/remove`, `POST /clients/connections/remove-inactive`, `POST /clients/connections/revoke-stale`, `POST /clients/pats`, `PUT /clients/settings/auto-remove-days`, `PUT /clients/settings/stale-after-days` |
| Settings    | `GET /settings`, `PUT /settings/tier-limits`, `PUT /settings/contact-email`, `GET /settings/config`, `PUT /settings/config/:key`, `PUT /settings/config/:key/list`, `POST /settings/config/:key/acknowledge`, `POST /settings/config/:key/reset`, `GET /settings/attention`, `POST /bridge/restart`, `GET /audit`                                                                                                                                                  |
| Maintenance | `GET /maintenance`, `GET /maintenance/:id`, `POST /maintenance/:id/enable\|disable\|run`, `PUT /maintenance/:id/schedule`, `GET /maintenance/database`, `POST /maintenance/database/measure` ([maintenance.md](maintenance.md#admin-api-owner-session-origin-and-csrf-as-everywhere))                                                                                                                                                                              |
| Projects    | `GET /projects`, `PUT /projects/:name/read-only` (`{ value, confirm: true }`), `POST /projects/:name/verify`, `POST /projects/:name/default`, `PUT /projects/:name/settings` (`{ key, value }`), `POST /projects/check` (`{ name, apiKey }`) ‡, `POST /projects/:name/key/check` (`{ apiKey }`) ‡, `POST /projects/confirm` (`{ checkId, confirm: true }`) ‡, `POST /projects/:name/remove` (`{ confirm: true }`) ‡                                                |
| Account     | `GET /security`, `POST /security/reauth` (`{ totp }` with the authenticator, else `{ password }`), `POST /security/sessions/revoke-all` (`{ confirm: true }`; Sign out everywhere, no step-up), `POST /security/password` (`{ currentPassword, newPassword }`) ‡, `POST /security/totp/enrol` ‡, `POST /security/totp/confirm` (`{ code }`) ‡, `POST /security/totp/remove` (`{ confirm: true }`) ‡, `POST /security/recovery-codes` (`{ confirm: true }`) ‡       |
| Off-site    | Under `/offsite/…` ([above](#off-site-copy))                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Tool calls  | `GET /tool-calls` (filters `principalId`, `profile`, `tool`, `outcome`, `code`, `project`, `sinceMinutes`; paging `limit` (≤ 500) and `before`, answered with `nextBefore`; also the filter choices and the retention), `PUT /tool-calls/retention` (`{ days: 0-90, confirm: true }`; audited)                                                                                                                                                                     |
| Stream      | `GET /stream` (Server-Sent Events)                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Confirmations are part of the contract, not only the UI: raising a scope without `confirmRaise: true` is a `409
CONFIRMATION_REQUIRED`, and every settings and reserve-floor change needs `confirm: true`.

## Stream

`GET /api/admin/stream` carries the policy layer's events (`policy`), the wiki's (`wiki`: a revision applied or
reverted, a finding or question opened or closed, with the wiki's slug;
[ADR 0126](adr/0126-w4c5-review-for-the-wiki.md)), the projects' (`project`: a project's status or flags changed), the
governor's (`throttled`, `budget-wait`) and a `budget` snapshot every 2 seconds, holding every project's (`projects`,
by LegendKeeper id). Events about one project carry its id, and the project-scoped pages ignore other projects'
events. Each frame's data is `{ "at": <ms>, "data": … }`.

- **Heartbeats** are real `heartbeat` events every 15 s (`ADMIN_STREAM_HEARTBEAT_SECONDS`), so a page can tell a dead
  connection from a quiet one. Each tick also re-checks the session: a signed-out dashboard gets `unauthenticated` and
  the stream ends.
- **Reconnection.** Replayable events have ids `<boot>-<n>`; the last 500 are kept (`ADMIN_STREAM_REPLAY_EVENTS`). A
  browser that reconnects sends `Last-Event-ID`: if that position is still held, it gets `hello` with `resumed: true`
  and the missed events; otherwise `resync` (after a restart, or too long away), and the page reloads what it shows.
  `budget` and `heartbeat` carry no id and are not replayed. The page also reopens a stream that missed three
  heartbeats.

## Settings (environment)

| Variable                         | Default | Meaning                                                  |
| -------------------------------- | ------- | -------------------------------------------------------- |
| `ADMIN_STREAM_HEARTBEAT_SECONDS` | 15      | Heartbeat interval of the stream                         |
| `ADMIN_STREAM_REPLAY_EVENTS`     | 500     | Events kept for reconnection                             |
| `ADMIN_BUDGET_PUSH_SECONDS`      | 2       | How often a budget snapshot is pushed to open dashboards |

## Behind Caddy

The stream sends `X-Accel-Buffering: no` and `Cache-Control: no-transform`; Caddy's `reverse_proxy` streams without
buffering by default. Keep it that way (no `encode` of `text/event-stream`).

## Tests

- `test/admin/auth.test.ts`: every registered route rejects no credentials, an OAuth token and a PAT (both valid at
  `/mcp`), and every state-changing route rejects a missing or wrong CSRF token and a foreign or missing Origin. The
  route list is collected from Fastify, so a new route is covered automatically.
- `test/admin/actions.test.ts`: each action reaches its command or control and leaves one audit row and one event.
- `test/admin/stream.test.ts`: events arrive; replay, resync, heartbeats, sign-out, no secrets in events.
- `test/admin/ui.test.ts`, `data.test.ts`: redirect and return, headers, static files and traversal, every read route,
  redaction, PAT shown once and never logged.
- `test/admin/w4*` and `w5*`, `wiki-*.test.ts`: the wiki's routes (reader, edits, Review, Gallery, timelines, maps).
- `test/ui/`: each page with mock data; scope-raise and settings confirmations; a PAT shown once; the sidebar; and
  `e2e.test.tsx`, the real bridge with the real dashboard code in jsdom.
- `test/e2e/`: Chromium against the built dashboard under the real CSP (sign-in and return, live pages, a token, a
  phone-sized dark layout).
