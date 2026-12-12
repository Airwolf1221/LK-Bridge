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
- **Separate database.** The wiki never opens the bridge's database and the bridge never opens the wiki's.

## Stages

The design record's order of building has six stages. Its "Building" section splits the first into W1 and W2 (see
"Stage numbering").

### W1: the foundation, the performance harness and a CI split (this stage)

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

### W2: structural import and read tools (the shadow period begins)

Scope: the structural import, done mechanically (pages grouped into entities, owner pages becoming named documents;
the bridge's chronology rows, facts tables, the pack's identity store and relationship pages carried over; mentions
resolved to entities; the I1.3 answers as the first rulings); read tools over MCP (entity, read, search, as_of, impact,
why, open_questions); the wiki kept in step with LegendKeeper, which stays the source of truth.

Exit criteria: the import is repeatable and idempotent; agents' reads from the wiki are compared with LegendKeeper's and
the differences reported; the budgets pass at three times Arkona's measured size.

### W3: the write path and live checks (agents switch over)

Scope: write tools through revisions (open within a workstream, add operations, preview, apply; a single edit wrapped
automatically); questions and rulings; the live checks, once per revision, with Verified after them; Review with Revert.

Exit criteria: agents write only to the wiki; saving a one-block edit stays under budget with the live checks included;
every change is on Review and revertible.

### The reading view and the editor

Scope: the entity page (header, document tabs, generated tabs, sidebar), the whole wiki as of a date, collections,
search with earlier names; the Tiptap editor on the wiki's own schema, edit in place, lossless Markdown round trips over
the real content and generated edge cases, pasted content cleaned to the schema, concurrent agent edits shown and never
overwritten.

Exit criteria: round-trip tests pass over the whole imported world; documents render to HTML once per revision.

### Maps, timelines and the gallery

Scope: generated timelines (lanes, zoom, uncertain dates drawn as uncertain); tiled maps with dated features tied to
entities and the as-of slider; images as entities (WebP at quality 90, fingerprinted, authority levels, outfits,
periods, region notes, variants); art import; every image proven local.

Exit criteria: the completeness report is clean (every LegendKeeper asset held locally, no LegendKeeper image address
left).

### The LegendKeeper tie

Scope: tied repositories, the author-facing panel and page states (Draft, Complete, Under Revision), scaffolding
published on request, cheap change watching, reconciliation when a page is marked Complete, "bring it in" always the
owner's choice, draft visibility for agents. The publishing method and export levels are still open (design record,
"Open").

Exit criteria: set with the owner when the publishing method is settled.

### Removal of the old code

Scope: remove the snapshots, the tree crawler, the block-id sweep, the conversion to LegendKeeper's format and the
request budgets and pacing; reduce the LegendKeeper client to the sync; rework the calendar, chronology, facts, the
inconsistency and clean-up work (as live checks), rulings, authentication, secrets, off-site backups and Review to read
the live store. Then the owner freezes and backs up the LegendKeeper repository and empties AI REPOSITORY, which becomes
the writing space tied to the wiki. docs/PLAN.md stops governing.

### Stage numbering

The W1 brief speaks of stages W1 to W6. The design record's order of building has six stages, but its "Building" section
names W1 (foundation), W2 (import and read tools) and W3 (write path), which together cover the order's first two, and
lists four more after them: seven in all. This plan does not decide the numbering of the stages after W3; the owner
does.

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
- **Sizes.** Until the owner's measurement replaces them, the provisional estimate from the bridge's own records: 1,500
  pages, 3,500 documents, 60,000 blocks of 250 characters on average, 3,000 chronology events, a chronology document of
  5,200 blocks. At three times: 16,000 entities, 94,000 facts, 180,000 blocks, 51 million characters.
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
these, and the budgets re-run at three times them.
