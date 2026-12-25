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

The owner confirmed all four (17 December 2026). Gaps 3 and 4 match many passages on the live wiki (searches for
"superseded" and for "3E" each return more than 50), so each raises **one finding per document**, listing its blocks,
not one per block; each finding's text names the heading, phrase or date it found.

**The owner's decisions on the rest** (17 December 2026):

5. Undated events: the timeline's undated list as it is. No finding and no queue; the old undated-event check and its
   tools (`undated_events`, `undated_event_report`, `undated_event_resolve`) go.
6. Retired-term candidates (words the authority pages stopped using): dropped.
7. Prose dates against facts and events beyond births and deaths (the four `chronology_prose_*` codes): not ported. They
   are left to the nightly sweeps' reading, as the design record decided (fewer, surer live checks).
8. The minor ones:
   - a species outside the vocabulary: dropped (species points at entities now);
   - political map regions linked to no polity: dropped (linking regions is the agents' map work, and the `map` finding
     covers disagreement);
   - chapters dated before the previous one, or outside their story's span: ported into the chapter save check in
     W7a.4 if it is cheap, otherwise dropped and said so there;
   - governance documents naming withdrawn tools: dropped; the guide and the docs are brought up to date in W7a.2 as
     the tools go.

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
list), the 89 `lk_op_*` tools and the generic pack tools. W7a.2's pull request lists every name, and so does "W7a.2, as
built" below.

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

## W7a.2, as built (amended 17 December 2026)

The surface: what an agent, the owner and the deploy see. Nothing in `src/wiki` changed but the three files the split
names (`primary-tools.ts` deleted, `mode.ts` and `freeze.ts` reading the new kept list) and one field: an art import's
skipped ZIP entry now carries the refusal's code beside its message, which the tests moved onto `wiki_image` read. The
wiki's tests, tools, routes and pages are unchanged; `IMPORT_VERSION` stays.

**The tools.** An agent sees **42 tools**: the bridge's five (`bridge_info`, `list_projects`, `calendar_date`,
`bridge_job_status`, `bridge_errors_recent`) and the wiki's 37, 17 of them read tools. Removed: **120 tools**, the 110
ADR 0121 withdrew in primary and ten of decision 8's eleven (the eleventh, the alias `bridge_proposals_mine`, was no
longer registered), and the 89 optional `lk_op_<operationId>` tools. `MCP_EXPOSE_PER_OP_TOOLS` has no effect now; it
retires with the engine (decision 6). The rebuilt tools:

- `calendar_date` reads the wiki's calendar and date engine (`src/mcp/tools/calendar-date.ts`), never LegendKeeper:
  the same answers for the same dates (`test/tools/w7a2-bridge-tools.test.ts` checks six forms against the engine).
- `bridge_errors_recent` reads the tool-call log, the caller's own failed calls only, grouped or one row each.
- `bridge_job_status` follows an art import batch (`ib_…`); the engine's path went.
- `bridge_info` keeps LegendKeeper's frozen state, the archive note and the wiki's state; it lost the automation codes,
  the stopped jobs, the engine's writes and writers, and the read-only block.

The instructions name `list_projects`, `wiki_guide` and `bridge_info` and no withdrawn tool. The guide's `finding` topic
says that pages imported from LegendKeeper naming its withdrawn tools are history (decision 5, question 8).
`docs/tools.md` documents the 42 and keeps the old reference under "Withdrawn" as history, anchors intact.

The removed tools: `add_map_tab`, `archive_page`, `arkona_add_character_art`, `arkona_appraisal_fix`,
`arkona_appraise_owner`, `arkona_as_of`, `arkona_as_of_coverage`, `arkona_brief`, `arkona_change_impact`,
`arkona_chapter_check`, `arkona_chapter_context`, `arkona_chapter_insert`, `arkona_chapter_move`, `arkona_chapter_plan`,
`arkona_chapter_save`, `arkona_character_brief`, `arkona_consistency`, `arkona_consistency_suggest`,
`arkona_create_character`, `arkona_create_owner`, `arkona_create_relationship`, `arkona_create_territory`,
`arkona_get_art`, `arkona_identity_reconcile`, `arkona_index_classify`, `arkona_name_check`,
`arkona_promote_from_chapter`, `arkona_reference_types`, `arkona_rename`, `arkona_retag_apply`, `arkona_retag_audit`,
`arkona_split_appraisal`, `arkona_split_owner`, `arkona_story_create`, `arkona_visual_hygiene`, `arkona_working_digest`,
`audit_findings`, `bridge_archive_status`, `bridge_budget`, `bridge_estimate`, `bridge_job_cancel`, `bridge_job_resume`,
`bridge_job_wait`, `bridge_journal_lookup`, `bridge_proposal_status`, `bridge_result_page`, `bridge_workstream`,
`bridge_workstream_report`, `browse_asset_tree`, `browse_repository_tree`, `chronology_prose_fix`, `cleanup_apply`,
`cleanup_context`, `cleanup_propose`, `cleanup_queue`, `create_bare_resource`, `create_character`, `create_document`,
`create_index`, `create_many_resources`, `create_map_feature`, `create_resource`, `create_timeline_event`,
`create_timeline_lane`, `delete_document`, `delete_map_feature`, `delete_resource`, `delete_timeline_event`,
`get_bridge_guide`, `get_markdown_guide`, `get_resource`, `get_resources`, `inconsistency_decisions`,
`inconsistency_declare_retired`, `inconsistency_mark_checked`, `inconsistency_prioritise`, `inconsistency_report`,
`inconsistency_retired_candidates`, `inconsistency_subject_context`, `inconsistency_sweep_queue`,
`legacy_date_set_kind`, `legacy_dates`, `list_assets`, `list_calendars`, `list_snapshots`, `list_tags`,
`list_templates`, `lk_api_batch`, `lk_api_describe_operation`, `lk_api_list_operations`, `lk_api_paginate_all`,
`lk_api_read`, `lk_api_write`, `lk_upload_image`, `move_resource`, `move_to_working`, `prepare_image_upload`,
`promote_page`, `query_facts`, `read_document`, `read_infobox`, `restore_resource`, `restore_snapshot`, `search`,
`set_facts`, `set_infobox_row`, `set_meter`, `snapshot_diff`, `sync_timeline_event`, `unarchive_page`,
`undated_event_report`, `undated_event_resolve`, `undated_events`, `update_document`, `update_map_feature`,
`update_resource`, `update_timeline_event`, `upload_image`, `upload_image_archive`, `write_page`.

The proposal tools (`bridge_proposal_status`, `bridge_proposals_mine`) went with the rest; the Proposals page stays
until W7a.5, with the engine.

**The routes and pages.** 25 route files deleted and three trimmed (`maintenance.ts`, `projects.ts`, `overview.ts`):
**139 routes** gone, the routes inventory (`test/review/r4-sessions/routes-inventory.test.ts`) following. 32 pages
(and `evaluation-shared.ts`) and **21 navigation entries** removed: Asset Tree, Staging, LegendKeeper review, Snapshots,
Workstreams, Appraisal, Audits, Automation, Evaluation, Inconsistencies, Clean-up, Archive and lifecycle, Chronology,
Repository Tree, Tagging, Packs, Repository Mappings, Reference Types, Index Classification, Nation Subindexes and
Templated Names; the sub-pages (chronology's prose and ties, consistency's pick, Edit and apply, territories, outfits,
registry, undated events, the evaluation's run and compare) with them. Jobs, Errors, Journal and Proposals stay until
W7a.5. The Snapshots page's **Database copies** card (the nightly copies `deploy/backup.sh` keeps, and the warning
when the newest is over 36 hours old) is a backup, so it moved to the Off-site copy page
(`GET /api/admin/offsite/backups`, `src/offsite/local-copies.ts`) rather than go. The removed routes, by area:

- `appraisal` (3): `POST /appraisal/findings/:id/propose-fix`, `POST /appraisal/index/rebuild`, `POST /appraisal/run`.
- `archives` (1): `POST /archives/:id/discard`.
- `art` (5): `POST /art/outfits/:id/aliases`, `POST /art/outfits/:id/aliases/remove`, `POST /art/outfits/seed`, `POST
/art/outfits/seed/:id/discard`, `POST /art/outfits/seed/:id/save`.
- `asset-tree` (5): `POST /asset-tree/build`, `POST /asset-tree/build/cancel`, `POST /asset-tree/build/confirm`, `POST
/asset-tree/plan`, `POST /asset-tree/refresh`.
- `audits` (9): `POST /audits/acknowledge-shown`, `PUT /audits/config`, `POST /audits/findings/:id/acknowledge`, `POST
/audits/findings/:id/allow-name`, `POST /audits/findings/:id/consistency-pick`, `POST /audits/findings/:id/keep-home`,
  `POST /audits/findings/:id/keep-identity`, `POST /audits/findings/:id/unacknowledge`, `POST /audits/run`.
- `automation` (3): `POST /automation/codes/:code/resume`, `POST /automation/pause`, `POST /automation/run`.
- `chronology` (10): `POST /chronology/check`, `POST /chronology/event-row`, `POST /chronology/migration-map`, `POST
/chronology/migration-map/discard`, `POST /chronology/propose-fix`, `POST /chronology/prose/run`, `POST
/chronology/split`, `POST /chronology/splits/:id/cancel`, `POST /chronology/splits/:id/resume`, `POST
/chronology/undated/run`.
- `cleanup` (8): `POST /cleanup/bulk-accept`, `POST /cleanup/exclusions/:id/remove`, `POST
/cleanup/findings/:key/not-design-history`, `POST /cleanup/proposals/:id/accept`, `POST /cleanup/proposals/:id/draft`,
  `POST /cleanup/proposals/:id/edit-apply`, `POST /cleanup/proposals/:id/reject`, `POST /cleanup/scan`.
- `evaluation` (7): `POST /evaluation/runs`, `POST /evaluation/runs/:id/delete`, `POST /evaluation/runs/:id/finish`,
  `POST /evaluation/runs/:id/scenarios/:scenario/done`, `PUT /evaluation/runs/:id/scenarios/:scenario/grade`, `POST
/evaluation/runs/:id/scenarios/:scenario/reset`, `POST /evaluation/runs/:id/scenarios/:scenario/start`.
- `inconsistencies` (13): `POST /inconsistencies/answer`, `POST /inconsistencies/decide`, `POST
/inconsistencies/declarations`, `POST /inconsistencies/declarations/:id`, `POST
/inconsistencies/declarations/:id/active`, `POST /inconsistencies/declarations/:id/delete`, `POST
/inconsistencies/draft`, `POST /inconsistencies/edit-apply`, `POST /inconsistencies/fix`, `POST
/inconsistencies/flip`, `POST /inconsistencies/prioritise`, `POST /inconsistencies/reopen`, `POST
/inconsistencies/unprioritise`.
- `index-classification` (2): `POST /index-classification/bulk-approve`, `PUT /index-classification/structural`.
- `jobs` (2): `POST /jobs/:id/revert`, `POST /jobs/:id/revert/follow-ups`.
- `legacy-dates` (7): `POST /legacy-dates/accept`, `POST /legacy-dates/bulk-accept`, `POST /legacy-dates/draft`, `POST
/legacy-dates/edit-apply`, `POST /legacy-dates/reject`, `POST /legacy-dates/reopen`, `POST /legacy-dates/scan`.
- `maintenance` (3): `POST /maintenance/assign-block-ids-sweep/dry-run`, `PUT
/maintenance/assign-block-ids-sweep/limit`, `PUT /maintenance/assign-block-ids-sweep/override`.
- `mappings` (12): `PUT /mappings/fields/:id`, `POST /mappings/fields/:id/delete`, `POST /mappings/import`, `PUT
/mappings/rules/:id`, `POST /mappings/rules/:id/delete`, `POST /mappings/sets`, `PUT /mappings/sets/:id`, `POST
/mappings/sets/:id/activate`, `POST /mappings/sets/:id/deactivate`, `POST /mappings/sets/:id/delete`, `POST
/mappings/sets/:id/fields`, `POST /mappings/sets/:id/rules`.
- `nation-subindexes` (4): `POST /nation-subindexes/accept-all`, `POST /nation-subindexes/decide`, `POST
/nation-subindexes/map-all`, `POST /nation-subindexes/undo`.
- `packs` (3): `POST /packs/:id/approve`, `POST /packs/:id/sections`, `PUT /packs/:id/tokens`.
- `projects` (4): `PUT /projects/:name/canon`, `PUT /projects/:name/chronology`, `POST
/projects/:name/chronology/lookup`, `PUT /projects/:name/lifecycle`.
- `reference-types` (4): `POST /reference-types/bulk-accept`, `POST /reference-types/decide`, `POST
/reference-types/publish`, `POST /reference-types/undo`.
- `registry` (11): `POST /registry/drift/run`, `POST /registry/seed-character`, `POST
/registry/structural/:kind/add-missing`, `POST /registry/structural/:kind/seed`, `PUT /registry/taxonomy/:id`, `POST
/registry/taxonomy/:id/delete`, `POST /registry/templates/refresh`, `POST /registry/types`, `PUT /registry/types/:id`,
  `POST /registry/types/:id/delete`, `POST /registry/types/:id/taxonomy/add-missing`.
- `review` (2): `POST /review/mark`, `POST /review/mark-all`.
- `snapshots` (5): `POST /snapshots/full`, `POST /snapshots/rehearsals`, `POST /snapshots/rehearsals/:id/delete-root`,
  `POST /snapshots/restores/:id/finish`, `POST /snapshots/runs/:id/abandon`.
- `staging` (4): `POST /staging/:id/discard`, `POST /staging/:id/place`, `POST /staging/preview`, `POST
/staging/upload`.
- `tagging` (7): `POST /tagging/audit`, `POST /tagging/batches`, `POST /tagging/classify`, `POST /tagging/keep-here`,
  `POST /tagging/reconciliations`, `POST /tagging/unclassify`, `POST /tagging/unkeep`.
- `templated-names` (2): `POST /templated-names/keep`, `POST /templated-names/undo`.
- `tree` (3): `POST /tree/build/cancel`, `POST /tree/build/confirm`, `POST /tree/suggest-root`.

**The maintenance jobs.** Nine stay: `budget-sampler`, `journal-prune`, `proposal-expiry`, `proposal-prune`,
`connection-removal`, `sqlite-optimise`, `snapshot-prune`, `snapshot-verify` and `database-prune`. Eleven stopped jobs
are removed (`assign-block-ids-sweep`, `audit-run`, `automation-run`, `chronology-check`, `link-sweep`,
`snapshot-full`, `templates-refresh`, `tree-check`, `tree-sweep`, `asset-refresh`, `asset-check`); their saved
settings and run history stay in the database (decision 7), and asking the scheduler for one says there is no such job.

**The retired settings** (decision 6), listed in `src/config/retired.ts`: `MAP_TAB_COPY_MAX_FEATURES` (`add_map_tab`
went) and `PACK_CREATE_OWNER_BATCH_MAX` (`arkona_create_owner` went). The boot, `config:check` and a saved Settings
value warn and never fail; `deploy/env.template` lists them on a `# @retired W7a.2 …` line, and env-sync comments such a
line out with a dated note and counts it as a warning, never a difference that stops a deploy
(`test/unit/config-retired.test.ts` boots with both set in the environment and saved, and runs `config:check` and
env-sync on them).

**The scripts and the sandbox suite.** The LegendKeeper sandbox suite (`test/sandbox`, 83 files) and its mocked twins
(`test/sandbox-mock`) are retired with the tools they tested. `npm run test:sandbox`, its config and
`deploy/sandbox-test.sh` stay for W6's sync tests and find no tests until then. Removed with their wrappers: the soak
test, the write-scope rehearsal, the v2 spike and the Markdown round trip (`npm run soak:sandbox`,
`rehearse:write-scope`, `spike:v2`, `roundtrip`); the runbook keeps their sections as history.

**Tests.** 512 test files deleted with what they tested (588 files of `test/` with their helpers and the sandbox suite),
83 adapted (the FB-072 conversions among them: the upload endpoint, the file fetch and the archive reader are tested
through `wiki_image`), and two added (`test/tools/w7a2-bridge-tools.test.ts`, `test/unit/config-retired.test.ts`).

**Left for W7a.4 and W7a.5** (not reachable from any tool or route now, kept because their engines are): the tool
modules `lifecycle.ts`, `resources.ts`, `set-facts.ts`, `timelines.ts`, `read-document.ts`, `write-job.ts` and
`discovery.ts` in `src/mcp/tools`, `operationsGuideSection`, and the snapshot service's writer. `upload-step.ts`, the
image upload's PUT and check, stays registered with the job engine until W7a.5: a job or proposal queued before W7a.2
still runs those steps, and so does the snapshot rehearsal.

**Figures** (lines of TypeScript; `main` with FB-072 and W4h.2 against this pull request): `src/` 356,096 → 329,114 (the
wiki 56,139 → 55,828, almost all of it `primary-tools.ts`); `ui/src` 55,503 → 34,822; `test/` 292,682 → 159,268; test
files 1,104 → 594. The engines themselves go in W7a.4, which is where most of `src/` is.

## W7a.3, as built (amended 17 December 2026)

The importer and what fed it. The wiki's tests, tools, routes, pages and performance budgets are unchanged but for the
cases below that measured the import itself; `IMPORT_VERSION` stays, and no migration file or table goes.

**Removed.** `src/wiki/import` (16 files: the importer, the shadow sync, the image catch-up and their CLIs), the map
import (`src/wiki/maps/lk-import.ts`) and the switch-over check (`src/wiki/switchover.ts`): 12,268 lines of `src/`. The
commands `wiki:import`, `wiki:shadow` and `wiki:switchover` go with them. The wiki runtime no longer takes a bridge
database, a snapshot source or a shadow-sync flag, and the snapshot hooks in `src/runtime.ts` no longer call it.

**Moved, unchanged** (decision 4): the written-date helpers into `src/wiki/written-dates.ts`; the type names and the
import's type table into `src/wiki/types.ts` (`IMAGE`, `OUTFIT` and `IMPORT_TYPES` as well as `MAP` and `VESSEL`: the
inventory missed the first three, which the art import, the outfits and the type-definition pass use);
`isPlaceholderName` into `src/wiki/placeholder-names.ts`; `derivedUid` and `imageEntityUid` into `src/wiki/ids.ts`; and
the map import's pass name, `MAP_IMPORT`, into `src/wiki/maps/findings.ts`. `written-dates.ts` still reads
`inconsistencies/legacy.ts` for the old-era dates; that file moves in W7a.4 with the gaps it serves.

**The once-only passes.** `w5a-lk-outfits` is a no-op that records itself as done with nothing carried, its words saying
it was retired here; `UpgradeContext` lost the LegendKeeper side it needed. The map findings pass still runs at start-up
where the map import is recorded; where it is not, nothing pretends it ran.

**Kept.** `wiki:images`, the image check, now its own command (`src/wiki/images/cli.ts`): the off-site restore rehearsal
runs it, so it outlives the importer that used to host it. It holds the writer lock, which stays, and its exit codes
are unchanged (0 clean, 1 not, 2 a usage error, 4 locked).

**Deferred: `src/maps`.** It cannot go in W7a.3, as the plan said: besides the map import, the Markdown documents, the
audits, the packs' owner engine, the tree's ranking and the repository and read-document tools import it (W7a.4), and
so do the job engine and the snapshots (W7a.5). It goes with its last user.

**The retired settings**, listed in `src/config/retired.ts` and on a `# @retired W7a.3 …` line in
`deploy/env.template`: `WIKI_SHADOW_SYNC`, `WIKI_IMPORT_GUARD_MIN_PAGES`, `WIKI_IMPORT_MAX_GOVERNANCE_SHARE` and
`WIKI_IMPORT_MAX_DISPOSITION_SHARE`. They warn and never fail, as W7a.2's do.

**CI.** The `changes` job, `perf-images` and `scripts/ci-image-changes.ts` go: what they gated was the import's image
pass. The perf job runs every perf file, and `check` needs the static, test, perf and end-to-end jobs. `import.perf.ts`
and `images.perf.ts` go with their generators (`lkworld.ts`, `imagegen.ts`); the W1 budgets they repeated on the
imported world stay in `budgets.perf.ts`. The start-up case for the map findings pass is rebuilt on 30 maps drawn by
owner edits (three times Arkona's), under the same 10 s; the map import's own budget goes with it.

**Tests.** 29 test files deleted with what they tested (`test/wiki/import`, the map import's two, the frozen-world
generator, the CI script's test and the four perf files), 46 adapted, and three added:
`test/wiki/w7a3-images-cli.test.ts` (the command on a clean world, a missing file, an empty wiki and no arguments), and
`age-year.test.ts` and `placeholder-names.test.ts`, which keep the coverage the import's tests gave helpers that stay.

**Figures** (lines of TypeScript; `main` with W7a.2 against this pull request): `src/` 329,506 → 317,236 (the wiki
56,220 → 44,024); `test/` 159,774 → 150,616; test files 611 → 593.

## W7a.4, as built (amended 18 December 2026)

The gaps, then the engines. The wiki's tests, tools, routes and pages keep their behaviour but for the checks added
below; `IMPORT_VERSION` stays, and no migration file or table goes (no wiki migration was needed: every finding sits
under an existing kind).

**The gaps ported** (decision 5), each a live check in `src/wiki/checks`:

1. Retired descriptions: `checks/retired.ts` reads the `retired_descriptions` table and `checkProse` raises a `prose`
   finding per block, term and subject (`prose:<block>:<subject>:retired:<term>`), with the attribution, negation and
   retirement-statement rules of the old engine, on the wiki's own tokens.
2. Births and deaths: `checkBirthsAndDeaths` in `checks/live.ts` raises `lifespan` findings for a birth after the death,
   a second differing birth or death, and a `born` or `died` event that disagrees with the life's fact.
3. and 4. Old-era and unreadable dates in prose, and design history in current canon: `checks/canon.ts`, run on each
   document a revision saves, one `prose` finding per document (`prose:<document>:dates`,
   `prose:<document>:design-history`) listing its blocks and naming what it found. It reads `LEGACY_ERA_MAP`,
   `CLEANUP_HEADING_PATTERNS` and `CLEANUP_PHRASE_PATTERNS` through the wiki runtime's new `canon` option, on each call,
   so a change on the Settings page applies at once. The old-era date conversion moved with it, unchanged, from
   `inconsistencies/legacy.ts` to `src/wiki/legacy-dates.ts`.

A once-only pass, `w7a4-canon-checks`, runs the four over the wiki as it stands (412 ms on the big-ledger world).
Chapters out of order (question 8) were cheap: `wiki_chapter_save` returns a note when a chapter is dated certainly
before the one before it, after the one after it, or outside its story's span, and never refuses. The `findings` topic
of `wiki_guide` names the new findings (1,571 characters).

**Removed.** The twelve engines with nothing left to serve: `src/packs`, `appraisal`, `automation`, `audits`,
`consistency`, `inconsistencies`, `cleanup`, `mappings`, `evaluation`, `resume`, `workstreams` and `discover`; then the
42 files only they reached (the chronology's after-edit check, prose and undated checks and migration map; the rest of
`src/narrative`, `src/blockids` and `src/text`; the art seed, lines, placement and view files; `src/maps`' index, jobs,
pages and tab dates; and the MCP tool modules for the lifecycle, the sets, the timelines, the resources, the repository,
the write job and reading a document, whose tools went in W7a.2): 216 files; `src/` is 113,746 lines shorter, net of the
checks added. The runtime lost every service they built and the hooks that fed them (the audits and the appraisal after
a full snapshot, the chronology check after a change snapshot, the packs' seeding and change notices, the block-id
sweep, the split and resume checks). The job page's Resume card and the `/jobs/:id/resume-stopped` routes went with the
resume engine.

**Deferred to W7a.5.** The tree, the registry, the lifecycle, the facts, the chronology's core, the assets, the art
store, Markdown, the text helpers, the pages, LMR, `src/maps`' geometry and checkers, the resources and the documents
stay: the job engine, the snapshot writer and the old Review still import them, and they go with their last user. Their
options that only the packs fed (the sibling order, `templateOf`, the guard's tag rules and narratives, the tree's
narrative roots) are dropped, as LegendKeeper is frozen in primary mode and nothing writes through them.

**Kept on purpose, unreachable from the entry points:** `src/jobs/selection.ts`, `src/observability/slices.ts`,
`src/db/sizes-worker.ts` (a worker started by path), and the `index.ts` of `auth` and `secrets`,
`secrets/project-key.ts` and `snapshots/history.ts`, which W6 and W7a.5 decide.

**The retired settings**, listed in `src/config/retired.ts` and on a `# @retired W7a.4 …` line in
`deploy/env.template`, 21 of them: the three bulk bounds of the Reference Types, index classification and Nation
Subindexes pages (`REFTYPE_BULK_MAX`, `INDEX_CLASSIFY_BULK_MAX`, `NATION_SUBINDEX_BULK_MAX`); the chronology's
`CHRONOLOGY_CHECK_DELAY_MS` and `CHRONOLOGY_PROSE_DURATION_MIN_YEARS`; the automation's four (`AUTOMATION_*`); the art
call's two (`ART_CALL_MAX_*`); `AUDIT_RECHECK_MAX_PAGES`; the inconsistency sweeps' three (`INCONSISTENCY_*`); the
retired-term declarations' two (`RETIRED_TERM_STOPLIST`, `RETIRED_TERM_MIN_LENGTH`); and the clean-up's four
(`CLEANUP_SMALL_EDIT_MAX_WORDS`, `CANON_ONLY_LINT`, `CLEANUP_EDITS_PER_RUN_MAX`, `CLEANUP_PROPOSALS_PER_RUN_MAX`). They
warn and never fail. `RETIRED_TERM_STOPLIST` was the one list of words among the layered list settings: a value saved
for it stays in `runtime_settings` and is no longer converted, and the `terms` kind stays, tested on a list of the
tests' own. `LEGACY_ERA_MAP`, the two pattern lists and `RETAG_RUNS_KEPT` (the database prune still trims old retag
runs) stay.

**Tests.** 134 test files deleted with what they tested (105 test files and 29 worlds and helpers: `test/automation`,
`packs`, `audits`, `inconsistencies`, `consistency`, `appraisal`, `narrative`, `mappings`, `evaluation`, `discover` and
the stage folders that tested those engines), 30 adapted (among them `tool-list-changed`, rebuilt on the stack without
the packs; the sandbox's background-work case; the database maintenance test, now on SQL of its own; the layered list
and settings tests, off the stoplist; the Resume cases of the Jobs page, the archive's job controls and the approval
routes, cut; and `test/mappings/no-mcp.test.ts`, moved to `test/maintenance`), and five added for the gaps
(`test/wiki/w7a4-*`: retired descriptions, births and deaths, the canon check on documents, the once-only pass, chapters
out of order).

**Figures** (lines of TypeScript; W7a.3's branch against this pull request): `src/` 317,997 → 204,251 (the wiki
44,358 → 45,435); `ui/src` 34,932 → 34,794; `test/` 151,336 → 122,495; test files 583 → 483.

## W7a.5, as built (amended 18 December 2026)

The job engine, the proposals, the old Review and the snapshot writer, and with them every area W7a.4 deferred. The
wiki's tests, tools, routes and pages keep their behaviour but for the dates fixes below; `IMPORT_VERSION` stays, and
no migration file or table goes (the tables the removed code wrote stay, unused, for W7b).

**Moved, then the rest removed.** Before the engine went, what outlives it moved: `src/jobs/text-change.ts` to
`src/wiki/text-change.ts`; `src/pages/diff.ts` to `src/wiki/markdown-diff.ts` (with the dashboard's renderer to
`ui/src/markdown-diff.tsx`); `src/jobs/lk-call.ts` to `src/lk/lk-call.ts`; `src/art/view/derive.ts` to
`src/wiki/images/derive.ts`; the `Principal` type to `src/policy/principal.ts`; and the budget samples' two queries to
`src/maintenance/budget-samples.ts`, for the sampler and the Budgets page. Then `src/jobs`, `src/review`, the policy's
proposals and write gate (`approval`, `proposals`, `page-scope`, `page-summary`, `op-names`), the snapshot writer (all of
`src/snapshots` but `manifest.ts` and `page-index.ts`, the store's reader, kept for W7b), and the deferred areas: the
tree, registry, lifecycle, facts, chronology, assets, art, Markdown, text, pages, LMR, `src/maps`, resources, documents,
block ids and narrative; the image download and archive files only the engine used; the MCP tool modules for
discovery, the schemas and the upload step; the admin's jobs routes and the proposal routes in `policy.ts`; and the
dashboard's Errors, Journal, Jobs, Proposals and Writers pages. 183 files in `src/` removed, three moved; `src/` is 89,752 lines shorter.

**Maintenance and projects without the engine.** Four jobs remain: `budget-sampler`, `connection-removal`,
`sqlite-optimise` and `database-prune`, whose prune is the budget samples alone. `journal-prune`, `proposal-expiry`,
`proposal-prune`, `snapshot-prune` and `snapshot-verify` went; their rows in the scheduler's table stay, and asking for
one by id is refused as unknown. A project's removal is no longer gated on pending work (there is none: no job or
proposal can be pending); pause and drain still comes first on the Projects page. The overview, the dashboard's event
stream and the Settings page read no engine.

**Amendments** (owner's decisions and what the removal found):

1. The Writers page goes with the engine it sized.
2. `REQUIRE_PROJECT_FOR_WRITES` moves from the jobs group to `general` on the Settings page.
3. The `lkEra` / `LkFrozen` wrapper on the dashboard goes: no page it wrapped is left.
4. `frozenAdminWrite`, `FROZEN_ADMIN_WRITES` and the admin plugin's `409 LK_FROZEN` hook go: no LegendKeeper-era admin
   action is left for them to refuse. `frozenNotice` stays, for `bridge_info` and the dashboard.
5. The `gen:confusables` script goes with `src/text`, and its check leaves `npm run ci`.
6. Left for later: the per-project setting definitions only the removed code read (`src/projects/settings.ts`: the
   `tree*`, `lmr*` and `check*` keys, `lifecycle`, `canonicalRules`, `assetRefreshEnabled`, `imageStagingFolder`,
   `imageStagingMaxDays`) are still defined and shown on the Projects page; their saved values are untouched. A later
   change retires them as the bridge-wide ones were.

**The retired settings**, listed in `src/config/retired.ts` and on a `# @retired W7a.5 …` line in
`deploy/env.template`, 33 of them: `LK_READ_ONLY`, `WRITERS_MAX`, `LK_ALLOW_MEMBER_ADMIN`, `POLICY_PROPOSAL_EXPIRY_DAYS`, `POLICY_EXPIRY_SWEEP_SECONDS`, `POLICY_PROPOSAL_RETENTION_DAYS`, `RETAG_RUNS_KEPT`, `HIDDEN_DOCUMENT_NAME`, `MCP_EXPOSE_PER_OP_TOOLS`, `MCP_RESULT_MAX_CHARS`, `SNAPSHOT_MIN_FREE_GB`, `SNAPSHOT_KEEP_FULL_DAYS`, `SNAPSHOT_KEEP_WEEKLY`, `SNAPSHOT_KEEP_DAYS`, `SNAPSHOT_SOFT_DELETE_DAYS`, `DELETE_COPY_RETENTION_DAYS`, `DELETE_COPY_MAX_PAGES`, `LIFECYCLE_SET_MAX_PAGES`, `JOURNAL_RETENTION_DAYS`, `JOURNAL_MAX_BYTES`, `CHRONOLOGY_TABLE_WARN_BYTES`, `CHRONOLOGY_TABLE_SPLIT_BYTES`, `CHRONOLOGY_SPLIT_TARGET_BYTES`, `CHRONOLOGY_SPLIT_TARGET_ROWS`, `ART_CACHE_DIR`, `ART_CACHE_MAX_MB`, `IMAGE_CONVERT_CONCURRENCY`, `IMAGE_STAGED_MAX_BYTES`, `IMAGE_STAGING_REPORT_DAYS`, `IMAGE_STAGING_MAX_DAYS`, `IMAGE_STAGING_MIN_FREE_GB`, `ASSET_BYTES_RETENTION_DAYS`, `ASSET_URL_RELIST_MS`. They warn and never fail; values saved for
them stay in `runtime_settings` (`jobs.read_only_override` and `jobs.writers_max` among them). `UPLOAD_PUT_TIMEOUT_MS`
stays: the wiki's art import reads it (`putTimeoutMs`). `RETAG_RUNS_KEPT` (kept by W7a.4 for the database prune) went
once the prune lost its retag runs.

**The dates fixes** (the owner's, from W7a.4's dates check on the live wiki):

1. A date past an Age's end now says what `calendar_date` says: “Surion 21st, 1A 50,000” is “after 1A ends on Surion
   20th, 1A 50,000: that day is Surion 21st, 2A 1” (the Age's last year can be partial; the old wording, “1A has 49,999
   years”, miscounted it). In the last, open Age a date past the present is “after the wiki’s present (5A 931)”. Both
   stay findings. The calendar's refusal (`DATE_OUTSIDE_ERA`) now carries the date's first minute, its detail and the
   Age's last day, from which the reason is written.
2. The calendar's reader takes a date as prose writes it, as the calendar's own form: a month with a comma before its
   year (“Surion, 4A 565”, “Frostmoot, 4A 663”: FB-075, “Zarzakh, 4A 134” on Ak-Orda War Opening Campaigns; all 16 open
   such findings on the live wiki were this case) and a day written “17th of Surion, 5A 931”, with or without its
   weekday first (“Naelia, 17th of Surion, 5A 931”; a weekday that is not that day's is refused). So `calendar_date`,
   the dates check and every other reader accept them. A once-only pass, `w7a5-dates-recheck`, checks every open dates
   finding again: those that named only such dates are resolved (never dismissed), those still found take the new
   wording, and it logs how many closed.

**Tests.** A shared harness for what still talks to LegendKeeper (`test/support/lk-harness.ts`, made from
`test/jobs/helpers.ts`). 144 test files deleted with what they tested (126 test files and 18 worlds and helpers:
`test/jobs`, `review`, `tree`, `markdown`, `snapshots`, `assets`, `registry`, `facts`, `pages`, `chronology`,
`lifecycle`, `resources`, `lmr`, the proposal routes, the UI tests of the pages that went, and the stage folders' cases
of the engine), among them five for a reason worth recording: `test/f9/classification.test.ts` (no bulk or routine
caller is left to classify), `test/unit/migration-5500.test.ts` (it needed `TreeStore`), `test/images/redirect.test.ts`
(`images/download` went), and `review/r3-shutdown/restart.test.ts` and `review/r3-fixes/check-patience.test.ts` (engine
only). 65 adapted (55 test files and 10 helpers: the settings, overview, stream, sessions, maintenance, scheduler,
projects, connections and routes-inventory tests among them, now on the tool-call log and the wiki's events where they
read the engine's; the old jobs, journal and proposals of a migrated database are checked as rows kept; the browser
tests' server seeds the client profile the token test needs). The dates fixes extend
`test/wiki/w7a4-canon-documents.test.ts`; the once-only pass has its own, `test/wiki/w7a5-dates-recheck.test.ts`.

**Figures** (lines of TypeScript; `main` with W7a.4 against this pull request): `src/` 204,251 → 114,499 (the wiki
45,435 → 46,114); `ui/src` 34,794 → 30,795; `test/` 122,457 → 89,536; test files 488 → 363.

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

## The final inventory (amended 18 December 2026, after E1)

W7a is complete: W7a.1 (#191), W7a.2 (#194), W7a.3 (#197), W7a.4 (#198) and W7a.5 (#200), with FB-072 (#193) and E1
(#204, [ADR 0146](0146-e1-enrichment-checklists-in-the-bridge.md)) alongside. The figures compare `main` before W7a (the
commit of CI run [50104130628](https://github.com/Airwolf1221/LK-Bridge/actions/runs/50104130628)) with E1's branch
(CI run [50335363068](https://github.com/Airwolf1221/LK-Bridge/actions/runs/50335363068)). Every line count below is
counted the same way, `.ts`, `.tsx` and `.mts` files, so the "before" differs by a few lines from decision 3's table. The
"after" includes what landed alongside (W4h, W4i, R1.1, R1.2, R2.1, R2.2 and E1), so an area can be smaller by less
than was removed from it.

**Gone** (to 0 lines), by the pull request that removed it:

| Area                                                                                                                            | Lines before | PR                  |
| ------------------------------------------------------------------------------------------------------------------------------- | -----------: | ------------------- |
| `src/packs`                                                                                                                     |       44,637 | W7a.4               |
| `src/jobs`                                                                                                                      |       17,447 | W7a.5               |
| `src/chronology`                                                                                                                |       15,444 | W7a.5               |
| `src/audits`                                                                                                                    |       14,220 | W7a.4               |
| `src/inconsistencies`, `src/consistency`, `src/cleanup`                                                                         |       16,018 | W7a.4               |
| `src/review`                                                                                                                    |        7,330 | W7a.5               |
| `src/appraisal`, `src/automation`                                                                                               |       11,953 | W7a.4               |
| `src/markdown`, `src/text`, `src/pages`                                                                                         |        9,028 | W7a.5               |
| `src/lifecycle`, `src/facts`, `src/registry`, `src/mappings`, `src/tree`, `src/blockids`, `src/assets`, `src/art`               |       26,221 | W7a.4 and W7a.5     |
| `src/maps`                                                                                                                      |        2,367 | W7a.5               |
| `src/narrative`, `src/lmr`, `src/evaluation`, `src/resume`, `src/workstreams`, `src/discover`, `src/resources`, `src/documents` |        5,982 | W7a.2, W7a.4, W7a.5 |

**Kept and reduced** (before → after):

| Area                                           | Before |  After | What went                                                                                              |
| ---------------------------------------------- | -----: | -----: | ------------------------------------------------------------------------------------------------------ |
| `src/wiki`                                     | 55,163 | 47,822 | the importer, map import, shadow sync and switch-over (W7a.3); features added since                    |
| `src/mcp`                                      | 39,528 |  7,894 | about 100 LegendKeeper-era tools and their helpers (W7a.2, W7a.5)                                      |
| `src/snapshots`                                | 10,935 |    758 | the writer, diff, restore and delete copies (W7a.5); the store's reader stays for W7b                  |
| `src/admin`                                    | 13,656 |  6,212 | 26 LegendKeeper-era route files and parts of six more (W7a.2); jobs and proposals (W7a.5)              |
| `src/images`                                   |  6,344 |  2,421 | the staging service, asset upload and download (W7a.4, W7a.5)                                          |
| `src/policy`                                   |  5,427 |  1,593 | proposals, approval and the write gate (W7a.5)                                                         |
| `src/config`                                   |  5,512 |  4,687 | the retired settings (warned of, never fatal)                                                          |
| `src/maintenance`                              |  3,044 |  1,966 | the LegendKeeper jobs and the job engine's (W7a.2, W7a.5)                                              |
| `src/runtime.ts`, `server.ts`, `background.ts` |  3,528 |  1,581 | their wiring of removed areas                                                                          |
| `src/lk`                                       | 19,667 | 19,737 | nothing: it gained `lk-call.ts` from `src/jobs`                                                        |
| the rest                                       | 21,263 | 21,653 | `src/auth`, `secrets`, `calendar`, `projects`, `db`, `offsite`, `observability`, `toolcalls`, `public` |

**Kept for W6** (the sync): `src/lk` (the LegendKeeper client, the governor and its rate limits), the key store's
`LK_API_KEY` and the projects' key probe (`src/lk/lk-call.ts`), and, for its tests, the mock LegendKeeper
(`test/contract/mock-lk.ts`) and the harness made from the old jobs helpers (`test/support/lk-harness.ts`).

**What W7b will remove** (once W6 has said what it needs): the governor's budgets and pacing and their settings; the
Budgets page, `budget-sampler` and the prune of its samples; `src/db/lk-archive.ts` (OPS4's one-off command); the
snapshot store's reader (`src/snapshots/manifest.ts`, `page-index.ts`), `SNAPSHOT_DIR`, `BACKUP_DIR` and the off-site
copy's snapshot mirror; the tool-call log's LegendKeeper budget probe; the per-project settings only removed code read
(W7a.5, amendment 6); and the tables W7a left unused (decision 7), which W7b decides whether to drop.

**Figures:**

| Measure                                   |      Before W7a |           After |
| ----------------------------------------- | --------------: | --------------: |
| `src/` lines                              |         354,714 |         116,324 |
| `ui/src` lines                            |          55,482 |          33,610 |
| `test/` lines                             |         290,418 |          91,874 |
| test files on disk (`*.test.ts`, `.tsx`)  |           1,098 |             364 |
| test files and tests CI ran               |   1,063 / 9,207 |     371 / 3,218 |
| test time, summed over files              |        76.6 min |         8.9 min |
| a test shard's job                        | 3 m 57 – 8 m 15 | 18 s – 1 m 20 s |
| `static` (typecheck, lint, format, build) |          6 m 34 |          1 m 49 |
| of it, the build                          |            27 s |             7 s |
| `perf` (the wiki's budgets)               |          6 m 39 |          6 m 59 |
| `e2e` (the browser tests)                 |          1 m 51 |          2 m 12 |
| the whole run                             |          8 m 27 |   7 m 20 (perf) |

The whole run is now as long as its `perf` job, the wiki's performance budgets, which W7a did not touch. `test/` by
area, in minutes of test time after: `unit` 2.0, `offsite` 1.6, `wiki` 1.3 (140 files), `ui` 1.1, `auth` 0.6, `review`
0.4, the other areas 1.9 between them. 38 test areas went whole (among them `packs`, `jobs`, `chronology`, `audits`,
`snapshots-scale`, `sandbox` and `sandbox-mock`, and the stage folders `f6b` to `f15`). The shard timings
(`test/ci-timings.json`) are refreshed from run 50335363068, so the nine shards plan at about 64 to 93 seconds each.
The deploy was not timed from here; it builds the same code, whose build on CI went from 27 to 7 seconds.

## Amendment of 20 December 2026 — Retire obsolete controls before W7b (P-14, P-15)

Owner approval, 20 December 2026

> the owner approved hiding the dead project settings and the LegendKeeper request budgets now. Keep stored values and routes working for bookmarks.

Hide the settings named in W7a.5 amendment 6, plus the unused facts property, default page status and ETag version controls. Keep project identifiers, access, the file source and backup controls. Existing project settings and single-key edits survive. ADR 0135 narrows the primary dashboard. The governor, key checks, sampler and diagnostics route remain available pending W6.

For E-27 the old tool and job lists are historical withdrawal checks. The providers supplied to `registerTools` in `src/mcp/server.ts` determine what runs. The temporary alias helper from ADR 0045 has no registered aliases. The nightly LegendKeeper snapshot has stopped.

## Amendment of 25 December 2026 — LEFT-1: the request schemas and code nothing reaches

The owner agreed on 24 December 2026 (brief #348, from the December audit of leftovers) that the generated
LegendKeeper request schemas go: `src/lk/registry.defs.generated.ts`, the operations' input schemas in
`src/lk/registry.generated.ts` and `operationInputSchema`. They described the inputs of the tools withdrawn in W7a.2.
`src/lk` stays for W6 as decided above, with the operation list itself (id, method, path template, kind, costs,
`concurrency`, `versioned`, `paged`, risk), which the governor, `lk_read` and `lk_draft` use. The schemas can be made
again from the vendored spec (`spec/legendkeeper-openapi.json`, still checked by `npm run check:drift`) if W6 wants
them. The same change removes code nothing running reaches (among it the unused alias helper `renamedTool` and the
`retired` marker) and the once-only archive command `db:archive-lk`, whose archive was made and copied off-site.
