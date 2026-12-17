# ADR 0139 — W5a.3: agents import art, and the last LegendKeeper sweeps stop

**Status** Proposed, 17 December 2026. Governed by [PLAN-v4](../PLAN-v4.md) (W5) and the design record's topic 7 (art,
[W-wiki](../design/W-wiki.md)). Extends [ADR 0133](0133-w5a1-images-in-the-model-and-identifying-art.md) (agents
identify art; authority needs the owner's cited ruling) and [ADR 0134](0134-w5a2-the-gallery-thumbnails-and-art-import.md)
(the owner's art import), and [ADR 0137](0137-ops4-faster-deploys-shorter-downtime.md) (OPS4 stopped the nightly
snapshot). Outbound fetching is ADR 0003's and the upload guard's (`src/mcp/tools/upload-source.ts`, `upload-http.ts`),
unchanged.

## Context

In the LegendKeeper era an agent could bring art in (`upload_image`, from base64 or a URL). Since the switch-over that
tool is withdrawn, and W5a.2's import is the owner's alone, on the Gallery page: an agent that finds or is given a
picture can identify art already held, but cannot add any.

In primary nothing reads LegendKeeper's tree or assets any more: the snapshot that read them stopped in OPS4, the
appraisal and the LegendKeeper-era readers are withdrawn. Yet the repository tree's hourly sweep and nightly check, the
asset tree's refresh and nightly check, and the template list refresh still ran, spending LegendKeeper requests for
nothing.

## Decisions

### 1. `wiki_image` imports art

- **`import`**, beside the existing looking (`entity`, `queue`, `batch`, `asOf`): `images`, each with `base64` (a
  `data:` URI is accepted) **or** a public https `url`, an optional `name` and `credit`; for the whole call `depicts`
  (uids or names), `outfit`, `period`, `alsoHeld`, `authority` with `rulings`, a batch `name`, and `waitSeconds`
  (0 to 25, default 15). `import` beside `entity` or `queue` is refused. In shadow it is refused like every wiki write
  (`WIKI_SHADOW`).
- **Caps per call, checked before anything is fetched or stored:** `WIKI_ART_IMPORT_MAX_IMAGES` (default 20, 1 to 100)
  and `WIKI_ART_IMPORT_MAX_BYTES` (default 64 MiB, 1 MiB to 1 GiB), the base64 counted before decoding and every
  fetched image after; past either the whole call is refused (`TOO_MANY_IMAGES`, `TOO_LARGE`) and nothing is stored.
  One image is still capped at `UPLOAD_MAX_BYTES`, as every upload is. Both are live settings in the registry.
- **The owner's pipeline, shared** (`ArtImports.startAgent` beside `start`, one `begin` and `run`): WebP at quality 90,
  a WebP kept byte for byte; fingerprinted and deduplicated. A file the wiki already holds makes no new image; the
  answer names the image it is (`alreadyHeld`), and the call's choices apply to it only with `alsoHeld: true`. One
  batch per call, one revision for it, by the agent (`mcp:<connection>/<profile>`, tool `wiki_image`), on the Wiki
  review page and revertible. An image reverted away is not brought back by importing it again (`IMAGE_REMOVED`): the
  owner restores it from Review.
- **Provenance** (migration 0024): the batch records its author (null for the owner's and the LegendKeeper import);
  each item its source host (the URL's host only, null for base64) and credit. Nothing about a source URL beyond its
  host is stored or logged: the tool-call log keeps argument names and sizes only.
- **The answer:** the batch (`ib_…`), its revision and how to revert it, and each image's uid, name, whether it is new,
  host and credit; each new or held image's 320 px thumbnail as image content, so the agent sees what it brought in
  before it identifies it. Images refused one by one (a non-image, a fetch refused) are listed with their codes; a
  call that stored nothing is an error with the first refusal's code.
- **Long work is a job.** Fetching and conversion run in the background (sharp's threads, never the event loop), at
  most four fetches at once. The call waits up to `waitSeconds`; a batch still running answers `running` with its
  `jobId`, which `bridge_job_status` follows (`wait_seconds`), for the agent that started it only.
- **Outbound fetching reuses the upload guard unchanged:** https only, public addresses only, checked inside the
  connection's own DNS lookup, port 443 unless allowlisted, every redirect hop checked, `UPLOAD_MAX_BYTES`,
  `UPLOAD_ALLOW_URL_SOURCE` honoured; the fetch goes through the existing code, with no `fetch` outside the governor.

### 2. Authority stays Unreviewed without a ruling

New images are `unreviewed`. A call may set another authority only by citing rulings (`rulings`) and naming what the
image depicts; each cited ruling's scope must name an entity the image depicts (or that entity's person or lives), the
check ADR 0133 made for an agent's authority fact. The authority fact is applied after the depicts facts in the same
revision, so the check sees them. Without a ruling in scope the call is refused (`RULING_REQUIRED`) before anything is
fetched.

### 3. Placing art in a document

Annotated Markdown already wrote image blocks, but only for an address the bridge would download. Now `![caption](e_…)`
with an image entity's uid, or the address of a file the wiki holds (`/wiki-images/aa/bb/<sha>.webp`), makes a local
image block of that image (its file and uid; the caption its alt text), so `wiki_edit` places imported art in prose. A
uid that is not an image is refused (`INVALID`); any other address is left as before.

### 4. The guide and `bridge_info`

`wiki_guide` gains topic `art`: importing, credit, choices and `alsoHeld`, never setting authority without a ruling, the
job, and placing; topic `gallery` (identifying) points to it, and topic `markdown` names the image form. Each stays
under 1,600 characters. `bridge_info`'s newest are W5a.3's: `wiki_image`'s import, `wiki_edit`'s image by uid and the
topic `art`.

### 5. `wiki_image` is a write tool

Importing writes, so `wiki_image` is `access: 'write'` (`readOnlyHint: false`); its looking still runs read-scoped
inside. A connection with read scope no longer lists it (the invariant that a tool's annotation matches its access
allows no mixed tool otherwise; `wiki_feedback` and `wiki_collection` are the same).

### 6. The last LegendKeeper sweeps stop

In primary these join the frozen jobs (`FROZEN_JOBS`, `src/wiki/freeze.ts`), as `LK_SWEEP_JOBS`:

| Job                 | What it read                                        | Why it can stop                                                       |
| ------------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| `tree-sweep`        | every resource, hourly                              | the repository tree serves LegendKeeper-era tools and the snapshot    |
| `tree-check`        | every page's properties, nightly                    | the same                                                              |
| `asset-refresh`     | the asset library, six-hourly                       | the asset tree served the LegendKeeper-era art tools and the snapshot |
| `asset-check`       | the asset library in full, nightly                  | the same                                                              |
| `templates-refresh` | the templates, daily (found while listing the jobs) | it serves the creation and pack tools, withdrawn in primary           |

With those before it (`automation-run`, `assign-block-ids-sweep`, `audit-run`, `chronology-check`, `link-sweep`,
`snapshot-full`) every scheduled job that reads or writes LegendKeeper is stopped; a test checks that every built-in job
declared `usesLk` is frozen.

- **A frozen job never fires on its schedule** (before, it fired and recorded a skip each time) and shows no next run.
  Its view says `stopped: LegendKeeper is frozen (primary)`, enabled or paused; its stored flag and schedule are kept.
  **Run now** still records the skip.
- **Said where it is looked for:** each row of the Maintenance page ("Stopped" and why); a note on the Jobs and
  Maintenance pages naming the stopped jobs and what goes on (the session's `lkHistory.stoppedJobs`); `bridge_info`'s
  `legendKeeper.stoppedJobs` (the ids, why, the note).
- **What goes on:** the bridge's own jobs (budget samples, the prunes, `sqlite-optimise`, `snapshot-prune`,
  `snapshot-verify`, `database-prune`), the wiki's own jobs, the nightly wiki sweep (`wiki_sweep`, a scheduled agent's),
  and the backups and their off-site copy (systemd timers, outside the scheduler).
- **Left alone, not scheduled:** the tree and asset services' start-up resumption of a build that a stop interrupted,
  and their re-reads owed after a write. Neither runs on a schedule, and in primary nothing writes to LegendKeeper, so
  no re-read is owed.
- The switch-over check does not count these jobs' runs since the switch-over as automation left running
  (`STOPPED_AFTER_SWITCH_OVER`, as for the snapshot since OPS4).

## Consequences

- Agents can bring art into the wiki again, safely: deduplicated, credited, unreviewed until the owner rules, one
  revertible revision per call, and placed in prose by uid.
- Nothing reads LegendKeeper on a schedule in primary.
- Deploy: migration 0024 (three nullable columns, nothing rewritten); two new settings with defaults; **no re-import**.
- A read-scope connection loses `wiki_image`.

## Not done

- An agent cannot import a ZIP (the owner's import does); several images per call cover the need.
- The owner's batches do not record a credit; the Gallery page does not yet show an agent batch's hosts and credits
  (they are stored).
