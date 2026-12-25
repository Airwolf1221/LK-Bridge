# ADR 0172 — #389: the wiki's write-ahead log is checkpointed off the event loop

**Accepted, from the owner's brief #389 (25 December 2026):** find what blocks the event loop for over 100 ms during
the enrichment drain and fix it, with the 100 ms budget and the retry setting left as they are. No migration, no
start-up pass, no new setting.

## Context

`test/wiki/perf/due.perf.ts` failed six times on six branches that don't touch the drain or the dashboards (131, 257,
341, 414, 163 and 167 ms against a 100 ms budget for the longest event-loop gap). The failed runs' own measurements put
the synchronous apply at 42 to 51 ms, so the apply wasn't it.

Profiling the test locally (every statement and transaction over 8 ms, every gap over 15 ms, every GC pause, timed)
with a second process writing to the same disk and syncing it reproduced the failure: a gap of 111.6 ms, of which one
`COMMIT` took 108.4 ms. That `COMMIT` was SQLite's **automatic checkpoint**: the wiki's connection runs with SQLite's
default `wal_autocheckpoint` of 1,000 pages, so the commit that takes the log past that copies the log into the database
file and syncs both, on the connection that committed, which is the event loop. The drain commits often (each slice of
the due index, and each `INSERT` that marks pages), so it is the one that pays. With the automatic checkpoint off and
nothing else changed, the same load left no slow commit and no gap over 65 ms. The same commit holds every request,
MCP call and dashboard stream on the server, not just the test.

## Decisions

1. **A wiki opened from a file turns off its connection's automatic checkpoint** (`wal_autocheckpoint = 0`), in
   `WikiService.open` (`src/wiki/checkpointer.ts`). An in-memory or read-only wiki is left alone.
2. **A worker thread with its own connection checkpoints instead**, passively (`wal_checkpoint(PASSIVE)`), which never
   blocks the writer. The log file is looked at every second, asynchronously; the worker starts only once the log
   reaches 4 MiB (about where SQLite's own checkpoint would have run), so a short-lived wiki (most tests) starts none.
   Once it has started, it checkpoints whenever the log has changed since the last look. The worker is given as source
   (`eval`), so it needs no build step and no TypeScript loader.
3. **If the worker can't start, fails or stops, the connection's automatic checkpoint is turned back on** (1,000
   pages), so the log can never grow without a checkpoint.
4. **Closing the wiki ends the monitor and tells the worker to close its connection.** Whichever connection closes
   last runs SQLite's final checkpoint and removes the log, as before.

## Consequences

- Under the same disk load, the test's longest gap went from 65 to 111 ms (four runs: 78, 95, 65 and 111 ms) to 51 to
  62 ms (five runs), the remaining gap being the 200-page revision's synchronous apply. That apply is one transaction by
  design (ADR 0113) and stays well inside the budget on CI (42 to 51 ms).
- The log can now grow for up to about a second past 4 MiB before it is checkpointed, and a little further while a
  long reader holds it, as before.
- `npm run ci:history` now reads a failed performance budget: the perf job's tests are `*.perf.ts`, which its
  `.test.`/`.spec.` pattern never matched (the colour codes, suspected in the issue, were already removed).
- The bridge's own database (`bridge.db`) keeps SQLite's automatic checkpoint; it writes far less.
