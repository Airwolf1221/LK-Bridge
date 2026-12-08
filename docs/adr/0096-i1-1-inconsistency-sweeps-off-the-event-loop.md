# ADR 0096 — I1.1: inconsistency sweeps off the event loop

**Status** Proposed, 8 December 2026. Amends [ADR 0094](0094-i1-inconsistencies.md) (I1, Part 2: the sweeps).

## Context

The production log of 8 December, 01:35–01:38, during the nightly sweep:

- `inconsistency_sweep_queue` took 35 s, and the watchdog reported repeated blocks of 2.1–2.2 s (one per subject) and
  lags up to 10.5 s;
- each `inconsistency_subject_context` took 6–43 s; the agent ran up to eight at once; lags reached 14.8 s, and a
  dashboard `GET /ui` waited 15.6 s. The nightly `maintenance:link-sweep` ran at the same time.

The causes, in `src/inconsistencies/service.ts`:

1. `queue()` and `context()` each rebuilt the consistency world (a scan of every character) on every call.
2. `subjectPassages()` gathered one subject's passages (the full-text query, each page's units, every sentence split,
   hashed and searched for the subject's names) in **one synchronous stretch**: the queue gave the loop a turn only
   between subjects, and the context never did.
3. Offset paging of the context recomputed the whole passage list on every page (1,520 passages read 500 at a time:
   four full recomputations).
4. Parallel calls stacked their stretches.

Profiling showed where a subject's time went: folding every sentence character by character (`normalize('NFKD')` per
character), compiling each name's pattern again for every sentence, and splitting and hashing the same pages again for
every subject that names them.

## Decisions

1. **The same answers.** The queue, the context, the digests and the retired-description findings are exactly what
   they were for the same data: the digest is computed as before, so every `inconsistency_mark_checked` record stays
   valid. A test holds the hashes the code before this change gave on a synthetic world of 300 subjects
   (`test/inconsistencies/sweep-scale.test.ts`).
2. **A generation per project.** The consistency world, the subjects and the scope are kept while nothing they depend
   on changes. `Consistency.worldStamp(projectId)` brings the full-text index up to date (as `world()` does) and stamps
   what the world is built from: the index's base and newest snapshots and its update time, the approved rules, the
   project's settings, the repository tree's version (moved by every node's change, triggers of migration 4510), the
   type registry, and the chronology's settings and calendar. The generation's key adds the active declarations (all
   their fields) and the pages in scope (the narrative-blind overlay). Any change to one of these builds the world
   again, once; without a stamp (no snapshot yet, no approved rules) the world is built per call, as before.
3. **A fingerprint per subject.** A subject's passages depend only on its names and keys, its authority pages, and the
   pages that may hold it (the full-text index's answer for its names) with each page's scope (why it is left out),
   whether it is the subject's own, its name, its lifecycle and its content (the overlay's hashes of its pieces and its
   rows in the full-text index); and on the computation's version, the index's build and the pre-rewrite rule. Their
   hash is the subject's **fingerprint**: equal fingerprints, equal passages. So a change elsewhere in the world (a new
   generation) recomputes only the subjects a changed page may hold: in the synthetic world one page's change works out
   30 of 301 subjects again.
4. **A bounded cache.** The subjects' passages (by fingerprint and scope, the sorted list for paging kept with them)
   and each page's passages (its sentences split and hashed once, by its content, shared by every subject it names) are
   kept in one least-recently-used cache weighed in passages. Its bound is the new setting
   `INCONSISTENCY_CACHE_MAX_PASSAGES` (default 50,000, about 25 MB; 0 keeps nothing; read on each use). Paging, the
   queue, `inconsistency_report` and `inconsistency_mark_checked` all read it.
5. **Stored digests, precomputed in the background.** Each subject's digest is stored (migration 5720,
   `inconsistency_subject_digests`) with its generation and fingerprint. After the full-text index is built or brought
   up to date (`AppraisalIndex.onUpdated`, new) and after a declaration changes, the runtime's background runner
   (debounced 5 s, one run at a time per project, stopped with the bridge) works out every subject's digest, a subject
   at a time, sliced. The queue then compares stored digests with the checks: a row of the current generation is the
   answer; a row of another generation is the answer while its fingerprint is unchanged; anything else is worked out
   there and then (sliced) and stored. A restart keeps the stored digests. Never for a sandbox project (ADR 0095).
6. **Sliced properly.** The passages, the fingerprints and the full-text lookups are steps (generators) run by
   `runSliced`: a page at a time and, within a long page, every 32 passages; the retired-description audit gives the
   loop a turn inside a page too. A turn never falls inside a transaction or an open statement iterator: every query
   reads its rows whole (`all`/`get`) before the next step. Measured on the synthetic world, no stretch exceeds about
   30 ms (SLICE_MS is 20 ms; the watchdog warns at 2 s).
7. **One computation per project at a time.** A small per-project lock (`ProjectLock`) runs the queue, the context, a
   report's check, `mark_checked`, the retired-description audit and each subject of the precompute in turn, with a turn
   of the event loop before each. Parallel tool calls wait rather than stack, and the cache gives a second caller of the
   same subject its answer for free. The precompute takes the lock one subject at a time, so a tool call waits for one
   subject at most.
8. **Quicker by the same rules** (`src/inconsistencies/retired.ts`): a term's pattern is compiled once; plain-ASCII
   text folds to itself (each other character's folding is kept); and a sentence holding none of the names' first words
   (folded, lower case) is passed over before the patterns run. That test never says no where a pattern would match: a
   plain-ASCII word matches, case ignored, only characters that fold to ASCII, and the text is folded first. Where a
   first word is not plain ASCII, the patterns always run. A full name-to-sentences index built once per snapshot was
   considered: with these, the remaining cost of a cold queue is the full-text lookups and the patterns over sentences
   that hold a first word, and the index would cost more memory than it saves time.

## Measurements

The synthetic world of `test/inconsistencies/scale-world.ts` (300 characters and a retired-description subject; the
hero named in 1,834 passages over 1,200 lore pages), `npx tsx scripts/measure-inconsistencies.ts`, the same machine:

| Measure                                      | Before (time / longest stretch) | After (time / longest stretch) |
| -------------------------------------------- | ------------------------------- | ------------------------------ |
| Queue, whole, cold (7 calls)                 | 14.8 s / 581 ms                 | 2.6 s / 29 ms                  |
| Queue, whole, again                          | 12.7 s / 386 ms                 | 8 ms / 1 ms                    |
| Context of the hero, paged (4 pages), cold   | 1.5 s / 491 ms                  | 218 ms / 28 ms                 |
| Context of the hero, paged, after the queue  | 1.4 s / 369 ms                  | 22 ms / 19 ms                  |
| Eight parallel contexts, cold                | 922 ms / 920 ms                 | 197 ms / 29 ms                 |
| Retired-description audit                    | 1.1 s / 34 ms                   | 493 ms / 27 ms                 |
| Background precompute, cold (301 subjects)   | —                               | 1.2 s / 22 ms                  |
| Queue, whole, after the precompute           | —                               | 4 ms / 1 ms                    |
| Precompute after one page changed            | —                               | 653 ms / 22 ms (30 worked out) |
| Consistency worlds built (queue and context) | 19                              | 1                              |

Decision 8's page cache and first-word test took the cold precompute from 6.3 s to 1.2 s. Production's pages are
longer than the synthetic world's (2.1 s a subject before, against about 50 ms here), so its times are longer in
proportion; the stretches are bounded by the slicing, not by the pages.

## Consequences

- An agent's sweep reads stored digests: the first queue after the nightly snapshot finds them worked out already.
- Parallel `inconsistency_subject_context` calls are answered one after another; their total time is no worse than
  before (they shared one thread then too), and nothing else waits behind them.
- The bridge keeps one consistency world per project in memory while it is current, and the cache up to its bound.
- A change to how passages are made (`passagesOf`, `passageSentences`, `findTerms`) must bump `PASSAGES_VERSION` in
  `src/inconsistencies/service.ts`, so stored digests and fingerprints are not trusted across it.
