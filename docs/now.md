# What the bridge is now

Read this first. [PLAN.md](PLAN.md) and most of its amendments describe the first bridge, a LegendKeeper API bridge
with a job engine; that bridge has gone. The plan for the wiki is [PLAN-v4.md](PLAN-v4.md), specified by the design
record, [design/W-wiki.md](design/W-wiki.md). Pages describing withdrawn features are in [archive/](archive/).

## The wiki holds the canon

LK-Bridge is Arkona's own wiki. Since 14 December 2026 it is primary
([ADR 0121](adr/0121-w4b2-primary-and-nightly-sweeps.md)): entities, their facts and names over time, documents, images,
timelines, maps, stories and chapters live in `wiki.db`, and every change is a **revision** that the owner sees on the
Review page and can revert ([ADR 0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md)). Live checks raise
findings, the wiki asks the owner questions, and the owner's answers become rulings
([ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md)).

## LegendKeeper is frozen

Nothing writes to the owner's LegendKeeper pages. W7a removed the LegendKeeper-era code: the job engine, proposals,
snapshots, the trees, audits, setting packs and 120 tools
([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)). Two temporary exceptions remain until the
LegendKeeper tie (W6) decides what stays: `lk_read` reads the owner's project, read-only
([ADR 0166](adr/0166-w6-0-reading-legendkeeper-again.md), W6.0), and `lk_draft` builds hidden draft pages of its own,
with sample text only ([ADR 0167](adr/0167-w6-0b-draft-pages-in-legendkeeper.md), W6.0b). Projects, keys and the
kept last snapshot: [legendkeeper.md](legendkeeper.md).

## The dashboard

The owner's dashboard at `/ui` ([dashboard.md](dashboard.md); parts of that page still describe removed pages):

- **Overview**, **Read the wiki** (the reader, with its Gallery and timelines), **Review** (every revision, with
  Revert), **Workstreams**, **Enrichment**, **Wiki Questions** and **Feedback** (agents' reports on the tools), at the
  top of the sidebar;
- Account and Clients & Access (connections, profiles and scopes: [policy.md](policy.md), [auth.md](auth.md));
- Off-site copy (backups to Google Drive), Request Budgets, Audit log, Tool calls, Maintenance Jobs, Projects and
  Settings (every setting, from `src/config/registry.ts`).

## The tools agents use

Agents connect over MCP behind OAuth or a personal access token ([auth.md](auth.md)). They are shown 43 tools: the
wiki's 38 (`wiki_guide` first, then `wiki_search`, `wiki_entity`, `wiki_read`, `wiki_edit`, `wiki_set_facts`,
`wiki_create`, `wiki_revision` and the rest) and five of the bridge's own. A profile named in `LK_READ_PROFILES` is
also shown `lk_read` (44), and a write connection on a profile named in `LK_DRAFT_PROFILES` `lk_draft` too (45). The
reference is [tools.md](tools.md). A connection's scope (`read`, `propose` or `write`) decides whether it may write;
there are no proposals any more.

## Where the code lives

| Area                                        | Code                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| The wiki: store, revisions, reader, Review  | `src/wiki/` (checks in `checks/`, images in `images/`, maps in `maps/`)   |
| The wiki's migrations                       | `src/wiki/migrations/`                                                    |
| The MCP tools                               | `src/mcp/tools/` (`wiki*.ts`, `bridge.ts`, `calendar-date.ts`, `lk-*.ts`) |
| The calendar and date engine                | `src/calendar/`                                                           |
| The dashboard and its admin API             | `ui/src/` and `src/admin/`                                                |
| Sign-in, OAuth, tokens; profiles and scopes | `src/auth/`; `src/policy/`                                                |
| The bridge's database and its migrations    | `src/db/` (`bridge.db`; `src/db/migrations/`)                             |
| LegendKeeper: client, governor, projects    | `src/lk/` (always through `src/lk/governor`), `src/projects/`             |
| Secrets, settings                           | `src/secrets/`, `src/config/`                                             |
| Backups and the off-site copy               | `src/offsite/`, `deploy/backup.sh`, `deploy/offsite.sh`                   |
| Scheduled jobs; the tool-call log           | `src/maintenance/`; `src/toolcalls/`                                      |
| Deploying                                   | `deploy/` ([runbook-deploy.md](runbook-deploy.md))                        |

## The decisions that shaped it

- [0104](adr/0104-the-bridge-becomes-the-wiki.md): the bridge becomes the wiki.
- [0105](adr/0105-w2a-structural-import-and-read-tools.md) and
  [0108](adr/0108-w2b-images-backups-and-import-refinements.md) (W2): the import and the read tools.
- [0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md) and
  [0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md) (W3): writes through revisions; live checks,
  names and questions.
- [0120](adr/0120-w4b1-fiction-in-the-wiki.md) and [0121](adr/0121-w4b2-primary-and-nightly-sweeps.md) (W4b): fiction
  in the wiki; the wiki primary and the nightly sweeps. [0135](adr/0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)
  (W4f): the dashboard tidied for primary.
- [0133](adr/0133-w5a1-images-in-the-model-and-identifying-art.md), [0140](adr/0140-w5b1-timelines.md) and
  [0142](adr/0142-w5c1-maps.md) (W5): images, timelines and maps.
- [0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md) (W7a): the LegendKeeper-era code retired.
- [0160](adr/0160-enrichment.md): enrichment.
- [0166](adr/0166-w6-0-reading-legendkeeper-again.md) and [0167](adr/0167-w6-0b-draft-pages-in-legendkeeper.md)
  (W6.0, W6.0b): `lk_read` and `lk_draft`.
- [0118](adr/0118-ci1-checks-run-on-github-not-in-the-session.md) (CI1): the full test suite runs on GitHub.

Every ADR is listed in [adr/README.md](adr/README.md); a later ADR can amend an earlier one, so read the ones for the
area you change.
