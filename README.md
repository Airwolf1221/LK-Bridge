# LK-Bridge

Arkona's own wiki: the store of the world's canon, with a dashboard for the owner and MCP tools for agents (Claude,
Claude Code and ChatGPT) behind OAuth 2.1. LegendKeeper is read-only to it, apart from temporary hidden draft pages.

Start with [`docs/now.md`](docs/now.md) and [`CLAUDE.md`](CLAUDE.md). Decisions are recorded in [`docs/adr`](docs/adr);
[`docs/PLAN.md`](docs/PLAN.md) is the first bridge's plan, kept as history.

## Development

Requires Node 24.

```bash
npm ci
npm run ci          # typecheck, lint, format, registry + drift checks, tests, browser tests (needs Chromium: see below)
npm run check:quick  # while working: typecheck, lint and format of changed files, the changed and related tests (never the whole suite)
npm run ci:wait      # after pushing: wait for CI's full run on HEAD and print each job; see docs/runbook-deploy.md#tests-and-ci-ci1
npm run gen:registry  # regenerate the operation registry after changing the vendored spec
npm run test:sandbox  # opt-in; empty since W7a.2 until W6's sync tests (see test/sandbox/README.md)
npm run build && npm run setup:owner   # owner password hash (and optional TOTP) for the env file
npm start             # runs dist/server.js; needs the variables in .env.example
```

The owner dashboard (`/ui`), its admin API and live stream are described in [`docs/dashboard.md`](docs/dashboard.md). `npm run build` builds the UI as well; `npm run test:e2e` runs the dashboard's browser tests, which `npm run ci` runs last (they need Chromium: `npx playwright install chromium` once, or `CHROMIUM_PATH=/path/to/chrome`; see [the runbook](docs/runbook-deploy.md#browser-tests)).

Connecting Claude, the OAuth endpoints and personal access tokens are described in [`docs/auth.md`](docs/auth.md).

The tools: [`docs/tools.md`](docs/tools.md). LegendKeeper projects, their keys and the kept snapshot:
[`docs/legendkeeper.md`](docs/legendkeeper.md).

Never commit secrets. Copy `.env.example` for local values; `.env` is git-ignored.

### Parallel sessions

Several sessions often build at once, each on its own branch. Numbers that must be unique are taken **when you merge,
not when you start**: a PLAN amendment, an ADR, an ADR's amendment and a migration (`src/db/migrations` or
`src/wiki/migrations`). Twice two sessions picked the same PLAN or ADR amendment number because each counted from the `main` it started
from. Before you merge, merge `main` in again and take the next free number then. Renumber your own additions (and
every reference to them) if another branch merged first.

### Timing tests

A test that compares durations or watches the event loop must hold on a loaded machine (the full suite runs four files
at once) without loosening its limit:

- Files that measure time run in the `timing` project (`vitest.config.ts`): one file at a time, after the others.
- A rule about how much one thing adds to another (F6c's and F6d's 10%) compares the main thread's CPU time, not wall
  time, pair by pair over interleaved runs, and takes more pairs while the result is within two standard errors of the
  limit. The limit itself never moves.
- A test waits for the state it needs (an archive marked done, a poll armed, a thread started), never for a fixed time
  and then checks.
- R4 B18 measured the flaky ones 20 times each, before and after, under three busy CPUs: the pull request has the rates.
