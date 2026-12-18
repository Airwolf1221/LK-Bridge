# Runbook: switching the wiki over from shadow to primary ✋

> **Done, and retired in W7a.3 ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)).** The owner's wiki is
> primary (the Overview's **Wiki** card gives the date). The switch-over check (`npm run wiki:switchover`), the import
> (`npm run wiki:import`), the shadow comparison (`npm run wiki:shadow`) and the shadow sync (`WIKI_SHADOW_SYNC`) have
> gone with the importer, and the way back to shadow was retired in W4f. The steps below are kept as history.

W3b ([ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md)). The owner decides when; nothing
in the bridge flips it. Until then the wiki is in **shadow**: the shadow sync imports LegendKeeper into it, and the live
wiki refuses every write, saying why. In **primary** the wiki is the canon: the shadow sync stops for it, the import
refuses to write into it (unless told `--rebuild` with the owner's confirmation), the wiki's write tools work on it,
LegendKeeper's content tools for the AI repository are withdrawn from the MCP tool list, and the MCP instructions point
agents at `wiki_guide`.

The setting is **`WIKI_MODE`** (`shadow` by default), on the Settings page. It is a bootstrap setting: it lives in the
env file and takes effect at a restart.

**W4f ([ADR 0135](adr/0135-w4f-the-dashboard-and-reader-tidied-for-primary.md)): the switch-over is done and the
way back to shadow is retired.** Once the wiki has a `primary_since`, the bridge refuses to start with
`WIKI_MODE=shadow`, saying why (the shadow sync would overwrite the wiki's canon with LegendKeeper's frozen copy). To
recover the wiki, restore its own backup: [Recovery](#recovery). The shadow sync's Wiki page and the trial wiki are
gone; the steps below that use them are kept as the record of how the switch-over was done.

W4b ([ADR 0120](adr/0120-w4b1-fiction-in-the-wiki.md), [ADR 0121](adr/0121-w4b2-primary-and-nightly-sweeps.md)) made
the switch-over ready: fiction lives in the wiki, and in primary **LegendKeeper is frozen** (below).

## The order

1. **Deploy W4b** (`sudo /opt/lk-bridge/bin/deploy.sh`). The wiki stays in shadow.
2. **Re-import in shadow.** `IMPORT_VERSION` is `w4b-1`: the import now makes the narrative model (stories, acts,
   chapter plans and chapters as data) and applies the mononym ruling ("None established (mononym)" is an unresolved
   surname with a question for enrichment). A catch-up on the Wiki page re-imports every page the version touched. Then
   clone the trial wiki again (Wiki review › **Clone the trial wiki again**).
3. **A full snapshot, then a catch-up**: step 1 of the procedure below.
4. **The procedure**, steps 2 to 6.

## LegendKeeper frozen

From the first start in primary, nothing may write to LegendKeeper's AI REPOSITORY (until W6). The bridge, at that
start:

- makes the job engine **read-only**, whatever `LK_READ_ONLY` or the dashboard's switch say;
- withdraws every tool but the bridge's operations, the calendar, the project list, the snapshot listing and the
  wiki's own: the tool table, kept or withdrawn and why, is in
  [ADR 0121 › Every tool is classified](adr/0121-w4b2-primary-and-nightly-sweeps.md#1-every-tool-is-classified)
  (17 kept, 110 withdrawn); agents see character art with `wiki_image`, from the wiki's own image store;
- **stops**: the nightly LegendKeeper audit and the appraisal after it; automation (its automatic and proposed fixes)
  and the block-id sweep; the chronology check and the link index sweep (their Maintenance runs say "Skipped:
  LegendKeeper is frozen"); retag runs, the inconsistency sweep and the clean-up; change snapshots;
- **keeps** one nightly full snapshot (the backup until W7), its retention, verification and off-site copy, and the
  tree and asset sweeps the snapshot reads (since OPS4, [ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md):
  no more nightly snapshots; the last full one is kept, exempt from every retention; since W5a.3,
  [ADR 0139](adr/0139-w5a3-agents-import-art-and-the-last-lk-sweeps-stop.md): the tree and asset sweeps and checks and
  the template list refresh stop too, so nothing reads LegendKeeper on a schedule; their Maintenance rows say
  "stopped: LegendKeeper is frozen (primary)". The backups, their off-site copy, the wiki's own jobs and the nightly
  wiki sweep go on);
- shows "LegendKeeper is frozen since <date>: the wiki is primary." on the LegendKeeper-era dashboard pages, which
  offer no actions (the server refuses them too); the Overview's Wiki card shows that date (W4f: the Wiki page is
  gone).

The wiki is reviewed instead by the nightly sweep: a scheduled agent working through `wiki_sweep` (`wiki_guide` topic
`nightly`), up to `WIKI_SWEEP_NIGHTLY_CAP` entities a night. (Going back to shadow lifted the freeze at the restart until W4f
retired it.)

## The check

At any point, this says which steps are done, which are not and why, and how to go back from where things stand. It
changes nothing and makes no LegendKeeper request:

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:switchover
```

Options: `--wiki <file>` (default `WIKI_DB_PATH`), `--quick` (images: check each file exists without hashing it),
`--json`. It exits 0 when steps 1 to 4 are ready (or the wiki is already primary and verified), 1 otherwise. Once
primary, step 7 says whether the LegendKeeper automation has stopped: no change snapshot, audit, automation run,
block-id sweep, chronology check or link sweep since the switch-over (or what ran).

## The procedure

1. **A full snapshot, then a catch-up.** Take a full snapshot (Snapshots page, **Take a full snapshot now**), then run
   a catch-up on the Wiki page once it has finished. The check wants the newest import to have started after the
   newest full snapshot and to reach the newest snapshot of any kind.
2. **Image completeness clean.** `npm run wiki:images` (or the check) says clean. A missing image the snapshots do not
   hold is fetched by the running bridge's catch-up through the governor.
3. **Shadow comparison at 0 differences.** `npm run wiki:shadow` lists any; the check counts them (pages and
   collections).
4. **A backup and an off-site copy**, both newer than the wiki's last change:

   ```bash
   sudo systemctl start lk-bridge-backup.service
   ```

   then **Copy now** on the Off-site page, and wait for it to succeed. Keep the name of the wiki backup
   (`/var/lib/lk-bridge/backups/wiki-nightly-<time>.db.gz`): it is the way back once anything is written in primary.

5. **Set `primary` and restart.** On the Settings page set `WIKI_MODE` to `primary` (or edit the env file), then:

   ```bash
   sudo systemctl restart lk-bridge
   sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh
   ```

   The first start in primary records the moment in the wiki (`primary_since`); the check reads it.

6. **Verify with a test edit, then revert it.** In the live wiki, make a one-block edit (an agent's `wiki_edit` with
   `wiki: "live"`, or the trial-tested way you prefer), see it on the Wiki review page, then **Revert** it there. Run
   the check again: step 6 names the edit and its revert. A test edit and its revert cancel out: they do not stop you
   going back by the setting alone.
7. **LegendKeeper frozen.** The next morning, run the check again: step 7 says the LegendKeeper automation has stopped,
   and the Maintenance page shows the night's full snapshot and the frozen jobs skipped. Schedule the nightly sweep
   agent (`wiki_guide` topic `nightly`).

## Going back (retired in W4f)

Retired: once the wiki has been primary, a start with `WIKI_MODE=shadow` is refused, and the check's last line says
so. Before W4f there were two ways back (the setting alone before the first revision in primary; after it, a restore of
the step-4 backup and then the setting); neither is offered now, since the wiki holds canon that LegendKeeper never
will. LegendKeeper stays frozen.

## Recovery

When the wiki itself needs recovering (a bad revision that a revert cannot put right, a damaged file), restore the
wiki's own backup. The bridge stays in primary:

```bash
sudo systemctl stop lk-bridge
sudo -u lkbridge /opt/lk-bridge/app/deploy/restore.sh --wiki /var/lib/lk-bridge/backups/wiki-nightly-<time>.db.gz
sudo systemctl start lk-bridge
sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh
```

Choose the newest backup from before the damage (`ls -lt /var/lib/lk-bridge/backups/wiki-*`, or the off-site copy:
[runbook-deploy.md](runbook-deploy.md)). Anything written after that backup is gone from the wiki (it stays in the
aside copy `restore.sh` keeps). Leave `WIKI_MODE=primary`: a start in shadow is refused.

## Rebuilding a primary wiki

Only when the owner wants LegendKeeper laid over the canon again (it replaces what was written in the wiki since):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --wiki /var/lib/lk-bridge/wiki.db --rebuild --confirm-rebuild <wiki slug>
```

The slug, typed, is the confirmation; without it the import refuses (exit 2, saying why). Take a backup first.
