# LK-Bridge performance audit

Read-only audit of `Airwolf1221/LK-Bridge` at `main` (HEAD `9e1f7fdb`, "#231: Let enrichment finish by separating due pages from neighbour checks"), read on 21 December 2026. No code was changed, nothing was run against the live bridge, and no measurement was taken: every finding below is either **confirmed** (the cost is visible in the code's structure) or a **suspicion** (the pattern is present; only measurement can say whether it bites at Arkona's current scale, roughly 6,800 entities and tens of thousands of facts). Each suspicion names the measurement that would settle it.

Judged against the project's own decisions: PLAN.md §5 (the governor owns pacing and retries), ADR 0096 (sweeps off the event loop; sliced passes, `SLICE_MS` = 20 ms in `src/observability/slices.ts`), ADR 0112 (the database stops growing), ADR 0137 (faster deploys), ADR 0145 (the bridge is the wiki now; the LegendKeeper-era path is legacy), ADR 0160 (enrichment due state is stored, computed by one calculator). The reviewer's standing questions (handoff §3, items 5 and 6) are the yardstick: no per-request work that scales with the whole wiki, no synchronous stretch over about 50 ms.

## Ranked summary

| #   | Finding                                                                                                 | Severity        | Status                |
| --- | ------------------------------------------------------------------------------------------------------- | --------------- | --------------------- |
| 1   | The prose check rebuilds the whole identity vocabulary on every prose-changing revision                 | High            | Confirmed             |
| 2   | All live checks run as one synchronous stretch inside the apply transaction                             | High            | Suspicion (magnitude) |
| 3   | The sweep queue re-ranks the whole wiki on every handout                                                | Medium          | Confirmed             |
| 4   | The side-effects journal stores full before/after snapshots for every statement                         | Medium          | Confirmed             |
| 5   | The timeline scale cache is invalidated by every revision, and its rebuild scans all facts              | Medium          | Confirmed             |
| 6   | Startup passes run synchronously when a wiki attaches; new whole-wiki upgrades lengthen deploy downtime | Low             | Confirmed             |
| 7   | Map tile sync runs on every applied or reverted revision                                                | Low             | Confirmed             |
| 8   | The render cache's bound (48M characters) is about four times the world's whole prose                   | Low             | Confirmed             |
| 9   | The prepared-statement cache is an unbounded Map keyed by SQL text                                      | Low             | Suspicion             |
| 10  | Off-site verify re-hashes every stored object                                                           | Low (by design) | Confirmed             |

What is already done well is substantial and is listed at the end; several historical problems named in the handoff (the Overview recomputing everything per load, whole-wiki passes on the event loop) have been fixed properly since.

---

## (a) Per-request work that scales with total wiki size

### 1. The prose check rebuilds the whole identity vocabulary on every prose-changing revision — High, confirmed

`Revisions.check()` calls `vocabulary()` whenever a revision changed any prose block:

- Call site: `src/wiki/revisions.ts:1763-1766` — `vocabulary(this.store, rev.wiki_id, dict)` is computed if `blocks.length` is non-zero, inside the apply transaction.
- `src/wiki/checks/live.ts:727-800` — `vocabulary()` queries **every distinct value** of the identity properties (`culture`, `species`, `life_state`, plus `naming_culture`) across the whole wiki, and for each distinct value runs a further query for its aliases (`aliasesOf.all(wikiId, v)`, in the loop at `live.ts:768`), then calls `dict.lookup(form)` for every number-form of every phrase (`live.ts:782-795`). Each `NameDictionary.lookup` is itself up to four FTS `MATCH` queries (phrase plus `NEAR` variants, `src/wiki/checks/names.ts:494-510`).

The cost is a function of how many distinct identity values the wiki holds, not of how much the revision changed. A one-sentence prose edit pays the same vocabulary build as a hundred-page rewrite, and the price rises with every culture, species and life-state the world gains. It is also paid again inside `checkProse` by default when no vocabulary is passed (`live.ts:1229`).

_When it bites:_ every agent revision that touches prose — which, during enrichment season, is most of them. _Direction:_ cache the vocabulary per wiki, keyed by a stamp of the facts it is built from (the pattern ADR 0096 already uses for the consistency world: rebuild only when an input changes), or build it lazily per property. _Measurement to size it:_ time `wiki_revision` apply for a one-block prose edit, and count statements executed; repeat as distinct identity values grow.

### 3. The sweep queue re-ranks the whole wiki on every handout — Medium, confirmed

`Sweeps.queue()` (`src/wiki/sweep.ts:117-161`) builds a `MATERIALIZED` CTE over **every** non-deleted person-page in the wiki, computing for each one whether it changed since its last review. That computation is the correlated `LAST_APPLICATION` subquery (`sweep.ts:44-45`: a `MAX(application_seq)` over `revision_entities` joined to `revisions`, per entity) plus a latest-review seek per entity, and only then applies `ORDER BY changed DESC, reviewed_at, id LIMIT ?` — with the handout limit typically 5. Every `wiki_sweep next` call, all night, pays a full-wiki ranking to hand out a handful of pages.

_When it bites:_ each handout call; the cost grows linearly with entity count and with `revision_entities` size. At today's ~6,800 entities this is likely tens of milliseconds per call — wasteful rather than dangerous — but it is exactly the per-request whole-wiki pattern, repeated hundreds of times a night. _Direction:_ maintain the ranking incrementally (the due-state machinery of ADR 0160 already tracks "changed since X" per page), or rank once per run and page through a stored queue. _Measurement:_ time `wiki_sweep next` at current scale; `EXPLAIN QUERY PLAN` the CTE to confirm the per-entity probes.

### 5. The timeline scale cache is invalidated by every revision — Medium, confirmed

`timelineScale()` (`src/wiki/timeline.ts:1479-1555`) caches the overview scale in a `WeakMap` keyed by, among other things, `MAX(application_seq)` of the wiki's revisions (`timeline.ts:1486-1490`). Any applied revision anywhere therefore busts the cache for every reader. The rebuild runs three `MAX(...)` scans over the whole `facts` table (`value_hi`, `end_hi`, `start_hi`, `timeline.ts:1513-1521`) — the `facts_when` index is `(wiki_id, property, start_lo, end_hi)`, so it does not cover these — plus a calendar-definition `JSON.parse`.

_When it bites:_ the first timeline view after any edit, which during enrichment is effectively every timeline view. _Direction:_ key the cache on what the scale actually depends on (calendar version, present, and the maximum dated position, maintained on write), or cover the three maxima with an index. _Measurement:_ time a cold `timelineScale` after a trivial revision; check the query plan of the `MAX` union.

### 7. Map tile sync runs on every applied or reverted revision — Low, confirmed

The wiki runtime's change listener calls `syncTiles('change')` for every `applied`/`reverted` event (`src/wiki/runtime.ts:170-179`). `MapTiler.sync()` (`src/wiki/maps/tiles.ts:133-160`) runs `imagesInUse()` — a `UNION` including `json_each` over **every** map's painted state (`tiles.ts:96-112`) — then a `map_tiles` lookup and an `existsSync` per image in use, then `collect()` scans all of `map_tiles`. The cutting itself is properly off the event loop (sharp/libuv, one image at a time); it is the per-write bookkeeping scan that is whole-maps work. Trivial while maps number in the teens; it grows with maps and painted images, and it is paid by prose edits that cannot possibly concern a map. _Direction:_ only sync tiles when the change scope touches a map or an image entity (the change event already carries a scope).

## (b) Recomputation on read

The historical offender here is fixed: the dashboard Overview (`src/admin/routes/overview.ts:42-130`) reads stored counters, takes only the parts asked for, and its comment records the lesson ("do not run health checks or materialise the last sweep on each edit"). Enrichment counts come from the stored `enrichment_due` table (`src/wiki/enrichment.ts:90-104`), not from recomputation. The render cache (`src/wiki/render.ts`) caches per-document HTML with an LRU bound. The remaining recomputation-on-read items are findings 3 and 5 above, and:

### 8. The render cache's bound is generous — Low, confirmed

`CACHE_CHARS = 48_000_000` (`src/wiki/render.ts:28-36`), with the file's own note that the world's whole prose is about 12 million characters. The cache can therefore hold roughly four copies of the world's prose as HTML; at two bytes per character in the JS heap that is of the order of 100 MB resident when full. Not a leak — it is bounded and LRU — but the bound is set well past the working set it can ever usefully hold. _Direction:_ size it nearer the prose it caches (or make it a setting).

## (c) Write amplification

### 4. The side-effects journal stores full before/after snapshots for every statement — Medium, confirmed

`SideEffects.apply()` (`src/wiki/side-effects.ts:100-160`) runs, for every journalled statement in a revision: a before-image `SELECT`, the statement, an after-image `SELECT`, a deep-equality comparison, and then stores `JSON.stringify` of the change **including the guard with both full row sets** in `side_effects`. For set-valued records (points with their items, questions with withdrawals) the guard query selects the whole record both times (`side-effects.ts:15-55`). Consequences: each applied statement costs at least three extra queries plus serialisation, inside the apply transaction; and `side_effects` grows in proportion to statements × record sizes, forever — the wiki database has no equivalent of ADR 0112's prune for this table that I could find. `revert()` additionally `JSON.parse`s every stored statement of the target revision (`side-effects.ts:165-180`), which is bounded by the revision's own size and acceptable.

_When it bites:_ every revision apply pays it; the growth bites over months of enrichment traffic. _Direction:_ store the guard rows only where the overlap check needs them (or store hashes plus the rows for the few record kinds that need full images), and give `side_effects` a retention story alongside the bridge database's prune. _Measurement:_ `db:sizes` on the wiki database for `side_effects` share; statements-per-apply count for a typical enrichment revision.

### Finding-reconciliation fan-out per apply — noted, bounded

A revision's checks reconcile findings through `Findings.reconcile` (`src/wiki/checks/findings.ts:104-200`) several times per apply (main kinds, maps, name parts, sequence, same-event). Each reconcile is per-key indexed lookups (`findings_open_key` partial unique index, migration 0008) plus a scope sweep over the items examined — proportional to what the revision touched, not to the wiki. This is the right shape; it is listed here only because the number of separate reconciles per apply (up to five) multiplies the constant. No action suggested without measurement.

## (d) Synchronous CPU work on the main thread

### 2. All live checks run as one synchronous stretch inside the apply transaction — High, suspicion as to magnitude

`Revisions.apply()` runs the entire check battery synchronously, in the apply transaction, before returning: the names gate (`namesPhase`), integrity, lifespan, deductions, prose, canon documents, unlinked names, mention syntax, overlaps, map features, name parts, sequence and same-event reconciliation (`src/wiki/revisions.ts:1486`, `1680-1900`). None of it can yield — it is inside a transaction on the single better-sqlite3 connection — so one revision's apply is one event-loop block whose length is the sum of all checks over everything the revision touched, plus finding 1's whole-wiki vocabulary build, plus the housekeeping re-read that `JSON.parse`s the before/after of **every** change in the revision (`revisions.ts:1466-1482`), plus `store.settle()`'s anchored-date walk (bounded by the touched set, with a loop guard at 50, `src/wiki/store.ts:1439-1477` — good).

For a small agent edit this is plausibly a few tens of milliseconds. For a bulk revision — a merge, a large prose rewrite, an import — the block grows with the changed content and with the number of FTS lookups the names gate and prose check perform per name (each `NameDictionary.lookup` is up to four `MATCH` queries, `names.ts:494-510`; results are cached per revision, which bounds repeats). ADR 0096's production log (blocks of 2.1-2.2 s, lags to 14.8 s, from a sibling whole-wiki pass) is the evidence of what this codebase's synchronous stretches do to a single-loop server when they grow.

_Measurement that settles it:_ the watchdog already records event-loop lag with activity labels — correlate lag warnings with revision applies during an enrichment burst, and time applies for revisions of 1, 10 and 100 changed blocks. _Direction if it bites:_ the vocabulary fix (finding 1) removes the largest wiki-scaling term; beyond that, the checks that only _find_ (as opposed to the names gate and integrity, which _refuse_) could run as a sliced background pass over the applied revision, as the sweep checks already do elsewhere.

### Prose tokenisation — noted, bounded

`checkProse` tokenises every changed block sentence by sentence with Unicode regexes (`src/wiki/checks/live.ts:802-886`) and resolves names through the dictionary per sentence. It is proportional to changed prose, which is the correct scaling; it is mentioned only as a component of finding 2's total.

## (e) Database usage

Mostly strong: 172 indexes in the wiki migrations, partial indexes matched to query shapes (`facts_subject`, `facts_when`, `findings_open_key`, `enrichment_queue`, `revisions_by_person`), statement caching (`src/wiki/store.ts:1607-1625`, added after uncached prepares were measured at 620 MB resident), WAL with `synchronous = NORMAL`, a 64 MB page cache and `temp_store = MEMORY` on the wiki connection (`src/wiki/db.ts:85-86`), scheduled `PRAGMA optimize`, and incremental auto-vacuum for new databases (`src/db/open.ts`).

Two notes:

- **No transaction is held over a LegendKeeper call in the wiki path** — the wiki is local now; the governor's queue (below) is the only place network waits exist, and it does not hold the wiki connection while waiting. Confirmed by the apply flow's structure.
- ### 9. The prepared-statement cache is an unbounded Map — Low, suspicion
  `cacheStatements` (`src/wiki/store.ts:1616-1625`) keeps every distinct SQL string's statement forever. The SQL in the codebase is almost all fixed text, so the set is effectively finite; the exceptions are the dynamically built `IN (?, ?, …)` lists (e.g. `src/wiki/sweep.ts:394-396`, `src/wiki/service.ts` shortDescriptions chunked at 500), whose placeholder counts vary with input size and each mint a new cached statement. _Measurement:_ log `cache.size` after a long run; if it grows with workload variety rather than code paths, bound or bypass the cache for generated SQL.

## (f) The LegendKeeper governor path

Largely legacy since ADR 0145: in primary mode the wiki is local and the governor serves only the remaining LegendKeeper-era surface. What remains is well built — sliding-window counters in memory, header correction, priority queues with reserve floors, debounced counter persistence (`src/lk/governor/governor.ts:1471`: a save already pending is not re-armed), retries owned in one place per PLAN §5.3. No per-request whole-wiki work was found in this path. One standing cost from the plan era: reads of every document (PLAN §1.2's table) remain expensive in _budget_ terms whenever a legacy pass runs, but that is the API's pricing, not the code's waste. No findings.

## (g) Memory

- The render cache: finding 8.
- `JournalCache` (`src/wiki/enrichment-changes.ts:229-254`) is explicitly bounded (clears past 65,536 seen revisions / 100,000 own entries, with a comment naming the hub-page case) — good.
- `NameDictionary` caches live for one revision's checks only (`names.ts:452-458`) — good.
- The timeline scale cache clears itself past 8 entries (`timeline.ts:1548`) — good.
- No unbounded in-memory cache was found in the wiki service; caches are per-revision, per-wiki-and-stamped, or explicitly bounded. The due index's `urgent` map (`enrichment-due.ts:237-250`) holds promises only until their page is refreshed.

## (h) Start-up cost

### 6. Startup passes run synchronously when a wiki attaches — Low, confirmed

`attach()` runs `startupPasses()` synchronously (`src/wiki/runtime.ts:136`): the once-only upgrades not yet recorded (`src/wiki/upgrades.ts` — over forty of them, several of which are whole-wiki rechecks when they first run, e.g. `w4h-checks-recheck` at `upgrades.ts:913`, `w7a4-canon-checks` at `1084`, `w7a5-dates-recheck` at `1204`), then the held-names recheck that runs at **every** start (`src/wiki/startup.ts:30-44`), then the once-only map findings pass (`runtime.ts:158-166`). In steady state this is cheap — upgrades are recorded once each — but a deploy that ships a new whole-wiki upgrade pays for the whole pass inside the start, before the bridge serves; that is precisely the deploy downtime ADR 0137 set out to shorten, and it grows with the wiki. The enrichment due rebuild, by contrast, is correctly asynchronous and sliced (`runtime.ts:167-169`, `enrichment-due.ts` `DueIndex.rebuild`). _Direction:_ run first-run upgrades as a sliced background pass after the server is up, as the due rebuild already does, keeping only schema migrations blocking.

### 10. Off-site verify re-hashes every stored object — Low, by design

The off-site runner is a **separate process** (`lk-bridge-offsite.service`, `src/offsite/runner.ts`), so none of its cost touches the bridge's event loop. Its verify step re-hashes every object and checks every manifest's pieces (`runner.ts:1053-1054`, `1451`), which is real I/O that grows with the archive; it runs on a quarter-hour schedule by slot, not per request. Listed for completeness; the design choice (verify everything, in another process) is defensible, and sampling already exists as an option in the code (`runner.ts:1336`).

---

## What is already done well

- **Enrichment due state (ADR 0160)** is the model the other findings point at: due reasons are computed by one calculator, in a **worker thread** on a second connection (`src/wiki/enrichment-due.ts:513-563`), in 20 ms slices with adaptive batch width (1-128, halving after an expensive read), stored in `enrichment_due`, and invalidated per revision through `enrichment_pending`/`enrichment_dirty` rather than recomputed per request.
- **Sliced passes and the watchdog** (`src/observability/slices.ts`, ADR 0096): whole-wiki passes are written as generators that yield every 20 ms, and the watchdog names the activity when the loop lags.
- **The Overview** reads stored counters and only the parts requested (`src/admin/routes/overview.ts`).
- **The name dictionary is FTS-backed and never loaded whole** (`names.ts:452`: "looked up through the facts' full-text index (never loaded whole)"), with per-revision caching.
- **Date settling** is bounded by the touched set with an explicit loop guard (`store.ts:1439-1477`).
- **Images**: sharp conversions have per-conversion timeouts and a concurrency cap (`src/images/convert.ts:12-13`), `sharp.cache(false)`, and map tiling runs on libuv's pool, one image at a time (`tiles.ts:14-17`).
- **Background work** goes through one runner that debounces, coalesces and stops cleanly (`src/background.ts`).
- **Database hygiene**: the prune and vacuum machinery of ADR 0112, `PRAGMA optimize` on a schedule, and statement caching after a measured 620 MB incident (`store.ts:1607-1611`).

## Suggested order of attack (if any is taken)

1. Cache the identity vocabulary behind an input stamp (finding 1) — removes a whole-wiki cost from the hottest write path.
2. Measure apply latency against revision size (finding 2) — settles whether the check battery needs slicing or splitting.
3. Give the sweep queue a maintained ranking (finding 3) and the timeline scale a write-maintained maximum (finding 5) — both are the same "store it, don't re-derive it" move ADR 0160 already proved.
4. Decide a retention story for `side_effects` (finding 4) before its growth makes the decision urgent.
