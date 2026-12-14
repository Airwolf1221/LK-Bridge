# ADR 0117 — CI1: checks run on GitHub, not in the session

**Status** Proposed, 14 December 2026. Changes the testing rule of `CLAUDE.md` (PLAN §12: "Tests: unit + contract (mock LK)
must pass before finishing") and corrects the comment in `.github/workflows/ci.yml` that said every session runs the full
CI locally. The workflow's triggers and shards are unchanged ([ADR 0104](0104-the-bridge-becomes-the-wiki.md), part 4).

## Context

`test/ci-timings.json` holds about 92 minutes of recorded test time (888 files). CI's nine balanced shards finish in
about 8 minutes. A session's 4-core container needed 30 to 60 minutes to run the suite one file after another, sometimes
twice (once after a fix), and then CI ran everything again on the pull request. The session's own run added nothing CI
did not do better, and it held the session (and its context) for an hour.

The repository is public (PLAN §9.1). Standard GitHub-hosted runners (`ubuntu-latest`) are free for public repositories, so
the Actions-minutes cap behind the workflow's 17 November 2026 note does not bind this CI.

## Decisions

1. **A session never runs the whole suite.** Not `npm test`, not `npm run ci`, not `vitest run` without a file list. The
   suite runs on GitHub, on the pull request.
2. **`npm run check:quick` while working** (`scripts/check-quick.ts`):
   - `npm run typecheck`, whole project: one type-checker program, about a minute.
   - eslint and `prettier --check` on the files changed against `origin/main` (from the merge base: committed, staged,
     unstaged and new files).
   - The test files changed or added, plus the tests that depend on a changed file (`vitest related --run`). The related
     set is worked out first (`vitest list --changed <merge base>`: the module graph `related` uses). When its recorded
     time in `test/ci-timings.json` is over five minutes (`RELATED_LIMIT_SECONDS`, 300; a file not recorded yet counts as
     the median), only the changed test files run and the summary says CI covers the rest. A set that cannot be worked
     out is treated the same way.
   - It prints what ran, each step's time, and what was left to CI (the other suite files with their recorded time, the
     browser tests, the wiki performance budgets, the registry and drift checks, shellcheck and the build). Exit 1 when a
     step failed.
3. **`npm run ci:wait [sha]` for the full run** (`scripts/ci-wait.ts`; default sha: `HEAD`): polls the commit's check runs
   by REST (`gh api repos/{o}/{r}/commits/{sha}/check-runs`; no GraphQL, which sessions do not have) once a minute and
   quietly, until the job `check` completes. It prints one line per job and the workflow run's address; for each job that
   did not succeed it prints the job's name and the last 60 lines of its log (`actions/jobs/{id}/logs`), without
   timestamps or colour. Exit 0 when `check` succeeded, 1 otherwise, including after 45 minutes with no result (it says so,
   and which jobs were still running). Five polls in a row failing stops it with the last error. `--interval` and
   `--timeout` exist for tests and odd days. A commit that has no check runs after five minutes gets one note: it may not
   be pushed, or may be a docs-only change (the workflow ignores those).
4. **The session's loop** (`CLAUDE.md`): `check:quick` while working; push and open the pull request to `main` **as a
   draft**; `ci:wait` in the background; on a failure rerun only the failing files (`npx vitest run <files>`), fix and push;
   finish when `check` is green, mark the pull request ready for review and link the run in the report.
5. **`npm run ci` stays** for a person who wants everything on their own machine (it is also what the workflow runs, split
   across jobs). `AGENTS.md` only says "Follow CLAUDE.md" and carries no tests rule, so it is unchanged.
6. **Why it costs nothing, and when that stops.** Public repository, standard hosted runners. If the repository is made
   private (PLAN §13 item 2), the minutes are metered again and this decision is to be revisited; the workflow's comment
   says so.

## Consequences

- A session's testing time falls from 30 to 60 minutes (sometimes twice) to a minute or two for `check:quick`, plus the
  wait for CI's roughly 8 to 10 minutes, during which the session can do nothing else or end its turn.
- A change that breaks a test far from the changed files is found by CI, not locally. That was true before for anything
  the session's own run missed; it is now the only place, and the draft pull request is the place to see it.
- A change to the workflow, scripts or `.github/**` counts as image code for `scripts/ci-image-changes.ts`, so such a pull
  request also runs `perf-images`. That is the existing rule, not new.
- A docs-only pull request starts no run (workflow `paths-ignore`), so there is nothing to wait for.
- The related set is read from the module graph, so a test that reaches the changed code only through a file read (a SQL
  migration, a fixture read with `fs`) is not found. CI finds it.

## Tests

`test/unit/check-quick.test.ts` (the classification, the recorded-time sum, the 5-minute rule and its edges, the left-over
count) and `test/unit/ci-wait.test.ts` (the verdict from fixture check runs, the report lines, the log tail, the polling
loop on a fake clock: green after three polls, red, the 45-minute timeout, the no-runs note, a flaky poll and a dead one).
Neither calls GitHub or runs a suite.
