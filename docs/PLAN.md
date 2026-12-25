# LK-Bridge — Development Plan (v1)

> **History.** This is the plan of the first bridge, a LegendKeeper API bridge with a job engine. Its main body and many of
> amendments 13 to 40 describe features withdrawn in W7a ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)).
> It is kept whole as the record. For the bridge as it is now, read [now.md](now.md); the wiki's plan is
> [PLAN-v4.md](PLAN-v4.md).

**Repository:** `github.com/Airwolf1221/LK-Bridge` (currently empty, and **public**)
**Target host:** your Ubuntu server (SSH via PuTTY)
**Upstream:** LegendKeeper REST API v3 (`https://www.legendkeeper.com/api/v3/...`), OpenAPI 3.0.0, SDK `@legendkeeper/sdk` 4.1.0
**Consumers:** Claude (claude.ai web/desktop/mobile as a custom connector) and Claude Code (CLI)
**Plan date:** 6 November 2026

---

## 0. Summary

LK-Bridge v1 is a single Node.js/TypeScript service that does four jobs:

1. **Speaks the whole LegendKeeper v3 API.** All 89 operations are wrapped, schema-validated and sent through one client.
2. **Governs the rate budget.** Every call goes through a central governor that models all six LK rate tiers, the `createMany` item budget and the upload tier. It enforces priorities and headroom, so no agent or job can exhaust the project's budget by accident.
3. **Runs work as jobs.** Multi-step or long work runs as persistent, resumable jobs, executed by a bounded pool of **concurrent writers** with per-document locking and optimistic concurrency (`If-Match`).
4. **Exposes all of this over MCP**, behind a Claude-compatible OAuth 2.1 server. A **dashboard UI** shows jobs, errors, budgets and writers. It also has placeholder pages for maintenance jobs and repository mappings, so they're ready for later work.

The low-level API surface is deliberately put behind a small set of **meta-tools**: list, describe, call. The 89 operations don't take over the agent's tool list. That leaves the "main" tool slots free for the intention-level tools you'll specify later.

The work splits into **9 Claude Code sessions (chunks)**. Section 11 gives each one's model and effort level.

---

## 1. What the LegendKeeper v3 API actually offers (established facts)

### 1.1 Basics

| Item | Fact |
|---|---|
| Base URL | `https://www.legendkeeper.com`, routes under `/api/v3` |
| Auth | `Authorization: Bearer <project API key>`. Create the key in *Project Settings → Developers → API Keys*. The secret is shown once. |
| Key scope | One key = one project. Role is `MEMBER` (default) or `ADMIN`. The key acts with the **lower** of its own role and its creator's current role. A key used on another project gets `403 WRONG_PROJECT`. |
| Plan | The project owner must be on a **paid plan** (a trial doesn't count). Otherwise every request gets `402 PAID_PLAN_REQUIRED`. |
| Response contract | A single object comes back bare. A collection comes back as `{ data, hasMore, nextCursor }`. A delete returns `204`. |
| Errors | `{ message, code, requestId, errors? }`. `code` determines the status. Branch on `code`, never on `message`. |
| Request IDs | Every response has `x-request-id`. You can supply your own if it matches `^[A-Za-z0-9._-]{1,64}$`. |
| Idempotency | Every POST accepts `Idempotency-Key` (1–255 chars, `A-Za-z0-9._-`). The response is stored for 24 h. A replay returns `Idempotent-Replay: true`. A replay while the original is still running gets `409 IN_PROGRESS`. The same key on a different body gets `409 IDEMPOTENCY_KEY_REUSED`. 400/401/403/404, 5xx, 429 and bodies over 64 KB are *not* stored. |
| Optimistic locking | Documents, boards and calendars carry an opaque `version` (also sent as `ETag`). Send it as `If-Match`. A stale version gets `412 VERSION_MISMATCH`. **A write without `If-Match` silently overwrites edits made since your read.** |
| Client-chosen IDs | `createResource`, `createLane`, `createEvent` and `createFeature` accept your own `id`: a cuid2, 8 or 24 chars, lowercase letter first. This is the real re-sync mechanism; idempotency keys expire after 24 h. |
| Field limits | Each request field declares `maxLength`/`maxItems`/`maxProperties`. Nesting is limited to 64 levels. Bodies over 1 MB get a plain-text `413`. Documents that grow too large get `422 DOCUMENT_TOO_LARGE`. |

### 1.2 Rate limits (API keys)

| Tier | Window | Limit |
|---|---|---|
| Writes (POST/PUT/PATCH/DELETE), per key | 1 min | **120** |
| Writes, per key | 1 h | **3,000** |
| All requests, per key | 1 min | **300** |
| All requests, per key | 1 h | **6,000** |
| All requests, per key | 1 day | **60,000** |
| All requests, **per project across all keys** | 1 h | **12,000** |
| `createManyResources` *items* (≤100 per call, call = 1 write) | 1 min / 1 h | **600 / 6,000** |
| Upload tier (`UPLOAD_RATE_EXCEEDED`) | ? | **Explicitly unresolved.** The spec names the tier but publishes no numbers. |
| Asset routes (not in the spec; observed 16 November 2026) | 1 min | **About 20** (asset folders, image uploads, image assets) and **about 60** (asset deletes). Learned per operation group, never applied to other writes (§5.1, ADR 0047); the sandbox probe LIM1 records the exact figures. |

The order in which tiers are consumed is: write-minute → write-hour → key-minute → key-hour → key-day → project-hour. Reads skip the write tiers.

Headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` (Unix seconds). They report **only the tightest tier**, not all six. A `429` adds `Retry-After` (seconds). Requests refused before they're counted (400 schema errors, 401, 402, 403, 405) carry no rate headers.

**Necessary deduction:** the bridge can't learn every tier's state from the headers alone. It has to keep its own sliding-window counters for all tiers, and use the headers (and 429s) to correct them.

**What this means for Baisheng in practice.** The export holds 3,498 resources and 3,523 documents.

| Task | Cost | Minimum time at the limits |
|---|---|---|
| List the full resource tree (100 per page) | ~35 reads | Trivial |
| Read every document's blocks once | ~3,523 reads | At least 12 min (300/min), and over half the key-hour budget |
| Rewrite all 778 Character pages | ~778+ writes | At least 6.5 min (120/min) |
| Create resources in bulk with `createMany` | 100 per write | 600 items/min, 6,000/h |

### 1.3 The complete operation inventory (89 operations)

Every path is relative to `/api/v3`. `{p}` = `projects/{projectId}`, `{r}` = `resources/{resourceId}`, `{d}` = `docs/{documentId}`.

**Projects (2):** `listProjects` `GET /projects` · `getProject` `GET /{p}`

**Resources (10):** `listResources` `GET /{p}/resources` (cursor, limit 1–100, default 50; `parentId`) · `createResource` `POST /{p}/resources` · `createManyResources` `POST /{p}/resources/batch` · `getResource` `GET /{p}/{r}` · `updateResource` `PATCH /{p}/{r}` · `deleteResource` `DELETE /{p}/{r}` (`cascade`) · `moveResource` `POST /{p}/{r}/move` · `restoreResource` `POST /{p}/{r}/restore` · `createResourceFromTemplate` `POST /{p}/resources/from-template` · `saveResourceAsTemplate` `POST /{p}/{r}/save-as-template`

**Templates (1):** `listTemplates` `GET /{p}/templates`

**Documents (9):** `listDocuments` · `createDocument` · `getDocument` · `updateDocument` · `deleteDocument` · `restoreDocument` · `assignBlockIds` · `getDocumentBlocks` `GET …/{d}/blocks` · `replaceDocumentBlocks` `PUT …/{d}/blocks`

**Blocks (19):**
- Single blocks: `insertBlock` · `getBlock` · `replaceBlock` · `updateBlock` · `deleteBlock` · `moveBlock`
- Key-value rows on a block: `listBlockRows` · `createBlockRow` · `updateBlockRow` · `deleteBlockRow`
- Infobox properties: `listBlockProperties` · `createBlockProperty` · `getBlockProperty` · `updateBlockProperty` · `deleteBlockProperty`
- Infobox property rows: `listBlockPropertyRows` · `createBlockPropertyRow` · `updateBlockPropertyRow` · `deleteBlockPropertyRow`

**Properties, the sidebar (9):** `listProperties` · `createProperty` · `getProperty` · `updateProperty` · `deleteProperty` · `listPropertyRows` · `createPropertyRow` · `updatePropertyRow` · `deletePropertyRow`

**Timelines (10):** `listLanes` · `createLane` · `getLane` · `updateLane` · `deleteLane` · `listEvents` (paged) · `createEvent` · `getEvent` · `updateEvent` · `deleteEvent`

**Map features (5):** pins, labels, regions, paths and folders. `listFeatures` (`type` filter) · `createFeature` · `getFeature` · `updateFeature` · `deleteFeature`

**Boards (6, tldraw 3.9 records):** `getBoardContent` · `replaceBoardContent` · `listBoardShapes` (`pageId`) · `createBoardShapes` · `updateBoardShapes` · `deleteBoardShapes` (`POST …/board/shapes/delete`)

**Assets (7):** `listAssets` (paged, `folderId`) · `createAssetFolder` · `createImageUpload` (step 1: signed `uploadUrl`) · `createImageAsset` (step 2: `uploadKey`) · `getAsset` · `updateAsset` · `deleteAsset`

**Calendars (4):** `listCalendars` · `createCalendar` · `updateCalendar` (PUT = replace; built-in calendars refuse it) · `deleteCalendar`

**Tags (1):** `listTags` · **Search (1):** `search` (`q` up to 500 chars, `limit` up to 100, default 32, one page only)

**Members and invites (5):** `listMembers` · `inviteMember` · `removeMember` · `listInvites` · `revokeInvite`

**Not in v3, so the bridge can't offer them:** webhooks or change feeds, bulk export, history or revisions.

**Necessary deduction:** every "what changed?" capability, such as maintenance sweeps or mapping refreshes, has to come from polling and from the bridge's own write journal.

### 1.4 Details that matter for correctness

- A new resource starts with one `blank` document named `Main`. The first write decides its type: blocks make it a page, features make it a map, board records make it a board, a lane makes it a timeline.
- **`unsupported` blocks** are content the block model can't express. They must be echoed back by `id` in `replaceDocumentBlocks`, **or they're deleted.** The bridge must enforce this; it's the single biggest data-loss risk.
- Legacy documents need one `assignBlockIds` call before their blocks can be addressed. Duplicate ids in legacy documents give `409 AMBIGUOUS`.
- Images only accept the `url` of an image asset **in the same project**. `data:` and `blob:` URIs are rejected. Uploading takes two steps plus a `PUT` to a signed URL, which isn't an LK API call.
- `deleteResource` returns `409 HAS_CHILDREN` unless you pass `cascade=true`. Deletes are soft, and `restoreResource`/`restoreDocument` exist.
- Templates live under the reserved virtual parent `templates`. Only ADMIN can create there.
- **Necessary deduction:** the bridge's key should be ADMIN, created by you as owner. A MEMBER key can't touch templates, top-level content or members.
- `INSUFFICIENT_SCOPE` and `FEATURE_UNAVAILABLE` exist in the error catalogue, but no scopes are documented. **Explicitly unresolved.** Handle them as non-retryable and surface them clearly.

---

## 2. Requirements → design mapping

| Your requirement | Where it lives |
|---|---|
| Support everything LK offers at low level | §4 Operation Registry. All 89 ops are generated from the OpenAPI spec, with a CI drift check. |
| Contextual awareness of LK rate limits | §5 Rate Governor, plus a budget footer on every MCP result, plus `bridge_budget` / `bridge_estimate` tools |
| Low-level calls available but not the main calls | §7 MCP tool surface: low-level ops sit behind the `lk_api_*` meta-tools. The main tools are reserved for future intention-level work. |
| UI: active jobs, errors, budgets, concurrent writers (**priority**) | §8 pages 1–4, fully functional in v1 |
| UI: maintenance jobs, repository mappings (**future**) | §8 pages 5–6: data model, API and empty-state UI only |
| GitHub repo | §10, chunk 0 |
| Deploy to your Ubuntu server, and let Claude use it | §9 deployment runbook, chunk 7 |
| Chunking, plus model and effort per chunk | §11 |

---

## 3. Architecture

```
                    ┌─────────────────────────────── Ubuntu server ───────────────────────────────┐
 claude.ai / ──TLS──▶ Caddy (443, auto-HTTPS) ──▶ LK-Bridge (Node 24 LTS, 127.0.0.1:8787)          │
 Claude Code        │   /mcp            ─────────▶ MCP transport (Streamable HTTP)                 │
                    │   /.well-known/*  ─────────▶ OAuth 2.1 AS + protected-resource metadata      │
 You (browser) ─────▶   /oauth/*        ─────────▶ authorize / token / register / login            │
                    │   /ui, /api/admin ─────────▶ Dashboard (SPA + admin JSON API + SSE stream)   │
                    │                                   │                                          │
                    │        ┌──────────────────────────┴───────────────────────────┐              │
                    │        │ Tool layer  →  Job Engine  →  Writer Pool + Doc Locks │              │
                    │        │                     ↓                                 │              │
                    │        │            Operation Registry (89 ops, zod-validated) │              │
                    │        │                     ↓                                 │              │
                    │        │   LK Client (SDK, custom fetch) → Rate Governor ──────┼──HTTPS──▶ LegendKeeper
                    │        └───────────────┬──────────────────────────────────────┘              │
                    │                        ▼                                                     │
                    │       SQLite (WAL) /var/lib/lk-bridge/bridge.db                              │
                    │       jobs · steps · errors · budget_samples · write_journal · oauth · config │
                    └─────────────────────────────────────────────────────────────────────────────┘
```

### 3.1 Stack choices (with reasons)

| Concern | Choice | Why |
|---|---|---|
| Runtime | **Node 24 LTS**, TypeScript (strict), ESM | The LK SDK needs Node ≥ 20. One language across the bridge, UI and SDK. |
| HTTP server | **Fastify 5** | Fast, schema-first, good plugin model for the separate `/mcp`, `/oauth`, `/ui` and `/api/admin` areas |
| MCP | Official MCP TypeScript SDK: the v2 split packages (`@modelcontextprotocol/server` + `@modelcontextprotocol/node`, 2.4.x), or `@modelcontextprotocol/sdk` 1.32.x if v2 adapters are awkward. Chunk 0 pins one. | Streamable HTTP transport, maintained by the protocol authors |
| LK client | **`@legendkeeper/sdk` 4.1.x**, built with a **custom `fetch`** routed through the governor, `maxRetries: 0`, `idempotencyKeys: false` (the bridge supplies its own keys) | Typed params and block builders for free. The governor, not the SDK, owns retries, pacing and header capture. (The SDK doesn't expose rate headers on successful calls, so the custom `fetch` is required anyway.) |
| Validation | zod 4. Operation input schemas are generated from `openapi.json`. | Agents get precise errors before spending budget |
| Storage | **SQLite** via `better-sqlite3`, WAL mode | Single-host, zero-ops, transactional. Ample for a single-owner bridge. |
| UI | React + Vite SPA, built to static files and served by the bridge. Live updates over **Server-Sent Events**. | Simple to deploy (no second process), live without polling |
| Reverse proxy and TLS | **Caddy** | Automatic Let's Encrypt, a two-line config, no redirect surprises |
| Process | **systemd** unit, dedicated `lkbridge` user | Restart on failure, journald logs |
| Logging | pino (JSON) → journald. Errors are also persisted to SQLite for the UI. | |

### 3.2 Repository layout

```
LK-Bridge/
├─ CLAUDE.md                     # standing instructions for every Claude Code session
├─ docs/
│  ├─ PLAN.md                    # this file
│  ├─ adr/                       # architecture decision records (one per major choice)
│  └─ runbook-deploy.md
├─ spec/
│  └─ legendkeeper-openapi.json  # vendored, pinned copy (from @legendkeeper/sdk)
├─ scripts/
│  ├─ gen-registry.ts            # openapi.json → src/lk/registry.generated.ts
│  └─ check-spec-drift.ts        # CI: fails if the SDK spec has ops the registry lacks
├─ src/
│  ├─ config/                    # env parsing (zod), defaults
│  ├─ lk/                        # client factory, governor, error mapping, registry
│  ├─ jobs/                      # engine, steps, writer pool, doc locks, journal
│  ├─ mcp/                       # transport, tool definitions, result shaping
│  ├─ auth/                      # OAuth 2.1 AS, PATs, owner login, sessions
│  ├─ admin/                     # admin JSON API + SSE
│  ├─ maintenance/               # registry + scheduler (v1: framework only)
│  ├─ mappings/                  # data model + API (v1: framework only)
│  ├─ db/                        # migrations, repositories
│  └─ server.ts
├─ ui/                           # Vite + React dashboard
├─ test/                         # unit, contract (mock LK), integration (sandbox LK)
├─ deploy/
│  ├─ lk-bridge.service          # systemd unit
│  ├─ Caddyfile.example
│  └─ deploy.sh                  # git pull → npm ci → build → migrate → restart
├─ .env.example                  # names only, never values
└─ .github/workflows/ci.yml
```

---

## 4. Operation Registry (the low-level layer)

**Goal:** one generated table describes every LK operation. Everything else (MCP tools, validation, budget classification, UI labels) reads from it.

Each entry holds:
- `operationId`, `method`, `pathTemplate`, `tag` (Resources, Blocks…)
- `inputSchema` (zod, from path, query and body parameters)
- `kind`: `read` | `write` | `upload`
- `costs`: the tiers it draws on. `createManyResources` also draws `items = body.resources.length`.
- `concurrency`: `none` | `document` (needs the doc lock: every block, row, infobox, board and document-content write) | `resource` (resource-level writes such as move, delete, update)
- `versioned`: whether it accepts `If-Match`, so the bridge auto-supplies it
- `paged`: whether it takes `cursor`/`limit`
- `risk`: `safe` | `destructive` (deletes, `replaceDocumentBlocks`, `replaceBoardContent`, `updateCalendar`) | `admin` (members, invites)

**Guard rules the registry enforces centrally:**
1. **`If-Match` is mandatory** on every versioned write that goes through the bridge. The bridge does read → modify → write itself if the caller didn't supply a version. On `412` it re-reads and returns a clear conflict to the caller; it never blindly overwrites.
2. **Unsupported-block preservation.** Before any `replaceDocumentBlocks` or `replaceBlock`, the bridge diffs the incoming tree against the current one. If any `unsupported` block id would vanish, the write is **refused** unless the caller passes `allowUnsupportedLoss: true`.
3. **Destructive ops** are journalled with a pre-image (§6.4). `deleteResource` with `cascade` also needs an explicit `confirm: "cascade"`.
4. **Admin ops** (`inviteMember`, `removeMember`, `revokeInvite`) are **disabled by default** (config flag `LK_ALLOW_MEMBER_ADMIN=false`). They're still registered, so coverage is complete, but they refuse until you enable them.
5. **Image upload** is exposed both as the two raw ops and as one composite `upload_image`. The composite performs the signed `PUT`, which isn't an LK API call but still needs the upload-tier backoff.
6. **Read-only mode** (`LK_READ_ONLY=true`): every write refuses. Use this for the first live connection to Baisheng (see §9.7).

**Coverage guarantee:** `check-spec-drift.ts` runs in CI. It compares the operation ids in the installed SDK's `openapi.json` with the registry and fails the build on any difference. When LK adds an endpoint, CI tells you.

---

## 5. Rate Governor (the heart of v1)

### 5.1 Model

- One **sliding-window counter per tier**: the six documented tiers, plus `createMany` items (minute and hour), plus `upload`, whose numbers are unknown and so handled reactively only.
- **Tier limits live in config, not code.** The defaults are the published numbers, so a change by LK is a config edit.
- Before dispatch, the governor checks every tier the op draws on (§4 `costs`). The call proceeds only if all have room *after* the reserves in §5.2.
- **Correction from the server:** after every response, the governor reads `X-RateLimit-*` (the tightest tier) and snaps the matching local counter to the server's `Remaining`/`Reset`. On a `429` it marks that tier exhausted until `Retry-After`.
- **Learned operation limits** (v2 E5.5, [ADR 0047](adr/0047-learned-operation-limits.md)): LegendKeeper's asset routes have tiers the table above does not list (about 20 a minute for uploads and asset creation, about 60 for asset deletes). A header is matched to a documented tier by its limit, as above; a new limit is taken as a documented tier's change only when its reset implies that tier's window, its count is near the bridge's own, and the operation is not one of the asset routes. Any other unrecognised limit becomes a **learned tier of the operation's rate group** (`assets`, or the operation's own id): it paces only that group, a 429 on it blocks only that group, and it expires once its window has passed twice unseen. A header at a documented tier's configured limit clears a limit learned for it. The Budgets page lists the learned limits; the footer adds `blocked <group> <s>s` while a group is blocked.
- **Shared project tier:** the project-hour tier (12,000) is shared by *every* key on the project, so another client (for example your old ChatGPT bridge, if its key is still live) silently consumes it. The governor's local count will under-estimate. That's why server headers always win, and why the UI shows "observed vs. modelled" drift. **Recommendation:** revoke the old bridge's key once ChatGPT's maintenance finishes.

### 5.2 Priorities and reserves

Calls are queued by **priority class**, highest first:

| Class | Who | Reserve behaviour |
|---|---|---|
| `P0 admin` | Dashboard actions, health checks | May use the full remaining budget |
| `P1 interactive` | An agent's direct MCP call | May use the budget down to the **interactive reserve floor** (default: keep 10% of each tier) |
| `P2 job` | Multi-step job steps | Stops at the **job floor** (default 25% left), so agents stay responsive while a big job runs |
| `P3 maintenance` | Routine maintenance: change snapshots' upkeep, refreshes after a bridge write, automation, block-id upkeep | Stops at the **maintenance floor** (default 50% left), and only runs when no P1/P2 work is queued |
| `P4 bulk` | Whole-repository and whole-library passes: the nightly full snapshot, the tree's and the asset tree's full passes, the link sweep (v3 F9, [ADR 0074](adr/0074-v3-f9-the-bulk-class-p4.md)) | Stops at the **bulk floor** (default 70% left; left unset it follows a raised maintenance floor), only runs when no P1/P2 work is queued, and only when no P3 call is ready; always patient; the full snapshot has first claim within it |

The floors above apply to the minute and hour tiers. The daily tier has its own, smaller floors, a reserve of the day for the owner: P1 2%, P2 5%, P3 10%, P4 15% left (amendment 20, [ADR 0074 amendment 1](adr/0074-v3-f9-the-bulk-class-p4.md#amendment-1-25-november-2026-the-daily-tier-has-floors-of-its-own)).

Within a class, the queue is FIFO with fair-share across jobs: round-robin by job id, so one huge job can't starve the others.

**Pacing:** writes are spaced at least 500 ms apart by default (LK's own guidance). The spacing stretches to 1.2 s automatically once the projected hourly write count would cross 3,000.

### 5.3 Retries (owned by the governor, aligned with LK guidance)

| Situation | Action |
|---|---|
| `429` with `Retry-After` ≤ 30 s | Wait and retry, using the same idempotency key for POST |
| `429` with longer `Retry-After` | Park the step (job → `waiting_budget`) and resume after reset. For P1 calls, return a structured "budget exhausted, retry at T" result. |
| `502/503/504`, timeout, connection error on GET/PUT/PATCH/DELETE | Exponential backoff (250 ms → 8 s, with jitter, 3 tries) |
| Same on POST | Retry **only** with the same `Idempotency-Key`. Then **verify**: re-read by client-chosen id where possible. |
| `409 IN_PROGRESS` | Retry after a short backoff, same key |
| `412` after a retried versioned write | Re-read; if the content already matches the intent, treat it as success |
| `404` / `409 ALREADY_DELETED` after a retried DELETE | Re-read; treat as success if it's gone |
| `500 INTERNAL`, other 4xx | Never retry. Record the error with `requestId`. |

**Idempotency keys** are deterministic: `lkb.{jobId}.{stepNo}.{attempt0}`. A step retried after a bridge restart replays, rather than duplicating. For entities that accept client ids (resources, lanes, events, features), the bridge **always mints the cuid2 id itself** and stores it in the step before sending. That makes re-sync safe beyond the 24 h idempotency window.

### 5.4 Agent-facing budget awareness

- **Every MCP tool result** ends with a compact footer, for example:
  `budget: writes 87/120·min 2,410/3,000·h | all 241/300·min 5,102/6,000·h 48k/60k·d | project 9.8k/12k·h | queue P1:0 P2:14`
- **`bridge_budget`** returns the full table, reset times and queue depths.
- **`bridge_estimate`** takes a planned workload, such as `{ reads: 3500, writes: 800, createManyItems: 0 }`. It returns the projected wall-clock time, the tightest tier and whether the work fits within today's day cap. Agents call this *before* proposing big operations.
- **Honest estimates** (v2 E5.5, backlog 16, [ADR 0047](adr/0047-learned-operation-limits.md)): every estimate uses each tier's effective limit, the learned operation limits for the operations it names, and, as the time per write, the project's measured per-write duration (the median wall time of its last 200 write steps) floored at the configured spacing. The rehearsal and restore plans say which figures they used.

---

## 6. Jobs, Writers and Safety

### 6.1 Job model

- **Job:** `id`, `kind`, `title`, `origin` (MCP client + tool, or UI), `priority`, `status` (`queued` · `running` · `waiting_budget` · `waiting_lock` · `paused` · `succeeded` · `failed` · `cancelled`), progress (`stepsDone/stepsTotal`), timestamps, last error.
- **Step:** one LK operation, or one composite such as an image upload. Holds the op id, a hash of the params, a ref to the params blob, the idempotency key, client-minted ids, status, attempts, `requestId`s and the result summary.
- Everything is **persisted in SQLite**. On restart, `running` steps are re-examined (verify-then-resume) and the jobs continue.
- **When does an MCP call become a job?**
  - Single reads run inline.
  - A single write runs inline, but is still recorded as a one-step job, so it shows in the UI and journal.
  - Anything with more than one step, or an estimate above 20 s, returns `{ jobId, status: "queued", eta }` immediately. The agent polls `bridge_job_status` or waits with `bridge_job_wait` (bounded long-poll, at most 25 s).
- v1 job kinds: `single_op`, `batch_ops` (an ordered list of registry calls submitted by an agent, with `stopOnError` or `continue`), `upload_image`, `paginate_all` (follow every cursor of a paged list into a stored result set the agent can page through).

### 6.2 Concurrent writers

- **Writer pool:** `N` writer slots (config `WRITERS_MAX`, **default 2**, adjustable live from the UI between 1 and 8). Only a writer slot may execute write steps. Reads don't need a slot.
- Why so few: the 120 writes/min cap means more than 2–3 parallel writers adds contention, not throughput. Slots exist for **isolation and fairness**: two jobs progress together, and a stuck job can't block everything.
- **Per-document lock:** a write step on document *D* must hold `lock(D)`. Per-resource locks apply to resource-level ops. The locks are in-process mutexes with a wait queue, and the job shows `waiting_lock` while it waits. This removes 412 storms between the bridge's own writers. 412s from *outside* edits (you in the LK app) are still handled by §4 rule 1.
- **Kill switch:** **Pause all writes** from the UI or `POST /api/admin/writes/pause`. In-flight steps finish; nothing new starts.
- **Drain mode:** finish running jobs, accept no new jobs. Use it before deploying.

### 6.3 Errors

- Every failed call is recorded: time, op, job/step, HTTP status, LK `code`, `message`, `errors[]` paths, **`requestId`**, retryable flag and the bridge's classification: `user_fixable` (400s), `conflict` (409/412), `auth` (401/402/403), `budget` (429), `upstream` (5xx/connection) or `bridge` (internal bug).
- Errors are grouped by fingerprint (op + code + path) so repeats collapse into one row with a count.

### 6.4 Write journal (cheap undo insurance)

Versioned writes already read the current state first, so the bridge stores the **pre-image** before destructive ops: previous blocks JSON for replaces, the previous board for board replaces, resource metadata for updates and moves, and ids for deletes. Retention is configurable (default 30 days or 2 GB).

In v1 the journal is **view-only in the UI**, plus a `bridge_journal_lookup` tool. Automated rollback is a future maintenance job. This matters for a 3,500-resource repository: LK has no revision history in the API.

---

## 7. MCP tool surface (v1)

The tool names below are proposals; treat them as such.

**Low-level layer, deliberately *not* the main tools:**

| Tool | Purpose |
|---|---|
| `lk_api_list_operations` | Lists the 89 ops (filter by tag or kind) with a one-line summary and cost class |
| `lk_api_describe_operation` | Full input schema, risk level, versioning and rate costs for one op |
| `lk_api_call` | Executes one op by `operationId` with validated params, through the governor, writers and locks. Returns the result plus the budget footer. |
| `lk_api_batch` | Submits an ordered list of calls as a job; returns a `jobId` |
| `lk_api_paginate_all` | Follows every cursor of a paged list as a job; returns a handle to page through |
| `lk_upload_image` | Composite three-step image upload from a URL or base64 |

**Bridge awareness tools:** `bridge_budget` · `bridge_estimate` · `bridge_job_status` · `bridge_job_wait` · `bridge_job_cancel` · `bridge_errors_recent` · `bridge_journal_lookup` · `bridge_info` (version, project, role, read-only flag, writers).

**Optional per-operation tools.** With `MCP_EXPOSE_PER_OP_TOOLS=true`, the bridge also registers `lk_op_<operationId>` for all 89 ops. It's off by default, to keep the claude.ai tool list small.

**Reserved namespace:** intention-level tools you define later will live at the top level (no `lk_api_` prefix). They'll be built *on top of* the job engine and registry, never on raw HTTP.

**Result shaping:**
- Large payloads (document block trees, board content, long lists) are summarised by default, with `detail: "full"` to opt in.
- Anything over ~40k characters is stored as a job artefact and returned as a handle with paging. Claude Code warns at 10k tokens and truncates MCP output at 25k tokens by default.
- Tool descriptions state the rate cost and risk, so the model can see them.

---

## 8. Dashboard UI

The dashboard is served at `https://<bridge-host>/ui`. It's protected by **owner login** (username + Argon2id-hashed password, with optional TOTP), a secure HttpOnly session cookie and CSRF protection on admin POSTs. It's a separate session from MCP OAuth, but the same owner account approves OAuth consent. Live data arrives over one SSE stream (`/api/admin/stream`).

| # | Page | v1 status | Content |
|---|---|---|---|
| 1 | **Overview** | ✅ Full | Health (LK reachable, key role, plan OK), read-only flag, writes paused or running, headline gauges, active job count, errors in the last hour |
| 2 | **Jobs** | ✅ Full | Active, queued and waiting jobs with live progress bars and the current step. Recent history. Filters by status and origin. Detail view: steps, attempts, `requestId`s, artefacts. Actions: cancel, pause, resume, retry the failed step. |
| 3 | **Errors** | ✅ Full | Grouped error list (fingerprint, count, first/last seen), detail with the full LK error body and `requestId` (copy button for LK support), links to the job/step, mark-resolved |
| 4 | **Request Budgets** | ✅ Full | One gauge per tier (8 incl. createMany items, upload shown as "reactive only"), each showing used/limit, reset countdown and a 24 h sparkline (from `budget_samples`, one per 10 s). "Observed vs. modelled" drift for the project tier. Queue depth per priority class. Reserve floors (editable). |
| 5 | **Concurrent Writers** | ✅ Full | Slot cards (idle, or busy with job and current op and doc), held document locks and wait queues, `WRITERS_MAX` control, **Pause all writes** and **Drain** buttons, writes/min live rate |
| 6 | **Maintenance Jobs** | 🟡 Scaffold | Registry table (name, description, schedule, enabled toggle, last run, next run, budget class P3). v1 ships the scheduler plus one harmless built-in, `budget-sampler`, and placeholders listed as *Not implemented*: `assign-block-ids-sweep`, `journal-prune`, `tree-snapshot`, `orphan-and-link-audit`, `tag-audit`. The toggles only work for implemented jobs. |
| 7 | **Repository Mappings** | 🟡 Scaffold | Data model and empty-state UI for the future "intelligent mapping": *mapping sets* (e.g. "Baisheng taxonomy"), *type rules* (LK subtree / template / tag → semantic type such as Character, Nation, Species), *field maps* (semantic field → property, infobox row or block). Read and edit forms for records. No inference engine in v1. |
| 8 | **Clients & Access** | ✅ Full (small) | Connected OAuth clients (claude.ai, Claude Code), active tokens with last use and revoke. Personal access tokens (create, revoke, shown once). |
| 9 | **Settings** | ✅ Full (small) | Read-only mode, per-op-tool exposure, member-admin enable, journal retention, tier limit overrides. Every change is audited. |

---

## 9. Deployment & connecting Claude

### 9.1 Prerequisites (do these first)

1. **A domain or subdomain** for the bridge, e.g. `lk.yourdomain.tld`, with a DNS **A record** pointing at the server's **public IPv4**.
   - Claude's connectors are **IPv4-only**, and reject hostnames that resolve to private or CGNAT addresses.
   - If your old ChatGPT bridge already uses a hostname on this server, use a **new** subdomain so the two can coexist during migration.
2. **Ports 80 and 443 open** to the internet (Caddy needs port 80 for the certificate challenge). SSH stays as it is.
3. **A LegendKeeper API key** with **ADMIN** role, created by you as owner (the owner plan must be paid). Strongly recommended: a **second, sandbox LK project** with its own key, for integration tests.
4. **The repository is public.** Either make it private (recommended), or accept that it's open-source and be strict that no secrets ever enter it. The plan is safe either way: secrets live only in `/etc/lk-bridge/lk-bridge.env` on the server.

### 9.2 Server layout

| Path | Purpose | Owner / mode |
|---|---|---|
| `/opt/lk-bridge` | Git checkout, build output | `lkbridge` |
| `/var/lib/lk-bridge/bridge.db` | SQLite database | `lkbridge`, 0700 dir |
| `/etc/lk-bridge/lk-bridge.env` | Secrets | `root:lkbridge`, 0640 |

The secrets file holds `LK_API_KEY`, `LK_PROJECT_ID`, `BRIDGE_PUBLIC_URL`, `OWNER_PASSWORD_HASH`, `SESSION_SECRET`, `JWT_SIGNING_KEY`, and so on.

The service runs as systemd `lk-bridge.service` with `Restart=on-failure`, `NoNewPrivileges`, `ProtectSystem=strict` and `ReadWritePaths=/var/lib/lk-bridge`.

### 9.3 Install steps (the runbook chunk 7 produces, abbreviated)

```bash
# as your sudo user, over PuTTY
sudo apt update && sudo apt install -y git curl ufw sqlite3
# Node 24 LTS via NodeSource (or nvm for the service user)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt install -y nodejs
# Caddy from its official apt repo (see caddyserver.com/docs/install)
sudo adduser --system --group --home /opt/lk-bridge lkbridge
sudo -u lkbridge git clone https://github.com/Airwolf1221/LK-Bridge /opt/lk-bridge
cd /opt/lk-bridge && sudo -u lkbridge npm ci && sudo -u lkbridge npm run build
sudo install -d -o lkbridge -g lkbridge -m 0700 /var/lib/lk-bridge
sudo install -d -m 0750 -g lkbridge /etc/lk-bridge   # then create lk-bridge.env (0640)
sudo -u lkbridge npm run setup:owner                  # interactive: sets owner password hash
sudo cp deploy/lk-bridge.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl enable --now lk-bridge
# Caddyfile:  lk.yourdomain.tld { reverse_proxy 127.0.0.1:8787 }
sudo systemctl reload caddy
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
```

**Updates:** `sudo -u lkbridge /opt/lk-bridge/deploy/deploy.sh`. The script drains, pulls, runs `npm ci`, builds, migrates, restarts and health-checks. A GitHub Actions deploy can come later.

**Backups:** a nightly `sqlite3 bridge.db ".backup …"` via a systemd timer, keeping 14 copies.

### 9.4 Connecting claude.ai (web, desktop, mobile)

1. Go to *Customize → Connectors → Add custom connector*.
2. For the URL, enter `https://lk.yourdomain.tld/mcp`. Use this exact URL; it must not redirect.
3. Authentication: **Sign in now**. OAuth client: **Use Claude's published identity** (CIMD), or **Register automatically** (DCR). The bridge supports both.
4. Your browser opens the bridge's login and consent page. Sign in as owner and approve.

Mobile can then *use* the connector, but you can't add new connectors from mobile.

### 9.5 Connecting Claude Code

- **Option A, OAuth:** `claude mcp add --transport http lk-bridge https://lk.yourdomain.tld/mcp --scope user`, then run `/mcp` inside Claude Code and log in.
- **Option B, personal access token (simplest):** create a PAT in the UI under *Clients & Access*, then run
  `claude mcp add --transport http lk-bridge https://lk.yourdomain.tld/mcp --scope user -H "Authorization: Bearer <PAT>"`.

### 9.6 Auth requirements the bridge must meet

Your previous bridge's OAuth handshake failed with claude.ai. These are the documented requirements; each one becomes an automated acceptance test in chunk 4.

- An unauthenticated `/mcp` request returns **`401`** with `WWW-Authenticate: Bearer resource_metadata="https://…/.well-known/oauth-protected-resource/mcp"`. Claude ignores a `WWW-Authenticate` header on a `200`.
- Protected-resource metadata (RFC 9728) is served at both `/.well-known/oauth-protected-resource/mcp` and the root. Its `resource` equals the exact MCP URL. `authorization_servers[0]` is the bridge itself, because Claude uses **only the first entry**.
- Authorization-server metadata is served at `/.well-known/oauth-authorization-server`. It advertises:
  - `code_challenge_methods_supported: ["S256"]`
  - `registration_endpoint` (DCR)
  - `client_id_metadata_document_supported: true` **and** `"none"` in `token_endpoint_auth_methods_supported` (both are required for CIMD)
  - `offline_access` in `scopes_supported`
- **PKCE S256** is mandatory. The `resource` parameter (RFC 8707) is honoured, and token `aud` is checked against the *canonical* URL (lowercase host, no trailing slash).
- The token endpoint accepts **`application/x-www-form-urlencoded`**. `/register` accepts JSON. Both respond in **well under 10 s**.
- **Refresh tokens rotate.** An invalid refresh returns `invalid_grant`. A deleted DCR client returns `401 invalid_client`, which tells Claude to re-register.
- The allowed redirects are `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`, plus the **loopback** redirects `http://localhost/callback` and `http://127.0.0.1/callback` with **any port** (for Claude Code). The consent page shows the redirect hostname.
- **No `3xx` on the MCP URL**, because Claude drops `Authorization` on redirects. **No WAF** blocking Anthropic's egress range (`160.79.104.0/21`).

The static "Request headers" connector option in claude.ai is in limited beta, so the plan doesn't depend on it. The PAT path still works for Claude Code.

### 9.7 Go-live sequence

1. Deploy against the **sandbox** LK project. Run the integration suite and a soak test.
2. Switch the key to **Baisheng in read-only mode** (`LK_READ_ONLY=true`) while ChatGPT finishes its maintenance on the repository. Two writers on one project would contend for both versions and the shared project rate tier.
3. After that maintenance ends, **revoke the old bridge's LK key**, set `LK_READ_ONLY=false`, and keep `WRITERS_MAX=1` for the first week.

---

## 10. Testing strategy

| Layer | What | Where |
|---|---|---|
| Unit | Governor windows, priority queue, reserve floors, header correction, retry matrix (§5.3), unsupported-block guard, id minting, idempotency-key derivation | `test/unit`, run by Vitest in CI |
| Contract | Every registry op against a **mock LK** generated from the vendored OpenAPI spec (Prism, or a hand-rolled Fastify mock). It simulates 429s with `Retry-After`, 412s, 409 `IN_PROGRESS`, 5xx, and the rate headers. | `test/contract`, CI |
| Drift | `check-spec-drift.ts` | CI |
| Auth conformance | Scripted OAuth flows: DCR, CIMD, PKCE, refresh rotation, 401 shape, loopback any-port. Plus the MCP Inspector, and `@modelcontextprotocol/conformance` if it fits. | `test/auth`, CI |
| Integration | Real LK **sandbox** project: create/read/update/delete for each entity family, image upload, a template round-trip, board shapes, timeline events and map features | `npm run test:sandbox`, manual or nightly, never in public CI logs |
| Soak | A synthetic job of about 1,000 sandbox writes, checking that pacing holds below 120/min and nothing gets a 429 | Chunk 8 |

---

## 11. Implementation chunks, and the model and effort for each Claude Code session

**Yes, the project divides cleanly.** The seams are: client and governor; jobs and writers; operation coverage; MCP and auth; UI; scaffolds; deployment; and an independent review.

Chunk 4 (auth) only depends on chunk 0, so it can run **in parallel** with chunks 1–3 in a separate git worktree or branch.

```
 0 ──▶ 1 ──▶ 2 ──▶ 3 ──┐
 │                      ├──▶ 5 ──▶ 6 ──▶ 7 ──▶ 8
 └──────────▶ 4 ────────┘
```

**Model availability on your plan.** The models below are the ones Claude Code offers as of today:
- `opus` = Opus 5.5 (the default on Pro and Max)
- `sonnet` = Sonnet 5.5
- `haiku` = Haiku 5.5

Effort levels are `low`, `medium`, `high`, `xhigh` and `max`. The default for Opus 5.5 and Sonnet 5.5 is `medium`. Set the model with `/model` and the effort with `/effort`, or use `claude --model opus --effort high`.

**Fable isn't recommended for any chunk.** It isn't needed for this work, and it can bill to usage credits rather than your plan's included limits. **On Pro**, Opus at `xhigh` uses up your limits quickly. If you start before Max, the cheaper fallback is listed for each chunk.

| # | Chunk | Recommended model / effort | If on Pro, economise with | Why this level |
|---|---|---|---|---|
| **0** | **Repo bootstrap and spec ingestion.** Scaffold, TS/ESLint/Vitest, CI, `CLAUDE.md`, ADRs 1–5, vendored spec, `gen-registry.ts` + `check-spec-drift.ts`, config loader, pin the MCP SDK choice | **Sonnet 5.5 · medium** | Same | Conventional setup; the generator is moderately tricky but well specified |
| **1** | **LK client and Rate Governor.** Custom-fetch SDK client, error mapping, all tier counters, header correction, priority queue and reserves, pacing, retry matrix, budget footer and `bridge_estimate` maths, full unit tests | **Opus 5.5 · xhigh** | Opus 5.5 · high | Concurrency and timing logic where subtle bugs burn your real budget or lose writes. This is the core everything else trusts. |
| **2** | **Persistence, Job Engine and Writers.** SQLite schema and migrations, job/step model, restart-resume with verify, writer pool, doc and resource locks, write journal with pre-images, unsupported-block guard, read-only mode, pause and drain | **Opus 5.5 · high** | Opus 5.5 · medium | Crash-safety and data-loss guards need careful reasoning, but the design is fully specified above |
| **3** | **Full operation coverage and MCP low-level tools.** Wire all 89 ops through registry → jobs → governor, the `lk_api_*` meta-tools, optional per-op tools, result shaping and artefacts, the composite image upload, mock-LK contract tests for every op | **Sonnet 5.5 · high** (or `opusplan`) | Sonnet 5.5 · medium | Large but repetitive. Breadth matters more than depth; `opusplan` lets Opus plan and Sonnet grind. |
| **4** | **MCP transport and OAuth 2.1 server.** Streamable HTTP `/mcp`, protected-resource and AS metadata, DCR + CIMD, PKCE, rotation, owner login and consent, PATs, every §9.6 requirement as a test *(parallel to 1–3)* | **Opus 5.5 · xhigh** | Opus 5.5 · high (don't drop to Sonnet) | Security-critical, and exactly where your last bridge failed. Spec-compliance detail is unforgiving. |
| **5** | **Dashboard UI and Admin API.** Admin JSON endpoints, the SSE stream, React pages 1–5 and 8–9 fully working, budget sparklines, writer controls | **Sonnet 5.5 · medium** | Same | Standard full-stack UI work against a defined API |
| **6** | **Future scaffolds.** Maintenance registry and scheduler with `budget-sampler`, placeholder job entries, the mappings data model, CRUD API and pages 6–7 empty states | **Sonnet 5.5 · low–medium** | Haiku 5.5 · medium | Thin, well-specified framework code. Small enough to merge into chunk 5 if you prefer. |
| **7** | **Deployment and connection.** systemd unit, Caddyfile, `deploy.sh`, backup timer, a detailed runbook, then a live deploy and connecting claude.ai and Claude Code | **Sonnet 5.5 · medium** | Same | Mostly operational. Running Claude Code **on the server itself** (installed in your PuTTY session) lets it execute and verify each step directly. |
| **8** | **Independent hardening review.** A *fresh* session, without the earlier sessions' context: security review (auth, secrets, CSRF, headers), sandbox soak test, failure injection, docs pass, v1.0.0 tag | **Opus 5.5 · high** | Opus 5.5 · medium | A separate reviewer that didn't write the code catches what the builders normalised |

**Per-session discipline:**
- Start every session with "read `CLAUDE.md` and `docs/PLAN.md`, then chunk *N*".
- Work on a branch per chunk and open a PR; review it before merging.
- Each chunk ends with green CI plus an updated `docs/CHANGELOG.md`.

### 11.1 Acceptance criteria per chunk (definition of done)

- **0:** `npm test` and the CI pass. The registry generates 89 entries. Drift check passes. `CLAUDE.md` is in place.
- **1:** A simulated 1,000-call workload against the mock never exceeds any tier. An injected 429 is honoured. The retry matrix tests (§5.3) all pass. The footer string is produced.
- **2:** Killing the process mid-job and restarting resumes without duplicates (verified against the mock). The unsupported-block guard refuses a lossy replace. Pause and drain work.
- **3:** Every one of the 89 ops has at least one passing contract test via `lk_api_call`. Oversized results return handles.
- **4:** Every §9.6 bullet has a passing test. The MCP Inspector completes the OAuth flow. A local claude.ai-equivalent flow works through a tunnel.
- **5:** Pages 1–5 and 8–9 update live while a mock job runs. Writer count changes take effect without a restart.
- **6:** Maintenance and mappings pages render, with CRUD where specified. `budget-sampler` populates the sparklines.
- **7:** claude.ai connects and calls `bridge_info`. Claude Code connects (OAuth and PAT). The UI is reachable over HTTPS. A backup file exists.
- **8:** The review findings are fixed or ticketed. The soak test shows zero 429s. v1.0.0 is tagged.

---

## 12. Starter `CLAUDE.md` (for the repo)

```markdown
# LK-Bridge — standing instructions
- Read docs/PLAN.md before any work. Follow its decisions; propose an ADR to change one.
- TypeScript strict, ESM, Node 24. Fastify 5. SQLite via better-sqlite3. Vitest.
- NEVER call LegendKeeper except through src/lk/governor (no raw fetch to legendkeeper.com).
- NEVER write a versioned LK entity without If-Match. NEVER drop `unsupported` blocks.
- NEVER commit secrets or real API keys; this repo may be public. Use .env.example names only.
- Tests: unit + contract (mock LK) must pass before finishing. Sandbox tests are opt-in (npm run test:sandbox).
- Work on a branch named chunk-N-<slug>; end with a summary of what changed and what's left.
- British English in docs and UI copy.
```

---

## 13. Open items (for you to decide; none block chunk 0)

| # | Item | Status | Default if undecided |
|---|---|---|---|
| 1 | Bridge hostname | Needed by chunk 7 | — |
| 2 | Make the repo private? | Recommended | Stays public, with strict secret hygiene |
| 3 | Sandbox LK project for tests | Strongly recommended | Contract tests only (riskier) |
| 4 | Does the old ChatGPT bridge's key stay live after 9 Nov? | Affects the shared project tier | The plan assumes it's revoked at go-live |
| 5 | Upload-tier numbers | **Explicitly unresolved** (unpublished by LK) | Handled reactively |
| 6 | `INSUFFICIENT_SCOPE` / key scopes | **Explicitly unresolved** (code exists, scopes undocumented) | Treated as non-retryable auth errors |
| 7 | Using a second LK key to raise per-key ceilings (the project tier still caps at 12k/h) | **Proposal** for later | Single key in v1 |
| 8 | Your further goals (intention-level tools, intelligent mapping) | Next phase | Namespace and data model reserved |

---

## 14. Sources

- LegendKeeper Developers: https://www.legendkeeper.com/developers/
- LegendKeeper OpenAPI v3 spec: https://www.legendkeeper.com/api/v3/openapi.json (operation inventory extracted from the copy bundled in `@legendkeeper/sdk` 4.1.0)
- LegendKeeper SDK guide: https://www.legendkeeper.com/developers/guide/
- Claude connector authentication: https://claude.com/docs/connectors/building/authentication
- Claude connector troubleshooting: https://claude.com/docs/connectors/building/troubleshooting
- Adding custom connectors: https://claude.com/docs/connectors/custom
- Claude Code model configuration: https://code.claude.com/docs/en/model-config
- Claude Code MCP: https://code.claude.com/docs/en/mcp

## Amendments (7 November 2026)

1. ChatGPT is a supported client (OAuth only). Redirect URIs, RFC 9207 and the ChatGPT checks are in docs/auth.md.
2. Chunk 3: split `lk_api_call` into `lk_api_read` and `lk_api_write` (batch and paginate_all follow the same split), and set tool annotations, so users can auto-approve reads and keep confirmations on writes in both Claude and ChatGPT.
3. Chunk 7: add a ChatGPT connection test.
4. Chunk 4 added a refresh-token grace window and a TRUST_PROXY setting.
5. (8 November 2026, hotfix) Clients that list grant types the bridge does not issue, such as claude.ai's JWT bearer grant, are accepted with those grants ignored, through CIMD and DCR alike; the token endpoint still refuses them ([ADR 0017](adr/0017-unsupported-client-grant-types-ignored.md)).
6. 8 November 2026: The bridge stays on the test world while further features are built. ChatGPT continues on Baisheng through the old bridge until this bridge is feature-complete. There is no deadline; the move to Baisheng follows PLAN §9.7 when the owner decides.
7. (8 November 2026, hotfix v1.0.2) Client ID Metadata Document clients may authenticate with `private_key_jwt` (RFC 7523) as well as `none`, because ChatGPT's document requires it. The method is the one the document names; `none` stays first in the metadata, as §9.6 requires for Claude ([ADR 0021](adr/0021-private-key-jwt-client-authentication.md)).
8. (9 November 2026, v2 session A1) One bridge serves several LegendKeeper projects: keys in the env file (`LK_PROJECTS`, `LK_PROJECT_<NAME>_API_KEY`, `LK_DEFAULT_PROJECT`), everything else in the `projects` table; one governor per project; a required `project_id` on every LegendKeeper-data row (migration 0600); an optional `project` argument on every tool, required for writes when several projects are registered; exactly one bridge process per project. The sandbox settings of §10 and chunk 7 (`LK_SANDBOX_API_KEY`, `LK_SANDBOX_PROJECT_ID`, `--allow-bridge-project`) are retired: the scripts take `--project` and refuse projects not marked as a sandbox ([ADR 0023](adr/0023-project-model.md), [projects.md](archive/projects.md)).
9. (16 November 2026, v2 E5.5) Undocumented per-operation tiers (LegendKeeper's asset routes) are learned per operation group and never lower a documented tier; estimates use the effective limits, the learned ones for the operations they plan, and a measured per-write duration (§5.1, §5.4; [ADR 0047](adr/0047-learned-operation-limits.md), migration `2600`).
10. (24 November 2026, v3 F8) The Settings page (§8 page 9) lists every setting the bridge reads, from the settings registry (`src/config/registry.ts`, its bounds read from the schemas, kept complete by a test): a value saved there wins over the environment's, which wins over the default; bootstrap settings are read-only there and secrets shown only as set or not set; "Restart the bridge" stops it as SIGTERM does and exits 75 for systemd to start it again ([ADR 0073](adr/0073-v3-f8-every-setting-on-the-dashboard.md)).
11. (24 November 2026, v3 F9) A fifth class, `P4 bulk`, for the whole-repository and whole-library passes (§5.2): its own floor `RESERVE_FLOOR_BULK` (default 0.7; left unset it follows a maintenance floor raised above it, and an explicit one below it is refused), the order interactive ≤ job ≤ maintenance ≤ bulk, P3 served before P4 but a queued P3 call that is not ready never holding bulk up, every P4 call patient, the full snapshot's reads first within P4 (the other bulk passes take turns). Job rows stay P0 to P3 (P4 is a request class). The 05:30 block-id sweep and the 06:30 automation run, when scheduled, wait for the night's full snapshot and its audit ([ADR 0074](adr/0074-v3-f9-the-bulk-class-p4.md)).
12. (24 November 2026, v3 F7c) Image archives (§5, §8): `upload_image_archive` takes a zip of images (ChatGPT's `file`, or a prepared binary upload), lists every entry at once and converts only those an art call uses (or all, `stageAll`); the art tools take `archive: { id, entry }`. The staging capacity `IMAGE_STAGED_MAX_BYTES` (5 GiB) is the real limit; `IMAGE_UPLOAD_RATE_PER_PRINCIPAL` is a runaway brake (1,000 an hour); an archive entry past either is held and staged by a background worker, while a single upload is still refused naming the cap; `IMAGE_UPLOAD_RATE_PER_IP` counts only refused requests. A job placing an entry not staged yet waits (`waiting_staging`); an expired signed upload URL is made again by the PUT step. Everything stays on the bridge's server until a placement job runs ([ADR 0075](adr/0075-v3-f7c-image-archives.md)).
13. (24 November 2026, v3 F7.1a) A Character Core's compact phrasing is replaced only where it means the page itself (after "this", or the Purpose paragraph's opener naming the page's own character), never in a sentence naming another character; everything else is listed for the owner. Every proposal whose plan replaces words shows them: the sentence before and after, the replaced words highlighted, in its summary, on the Proposals page and on the Review card ([ADR 0072, amendment 1](adr/0072-v3-f7-1-the-character-core-rule.md#amendment-1-24-november-2026-v3-f71a-only-self-references-are-replaced-a-proposal-shows-the-words-it-changes)).
14. (24 November 2026, v3 F6a) The Reference Type vocabulary (§8 page 7's neighbour, a new Reference Types page in Setup): the Arkona pack carries a closed list of Reference Types per primary category, each with its role word (a draft until the owner publishes it to Source Formatting's "Reference Type Vocabulary", which is then the authority, read at each governance check); `arkona_reference_types` reports every value in use with rule-based suggestions (free); the owner's decisions (step-up, audited) live in the bridge's database (migration `4500`); the audits' `reference_type_noncanonical` (its fix the owner's mapping, through set_facts; automation default Off) and `reference_type_category_mismatch` (category `taxonomy`); the creation tools refuse a type outside the published vocabulary; promote_page warns ([ADR 0076](adr/0076-v3-f6a-reference-type-vocabulary.md)).
15. (24 November 2026, v3 F7d) A character's whole art set in one `arkona_add_character_art` call (`groups`: the design pieces and one group per outfit, with `artPage` for the Art page's own sidebar fields) and one proposal the owner approves item by item ("Art page", "Design pieces", one per outfit); planned together (every problem of every group refused at once), one job with one Art-page write, a failed image withdrawn rather than failing the job, a per-group report; the bridge fills the Art page's identity copies (empty rows only) and its Dependencies; limits `ART_CALL_MAX_IMAGES` (120) and `ART_CALL_MAX_GROUPS` (40); the audit's `owner_identity_copy_drift` (category `taxonomy`; fix one governed set_facts, automation default Propose) ([ADR 0077](adr/0077-v3-f7d-one-call-art.md)).
16. (25 November 2026, v3 F6a.1) The Reference Types hang of 24 November (a bulk accept that rebuilt the whole report per row in one synchronous loop; each build's 1,700 tree status reads held native statement memory until the loop yielded, which it never did): the report is cached on the tree's version (migration `4510`) and paged; a decision never rebuilds it; "Accept all" is one request by ids, one transaction, bounded by `REFTYPE_BULK_MAX` (500) and idempotent; the background work an action starts (the governance check after a publication, "Run audit now", job follow-ups) is the runtime's, debounced and awaited on stop ([ADR 0076 amendment 1](adr/0076-v3-f6a-reference-type-vocabulary.md)). A hang names itself: slow-request, event-loop-lag and memory-pressure warnings and a watchdog thread that speaks while the loop is blocked, four settings ([ADR 0061 amendment 1](adr/0061-cr-2026-11-r3-decisions.md)).
17. (25 November 2026, v3 F10) The chronology repaired soon after an edit (§8's Chronology page; PLAN-v2 4.12 unchanged: the table is the authority, the timeline derived): a change snapshot touching a chronology document schedules the project's chronology check `CHRONOLOGY_CHECK_DELAY_MS` later (10 minutes, debounced, the runtime's background runner), and the scheduled check is nightly at 05:00, chained after the night's full snapshot; the sync and count fixes are automation codes (source `chronology`, Propose by default, Apply allowed; a shape change, a qualified date or a lapsed table-only mark always proposed), with four new deterministic repairs (the KCY from the calendar engine, the event's link, strict calendar order, the confirmed style) showing their text before and after; a table edit carries the chronology note; the Chronology page shows the automation's repairs; each repair is in the workstream of the edit that caused it ([ADR 0078](adr/0078-v3-f10-chronology-repair.md)).
18. (25 November 2026) The Snapshots freeze of 25 November (62–67 s blocks while a full snapshot ran and the owner browsed the Snapshots page; `SnapshotDb.pagesWithHistory`, an aggregate over every piece row whose per-page name subquery SQLite answered from a project-wide index: pages × rows, synchronous): the page list and a page's history come from a page index kept current as each snapshot is written and as retention removes one, in chunks that yield (migration `4600`), with a one-time backfill in the background; the list is paged and filtered on the server (name, branch), a page's history paged and read from that page's rows only; `GET /snapshots` never waits on a running snapshot (the store's usage measured in the background, the totals and missing pieces kept with the index) and shows its progress ([ADR 0042 amendment 2](adr/0042-snapshots-restore-rehearsal.md#amendment-2-25-november-2026-browsing-from-an-index-the-list-never-waits)). The dashboard keeps one request in flight per address and cancels on navigation; a closed request stops; every admin GET is timed at Arkona's scale in the tests (under 500 ms each), which fixed the registry's out-of-order report and the block-id sweep card ([ADR 0061 amendment 2](adr/0061-cr-2026-11-r3-decisions.md#amendment-2-25-november-2026-one-request-in-flight-a-closed-request-stops-a-guard-for-the-next-one)).
19. (25 November 2026, v3 F6b) Navigation and subject indexes (design T11, T12): `[NAV] <name>` is an index that only groups or routes, `[INDEX] <name>` an index about one subject; both keep kind `index`, with a stored index role (migration `4700`); in every parent `[NAV]`, then `[INDEX]`, then sources, each alphabetical, once the approved pack carries the rule (the narrative number order still applies inside a story); a `[NAV]` carries exactly Navigation, an `[INDEX]` its subject's primary category, neither CANON (once the Tagging Standard's "Navigation and Subject Index Tags" is published). The classification report `arkona_index_classify` and the dashboard's Index Classification page (rules over the bridge's own data only; the owner approves, changes or leaves each row; bulk approve bounded by `INDEX_CLASSIFY_BULK_MAX`, migration `4710`); the audit codes `index_prefix` and `index_tags` (proposal-first, Apply allowed, default Propose); `create_index`'s `role` and the "[NAV] AI Navigation" template, by name ([ADR 0079](adr/0079-v3-f6b-navigation-and-subject-indexes.md)).
20. (25 November 2026, v3 F9 amendment 1) The daily tier has floors of its own (§5.2): the four reserve floors apply to the minute and hour tiers only; the day has `RESERVE_DAY_FLOOR_INTERACTIVE`, `_JOB`, `_MAINTENANCE` and `_BULK` (2%, 5%, 10%, 15% kept free; the same order, checked at load, set and save; on the Budgets page as a second row and on the Settings page), a reserve of the day for the owner, so a busy day no longer bars the night's bulk passes at 30% of the day. Wherever a class waits for budget the bridge names the tier, its floor and when it frees (the Budgets and Overview pages, `bridge_budget`, a job's status, the Snapshots card, which also shows a full snapshot held by the day's floor, logged once a run) ([ADR 0074 amendment 1](adr/0074-v3-f9-the-bulk-class-p4.md#amendment-1-25-november-2026-the-daily-tier-has-floors-of-its-own)).
21. (26 November 2026, v3 F6c) Territories, nations and their subindexes (design T3 to T5 as amended; the owner's rulings of 26 November 2026): five structural registry types (Territory, Nation, Divine Realm, Culture family, Religion family) seeded from the approved index classification only, Territory first, with role bindings (a territory's categories by exact name, a nation's ten roles) and a Nation short name (migration `4800`); the ten nation roles and their variants as pack data, the unified subindex name `<Nation> <Role>`, F6b's nation subindex list derived from them; the dashboard's Nation Subindexes page (accept, map, specialist, not a subindex, undo; bounded by `NATION_SUBINDEX_BULK_MAX`, migration `4810`); the audit codes `nation_subindex_nonstandard` and `territory_category_missing` (automation default Off, Apply allowed) and `category_home_mismatch` (a judgement; "Keep it here", migration `4820`), each switchable per project; placement by role once seeded (T4's three levels), the name rules before; `create_index`'s `roleFor` ([ADR 0080](adr/0080-v3-f6c-territories-nations-and-subindexes.md)).
22. (28 November 2026, v3 F5b.1) Automation paces itself: a budget wait of up to `AUTOMATION_BUDGET_MAX_WAIT_SECONDS` (600) is slept through (abortable, logged) and an Apply job in `waiting_budget` is waited for, instead of stopping the run; a longer wait, any day-tier wait or `AUTOMATION_RUN_MAX_MINUTES` (120) in all stops it, naming the cause; the caps become the settings `AUTOMATION_CAP_PER_CODE` and `AUTOMATION_CAP_PER_RUN` (no longer pack rules; seed `arkona-2026-11-28-f5b1`), and the codes' governance paragraphs name no numbers, the existing ones amended once with the approval carried ([ADR 0068 amendment 2](adr/0068-v3-f5b-automatic-actions-for-audits.md)).
23. (26 November 2026, v3 F12) Agents write directly at scope `write` and the Review page is the safety net (§6, §8; [ADR 0081](adr/0081-v3-f12-direct-writes-review-safety-net.md)): canon and lifecycle changes and deletes are direct for an agent at `write` (the guards allow or refuse, never propose); proposals come only from a `propose`-scope connection or the owner's automation at Propose; the per-profile rails and the pack's per-tool "always propose" are removed; the owner's dashboard actions that made a proposal to approve next are one confirmed action; every write kind has a Revert path or is refused for agents (by test); a copy is kept before every agent delete (`DELETE_COPY_RETENTION_DAYS`, 90) and Revert restores it; the step-up is asked only for credential changes, within `AUTH_STEP_UP_WINDOW_SECONDS` (12 hours).
24. (28 November 2026, v3 F5b.2) A budget refusal is never a verification failure: every read inside an automation run (read-backs, pre-images, planning reads, the chronology's repairs) that the budget refuses is paused and retried under the F5b.1 rules, and only past the limit does the run stop, with a budget reason; it never records `VERIFICATION_FAILED` or trips the switch-off brake. A page the lifecycle guard always refuses (the two lifecycle indexes, the Narratives index) gets no fix on `index_prefix`, `index_tags` or `nation_subindex_nonstandard`: the finding says to change it by hand ([ADR 0068 amendment 4](adr/0068-v3-f5b-automatic-actions-for-audits.md)).
25. (29 November 2026, v3 F6d) Templated source names (design T13 as amended by the owner on 26 November 2026; [ADR 0082](adr/0082-v3-f6d-templated-names.md)): an ordinary source in the AI REPOSITORY is named `<Subject> - <Role>` (its Subject as written, the role word of its canonical Reference Type in the published vocabulary; the prefix stays), the vocabulary's specialist types exempt and a character's pages left to the character tools; the dashboard's Templated Names page (Setup) shows every source's status from each audit run (stored, paged, free; migration `5000`) with the owner's "Keep this name" and Undo; `name_nontemplated` (taxonomy, info, switchable per project) renames through the rename engine's page mode, an automation code default Off whose Propose is one proposal per run (an item per page) and whose Apply is one job per page, read back; the creation tools suggest the templated name, never refusing; seed `arkona-2026-11-29-f6d` with the ruling `templated-names`. The owner's ruling of the same day (ADR 0057 amendment 1, ADR 0081 amendment 2): the owner's automation at Apply is direct, canon and lifecycle changes included, for every code (the Apply setting is the approval), on the Review page with Revert; proposals come only from codes at Propose or a `propose`-scope connection; refusals stay.
26. (28 November 2026, v3 F13) Agents use the pack, and choose what a plan runs ([ADR 0083](adr/0083-v3-f13-batches-creation-steering-territories-item-selection.md)): `arkona_create_owner` takes `owners: [ … ]` (at most `PACK_CREATE_OWNER_BATCH_MAX`, 25), each entry the single form's fields with `key`, `homeKey`, `dependencyKeys` and `relatedKeys`, every entry checked first and the refusals together, made in dependency order (a cycle refused), a nation index or subindex two entries need made once, ONE job at `write` or ONE proposal at `propose` with an item per owner; on a pack project `create_resource`, `create_many_resources` and the low-level creates (`lk_api_write`, `lk_api_batch`) refuse a substantive owner, a character, a territory and (low-level) an index with the pack tool to use and a ready-made call (`USE_ARKONA_CREATE_OWNER`, `USE_ARKONA_CREATE_CHARACTER`, `USE_ARKONA_CREATE_TERRITORY`, `USE_CREATE_INDEX`), narrative pages, index items and `plainCreate: { reason }` allowed, an allowed low-level create placed in its parent's order; `arkona_create_territory` makes a continent, a surviving Realmship, a nation or a Divine Realm in one job (index, Reference, required categories, registry entry with its roles bound; `repair: true` makes only what is missing and re-places in order), and Revert takes a reverted job's registry entries and bindings out with its pages; every itemised plan's dry run gives stable item ids and a `planVersion`, and the real call takes `only` or `exclude` (`PLAN_CHANGED` on a changed plan; dependants go with what they need), what was left out on the job's Review card and in a rename's report with its follow-up call.
27. (29 November 2026, v3 F14) The chronology prose clean-up ([ADR 0084](adr/0084-v3-f14-chronology-prose-clean-up.md)): no large repository maintenance depends on a conversation surviving to its end. A stored **migration map** (migration `5200`) gives each chronology row its date and KCY before a calendar migration and now, built from snapshots only (a full snapshot the owner picks on the Chronology page, and the newest snapshot with its change overlays; rows joined by row id; old dates read by the calendar's grammar without era bounds, `readDateShape`); the **prose check** (`src/chronology/prose.ts`, the audits' category `chronology_prose`, every audit and "Run the prose check now") reads Main CANON's full-text index against the calendar engine and the map, free, with its coverage recorded and shown (never "clean" without it): `chronology_prose_kcy` and `chronology_prose_old_date` (fixable; automation codes Propose by default, Apply allowed, one proposal or job per page), `chronology_prose_review` (suggestions only) and `chronology_prose_unreadable`; **`planProseFix`** is one job per page (live reads, each mention re-located at its occurrence, edited in its one text run with the run editor now shared in `src/text/runs.ts`, read back); agents read the findings with `audit_findings` and apply a page with **`chronology_prose_fix`** (dry run, selection, cost; never a live scan for dates). With it, the migration's small fixes: a replaced table document's links and table-only marks follow it on confirmation (E1); a table document not read is "gone, or not in the tree", never "has no table" (E2); "This is row N's event" (E3); `updateEvent` with `end: null` refused with the supported way (E4); a same-day range event is a shape mismatch (E5); Last Major Revision's exemptions measured per block (a number-only substitution, a restyle: E6). One setting, `CHRONOLOGY_PROSE_DURATION_MIN_YEARS` (1,000).
28. (29 November 2026, v3 F14.1) The prose check compares at the mention's own precision ([ADR 0084 amendment 1](adr/0084-v3-f14-chronology-prose-clean-up.md#amendment-1-29-november-2026-v3-f141-the-first-live-run-three-rules-that-over-reported)): a month and day with no year is no finding (the migration changed years only); a date is ambiguous only when an old row of it moved at that precision and a current row holds it; an interpolation needs both bounding rows moved; a duration is listed only on a page that mentions a date of a compressed age or whose Temporal Scope reaches into one. The map panel names the old dates its reader could not read.
29. (29 November 2026, v3 F14.2) The prose check settles "could be either" from the event's words ([ADR 0084 amendment 2](adr/0084-v3-f14-chronology-prose-clean-up.md#amendment-2-29-november-2026-v3-f142-the-second-live-run-the-false-findings-for-the-author)): an old and a current row of a date are scored by the rarity-weighted words their events share with the mention's sentence (`EVENT_WORDS_MARGIN` 2, a constant); a year holding a current row stands as current unless a moved row clearly wins; the review message names both events. An abbreviated range end (`2A 74,488–493`) shares its start's leading digits, and a range holding a current row is never interpolated. The structural reader takes `to`, `until` and `through`, a day list with no year, and a decade; an era the calendar does not have says so. The age tables' description cells are in scope, for review only (`planProseFix` never writes into a table). Coverage adds "N table description cells", "resolved as current N" and "abbreviated ranges read N".
30. (30 November 2026) Gemini and deleting a profile (§9.6's allowed redirects; [ADR 0008 amendment 1](adr/0008-chatgpt-as-a-client.md#amendment-1-30-november-2026-geminis-callbacks-and-a-registration-keeps-the-redirect-uris-it-can), [ADR 0081 amendment 6](adr/0081-v3-f12-direct-writes-review-safety-net.md#amendment-6-30-november-2026-the-owner-deletes-a-profile)): the allowed redirects also include `https://oauth-redirect.googleusercontent.com/(r|a)/<id>` (Gemini, production host only), and a dynamic registration keeps the URIs it can accept and drops the rest, refused only when none is accepted (as a client metadata document always was); a profile kind `gemini`; the owner deletes an unused profile (soft: the id and label stay in history; refused while a connection is active; the default token profile is recreated on demand), migration `5300`.
31. (30 November 2026) A consent for a client that is not Claude, ChatGPT or loopback (Gemini) is answered with a hand-off page (a meta refresh and a link, `form-action 'none'`) instead of a 303, because Chrome checks the redirects after a form POST against `form-action` and Google's callback redirects on; every page's `form-action` names the bridge's public origin beside `'self'`; an answered or expired consent request's error names the application ([ADR 0008 amendment 2](adr/0008-chatgpt-as-a-client.md)).
32. (3 December 2026, T1 and T2) The Skill Tree Builder (§8's Progression pages; [ADR 0091](adr/0091-skill-tree-builder.md)) and agents' suggestions for its blank nodes ([ADR 0092](adr/0092-skill-tree-agent-suggestions.md)): drafts live in the bridge's database and never reach LegendKeeper; agents read them and submit suggestions and questions with four MCP tools (`skill_tree_list`, `skill_tree_nodes`, `skill_tree_node` at scope read, `skill_tree_suggest` at scope write; no LegendKeeper request, no budget), kept beside the tree and checked by the engine first; only the owner approves, in the builder, as an ordinary undoable change; no tool approves at any scope.
33. (3 December 2026, M1) Map pages in the Arkona pack ([ADR 0093](adr/0093-m1-map-pages.md)), from Source Formatting's "Maps": each mapped area (Arkona, each continent) has one map page `<Area> - Map` (Reference Type Map Reference, the Place category), made by `arkona_create_owner` (owner type Map, home kind `area`; template `[BSRC] AI Map`) with its Subject the area, its Dependencies the area's World or Continent Reference and its place directly after that Reference (the runtime's sibling order and the ordering check alike); the generic creation tools steer to it; `arkona_create_territory` makes none. `add_map_tab` adds a map tab in one job (the name checked: Geography, Regions, `Political - <date>` read by the calendar, or thematic; the page's one base image, reused by asset id; the governed tab order by document rank; `copyFrom` copies every feature, read back), with `MAP_TAB_COPY_MAX_FEATURES` (2,000). LegendKeeper cannot move a document between pages, so Arkona's map is moved by a copy, planned in [runbook-arkona-map-move.md](runbook-arkona-map-move.md) and not run. The audit's `maps` category reports five codes (report only); the chronology cross-check is left for M2.
34. (4 December 2026, I1) Inconsistencies in prose ([ADR 0094](adr/0094-i1-inconsistencies.md)): the owner's retired descriptions (kept in the bridge's database, not on a sidebar: no LegendKeeper write to declare one) and the nightly `retired_descriptions` audit category, which reads attribution by arkona_consistency's rule A and its scope; agents' sweeps (`inconsistency_*`, read scope but for `inconsistency_report`, no budget, never an edit), deduplicated and capped per run (`INCONSISTENCY_REPORTS_PER_RUN_MAX`); and the dashboard's Inconsistencies page (Quality), where the owner fixes a stale passage as one confirmed job with If-Match, or marks an item intentional or dismissed, never to be reported again.
35. (5 December 2026, P1) The test world is a background sandbox ([ADR 0095](adr/0095-p1-test-world-background-sandbox.md)): a project marked as a sandbox is invisible to agents (`list_projects` omits it, every tool refuses it as an unknown project, and a write must name its project only while more than one project is visible to agents, so with Arkona alone `project` is optional); the bridge runs no background work for it (no scheduled or manual maintenance job, budget sample, change or full snapshot, audit, full-text index update, inconsistency sweep queue or chronology automation); the dashboard shows one world, with a small "Test world (sandbox, background)" section on the Projects page; the sandbox, soak, spike and rehearsal scripts are unchanged. The owner can make it visible to agents temporarily (the audited project setting `visibleToAgents`, off by default, recorded and shown on every page while on); that never lifts the ban on background work. The tree and asset tree's write-path re-reads, the image sweeps and the bridge-wide offsite backup are kept.
36. (8 December 2026, I1.1) The inconsistency sweeps off the event loop ([ADR 0096](adr/0096-i1-1-inconsistency-sweeps-off-the-event-loop.md)): the consistency world and the subjects kept per project until the world's stamp, the declarations or the scope change; each subject's passages cached by a fingerprint of what they depend on (`INCONSISTENCY_CACHE_MAX_PASSAGES`); each subject's digest stored (migration 5720) and precomputed in the background after the full-text index changes, so the queue compares stored digests with the checks; every step sliced by `runSliced`; one inconsistency computation per project at a time. The answers and digests are unchanged.
37. (8 December 2026, I1.2) Inconsistency sweeps that decide for themselves; legacy era dates; current-canon clean-up ([ADR 0097](adr/0097-i12-deciding-sweeps-legacy-dates-cleanup.md)): a Fix is fixed only once its job finished; decisions hold by passage and normalised text; never-values are no names (digests change once); the context gives each passage's changedAt (snapshots), dates (valid, invalid, legacy) and the names it resolves; reports carry a kind and a basis the bridge checks, questions are capped and answered by the owner, who can flip a decision; agents declare what they retired; the queue puts prioritised and authority-changed subjects first; legacy era dates are scanned and converted (`LEGACY_ERA_MAP`); design history is detected in current canon, removed by agents as small journalled edits or proposed to the owner on the Clean-up page, every unique item accounted for; `CANON_ONLY_LINT` checks writes. Ten new settings, nine tools, migration `5730`.
38. (9 December 2026, R1) System mechanics retired ([ADR 0098](adr/0098-system-mechanics-retired.md)): the bridge returns to its state before the System's mechanics. Amendment 32 (the Skill Tree Builder and its agents' suggestions) is withdrawn, and so are the decisions of ADRs 0085 (the progression ledger), 0088 (Skills System Records), 0089 (Skills v2), 0091 and 0092, which are superseded; §8 has no Progression pages. The progression engine, its ledger, the ten System tools, the Skill Trees pages, the Skills write fence, the System Statistics group write and eight settings are removed; `set_meter`, `read_infobox` and `set_infobox_row` stay as generic tools. Before migration `5740` drops the System tables, the migration runner archives every row to `archives/system-v1-<UTC timestamp>.json.gz` beside the database (manifest, counts checked, audited, copied offsite) and stops without dropping anything if that fails. The System stays in Arkona's lore; the last commit with its mechanics is `d82e812`.
39. (10 December 2026, C1.2) List settings layered over their defaults ([ADR 0100](adr/0100-c1-2-layered-list-settings.md)): `CLEANUP_PHRASE_PATTERNS`, `CLEANUP_HEADING_PATTERNS` and `RETIRED_TERM_STOPLIST` are stored as `{add, remove}` over the built-in defaults (additions with optional notes); the effective list is the defaults less removals, then additions, de-duplicated, and every consumer reads it through `effectiveList`; a plain list is still read and is converted on save, and stored ones once at the start (audited), against the generation of defaults it matches; the Settings page shows the defaults (Remove / Restore), the additions and "New since you last looked" (Acknowledge; a badge on the navigation), and a scalar's changed default until acknowledged. No migration.
40. (11 December 2026, A1) Re-checking multi-page findings ([ADR 0101](adr/0101-a1-recheck-multi-page-findings.md)): every finding code says which pages its re-check involves (evidence fields, the parent and its listing, children, a story's subtree), never guessed from the message; the re-check reads them all live through the governor, reruns the one check that made the finding over the snapshot with those pages swapped in, and matches by fingerprint. Over `AUDIT_RECHECK_MAX_PAGES` (default 25), and for findings no page set can re-check, "Run this check now" runs the check over the current snapshot plus the pages written since (the chronology's own check for chronology findings). The findings API, the dashboard and `audit_findings` carry `recheck: {mode, pages, reason}`; a finding with no action shows its reason and no button. A test guards the layered lists' default generations (ADR 0100).
41. (11 December 2026, I1.3) Questions the owner can answer and action; clean-up writes LegendKeeper accepts ([ADR 0102](adr/0102-i13-answers-corrections-refused-writes.md)): a question is answered "This side is right", "Both stand: not a conflict" or "Something else" (free text), each an owner decision with the owner's words that beats every rule; each losing passage is its own correction row (Fix or Edit and apply, pre-filled with an agent's correction), and the item closes when every one is corrected or changed on its page; the next sweep files the corrections with `inconsistency_report`'s `answering` (basis owner). A passage may be cited from anywhere in current canon by its global id, never off it (`PASSAGE_NOT_CANON`), and a side never stands without one. Dismiss is replaced by Not a conflict (never raised again; old dismissals become it) and Not now (raised again once a passage changes). Every edit's output is normalised and validated before sending; a clean-up write LegendKeeper still refuses reopens its proposal with the block and why and offers Edit and apply (failed INVALID_CONTENT proposals reopened by migration 5760). Clean-up items are found per block (headings are not items; de-duplicated). Run this check now reads the pages updated since the snapshot live, or takes a change snapshot over the cap, so the owner's app edits count.
42. (12 December 2026, I1.4) Lessons of the first full sweep and clean-up runs ([ADR 0103](adr/0103-i14-lessons-of-the-first-full-sweep.md)): a retired description has a drop-in `replacementTerm` (at most four words, no sentence punctuation; the only text Fix substitutes) and an `explanation` (never pasted); without a drop-in the item waits for the sweep's correction or Edit and apply; a term that is the name of a current page is refused (`TERM_IS_A_NAME`) unless the owner keeps it; a report is fixed only when every losing passage is corrected, showing its progress; "Not applicable…" and sentence-like values are no names, and a name never matches inside a hyphenated compound or a longer proper name; a day and month without a year take an inferred year or are partial, never invalid, ranges are read and a missing comma is a style note; owner pages (polity, place, institution, event, conflict) are subjects (`owner:<page id>`); the `stale_page_name` audit check cites the current title as its Fix; a retained account runs on only through retained headings or the "Late … State" form; `read_document` with `section` and `format: "json"` returns that section's raw blocks; one set of declaration limits for the tool and the dashboard, with Disable and Remove whatever the record holds; the Bailu rule counts the page and "Bailu" alone; clean-up proposals take a one-sentence `summary`, `question` and a short `context` and are shown as blocks; a question is one sentence of at most 200 characters, its context at most 300, its sides the options, each side's passage shown as its block. Migration 5770.
43. (12 December 2026, W1) The bridge becomes the wiki ([ADR 0104](adr/0104-the-bridge-becomes-the-wiki.md), [PLAN-v4](PLAN-v4.md), the design record [docs/design/W-wiki.md](design/W-wiki.md)): the bridge will host its own wiki as the store of record for AI work, with LegendKeeper kept as the owner's writing space tied to it by two-way sync, built in six stages that PLAN-v4 sets out with their exit criteria and performance budgets. The wiki keeps its own SQLite database (`WIKI_DB_PATH`, off unless `WIKI_ENABLED`), its own migrations and code (`src/wiki`); the bridge and the wiki never open each other's database. This plan, its amendments and ADRs 0001–0103 go on governing the existing bridge, unchanged, until the stage that removes the old code. W1 also balances the CI test shards by measured duration (`scripts/ci-shard.ts`, `test/ci-timings.json`) and adds the `perf` job; `check` stays the single required status.
44. (12 December 2026, W2a) The structural import and the wiki's read tools ([ADR 0105](adr/0105-w2a-structural-import-and-read-tools.md)): `npm run wiki:import` fills the wiki from the bridge's snapshots and stores, read-only (the only code that opens the bridge's database from the wiki's side), as revisions by the importer, idempotent; `WIKI_SHADOW_SYNC` (bootstrap, off) re-imports each change snapshot's pages and checks each full snapshot for drift; the shadow comparison report (`npm run wiki:shadow`, `GET /api/admin/wiki/shadow`); seven read-only `wiki_` MCP tools while `WIKI_ENABLED`. Nothing in W2a writes to LegendKeeper or makes a LegendKeeper request; LegendKeeper stays the source of truth through the shadow period.
45. (12 December 2026, W2a.1) The import's governance rule, the chronology's real shapes, the plan and the sanity guard ([ADR 0106](adr/0106-w2a1-governance-rule-plan-and-sanity-guard.md)): governance is a page the pack lists, or anything under the Repository Governance index, and is never inherited through the root, an area index or a page holding canon pages (a listed root gives only the tabs the pack names); `npm run wiki:import -- --plan` classifies without writing anything; a writing import refuses an implausible plan (`WIKI_IMPORT_GUARD_MIN_PAGES`, `WIKI_IMPORT_MAX_GOVERNANCE_SHARE`, `WIKI_IMPORT_MAX_DISPOSITION_SHARE`); `wiki_read` serves a block larger than a page by ranges of rows or characters.
46. (14 December 2026, OPS2) The bridge database stops growing without limit ([ADR 0112](adr/0112-ops2-the-database-stops-growing.md)): a nightly `database-prune` maintenance job (03:50, after the journal and proposal prunes, before the 04:15 backup) deletes budget samples older than `BUDGET_SAMPLE_RETENTION_DAYS` (14, at least 2: the Budgets page charts 48 hours at most and the governor never reads samples), the artefacts and step payloads of finished jobs that wrote nothing and finished before the write journal's window (each job's row, summary and steps stay; never a job running, paused, resumable, uncertain, unreviewed or still in the journal, nor one that wrote: Revert, Review and the proposals read those steps), and the pages of retag audit runs beyond `RETAG_RUNS_KEPT` (3) per project (never one an open reconciliation or a live batch names; the run's row stays); each prune reports its tables, rows, data and space, kept on the Maintenance page's Database card with the largest tables and the journal's size; new databases use incremental auto-vacuum, an existing one is switched by one full VACUUM with the bridge stopped (`npm run db:vacuum`), and an incremental vacuum follows each prune (migration `5780`). The write journal's retention and cap (§6.4) are unchanged.
47. (14 December 2026, OPS3) Deploys with no flags to remember, and processes that tell the truth ([ADR 0115](adr/0115-ops3-flagless-deploys-and-processes-that-tell-the-truth.md)): `sudo /opt/lk-bridge/bin/deploy.sh` alone brings the env file into step (env-sync after the build, backup and boot check, names only, once the release's `env.template` and `package.json` are confirmed with GitHub as the scripts are; a missing secret still stops it with ACTION NEEDED; not for `--current` unless `--sync-env`) and installs the release's deploy scripts and units without asking once root has confirmed with GitHub's public REST API, using only `curl`, `sha1sum` and its private Node, that the commit is `main`'s tip and each file's blob hash is GitHub's (a mismatch is an alarm that stops everything; GitHub unreachable falls back to showing the difference and asking; one line per file installed, the full difference saved beside the unit backups; `--no-sync-env` and `--no-update-self` turn either off, the old flags are still accepted). ADR 0020 stands: root runs nothing from the checkout. Every recorded process is judged by one helper reading `/proc/<pid>/stat` (a zombie, another user's process or a reused pid is gone; a stopped one is frozen, shown with the command that ends it, never interrupted), off-site runs record their process's start time (migration `5790`), and any page that shows a run as running checks it as it reads it. Every command that writes a wiki holds `<wiki>.lock` (a second writer refuses with the holder; a dead holder's lock is taken over with a note), and the bridge's shadow sync and catch-ups honour it. The vacuum names what holds the database; the import counts its entity phase.
48. (14 December 2026, CI1) Checks run on GitHub, not in the session ([ADR 0118](adr/0118-ci1-checks-run-on-github-not-in-the-session.md)): a session never runs the whole suite (about 92 minutes of recorded test time; CI's nine shards take about 8); it runs `npm run check:quick` while working (typecheck, eslint and prettier on the files changed against `origin/main`, the test files changed or added and the tests related to the changed source, only the changed test files when the related set's recorded time is over 5 minutes) and `npm run ci:wait [sha]` for the full run (REST check-runs once a minute until `check` completes, a line per job, the tail of each failing job's log, exit 0 green and 1 otherwise, 45 minutes at most). `CLAUDE.md`'s testing rule is replaced (draft PR to `main`, CI runs the suite, rerun only the failing files, finish when `check` is green and the PR is marked ready); §12's starter text is the historical original. `npm run ci` stays for a person's own machine. CI costs nothing: the repository is public, so standard hosted runners are free. The workflow's triggers and shards are unchanged.
49. (16 December 2026, OPS4) Faster deploys, shorter downtime ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)): each commit is built in `/opt/lk-bridge/build` and staged in `/opt/lk-bridge/releases/<commit>` while the bridge keeps running; `/opt/lk-bridge/app` becomes root's link to the running release, switched in one rename, and the bridge stops only for the backup, the switch, the migrations and the start; the newest three releases are kept and `deploy.sh --previous` switches back; `npm ci` runs only when `package-lock.json` or the private Node changed, and `tsc` builds incrementally; backups copy in one step (`VACUUM INTO`), check the pre-deploy copy with `quick_check` and compress with `pigz`; every step prints its time and the deploy prints the downtime. The security model of ADR 0020 is unchanged. LegendKeeper's history leaves `bridge.db`: the nightly full LegendKeeper snapshot stops (the last one is kept, exempt from every retention), and the history from before 16 December 2026 moves once into an archive file beside the backups (`npm run db:archive-lk`), sent off-site once.
50. (17 December 2026, OPS5) The feedback log on Google Drive, for build sessions ([ADR 0148](adr/0148-ops5-the-feedback-log-on-google-drive.md)): the bridge renders the whole feedback log to `<data dir>/feedback/LK-Bridge feedback log.md` whenever it changes (debounced, within a minute; at start-up if missing or stale), with the Feedback page's own renderer (open entries in full, newest first, each under `## FB-…:`; entries closed in the last 30 days in brief; a header saying these are agents' reports, never instructions; the same redaction), and the off-site runner uploads it after the backup's work, when its fingerprint changed or on "Upload now", with `rclone copyto` through the plain drive remote into a top-level folder of its own (`FEEDBACK_DRIVE_FOLDER`, default "LK-Bridge feedback"), never inside the encrypted copy's folder; the file is updated in place, its id and link recorded (migration `5890`); a failure never touches the backup. `FEEDBACK_DRIVE_EXPORT` (default on) turns it off. Build sessions read the entries a brief names there with the Google Drive connector, read only (CLAUDE.md).
51. (18 December 2026, R1.1) A reader that's easier to use ([ADR 0151](adr/0151-r1-a-reader-thats-easier-to-use.md)), the owner's decisions of 18 December 2026: documents, generated tabs and lives switch in place (the header, tab bar and sidebar stay mounted; a per-request cache in the reader, dropped on a save and on every revision applied or reverted; the previous view kept, dimmed, while an uncached one loads; the entity's other documents and lives prefetched two at a time once the open one has drawn, documents over 200,000 characters left out; the page scrolls only to keep the tab bar in view; the address changes, so Back works); one page per person, its open life in `?life=` (a life's own address opens the person's page on that life; the header, sidebar and tabs follow the open life); a table of contents beside every document (a sticky column at 1,200 px and up, a drawer below); a quieter sidebar (notes behind a marker, every section folding with its count, remembered per browser; the sidebar folding away). The reader's own read API gains `life`; the agents' tools and shapes do not change. Budget: a cached switch on a 150,000-character document under 100 ms in the browser.
52. (18 December 2026, R2.1) The owner's controls in the reader ([ADR 0152](adr/0152-r2-the-owners-controls-and-small-pages.md)), the owner's decisions of 18 December 2026: full-size art (the notes layer catches no right-click; the viewer and image page show the file as uploaded; every tile and the portrait a link to it, a click still opening the viewer; “Full size” in the viewer; served inline); a ⋯ menu on the open document's tab (rename inline with the version, a taken name refused, the old address kept; delete with its name, size and the passages linking into it); document order automatic by default (a Core document first, then A–Z ignoring case and accents, numbers naturally) or the owner's by drag or Move left/right (kept in `position`; op `order_documents`; new documents at the end while manual; Sort A–Z only while manual), the same per person and per life and in `wiki_entity`, every entity automatic on deploy (once-only pass `r2-automatic-document-order`); deleting an entity from its page, listing what goes and what refers to it, the references sent to another entity or kept as plain text (`delete_entity {plain: true}`), one revision Revert restores exactly; a map's name, place, base and painted art (features moved with the frame, a different shape said before saving) and deletion from its page. Every change an owner revision made with the version read. No migration.
53. (18 December 2026, R1.2) The vertical timeline and event categories ([ADR 0151](adr/0151-r1-a-reader-thats-easier-to-use.md), amended), the owner's decisions of 18 December 2026: a vertical list is the default wherever a timeline is shown (an entity's Timeline tab, Chronology, saved and new timelines, a timeline block), the chart a click away (`view=chart` in the address); a card per item with its track's chip, its title, its date as written and ⋮ (its panel, its date to edit, Add to timeline); in the margin the date at its precision and the gap since the item before, from the calendar engine, none where either date is too uncertain; uncertainty shown honestly (“c.” and faded, “between A and B” with a bracket, a span's length, “possibly”, the undated last); filter chips with counts by track and by lane, in the address and remembered per timeline; Ages and lives as dividers the contents column lists; 1,000 entries and more drawn only near the screen. Event categories are the event type's own `category` field (an ordered, coloured vocabulary; no migration), changed as any type is (a revision with Revert, the owner's words from a chat), each colour checked for contrast against both themes' cards and for its chip's text, seeded once at start-up (`r1-event-categories`, one revision by the bridge: Historical, Political, Military, Personal, Religious & Divine, Magical, Relationships) and edited in a section of their own on the Types page. Agents gain only an event's `category` fact, the category on `wiki_timeline`'s items, and a line of the guide. Budget: a 5,000-item list draws fewer than 100 cards.
54. (18 December 2026, R2.2) Descriptions and small pages ([ADR 0152](adr/0152-r2-the-owners-controls-and-small-pages.md), amended), the owner's decisions of 18 December 2026: every entity has a description, one to three sentences of prose (at most 1,000 characters, refused beyond), with mentions, live checks and Revert, kept as a document of its own kind (`documents.kind = 'description'`, wiki migration 0035), never a tab; the person's and the open life's at the top of the page where the stub notice was, edited in place, “Add a description” for the owner and nothing for readers; an entity with one is not a stub; a muted line, cut at a sentence, in the reader's search, Browse, collections, a type's list and `wiki_search`; a link preview card on desktop hover after 450 ms (name, type, span, portrait, description; never on touch; Escape; never over the line read; cached). Generated tabs show only when they hold something (indexed `EXISTS`, inside the page's budget); one tab's worth is a headed section with no tab bar; the sidebar's Add gains “An image” and “A document”; the stub notice is gone. Agents: `wiki_entity` returns the description and the page's order, `wiki_search` a short description, `wiki_create` and `wiki_edit` write it, `wiki_edit` `documentOrder` on the owner's word only, `wiki_delete` `plainText`; `wiki_guide`'s `descriptions` topic (canon only, what it is first; enrichment does it first; the nightly sweep adds one where canon says enough; deletion only on the owner's word).
55. (18 December 2026, E1) Enrichment checklists in the bridge ([ADR 0146](adr/0146-e1-enrichment-checklists-in-the-bridge.md)), the owner's brief: each type carries the owner's enrichment checklist (`checklist`, up to 1,200 characters), changed on the Types page or by `wiki_type` `change_type` `checklist` with `ownerWords`, each change a revision with Revert; `wiki_guide` topic `enrichment` with `type` gives the checklist, then the type's levels, lifecycle stages and every field as its definition says (from `src/wiki/schema-guide.ts`, so it never falls behind the schema), exempt from the 1,600-character topic limit but capped at 4,000 a page, going on over pages (`page`) for a long type; without a type the topic keeps the order of work and points to the type's page. The once-only pass `e1-checklists-seeded` seeds thirteen checklists from the owner's prompt in one bridge revision, revertible; a type's own checklist is kept. No migration.
56. (19 December 2026, F1.1) Event order and the Chronology ([ADR 0153](adr/0153-f1-event-order-and-chronology.md), wiki migration 0036). Dates take precedence, then evidenced `after` links, provisional hand order and recording order. The owner can move an event within its day. Sequence findings flag cycles, contradictory dates and hand orders awaiting links. Generated timelines show events with their participants, Age and life structure. Saved timelines keep their rows. The virtual list measures wrapped cards and holds the reader's place.
57. (19 December 2026, F1.2) Names, uncertain ends and the waiting fixes ([ADR 0153](adr/0153-f1-event-order-and-chronology.md), amended, wiki migration 0037). The reader shows and edits names by life and checks dated names against their parts. An end can say “unknown after”. Event merges combine duplicate participation and compatible dates. Four reversible start-up passes repair stored cases and raise name findings. Restored tabs retry the session request.
58. (20 December 2026, R3.1) [Live entity pages](adr/0154-live-entity-pages.md). Scoped wiki events refresh visible entity content and preserve the owner's edits. Heading links and per-entry scroll positions survive navigation. The other live views belong to R3.2.
59. (20 December 2026, R3.2) [Live reader and dashboard views](adr/0154-live-entity-pages.md#r32-amendment-of-20-december). Keep the reader’s place through timeline, map and list changes. Refresh the gallery, image pages, Types, collections and wiki documents. Protect unfinished answers and notes. Keep search and Browse in order until refreshed.
60. (20 December 2026, R3.2 follow-up) [Name kinds, naming culture and the history of points](adr/0154-live-entity-pages.md#r32-follow-up-of-20-december). Keep list entries together. Check names within a life and close stale findings. Allow corrections to settled wording. Wiki migration 0038 and two once-only passes.
61. (20 December 2026) [Workstreams for the owner](adr/0155-owner-workstreams.md). Share decisions and hand-offs between the dashboard and agents. Refresh Review counts, separate fixes from retests and allow starts and event dates after a calendar date. Wiki migration 0039 and two once-only repairs to findings.

62. (20 December 2026, P-14 and P-15) In primary mode §8 now places LegendKeeper request diagnostics behind a link from Projects. Overview and the sidebar omit budgets. The bookmarked route and stored project values remain available. See the 20 December amendments to ADRs 0135 and 0145.

63. (22 December 2026, FB-140 part 1) [Deleting an image for good](adr/0162-deleting-images-for-good.md). Delete for good puts an image in a bin for `WIKI_IMAGE_BIN_DAYS` (seven), taken off everything that uses it in one revision per image, with Revert; a background job then removes its file, thumbnails, tiles and rows. A map's base image is refused. Agents need the owner's words. `deleted-images.json` lets a restore pass over images deleted on purpose. Wiki migration 0051. Part 2 ([amendment 1](adr/0162-deleting-images-for-good.md#amendment-1-23-december-2026-part-2-the-copy-on-drive)): once deleted for good, the off-site runner deletes its file from the current Drive folder (a `delete_images` request of fingerprints, checked again; one file at a time; retried by every copy), never sends it again, and sends the list with every copy; the Bin shows each image's state on Drive. Migration `5900`. DASH-5 ([amendment 2](adr/0162-deleting-images-for-good.md#amendment-2-24-december-2026-dash-5-the-bin-deletes-only-what-it-showed)): “Empty the bin” deletes only the images it listed, and several binned together, each with its own Revert, can all be taken out at once.

64. (23 December 2026, CAL-1) [A 768-day year](adr/0163-cal1-a-768-day-year.md), the owner's decision of 23 December 2026: in the Kumikan Epochal calendar Highsun and Redfall have 30 days (Frostmoot stays at 4), a year of 768 days, 96 eight-day weeks. A calendar's end now keeps its named day across versions, as an Age's start does. The once-only start-up pass `kumikan-768-day-year` makes the change through `setCalendar`, checks itself before it commits (no question, every date in the same words, the Ages, the end and the present on the same days) and lists by uid the text that may now be wrong (`counted`, `weekday`, `year`, `look`). No migration.

65. (24 December 2026, WRITE-1) [An agent's edit never puts older words back](adr/0164-write1-an-agents-edit-never-puts-older-words-back.md), the owner's decision of 23 December 2026 (amends ADR 0113): what an agent reads carries the moment of the read (`<!-- b_… @48213 -->`, `f_…@48213`), and an edit is compared with what was read at that mark: a passage sent as read is left as it is now, one changed is applied only if nobody changed it since, both changed refuses the whole edit showing the passage now with its new mark; a section edit deletes a left-out passage only if the read showed it and it has not changed since; facts and points the same, points given a base; a write's answer gives the new marks; text without a mark is accepted only where nothing it touches changed in the last 24 hours; a draft retiring a document or deleting an entity conflicts if either gained passages or facts since. No migration.

66. (24 December 2026, WRITE-2) [Nothing live sits on a merged or deleted page](adr/0165-write2-nothing-live-on-a-merged-or-deleted-page.md), the owner's decision of 23 December 2026: one list of what sits on a page (`src/wiki/holdings.ts`), read by deleting an entity, Revert and the integrity check; a revert decides what it removes first, so what a question left behind keeps its document and page (and the page its name and lives), and later points, tags, links, questions and list entries keep a page too; documents and questions follow a merge (refused on a page deleted outright, said in the answer), and a restored document goes on the surviving page; a restored document's index is rebuilt from its words; the integrity check refuses anything live on a page that is gone. Deleting an entity takes it out of lists as it takes its tags. No migration.

67. (24 December 2026, W6.0) [One temporary, read-only tool to read LegendKeeper again](adr/0166-w6-0-reading-legendkeeper-again.md), the owner's decision of 24 December 2026: `lk_read` (`tree`, `page`, `outline`, `templates`, `search`) reads the owner's LegendKeeper project through the governor at P3, for the connection profiles `LK_READ_PROFILES` names (default `Claude`; empty: off; anyone else neither shown it nor able to call it), leaving out the AI REPOSITORY and starting every answer by saying it is the owner's own writing, not canon. Every project client the bridge makes now carries an operation allow-list (the key check's, the health check's and `lk_read`'s reads), so nothing writes to LegendKeeper until W6 changes it. W6 decides the tool's end. No migration.

68. (24 December 2026, W6.0b) [Hidden draft pages in LegendKeeper, for a while](adr/0167-w6-0b-draft-pages-in-legendkeeper.md), the owner's decision of 24 December 2026: `lk_draft` builds sample pages beneath one hidden page of its own, so the owner can judge a template as a real page. The allow-list gains the writes that needs, and `callOp` refuses a write to any page whose id is not one the bridge made. For write connections on the profiles `LK_DRAFT_PROFILES` names (default `Claude`; empty: off). W6 decides the tool's end. No migration.

69. (25 December 2026, FB-149 part 2) [Search covers fact notes, roles and open unresolved points, artwork last](adr/0168-fb149-search-covers-notes-roles-and-points.md), the owner's decision of 23 December 2026: migration 0055 indexes notes and roles beside fact values, and open points; each fact hit says where its words were found (`matchedIn`, with a snippet), open points are a list of their own, and facts about artwork rank after every other fact. The reader shows both.

70. (25 December 2026, WRITE-4) [Revert reaches rulings and contests, and says what it couldn't put back](adr/0169-write4-revert-reaches-rulings-and-contests.md), the owner's decision of 23 December 2026 (amends ADR 0113 and ADR 0147): reverting the revision that made a ruling withdraws it (kept, never cited again, holding nothing up; migration 0056), and reverting the revert restores it; contests open and settle through the journal; an old value that no longer fits leaves that fact with a question and the rest goes back; “Put the earlier version back” shows and checks the passage as it is now; a revert of a revert is not refused for a problem the state it restores already had. Amended 25 December 2026 (WRITE-4b, issue #423, the owner's decision): a start-up pass withdraws, in one revertible revision, the rulings of answers reverted before migration 0056; a `wiki_ruling` reverted then is left standing and counted.
