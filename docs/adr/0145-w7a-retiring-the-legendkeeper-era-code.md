# ADR 0145 — W7a: retiring the LegendKeeper-era code

**Status** Proposed, 17 December 2026; amended as each of W7a's pull requests lands. Governed by
[PLAN-v4](../PLAN-v4.md) (W7) and the design record ([W-wiki](../design/W-wiki.md), topic 8 D and the build order).
W7a is the first half of W7: it removes everything the LegendKeeper tie (W6) will never need. W7b, after W6, removes
what the tie itself makes obsolete.

## Context

The wiki has been primary since 14 December 2026 ([ADR 0135](0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)),
and LegendKeeper is frozen: its tools are withdrawn in primary ([ADR 0121](0121-w4b2-primary-and-nightly-sweeps.md)),
its scheduled jobs are stopped ([ADR 0139](0139-w5a3-agents-import-art-and-the-last-lk-sweeps-stop.md)), its history
is archived out of `bridge.db` ([ADR 0137](0137-ops4-faster-deploys-shorter-downtime.md)), and the last map import
from the kept snapshot has run ([ADR 0142](0142-w5c1-maps.md)).

The LegendKeeper-era code is still here, and it is most of the repository: 354,722 lines of TypeScript in `src/`
against the wiki's 55,171, and most of what every pull request's CI runs.

Topic 8 D of the design record decides which parts survive:

- **Removed**: the snapshots, the tree crawler, the block-id sweep, the conversion to LegendKeeper's format, and the
  request budgets and pacing.
- **Reduced**: the LegendKeeper client, which stays only for the sync.
- **Kept, reworked to read the live store**: the calendar, the chronology logic, facts, the inconsistency and clean-up
  work (as live checks), rulings, authentication, secrets, the off-site backups and Review.

The wiki has since done most of that rework itself (its live checks, rulings, facts, Review and the date engine over
the calendar). So an old engine on the "kept, reworked" list goes only once this record shows, check by check, that its
logic is carried over into the wiki; logic not yet carried over is ported into `src/wiki` in this stage or kept and
listed, never lost silently.

The request budgets and pacing are part of the governor, which W6 still needs: they stay until the tie decides what it
keeps (W7b).

## Decisions

### 1. The frozen fixture world (W7a.1)

**What there was.** The wiki's tests built "the imported fixture world" by running the one-off importer over an
in-memory LegendKeeper snapshot (`test/wiki/import/fixture.ts`), and the map tests did the same with the map import
(`test/wiki/maps/map-world.ts`). Both imports are finished for good and go in W7a, so the tests could not keep building
their worlds that way.

**The worlds, stored.** Each world the tests built through an import was generated once, while the importer existed,
by `test/wiki/frozen/freeze.ts`, exactly as the tests built it (the same fixture, the same import options, and for the
migration tests the same older schema they imported into). Each is stored in `test/fixtures/wiki-worlds/`:

- `<name>.sqlite.gz`: the wiki's database as the import left it, SQLite's own file, gzipped;
- `<name>.json`: what the world is, the migrations applied, the wiki's slug, and the import's report (the tests that
  read the report, such as migration 0017's, read it from here);
- `<name>.images.json.gz`, for a world with images: the image store's files by their path.

There are 22 worlds, 1.5 MB in all: `fixture` (most tests), `fixture-test` (the same as the admin stack's project
`test`), `real-shaped` and `w2a2` (the round trips), `big-ledger` (`wiki_read` on a block larger than a page),
`unresolved` (migration 0017), `images` (W5a's image world), `maps` and `maps-test` (W5c's map world with its maps
imported), and thirteen `before-NNNN` worlds: the fixture imported at the older schema a migration test starts from
(0013, 0014, 0015, 0021, 0022, 0023, 0024, 0025, 0026, 0027, 0028, 0030 and 0031).

**How the tests open them** (`test/wiki/frozen/worlds.ts`):

- `frozenWiki(name, { path?, imageDir?, options? })` opens a world as the bridge opens its wiki: checked, stamped and
  **migrated forward** to today's schema (`prepareWikiDatabase`, the part of `openWikiDatabase` after the file is open,
  split out for this). In memory unless a path is given; its image files are written to `imageDir` if given.
- `frozenDb(name, { path? })` gives the database exactly as stored, for the migration tests, which start from the
  schema the world was imported at and migrate it themselves.
- `mapWorld()` and `imageWorld()` keep their meaning: the map world with its maps imported, the image world given the
  image type as it stood before W5a.

So every later migration is tested on realistic data: it runs on every world each test opens, and
`test/wiki/frozen/worlds.test.ts` migrates every `before-NNNN` world forward to today's schema and checks it clean.

**Proof.** Every test that used an import-built world passes unchanged on the stored one: 47 test files (263 tests)
moved, with the same assertions; only how their world is made changed. Where a migration test checked the schema it
started from (0013's "0013 not applied", 0028's "0031 applied"), it reads the stored world's own `schema_migrations`.
While the importer exists, `worlds.test.ts` also checks each stored world against a fresh import of the same input,
table by table (that check goes with the importer). The tests of the import itself (`test/wiki/import/*`, the map
import's, the shadow sync's) are unchanged here; they go with the importer.

**The perf world's generator** (`test/wiki/perf/world.ts`) is separate and stays: it builds its world through the
service's revisions, not through the import. The LegendKeeper-shaped world for the import's own budgets
(`test/wiki/perf/lkworld.ts`) goes with the importer.

**Keeping the frozen worlds current.** Nothing can regenerate a world once the importer has gone, and nothing needs
to:

- A new migration needs nothing: every test migrates its world forward on opening, and `worlds.test.ts` migrates every
  `before-NNNN` world forward.
- A change that wants the worlds stored as it leaves them (a migration that rewrites rows the tests read as stored, or
  a once-only pass the tests should see as done) runs `npx tsx test/wiki/frozen/refreeze.ts [--pass <name>] [world…]`:
  it migrates each current world forward, runs the named passes, stores it again (the import's report is kept), and
  prints each world's schema and its row counts per table before and after, for the pull request. The `before-NNNN`
  worlds are never refrozen: each is the schema a migration test starts from.
- A new kind of world (a new shape of data a test needs) is built through the service's revisions, as the perf world
  is, never by hand-editing a stored file.

### 2. The wiki can no longer be re-imported from LegendKeeper

With the importer gone the wiki cannot be rebuilt from LegendKeeper. That is intended: the wiki is primary, LegendKeeper
is frozen, and the tie (W6) works page by page, never by a whole import. `IMPORT_VERSION` stays as it is, and nothing
in W7a needs a re-import.

### 3. The inventory (Part 0)

Every top-level area of `src/`, read before anything is deleted. **Keep** names what uses it; **remove** names the pull
request and why nothing left needs it; **W7b** names what the tie (W6) might want. Line counts are TypeScript, before
W7a. "LK-era" below means: its only callers are LegendKeeper tools withdrawn in primary (ADR 0121), LegendKeeper jobs
stopped (ADR 0139), or dashboard pages already frozen (ADR 0135).

**Keep** (the wiki, the server and W6):

| Area                                           |  Lines | What uses it                                                                        | Reduced in W7a                                                                                                                                |
| ---------------------------------------------- | -----: | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/wiki`                                     | 55,171 | the product                                                                         | its importer, map import, shadow sync and switch-over go (W7a.3)                                                                              |
| `src/mcp`                                      | 39,528 | the MCP server, transport, `shape.ts` (every wiki tool), the wiki tools             | about 100 LK-era tools and their helpers go (W7a.2); `shape.ts` loses its imports of removed areas (W7a.4)                                    |
| `src/lk`                                       | 19,667 | W6 (the sync); the governor and its budgets and pacing until W7b                    | its callers go, not it; `row-order.ts` goes with its callers (all LK-era)                                                                     |
| `src/admin`                                    | 13,656 | the dashboard's API                                                                 | 26 LK-era route files go (W7a.2), and the LK parts of six mixed ones; the Errors and Journal pages, which read the engine, go with it (W7a.5) |
| `src/auth`, `src/secrets`                      |  7,425 | sign-in, OAuth, tokens, the encrypted key store (including `LK_API_KEY`)            | nothing                                                                                                                                       |
| `src/images`                                   |  6,344 | `convert.ts` and `archive-zip.ts`: the wiki's image store and art import            | the LK staging service and the asset-upload path go (W7a.4); `/uploads/:id`, its capability store and the file fetch stay (ADR 0149)          |
| `src/config`                                   |  5,512 | every setting                                                                       | retired settings leave the registry (decision 6)                                                                                              |
| `src/policy`                                   |  5,427 | profiles, scopes, connections, consent, the audit log, `McpAccessControl`           | proposals, approval and the write gate go (W7a.5); `Principal` moves here from `src/jobs`                                                     |
| `src/offsite`                                  |  4,116 | the off-site copy                                                                   | the snapshot mirror stays until W7b (the kept last full snapshot)                                                                             |
| `src/calendar`                                 |  3,205 | the wiki's date engine (`src/wiki/dates.ts`) and `calendar_date`                    | nothing                                                                                                                                       |
| `src/maintenance`                              |  3,044 | upkeep: `connection-removal`, `sqlite-optimise`, `database-prune`, `budget-sampler` | its LK jobs go with their areas; the job engine leaves it (W7a.5, below)                                                                      |
| `src/projects`                                 |  2,621 | the project registry, its keys and their probe                                      | `callOp` moves into `src/lk`; `writeDurationSource` goes (it reads the engine's `steps`)                                                      |
| `src/db`                                       |  2,428 | `bridge.db`, migrations, `lk-archive` (OPS4's one-off command, until W7b)           | nothing                                                                                                                                       |
| `src/observability`                            |    793 | liveness (off-site, writer lock, projects), the watchdog                            | `slices.ts` goes (LK-era passes only)                                                                                                         |
| `src/toolcalls`                                |    586 | the Tool calls page: every MCP call, wiki tools included                            | its LK budget probe stays until W7b                                                                                                           |
| `src/public`                                   |     89 | `/about` and `/privacy` (Google's OAuth publishing)                                 | nothing                                                                                                                                       |
| `src/runtime.ts`, `server.ts`, `background.ts` |  3,528 | the bridge; `BackgroundRunner` runs the art import, tiles and map work              | their wiring of removed areas                                                                                                                 |

**Remove in W7a** (nothing kept calls them once the tools, routes and jobs above have gone):

| Area                                                                                                                            |  Lines | Why nothing left needs it                                                                                                                                                                                                                                                                                                                     | PR    |
| ------------------------------------------------------------------------------------------------------------------------------- | -----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `src/packs`                                                                                                                     | 44,637 | the `arkona_*` and generic pack tools (withdrawn), retag, reference types, index classification, nation subindexes, templated names                                                                                                                                                                                                           | W7a.4 |
| `src/jobs`                                                                                                                      | 17,447 | the LK write engine. The kept users take three small pieces: `text-change.ts` (moves into the wiki, for Review), `lk-call.ts` (moves into `src/lk`, for the projects' key probe), the `Principal` types (move into `src/policy`). The `ib_` art batches never used the engine                                                                 | W7a.5 |
| `src/chronology`                                                                                                                | 15,444 | LK chronology tables and their tools; the wiki generates its chronology from facts (decision 5)                                                                                                                                                                                                                                               | W7a.4 |
| `src/audits`                                                                                                                    | 14,220 | LK audits (stopped); `audits/reader.ts`'s `SnapshotSource` is used only by the importer and the shadow sync                                                                                                                                                                                                                                   | W7a.4 |
| `src/snapshots`                                                                                                                 | 10,935 | the snapshot writer, diff, restore and delete copies (all stopped or withdrawn). The store's manifest reader stays for the off-site mirror until W7b                                                                                                                                                                                          | W7a.5 |
| `src/inconsistencies`, `src/consistency`, `src/cleanup`                                                                         | 16,018 | the LK sweeps (stopped); their checks are carried over or listed (decision 5)                                                                                                                                                                                                                                                                 | W7a.4 |
| `src/review`                                                                                                                    |  7,330 | the old LK Review (`/lk-review`, frozen); the wiki's Review is `src/wiki/review.ts`                                                                                                                                                                                                                                                           | W7a.5 |
| `src/appraisal`, `src/automation`                                                                                               | 11,953 | stopped; appraisal's rules are Source Formatting (decision 5)                                                                                                                                                                                                                                                                                 | W7a.4 |
| `src/markdown`, `src/text`, `src/pages`                                                                                         |  9,028 | the conversion to and from LK's format. `pages/diff.ts` moves into the wiki (Review uses it)                                                                                                                                                                                                                                                  | W7a.4 |
| `src/lifecycle`, `src/facts`, `src/registry`, `src/mappings`, `src/tree`, `src/blockids`, `src/assets`, `src/art`               | 26,221 | LK page lifecycle, sidebar facts, the page-type registry, mappings, the tree crawler, the block-id sweep, the asset tree, LK art (all withdrawn or stopped). `tree/classify.ts`'s `classifyName` is used only by the importer                                                                                                                 | W7a.4 |
| `src/maps`                                                                                                                      |  2,367 | the LK map tools; used in the wiki only by `wiki/maps/lk-import.ts`                                                                                                                                                                                                                                                                           | W7a.3 |
| `src/narrative`, `src/lmr`, `src/evaluation`, `src/resume`, `src/workstreams`, `src/discover`, `src/resources`, `src/documents` |  5,982 | LK fiction pages, the Last Major Revision field, the Evaluation page (its 38 scenarios call only LK-era tools: `lk_api_write`, `set_facts`, `create_resource`, …), LK job resume, LK workstream labels (the wiki has `wiki_workstream`), LK browsing, resources and documents. `documents/hidden.ts` is used in the wiki only by the importer | W7a.4 |

**Kept until W7b** (what the tie might want): the governor's budgets and pacing and their settings, the Budgets and
Writers pages and `budget-sampler`, `src/db/lk-archive.ts`, `SNAPSHOT_DIR` and the snapshot store's reader (the off-site
copy mirrors the kept last full snapshot), and the tables W7a leaves unused (decision 7).

**`test/`** follows `src/`: a test file goes in the pull request that removes every `src/` module it imports (the
stage-named folders, `test/review`, `test/unit`, `test/e4`, `test/f*` and the like, are mixed, so each file is judged
by its imports, never by its folder). A test of a kept area that also covers a removed one is pruned, not deleted.
`test/wiki` stays whole except `test/wiki/import/*`, the importer's other tests, `perf/lkworld.ts` and the generator
`frozen/freeze.ts` (W7a.3).

### 4. The wiki's links into the old code

Each link from the wiki's live code (not its importer) to an area that goes:

| Link                                                                         | What                                                                         | Decision                                                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `checks/live.ts`, `maps/editor.ts`, `upgrades.ts` → `import/dates.ts`        | `writtenDateSpec`, `textDate`, `yearDate` and their helpers                  | **move into the wiki** (`src/wiki/written-dates.ts`), W7a.3                          |
| `upgrades.ts` → `import/mapping.ts`                                          | `MAP`, `VESSEL` (type names)                                                 | **move** into `src/wiki/types.ts`, W7a.3                                             |
| `checks/names.ts` → `import/identity-copies.ts`                              | `isPlaceholderName`                                                          | **move**, W7a.3                                                                      |
| `images/art-import.ts` → `import/blocks.ts`, `import/images.ts`              | `derivedUid`, `imageEntityUid` (uids the import minted; new ones must match) | **move**, unchanged, W7a.3                                                           |
| `images/art-import.ts` → `mcp/tools/upload-http.ts`                          | `sniffImageType`, the URL fetch                                              | **keep** (`src/mcp` stays); the LK upload tools that share it go                     |
| `runtime.ts` → `audits/reader.ts`, `import/sync.ts`                          | the shadow sync                                                              | **remove** with the shadow sync (W7a.3): the wiki is primary, nothing to shadow      |
| `switchover.ts`                                                              | the one-off switch-over check (it ran on 14 December)                        | **remove**, W7a.3                                                                    |
| `review.ts` → `jobs/text-change.ts`, `pages/diff.ts`                         | the word diff and the Markdown diff Review shows                             | **move into the wiki**, unchanged (pure modules), W7a.4                              |
| `feedback.ts` → `admin/redact.ts`                                            | redaction of feedback                                                        | **keep** (`src/admin` stays)                                                         |
| `images/completeness.ts` → `lk/constants.ts`                                 | `LK_ASSET_HOSTS`                                                             | **keep** (`src/lk` stays)                                                            |
| `writer-lock.ts` → `observability/liveness.ts`                               | process liveness                                                             | **keep**                                                                             |
| `dates.ts` → `src/calendar`                                                  | the calendar engine                                                          | **keep**                                                                             |
| `images/serve.ts` → `auth/owner.ts`; `images/store.ts` → `images/convert.ts` | the owner's session; image conversion                                        | **keep**                                                                             |
| `freeze.ts` (`FROZEN_JOBS`, `FROZEN_ADMIN_WRITES`, the LK notes)             | the frozen LK surface                                                        | **reduced** with the jobs and routes it names (W7a.2)                                |
| `primary-tools.ts`, `mode.ts` (`REPOSITORY_CONTENT_TOOLS`)                   | the primary-mode tool table                                                  | **reduced**: withdrawn tools leave it (W7a.2). Its test then pins the kept list only |

The once-only passes in `upgrades.ts` stay: they have run on the owner's wiki and run on any wiki migrated forward,
using the moved helpers. The `w5a-lk-outfits` pass reads the LegendKeeper side (`ctx.bridge`); it has run (it is
recorded in `wiki_upgrades`), and W7a.3 makes it a no-op that records itself where it has not, with a log line saying
so, rather than reaching for code that has gone.

### 5. The "kept, reworked" engines, check by check

Each old engine goes only where this table shows its logic in the wiki. "LK-only" means it is about LegendKeeper's
page structure (tables and timelines kept in step, tags, index placement, sidebar formatting, block ids, templates,
Working and Archived lifecycle) and has no meaning in the wiki.

| Old check                                                                                                                  | Wiki counterpart                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Chronology: rows and events paired, out of order, wrong KCY, date text style, main table and parts                         | LK-only: the wiki's chronology and timelines are generated from facts (`wiki/timeline.ts`); KCY is derived                                    |
| Chronology: unreadable date                                                                                                | the store refuses a date the calendar lacks; after a calendar change, a `calendar_date` question (`service.setCalendar`)                      |
| Consistency: birth, death and identity restated on several pages' sidebars                                                 | one fact on the life (`born`, `died`), so nothing to compare                                                                                  |
| Consistency: identity restated in prose                                                                                    | finding kind `prose` (`checkProse`: culture, species, life state, names held at a date)                                                       |
| Consistency: state as of a date, several lives                                                                             | `wiki/asof.ts`, `LifeSpans`                                                                                                                   |
| Consistency: "pick the right value"                                                                                        | contests, `wiki_ask`, rulings                                                                                                                 |
| Inconsistencies: agents' reports and sweeps, owner answers to carry out                                                    | `wiki_sweep` (finding kind `sweep`), contests, `wiki_open_questions` state `to_carry_out`                                                     |
| Inconsistencies: stale page names                                                                                          | mentions are stored by uid and render the current name; plain names go through `unlinked_name`                                                |
| Audits: broken, deleted or inaccessible link targets                                                                       | `checkIntegrity` refuses the revision; finding kind `mention`                                                                                 |
| Audits: identity copies drift                                                                                              | one source; `identity_copy` retired in W4g                                                                                                    |
| Audits: narrative chapter numbering, dateline, gate, plan                                                                  | by construction in `wiki/fiction.ts` (insert and move renumber, the dateline is written from the date, the Drafting Gate is enforced at save) |
| Audits: map tab dates                                                                                                      | map dates are `DateSpec`s the store checks; finding kind `map`                                                                                |
| Audits: identity rulings                                                                                                   | `wiki_ruling`                                                                                                                                 |
| Appraisal: impact (mentions, incoming links, chronology rows, restatements)                                                | `wiki_impact` (`wiki/impact.ts`)                                                                                                              |
| Appraisal: broken image                                                                                                    | `checkIntegrity`                                                                                                                              |
| Appraisal: Source Formatting, splitting, assets, tags, lifecycle, templates (35 rules)                                     | LK-only; splits are `wiki_rehome`                                                                                                             |
| Old Review: revert of text, blocks, facts, names, moves, documents, maps, timelines, collections, types, images, deletions | `wiki_revert` over the revision's changes (`revisions.ts`), soft deletion (`wiki/retire.ts`)                                                  |

**Gaps: checks with no wiki counterpart.** These are ported in W7a.4 as live checks, before their engines go, each under
an existing finding kind (so no migration, and the findings CHECK of migration 0031 and the every-kind guard test stay
as they are):

1. **Retired descriptions** ("blonde" for a subject the owner says is not): the declarations were imported into the
   wiki's `retired_descriptions` table, but nothing reads it. Ported into `checkProse`, kind `prose`.
2. **Born after died, and a second differing birth or death for one life** (`born` and `died` are skipped by the
   life-span and overlap checks). Ported, kind `lifespan`; an event whose participant has role `born` or `died` is
   compared with the life's fact too.
3. **Dates in prose the calendar refuses** ("Camue 51st") and **legacy era dates** (1E to 4E) in current prose: the
   import converted them in facts only. Ported into `checkProse`, kind `prose`, with `LEGACY_ERA_MAP` (kept).
4. **Design history in current canon** (the clean-up's heading and phrase patterns: "design provenance", "superseded by
   the current canon", "formerly dated …"). Ported as a check of documents, kind `prose`, with
   `CLEANUP_HEADING_PATTERNS` and `CLEANUP_PHRASE_PATTERNS` (kept). The write-time lint (`CANON_ONLY_LINT`) is not
   ported: the check finds the same on the next save, and refusing a write is a change of behaviour the owner decides.

**Questions for the owner** (listed in W7a.4's pull request; nothing is lost by waiting, since the old engines are
stopped):

5. Undated events and "date unknown" wording: a finding or a queue, or the timeline's undated list as it is?
6. Retired-term candidates (words the authority pages stopped using): wanted in the wiki?
7. Prose dates against facts and events beyond births and deaths (the four `chronology_prose_*` codes).
8. Minor: a species outside the vocabulary; political map regions linked to no polity (reported at import only);
   chapters dated before the previous one or outside their story's span; governance documents naming withdrawn tools.

### 6. Retired settings never stop the bridge starting

What happens to a key the registry no longer has, found before W7a:

- **The boot and `config:check`** parse each schema with zod's default object, which drops unknown keys: a leftover
  line is ignored **silently**.
- **env-sync** comments such a line out on the next deploy with a dated note, never deleting it; with
  `--no-sync-env` any difference **stops the deploy**.
- **A value saved on the Settings page** (`dash.cfg.<KEY>`) is skipped at load and left in the table, silently.

The rule from W7a.2 on: every retired key is listed in `src/config/retired.ts` with the pull request that retired it.
The boot and `config:check` **warn**, once, naming each retired key still set in the environment or saved in
`runtime_settings` ("retired in W7a.2; ignored; you may comment it out"), and never fail on one. env-sync still
comments a retired line out, and treats it as a warning, never a difference that stops a deploy. Saved values for
retired keys stay in the table (no data dropped). A test boots with an env file holding every retired key, and checks
the warnings and that nothing failed.

Verdicts: of the registry's 181 entries (146 settings and 35 per-project ones), about 80 are kept, about 87 retire
with their areas, and the rest are decided here: `LK_READ_ONLY`, `LK_BASE_URL`, the project keys and the governor's
budgets and pacing are kept for W6; `SNAPSHOT_DIR` until W7b; `LEGACY_ERA_MAP` and the two clean-up pattern lists for
the ported checks; `WRITERS_MAX`, `LK_ALLOW_MEMBER_ADMIN`, `MCP_EXPOSE_PER_OP_TOOLS`, `MCP_RESULT_MAX_CHARS`, the journal's
two, `WIKI_SHADOW_SYNC`, the three `WIKI_IMPORT_*` guards and the per-project `tree*` and `useEtagVersions` retire with
the engine or the importer. Each pull request lists exactly the keys it retires.

### 7. No data dropped

No migration file of either database is deleted, and no migration drops a table: the LK-era tables in `bridge.db` stay,
unused, until W7b decides. Nothing in W7a writes to the wiki's schema, so no wiki migration is needed (a later one
starts at 0032).

### 8. The tools

A tool stays only if a wiki workflow or the guide uses it. Of the sixteen non-wiki tools kept in primary:

| Tool                                                                                                                                                                                                          | Verdict            | Evidence                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bridge_info`                                                                                                                                                                                                 | **keep, trimmed**  | the instructions' first step; keeps LK's frozen state, the archive note and the wiki's state; loses the automation codes, the stopped jobs, the engine's writes and writers, and the LK key's role                                                             |
| `list_projects`                                                                                                                                                                                               | **keep**           | the primary instructions (`wiki/mode.ts`) and every wiki tool's `project` argument                                                                                                                                                                             |
| `calendar_date`                                                                                                                                                                                               | **keep, reworked** | the guide's topics `time`, `enrichment` and `nightly` ("order dates with calendar_date"). Today it reads LegendKeeper's calendar through the chronology service; W7a.2 rebuilds it on the wiki's calendar and date engine, the same answers for the same dates |
| `bridge_job_status`                                                                                                                                                                                           | **keep, reduced**  | the guide's topic `art` and `wiki_image`: it follows an art import batch (`ib_…`), which never used the engine; its engine path goes                                                                                                                           |
| `bridge_errors_recent`                                                                                                                                                                                        | **keep, reworked** | the way to report a failure to the owner; it reads the engine's error log, which no wiki tool writes, so W7a.2 rebuilds it on the tool-call log (the caller's own failed calls)                                                                                |
| `list_calendars`                                                                                                                                                                                              | remove             | no wiki workflow or guide names it; it reads LegendKeeper live. `calendar_date` reads the wiki's calendar                                                                                                                                                      |
| `bridge_result_page`                                                                                                                                                                                          | remove             | no wiki tool returns a result handle (they page themselves)                                                                                                                                                                                                    |
| `bridge_job_wait` (alias), `bridge_job_cancel`, `bridge_job_resume`, `bridge_journal_lookup`, `bridge_budget`, `bridge_estimate`, `bridge_proposal_status`, `bridge_proposals_mine` (alias), `list_snapshots` | remove             | the job engine, its journal, LK budgets, proposals and snapshots; named by no wiki workflow or guide                                                                                                                                                           |

Removed with them: the 110 tools already withdrawn in primary (ADR 0121's table, which W7a.2 replaces with the kept
list), the 89 `lk_op_*` tools and the generic pack tools. W7a.2's pull request lists every name.

Among them, `prepare_image_upload`, `upload_image`, `upload_image_archive` and `bridge_archive_status` still go, but
the ways in they used do not: since FB-072 ([ADR 0149](0149-fb072-art-from-a-chatgpt-file-or-a-prepared-upload.md))
`wiki_image` takes ChatGPT's `file` and a prepared `upload`, a ZIP included, so the endpoint, its capability store and
the file fetch stay, and W7a.2 moves their tests onto `wiki_image`.

The budget line at the end of every tool result (`shape.ts`'s footer, which the tools-version stamp reads) stays until
W7b with the governor: changing it would change every wiki tool's output.

### 9. The split

| PR                                  | What                                                                                                                                                                                                                                                                                                                                                              | Touches `src/wiki`                           |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **W7a.1**                           | the frozen worlds; this record                                                                                                                                                                                                                                                                                                                                    | `db.ts` only (`prepareWikiDatabase`)         |
| **FB-072**                          | ADR 0149: `wiki_image` takes a ChatGPT `file` and a prepared `upload`, either a ZIP; it lands before W7a.2, which would otherwise have removed the endpoint they use                                                                                                                                                                                              | the art import and `wiki_image`              |
| **W7a.2, the surface**              | the LK-era tools (decision 8) and their tests; `calendar_date` and `bridge_errors_recent` rebuilt; `bridge_info` trimmed; the 26 LK-era admin route files, their dashboard pages and nav entries (the routes inventory, the sidebar test and the dashboard's smoke test follow); the stopped maintenance jobs; the retired settings with the warning (decision 6) | `primary-tools.ts`, `mode.ts`, `freeze.ts`   |
| **W7a.3, the importer**             | `src/wiki/import`, the map import, the shadow sync, the switch-over check, their CLIs and tests; the helpers moved (decision 4); `src/maps`                                                                                                                                                                                                                       | yes, after W4h has landed                    |
| **W7a.4, the engines**              | the gaps ported (decision 5), then packs, appraisal, automation, audits, consistency, inconsistencies, clean-up, chronology, lifecycle, facts, registry, mappings, tree, block ids, assets, art, markdown, text, pages, narrative, LMR, evaluation, resume, workstreams, discover, resources, documents                                                           | `review.ts`'s two helpers, the ported checks |
| **W7a.5, the engine and proposals** | `src/jobs` (its three pieces moved), proposals and the write gate, the old Review, the snapshot writer; maintenance and projects without the engine                                                                                                                                                                                                               | no                                           |

FB-072's pull request was put between W7a.1 and W7a.2 by the owner's change of verdict (amended 17 December 2026).

E1 (ADR 0146) is independent; it lands after W7a.2, since it touches only the Types page, `wiki_type` and `wiki_guide`.

Each pull request puts this inventory's verdict and evidence beside each deletion, and amends this record with its
figures.

## CI before W7a

Recorded before anything was removed, from CI run
[50104130628](https://github.com/Airwolf1221/LK-Bridge/actions/runs/50104130628) (the W5b.3 fix, the last run on
`main`'s code before W7a): 1,063 test files, 9,207 tests, 76.6 minutes of test time summed over the files, in nine
shards whose test jobs took 3 min 57 s to 8 min 15 s (the run took 8 min 27 s). By area, in minutes: `test/review`
11.6, `test/unit` 7.4, `test/tools` 4.7, `test/sandbox-mock` 3.4, `test/f6c` 3.3, `test/images` 3.1, `test/packs` 3.1,
`test/e4` 2.9, `test/snapshots` 2.7, `test/inconsistencies` 2.6, `test/maps` 2.3, `test/audits` 1.9, `test/wiki` 1.8
(132 files), `test/narrative` 1.8, `test/f6d` 1.7, `test/ui` 1.7, `test/lifecycle` 1.6, `test/offsite` 1.6, and the
other 42 areas 15.8 between them.

Lines of TypeScript before W7a: `src/` 354,722 (the wiki 55,171), `ui/src` 55,482, `test/` 290,787.
