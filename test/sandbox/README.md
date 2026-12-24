# Sandbox tests

Retired in W7a.2 ([ADR 0145](../../docs/adr/0145-w7a-retiring-the-legendkeeper-era-code.md)).

This folder held the opt-in checks against a real LegendKeeper **sandbox** project: the page, image, map, board,
timeline and template round trips, the assumptions the v2 and v3 plans rested on, and the block-id sweep's check. They
exercised the LegendKeeper-era tools and engine, which W7a.2 withdrew: the wiki has been primary since 14 December 2026
and LegendKeeper is frozen. The mocked twins in `test/sandbox-mock` went with them.

What stays, for W6 (the tie to LegendKeeper, which syncs the wiki back to it):

- `npm run test:sandbox` and `vitest.sandbox.config.ts` (still `test/sandbox/**/*.test.ts`, one file at a time, never
  in public CI). Until W6 adds its sync tests, a run finds no tests and passes (`--passWithNoTests`).
- `deploy/sandbox-test.sh`, the wrapper that runs it as the service user with the env file's path.
- The rule that the target project is marked as a sandbox in the bridge's database
  (`npm run projects -- sandbox <name> on`; [docs/legendkeeper.md](../../docs/legendkeeper.md)), never Baisheng or Arkona.

The old README, with every check's history and the owner's runs, is in git history: see this file before W7a.2.
