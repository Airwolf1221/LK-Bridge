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

### W2b: images, the wiki's backups and the import's refinements (this stage)

Scope ([ADR 0108](adr/0108-w2b-images-backups-and-import-refinements.md)): the image store (WebP at quality 90, WebP
byte for byte, fingerprinted), the full art download from the snapshot store first and the governor after, images as
entities, and the completeness report (design 8C). The image blocks the import left awaiting download are filled in
without touching their documents' other content. The wiki's database and images join the backups. With the owner's
amendment of 12 December 2026: subjects resolved past descriptors and aliases, the owner's rulings file (identity and
incarnations, image authority), `wiki_impact` coverage, events in `wiki_as_of`, open questions from "Unresolved
Material", and the eight refinements of part 4.

Exit criteria: every image listed ends local, missing or refused, with its reason; the completeness report says plainly
whether it is clean, and **W3 is blocked until it is clean**; a full import of a LegendKeeper-shaped world with all its
images stays under 1 GB of peak memory at 1× and 3× Arkona, and an unchanged re-run takes under 30 s, writing nothing
and converting nothing (measured by `npm run test:perf`: 1× 66.3 s first run and 343 MB, 3× 207.6 s and 570 MB; re-runs 1.0 s and 3.3 s); the
restore checks every referenced image; W1's and W2a's budgets still pass.

#### W2b: the owner's commands on the server

Each runs as the service user through `lk-run.sh`. None of them makes a LegendKeeper request or writes to the bridge's
database or the snapshot store (which they read without writing). A scratch folder keeps everything apart from the live
wiki: the images go beside the `--wiki` file unless `--images` says otherwise.

1. **The plan** (writes nothing at all; prints the classification and whether an import would refuse):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --plan
   ```

2. **An import with images into a fresh scratch file.** Writes only `/var/lib/lk-bridge/w2b-scratch/wiki.db` (created),
   the images under `/var/lib/lk-bridge/w2b-scratch/wiki-images/`, and the full report to the `--report` file; records
   the rulings file's rulings in that wiki before obeying them:

   ```bash
   sudo -u lkbridge mkdir -p /var/lib/lk-bridge/w2b-scratch
   ```

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --wiki /var/lib/lk-bridge/w2b-scratch/wiki.db --rulings /opt/lk-bridge/app/docs/rulings/wiki-rulings.json --report /var/lib/lk-bridge/w2b-scratch/import-report.json
   ```

   The summary it prints names the images (listed, local, missing, refused, converted, kept as WebP), the pages
   rejoined to their subjects and the likely splits (the 316 → 366 characters, by name), the identity copies, the
   chronology links, the [NAV] mentions and the targets missing from the snapshots; the JSON holds every list. Images no
   snapshot holds stay missing here (this process never fetches): the running bridge's shadow sync fetches them through
   the governor.

3. **The completeness report** (writes nothing; exits 0 when clean, 1 when not; `--quick` skips hashing each file,
   `--report <file>` writes the JSON to that file):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:images -- --wiki /var/lib/lk-bridge/w2b-scratch/wiki.db
   ```

4. **The shadow comparison** (writes nothing; converted collections now compare by the pages they list):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:shadow -- --wiki /var/lib/lk-bridge/w2b-scratch/wiki.db
   ```

5. **Caddy sending images from disk** (optional; changes `/etc/caddy/Caddyfile`, the `caddy` user's groups and the data
   folder's mode): the diff and the apply, validate and restart steps are in the runbook,
   [Wiki images](runbook-deploy.md#wiki-images-w2b-), "Who sends the bytes". Without it the bridge sends the images.

6. **The backup rehearsal with a scratch restore** (writes only a new folder under
   `/var/lib/lk-bridge/offsite-restore/`): the runbook, [Wiki images](runbook-deploy.md#wiki-images-w2b-), "The
   restore rehearsal".

7. **Making it live**, once the scratch import and the report read well: import into the live wiki file and image
   folder (step 2 with `--wiki /var/lib/lk-bridge/wiki.db` and no scratch folder, so the images go to
   `/var/lib/lk-bridge/wiki-images`, the default `WIKI_IMAGE_DIR`), then restart the bridge so the sync and the serving
   use them. Remove the scratch folder when done: `sudo rm -rf /var/lib/lk-bridge/w2b-scratch`.

### W3: the write path and live checks (agents switch over)

Scope: write tools through revisions (open within a workstream, add operations, preview, apply; a single edit wrapped
automatically); questions and rulings; the live checks, once per revision, with Verified after them; Review with Revert.

Exit criteria: agents write only to the wiki; saving a one-block edit stays under budget with the live checks included;
every change is on Review and revertible.

W3 is built in two parts. **W3a** ([ADR 0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md)):
annotated Markdown read back losslessly and planned into block operations; revisions for agents in words, housekeeping
decided by the store; `rehome_document` and `merge_entities`, revertible; twelve write tools; a trial wiki in a second
file that agents write to while the live wiki stays a shadow; the Wiki review page. **W3b**
([ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md); this stage): the live checks once per
revision (integrity refuses; life spans, prose against facts and deductions find), Verified, findings with remembered
dismissal, the identity copies rebuilt; every proper name linked, a stub or not an entity; questions and answers on the
dashboard, an answer becoming a ruling; fold-in, document renames and entity deletes; drafts checked as operations are
added, with local refs; places contained by the LegendKeeper hierarchy; `WIKI_MODE` (shadow or primary), the
switch-over check and runbook; the short wiki guide. The switch-over itself is the owner's decision. **W3b.2**
([ADR 0117](adr/0117-w3b2-names-gate-checks-what-changed.md); from the owner's trial of W3b, 14 December): the names
gate checks only the words a revision adds or changes (re-pointed mentions are not changed prose; names already there
are information, never refused; possessives set aside); a mention of a vocabulary value's entity counts as that value
in the prose check; exact names win over names that only begin with them; placeholders in name fields are not names
(on W3b.1's recognisers; `IMPORT_VERSION` `w3b-3`); a split lists what to link to the new entity; previews count
typed links; clearer words; `bridge_info` says what it can know about a chat's tool list and names the newest tools,
derived from the stage each tool arrived in.

### W4: the reading view and the editor

Scope: the entity page (header, document tabs, generated tabs, sidebar), the whole wiki as of a date, collections,
search with earlier names; the Tiptap editor on the wiki's own schema, edit in place, lossless Markdown round trips over
the real content and generated edge cases, pasted content cleaned to the schema, concurrent agent edits shown and never
overwritten.

Exit criteria: round-trip tests pass over the whole imported world; documents render to HTML once per revision.

Status. **W4a** ([ADR 0119](adr/0119-w4a-the-reading-view-and-the-trials-loose-ends.md); this stage): the reader at
`/ui/w` (its own layout, live by default, the trial bannered), addresses by name, former name and uid (folded, merged and
deleted uids land on their targets, saying so), the entity page as of a date (header with identity truth, portrait,
lives, document and generated tabs, sidebar), search with earlier names, browse, geography, documents and chronology;
one ProseMirror schema module for the reader and the editor, documents rendered to HTML once per version and cached,
references filled in when serving; round trips tested over the whole imported world; the trial's loose ends L1 to L5.
**W4b** (the owner's decision of 14 December: the switch-over comes before the editor): the switch-over, with fiction
moved into the wiki. **W4b.1** ([ADR 0120](adr/0120-w4b1-fiction-in-the-wiki.md)): narratives as wiki data, the fiction
tools rebuilt on the wiki, the reader's story view, the mononym ruling. **W4b.2**
([ADR 0121](adr/0121-w4b2-primary-and-nightly-sweeps.md)): primary mode completed (every tool classified, 17 kept and
110 withdrawn; LegendKeeper frozen, its automation stopped but for the nightly full snapshot) and the nightly sweeps
(`wiki_sweep`). **W4c**: the editor, facts and new pages, and collections. **W4c.1**
([ADR 0122](adr/0122-w4c1-the-prose-editor.md)): the test-flake tidy; the prose editor (Tiptap on that schema, edit in
place, saves as owner revisions, pasted content cleaned, mentions by any name, the owner's names suggested never blocked
as `unlinked_name` findings, concurrent edits). **W4c.2** ([ADR 0123](adr/0123-w4c2-facts-and-new-pages.md)): facts
edited where the reader shows them (forms that follow the field, dates in the world's calendar said back in words, canon
statuses, lives, concurrent edits), a new name from a date, links, new entities and documents. **W4c.3** ([ADR 0124](adr/0124-w4c3-collections.md)):
collections (lists and saved searches, made in the reader, as owner revisions; `wiki_collection`, kept in primary).
**W4c.4** ([ADR 0125](adr/0125-w4c4-sections-in-place.md)): a passage clicked edits its section where it stands (a
section's save touches only the section; drafts, conflicts and live updates per section), and everything the editor
asks or offers floats at the caret, inside the window. **W4c.5** ([ADR 0126](adr/0126-w4c5-review-for-the-wiki.md)): Review rebuilt for
the wiki on the old Review page's structure (every revision with its author, tool, summary and entities, each opening to
its changes; grouped by workstream and connection; filters; Mark reviewed and Mark all reviewed; Revert with a preview,
of several together; live on the dashboard's `wiki` event); the LegendKeeper-era Review moves to the LegendKeeper group. **W4c.6**
([ADR 0127](adr/0127-w4c6-unresolved-points-are-not-questions.md)): unresolved points are not questions (the owner's
decision): what is not established is a point on its entity, recorded, reworded, narrowed and settled in revisions; the
import's questions from Unresolved Material became points (migration 0017); an unresolved fact cites a point; the entity
page's tab is "Unresolved", and the Questions page shows only what the owner must decide. **W4d**: fixes from the
first enrichment. **W4d.1** ([ADR 0128](adr/0128-w4d1-data-fidelity-and-integrity.md)): data fidelity (an event that
lasted is a span; contests and findings follow their facts; references allocated across a revision; overlapping
one-at-a-time facts warned of; the name held as of a date; sweep runs that don't double up; start-up upgrades, migration
0018). **W4d.2** ([ADR 0129](adr/0129-w4d2-the-prose-check-and-name-resolution.md)): the prose check flags only clear
claims (the owner's rule); fewer false names (possessives, adjacent names, ranks, labels, adjectives, Ages, whole
terms); candidates ranked by the document's subject and mentions, with type and why; no image answers a name lookup. **W4d.3**
([ADR 0130](adr/0130-w4d3-model-additions-and-schema-discovery.md)): the `vessel` type and the `retype` operation; a
death with an end (a resuscitation); retrospective names; `wiki_guide` topic `types`; an empty document's first insert;
`bridge_info` separates LegendKeeper from the wiki. **W4d.4**
([ADR 0131](adr/0131-w4d4-a-feedback-log-in-the-bridge.md)): the feedback log in the wiki's file (migration 0019),
never canon; `wiki_feedback` (search first, notes, agents' statuses); the guide's `feedback` topic; the dashboard's
Feedback page with its open count and a Markdown export for build briefs. **W4e**
([ADR 0132](adr/0132-w4e-retiring-documents.md)): retiring a document (`retire_document`, `wiki_delete` with a
document, the reader's Retire this document): soft, links re-pointed by a redirect, facts moved, findings resolved,
routing documents' unreached mentions listed, revertible exactly. **W4f**
([ADR 0135](adr/0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)): the dashboard and reader tidied for
primary: the sidebar's top with live counts, the Overview's Wiki card, the shadow sync's Wiki page and the trial wiki
retired (shadow refused once primary), the reader's tab titles; pronouns, a dated fact of each life; types changed
through revisions (the reader's Types page, `wiki_type` on the owner's ask); feedback resolved and edited only on the
owner's instruction, with Undo; names in order without dates (FB-028). **R1.1**
([ADR 0151](adr/0151-r1-a-reader-thats-easier-to-use.md)), the owner's decisions of 18 December 2026: documents and
lives switch in place (a cache in the reader, prefetch, no jump to the top), one page per person with a life switcher
(`?life=`), a table of contents beside each document, and a quieter, folding sidebar. **R1.2** (ADR 0151, amended): the
vertical timeline, the default wherever a timeline is shown (the chart a click away), with gaps from the calendar
engine, honest uncertainty, filters by track and lane in the address, and Ages and lives in the contents; event
categories as the event type's ordered, coloured `category` field, seeded once at start-up and edited on the Types
page.

### W5: maps, timelines and the gallery

Scope: generated timelines (lanes, zoom, uncertain dates drawn as uncertain); tiled maps with dated features tied to
entities and the as-of slider; the gallery over the images W2b brought in (authority levels, outfits, periods, region
notes, variants); art import.

Exit criteria for the gallery, W5a (set when it began, 15 December 2026; the owner's decisions of that day: the gallery
first; an agent's suggestions land as facts, revertible; authority stays Unreviewed until the owner rules):

- **W5a.1** ([ADR 0133](adr/0133-w5a1-images-in-the-model-and-identifying-art.md)): outfits are entities (text outfits
  and the LegendKeeper-era records carried over, unmatched ones listed); notes and links between images are revision
  operations, reverted exactly; an agent's authority or canon note needs the owner's cited ruling; the main portrait is
  a dated fact; images apply as of their dated period in the header, the gallery's data and `wiki_image`; the queues
  (unidentified, unreviewed, by batch); `wiki_guide` topic `gallery`; the clear faults of the feedback export fixed.
- **W5a.2** ([ADR 0134](adr/0134-w5a2-the-gallery-thumbnails-and-art-import.md)): the Gallery tab on every entity page
  and the wiki-wide Gallery page (filters, the Unreviewed queue with its count, multi-select and bulk change as one
  revision, keys for each authority level), an image's own page and the lightbox; thumbnails, served owner-only in both
  modes and kept out of the off-site sync; art import (files or a ZIP, a background job, deduplicated, safe); every
  owner edit one revertible revision, live on the wiki event, refused when the wiki is not writable.
- **W5a.3** ([ADR 0139](adr/0139-w5a3-agents-import-art-and-the-last-lk-sweeps-stop.md)): agents import art with
  `wiki_image` (base64 or a public https URL, the owner's pipeline and the upload guard, a credit and host kept, one
  revertible revision per call, authority Unreviewed without a cited ruling) and place it by uid; in primary the last
  scheduled LegendKeeper reads (the tree and asset sweeps and checks, the template refresh) stop.
- No re-import; every change to stored data a migration or a once-only start-up pass, tested on the imported fixture
  world; the W5a budgets below pass on the perf world with images at three times Arkona's count (406 page images and
  384 library assets).

Exit criteria for maps, W5c (set when it began, 17 December 2026; the owner's decisions of that day: a political tab's
regions certain at its moment and "possibly" until the next, a polity's own dated facts taking precedence; the owner
draws, agents link, date, set meaning and fix names; all the extras):

- **W5c.1** ([ADR 0142](adr/0142-w5c1-maps.md)): maps as wiki data (the base image, the place, the scale, features
  with geometry in the image's pixels, style, group, entity, meaning, period, hidden), six revision operations kept
  whole and reverted exactly, an old version refused; WebP tiles cut once in the background, served from disk
  owner-only, renewed and collected; the once-only import of LegendKeeper's maps from the kept snapshot (geography
  undated, political tabs dated by their moment or asked of the owner, a political tab of the same area a painted
  political image, of another area a map of its own; links by `uri`, then an exact name whose type fits, never
  guessed); the reader's viewer (tiles and features by type and style, pan and zoom by mouse, wheel, keyboard and
  touch, the date slider as the as-of date, layers, the panel, nested maps, the Maps page and sidebar section);
  scale, distances and travel times in the world's days and hours; the W5c budgets below.
- **W5c.2** ([ADR 0143](adr/0143-w5c2-the-map-editor-wiki-map-the-map-block-and-the-map-finding.md)): the owner's map
  editor (draw, move, style, group, link, date, mean, hide, delete; new moment; a painted political image with its
  period; a new map with its tiles' progress; one owner revision a save, an old version refused); `wiki_map` (read,
  where, at, held, distance; link, date, rename; drawing refused; cost none; topic maps); the `map` block in documents
  (`::map {…}`, the timeline block's form and parser, lossless, checked, "Open map", a deleted map said); the `map`
  finding (a, b, c against dated facts, live and once for the maps held, calibrated on the fixture); the import's dated
  thematic tabs (`<theme> - <date>` or a date at the end, each theme its own chain, counted in the report).

(The completeness report, once this stage's, is W2b's since the changes of 12 December 2026: images arrive in W2.)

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

W7 has less to do since OPS4 ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md), 16 December 2026): the
nightly full LegendKeeper snapshot has stopped (the last one is kept, exempt from retention), and LegendKeeper's history
(finished jobs, the write journal, final proposals, appraisals, audits and every snapshot but the kept one) has moved
once out of `bridge.db` into an archive file beside the backups, sent off-site. What is left for W7 is the code that
reads those tables, and the tables themselves.

### Stage numbering

Settled by the design record's changes of 12 December 2026: seven stages, W1 the foundation; W2 import, read tools and
images (W2a and W2b); W3 the write path and live checks; W4 the reading view and editor; W5 maps, timelines and the
gallery; W6 the LegendKeeper tie; W7 removal of the old code. (W1 left the numbering after W3 to the owner.)

## Performance budgets

Acceptance criteria for every stage, measured at the 95th percentile on a seeded fixture world three times Arkona's size
(`npm run test:perf`; the `perf` CI job). Since the W5b.3 fix ([ADR 0144, amendment 1](adr/0144-w5b3-one-finding-per-occasion-and-answers-carried-out.md#amendment-1-17-december-2026-the-answers-pass-blocked-the-start)),
the world has a history at three times Arkona's too: 50,000 revisions and 1,200 answered questions. The target server is a VPS with 6 cores and 8 GB of RAM.

| Operation                                                        | Budget       |
| ---------------------------------------------------------------- | ------------ |
| As-of state for one entity                                       | under 50 ms  |
| Full-text search                                                 | under 30 ms  |
| Impact of one change                                             | under 200 ms |
| Saving a one-block edit, live checks included                    | under 60 ms  |
| Applying a revision across 50 entities                           | under 2.5 s  |
| W3a: a one-block edit applied (Markdown in)                      | under 60 ms  |
| W3a: a merge, 20 documents and 200 references                    | under 2 s    |
| W3a: a lossless round trip, 200,000 chars                        | under 1 s    |
| W3b: a one-block edit, all live checks                           | under 60 ms  |
| W3b: the checks on a 50-entity revision                          | under 2.5 s  |
| W4a: an entity page's data                                       | under 25 ms  |
| W4a: a document's HTML, cached                                   | under 5 ms   |
| W4a: a cold render, about 150,000 chars                          | under 60 ms  |
| W4a: the reader's search                                         | under 30 ms  |
| W4e: retiring the largest document                               | under 300 ms |
| W5a: an entity's gallery data, 200 images                        | under 100 ms |
| W5a: a page of the Gallery, 100 images, filtered                 | under 150 ms |
| W5a: a bulk change to 200 images                                 | under 5 s    |
| W5a: a 4K image's first thumbnail (then from disk)               | under 500 ms |
| W5a: an import batch's revision, 200 images, conversion excluded | under 10 s   |
| W5c: a map tile from disk                                        | under 20 ms  |
| W5c: a map's features as of a date, 4,500 features               | under 100 ms |
| W5c: the map's date slider, a frame (in the browser)             | under 16 ms  |
| W5c: a request while a 16,000-pixel image is tiled               | under 100 ms |
| W5b: one lane's data (a character)                               | under 100 ms |
| W5b: a ten-lane timeline                                         | under 300 ms |
| W5b: the whole wiki's lane at overview                           | under 500 ms |
| W5b: a frame of pan or zoom, the whole wiki's lane (browser)     | under 16 ms  |
| R1.1: a cached document switch, about 150,000 chars (browser)    | under 100 ms |
| R1.2: a 5,000-item vertical timeline, cards drawn (jsdom)        | under 100    |
| W5b.2: the likely-duplicate check for one changed event          | under 25 ms  |
| W5b.2: the once-only pass over every stored event                | under 5 s    |
| W5b.3: the duplicate check for one event, through its occasion   | under 25 ms  |
| W5b.3: the pass regrouping stored pairs into occasions           | under 5 s    |
| W5b.3 fix: the answers' pass (1,200 answers, 50,000 revisions)   | under 5 s    |
| W5b.3 fix: each start-up pass, the map import, the map findings  | under 10 s   |
| W5b.3 fix: every start-up pass together                          | under 20 s   |
| PERF-4: one block changed on a page of 1,400 blocks, live checks | under 50 ms  |
| Cold start                                                       | under 10 s   |
| Steady memory use                                                | under 1 GB   |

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
  than the server); the raw numbers go to the job summary and `test-results/wiki-perf.json`. The image pass's budgets
  run in their own job, `perf-images`, and only when a change touches the image code (W2b.1,
  [ADR 0109](adr/0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md)).
- **W1 has no live checks**, so "saving a one-block edit" is measured without them; W3 measures it with them.
- **PERF-4** (issue #279, December 2026) tightened the budgets CI's `perf` job showed far too loose, each to a figure
  with at least half to spare at CI's multiplier: the one-block edits 300 → 60 ms, the 50-entity revisions 5 → 2.5 s,
  an entity page 100 → 25 ms, a cached document 20 → 5 ms, the largest ordinary document cold 500 → 60 ms and the
  searches 100 → 30 ms.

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
