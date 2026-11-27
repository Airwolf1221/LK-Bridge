# LK-Bridge

A LegendKeeper v3 API bridge for Claude: a rate governor, a resumable job engine with concurrent writers, an MCP surface behind OAuth 2.1, and a dashboard.

Start with [`docs/PLAN.md`](docs/PLAN.md) and [`CLAUDE.md`](CLAUDE.md). Decisions are recorded in [`docs/adr`](docs/adr).

## Development

Requires Node 24.

```bash
npm ci
npm run ci          # typecheck, lint, format, registry + drift checks, tests, browser tests (needs Chromium: see below)
npm run gen:registry  # regenerate the operation registry after changing the vendored spec
npm run test:sandbox  # opt-in; needs a sandbox LegendKeeper project (see test/sandbox/README.md)
npm run build && npm run setup:owner   # owner password hash (and optional TOTP) for the env file
npm start             # runs dist/server.js; needs the variables in .env.example
```

The owner dashboard (`/ui`), its admin API and live stream are described in [`docs/dashboard.md`](docs/dashboard.md). `npm run build` builds the UI as well; `npm run test:e2e` runs the dashboard's browser tests, which `npm run ci` runs last (they need Chromium: `npx playwright install chromium` once, or `CHROMIUM_PATH=/path/to/chrome`; see [the runbook](docs/runbook-deploy.md#browser-tests)).

Connecting Claude, the OAuth endpoints and personal access tokens are described in [`docs/auth.md`](docs/auth.md).

Several LegendKeeper projects in one bridge: [`docs/projects.md`](docs/projects.md). The repository tree (each project's
AI REPOSITORY, kept current by the bridge): [`docs/tree.md`](docs/tree.md). The asset tree (each project's asset
library, and where a character's images go): [`docs/assets.md`](docs/assets.md). Setting packs (a setting's rules as
data, and the Arkona character tool): [`docs/packs.md`](docs/packs.md).

Never commit secrets. Copy `.env.example` for local values; `.env` is git-ignored.

### Parallel sessions

Several sessions often build at once, each on its own branch. Numbers that must be unique are taken **when you merge,
not when you start**: a PLAN amendment, an ADR, an ADR's amendment, a migration (`src/db/migrations`) and a pack seed's
date. Twice two sessions picked the same PLAN or ADR amendment number because each counted from the `main` it started
from. Before you merge, merge `main` in again and take the next free number then. Renumber your own additions (and
every reference to them) if another branch merged first. A seed is named by the rule in
[`docs/packs.md`](docs/packs.md) ("Naming a new seed").
