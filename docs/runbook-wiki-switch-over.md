# Runbook: switching the wiki over from shadow to primary ✋

W3b ([ADR 0114](adr/0114-w3b-live-checks-names-questions-and-the-switch-over.md)). The owner decides when; nothing
in the bridge flips it. Until then the wiki is in **shadow**: the shadow sync imports LegendKeeper into it, and the live
wiki refuses every write, saying why. In **primary** the wiki is the canon: the shadow sync stops for it, the import
refuses to write into it (unless told `--rebuild` with the owner's confirmation), the wiki's write tools work on it,
LegendKeeper's content tools for the AI repository are withdrawn from the MCP tool list, and the MCP instructions point
agents at `wiki_guide`.

The setting is **`WIKI_MODE`** (`shadow` by default), on the Settings page. It is a bootstrap setting: it lives in the
env file and takes effect at a restart.

## The check

At any point, this says which steps are done, which are not and why, and how to go back from where things stand. It
changes nothing and makes no LegendKeeper request:

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:switchover
```

Options: `--wiki <file>` (default `WIKI_DB_PATH`), `--quick` (images: check each file exists without hashing it),
`--json`. It exits 0 when steps 1 to 4 are ready (or the wiki is already primary and verified), 1 otherwise.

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

## Going back

The check's last line says which applies.

- **Before the first revision in primary** (a test edit and its revert aside): set `WIKI_MODE=shadow` and restart. The
  start clears `primary_since` and the shadow sync carries on.
- **After it**: the wiki holds canon that LegendKeeper does not, and the import will not write over it. Restore the
  wiki backup from step 4, then set `shadow` and restart:

  ```bash
  sudo systemctl stop lk-bridge
  sudo -u lkbridge /opt/lk-bridge/app/deploy/restore.sh --wiki /var/lib/lk-bridge/backups/wiki-<file>.db.gz
  # set WIKI_MODE=shadow in the env file
  sudo systemctl start lk-bridge
  ```

  Anything written in primary is then gone from the wiki (it stays in the aside copy `restore.sh` keeps). A start in
  shadow with revisions made in primary and no restore logs a warning, and the shadow sync's import refuses until the
  backup is restored.

## Rebuilding a primary wiki

Only when the owner wants LegendKeeper laid over the canon again (it replaces what was written in the wiki since):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:import -- --wiki /var/lib/lk-bridge/wiki.db --rebuild --confirm-rebuild <wiki slug>
```

The slug, typed, is the confirmation; without it the import refuses (exit 2, saying why). Take a backup first.
