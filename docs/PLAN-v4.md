# LK-Bridge plan, version 4: the wiki

**Status** 12 December 2026. Direction and rules: [ADR 0104](adr/0104-the-bridge-becomes-the-wiki.md). Specification:
the design record, [docs/design/W-wiki.md](design/W-wiki.md), which wins wherever this plan seems to differ. The
existing bridge stays under [docs/PLAN.md](PLAN.md) (with its amendments) until the stage that removes the old code.

## Why

The bridge becomes the wiki: the store of record for AI work on Arkona, hosted by the bridge itself. LegendKeeper stays
as the owner's writing space, tied to the wiki with two-way sync. The repository should make creative development
easier; the store enforces its safeguards quietly instead of leaving them to conventions every conversation must
follow.

## Rules carried over

- **No approval queue.** Agents write what the owner has agreed in conversation; every change applies directly and is
  revertible. Housekeeping applies automatically and is listed quietly.
- **Current canon only.** Proposals live in unapplied revisions and superseded material in history; neither is canon.
- **Uncertainty is never rounded into certainty.** Dates keep their precision; as-of answers say possibly, unresolved or
  contested when they must.
- **Nothing silently moved.** A date a calendar change removes, an overlap with a later edit, a span an event move makes
  impossible: each becomes a question for the owner.
- **British English** in docs, UI copy and messages.
- **Settings** go in `src/config/registry.ts`, marked bootstrap or secret where they are.
- **No secrets** in the repository; it may be public.
- **The bridge's own rules hold for the bridge's code** until the old code is removed: LegendKeeper only through the
  governor, If-Match on versioned writes, `unsupported` blocks never dropped.
- **Tests** (unit and contract, against fixtures and the mock LegendKeeper) pass before a stage finishes; sandbox tests
  stay opt-in. Each stage ends with a report for review and a decision record.
- **Separate database.** The wiki never opens the bridge's database and the bridge never opens the wiki's, with one
  exception (ADR 0105 decision 1): the import reads the bridge's database read-only (SQLite's read-only open and
  `query_only`) and writes only the wiki's.

## Stages

Seven stages, W1 to W7, as the design record's changes of 12 December 2026 number them (see "Stage numbering"). W2 is
split into W2a and W2b.

### W1: the foundation, the performance harness and a CI split

Scope: the wiki's store (its own SQLite file, migrations and code), the core model as data, the time model over the
existing calendar engine, revisions with three-way revert, the indexes kept on write, the as-of service, and a
TypeScript service layer for W2; the performance harness (the measurement script for the owner, a seeded fixture world,
the budget tests and their CI job); and a shorter CI test job. No import from LegendKeeper, no MCP tools, no UI.

Exit criteria:

- The wiki's tests pass: the date model, as-of, three-way revert, and the world scenarios (a relationship with phases;
  Purandukht II's unresolved fate; a contested city; an incarnation; moving the wedding with its anchored facts
  following; a calendar change leaving a date that no longer exists, which becomes a question and is never moved).
- Every performance budget below passes on the fixture world at three times the provisional estimate; the numbers are
  reported.
- With `WIKI_ENABLED` off the bridge starts exactly as before; the full unit and contract suite passes.
- The CI test job's wall clock is at most 10 minutes per shard with no test dropped, and `check` remains the single
  required status. (Met at W1, longest shard 8.0 minutes in run 48928676583, but not assured: `test/f6c/scale.test.ts`
  alone has taken 456 to 577 s since I1.4, so its shard can reach about 10.5 minutes. See ADR 0104, Consequences.
  The owner decides.)
- The owner has the command to measure Arkona on the server.

### W2a: structural import and read tools (the shadow period begins; this stage)

Scope ([ADR 0105](adr/0105-w2a-structural-import-and-read-tools.md)): the structural import, done mechanically (pages
grouped into entities, owner pages becoming named documents; the bridge's chronology rows, facts tables, names and
renames, retired descriptions and the owner's inconsistency answers carried over; mentions resolved to entities); the
wiki kept in step with LegendKeeper's snapshots while `WIKI_SHADOW_SYNC` is on (LegendKeeper stays the source of truth;
nothing writes to it); the shadow comparison report; read tools over MCP (`wiki_entity`, `wiki_read`, `wiki_search`,
`wiki_as_of`, `wiki_impact`, `wiki_why`, `wiki_open_questions`) and the Markdown serialiser. Images are preserved as
image blocks awaiting download.

Exit criteria: the import is repeatable and idempotent; a change snapshot re-imports only the pages it captured; agents'
reads from the wiki are compared with LegendKeeper's and the differences reported; the import stays under 1.5 GB of
peak memory and 10 minutes on a LegendKeeper-shaped world three times Arkona's measured size, and W1's budgets pass on
the imported world.

#### W2a: the owner's commands on the server

Each runs as the service user through `lk-run.sh` (which exports `DB_PATH`). If `SNAPSHOT_DIR` is set in
`/etc/lk-bridge/lk-bridge.env`, add `--snapshots <that directory>` after the `--`.

1. **Measure Arkona again** (read-only; writes nothing anywhere; prints counts only):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:measure
   ```

2. **A first import into a scratch wiki file.** Reads the bridge's database read-only and the snapshot files without
   writing them; makes no LegendKeeper request; writes only the file named by `--wiki` (created if missing), and the
   full report to `--report`:

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --wiki /var/lib/lk-bridge/wiki-scratch.db --report /var/lib/lk-bridge/wiki-import-report.json
   ```

   Running it again changes nothing unless the snapshots changed. `--check` writes nothing to the wiki (a drift check),
   recording only its run.

3. **The shadow comparison report** (read-only: reads the wiki file, the bridge's database and the snapshots; writes
   nothing, unless `--report <file>` is given, which writes that file):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:shadow -- --wiki /var/lib/lk-bridge/wiki-scratch.db
   ```

4. **Switching the wiki on.** Import into the live wiki file first (step 2 with `--wiki /var/lib/lk-bridge/wiki.db`,
   or whatever `WIKI_DB_PATH` names), then add to `/etc/lk-bridge/lk-bridge.env` with `sudoedit`:

   ```
   WIKI_ENABLED=true
   WIKI_SHADOW_SYNC=true
   ```

   and restart (`sudo systemctl restart lk-bridge`). `WIKI_ENABLED` opens the wiki and registers the `wiki_` read
   tools; `WIKI_SHADOW_SYNC` then re-imports each change snapshot's pages into the wiki file and checks each full
   snapshot for drift (it writes only the wiki file, never the bridge's database or LegendKeeper). Both are bootstrap
   settings (Settings shows them; they take effect at the next start). With the bridge running, the same report is at
   `GET /api/admin/wiki/shadow` and the sync's runs at `GET /api/admin/wiki/sync` (owner session).

### W2b: images

Scope: the image store (WebP at quality 90, fingerprinted), the full art download and its completeness report (design
8C). The image blocks the import left awaiting download are filled in without touching the content again.

### W3: the write path and live checks (agents switch over)

Scope: write tools through revisions (open within a workstream, add operations, preview, apply; a single edit wrapped
automatically); questions and rulings; the live checks, once per revision, with Verified after them; Review with Revert.

Exit criteria: agents write only to the wiki; saving a one-block edit stays under budget with the live checks included;
every change is on Review and revertible.

### W4: the reading view and the editor

Scope: the entity page (header, document tabs, generated tabs, sidebar), the whole wiki as of a date, collections,
search with earlier names; the Tiptap editor on the wiki's own schema, edit in place, lossless Markdown round trips over
the real content and generated edge cases, pasted content cleaned to the schema, concurrent agent edits shown and never
overwritten.

Exit criteria: round-trip tests pass over the whole imported world; documents render to HTML once per revision.

### W5: maps, timelines and the gallery

Scope: generated timelines (lanes, zoom, uncertain dates drawn as uncertain); tiled maps with dated features tied to
entities and the as-of slider; the gallery over the images W2b brought in (authority levels, outfits, periods, region
notes, variants); art import.

Exit criteria: set when the stage begins. (The completeness report, once this stage's, is W2b's since the changes of 12
December 2026: images arrive in W2.)

### W6: the LegendKeeper tie

Scope: tied repositories, the author-facing panel and page states (Draft, Complete, Under Revision), scaffolding
published on request, cheap change watching, reconciliation when a page is marked Complete, "bring it in" always the
owner's choice, draft visibility for agents. The publishing method and export levels are still open (design record,
"Open").

Exit criteria: set with the owner when the publishing method is settled.

### W7: removal of the old code

Scope: remove the snapshots, the tree crawler, the block-id sweep, the conversion to LegendKeeper's format and the
request budgets and pacing; reduce the LegendKeeper client to the sync; rework the calendar, chronology, facts, the
inconsistency and clean-up work (as live checks), rulings, authentication, secrets, off-site backups and Review to read
the live store. Then the owner freezes and backs up the LegendKeeper repository and empties AI REPOSITORY, which becomes
the writing space tied to the wiki. docs/PLAN.md stops governing.

### Stage numbering

Settled by the design record's changes of 12 December 2026: seven stages, W1 the foundation; W2 import, read tools and
images (W2a and W2b); W3 the write path and live checks; W4 the reading view and editor; W5 maps, timelines and the
gallery; W6 the LegendKeeper tie; W7 removal of the old code. (W1 left the numbering after W3 to the owner.)

## Performance budgets

Acceptance criteria for every stage, measured at the 95th percentile on a seeded fixture world three times Arkona's size
(`npm run test:perf`; the `perf` CI job). The target server is a VPS with 6 cores and 8 GB of RAM.

| Operation                                     | Budget       |
| --------------------------------------------- | ------------ |
| As-of state for one entity                    | under 50 ms  |
| Full-text search                              | under 100 ms |
| Impact of one change                          | under 200 ms |
| Saving a one-block edit, live checks included | under 300 ms |
| Applying a revision across 50 entities        | under 5 s    |
| Cold start                                    | under 10 s   |
| Steady memory use                             | under 1 GB   |

How they are measured (test/wiki/perf):

- **The fixture world** (`world.ts`) is generated from a seed through the service's revisions, at three times the size
  below: long biographies with a heavy tail, one chronology document thousands of blocks long, relationships with dated
  phases turning on wedding events, a dense chronology with imprecise dates (exact 40%, month 15%, year 25%,
  approximate 15%, unknown 5%) and some events dated by others, facts anchored to events, renames, incarnations,
  contests, open questions and deductions. Its text is built from a syllable inventory with English function words, so
  word frequencies are realistic.
- **Sizes.** W1's world was built from the provisional estimate (1,500 pages, 3,500 documents, 60,000 blocks of 250
  characters on average, 3,000 chronology events, a chronology document of 5,200 blocks; at three times: 16,000
  entities, 94,000 facts, 180,000 blocks, 51 million characters). Arkona as measured on 12 December 2026 (design
  record, "Changes since W1") is smaller on every count the budgets depend on, so W1's results stand. W2a adds a
  LegendKeeper-shaped world (`test/wiki/perf/lkworld.ts`), streamed, at three times the measured size, for the import's
  own budgets: peak memory under 1.5 GB and a full import under 10 minutes.
- **Each budget** is a p95 over hundreds of samples (as-of 500, search 500, impact 300, one-block edits 300; 50-entity
  revisions 10; cold start 5 fresh processes; steady memory one fresh process after a mixed workload of 3,000 rounds).
  Searches are a mix of names, name prefixes, words and two-word phrases; the worst case, the commonest word, is
  reported beside it.
- **CI** multiplies every budget by `WIKI_PERF_MULTIPLIER` (2 in the `perf` job: a shared runner is slower and noisier
  than the server); the raw numbers go to the job summary and `test-results/wiki-perf.json`.
- **W1 has no live checks**, so "saving a one-block edit" is measured without them; W3 measures it with them.

### Arkona's real size

Measured on the server by the owner, read-only, counts only (no names, text or ids leave the server):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:measure
```

If `SNAPSHOT_DIR` is set in `/etc/lk-bridge/lk-bridge.env`, add `-- --snapshots <that directory>`. It reads the newest
complete full snapshot of each project and prints pages, documents (by type), blocks, text per document and per block
(total, median, p95, largest), characters by block kind, mentions, images (count and bytes), infobox rows and linked
items, timeline events and table rows, then the same as one line of JSON. The provisional sizes above are replaced by
these, and the budgets re-run at three times them. W1's walk did not enter nested blocks (lists, tables, layouts);
W2a fixed it, so the "at any depth", list, table and table-row counts are right from the second run on (ADR 0105).
