# LegendKeeper now: projects, keys and the kept snapshot

LegendKeeper has been frozen since the wiki became primary on 14 December 2026
([ADR 0121](adr/0121-w4b2-primary-and-nightly-sweeps.md)), and W7a removed the code that wrote to it
([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)). Two temporary tools still reach it: `lk_read`, which
reads the owner's project ([ADR 0166](adr/0166-w6-0-reading-legendkeeper-again.md)), and `lk_draft`, which builds hidden
draft pages of its own there ([ADR 0167](adr/0167-w6-0b-draft-pages-in-legendkeeper.md)); see
[tools.md](tools.md). Both go through the governor (`src/lk/governor`), so they need a LegendKeeper project with a working
key. This page is what is still true of that set-up, carried over from the archived
[projects.md](archive/projects.md) and [snapshots.md](archive/snapshots.md).

Code: `src/projects/` (the registry, its store and the `npm run projects` command), `src/secrets/` (the encrypted key
store), `src/lk/` (the client and the governor), `src/snapshots/` (the kept snapshot's reader).

## Projects and their keys

A project is a LegendKeeper project the bridge knows by a short name, such as `arkona` or `test`, each with its own API
key and so its own rate budget. Names are a lowercase letter, then lowercase letters, digits or `_`, at most 32
characters. The LegendKeeper project id is never configured: the bridge learns it from the key at start-up and checks it
on every start after that.

- **On the dashboard.** The **Projects** page adds a project (the key is checked with LegendKeeper first and only then
  stored), replaces a key (it must belong to the same LegendKeeper project), pauses and drains, makes a project the
  default, switches a project's read-only flag, removes one (archived: its history is kept and shown read-only) and
  checks a key again. Adding, replacing and removing need the step-up ([auth.md](auth.md)). Every action is audited,
  with the project's name and the key's last four characters, never the key.
- **Keys are kept encrypted** in the database (`secrets`, AES-256-GCM under `SECRETS_MASTER_KEY` from the env file).
  After a key is saved, only its last four characters are ever shown.
- **The env file** may also list projects: `LK_PROJECTS` (comma-separated names) and one `LK_PROJECT_<NAME>_API_KEY` per
  name, upper-cased ([runbook-deploy.md](runbook-deploy.md)). Each env key is imported into the encrypted store once;
  from then on the stored key wins, and `sudo /opt/lk-bridge/bin/env-sync.sh --retire-imported-keys` comments the env
  lines out once they match. A stored key that cannot be opened stops only its project; the env key is never used in
  its place.
- **The default project** is the one a tool uses when it names none. **Make default** on the Projects page stores it;
  `LK_DEFAULT_PROJECT` in the env file overrides it while set.

**The start-up check.** Each key must see exactly one LegendKeeper project, the one stored under its name. A project is
`verifying` until its check ends, `active` once the key proves it, `unverified` while LegendKeeper cannot be reached
(checked again after 15 seconds, then less often, up to every 10 minutes), `stopped` when the key is refused or belongs
to another project (until the next start or **Check again**), and `archived` once removed. A stopped project never stops
the bridge, and the log names the variable holding the key, never the key.

**The test world is a sandbox.** Mark it once from the server's shell, never Arkona:

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- sandbox test on
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- list
```

Agents cannot see a sandbox project (`list_projects` leaves it out, and tools answer as for an unknown project) unless the
owner switches on **Visible to agents** in the Projects page's Test world section, for a rehearsal. `deploy/sandbox-test.sh`
and `npm run test:sandbox` take `--project` and refuse any project not marked.

**One bridge process per project.** The locks are in-process, so a second process on the same database is refused at
start-up (`INSTANCE_LOCKED`). Never put one project's key in two bridges' env files.

## The kept snapshot

The nightly full LegendKeeper snapshot stopped in OPS4 ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)).
The last full one of each project is kept, whatever the old retention said, and the older history went into
`lk-archive-<date>.db.gz` beside the backups and in `archives/` on Drive (made once in December 2026; the command that
made it went in LEFT-1). `bridge_info`'s `legendKeeper` note names both.

**How it is read.** The snapshot store is plain files under `SNAPSHOT_DIR` (default `snapshots/` next to the database,
so `/var/lib/lk-bridge/snapshots`), in the layout fixed by [ADR 0042](adr/0042-snapshots-restore-rehearsal.md)
decision 1:

- `STORE.json`, the store's marker;
- `manifests/<project id>/<snapshot id>.json.gz`, one gzipped manifest per snapshot (`src/snapshots/manifest.ts`): every
  page with its id, parent, rank, name and kind, and for each piece (resource, sidebar, documents, images) its SHA-256
  and size; a `missing` list marks a piece that could not be taken;
- `objects/<first two hex>/<sha256>.gz`, each piece gzipped, named by the SHA-256 of its uncompressed content (a
  piece's canonical JSON, or an image's bytes), so each object checks itself.

To read a page, find it in the newest full manifest, then gunzip the object each of its hashes names: nothing but gzip and
JSON is needed, no database and no bridge code. Nothing writes to the store any more. The off-site copy mirrors it to
Google Drive with the database copies (the **Off-site copy** page; `deploy/offsite-restore.sh` brings it back), and W7b
removes the reader once the LegendKeeper tie has said what it needs.
