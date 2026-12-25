# Deployment runbook: lk.ottomoons.co.uk

Step by step, for **this** server: Ubuntu 24.04 LTS, Caddy already installed and serving other sites, the system Node
left alone. Design reasons are in [ADR 0015](adr/0015-deployment-layout.md) and, for the separate build user (v1.0.1),
[ADR 0020](adr/0020-separate-build-user.md); what the bridge does once it is up is in [PLAN §9](PLAN.md) and
[auth-live-checklist.md](auth-live-checklist.md).

> **Upgrading a server that already runs 1.0.0?** Do not follow the fresh-install steps. Go to
> [Migrating an existing install to v1.0.1](#migrating-an-existing-install-to-v101).

**Two users (v1.0.1).** `lkbuild` owns the checkout and builds it; it cannot read the secrets or the database.
`lkbridge` runs the service; it reads the secrets and the app and writes only `/var/lib/lk-bridge`, never the app. The
deploy runs as root from a root-owned copy (`sudo /opt/lk-bridge/bin/deploy.sh`) and drops to the right user for each
step.

## How to read this

- **🔒 sudo** marks every command that needs `sudo` (including `sudo -u lkbridge …` and `sudo -u lkbuild …`, which are
  `sudo` too). A block with no mark runs as any user and changes nothing.
- Commands run as your administrator account unless a block says otherwise. `sudo -u lkbridge` runs a command as the
  service user, `sudo -u lkbuild` as the build user.
- **✋ Owner** marks a step only you can do: it involves a secret, a password, or an account on GitHub, LegendKeeper,
  Claude or ChatGPT. If a Claude Code session is following this runbook for you, it must stop at those steps and let you
  do them. **Never paste an API key, a secret or the owner password into a chat or a command line**; secrets go into the
  dashboard's write-only key field (OPS2) or into the env file through an editor (`sudoedit`).
- Every path and name below is the real one; there is nothing to substitute except where a `<placeholder>` is shown.

## The order, in one list

Prerequisites (DNS, packages, checks) → users and directories → deploy key and clone → private Node → first build →
env file ✋ → `setup:owner` ✋ → systemd units, the sudo rule and the deploy script → start and check locally → Caddy
block → health check (then the move to release directories, once) → sandbox script ✋ → connect Claude and ChatGPT ✋ →
go live ✋. These are sections 1 to 14 below, in that order.

Afterwards: [updating](#updating), [updating the env file](#updating-the-env-file), [backups and restore](#backups-and-restore), [rollback](#rollback),
[logs](#logs-and-useful-commands), [the soak test](#soak-test-), [the v2 phase 0 spike](#v2-phase-0-spike-),
[the browser tests](#browser-tests),
[memory](#memory), [the off-site copy to Google Drive (v2 E1b)](#off-site-copy-to-google-drive-v2-e1b) and
[disaster recovery from Google Drive](#disaster-recovery-from-google-drive),
[moving to several projects (v2 A1)](#moving-to-several-projects-v2-a1),
[managing projects from the dashboard (OPS2)](#managing-projects-from-the-dashboard-ops2) (and
[rotating the master key](#rotating-the-master-key)),
[migrating an existing install to v1.0.1](#migrating-an-existing-install-to-v101),
[moving to release directories (OPS4)](#moving-to-release-directories-ops4),
[archiving LegendKeeper's history (OPS4)](#archiving-legendkeepers-history-ops4-once-) and
[what runs once and what runs each deploy](#what-runs-once-and-what-runs-each-deploy).

## What is where

| Path                                     | What                                                                                                      | Owner / mode          |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------- |
| `/opt/lk-bridge`                         | the directories below and the `app` link                                                                  | `root`, 0755          |
| `/opt/lk-bridge/app`                     | OPS4: root's link to the running release (`releases/<commit>`); the unit runs it                          | `root` (a link)       |
| `/opt/lk-bridge/build`                   | OPS4: the git checkout, its packages and build output; fetched and built by `lkbuild`                     | `lkbuild`, 0755       |
| `/opt/lk-bridge/releases`                | OPS4: one directory per commit (the newest three), and `HISTORY` (which ran when)                         | `root`, 0755          |
| `/opt/lk-bridge/releases/<commit>`       | a release: the commit's files, its build and its packages; never written again                            | `lkbuild`, 0755       |
| `/opt/lk-bridge/bin`                     | the installed `deploy.sh`, `lib.sh`, `env-sync.sh`, `env-sync.mjs`, `migrate-to-releases.sh`, run as root | `root`, 0755          |
| `/opt/lk-bridge/runtime/node`            | symlink to the private Node 24 (`node-v24.x.y-linux-x64` beside it)                                       | `root`, 0755          |
| `/var/lib/lk-bridge`                     | `bridge.db` and its WAL files; the only place the service may write                                       | `lkbridge`, **0700**  |
| `/var/lib/lk-bridge/backups`             | `nightly-*.db.gz` (newest 14) and `pre-deploy-*.db.gz` (newest 5)                                         | `lkbridge`, 0700      |
| `/var/lib/lk-bridge/snapshots`           | v2 E1a: the snapshot store (`objects/`, `manifests/`, `STORE.json`; ADR 0042)                             | `lkbridge`, 0700      |
| `/etc/lk-bridge/lk-bridge.env`           | every setting and secret (and `lk-bridge.env.bak.<time>`, env-sync's backups)                             | `root:lkbridge`, 0640 |
| `/etc/systemd/system/lk-bridge.service`  | the service                                                                                               | `root`, 0644          |
| `/etc/systemd/system/lk-bridge-backup.*` | the nightly backup service and timer                                                                      | `root`, 0644          |
| `/etc/sudoers.d/lk-bridge`               | lets `lkbridge` start, stop, restart and show the status of `lk-bridge` — nothing else                    | `root`, 0440          |
| `/etc/caddy/Caddyfile`                   | one block appended                                                                                        | unchanged otherwise   |
| `/home/lkbuild/.ssh`                     | the read-only GitHub deploy key (v1.0.1; it was in `/home/lkbridge/.ssh` before)                          | `lkbuild`, 0700       |
| `/home/lkbuild`, `/home/lkbridge`        | the users' homes (npm cache, SSH config); neither can read the other's                                    | each its own, 0750    |

`lkbuild` has no login shell, no password and no sudo rights, and is not in group `lkbridge`.

The scripts, all in `deploy/`: `install-node.sh`, `deploy.sh`, `backup.sh`, `restore.sh` (chunk 8), `healthcheck.sh`,
`lk-run.sh` (runs a command with the private Node and `DB_PATH` set), `sandbox-test.sh`, `soak-sandbox.sh` (chunk 8), `spike-v2.sh` (v2 phase 0),
`rehearse-write-scope.sh` (v3 F3.4),
`migrate-to-build-user.sh` (v1.0.1, once), `migrate-to-releases.sh` (OPS4, once), `env-sync.sh` with `env-sync.mjs` (OPS1: keeps the env file in step with
`env.template`), plus `lib.sh` (shared helpers) and the files the steps install: `lk-bridge.service`,
`lk-bridge-backup.service`, `lk-bridge-backup.timer`, `Caddyfile.lk-bridge`, `sudoers.lk-bridge`, `env.template`.
`deploy.sh`, `lib.sh`, `env-sync.sh`, `env-sync.mjs` and `migrate-to-releases.sh` are also installed into
`/opt/lk-bridge/bin` (step 8).

Before OPS4 ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)) `/opt/lk-bridge/app` was itself the checkout,
built in place while the bridge was stopped. A fresh install still starts that way (steps 3 to 11) and then moves once
([Moving to release directories (OPS4)](#moving-to-release-directories-ops4)); so does an existing server.

---

## 1. Prerequisites

**✋ Owner, outside the server**

- **DNS.** An `A` record `lk.ottomoons.co.uk` → this server's public IPv4 address. Claude's connectors are IPv4-only and
  reject names that resolve to private or CGNAT addresses. Do **not** add an `AAAA` record unless this server's IPv6 is
  fully working. Check from your own computer: `dig +short A lk.ottomoons.co.uk`.
- **LegendKeeper.** An API key (ADMIN role) for each project the bridge will serve: the test world's to start with
  (v2 A1: one bridge serves several projects, each with its own key; [legendkeeper.md](legendkeeper.md)). Project ids are not
  needed: the bridge learns each project's id from its key. Keep the keys somewhere you can copy from in step 6; do not
  email or message them.
- **GitHub.** You will add a deploy key to the repository in step 3 (repository _Settings → Deploy keys_).

**🔒 sudo, on the server**

```bash
# Packages: git for the checkout, sqlite3 and pigz for backups, xz-utils to unpack Node, openssl to make secrets, curl
# for checks. (pigz, OPS4: compresses the backups on every core; without it they fall back to gzip on one.)
sudo apt update
sudo apt install -y git curl xz-utils sqlite3 pigz openssl ca-certificates dnsutils
```

Check the starting point (none of these changes anything). Write down the Node version: it must be the same afterwards.

```bash
node --version || echo "no system node"       # note it; this runbook never changes it
caddy version
systemctl is-active caddy                     # active
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile   # must pass BEFORE we touch it  (🔒 sudo)
sudo ss -ltnp | grep -E ':(80|443|8787)\s'    # 80 and 443 belong to caddy; nothing may be on 8787  (🔒 sudo)
id lkbridge 2>&1 | head -1                    # "no such user" is what we want
id lkbuild 2>&1 | head -1                     # the same
df -h /opt /var | cat                         # a few hundred MB free is plenty
timedatectl | grep -i synchronized            # "System clock synchronized: yes" (tokens and TOTP depend on it)
```

If `caddy validate` already fails, stop: fix that first, or you will not know whether a later failure is ours.

`npm ci` installs two native modules, `better-sqlite3` and `argon2`. Both normally arrive prebuilt; if step 5 fails with
`node-gyp` or compiler errors, install the build tools (`sudo apt install -y build-essential python3`) and run it again.

## 2. The users and the directories

🔒 sudo

```bash
sudo useradd --system --create-home --home-dir /home/lkbridge --shell /bin/bash --user-group lkbridge
sudo useradd --system --create-home --home-dir /home/lkbuild --shell /usr/sbin/nologin --user-group lkbuild
sudo chmod 0750 /home/lkbridge /home/lkbuild

sudo install -d -o root     -g root     -m 0755 /opt/lk-bridge /opt/lk-bridge/runtime /opt/lk-bridge/bin
sudo install -d -o lkbuild  -g lkbuild  -m 0755 /opt/lk-bridge/app
sudo install -d -o lkbridge -g lkbridge -m 0700 /var/lib/lk-bridge /var/lib/lk-bridge/backups
sudo install -d -o root     -g lkbridge -m 0750 /etc/lk-bridge

id lkbuild                                     # groups: lkbuild only — never lkbridge, sudo or adm
```

The service needs `/var/lib/lk-bridge` to exist before it starts (the unit's `ReadWritePaths=` points at it). Neither
account has a password or a way to log in remotely; you reach them only through `sudo -u lkbridge` and `sudo -u lkbuild`.
`lkbuild` owns the checkout and builds it; it is deliberately **not** in group `lkbridge`, so it cannot read
`/etc/lk-bridge` or `/var/lib/lk-bridge` ([ADR 0020](adr/0020-separate-build-user.md)).

Run the commands in the rest of this runbook from a directory the service user can read, for example:

```bash
cd /opt/lk-bridge
```

## 3. The deploy key and the clone

The repository is private. The server reads it over SSH with a **read-only deploy key** that belongs to `lkbuild`.

🔒 sudo

```bash
sudo -u lkbuild install -d -m 0700 /home/lkbuild/.ssh
sudo -u lkbuild ssh-keygen -t ed25519 -N '' -C 'lk-bridge deploy key (lk.ottomoons.co.uk)' -f /home/lkbuild/.ssh/lk_bridge_deploy
sudo cat /home/lkbuild/.ssh/lk_bridge_deploy.pub        # the PUBLIC half; safe to copy
```

**✋ Owner:** on GitHub open the repository → _Settings → Deploy keys → Add deploy key_. Title it
`lk.ottomoons.co.uk (read-only)`, paste the public key, and leave **Allow write access unticked**.

Tell SSH to use that key for github.com, and pin GitHub's host key after checking its fingerprint.

🔒 sudo

```bash
sudo -u lkbuild tee /home/lkbuild/.ssh/config >/dev/null <<'EOF'
Host github.com
    HostName github.com
    User git
    IdentityFile ~/.ssh/lk_bridge_deploy
    IdentitiesOnly yes
EOF
sudo -u lkbuild chmod 0600 /home/lkbuild/.ssh/config

sudo -u lkbuild sh -c 'ssh-keyscan -t ed25519 github.com > /home/lkbuild/.ssh/known_hosts.candidate 2>/dev/null && ssh-keygen -lf /home/lkbuild/.ssh/known_hosts.candidate'
```

The line printed must contain GitHub's published ed25519 fingerprint, `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU`.
Confirm it against <https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints>
(do not trust this page alone). If it matches:

```bash
sudo -u lkbuild mv /home/lkbuild/.ssh/known_hosts.candidate /home/lkbuild/.ssh/known_hosts
sudo -u lkbuild ssh -T git@github.com       # "Hi Airwolf1221/LK-Bridge! You've successfully authenticated, but GitHub does not provide shell access."
sudo -u lkbuild git -C / ls-remote git@github.com:Airwolf1221/LK-Bridge.git HEAD && echo "good: lkbuild can read the repository"
sudo -u lkbuild sh -c 'umask 022 && git clone git@github.com:Airwolf1221/LK-Bridge.git /opt/lk-bridge/app'
sudo -u lkbuild git -C /opt/lk-bridge/app log --oneline -3
```

Judge `ssh -T` by its **message** only: GitHub ends it with exit status 1 even when the key is accepted. For a yes/no
answer (exit status 0 when the key works) use the `git ls-remote` line, which is also what the migration script checks.

The checkout is on `main`. (To deploy another branch, clone with `--branch <name>` and prefix `DEPLOY_BRANCH=<name>` to
the `deploy.sh` commands.)

## 4. The private Node 24

🔒 sudo

```bash
sudo /opt/lk-bridge/app/deploy/install-node.sh
/opt/lk-bridge/runtime/node/bin/node --version      # v24.x.y (pinned in the script, currently v24.22.2)
node --version || true                              # the system Node: unchanged from step 1
```

The script downloads the official tarball and `SHASUMS256.txt` from nodejs.org, checks the SHA-256, unpacks it beside
the old version and switches the `node` symlink in one step. Running it again is harmless. To use another 24.x release:
`sudo NODE_VERSION=v24.x.y /opt/lk-bridge/app/deploy/install-node.sh`.

The checksum guards against a corrupt download; it comes from the same host as the tarball. If you also want the
release signature checked, verify `SHASUMS256.txt.sig` against the Node.js release keys listed at
<https://github.com/nodejs/node#release-keys> (optional).

## 5. The first build

🔒 sudo (as `lkbuild`, with an empty environment, exactly as `deploy.sh` does it later)

```bash
sudo -u lkbuild env -i HOME=/home/lkbuild PATH=/opt/lk-bridge/runtime/node/bin:/usr/bin:/bin \
  bash -c 'umask 022 && cd /opt/lk-bridge/app && npm ci --no-audit --no-fund && npm run build'
ls /opt/lk-bridge/app/dist/server.js /opt/lk-bridge/app/ui/dist/index.html
```

`env -i` starts from an empty environment, so nothing from your shell reaches the build; `umask 022` keeps everything
it writes readable by `lkbridge` and writable only by `lkbuild`.

## 6. The env file ✋

🔒 sudo

```bash
sudo install -m 0640 -o root -g lkbridge /opt/lk-bridge/app/deploy/env.template /etc/lk-bridge/lk-bridge.env
sudo ls -l /etc/lk-bridge/                    # -rw-r----- 1 root lkbridge
```

**✋ Owner:** edit it by hand. `sudoedit` keeps the file's owner and mode.

```bash
sudoedit /etc/lk-bridge/lk-bridge.env
```

Fill in:

| Variable                            | Value                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `LK_PROJECTS`                       | the projects, comma-separated; the template has `test` (the test world). Add a name, and its key line, for each further project |
| `LK_PROJECT_TEST_API_KEY`           | the test world's key from LegendKeeper; one `LK_PROJECT_<NAME>_API_KEY` per listed project, the name upper-cased                |
| `LK_DEFAULT_PROJECT`                | where reads go when an agent names no project (`test`); required once there are two projects                                    |
| `SESSION_SECRET`, `JWT_SIGNING_KEY` | two **different** random values: run `openssl rand -base64 48` twice in another terminal and copy each output                   |
| `OWNER_PASSWORD_HASH`               | step 7 gives you this line                                                                                                      |

`LK_API_KEY`, `LK_PROJECT_ID` (the v1 single-project form) and `LK_SANDBOX_API_KEY`, `LK_SANDBOX_PROJECT_ID` are no longer
used in a new file ([legendkeeper.md](legendkeeper.md)). An existing file moves to the new form as in
[Moving to several projects (v2 A1)](#moving-to-several-projects-v2-a1).

Already set for production: `BRIDGE_PUBLIC_URL=https://lk.ottomoons.co.uk`, `TRUST_PROXY=loopback`,
`LK_READ_ONLY=true` (the first boot is read-only), `WRITERS_MAX=1`, `HOST=127.0.0.1`, `PORT=8787`,
`DB_PATH=/var/lib/lk-bridge/bridge.db`. Leave them. Rules for the file: one `NAME=value` per line, no `export`, no spaces
around `=`; a value containing `$` (the owner hash) stays inside single quotes.

Check that nothing required is still blank, **without printing any value**:

```bash
sudo grep -E '^(LK_PROJECT_[A-Z0-9_]+_API_KEY|SESSION_SECRET|JWT_SIGNING_KEY|OWNER_PASSWORD_HASH)=$' /etc/lk-bridge/lk-bridge.env
# prints only the names still empty (OWNER_PASSWORD_HASH is expected until step 7); prints nothing when all are set
sudo -u lkbridge test -r /etc/lk-bridge/lk-bridge.env && echo "lkbridge can read it"
sudo -u lkbuild test -r /etc/lk-bridge/lk-bridge.env && echo "WRONG: lkbuild must not read it" || echo "good: lkbuild cannot read it"
```

## 7. The owner password ✋

**✋ Owner:** this prompts for the password (hidden) and offers an authenticator app (TOTP). It writes nothing to disk;
it prints lines for you to paste.

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run setup:owner
```

Paste the printed `OWNER_USERNAME=…` and `OWNER_PASSWORD_HASH='…'` lines (and `OWNER_TOTP_SECRET=…` if you enrolled
TOTP) into the env file with `sudoedit`, replacing the commented `# OWNER_PASSWORD_HASH=` line and keeping the single
quotes. Keep the password and the TOTP secret in your password manager; the bridge cannot recover them, only replace
them. Since OPS2 this is only the first password: at the first start it moves into the encrypted store, and from then on
you change it (and set up the authenticator app) on the dashboard's **Account** page
([The password and the authenticator](#the-password-and-the-authenticator)).

## 8. systemd units, the sudo rule and the deploy script

🔒 sudo

```bash
cd /opt/lk-bridge/app/deploy
sudo install -m 0644 lk-bridge.service lk-bridge-backup.service lk-bridge-backup.timer \
  lk-bridge-offsite.service lk-bridge-offsite.timer lk-bridge-offsite.path /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/lk-bridge.service /etc/systemd/system/lk-bridge-backup.service /etc/systemd/system/lk-bridge-backup.timer \
  /etc/systemd/system/lk-bridge-offsite.service /etc/systemd/system/lk-bridge-offsite.timer /etc/systemd/system/lk-bridge-offsite.path
sudo systemctl daemon-reload
```

`verify` should print nothing. Then the sudo rule, validated **before** it goes live (the installed name must contain no
dot, or sudo ignores it):

```bash
sudo install -m 0440 -o root -g root sudoers.lk-bridge /etc/sudoers.d/lk-bridge.new
sudo visudo -cf /etc/sudoers.d/lk-bridge.new && sudo mv /etc/sudoers.d/lk-bridge.new /etc/sudoers.d/lk-bridge
sudo -u lkbridge sudo -n -l          # lists exactly: systemctl restart|stop|start|status lk-bridge
sudo -u lkbridge sudo -n /usr/bin/systemctl restart caddy && echo "WRONG: this must be refused" || echo "good: refused"
```

If `visudo -cf` reports an error, remove the `.new` file (`sudo rm /etc/sudoers.d/lk-bridge.new`) and stop; a broken file
in `/etc/sudoers.d` can lock you out of `sudo`.

**Restart the bridge from the dashboard (v3 F8, ADR 0073).** The Settings page's button stops the bridge as SIGTERM
does and exits with code 75; `Restart=on-failure` brings it back about 5 seconds later (`RestartSec=5`), so it works
with the unit as shipped. Optionally, to have systemd restart on 75 whatever `Restart=` says, add this line with a
drop-in (it leaves `deploy/lk-bridge.service` unchanged):

```bash
sudo systemctl edit lk-bridge     # then, between the comment lines: [Service] and RestartForceExitStatus=75
```

The journal then shows `status=75/TEMPFAIL` for that stop; the bridge's own line before it says "restart requested by
the owner". Each restart counts towards `StartLimitBurst=5` in 300 seconds, like any other start.

`lkbuild` gets **no** sudo rule. Check:

```bash
sudo sudo -l -U lkbuild                # "User lkbuild is not allowed to run sudo on …"
```

Then install the deploy script where only root can change it (v1.0.1). It runs as root, so it must never be run from
the checkout, which `lkbuild` can change; it refuses to.

```bash
sudo install -o root -g root -m 0755 /opt/lk-bridge/app/deploy/deploy.sh /opt/lk-bridge/bin/deploy.sh
sudo install -o root -g root -m 0644 /opt/lk-bridge/app/deploy/lib.sh /opt/lk-bridge/bin/lib.sh
sudo install -o root -g root -m 0755 /opt/lk-bridge/app/deploy/env-sync.sh /opt/lk-bridge/bin/env-sync.sh
sudo install -o root -g root -m 0644 /opt/lk-bridge/app/deploy/env-sync.mjs /opt/lk-bridge/bin/env-sync.mjs
sudo install -o root -g root -m 0755 /opt/lk-bridge/app/deploy/migrate-to-releases.sh /opt/lk-bridge/bin/migrate-to-releases.sh
ls -l /opt/lk-bridge/bin                # all root root, none group- nor world-writable
```

From then on `deploy.sh` keeps these five files up to date itself, once GitHub has confirmed the release's copies (OPS3,
see [Updating](#updating)).

## 9. Start it and check it locally

🔒 sudo

```bash
sudo systemctl enable --now lk-bridge
sudo systemctl status lk-bridge --no-pager
sudo journalctl -u lk-bridge -n 40 --no-pager
curl -s http://127.0.0.1:8787/healthz           # {"ok":true,"version":"1.0.1"}
sudo systemctl enable --now lk-bridge-backup.timer
systemctl list-timers lk-bridge-backup.timer --no-pager
sudo systemctl enable --now lk-bridge-offsite.timer lk-bridge-offsite.path   # v2 E1b: idle until set up on the dashboard
```

What you should see in the journal: `LK-Bridge listening` with the MCP URL `https://lk.ottomoons.co.uk/mcp`. If it
fails instead:

| Journal shows                                         | Cause                                                                                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `Invalid configuration: - LK_PROJECT_TEST_API_KEY: …` | a variable is blank or malformed; the message names the **variable**, never the value                                         |
| `Another LK-Bridge process (pid … on …) is serving`   | a second bridge process on the same database (exactly one may serve it, ADR 0023); stop the other one                         |
| `project stopped` (the bridge keeps running)          | that project's key was refused or belongs to another project; the Overview and Projects pages show why. The others are served |
| `status=226/NAMESPACE`                                | `/var/lib/lk-bridge` does not exist (step 2)                                                                                  |
| `status=203/EXEC`                                     | the private Node is missing or not executable (step 4)                                                                        |
| `EADDRINUSE`                                          | something else is on port 8787; find it with `sudo ss -ltnp \| grep 8787`                                                     |
| `Cannot find module …/dist/server.js`                 | the build did not run (step 5)                                                                                                |
| `unable to open database file`                        | `/var/lib/lk-bridge` is not owned by `lkbridge` or `DB_PATH` was changed to outside it                                        |

After editing the env file, apply it with `sudo systemctl restart lk-bridge`.

Make a first backup by hand to prove the path works:

```bash
sudo systemctl start lk-bridge-backup.service
sudo journalctl -u lk-bridge-backup -n 5 --no-pager
sudo ls -l /var/lib/lk-bridge/backups/
```

## 10. The Caddy site block

Caddy already serves other sites. We **append one block** and change nothing else. Make sure the DNS record from step 1
exists first, or Caddy cannot get the certificate (it will keep retrying, harmlessly).

🔒 sudo

```bash
dig +short A lk.ottomoons.co.uk                 # this server's public IPv4, and only that

sudo cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%Y%m%d-%H%M%S)"
ls -l /etc/caddy/Caddyfile.bak-*

# Append the block (a blank line first). Nothing else in the file is modified.
sudo sh -c 'printf "\n" >> /etc/caddy/Caddyfile && cat /opt/lk-bridge/app/deploy/Caddyfile.lk-bridge >> /etc/caddy/Caddyfile'

sudo -u caddy caddy validate --config /etc/caddy/Caddyfile
```

If `validate` fails, put the backup back and stop:

```bash
sudo cp -a /etc/caddy/Caddyfile.bak-<the file you just made> /etc/caddy/Caddyfile
```

If it passes:

```bash
sudo systemctl reload caddy
sudo journalctl -u caddy -n 30 --no-pager        # look for: certificate obtained successfully (for lk.ottomoons.co.uk)
```

`reload` is graceful: the other sites keep serving. Before the reload, also look at the file once (`sudo less
/etc/caddy/Caddyfile`) and check that no shared snippet that turns on `encode` is imported into the new block; the block
as shipped imports nothing. Its own `encode` (PERF-4, issue #279) compresses only GET answers that are scripts, style
sheets, SVG, HTML or JSON, and never the live stream (`/api/admin/stream`), `/mcp`, `/.well-known/*` or the sign-in and
OAuth routes, whatever their type: those paths are named in the block. If you ever need to undo this step, restore the
backup and `reload` again.

## 11. Health check

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh        # 🔒 sudo
```

It first waits for the bridge to answer on `127.0.0.1:8787/healthz` (retrying every second for up to 30 seconds, so a
check straight after a restart does not report false failures) and prints one line saying how long it waited, for
example `Waited 3 s for the bridge to answer on 127.0.0.1:8787 (ready).` `--wait SECONDS` or `LKB_HEALTH_WAIT` changes the
30 seconds; `0` does not wait. A bridge that never answers is reported by the first check below.

Expected: twelve lines starting `PASS` and `All checks passed.`:

- the bridge answers on `127.0.0.1:8787/healthz`;
- six permission checks (v1.0.1): `lkbuild exists and is not in group lkbridge`, `lkbuild cannot read the secrets`,
  `lkbuild cannot read the database`, `lkbridge cannot write the app`, `lkbridge can read the app and the env file`,
  `the private Node … is root's and writable by neither user`. A FAIL names the path and the fix; an ACL on
  `/etc/lk-bridge` or `/var/lib/lk-bridge` is a FAIL too (check it by hand with `getfacl`);
- `POST https://lk.ottomoons.co.uk/mcp` gives **401** (not a redirect) with exactly
  `WWW-Authenticate: Bearer resource_metadata="https://lk.ottomoons.co.uk/.well-known/oauth-protected-resource/mcp"`;
- `/mcp/` does not redirect either;
- `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server` are 200 and JSON;
- `/ui` redirects to `/oauth/login`.

If the public checks cannot connect, but `curl -I https://lk.ottomoons.co.uk/ui` works from your own computer, the
server probably cannot reach its own public address; run it with `--via-loopback`. To check only the local port (for
example before step 10): `--local-only`.

Then, from **another machine**, work through section 1 of [auth-live-checklist.md](auth-live-checklist.md) (DNS,
no redirect on `/mcp`, discovery documents, latency, the client address in the log, `curl http://<public-ip>:8787/healthz`
must **fail**, the firewall, the clock) and sign in at <https://lk.ottomoons.co.uk/oauth/login> and
<https://lk.ottomoons.co.uk/ui>. Keep a second terminal on `sudo journalctl -u lk-bridge -f` throughout.

**Then, once: the move to release directories (OPS4).** Steps 3 to 11 built the checkout in `/opt/lk-bridge/app`, the
layout from before OPS4. Move it now, as an existing server does
([Moving to release directories (OPS4)](#moving-to-release-directories-ops4)): it takes a few seconds and every later
deploy builds while the bridge keeps running.

## 12. The sandbox script ✋

> **Withdrawn in W7a.2** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): the LegendKeeper sandbox suite is retired with the tools it tested. `deploy/sandbox-test.sh` and `npm run test:sandbox` stay for W6's sync tests and find no tests until then (`--passWithNoTests`), so a run passes with nothing to report. Kept below as history.

The sandbox script writes to LegendKeeper, so it runs only against a project **marked as a sandbox** in the bridge's
database: the test world, never Arkona or Baisheng. Mark it once, after the bridge has started and checked its key (step 9;
the Projects page then shows it, in its **Test world (sandbox, background)** section). The flag can only be set here, from the server's shell, and the change is audited. From then on the project is kept in the background (P1, [ADR 0095](adr/0095-p1-test-world-background-sandbox.md)): agents cannot see it, no scheduled work runs for it, and the dashboard's project switcher leaves it out; the scripts below are unaffected:

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- sandbox test on
```

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test
```

It needs no workaround (C2d, 11 November 2026): `lkbridge` cannot write to `node_modules` (the build user owns it), so
the sandbox config is loaded in memory (`--configLoader runner`) and Vitest's file caches are off; nothing is written
there. It no longer warns that `SECRETS_MASTER_KEY` is not set (the sandbox runtimes keep no secrets of their own).

The suite finds the project's key exactly as the bridge does (OPS2): the key kept in the bridge's encrypted store,
opened with `SECRETS_MASTER_KEY` from the env file, or, only when nothing is stored for the project, the env file's
`LK_PROJECT_TEST_API_KEY`. So it works after `env-sync.sh --retire-imported-keys` has commented the key lines out. The
wrapper exports only `DB_PATH` and the env file's path, never a key, and nothing prints one. The suite refuses a project
that is not marked as a sandbox, one with a key in neither place (add it on the dashboard's **Projects** page), and a key
whose own project (from `listProjects`) is not that project's stored id.

It uses its own temporary database, not the production one, and does not need the service stopped. Read the report at the
end (PASS / FAIL / INCONCLUSIVE / SKIPPED per item; see `test/sandbox/README.md`).

The sandbox files run **one after another** (`fileParallelism: false`, the owner's run of 12 November 2026: in parallel
they shared the test project's 120 writes a minute), and every script waits for a write the governor parks for budget or
queues, its clean-up included, rather than reporting it failed. The image pipeline alone (v2 D3; it writes, then deletes
what it made):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- images
```

Keep the output for chunk 8's review.
This is the same as `npm run test:sandbox`, which on its own cannot read `/etc/lk-bridge/lk-bridge.env`: vitest does not
load env files and the file is not safe to `source`.

## 13. Connect Claude and ChatGPT ✋

Everything you check while connecting is listed in [auth-live-checklist.md](auth-live-checklist.md) (sections 2 to 9). The
short version:

**claude.ai (web, desktop, mobile)**

1. _Customize → Connectors → Add custom connector_.
2. URL `https://lk.ottomoons.co.uk/mcp` (exactly; it must not redirect). Authentication _Sign in now_.
3. OAuth client: _Use Claude's published identity_ (CIMD) or _Register automatically_ (DCR); the bridge supports both.
4. Your browser opens the bridge's sign-in and consent page. Sign in as owner. The page shows **claude.ai** as the
   destination, the profile (`claude`) and the scope; leave the scope at **read** for now. Approve.
5. In a chat, ask Claude to call `bridge_info`. Mobile can use the connector once it is added on web or desktop; it cannot
   add one.

**Claude Code**

```bash
# Option A, OAuth: add it, then run /mcp inside Claude Code and sign in.
claude mcp add --transport http lk-bridge https://lk.ottomoons.co.uk/mcp --scope user

# Option B, personal access token. Create the token on the server (shown once), then add it.
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run pat -- create --name "Claude Code" --profile claude-code --scope read   # 🔒 sudo
claude mcp add --transport http lk-bridge https://lk.ottomoons.co.uk/mcp --scope user -H "Authorization: Bearer <the token>"
```

The consent page for OAuth from Claude Code shows `localhost (this computer)` and a warning that the application only
accepts sign-ins on your own computer: that is expected. Treat a PAT like a password.

**ChatGPT** (Developer Mode, OAuth only): follow [auth.md › ChatGPT](auth.md#chatgpt-developer-mode), then section 9 of
the checklist. If registration is refused with "invalid redirect URI", the journal line `client.registration_rejected`
holds the exact URI: add it to `OAUTH_EXTRA_REDIRECT_URIS` in the env file, restart, and create the connector again.

Raise a profile's scope (to `write`) on the dashboard under _Clients & Access_ when you are ready; section 10
of the checklist walks through it against the sandbox project.

## 14. Going live ✋

Follows PLAN §9.7 and PLAN-v2 section 7. A first install starts read-only (`LK_READ_ONLY=true`, `WRITERS_MAX=1`). Once
the test world takes writes, the bridge-wide `LK_READ_ONLY` is `false` and stays so: a further project is kept read-only
with its **own** Read-only flag on the Projects page (`setReadOnly`, audited `project.set_read_only`), not with the
bridge-wide setting, which would stop the test world's writes too.

1. Run the sandbox script and the checklist sections against the **test** project first (agents pass
   `project: "test"`; with one project they may leave it out).
2. Add the real project as a further project ([Adding a project](#adding-a-project)) and switch on its **Read-only** flag
   on the Projects page while ChatGPT finishes its maintenance on the repository. Two writers on one project would contend
   for versions and for the shared project rate tier; and never give one project's key to two bridges (ADR 0023).
3. Run the Markdown round trip over every page of the real project ([Markdown round trip](#markdown-round-trip-)); it is
   read-only by construction, so it runs while the project is still read-only and needs no sandbox mark.
4. When that maintenance is over, revoke the old bridge's LegendKeeper key, then switch the project's own Read-only flag
   off on the Projects page. `LK_READ_ONLY` is already `false` (the test world takes writes); if a first install still has
   it `true`, set it `false` in the env file and `sudo systemctl restart lk-bridge`. Keep `WRITERS_MAX=1` for the first
   weeks.

---

## Updating

As root, from the installed copy (v1.0.1; `sudo -u lkbridge …/deploy.sh` was the 1.0.0 way and now refuses):

```bash
sudo /opt/lk-bridge/bin/deploy.sh          # 🔒 sudo
```

That is the whole command: no flags to remember (OPS3, [ADR 0115](adr/0115-ops3-flagless-deploys-and-processes-that-tell-the-truth.md)).
It brings the env file into step and installs the release's deploy scripts and units itself, the latter only once
GitHub has confirmed they are exactly `main`'s (below). The older flags `--sync-env`, `--update-self` and `--yes` are
still accepted (the first two change nothing; `--yes` answers the one question left, below); `--no-sync-env` and
`--no-update-self` turn the two off.

> **The first deploy of OPS3 itself** is run by the deploy script installed before it, which still needs the flags,
> once: `sudo /opt/lk-bridge/bin/deploy.sh --update-self --sync-env --yes`. It installs the new scripts and runs them;
> every deploy after that is the plain command above.

Root only orchestrates; every step runs as the user it needs, with an empty environment (`runuser … env -i`): git,
`npm ci` and the build as **`lkbuild`**; the backup, the migrations and the health check as **`lkbridge`**; the stop and
start through `lkbridge`'s sudo rule. Since OPS4 ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)) the new
release is **built while the old one keeps running**, in its own directory, and the bridge stops only for the backup,
the switch, the migrations and the start. What it does, in order (it stops at the first problem and says what to do):

1. **Pre-flight, nothing changed yet:** it runs as root from `/opt/lk-bridge/bin` (root's, not writable by others), both
   users exist, `lkbuild` owns the build checkout (`/opt/lk-bridge/build`), is not in group `lkbridge` and **cannot
   read the env file**; `/opt/lk-bridge/app` is root's link to a release and `/opt/lk-bridge/releases` is root's and
   writable by neither user; the private Node is root's; the one-time prerequisites are there (`git`, `sqlite3`, `curl`;
   `pigz` only warns: [What runs once and what runs each deploy](#what-runs-once-and-what-runs-each-deploy)); `lkbridge`
   can read the env file, the checkout has **no local changes or untracked files** (otherwise it refuses and lists
   them), the sudo rule works, and `origin/main` is a **fast-forward** of what is checked out (otherwise it refuses).
   Nothing is installed or downloaded here. On a server not yet moved to release directories it installs the new deploy
   scripts (below) and then stops, saying how to move
   ([Moving to release directories (OPS4)](#moving-to-release-directories-ops4)). Then two comparisons with the release
   it is about to deploy (OPS1):
   - **the installed deploy scripts** (`deploy.sh`, `lib.sh`, `env-sync.sh`, `env-sync.mjs`, `migrate-to-releases.sh` in
     `/opt/lk-bridge/bin`) and the systemd units against the release's own copies. Any that differ are **confirmed with
     GitHub** first (OPS3): root asks GitHub's public API (no token) for `main`'s commit and checks that it is the commit
     being deployed, then computes each file's git blob hash from the very bytes it will install and checks it against
     GitHub's tree for that commit. Root does this with `curl`, `sha1sum` and the root-owned private Node; nothing from
     the checkout is run (ADR 0020). Confirmed, they are installed without a question, one line each, such as
     `Installed /opt/lk-bridge/bin/lib.sh (verified against GitHub's main at 1a2b3c4d5e6f; +12 -3 lines; …)`; the full
     difference is saved in
     `/etc/systemd/system/lk-bridge-update.<UTC time>.diff` (root only, `0600`) beside the unit backups. Then the new
     `deploy.sh` runs with the same options. A file that is **not** GitHub's stops everything with an **ALARM** (see
     [If the deploy raises the alarm](#if-the-deploy-raises-the-alarm)). If GitHub **cannot be reached** (or rate-limits
     the server), it falls back to the old way: it shows the difference in full and asks. With `--no-update-self` a
     difference stops the deploy instead; with `--current` or `--previous` (a rollback) it is only a warning, so a
     rollback never downgrades the scripts by surprise.
   - **the env file** against the release's `deploy/env.template`, with `env-sync.sh --check` (names only, never a
     value). If they differ, the template (and the `package.json` it reads the release from) are first confirmed with
     GitHub as the scripts are: a mismatch is the **ALARM**; GitHub unreachable shows the changes and asks. Confirmed,
     env-sync brings the file into step once the release is built (step 2) without asking, and prints what it changes,
     by name only. A secret only you can supply (a new key, say) always stops it with
     **`ACTION NEEDED`**; see [Updating the env file](#updating-the-env-file). With `--no-sync-env` a difference stops
     the deploy; with `--current` or `--previous` the file is left alone (an older template would comment out newer
     settings) unless you add `--sync-env`, and the boot check decides.

   If there is nothing new it says so and exits (`--force` redeploys anyway).

2. **The release, while the bridge keeps running.** As `lkbuild`, in `/opt/lk-bridge/build`: `git merge --ff-only`;
   **`npm ci` only if `package-lock.json` or the private Node's version changed** since the last install (it says which,
   or `reused: package-lock.json and Node v24.x.y unchanged since the last install`); the build, **incremental** (`tsc`
   keeps its record in `dist/.tsbuildinfo` beside its output; the dashboard's Vite build takes under a second and keeps
   no cache). Then the release is staged in `/opt/lk-bridge/releases/<commit>`: root makes the directory and hands it to
   `lkbuild`, who fills it with the commit's own files (`git archive`, so nothing stray in the checkout comes along),
   the build output whose source is in the commit, the dashboard, and the packages (hard links to the running release's
   when the install is the same, a copy otherwise); root renames it into place only when it is complete. A commit
   already built (a rollback, or going forward again) is **reused** as it is, after the same checks. Then, still before
   anything stops, the checks on **what will be started**: nothing in the release is writable by `lkbridge` and
   `lkbridge` can read it, the release's own permission checks (`healthcheck.sh --permissions-only`, as `lkbridge`),
   env-sync if the env file needs it (backup first), and the **boot check** (the new build's own configuration check on
   the env file, as `lkbridge`, with no database and no network). A failed fetch, install, build or check **changes
   nothing**: the old version keeps running, nothing is switched, and an env-sync edit is put back.
3. **Stops** the service: `systemctl stop lk-bridge` (as `lkbridge`, through sudo). SIGTERM stops the bridge for a
   restart (CR-2026-11-R3, fix A): new requests are answered 503 "the bridge is restarting" (agents see it as a plain
   error and try again later); every running job stops at its next step boundary, never part-way through a write
   (requests already in flight get up to 10 seconds), and is left queued: it **continues by itself** when the service
   starts, its checks run again before its first write. A job parked for budget keeps its time; one waiting for your
   approval or a pack version keeps waiting. Every budget, lock and maintenance wait ends at once. It normally takes a
   second or two, at most about 18 seconds (a watchdog exits at 25); the unit's `TimeoutStopSec=75` is only a cushion.
   The journal shows `stopped for a restart` with the time it took and how many jobs were parked. (The admin API could
   drain without stopping, but it accepts only your browser session and a script has none; see ADR 0015. For a gentler
   hand-over, press _Drain_ on the dashboard's Writers page before you start.)
4. Takes a **`pre-deploy` backup** of the database (kept: the newest 5), as `lkbridge`, with the new release's
   `backup.sh`: a single-step copy (`VACUUM INTO`), `PRAGMA quick_check` on the copy (the nightly keeps the full
   `integrity_check`), compressed with `pigz` on every core ([Backups and restore](#backups-and-restore)).
5. **Switches** `/opt/lk-bridge/app` to the new release: one rename of a new link over the old one (atomic), recorded in
   `/opt/lk-bridge/releases/HISTORY`. Then, as `lkbridge`, the **database migrations**; then the unit, if it changed.
6. **Starts** the service (as `lkbridge`, through sudo) and waits up to 60 seconds for `/healthz`.
7. Runs `healthcheck.sh` as `lkbridge` (with the permission checks), keeps the **newest three releases** (the running
   one and the two that ran most recently before it) and removes older ones, prints where the time went and
   **`DEPLOY SUCCEEDED`** or **`DEPLOY FAILED`**.

Every step prints its time as it ends (`  fetch: 1.2 s`, `  install: 0.0 s (reused: …)`, `  build (server): 5.1 s`, …,
`  backup: 9.8 s (copy 2.4 s, check 0.6 s, compress 6.5 s)`, `  switch: 0.0 s`, `  migrations: 0.4 s`,
`  start (to /healthz): 3.2 s`), and the deploy ends with a table of them and one line for the downtime:

```
The bridge was down for 14.6 s (stop 1.1 s, backup 9.8 s [copy 2.4 s, check 0.6 s, compress 6.5 s], switch 0.0 s, migrations 0.4 s, start 3.3 s).

==================== DEPLOY SUCCEEDED ====================
Now running 1a2b3c4d5 (was 0f9e8d7c6; built while the old version ran).
To go back: sudo /opt/lk-bridge/bin/deploy.sh --previous   (switches back to 0f9e8d7c6, already built)
```

(The figures are an example.) If a step fails **before the switch**, the old version is still running, or is started
again if the backup had already stopped it; nothing was switched. If it fails **after the switch** and before the
start, the service stays **stopped** and the message gives the exact commands (`--previous` switches back). If only a
check **after** the start fails (the health check), the new version keeps running and the message says so.

Options: `--previous` (switch back to the release that ran before; see [Rollback](#rollback)), `--current` (deploy the
build checkout's commit without fetching), `--force`, `--local-health` (skip the public checks), `--no-sync-env` (stop
instead of updating the env file), `--no-update-self` (stop instead of installing the release's deploy scripts; leave
the units alone), `--yes` (answer the question asked when GitHub cannot confirm the release). `--sync-env` and
`--update-self` are what a plain deploy does already; they matter only with `--current` or `--previous`.

**The systemd unit.** If `/etc/systemd/system/lk-bridge.service` differs from the release's `deploy/lk-bridge.service`,
it is confirmed with GitHub with the scripts (above). Just before the service is started again (after the migrations,
so a deploy that fails earlier leaves the unit as it was), the deploy backs the installed unit up as
`lk-bridge.service.bak.<UTC time>` beside it, installs the release's (`root:root`, `0644`), prints one line for it,
adds its difference to the `.diff` file, and runs `systemctl daemon-reload`; the deploy's own start then uses the new
unit. If the code is already at `origin/main` but the unit differs, the service is still restarted to apply it. A unit
that is not installed is not installed by the deploy. With `--no-update-self` (or `--current` or `--previous`) the
script only warns at the end.

### If the deploy raises the alarm

`ALARM: the release in the checkout is not exactly GitHub's main` means a file root was about to install, or the commit
itself, is not what GitHub has. The lines above it say which (`MISMATCH deploy/lib.sh: GitHub has blob …, the checkout
gave blob …`, or `GitHub's main is …, but the commit being deployed is …`). Nothing was installed or changed and the
service was not touched.

1. If someone pushed to `main` in the last minute, the checkout and GitHub may simply have crossed: run the deploy again.
2. Otherwise treat the checkout as suspect: it belongs to `lkbuild`, and code that ran during a build (a dependency's
   install script, say) could have changed what git shows there. Do not install anything from it by hand. Look, as
   `lkbuild` (read-only commands):

   ```bash
   sudo -u lkbuild git -C /opt/lk-bridge/build status
   ```

   ```bash
   sudo -u lkbuild git -C /opt/lk-bridge/build remote -v
   ```

   ```bash
   sudo -u lkbuild git -C /opt/lk-bridge/build replace -l
   ```

   ```bash
   sudo -u lkbuild git -C /opt/lk-bridge/build fsck
   ```

   `remote -v` must name GitHub's repository (`git@github.com:Airwolf1221/LK-Bridge.git`, as cloned in step 7);
   `replace -l` must print nothing.

3. Re-clone the build checkout (as in step 3, into `/opt/lk-bridge/build`, with the old one moved aside for
   inspection; then build it once as in step 5), then deploy again. If it alarms on a
   fresh clone, stop and look at GitHub's `main` itself before going further.

**Env drift warnings (chunk 8).** `healthcheck.sh` still compares the env file with the checkout's `deploy/env.template`
by name and prints a `WARNING:` line (never a value; never a failure) for each difference; since v2 A1 the project
variables follow their own rules there too. `deploy.sh` no longer prints these warnings: it runs env-sync against the
release being deployed instead (above).

The sudoers file, the Caddy block and the backup unit and timer are **not** updated by `deploy.sh` (the main unit
`lk-bridge.service` is, as are the off-site units: above). If a release changes one, the
script warns after a successful deploy ("… differs from deploy/…"); an administrator then repeats step 8 (and
`sudo systemctl restart lk-bridge`) or step 10 for that file. To upgrade Node:
`sudo NODE_VERSION=v24.x.y /opt/lk-bridge/app/deploy/install-node.sh`, then `sudo systemctl restart lk-bridge`.

## Updating the env file

`/etc/lk-bridge/lk-bridge.env` is kept in step with each release's `deploy/env.template` by **env-sync** (OPS1,
[ADR 0024](adr/0024-env-sync.md)), so nobody edits secrets by hand except to paste one only they have. Every deploy
checks it (`--check`, above); you can also run it on its own (🔒 sudo):

```bash
sudo /opt/lk-bridge/bin/env-sync.sh --check
```

```bash
sudo /opt/lk-bridge/bin/env-sync.sh
```

The first only reports (exit status 0 in step, 1 changes needed, 2 error). The second shows the same summary and asks
before it writes. Each variable in the template carries a marker that says what env-sync may do when your file lacks it:

| Marker                | What env-sync does when the variable is missing                                                                                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@default`            | adds it with the template's value and comment                                                                                                                                                                                       |
| `@generate:<enc>:<n>` | adds it with a new random value (`SESSION_SECRET`, `JWT_SIGNING_KEY`, `SECRETS_MASTER_KEY`), and fills a blank line in; never shown. A new `SECRETS_MASTER_KEY` is refused while the database holds secrets sealed with the old one |
| `@secret`             | adds a commented-out placeholder and prints **`ACTION NEEDED: fill in X`**; it never invents one                                                                                                                                    |
| `@optional`           | adds it commented out, with its default                                                                                                                                                                                             |
| (no longer listed)    | a variable your file sets that the template no longer lists is commented out with a dated note; never deleted                                                                                                                       |

A value already in your file is **never changed** (only `--migrate-projects`, below, moves the key to its new name;
OPS2's `--retire-imported-keys` comments out values the bridge keeps in its encrypted store, and `--rotate-master-key`
moves the master key aside: [Managing projects from the dashboard](#managing-projects-from-the-dashboard-ops2)). The
summary names variables only, never a value: not one it read, moved or generated. Before writing, it makes a backup
beside the file (`lk-bridge.env.bak.<UTC time>`, same owner, group and mode), writes the new file beside it and renames
it over the old one, keeping `root:lkbridge 0640`. Then it runs the bridge's own configuration check as `lkbridge`; if
the edit made the file invalid, it puts the backup back and says so. Restart to use the new settings
(`sudo systemctl restart lk-bridge`); a deploy does that for you.

**ACTION NEEDED.** For a secret only you can supply, env-sync adds a commented-out line at the end of the file, for
example `# LK_PROJECT_ARKONA_API_KEY=`. Open the file with `sudoedit /etc/lk-bridge/lk-bridge.env`, remove the `# ` and
paste the value after the `=`. A required secret stops every deploy until it is filled in; an optional one (the TOTP
secret, say) stops only the deploy that first adds its placeholder.

Old backups are not removed automatically; once a change has proved itself, delete the ones you no longer need (🔒 sudo):

```bash
sudo ls -l /etc/lk-bridge/
```

## Backups and restore

- **What:** `lk-bridge-backup.timer` runs `deploy/backup.sh nightly` at **04:15 Europe/London** (a missed run happens
  after the next boot). `VACUUM INTO` takes a consistent copy in one step while the bridge is running (OPS4: the old
  `sqlite3 .backup` copied in small steps and started again whenever the bridge wrote, so under a busy writer it could
  run for minutes), the copy must pass `PRAGMA integrity_check`, and it is compressed with **`pigz`** (gzip's format at
  gzip's default level, on every core; `gzip -6` on one core, saying so, when pigz is not installed) to
  `/var/lib/lk-bridge/backups/nightly-<UTC time>.db.gz` (mode 0600). The **newest 14** are kept. Each run prints how
  long the copy, the check and the compression took. `deploy.sh` adds `pre-deploy-…` copies (newest 5, separate, so
  deploys never push out nightlies), checked with the quicker `PRAGMA quick_check` (the structure, without matching
  every index to its table; the bridge is stopped while it runs, and the nightly's full check follows the same night).
  v2 E4: each off-site copy run starts with `backup.sh offsite` (`offsite-…` copies, newest 3, separate again), so the copy
  on Google Drive always carries a database as new as its snapshot store; a failure is noted on the run and the store is
  still copied. The off-site verify and `offsite-restore.sh` take the newest copy of any of the three labels.
- **The wiki's database (BACKUP-1).** Each run copies `wiki.db` the same way, as `wiki-<label>-<UTC time>.db.gz`. The two
  databases are copied a moment apart, one after the other. That is harmless, as neither points into the other, but a
  restore should use the bridge's and the wiki's copies **from the same run** (they carry the same time in their names).
  `bridge.db` records that this installation has a wiki (since the BACKUP-1 deploy, at each start). When it does and
  `wiki.db` is missing, `backup.sh` still copies the bridge's database, then prints an **ERROR** and exits non-zero (the
  Overview shows it as an off-site warning), and the bridge **refuses to start** rather than create an empty wiki, saying
  what is missing, that nothing was changed, and where the restore steps are. Only if you want an empty wiki on purpose:
  stop the bridge, run `sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run wiki:start-empty` (it clears the
  record and says so), and start it again.
- **The disk (BACKUP-1).** The Overview shows a disk line beside the off-site health when free space where the databases
  live is low: **amber** below `DISK_WARN_GB` (10 GB, on the Settings page), **red** below the larger of 2 GB and twice
  the two databases' size, roughly what one night's backup needs while it runs. Other programs share the disk, so it can
  fill without the bridge being the cause. The bridge logs it too, at most once a day.
- **Check:**

  ```bash
  systemctl list-timers lk-bridge-backup.timer --no-pager
  sudo journalctl -u lk-bridge-backup -n 20 --no-pager
  sudo ls -lh /var/lib/lk-bridge/backups/
  sudo systemctl start lk-bridge-backup.service        # a backup right now
  ```

- **Off the server:** v2 E1b copies these backups and the snapshot store, encrypted, to Google Drive every night
  ([Off-site copy to Google Drive](#off-site-copy-to-google-drive-v2-e1b)). Without it, copy them somewhere else now and
  then from your own computer (`scp` or `rsync` of `/var/lib/lk-bridge/backups/`, with `sudo`). They hold token hashes,
  the encrypted secret store and the proposals and journal data: treat them as sensitive.
- **Test a backup without touching production** (as `lkbridge`):

  ```bash
  sudo -u lkbridge sh -c 'gunzip -c /var/lib/lk-bridge/backups/<file>.db.gz > "$HOME/restore-test.db" && sqlite3 "$HOME/restore-test.db" "PRAGMA integrity_check; SELECT count(*) FROM schema_migrations;"; rm -f "$HOME/restore-test.db"'
  ```

- **Restore** (the bridge must be stopped; this replaces the live database, and anything written since the backup is
  lost). `restore.sh` (chunk 8) does the steps below in the safe order and is covered by a test
  (`test/unit/backup-restore.test.ts` backs up a live WAL database, restores it, and checks it):

  ```bash
  sudo systemctl stop lk-bridge
  sudo ls -l /var/lib/lk-bridge/backups/                                              # choose the file
  sudo -u lkbridge /opt/lk-bridge/app/deploy/restore.sh /var/lib/lk-bridge/backups/<file>.db.gz
  sudo systemctl start lk-bridge
  sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh
  ```

  It refuses while the service is running; unpacks the backup and checks it (`integrity_check`, and that it is a bridge
  database) **before** touching anything; moves the current `bridge.db` **and** its `-wal` and `-shm` files into
  `/var/lib/lk-bridge/restore-aside-<UTC time>/` (a stale `-wal` next to a restored database would corrupt it); then puts
  the backup in place with mode 0600. Nothing is deleted: remove the `restore-aside-…` directory when you are sure. A
  backup from an older release is fine: the bridge applies the missing migrations when it starts.
  BACKUP-1: after the bridge's database alone, if the wiki's is missing, it says so and gives the `restore.sh --wiki`
  command for the wiki's copy of the same run.

## Archiving LegendKeeper's history (OPS4, once) ✋

Since OPS4 ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)) the nightly full LegendKeeper snapshot no
longer runs (LegendKeeper is frozen); the last full one is kept, whatever the snapshot retention says. LegendKeeper's
history (jobs finished before the switch-over, the write journal, final proposals, appraisals and audits, and every
snapshot but the kept one) moves once out of `bridge.db` into an archive file beside the backups. Once only, after the
first OPS4 deploy, with the bridge **running**. Avoid 04:30 to 05:00, when the snapshot retention runs.

1. See what will go, changing nothing (🔒 sudo; a few seconds):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run db:archive-lk -- --dry-run
   ```

   It lists each table's rows and megabytes, and the snapshot kept for each project.

2. Archive (🔒 sudo; allow 5 to 10 minutes; the bridge keeps serving throughout):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run db:archive-lk
   ```

   It prints one line per phase with its time (selection, copy, check, compression, record, then the deletion with
   rows and MB per table, and the space given back) and ends with `ARCHIVE DONE: /var/lib/lk-bridge/backups/lk-archive-<date>.db.gz`.
   The copy is checked (`integrity_check`, and row for row) and read back before anything is deleted; the deletion
   keeps the database's foreign keys on and checks them at the end.

3. If its last phase says the database has no incremental auto-vacuum, run the `npm run db:vacuum` command it prints,
   once, with the bridge stopped, as in [Reclaiming the database's space](#reclaiming-the-databases-space-ops2-); it
   says how long to expect. The live database has had incremental auto-vacuum since OPS2, so normally nothing more is
   needed: `bridge.db` should end at about 450 to 550 MB.
4. The next off-site copy sends the file to `archives/` on Drive and keeps it there. Keep the local file until that copy
   has succeeded (the Off-site page).
5. If the run stops part-way, run step 2 again: it continues from its record. After it has finished, it says "Already
   archived" and changes nothing.

The Jobs and Maintenance pages, the LegendKeeper-era pages and `bridge_info` then name the archive file; opening an
archived job, proposal or journal entry says it is in the archive.

## Reclaiming the database's space (OPS2) ✋

Since OPS2 ([ADR 0112](adr/0112-ops2-the-database-stops-growing.md)) the nightly `database-prune` (03:50 London, after
the journal prune) deletes old budget samples, the payloads of old finished jobs that wrote nothing and the pages of
old retag audit runs, and reports each on the Maintenance page's **Database** card (table, rows, space). Deleting rows
does not shrink a SQLite file: the space goes on its free list and is reused. To give it back to the disk, the database
must use **incremental auto-vacuum**. A database made by this release has it; an existing one needs **one full
VACUUM, with the bridge stopped**. The card shows "auto-vacuum none" in amber until then.

Do it **after the first nightly prune** (or after **Run now** on `database-prune`), so the VACUUM also compacts what
the prune freed. It rewrites the whole file: on the 2.1 GB database of 13 December, allow a few minutes (roughly a
minute or two per GiB; the command prints the time taken).

1. A fresh backup first (the nightly one is fine if it is from today):

   ```bash
   sudo systemctl start lk-bridge-backup.service
   ```

2. Pause the off-site copy, so its timer cannot start a copy (which opens the database) while the VACUUM needs it to
   itself (OPS3, [ADR 0115](adr/0115-ops3-flagless-deploys-and-processes-that-tell-the-truth.md); on 14 December the
   vacuum was refused because an off-site run held the file). The path unit goes too: it starts a run when the
   dashboard asks for one.

   ```bash
   sudo systemctl stop lk-bridge-offsite.timer lk-bridge-offsite.path
   ```

   Then check no copy is already under way:

   ```bash
   systemctl is-active lk-bridge-offsite.service
   ```

   `inactive` is what you want. `active` means a copy is running: wait for it to finish
   (`sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh status` shows it) rather than stop it, then check again.

3. Stop the bridge, and check the vacuum can run, changing nothing (it says the file's size, whether anything has the
   database open, and the free disk it needs: the file's size where the database is and where SQLite writes its
   temporary copy, twice that when both are the same disk):

   ```bash
   sudo systemctl stop lk-bridge
   ```

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent db:vacuum -- --db /var/lib/lk-bridge/bridge.db --dry-run
   ```

4. Vacuum. It prints each step, a line every 30 seconds while it works, then the time taken and the size before and
   after. It refuses, changing nothing, while anything (the bridge, an off-site copy, a `sqlite3` shell) has the file
   open, or when the disk is short; then it says what to do. A refusal names each process it can see holding the file
   (pid, user, command, and whether it is running or frozen, with the command that ends a frozen one) and passes on
   SQLite's own error. If the temporary copy's disk is short, point `SQLITE_TMPDIR` at a directory on a disk with room
   (for example `SQLITE_TMPDIR=/var/lib/lk-bridge/tmp`, made by `lkbridge` first). Choose a time clear of the nightly
   backup (04:15): it would wait for the database, or fail and say so.

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent db:vacuum -- --db /var/lib/lk-bridge/bridge.db
   ```

5. Start the bridge and check the card says **auto-vacuum incremental**:

   ```bash
   sudo systemctl start lk-bridge
   ```

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh
   ```

6. Restart the off-site copy's timer and path unit, and confirm both are running again. Do not skip this: with the
   timer stopped, no copy goes to Drive at all.

   ```bash
   sudo systemctl start lk-bridge-offsite.timer lk-bridge-offsite.path
   ```

   ```bash
   systemctl is-active lk-bridge-offsite.timer lk-bridge-offsite.path
   ```

   It must print `active` twice. Anything else: `sudo systemctl status lk-bridge-offsite.timer` says why.

From then on each prune is followed by an incremental vacuum that gives the freed pages back in small steps, and the
card's **Vacuum** line says how much. A failed VACUUM is rolled back by SQLite (the database is as it was). A database
**restored from a backup taken before this** is back to "none": run the steps again. The off-site copy and the
nightly backup need nothing: they copy whatever mode the file has.

**What is kept, and the settings** (Settings page; each applies at the next start): `BUDGET_SAMPLE_RETENTION_DAYS`
(14; at least 2, since the Budgets page charts 48 hours at most), `RETAG_RUNS_KEPT` (3 per project; the latest always,
and any run an open reconciliation or a batch being proposed or run names). Finished jobs follow the write journal's
own `JOURNAL_RETENTION_DAYS` and `JOURNAL_MAX_BYTES`, unchanged; a job that wrote anything keeps its payloads (Revert,
Review and the proposals read them), as does any job that is running, paused, resumable, uncertain, unreviewed or still
in the journal. The card shows the journal's size against its cap, for you to decide on it.

## Wiki images (W2b) ✋

[ADR 0108](adr/0108-w2b-images-backups-and-import-refinements.md). The wiki's images are files on this server, one
per fingerprint: WebP at quality 90, or the WebP LegendKeeper held, byte for byte. They live in `WIKI_IMAGE_DIR`
(default `/var/lib/lk-bridge/wiki-images`), as `<aa>/<bb>/<sha256>.webp` (the first two pairs of hex digits of the
file's SHA-256), files 0640 and folders 0750, group `lkbridge`. The wiki import wrote the first of them (it went in
W7a.3, [ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)); new ones come by the art import (`wiki_image`
and the Gallery page). A file is never changed afterwards.

Signed-in readers' browsers ask for `/wiki-images/<aa>/<bb>/<sha256>.webp`. Only the owner's live session gets an
image (no session: 401; a request from another site: 403; anything but an exact fingerprint path: 404). The answer
carries `Cache-Control: private, max-age=31536000, immutable` and the fingerprint as its ETag, so a browser fetches each
image once.

### Who sends the bytes

> **The owner's ruling of 12 December 2026 ([ADR 0109](adr/0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md)):
> the bridge sends the images (the default). The Caddy arrangement below is not used, because it would mean adding
> Caddy to the `lkbridge` group and loosening the permissions on `/var/lib/lk-bridge`. It is kept here for reference
> only.**

- **`WIKI_IMAGE_SERVING=bridge` (the default):** the bridge checks the session and sends the file itself. Nothing to set
  up.
- **`WIKI_IMAGE_SERVING=caddy`** (not used; see above)**:** the design wanted images "served straight from disk by the web server, not through
  Node". The bridge still checks every request (so images stay private), but answers only an empty 200 with
  `X-Wiki-Image: granted`; Caddy then sends the file from disk. The steps, in this order:

  1. Back up the Caddyfile, as in [the Caddy site block](#10-the-caddy-site-block):

     ```bash
     sudo cp -a /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%Y%m%d-%H%M%S)"
     ```

  2. `sudoedit /etc/caddy/Caddyfile` and paste the lines of `/opt/lk-bridge/app/deploy/Caddyfile.wiki-images` (the
     comments may go) inside the `lk.ottomoons.co.uk` block, **above** its `reverse_proxy 127.0.0.1:8787 { … }`. The
     block then reads:

     ```diff
      lk.ottomoons.co.uk {
     +	reverse_proxy /wiki-images/* 127.0.0.1:8787 {
     +		@granted header X-Wiki-Image granted
     +		handle_response @granted {
     +			root * /var/lib/lk-bridge
     +			copy_response_headers {
     +				include Cache-Control
     +			}
     +			file_server
     +		}
     +	}
      	reverse_proxy 127.0.0.1:8787 {
      		flush_interval -1
      	}
      }
     ```

     (`root` is the folder that holds `wiki-images`: change it only if `WIKI_IMAGE_DIR` is not the default.)

  3. Let Caddy read the images (group `lkbridge`, and passage through the data folder; it still cannot list that folder
     or read anything else in it, all of which is 0600):

     ```bash
     sudo usermod -aG lkbridge caddy
     sudo chmod g+x /var/lib/lk-bridge
     ```

  4. Check the file and **restart** Caddy (a reload does not pick up the new group):

     ```bash
     sudo -u caddy caddy validate --config /etc/caddy/Caddyfile
     sudo systemctl restart caddy
     sudo journalctl -u caddy -n 30 --no-pager
     ```

  5. Tell the bridge, with `sudoedit /etc/lk-bridge/lk-bridge.env`: `WIKI_IMAGE_SERVING=caddy`, then
     `sudo systemctl restart lk-bridge`.

  6. Check: `curl -sI https://lk.ottomoons.co.uk/wiki-images/00/00/0000000000000000000000000000000000000000000000000000000000000000.webp`
     answers 401 (no session), and a page with images loads them in your signed-in browser (its network panel shows
     the images with `Cache-Control: private, max-age=31536000, immutable`).

  To go back: `WIKI_IMAGE_SERVING=bridge` and restart the bridge. The Caddy lines may stay: without the grant header
  Caddy passes the bridge's answer through unchanged. (Or restore the `.bak-…` copy and restart Caddy.)

### Images no snapshot holds yet (W2b.1)

> **Retired.** The **Wiki** page and **Catch up now** went in W4f, and the shadow sync and the import in W7a.3
> ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): the wiki is primary, and an image comes in by the art
> import. The section is kept as history.

[ADR 0109](adr/0109-w2b1-page-type-image-ruling-and-image-budgets-on-change.md). An image added in LegendKeeper after
the last full snapshot has no bytes in the snapshot store: change snapshots never download images. The import lists it
as missing ("this run cannot fetch it"); the command line never fetches. The running bridge does, through the
governor (P4, paced and budgeted like any other read), in two ways:

- **By itself**, when a change snapshot takes the page the image is on (the shadow sync re-imports that page and
  fetches its missing images). An image whose page changed _before_ the wiki's first import waits until the page
  changes again: that is why the Bailu and Chengyuan images of 12 December 2026 stayed missing.
- **At once, when you ask** (no snapshot needed): the dashboard's **Wiki** page (Repository group), **Catch up now**
  ([ADR 0111](adr/0111-ops1-operations-that-report-what-they-are-doing.md); it replaces the two browser-console lines
  this section gave until 13 December 2026). The bridge imports the wiki again from the snapshots it has (unchanged
  pages are skipped, so this is quick) and fetches every missing image. While it runs, the page shows its progress
  (pages and images done, of the total) and, when it ends, its result in one sentence ("4 revisions written; 3 images
  fetched; no image is missing."), without a reload. The same page says, at any time:
  - whether the shadow sync is on, when it last ran, from which snapshot, and how that run ended;
  - what is waiting: pages from change snapshots taken since the last run that wrote, and missing images;
  - the image completeness summary (the quick check: files present, not re-hashed), with a link to the full report
    (`/api/admin/wiki/images?project=arkona`, which re-hashes every file and takes longer).

  It needs `WIKI_ENABLED`, `WIKI_SHADOW_SYNC` and `WIKI_IMAGE_DIR` on the running bridge, and the first import done
  into the bridge's own wiki file (`WIKI_DB_PATH`), not a scratch copy. When one of these is missing the page says
  which, and what to do, and **Catch up now** is greyed out. A second press while a catch-up is queued or running does
  not queue another. The last catch-up's result is kept until the bridge restarts; the last run (of any kind) is read
  from the wiki's own record and survives a restart.

The alternative is a full snapshot (`POST /api/admin/snapshots/full`, which downloads every image) followed by
`npm run wiki:import`, which then takes the bytes from the snapshot store.

### Backups of the wiki

- `deploy/backup.sh` copies the wiki's database too, when it exists (`WIKI_DB_PATH`, default `wiki.db` next to the
  bridge's): the same single-step copy, check, compression and retention, as
  `/var/lib/lk-bridge/backups/wiki-<label>-<UTC time>.db.gz`, refused unless the copy is the wiki's (its SQLite
  `application_id`). The nightly timer's unit reads no env file, so if `WIKI_DB_PATH` is not the default, add
  `Environment=WIKI_DB_PATH=…` to `lk-bridge-backup.service` with `sudo systemctl edit lk-bridge-backup`.
- The images are not copied into `backups/` (they never change). Each off-site run copies the new ones to Drive
  (`wiki-images/` in the encrypted copy) with `--ignore-existing`: **each image goes off-site once**, never again.
- FB-140 part 2 (ADR 0162 amendment 1): an image deleted for good (its wait in the bin over) goes from Drive too. The
  bridge leaves the off-site runner a `delete_images` request of fingerprints; the runner checks each again (on
  `deleted-images.json`, its file gone from the image folder), sends the list to `wiki-images/deleted-images.json`
  first, and deletes that one file (`rclone deletefile`, past Drive's bin) from the current folder only. Expect, in
  the runner's journal (`journalctl -u lk-bridge-offsite`), counts and never a name: "Images deleted for good: N to
  remove from Drive." when a request arrives, then "Images deleted for good: N removed from Drive, N already gone, N
  failed (tried again at the next run)." A copy run's message adds "Removed N image(s) deleted for good from Drive."
  The first run after this release also removes the images deleted for good before it (they are on the list). A
  failure is tried again by every copy run; the Gallery's Bin shows each image's state ("Removed from Drive on
  <date>", "Waiting for the next off-site run", or the error). An older Drive folder you kept is never touched.
- **Test a wiki copy without touching production** (as `lkbridge`): it should print `ok`, `1464551729` and a count.

  ```bash
  sudo -u lkbridge sh -c 'gunzip -c /var/lib/lk-bridge/backups/wiki-<file>.db.gz > "$HOME/wiki-test.db" && sqlite3 "$HOME/wiki-test.db" "PRAGMA integrity_check; PRAGMA application_id; SELECT count(*) FROM image_files;"; rm -f "$HOME/wiki-test.db"'
  ```

- **Restore** the wiki (the bridge stopped; this replaces the live wiki file):

  ```bash
  sudo systemctl stop lk-bridge
  sudo -u lkbridge /opt/lk-bridge/app/deploy/restore.sh --wiki /var/lib/lk-bridge/backups/wiki-<file>.db.gz
  sudo systemctl start lk-bridge
  ```

  Before touching anything it checks the copy (`integrity_check`, the wiki's `application_id`) and that **every image
  the wiki refers to** is in `WIKI_IMAGE_DIR` and hashes to its name; one missing or damaged image stops it ("N of the
  wiki's T images are missing and C damaged … Nothing was changed."). Pull the images from Drive first in that case
  (below). Then `wiki.db` and its `-wal` and `-shm` move to `restore-aside-<UTC time>/` and the copy goes in place.

  FB-140 (ADR 0162): an image deleted for good on purpose is listed in `deleted-images.json` in the image folder. A copy
  older than the deletion still records it: the restore passes over it and says so ("… and whole; N deleted for good
  on purpose (deleted-images.json) passed over."). At the next start the bridge deletes it again (logged as "wiki
  images: images deleted for good, put right after a restore"), and the pages that showed it read "Deleted image:
  <name>". An image that is missing and not listed still stops the restore.

### The restore rehearsal (scratch, touches nothing live)

Do it once after W2b is deployed and the first off-site run with the wiki has finished, and again whenever the backup
format changes. It writes only into a new folder under `/var/lib/lk-bridge/offsite-restore/`:

1. Pull and check everything from Drive into a scratch folder:

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite-restore.sh --dest /var/lib/lk-bridge/offsite-restore/rehearsal-$(date -u +%Y%m%d)
   ```

   It pulls the snapshot store, the newest bridge database copy, `wiki-images/` and the newest wiki copy; checks every
   snapshot object and manifest, both databases (`integrity_check`; the wiki's `application_id`), and that every image
   the wiki copy refers to was pulled and hashes to its name. It prints each finding, and on success the commands that
   would move the files into place: **do not run them** in a rehearsal.

2. Compare with the live wiki (read-only):

   ```bash
   sudo -u lkbridge sqlite3 /var/lib/lk-bridge/offsite-restore/rehearsal-<date>/wiki.db "SELECT count(*) FROM image_files; SELECT count(*) FROM entities;"
   sudo -u lkbridge sqlite3 /var/lib/lk-bridge/wiki.db "SELECT count(*) FROM image_files; SELECT count(*) FROM entities;"
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:images -- --wiki /var/lib/lk-bridge/offsite-restore/rehearsal-<date>/wiki.db --images /var/lib/lk-bridge/offsite-restore/rehearsal-<date>/wiki-images
   ```

   The counts match the live wiki as of the copy's time (newer images arrive with the next run), and the completeness
   report on the restored copy reads clean.

3. Remove the scratch folder: `sudo rm -rf /var/lib/lk-bridge/offsite-restore/rehearsal-<date>`.

Record the date and the counts in the deploy log.

## The trial wiki (W3a; deleted in W4f) and the round trip

[ADR 0113](adr/0113-w3a-agents-write-the-wiki-through-revisions.md) gave agents a **trial wiki** to write to while the
live wiki was a shadow of LegendKeeper. W4f ([ADR 0135](adr/0135-w4f-the-dashboard-and-reader-tidied-for-primary.md))
deleted it: the wiki is primary and agents write to it. The first start after the W4f deploy (after the deploy's
pre-deploy backup) deletes the trial's file and its `-wal` and `-shm` once, logging their size:

```text
wiki upgrade: the trial wiki’s file deleted (W3a’s copy for trying changes; the wiki is primary) {"files":1,"bytes":…,"megabytes":…,"deleted":["/var/lib/lk-bridge/wiki-trial.db (… bytes)"]}
```

and never clones one again. `WIKI_TRIAL_DB_PATH` is gone from the settings: if the env file still holds it, the deploy
says so (a name no longer in the template); remove the line by hand (the bridge never writes the env file). The
dashboard's clone and discard, `npm run wiki:clone` and every tool's `wiki` argument are gone.

The same start runs W4f's other once-only pass after migration 0021: it gives the character type its `pronouns` field
(one revision by the import, on Review with Revert) and logs

```text
wiki upgrade: the character type given pronouns, a dated fact of each life {"wikis":1,"added":1,"had":0}
```

No pronoun is written: agents record them from the prose. Neither pass needs a re-import.

- **Check the Markdown round trip on a whole wiki** (read-only; it opens the file with `query_only` and refuses one
  that is not a wiki or whose migrations lag the code):

  ```bash
  sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent wiki:roundtrip -- --wiki /var/lib/lk-bridge/wiki.db
  ```

  It writes every document as agents read it (`wiki_read`), reads it back, and ends with "Round trip clean: N blocks
  in N documents all come back identical (N ms)." or "Round trip: N of M blocks … do not come back identical", listing
  each with a short diff (`--limit <n>` lines, `--json` for all of it, `--slug <wiki>` for one wiki). Exit 0 when
  clean, 1 with failures, 2 when it refused the file. Run it after each deploy that touches `src/wiki/markdown.ts` or
  `src/wiki/mdparse.ts`, and before the switch-over.

## One writer per wiki (OPS3)

Every command that writes a wiki file holds a lock beside it while it runs: today `wiki:images` (opening the file may
migrate it). Until W7a.3 ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)) the import, `wiki:shadow`,
the switch-over check and the bridge's own shadow sync and catch-ups took it too; they went with the importer (the clone
into a trial file went with W4f). The lock is `<wiki file>.lock` (for example `/var/lib/lk-bridge/wiki.db.lock`, `0600`), naming the process (its
pid and start time), the command, the host and when it started. The round trip only reads, so it takes no lock; it
says so when the wiki is held, since it reads the wiki as it is at that moment.

A second writer refuses at once (exit status 4), naming the holder and how to end it, for example:

```text
REFUSED: This wiki (/var/lib/lk-bridge/wiki.db) is held by wiki:images --wiki … (pid 81234), frozen since
2026-12-13T22:04:11Z (stopped, e.g. by Ctrl-Z; it started 2026-12-13T21:58:40Z). End it with: sudo kill -TERM 81200
81234 && sudo kill -CONT 81200 81234 (or `fg` then Ctrl-C in the terminal where it was stopped), then run this again.
```

A lock whose process has gone (ended, crashed, or a zombie left by a frozen parent) is taken over with a note naming
what had held it. Never delete a lock file by hand while its process is running.

Until W7a.3 the import's progress listed its phases at the start and counted the entity phase on its own: `Phase 3 of
6: creating the entities the wiki does not have yet (2,403 to create, in batches of 400)`, then `… creating entities:
400 of 2,403` after each batch, before `… writing subjects: n of N`.

## Rollback

Since OPS4 the newest three releases stay built in `/opt/lk-bridge/releases`, so going back is a switch of the app link,
not a rebuild (🔒 sudo):

```bash
sudo /opt/lk-bridge/bin/deploy.sh --previous
```

It switches back to the release that ran before the current one (the newest other line of
`/opt/lk-bridge/releases/HISTORY` that is still kept), with the same pre-flight, permission and boot checks, the same
drain and `pre-deploy` backup, the migrations (an older release simply has fewer) and the health check. Nothing is built
or installed, and the installed deploy scripts and the env file are left as they are (add `--update-self` or
`--sync-env` to change them). Run it again to go one further back. To move forward again, run `deploy.sh` as usual: the
release for `origin/main` is still built, so it is reused.

To go back to an **older** commit than the kept releases:

```bash
sudo -u lkbuild git -C /opt/lk-bridge/build log --oneline -10                  # find the commit to return to
sudo -u lkbuild git -C /opt/lk-bridge/build checkout --detach <commit>
sudo /opt/lk-bridge/bin/deploy.sh --current --force
```

This builds that commit in the build checkout while the bridge keeps running, then switches to it as a deploy does. To
move forward again: `sudo -u lkbuild git -C /opt/lk-bridge/build checkout main`, then run `deploy.sh` as usual (while the
checkout is on a detached commit, plain `deploy.sh` refuses and says why). A commit from before OPS4 is built with its
own single `npm run build`. The installed copy in `/opt/lk-bridge/bin` is the one that runs, so rolling back to an older
commit still deploys with the two users and the release directories.

**Migrations are not reversed.** If the release you are leaving changed the database schema, an older build may refuse to
start on it. Then restore the `pre-deploy-…` backup taken just before that release (see "Restore"; changes made since
are lost), and deploy the older commit.

Release 1.0.0 (chunk 8) adds one migration, `0201_journal_every_write.sql`: new indexes and one new table, nothing
removed or renamed. An older build runs on a 1.0.0 database unchanged (it ignores the table and indexes), so rolling
back from 1.0.0 needs **no** restore; the journal entries 1.0.0 wrote for non-destructive writes simply stay.

Release 1.0.1 adds one migration, `0500_governor_counters.sql`: one new table (the governor's saved counts), nothing
removed or renamed. 1.0.0 ignores it, so rolling back from 1.0.1 needs **no** restore either. (1.0.1's
`proposal-prune` job deletes old finished proposals; a rollback does not bring them back.)

v2 A1 adds `0600_projects.sql`, which **rebuilds** every table holding LegendKeeper data with a required `project_id`.
Releases before it cannot run on the result, so rolling back from v2 A1 **needs the restore** of the `pre-deploy` backup
taken just before it (put the env file's single-project lines back first: [Moving to several projects
(v2 A1)](#moving-to-several-projects-v2-a1), "Going back").

## Moving to release directories (OPS4) ✋

Once per server. Before OPS4 the bridge ran from `/opt/lk-bridge/app`, the checkout itself, so every deploy stopped it
for the install and the build as well. Since OPS4 ([ADR 0137](adr/0137-ops4-faster-deploys-shorter-downtime.md)) the
checkout lives in `/opt/lk-bridge/build`, each built commit in `/opt/lk-bridge/releases/<commit>`, and
`/opt/lk-bridge/app` is root's link to the running one (the systemd unit is unchanged: it starts whatever the link
points at). `migrate-to-releases.sh` makes the move; it is installed into `/opt/lk-bridge/bin` by the first deploy of
OPS4, confirmed with GitHub like the other deploy scripts, and that deploy then stops and points here.

🔒 sudo, in this order:

```bash
sudo apt install -y pigz
```

(One-time; about 10 seconds. Without it the backups still work, on one core with gzip.)

```bash
sudo /opt/lk-bridge/bin/migrate-to-releases.sh --check
```

Read-only (a second or two): every check, and what it would do. It needs a clean, built checkout owned by `lkbuild` and
room on the disk for one copy of it (about 0.5 GB on the live server: the packages are most of it).

```bash
sudo /opt/lk-bridge/bin/migrate-to-releases.sh
```

1. Makes `/opt/lk-bridge/releases` (`root:root 0755`) and `/opt/lk-bridge/build` (`lkbuild`, 0755).
2. As `lkbuild`, **while the bridge runs**: copies the checkout into `build/` (its history, remote, packages and build
   output; under a minute) and checks the copy is clean and at the same commit.
3. **The switch**, the bridge stopped for a few seconds (the drain and the start): moves `app` to
   `releases/<commit>` (a rename), makes `app` root's link to it, records it in `releases/HISTORY`, starts the bridge
   and waits for `/healthz`. If anything fails in between, the move is undone and the bridge started again as before.
   Then the release's `.git` is removed (a release is not a checkout; the history is in `build/`).
4. Verifies as each user that neither can change the link or `releases/`, that `lkbridge` cannot write the release or
   the build checkout and can read the release, and runs the health check (add `--local-health` if the public checks
   cannot run yet).

It ends `MOVED TO RELEASE DIRECTORIES`. Running it again is safe: it only verifies. Then deploy as usual:

```bash
sudo /opt/lk-bridge/bin/deploy.sh
```

That first deploy after the move runs `npm ci` once in `build/` (the copy carries no record of the last install; seconds
with a warm npm cache, while the bridge keeps running) and copies the packages into the new release; later deploys reuse
them. **To go back to the old layout** (not normally needed): `sudo systemctl stop lk-bridge`, then `sudo rm
/opt/lk-bridge/app && sudo mv /opt/lk-bridge/build /opt/lk-bridge/app`, install the previous release's `deploy.sh` and
`lib.sh` into `/opt/lk-bridge/bin` (step 8), and `sudo /opt/lk-bridge/bin/deploy.sh --current --force`.

## What runs once and what runs each deploy

| Once (by you, 🔒 sudo)                                                                                                | Each deploy (by `deploy.sh`)                                                                    |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `apt install` of `git curl xz-utils sqlite3 pigz openssl ca-certificates dnsutils` (§1)                               | confirms `git`, `sqlite3` and `curl` are there (stops if not); warns if `pigz` is missing       |
| the private Node: `deploy/install-node.sh` (§4; again only to change Node's version)                                  | confirms it is there and root's; never downloads or installs it                                 |
| the users, directories, units, sudo rule and installed scripts (§2, §8)                                               | installs a changed deploy script or unit, once GitHub confirms it                               |
| the move to release directories: `migrate-to-releases.sh` (above)                                                     | builds the release beside the running one and switches to it                                    |
| the archive of LegendKeeper's history: `npm run db:archive-lk` ([below](#archiving-legendkeepers-history-ops4-once-)) | nothing: the nightly LegendKeeper snapshot no longer runs                                       |
|                                                                                                                       | `npm ci` only when `package-lock.json` or Node's version changed; otherwise reuses the packages |

A deploy never runs `apt`, never downloads Node and never runs `install-node.sh`; when something it needs is missing it
stops before anything has changed and prints the one-time command.

## Logs and useful commands

The bridge logs JSON lines (pino) to the journal. Reading the journal needs `sudo` or membership of the
`systemd-journal` group.

```bash
sudo journalctl -u lk-bridge -f                              # follow
sudo journalctl -u lk-bridge -n 200 --no-pager               # the last 200 lines
sudo journalctl -u lk-bridge --since "1 hour ago" --no-pager
sudo journalctl -u lk-bridge -p warning --no-pager           # warnings and errors only
sudo journalctl -u lk-bridge -o cat | grep '"auth '          # sign-in and token events
sudo journalctl -u lk-bridge -o cat | grep -E 'lkb_(rt|ac|pat|cs)_|eyJ[A-Za-z0-9_-]+\.eyJ'   # must print nothing (no secret in the log)
sudo journalctl -u lk-bridge --list-boots | tail -3
sudo journalctl -u caddy -n 100 --no-pager                   # certificates, proxy errors
sudo journalctl -u lk-bridge-backup -n 20 --no-pager         # the nightly backup

sudo systemctl status lk-bridge --no-pager
sudo systemctl restart lk-bridge
sudo systemctl reset-failed lk-bridge                        # after five quick failures systemd stops retrying
systemctl show lk-bridge -p MainPID -p MemoryCurrent -p NRestarts
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run pat -- list
```

Caddy's own log goes to its journal. The bridge's request log keeps paths only (no query strings, no headers): one
`request completed` line per request it serves, at info. Requests for paths it does not serve (the internet scanners
probing `/info.php`, `/actuator/env`, `/wp-login.php`…) get a plain 404 and are logged at **debug** only, so they do not
appear with the default `LOG_LEVEL=info` (chunk 8). Auth events keep their levels.

| Symptom                                                      | Look at                                                                                                                                             |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `502` from the public URL                                    | the bridge is down: `systemctl status lk-bridge`, then its journal                                                                                  |
| Certificate error on the new name                            | DNS not pointing here yet, or ports 80/443 blocked: `journalctl -u caddy`                                                                           |
| Claude cannot connect, "redirect" or "401 without header"    | `healthcheck.sh` (a failing line names the cause); then checklist section 1                                                                         |
| Everyone locked out of sign-in at once                       | the log shows `127.0.0.1` as the client: `TRUST_PROXY` or Caddy's forwarding (checklist 1.7)                                                        |
| Dashboard live data stalls                                   | something is buffering `/api/admin/stream`: the Caddy block must be exactly as shipped (its one `encode` leaves the stream out)                     |
| `deploy.sh` says the checkout has local changes              | something edited files under `/opt/lk-bridge/build`; `sudo -u lkbuild git -C /opt/lk-bridge/build status`, then restore or remove them as `lkbuild` |
| `deploy.sh` says "Run this as root, from the installed copy" | since v1.0.1: `sudo /opt/lk-bridge/bin/deploy.sh` (not `sudo -u lkbridge …`, not the copy in the checkout)                                          |
| a health-check permission line FAILs                         | it names the path and the fix; then run the health check again                                                                                      |

## When the bridge hangs (v3 F6a.1)

Since v3 F6a.1 ([ADR 0061 amendment 1](adr/0061-cr-2026-11-r3-decisions.md#amendment-1-v3-f6a1-25-november-2026-a-hang-names-itself))
a hang names itself in the journal, as warnings (`-p warning` shows them). The thresholds are settings on the Settings
page (General): `SLOW_REQUEST_WARN_MS` (30 s), `SLOW_REQUEST_REPEAT_MS` (60 s), `EVENT_LOOP_LAG_WARN_MS` (2 s) and
`MEMORY_WARN_FRACTION` (0.7 of MemoryHigh). Nothing is stopped or killed by them: they report.

A request still running after 30 seconds (and again every 60 seconds while it runs); for an MCP call, `url` is `/mcp`
and `tool` names the tool. Never a body or a query string:

```text
{"level":40,"time":1795566606786,"component":"engine","kind":"request","method":"POST","url":"/api/admin/reference-types/bulk-accept","runningMs":30000,"msg":"request still running"}
{"level":40,"time":1795566606786,"component":"engine","kind":"tool","method":"POST","url":"/mcp","tool":"arkona_reference_types","runningMs":30000,"msg":"request still running"}
```

The event loop held for longer than 2 seconds, once it is free again: what is running, what finished since the last
sample (the block's likely author), heap and RSS:

```text
{"level":40,"time":1795566618377,"component":"engine","lagMs":6690,"running":[{"kind":"request","name":"POST /api/admin/reference-types/bulk-accept","ms":30000,"method":"POST","url":"/api/admin/reference-types/bulk-accept"}],"finished":[],"memory":{"heapUsedMb":66,"rssMb":1100},"msg":"event loop blocked"}
```

While it is still held, the watchdog thread writes this itself (the main thread cannot), again every 60 seconds; `blockedMs` counts from the main thread's last heartbeat:

```text
{"level":40,"time":1795566707265,"component":"engine","source":"watchdog-thread","blockedMs":2003,"running":[{"kind":"request","name":"POST /api/admin/reference-types/bulk-accept","ms":1547,"method":"POST","url":"/api/admin/reference-types/bulk-accept"}],"memory":{"rssMb":92},"memoryHighMb":1400,"msg":"event loop blocked: the main thread has not answered"}
```

RSS above 70% of the unit's MemoryHigh (read from the bridge's cgroup, `memory.high`), naming what runs (again every
five minutes while it stays above; `memory pressure eased` at info when it drops):

```text
{"level":40,"time":1795566606786,"component":"engine","rssMb":1100,"heapUsedMb":66,"memoryHighMb":1400,"fraction":0.7,"running":[{"kind":"request","name":"POST /api/admin/reference-types/bulk-accept","ms":30000,"method":"POST","url":"/api/admin/reference-types/bulk-accept"}],"msg":"memory pressure: RSS above 70% of MemoryHigh"}
```

At `LOG_LEVEL=debug` each dashboard action and tool call is also logged when it starts (`request started`, `tool call
started`), so a request that never completes is still in the journal. To find them:

```bash
sudo journalctl -u lk-bridge -o cat | grep -E 'request still running|event loop blocked|memory pressure'
```

## Soak test ✋

> **Withdrawn in W7a.2** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): `npm run soak:sandbox` and `deploy/soak-sandbox.sh` are removed; the governor's pacing is retested with W6's sync. Kept below as history.

PLAN §9.7 and §10: about 1,000 writes and a matching mix of reads against the **test world**, through the bridge's real
engine and governor, to show that the pacing holds and LegendKeeper never answers 429. Run it before go-live and after any
change to the governor. It takes about 20 to 25 minutes for 1,000 writes: the governor allows 120 writes a minute, but
stretches to one every 1.2 s (50 a minute) while the hour is on course for more than 3,000 (PLAN §5.2), which a soak
always is after its first minute.

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/soak-sandbox.sh --project test --writes 100   # a quick run first (about 3 minutes)
sudo -u lkbridge /opt/lk-bridge/app/deploy/soak-sandbox.sh --project test                # the full soak, about 1,000 writes
```

- `--project` names a project the bridge serves **and that is marked as a sandbox** (step 12: `npm run projects -- sandbox
test on`); the soak refuses any other, and any key whose own project (from `listProjects`) is not that project's stored
  id. The key is found as for step 12 (the encrypted store first, the env file's key only when nothing is stored); the
  wrapper exports only `DB_PATH` and the env file's path, and nothing prints a key. Note (ADR 0020): this and
  `sandbox-test.sh` still run Vitest and tsx (development tools) as `lkbridge`, which can read the whole env file; run them
  only when you mean to.
- The bridge serves the same project with the same key, so the soak and the bridge share that project's rate budget: run
  the soak while nothing else is using the test project, or a busy bridge would slow the soak and could cost it the
  zero-429 result. Other projects' budgets are not touched. (`--allow-bridge-project`, `LK_SANDBOX_API_KEY` and
  `LK_SANDBOX_PROJECT_ID` are gone since v2 A1.)
- Everything is created under **one** throwaway root resource (`lk-bridge soak <time>`), which is deleted (cascade) at
  the end, whatever happens; if that fails the report names the root to delete by hand in LegendKeeper. It uses its own
  temporary database, never `bridge.db`, and does not need the service stopped.
- The report: total time, the write phase and **writes per minute** achieved, HTTP responses by status, **429 responses
  (target 0)**, retries, budget waits, job steps succeeded or failed, **peak memory** (RSS, V8 heap, buffers) and the
  clean-up. Exit code 0 means PASS (no 429, no failed step, cleaned up). Keep the output for the next review.
- Without the wrapper: `DB_PATH=… LK_PROJECT_TEST_API_KEY=… npm run soak:sandbox -- --project test --writes 100`, or
  `LKB_ENV_FILE=<env file>` in place of the key to find it as the bridge does (from a
  checkout with dependencies installed and a database that has the project marked as a sandbox; never on a shared
  screen).

## Write-scope rehearsal ✋

> **Withdrawn in W7a.2** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): `npm run rehearse:write-scope` and `deploy/rehearse-write-scope.sh` are removed with the LegendKeeper write tools they rehearsed. Kept below as history.

v3 F3.4 ([ADR 0055](adr/0055-write-scope-review-revert-rails.md) decision G), as changed by v3 F12
([ADR 0081](adr/0081-v3-f12-direct-writes-review-safety-net.md)). Before an agent's profile is raised from `propose` to
`write`, rehearse write scope on the **test world**: as a temporary write-scoped agent the script makes the four kinds
of direct write the agents will make, checks through a temporary `propose`-scope connection that the proposal path
still makes a proposal, reverts the four writes as you would from the Review page and reads each target back, and
checks that a delete at scope `write` runs directly with its restorable copy kept first (the safety rails are gone).
Then it cleans up. Run it after deploying F3.4 (and again after F12) and approving the new pack version on the Packs
page. It makes roughly 150 to 250 LegendKeeper requests (about 30 of them writes) and takes a few
minutes.

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/rehearse-write-scope.sh --project test
```

- `--project` names a project marked as a sandbox, as for the soak (step 12); it **refuses** any other, and any key whose
  own project is not that project's stored id. The key is found as for step 12 (the encrypted store first, the env
  file's key only when nothing is stored); the wrapper exports only `DB_PATH` and the env file's path, and nothing prints
  a key. It shares the project's rate budget with the bridge: run it while the test world is quiet.
- **Its own temporary database**, which starts as a **read-only copy** of the project's settings (the AI REPOSITORY, the
  confirmed chronology, the lifecycle indexes), its stored repository tree and its packs from `bridge.db`; nothing is
  ever written to `bridge.db`, no other project is read, and the service need not be stopped. The three temporary
  principals (the agent, at scope `write`; a helper at scope `write` that only makes and removes the throwaway
  chronology event; since F12 a proposer at scope `propose`, for the proposal path) exist in that temporary database
  only.
- **The steps**, each PASS, FAIL, NOTED, INCONCLUSIVE or SKIPPED with its cost: setup (a throwaway page
  `lk-bridge write-scope <time>` at the top of the AI REPOSITORY with a page of three paragraphs and a PROPERTIES sidebar,
  a page to delete, and a throwaway chronology event dated like the first dated row of the first age); **1** one sentence
  edited (`write_page`); **2** one fact changed (`set_facts`); **3** the chronology event fixed (`update_timeline_event`,
  its row and event in step); **4** a staged image placed (`upload_image`); **5** the proposal path: a package-shaped
  job from the proposer at scope `propose` captured as a proposal and rejected (since F12 every pack tool is direct at
  `write`, with no switch; a real package is not sent, since it needs the pack's governance pages, which are in the
  Arkona project, which the rehearsal never reads); **review** the four on the Review queue; **R1 to R4** each reverted
  and read back as it was (R4, the image: not moved or hidden and nothing written to `LK-Bridge staging`; back on the
  Staging page from the bridge's server, and the placed image deleted by the revert's own follow-up job, part of the
  owner's confirmed Revert, its bytes kept first); **delete** a page deleted by the agent at scope `write`, directly,
  with its restorable copy recorded (`delete_copies`) before the delete and the page read back as gone; **cleanup**.
- **Clean-up**: the chronology event is deleted, the throwaway page with everything under it (cascade), and the image's
  asset folder (`lk-bridge write-scope <time>`; the image itself was deleted by R4's follow-up job), and R4's re-staged
  copy is discarded from the Staging page; any proposal still pending is rejected. If
  anything cannot be removed the report says what, to delete by hand in LegendKeeper, and the exit code is 1.
- Exit code: 0 when no step failed (NOTED and SKIPPED are not failures), 1 when one did, 2 when it refused to run.
- Without the wrapper: `DB_PATH=… LK_PROJECT_TEST_API_KEY=… npm run rehearse:write-scope -- --project test` (from a
  checkout with dependencies installed and a database that has the project marked as a sandbox; never on a shared
  screen). It was dry-run against the mock only (test/review/rehearsal-dryrun.test.ts), never against LegendKeeper.

## The block-id sweep's sandbox check (v3 F3.5)

> **Withdrawn in W7a.2** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): the block-id sweep (`assign-block-ids-sweep`) and its check are removed; LegendKeeper is frozen, so no block needs an id. Kept below as history.

✋ v3 F3.5 ([ADR 0056](adr/0056-block-id-sweep.md)). The block-id sweep (`assign-block-ids-sweep`, Maintenance Jobs
page) cannot be enabled until this check has recorded a **PASS for the running bridge version** (or you set the
override on its card). Run it on the **test world** after each deploy that changes the bridge version, before enabling
or re-enabling the sweep. It makes about ten LegendKeeper requests (four or five writes) and takes seconds.

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- assign-block-ids
```

- The same guard as the other sandbox checks (step 12): a project marked as a sandbox, its own key; it refuses anything
  else.
- **What it does.** It writes a throwaway page (`lk-bridge block-ids check <time>`) whose blocks are sent without ids,
  and reads it back. If LegendKeeper gave them ids on the write, the API cannot make a legacy document: the verdict is
  **NOTED** and nothing more is tried (see below). With a legacy document it checks (1) `assignBlockIds` gives every
  block a unique id, (2) the content is unchanged, `unsupported` blocks included, (3) the document's version moves,
  (4) a second call changes nothing. Then it deletes the throwaway page.
- **NOTED: no legacy document to try.** Make a page in the LegendKeeper app's oldest editor form on the test world, or
  name an existing legacy page in a **disposable copy** of a world, and run it again naming that document (it is given
  ids; nothing else is changed):

  ```bash
  sudo -u lkbridge env LKB_BLOCKIDS_DOCUMENT=<resourceId>/<documentId> /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- assign-block-ids
  ```

- **Where the verdict goes.** Unlike the other sandbox checks, it writes ONE row to the bridge's own database (`DB_PATH`,
  table `block_id_sandbox_checks`: the verdict, the bridge version, the project, the details), which is what the sweep's
  prerequisite reads. Everything else uses the check's own temporary database. The service need not be stopped. The
  verdicts are listed on the sweep's card.
- Exit code 0 when nothing failed (NOTED is not a failure, but only a PASS lets the sweep be enabled), 1 when a check
  failed: then do not enable the sweep; send the report.
- It was written and type-checked, never run, in the session that built it.

**After deploying F3.5, in order:** run this check on the test world; on the Maintenance Jobs page, look at the sweep's
candidate count; press **Dry run** and read the list; then enable the job (its card states what enabling it approves).

## v2 phase 0 spike ✋

> **Withdrawn in W7a.2** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): `npm run spike:v2` and `deploy/spike-v2.sh` are removed. Kept below as history.

A one-off check of the assumptions in `docs/PLAN-v2.md` against the **test world** (PLAN-v2, section 6, session 0): the
results settle its "to verify" items before any v2 code is built on them. Run it after deploying this version, send the
report back, then you will not need it again. It makes roughly 100 to 250 LegendKeeper requests (about 35 of them list
the whole project; the asset folder walk is the unknown, one request per folder at most, capped at 600) and takes
about 2 to 5 minutes. Only the first check writes, three or four requests, under one throwaway resource that is
deleted at the end.

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/spike-v2.sh --project test
```

- `--project` names a project marked as a sandbox, as for the soak (step 12); it **refuses** any other, and any key whose
  own project is not that project's stored id. The key is found as for step 12 (the encrypted store first); nothing
  prints it. It shares that project's rate budget with the bridge (its reads run at the lowest priority, but run it
  while the bridge is quiet).
- **What it writes:** the report on screen (stdout; progress is on stderr), and the same report to
  `/var/lib/lk-bridge/spike/spike-v2-<timestamp>.md`, with the calendar oracle beside it as
  `spike-v2-<timestamp>-oracle.json`. Send back the `.md` file (and the `.json`). Nothing goes to `bridge.db`; the script uses a temporary
  database.
- **Writes:** check 1 creates one resource named `lk-bridge spike <time>` with three children under it, and deletes it
  (cascade) at the end of the check. If the delete fails the report says **NOT DELETED** with the id to delete by
  hand, and the exit code is 1. `--skip 1` makes the whole run read-only.
- Useful flags (after the wrapper's own): `--skip 1,3` leaves checks out, `--sample-lines 80` allows longer samples,
  `--rare-query TEXT` and `--common-query TEXT` choose check 2's queries, and `--root`, `--chronology`, `--main-doc`,
  `--table-doc`, `--timeline-doc` and `--calendar` replace the known test-world ids. `npm run spike:v2 -- --help` lists them
  all. Ctrl-C stops after the current call and still deletes the throwaway resource.
- Exit code: 0 when the report was produced (a FAIL is a finding, not a fault), 1 when the clean-up failed or the report
  file could not be written, 2 when it refused to run.

## Markdown round trip ✋

> **Withdrawn in W7a.2** ([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)): `npm run roundtrip` and `deploy/markdown-roundtrip.sh` are removed with the conversion to LegendKeeper's format. Kept below as history.

PLAN-v2 4.7 and section 7, step 4: every page of a project read, converted to Markdown and back, and checked to come
back identical with an empty write plan. Any page that does not blocks the move to that project until it is fixed.

🔒 sudo (as `lkbridge`)

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/markdown-roundtrip.sh --project arkona --max-pages 20
```

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/markdown-roundtrip.sh --project arkona
```

- `--project` names **any project the bridge has registered** and not removed, sandbox or not (v2 E5 hotfix,
  [ADR 0046](adr/0046-e4-owner-decisions.md)): Arkona is never marked as a sandbox, and the round trip needs no mark,
  because it is **always read-only**, whatever the project's own flags. Its runtime has `LK_READ_ONLY=true`, a governor
  that allows only `listProjects`, `listResources` and `getDocumentBlocks` (any other operation is refused before a
  request), and a transport that sends only GET. It refuses a project that is not registered or was removed, and a key
  whose own project is not that project's stored id. The key is found as for step 12; nothing prints it.
- The report's header says whether the project is a sandbox and that the run was read-only, with the allow-list: for
  Arkona, "**Project: not a sandbox, read-only.**"
- It shares the project's hourly budget with the bridge (about one read per page, plus one per 100 resources for the
  listing), at the lowest priority (P3): agents and jobs go first. Run it while the project is quiet.
- The report is printed and written to `/var/lib/lk-bridge/roundtrip/roundtrip-<timestamp>.md`, with a minimal
  reproduction of each failing page beside it. Exit code 0 when every page passed, 1 when a page failed or could not be
  read, 2 when it refused to run. `--root <resourceId>` checks a subtree; `--list-keep paragraph` lists keep regions.

## Tests and CI (CI1)

The unit and contract tests are about 9 minutes of test time (`test/ci-timings.json`), and the wiki's speed tests
(`npm run test:perf`) about 6 after a world build of 1½ to 2½. GitHub runs the first in four shards and the second in
two `perf` halves balanced by recorded time (`test/ci-perf-timings.json`; LEFT-4), so a whole run takes 5 to 7
minutes when runners are free (`.github/workflows/ci.yml`), at no cost: the repository is public, and standard hosted runners are free for
public repositories. So a coding session does **not** run the suite in its own container
([ADR 0118](adr/0118-ci1-checks-run-on-github-not-in-the-session.md)). It uses two scripts, on a computer or in a session,
never on the server:

```bash
npm run check:quick   # while working: typecheck, eslint and prettier on the files changed against origin/main, then the test files you changed and the tests that depend on your source changes
npm run ci:wait       # after pushing: wait for CI's `check` on HEAD (or `npm run ci:wait <sha>`), then print each job and any failure's log
npm run ci:history    # a failure that looks unrelated: is it a known intermittent failure? (or `npm run ci:history -- <run id | PR number>`)
```

- **`check:quick`** ends by printing what ran and what it left to CI. If the related tests add up to more than 5 minutes
  in `test/ci-timings.json`, only the changed test files run and it says so (CI covers the rest). It exits 1 when a step
  failed. It never runs the whole suite.
- **`ci:wait [sha]`** polls GitHub's REST check runs once a minute, quietly (it needs `gh` signed in and a pushed commit),
  until the job `check` completes. It prints one line per job and the workflow run's address. For each job that failed it
  prints the job's name and the last 60 lines of its log. Exit 0 when `check` is green, 1 otherwise, including after 45
  minutes (`--timeout <minutes>` and `--interval <seconds>` change that). A docs-only change starts no CI run (the
  workflow ignores them), so after five minutes with no runs it says so.
- A failure: read the log tail, rerun only the failing files (`npx vitest run test/path/one.test.ts`), fix, push and wait
  again. A session finishes when `check` is green; it opens the pull request to `main` as a draft, marks it ready for
  review then, and links the run in its report.
- **`ci:history [run id | PR number]`** (FLAKE-2; default: the current branch's newest CI run) reads the failed tests
  in that run's failed jobs (Vitest's and Playwright's logs), then the CI runs of the last seven days (at most 60, every
  attempt): it counts the passes of each job of the same name and reads the logs of its failures (cached in the
  system's temporary folder). For each failed test it prints where else it failed and when, whether the error's first
  line is the same (numbers, ids and times ignored), whether one commit both passed and failed, and a verdict: **known
  intermittent failure** (the same test and error on two other branches, or a pass and a failure on one commit of
  another), **seen once before** (one other branch) or **new here** (treat it as the change's own). A failure a branch's
  next commit fixed for good was that branch's bug and is not counted. It stops after two minutes and says how far back
  it got, and ends with a line to paste in the pull request. Run it before re-running anything; a known intermittent
  failure still gets an issue, never a retry setting or a looser test.
- **`npm run ci` stays** for a person who wants everything on their own machine (typecheck, lint, format, the registry
  and drift checks, the whole suite, the browser tests; see "Browser tests" below for Chromium).

## Browser tests

`npm run test:e2e` drives the real dashboard in Chromium against a real bridge on a **mock** LegendKeeper, with throwaway
secrets (docs/dashboard.md). It does not use the live server or its database, so run it on your own computer, not on the
server (which has no browser and should not get one). Since R4 B19 it is the last step of `npm run ci`, and the GitHub
workflow runs every browser test, so `npm run ci` on your computer needs Chromium too:

```bash
git clone git@github.com:Airwolf1221/LK-Bridge.git && cd LK-Bridge && npm ci
npx playwright install chromium        # once
npm run test:e2e                       # the dashboard's browser tests (sign-in under the CSP, live pages, proposals, automation, settings, a phone layout…)
```

If Playwright cannot find its browser, point it at any Chromium with `CHROMIUM_PATH=/path/to/chrome npm run test:e2e`.
Running these checks against the live dashboard is not practical: they sign in with a test password, create proposals
and tokens, and start jobs, which must not happen on the real database. Check the live dashboard by hand instead (sign
in, open each page, watch a job on the Jobs page).

## Memory

The unit sets `MemoryHigh=1400M` (the kernel starts reclaiming), `MemoryMax=1536M` (the hard ceiling) and
`NODE_OPTIONS=--max-old-space-size=700` (the V8 heap ceiling, so a runaway fails inside Node with a clear "heap out of
memory" error and a restart, before the kernel kills it). They are consistent: 700 MB of heap plus young generation, code
and buffers outside the heap (image uploads), plus one image conversion (v2 D3: sharp works in native memory outside the
heap, about 0.5 GiB at its peak for an image at the 100-megapixel limit, `IMAGE_MAX_PIXELS`; conversions run one at a
time) stays under 1400 MB. They were 900M and 1G before v2 D3; a normal deploy installs the new unit (the deploy script
compares it, backs up the old one and runs `daemon-reload`). The bridge needs far less (see the review report,
docs/review/2026-11-hardening.md, item 15, for the soak measurement), so the ceilings are generous on purpose; leave them
unless the measurements below say otherwise.

The unit also sets `MALLOC_ARENA_MAX=2` (PERF-4, issue #279). Most of what the bridge holds at rest is not the V8 heap
but native memory that glibc's allocator keeps for reuse after it is freed, spread over one arena per thread that ever
allocated (SQLite, the image conversion's libvips, Node's own threads). That is why the bridge rested near 1 GB without
leaking. Two arenas let freed memory go back to the system, at a cost too small to see: measured on the live server, the
resting RSS fell from 883 to 803 MB, and from 648 to 559 MB with PERF-4's other fixes. A deploy installs the changed unit
itself (see below). Like `NODE_OPTIONS`, a `MALLOC_ARENA_MAX` line in the env file would replace the unit's (do not add
one there). To undo it, remove the line from `/etc/systemd/system/lk-bridge.service`, then
`sudo systemctl daemon-reload` and `sudo systemctl restart lk-bridge`; the next deploy puts it back unless the repository's
unit no longer has it.

Watch the real use:

```bash
systemctl show lk-bridge -p MemoryCurrent -p MemoryPeak -p MemoryHigh -p MemoryMax      # bytes; MemoryPeak since start
sudo journalctl -u lk-bridge --since "7 days ago" | grep -iE 'heap out of memory|oom' # must print nothing
ps -o rss=,vsz= -p "$(systemctl show lk-bridge -p MainPID --value)"                   # RSS in KiB, right now
```

If `MemoryPeak` over a busy week (with images converted) stays well below 1 GB, there is no need to change anything. If
it approaches 1400 MB, look for a cause before raising anything; lowering `IMAGE_MAX_PIXELS` (for example to 50000000)
lowers a conversion's peak in proportion.

The bridge logs its own memory every 10 minutes, and once at start (CR-2026-11-R3, R3-65): the resident set, the V8 heap
used and what V8 holds for it, and the memory outside the heap (Buffers among it). Over a day it says which part grows:

```bash
sudo journalctl -u lk-bridge --since today -o cat | grep '"msg":"memory"' | tail -20
```

`rssMb` climbing while `heapUsedMb` stays level is growth outside the V8 heap (native memory, `externalMb`,
`arrayBuffersMb`); `heapUsedMb` climbing is the heap's (which the 700 MB ceiling bounds). Check first that the unit
running is this one (`systemctl cat lk-bridge`: the ceiling and the limits above) and that the env file has no
`NODE_OPTIONS` line, which would replace the ceiling.

Every scheduled or background task logs its start and finish at info with the memory (`"msg":"task started"` and
`"task finished"`: `task`, `heapUsedMb`, `rssMb`, and on finish `outcome`, `ms` and how far each moved, `delta`), so a
step in the memory line can be matched to the task that ran then:

```bash
sudo journalctl -u lk-bridge --since "17:00" --until "17:30" -o cat | grep -E '"msg":"(task started|task finished|memory)"'
```

A task that runs every minute or more often (the budget sampler, the image sweep, the instance heartbeat) logs only when
memory moved by 1 MB or more, or it failed.

## Images (v2 D3)

[ADR 0041](adr/0041-image-pipeline.md). Its tools and the Staging page were withdrawn in W7a
([ADR 0145](adr/0145-w7a-retiring-the-legendkeeper-era-code.md)).

**What the server needs: nothing beyond a normal deploy.**

- **sharp** (0.35.5, pinned) comes with `npm ci` as `lkbuild`: its prebuilt binary for linux-x64 (`@img/sharp-linux-x64`
  and `@img/sharp-libvips-linux-x64`, glibc 2.26 or later; Ubuntu has it) is an optional dependency in the lockfile, the
  package has no install script, so no compiler, no build tools and no extra download host are needed. Check it after a
  deploy with:

  ```bash
  sudo -u lkbridge /opt/lk-bridge/runtime/node/bin/node -e "console.log(require('/opt/lk-bridge/app/node_modules/sharp').versions)"
  ```

- **The image directory** is `images/` next to the database the bridge is running on
  (`/var/lib/lk-bridge/images`, mode 0700, owned by `lkbridge`, files 0600, inside the unit's only writable path). It is
  created on first use, not at start-up (ADR 0041, the image directory), so it does not exist until the first binary upload
  or kept file: `upload-tmp/` (the binary endpoint's temporary files: emptied at every start, swept every minute, a file lives
  at most 15 minutes) appears with the first upload, `kept-bytes/` (the bytes of deleted assets, 90 days) with the first
  deleted image. `IMAGE_DATA_DIR` moves it (it must stay inside
  `ReadWritePaths`). It is not in the nightly SQLite backup. v2 E1a: `kept-bytes/` moved into the snapshot store (one store;
  the bridge adopts an old `kept-bytes/` at its first start and removes the empty directory).
- **The memory limits** of the unit are raised (above, "Memory"); the deploy installs them.
- **New settings**, all optional with sensible defaults (env.template, "Images"): `IMAGE_MAX_PIXELS`, `IMAGE_MAX_FRAMES`,
  `IMAGE_CONVERT_TIMEOUT_MS`, `IMAGE_CONVERT_CONCURRENCY`, `IMAGE_DATA_DIR`, `IMAGE_UPLOAD_RATE_PER_PRINCIPAL`,
  `IMAGE_UPLOAD_RATE_PER_IP`, `IMAGE_UPLOAD_BODY_TIMEOUT_MS`, `IMAGE_UPLOAD_IDLE_TIMEOUT_MS`,
  `IMAGE_STAGING_REPORT_DAYS`, `ASSET_BYTES_RETENTION_DAYS`, `LK_ASSET_HOSTS`; and one project setting,
  `imageStagingFolder` (Projects page). `env-sync` adds them to the env file commented out, as usual.
- **Caddy: no change.** The site block proxies every path, `POST /uploads/*` included, and sets no `request_body`
  limit, so a large binary upload reaches the bridge as it is; the bridge applies its own limits on that route (the
  declared length, the time limits). `flush_interval -1` is fine for it. Caddy's access log records the path
  (`/uploads/upl_…`, an id, not a secret); the capability travels in the `Authorization` header, which Caddy does not
  log by default. If the Caddyfile ever gains a `request_body { max_size … }`, it must allow at least `UPLOAD_MAX_BYTES`
  on `/uploads/*`.
- **Outbound:** the bridge now also downloads asset files from `assets.legendkeeper.com` (anonymous GET, port 443) to
  verify uploads and to keep bytes before deletes. Nothing to open if outbound https already works. (E5.2: and from
  `assets2.legendkeeper.com`, where LegendKeeper redirects some files; if `LK_ASSET_HOSTS` is set in
  `/etc/lk-bridge/lk-bridge.env`, add `assets2.legendkeeper.com` to it.)

After the deploy, refresh ChatGPT's tools (Plugins → the bridge → Refresh) and disconnect and reconnect the connector on
claude.ai: two new tools, `upload_image` and `prepare_image_upload`.

## Snapshots (v2 E1a)

[ADR 0042](adr/0042-snapshots-restore-rehearsal.md); the tools, the Snapshots page and the jobs were withdrawn in W7a
([archive/snapshots.md](archive/snapshots.md)); what is kept: [legendkeeper.md](legendkeeper.md#the-kept-snapshot).

**What the server needs: nothing beyond a normal deploy.** The store is `snapshots/` next to the database
(`/var/lib/lk-bridge/snapshots`, 0700, files 0600, owned by `lkbridge`), inside the unit's only writable path, created at
the first start. Migration `2000_snapshots` adds the index tables. At its first start the bridge moves D3's
`/var/lib/lk-bridge/images/kept-bytes/` into the store (each file hashed and checked; a notice on the Snapshots page says
how many). The **nightly** full snapshot is on by default (every night at 00:30 London time; there is no daily changed-pages pass: LegendKeeper's `updatedAt` does not track content, the owner's sandbox run of 13 November 2026). Migration `2100_snapshots_nightly` drops the old pass's table, settings and job, and has an unchanged schedule worked out again from the new default, so **the first nightly run follows the deploy**.

**Settings** (env.template, "Snapshots"; all optional): `SNAPSHOT_DIR` (must stay inside `ReadWritePaths`),
`SNAPSHOT_MIN_FREE_GB` (**10**: a full snapshot is refused rather than leave less free space), the retention
`SNAPSHOT_KEEP_FULL_DAYS` (**30**: every full snapshot is kept this long), `SNAPSHOT_KEEP_WEEKLY` (**8**: then one a week,
the latest of each ISO week, for this many weeks), `SNAPSHOT_KEEP_DAYS` (30: change snapshots), and
`SNAPSHOT_SOFT_DELETE_DAYS` (30: how long a deleted page is taken to be undeletable). Schedules: Maintenance Jobs page.
There are no per-project snapshot settings any more.

**Disk.** `/` has 144 GB with 63 GB free (12 November 2026); with the 10 GB minimum, **53 GB of headroom**. The store is
expected to take a small fraction of it (estimates; the Snapshots page shows the real figures after the first run):

| What                                                      | Test world (about 150 pages)       | Arkona (about 1,500 pages)                       |
| --------------------------------------------------------- | ---------------------------------- | ------------------------------------------------ |
| Text, first full snapshot                                 | about 0.5 MB stored (2 MB of JSON) | about 5 MB stored (about 22 MB of JSON)          |
| Text, 30 nightly + 8 weekly fulls, and 30 days of changes | a few MB                           | 30 to 50 MB (only changed pieces are new)        |
| Manifests                                                 | under 1 MB                         | about 3 MB (about 200 bytes a page each full)    |
| Images (the library, each stored once)                    | 10 to 30 MB                        | 250 to 750 MB (1,000 to 3,000 images of ~250 KB) |
| The database's index                                      | under 1 MB                         | about 10 to 20 MB (a row a piece a snapshot)     |
| **Total**                                                 | **well under 100 MB**              | **under 1 GB, under 2% of the headroom**         |

**The estimate is unchanged by nightly fulls.** Deduplication means a snapshot adds only what changed: a night with nothing
changed adds a manifest (about 200 bytes a page) and nothing else, and a second full snapshot downloads no image that is
already stored (only a new or replaced image is fetched; the weekly verify re-checks stored bytes). The retention keeps
about 38 full manifests a project (30 nights and 8 weeks), so the manifests are the one item that grows with the number of
snapshots, by well under 1 MB a project.

Assumptions: a page's pieces about 15 KB of canonical JSON, compressed about 4× (gzip); WebP images do not compress further
and are stored once whatever the number of snapshots; about a tenth of the pages change in a week. The disk check before a
full snapshot uses a deliberately larger estimate (12 KiB a page, 512 KiB an image not yet stored: about 0.5 GB for
Arkona's first run), so it refuses long before the minimum is at risk. Check the real usage with:

```bash
sudo du -sh /var/lib/lk-bridge/snapshots /var/lib/lk-bridge/backups
```

**The nightly database copies** (above, "Backups and restore") hold the snapshot index, runs, findings, restores and
rehearsals; the manifests and pieces are in the store. E1b copies both off the server, encrypted, to Google Drive (next
section). By hand, the store is plain files: copy `objects/` before `manifests/` (`sudo rsync -a`), and a copy is complete
for every manifest it holds.

**The sandbox check** (writes in the test project, then cleans up; about 300 reads and 70 writes, a few minutes):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/sandbox-test.sh --project test -- snapshots
```

Its `U` line is a NOTED fact, not a check: `updatedAt` does not track content (13 November 2026), so edits made in the app
are caught by the nightly full snapshot. Its `D2` line says **which icon form LegendKeeper accepts** (`fas fa-book` as a
read gives it, or `book`) and how it reads back, then whether it takes a recreated page's original id and whether the
page's icon came back.

**The deploy, and the checks after the 13 November fixes** (the owner's, in this order):

1. Deploy (`sudo -u lkbridge /opt/lk-bridge/deploy/deploy.sh`; migration `2100` runs with it).
2. Rerun the sandbox check above (`… sandbox-test.sh --project test -- snapshots`): D2 and H should now PASS.
3. Snapshots page → **Take a full snapshot now**, twice in a row. The second shows (almost) **no downloads** and little new
   data (its row: "Requests" about 2.2 a page, "New" near zero), and the store's size hardly moves.

**Live checks after the deploy** (the test world):

1. Snapshots page → **Take a full snapshot now**; when the run ends, check its pages, requests, size and duration, and
   the store's size and free space.
2. Edit a test page in the LegendKeeper app, and another (or the same) through the bridge; the bridge's edit shows a
   change snapshot at once (Snapshots list, kind "after a bridge write"); the app edit is in the next full snapshot (that night's, or **Take a full snapshot now**). Open the page's history and **Diff with now**.
3. **Restore…** that page to the earlier snapshot: preview, confirm (since ADR 0081 it runs at once as one job, on the
   Review page with Revert; follow it on the Jobs page), then read the page.
4. **Restore rehearsal**: a rehearsal never goes into the project its snapshot came from, so take a full snapshot of
   another served project (Baisheng now; Arkona after E5) from its Snapshots page, then rehearse it, sampled, into the
   test world; read the results, and check the throwaway root `lk-bridge rehearsal <time>` is gone.

## Off-site copy to Google Drive (v2 E1b)

[ADR 0043](adr/0043-google-drive-offsite-copy.md); the Google set-up in [drive-setup.md](drive-setup.md); the page in
[dashboard.md](dashboard.md#off-site-copy).

An encrypted copy of the snapshot store (`objects/` first, then `manifests/`, ADR 0042's order) and of the nightly
database copies goes to the owner's Google Drive every night, made by **rclone** in a **separate service**,
`lk-bridge-offsite.service`, never by the bridge. Files and their names are encrypted (rclone crypt); Google sees neither
content nor names. The Google client, the sign-in and the encryption keys are entered on the dashboard and kept in the
encrypted secret store, never in the env file.

### The owner's steps, in order ✋

1. **Install rclone** (rclone's own current release; Ubuntu's `apt install rclone` gives 1.60.1 from 2022, which works
   but misses years of fixes; the runner refuses anything older than 1.60):

   ```bash
   curl -fsSL -o /tmp/rclone.deb "https://downloads.rclone.org/rclone-current-linux-$(dpkg --print-architecture).deb" && sudo apt install -y /tmp/rclone.deb
   ```

   Check: `rclone version` (first line `rclone v1.…`). To update it later, run the same line again.

2. **Deploy** this release, which also installs the three new units (`lk-bridge-offsite.service`, `.timer`, `.path`)
   into `/etc/systemd/system`, reloads systemd and enables the timer and the path unit:

   ```bash
   sudo /opt/lk-bridge/bin/deploy.sh
   ```

   It confirms each unit with GitHub first and prints one line per unit installed (OPS3; before OPS3 this needed
   `--update-self`, and it showed each unit and asked). Migration `2200_offsite_copy` adds the tables. Then check the runner can see rclone:

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh check-rclone
   systemctl list-timers lk-bridge-offsite.timer --no-pager
   systemctl status lk-bridge-offsite.path --no-pager
   ```

3. **The one-off Google Cloud set-up**: [drive-setup.md](drive-setup.md) (a project, the Drive API, Branding, Audience
   External and **published**, the `drive.file` scope, a Web application client with the redirect URI
   `https://lk.ottomoons.co.uk/admin/drive/callback`). **Branding must hold the home page
   `https://lk.ottomoons.co.uk/about`, the privacy policy `https://lk.ottomoons.co.uk/privacy` and the authorised domain
   `ottomoons.co.uk`, or Google will not let you publish.** The bridge serves both pages with no sign-in (optionally
   set **Contact email** under Settings to show a contact line on `/privacy`); the Caddy block already proxies every
   path, so nothing changes there. Open both pages in a private window before saving them at Google.
4. Dashboard → **Off-site copy** → **Google Drive**: paste the **Client ID** and **Client secret**, **Save the client**
   (it asks for the step-up, your authenticator code or your password without one, if not given within the last 12
   hours; ADR 0081).
5. **Connect Google Drive**: sign in at Google and allow access; back on the page, the card says **Connected** with the
   account's name and email.
6. **Encryption keys** → **Generate keys**. Save both (the password and the salt) in your password manager, beside
   `SECRETS_MASTER_KEY` and the authenticator's recovery codes, then type their last 6 characters to confirm. They are
   never shown again; **without them the Drive copy cannot be restored.**
7. **Copy now.** The path unit starts the runner within seconds; refresh the page to follow it, or
   `sudo journalctl -u lk-bridge-offsite -f`. The first copy uploads everything; later ones only what changed.
8. When it has succeeded: **Verify now**. It should say "All good".

From then on: a copy every day at 04:45 London time (after the 04:15 database copy) and after each nightly full snapshot,
and a verify on the 1st of each month at 05:30; both times are settings on the page. The Overview turns red if the
connection breaks or no good copy is younger than 2 days.

What the verify covers (BACKUP-1), the wiki first: the wiki's newest database copy on Drive is downloaded, unpacked and
run through `integrity_check` and the wiki's `application_id` check; it must be no more than a day older than the
bridge's newest copy; every image it refers to must be in `wiki-images/` on Drive (apart from those deleted for good on
purpose, listed in `deleted-images.json`); and a sample of those images (the same percentage and minimum as the store's,
counted on their own) is downloaded and re-hashed. Each failure is a finding. The wiki is checked whenever this
installation has one (bridge.db's record, or a wiki copy or `wiki-images/` on Drive), even when the snapshot store is
missing or fails its own check. Then the snapshot store (every manifest and a sample of its pieces) and the bridge's
newest database copy. The result line says what was checked, wiki first: its database copy and date, how many images
are on Drive and how many were sampled.

### How big, how long

The first upload is about the size of what is copied, plus a fraction of a per cent for the encryption:

```bash
sudo du -ch /var/lib/lk-bridge/snapshots/objects /var/lib/lk-bridge/snapshots/manifests /var/lib/lk-bridge/backups | tail -n 1
```

For the **test world** (estimates from the Snapshots section): the store's images 10 to 30 MB, its text and manifests
1 to 2 MB, and the database copies (up to 14 nightly and 5 pre-deploy, a few MB each compressed): **about 20 to 80 MB in
all**, a few minutes at most. Arkona's first upload will be under about 1 GB. Later copies upload only new pieces and the
newest database copies. Removed pieces are kept in the folder's `deleted/<date>` area for 30 days, then purged.

### Where things are

| What                     | Where                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| The units                | `/etc/systemd/system/lk-bridge-offsite.{service,timer,path}` (from `deploy/`)                |
| The runner               | `/opt/lk-bridge/app/deploy/offsite.sh` → `dist/offsite/cli.js` (as `lkbridge`)               |
| Requests from the bridge | `/var/lib/lk-bridge/offsite/requests/*.json` (taken by the runner as it starts)              |
| Runs and findings        | the database (`offsite_runs`, `offsite_findings`); the Off-site copy page                    |
| On Drive                 | `LK-Bridge backups/<server>/copy-<n>/` (inside: encrypted `store/`, `database/`, `deleted/`) |
| Its log                  | `sudo journalctl -u lk-bridge-offsite -n 100 --no-pager`                                     |

The temporary rclone config lives only during a run, 0600, in the unit's private `/tmp`, and is removed afterwards.

### From the server's shell

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh status          # connection, keys, folder, last runs (no secret)
sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh copy            # a copy now, in the foreground
sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh verify          # a verify now, with its findings
```

**A copy now is `offsite.sh copy`** (above), or **Copy now** on the dashboard. Starting the service by hand does
something else:

```bash
sudo systemctl start lk-bridge-offsite.service
```

That is only the quarter-hourly check the timer runs: it takes the dashboard's requests and does whatever the schedule
says is due. If nothing is requested or due (a copy already ran since today's copy time, say), it does nothing at all.

Every command first tidies what an interrupted run left, and says so: a run still marked running whose process has
gone is marked **interrupted** (with the time this was found), and a leftover `lkb-offsite-*` temporary directory of
`lkbridge`'s whose process has gone is removed (it held a temporary rclone config with the Drive credentials). Closing
the terminal of a foreground run (a hang-up), Ctrl-C, Ctrl-\\ or `systemctl stop` all stop rclone, mark the run
interrupted and remove the temporary config.

Whether a process has gone is read from `/proc/<pid>/stat` (OPS3), never from `kill -0` alone: a **zombie** (a process
that has ended but whose parent has not collected it, typically because the parent was itself stopped with Ctrl-Z)
counts as gone, as does a pid now used by a later process (each run records its process's start time) or by another
user. A process **stopped** with Ctrl-Z is not gone: `offsite.sh status` shows the run as `FROZEN`, since when, and the
command that ends it (`sudo kill -TERM <pids> && sudo kill -CONT <pids>`, or `fg` then Ctrl-C in its terminal); the
dashboard's Off-site page shows the same, and the health check warns. The dashboard checks every running run each time
it reads them, so a run whose process has gone is marked interrupted there and then, not at the next quarter-hourly
check.

### When something is wrong

- **The card is red: "Reconnect".** Google refused the saved sign-in (the app still in Testing after 7 days, access
  removed in the Google account, the client secret reset). Check [drive-setup.md](drive-setup.md) step 4, then press
  **Reconnect**.
- **"rclone is not installed" / "too old"** on the last run: step 1 above.
- **"already holds a copy this database did not make"**: the database is new (a recovery) but the Drive folder is not.
  Restore from it first (below); or, if you mean to keep copying into it, **Use this folder** on the page.
- **"There is no snapshot store to copy"** in a copy's result: normal on a server installed after W7a, where nothing
  makes a snapshot store. Everything else (the database copies, the wiki's copy and images, the archives) was copied,
  and the verify does not look for a store. **"the Drive folder holds one (store/STORE.json)"**, or **"holds no
  manifests"**, or **"no STORE.json beside its contents"**: a store was copied before and the local one is gone, empty
  or incomplete, so the copy refuses rather than mirror it over Drive's. Restore the store from Drive (below), then copy
  again ([issue #347](https://github.com/Airwolf1221/LK-Bridge/issues/347)).
- **A verify found problems**: run **Copy now** (it uploads what is missing again), then **Verify now**. A piece that is
  damaged on Drive but fine locally is replaced by the next copy only if its size or time differs; delete it on Drive
  (the verify names it) or start a new folder by changing the folder setting.
- **"Fresh database copy: Missed"** on the Copies card, or a run's note "the fresh database copy could not be taken
  (…)": that copy carried the newest _earlier_ database copy instead (the store went as usual). The note gives the
  reason in full, for example "timed out after 34 minutes while copying wiki.db", or the backup script's own error.
  The copy's time limit grows with the databases' sizes (30 minutes per GiB of `bridge.db` and `wiki.db` with their
  WALs, at least 30 minutes; [ADR 0111](adr/0111-ops1-operations-that-report-what-they-are-doing.md)). Until OPS1 it
  was a fixed 10 minutes, which every run from 9 December onwards exceeded. If it times out even so, the database has
  grown a lot: see what takes the room, on a backup copy (read-only; nothing is changed, and no retention is changed
  by it):

  ```bash
  sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run --silent db:sizes -- --db /var/lib/lk-bridge/backups/<newest nightly-…>.db.gz
  ```

  It unpacks the copy to a temporary file and prints the ten largest tables and indexes (SQLite's own page count) with
  their share of the file and their rows; `--top 20` for more. What to do about the growth is your decision.

- **Changing the keys**: the page warns first. A copy exists with the old keys, so the next copy is a fresh full upload
  into `copy-<n+1>`; the old folder stays until you **Delete** it in the page's Drive folder card (keep the old keys
  until then).

## Disaster recovery from Google Drive

The server is gone; the Drive copy, your password manager (`SECRETS_MASTER_KEY`, the env file's other values if you
kept them, the Drive keys, the Google client) and the GitHub repository are what is left.

1. **A new server**, then this runbook's sections 1 to 8 (prerequisites, users, the clone, the private Node, the first
   build, the units). Keep the old host name if you can (the Google client's redirect URI names it; otherwise add the new
   one in Google Cloud → Clients).
2. **The env file**: create it (section 6) and put back **`SECRETS_MASTER_KEY`** from your password manager (without it
   the restored database's API keys, owner sign-in and Drive secrets cannot be opened). Put back the other values you
   kept; env-sync generates any missing secret (that signs everyone out, which is fine here).
3. **Install rclone** (step 1 of the previous section).
4. **Start the bridge** once (section 9) so it creates and migrates a fresh database, and sign in (section 7's owner
   password, or `npm run setup:owner`). Then, either on the dashboard's **Off-site copy** page: save the client, Connect
   Google Drive, and **Enter my own** keys (the ones from your password manager, not new ones); or, if the dashboard is
   not reachable yet, from the shell (each asks on standard input; nothing goes on the command line):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh set-client      # Client ID, then Client secret
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh connect         # bridge stopped: open the printed address, allow, paste back the address the browser lands on
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh set-keys        # the password, then the salt
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite.sh generations     # the copy-<n> folders on Drive
   ```

   Do **not** press Copy now on the fresh database: the runner would refuse anyway (the folder holds a copy this
   database did not make), but there is nothing to copy yet.

5. **Pull and check** (into a new directory; nothing live is touched):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite-restore.sh --folder "LK-Bridge backups/lk.ottomoons.co.uk/copy-1"
   ```

   (`--folder` is the newest `copy-<n>` from `generations`; without it, the folder the fresh database names, which is
   `copy-1`.) It pulls `objects/`, then `manifests/`, then `STORE.json`, then the newest database copy; re-hashes **every**
   object against its name, checks every manifest's pieces are there, runs `integrity_check` on the database copy, and
   ends with `RESTORE CHECK PASSED` and the exact commands that move the database and the store into place.

   **A server without a snapshot store needs no flag** (since L-2): when the copy came from a server installed after W7a,
   Drive holds no `store/STORE.json`, so the restore leaves the store out, says once "The copy holds no snapshot store
   (none was made on the server it came from)", and pulls and checks everything else (both databases and the wiki's
   images); the printed commands then move no store. If a copy that sent a store to that folder is recorded, and the
   store is now missing from Drive, the restore stops instead. That holds on a fresh server too: the record is looked for
   in this database and in the bridge database copy the restore pulls from the folder. It also stops when Drive's
   `store/` holds objects or manifests but no `STORE.json` (a copy of the store that never finished)
   ([issue #381](https://github.com/Airwolf1221/LK-Bridge/issues/381)).

   **It says what it is doing as it goes** (since OPS1): each step as it starts
   (`Step: pulling the snapshot store’s objects …`) and as it finishes (files, bytes, time taken); during each pull, rclone's progress once a minute
   (`objects: 12,345 of 26,974 files, 1.2 GB of 3.4 GB, 31 min 0 s so far, about 37 min 0 s to go`; the totals appear
   once rclone has listed them); and the checking phase's progress (`checking objects: 13,487 of 26,974`, each tenth
   and at least once a minute). A summary follows at the end.

   **How long:** most of the time goes on the objects, one Drive request each. The rehearsal of 13 December 2026
   (26,974 objects and 12,756 manifests) took about **90 minutes**, so allow roughly **2½ minutes per thousand files**
   (objects plus manifests; on a running server, `sudo -u lkbridge find /var/lib/lk-bridge/snapshots -type f | wc -l`
   counts them). Run
   it inside `tmux` or `screen` if the terminal might close; if it is interrupted anyway, the next command marks the run
   interrupted and removes what it left, and you start again into a new `--dest`.

   **Rehearsing the wiki alone:** add `--wiki-only`. It pulls and checks just the wiki's newest database copy and its
   images (not the snapshot store or the bridge's database), and prints the commands that put only the wiki in place;
   for a rehearsal, simply delete the destination afterwards.

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite-restore.sh --wiki-only
   ```

6. **Put them in place** with the printed commands (the bridge stopped; the fresh database is moved aside, not
   deleted), start the bridge and run the health check. The restored database still knows its Drive folder and has its
   own (older) Drive sign-in and keys, sealed with the same `SECRETS_MASTER_KEY`; if the Off-site copy page shows the
   connection broken, press **Reconnect**. Then **Copy now** and **Verify now**.
7. **Check LegendKeeper against the snapshots**: the Snapshots page lists them; nothing in LegendKeeper itself was lost
   with the server. The restore rehearsal (Snapshots page) proves a snapshot restores.

**If the Google Cloud project itself is lost**, a new project cannot see the old files (`drive.file` is per app). On any
computer with rclone: `rclone config` → a `drive` remote with rclone's own client and **full** access (`scope = drive`),
then a `crypt` remote over `LK-Bridge backups/<server>/copy-<n>` with your password and salt (standard file name
encryption, directory names encrypted), and `rclone copy` the `store` and `database` folders down; then put them on the
server and check them as in step 5 (`offsite-restore.sh` needs the bridge's own client, so check with the Snapshots
page's verify after the restore instead).

## Moving to several projects (v2 A1)

Since v2 A1 one bridge serves several LegendKeeper projects, each with its own key ([legendkeeper.md](legendkeeper.md),
[ADR 0023](adr/0023-project-model.md)). The release adds migration **`0600_projects.sql`**, which gives every stored row a
project and assigns all existing rows (jobs, journal, proposals, errors, budget history, mappings, maintenance runs, the
governor's saved counts) to the project the bridge serves today: the one in `LK_PROJECT_ID`, named `test` (or
`LK_PROJECT_NAME` if your file sets it). So **deploy first, with the env file as it is, then migrate the file.** Since
OPS1, env-sync migrates it for you; nothing below prints a key, and nobody copies one by hand.

The live file today has the single-project form: `LK_API_KEY` and `LK_PROJECT_ID` (the test world, PLAN amendment 6), and
`LK_SANDBOX_API_KEY` / `LK_SANDBOX_PROJECT_ID`.

1. **Deploy** as usual (🔒 sudo). `deploy.sh` takes its `pre-deploy` backup, then migrates the database.

   ```bash
   sudo /opt/lk-bridge/bin/deploy.sh
   ```

   An installed deploy script from before OPS1 deploys as it always did and ends with a warning that the installed
   `deploy.sh` and `lib.sh` differ: install the new ones in step 2. (The migration reads `LK_PROJECT_ID` and
   `LK_PROJECT_NAME`, those two names only, from the env file if the script does not pass them, and says so.) An
   installed script from OPS1 on checks the env file first: the single-project form is only a note there, not a stop;
   if it stops for anything else, run what it prints. The bridge starts in the
   single-project form and logs a warning that names the variables to move to.

2. **Install the deploy scripts, the first time only** (🔒 sudo). They run as root, so read them first. From then on,
   `deploy.sh` compares them with each release itself and installs new ones (once GitHub confirms them, OPS3).

   ```bash
   diff /opt/lk-bridge/bin/deploy.sh /opt/lk-bridge/app/deploy/deploy.sh
   ```

   ```bash
   diff /opt/lk-bridge/bin/lib.sh /opt/lk-bridge/app/deploy/lib.sh
   ```

   ```bash
   less /opt/lk-bridge/app/deploy/env-sync.sh /opt/lk-bridge/app/deploy/env-sync.mjs
   ```

   ```bash
   sudo install -o root -g root -m 0755 /opt/lk-bridge/app/deploy/deploy.sh /opt/lk-bridge/bin/deploy.sh
   ```

   ```bash
   sudo install -o root -g root -m 0644 /opt/lk-bridge/app/deploy/lib.sh /opt/lk-bridge/bin/lib.sh
   ```

   ```bash
   sudo install -o root -g root -m 0755 /opt/lk-bridge/app/deploy/env-sync.sh /opt/lk-bridge/bin/env-sync.sh
   ```

   ```bash
   sudo install -o root -g root -m 0644 /opt/lk-bridge/app/deploy/env-sync.mjs /opt/lk-bridge/bin/env-sync.mjs
   ```

3. **Migrate the env file** (🔒 sudo):

   ```bash
   sudo /opt/lk-bridge/bin/env-sync.sh --migrate-projects
   ```

   It shows what it will do, by name, and asks first:

   | Change                                                                                                                     | Line(s)                                                                           |
   | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
   | **moves** the key: the line is renamed in place, its value untouched                                                       | `LK_API_KEY=…` becomes `LK_PROJECT_TEST_API_KEY=…`                                |
   | **adds**, just above it                                                                                                    | `LK_PROJECTS=test`, `LK_DEFAULT_PROJECT=test`                                     |
   | **comments out**, with a "migrated" note (the id is now learned from the key and stored; the sandbox settings are retired) | `LK_PROJECT_ID`, `LK_PROJECT_NAME`, `LK_SANDBOX_API_KEY`, `LK_SANDBOX_PROJECT_ID` |

   If your file sets `LK_PROJECT_NAME`, that name (lower-cased) is used instead of `test`. In the same pass it brings
   the rest of the file in step with the template, as in [Updating the env file](#updating-the-env-file) (for example
   `# REQUIRE_PROJECT_FOR_WRITES=true`, commented out). It backs the file up first, then runs the bridge's configuration
   check as `lkbridge` (which also checks the moved key's format, without calling LegendKeeper); if that fails it puts
   the backup back. It **refuses**, changing nothing, if the file is in a mixed or unexpected state: both forms at once
   (`LK_PROJECTS` and `LK_API_KEY`), a `LK_PROJECT_<NAME>_API_KEY` line without `LK_PROJECTS`, a variable set twice,
   an empty key, or an `LK_DEFAULT_PROJECT` that names another project; the message says which. Running it again
   changes nothing. Check by name only (🔒 sudo):

   ```bash
   sudo grep -oE '^LK_[A-Z0-9_]+=' /etc/lk-bridge/lk-bridge.env
   ```

   It should list `LK_PROJECTS=`, `LK_DEFAULT_PROJECT=`, `LK_PROJECT_TEST_API_KEY=`, `LK_READ_ONLY=` and
   `LK_ALLOW_MEMBER_ADMIN=`, and none of `LK_API_KEY=`, `LK_PROJECT_ID=`, `LK_SANDBOX_…`.

4. **Restart and check** (🔒 sudo):

   ```bash
   sudo systemctl restart lk-bridge
   ```

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh
   ```

   The journal no longer shows the single-project warning, and the health check's drift check is quiet about project
   variables. On the dashboard, **Projects** shows `test` as default, key valid, active, with the same LegendKeeper id as
   before (the key proved it); its jobs, journal and proposals are all there under the project switcher's `test`. If the
   project shows **stopped**, the reason says why; the bridge keeps running.

5. **Mark the test world as the sandbox** (once; the sandbox, soak and spike scripts refuse every other project;
   🔒 sudo):

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run projects -- sandbox test on
   ```

   From now on the scripts take `--project test` (sections 12, [Soak test](#soak-test-), [v2 phase 0
   spike](#v2-phase-0-spike-)); `--allow-bridge-project` is gone.

6. In Claude or ChatGPT, `list_projects` shows `test`. With one project, agents may leave `project` out; once a second
   project is added, every write must name its project.

**Going back.** Until step 3 nothing in the env file has changed. After it, env-sync's backup is beside the file
(`ls -l /etc/lk-bridge/`): put it back and restart, and you are at step 1's state (the single-project form still works):

```bash
sudo install -o root -g lkbridge -m 0640 /etc/lk-bridge/lk-bridge.env.bak.<time> /etc/lk-bridge/lk-bridge.env
```

Going back to a release before A1 needs the `pre-deploy` backup of step 1 (see [Rollback](#rollback)).

### Adding a project (the env-file way)

Since OPS2 the dashboard is the way to add a project ([Managing projects from the dashboard](#managing-projects-from-the-dashboard-ops2)):
nothing to edit, nothing to restart. The env-file way still works; a key added this way is imported into the encrypted
store at the next start.

1. Choose a name (a lowercase letter, then lowercase letters, digits or `_`), for example `arkona`.
2. In the env file add the name to `LK_PROJECTS` (`LK_PROJECTS=test,arkona`) and a line `LK_PROJECT_ARKONA_API_KEY=` with
   its key (or add only the name, then let `sudo /opt/lk-bridge/bin/env-sync.sh` add a commented-out placeholder for the
   key and say `ACTION NEEDED`). With two projects `LK_DEFAULT_PROJECT` is required: reads without `project` go there.
3. `sudo systemctl restart lk-bridge`. The bridge checks the new key, learns and stores the project's id, and shows it on
   the Projects page. Switch its **Read-only** flag on there first if it should not be written to yet.
4. Never mark a live world as a sandbox, and never put one project's key in two bridges' env files (ADR 0023).

## Managing projects from the dashboard (OPS2)

Since OPS2 ([ADR 0028](adr/0028-secrets-on-the-dashboard.md)) projects, their API keys, the owner password and the
authenticator app are managed on the dashboard. The keys are kept **encrypted in the bridge's database**
(AES-256-GCM) under `SECRETS_MASTER_KEY`, which env-sync generates; the env file keeps only the bootstrap secrets
(`SESSION_SECRET`, `JWT_SIGNING_KEY`, `SECRETS_MASTER_KEY`). Adding, replacing or removing a key, and changing the
password or the authenticator, and every change to a connection or token, ask for the step-up (your authenticator code,
or your password without one) if you have not given it within the last 12 hours (`AUTH_STEP_UP_WINDOW_SECONDS`;
ADR 0081). Nothing else does: the settings, pack approvals and proposals' approvals need only the signed-in session. The dashboard session lasts 30 days from its last use: remove an `AUTH_SESSION_TTL_SECONDS` lower than that
from the env file.

### The first deploy of this release ✋

1. **Deploy, letting env-sync add the master key** (🔒 sudo). env-sync generates `SECRETS_MASTER_KEY` (never shown).
   It refuses to make a new one if the database already holds encrypted secrets, so it can never lock existing ones
   away.

   ```bash
   sudo /opt/lk-bridge/bin/deploy.sh
   ```

   (Before OPS3 this needed `--sync-env`, and `--update-self` if the installed scripts differed; a plain deploy now
   does both.) At its first start the bridge imports every key in the env file
   (`LK_PROJECT_<NAME>_API_KEY`), and `OWNER_PASSWORD_HASH` and `OWNER_TOTP_SECRET`, into the encrypted store, once.
   The log names each variable imported, never a value:

   ```bash
   sudo journalctl -u lk-bridge --since "10 min ago" | grep -i imported
   ```

2. **Turn on the authenticator app.** Sign in to `https://<host>/ui`, open **Account**, choose **Set up the
   authenticator**, confirm your password, scan the QR code with your phone's authenticator app (or type the secret it
   shows), and enter the code it gives. Save the ten **recovery codes** it then shows, offline: they are shown once, and
   each signs you in once if you lose the phone. From now on sign-in asks for a code. (If `OWNER_TOTP_SECRET` was already
   set, it was imported: Account shows it as on; make recovery codes there with **New recovery codes**.)
3. **Confirm the imported keys.** On **Projects**, each project's key column says **Encrypted store · ends XXXX**, its
   status is **active**, and no row shows a note that the env file differs. The Overview shows no warning about the
   env file or the store.
4. **Retire the env keys** (🔒 sudo). env-sync asks the bridge (as `lkbridge`) to compare each key line, and the owner
   hash and TOTP lines, with its encrypted store, and comments out only those it found equal (or that you have since
   replaced on the dashboard). It prints names, never a value; anything it refuses is named with the reason.

   ```bash
   sudo /opt/lk-bridge/bin/env-sync.sh --retire-imported-keys
   ```

   ```bash
   sudo systemctl restart lk-bridge
   ```

   The lines stay in the file, commented out with a dated note (and the backup beside it holds them too). Once every
   project's key line is retired, `LK_PROJECTS` is commented out as well: the projects live in the database now.
   After the restart, check the Projects page again: every project active, keys from the encrypted store.

### Adding a project

1. In LegendKeeper, open the project, then **Project Settings → Developers → API Keys**, and create a key with the
   **ADMIN** role. Copy it.
2. On the dashboard, **Projects → Add a project**. Give it a name for this bridge (a letter, then letters, digits or
   `_`; agents name the project with it) and paste the key into the key field (write-only: it is never shown again).
3. **Check the key.** Confirm your password if asked. The bridge asks LegendKeeper which project the key belongs to and
   shows its name, its LegendKeeper id, the key's role and the key's last four characters. Nothing is stored yet.
4. If that is the project you meant, **Add the project**. It is served at once, with its own request budget; no restart.
   Switch its **Read-only** flag on first if it should not be written to yet. With two projects or more, every write
   must name its project.

A project whose LegendKeeper project was served before and removed comes back only under its old name.

### Replacing a key

**Projects → Replace key…** on the project's row, paste the new key, **Check the key**. A key of any other
LegendKeeper project is refused and nothing changes. Confirm, and the new key is used at once (a request already on its
way finishes with the old one). Then **revoke the old key in LegendKeeper** (the page reminds you, with its last four
characters): the bridge no longer uses it, but it works until revoked. If the old key is still in the env file, the
Projects page notes it until you retire it with `env-sync.sh --retire-imported-keys`.

### Removing a project

**Projects → Remove…**. The project that holds the wiki can't be removed: the page shows no Remove for it and says why,
and the server refuses it (`HOLDS_WIKI`) whatever asks. Removing another project deletes its stored key and stops
serving it; its history (tool calls, the audit log) stays, read-only, under its name in the project switcher. Revoke the
key in LegendKeeper too if nothing else uses it. (DASH-4, issue #326: "Pause and drain", which came before removal while
the job engine ran, has gone.) To stop agents writing for a while instead, use **Make read-only**: every write by an
agent is refused at once, uploads included, while your own changes on the dashboard, Revert among them, still work.

### The password and the authenticator

**Account → Password**: the current password, then the new one twice (at least 12 characters). Every other dashboard
session is signed out; this one stays. **Account → Authenticator app**: set it up (above), make new recovery codes (the
old ones stop working), or remove it (asks for a code). Lost the phone? Sign in with a recovery code in the code field.

### If the master key is missing or wrong

The bridge still starts. Each project whose key cannot be opened is **stopped** with the reason (the others are served),
and the Overview and Account pages say what is wrong. If the owner password was imported, the sign-in page says
sign-in is not possible and why. Put the right `SECRETS_MASTER_KEY` back from env-sync's backup beside the env file,
then restart (🔒 sudo):

```bash
sudo ls -l /etc/lk-bridge/
```

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run secrets -- status
```

`status` lists what is stored (projects by name, the last four characters, which master key sealed each), never a value.
If the key is truly lost, the stored keys are lost with it: add the projects again with their keys. To get back in, run
`npm run setup:owner` (step 7), put its `OWNER_PASSWORD_HASH` line in the env file, then clear the stored owner
credentials, which is audited, and restart:

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run secrets -- reset-owner --yes
```

### Rotating the master key

Rotate `SECRETS_MASTER_KEY` if it may have been exposed (the env file or one of its backups was read by someone it
should not have been). Every stored secret is re-encrypted; nothing else changes.

1. Stop the bridge (🔒 sudo):

   ```bash
   sudo systemctl stop lk-bridge
   ```

2. Move the key aside and generate a new one. env-sync makes a backup of the env file first, then the old key becomes
   `SECRETS_MASTER_KEY_PREVIOUS` and a new `SECRETS_MASTER_KEY` is generated; neither is shown.

   ```bash
   sudo /opt/lk-bridge/bin/env-sync.sh --rotate-master-key
   ```

3. Re-encrypt. This takes a checked backup of the database first (`/var/lib/lk-bridge/backups/pre-rotation-<time>.db`),
   then re-encrypts every secret with the new key, in one transaction. It refuses while the bridge runs, and changes
   nothing if a secret opens with neither key. Running it twice is harmless.

   ```bash
   sudo -u lkbridge /opt/lk-bridge/app/deploy/lk-run.sh npm run secrets -- rotate-master-key
   ```

4. Start the bridge and check the Account page's **Encrypted secret store** card (working, nothing sealed with the
   previous key):

   ```bash
   sudo systemctl start lk-bridge
   ```

Keep `SECRETS_MASTER_KEY_PREVIOUS` as long as you keep database backups from before the rotation: they need it. A
later rotation comments it out (kept in the file) before moving the current key there.

## Migrating an existing install to v1.0.1

For the server that already runs 1.0.0, where `lkbridge` owns and builds the checkout and holds the deploy key. v1.0.1
moves the checkout and the key to a new build user, `lkbuild`, that cannot read the secrets (review finding F-17,
[ADR 0020](adr/0020-separate-build-user.md)). `deploy/migrate-to-build-user.sh` does the whole change once; it is safe to
run again, it has a read-only `--check` mode, and it stops with a message at anything it does not expect. The bridge is
down for about a minute at the end (step 6), as for any deploy. Nothing in `/var/lib/lk-bridge` or the env file's
contents changes.

**0. ✋ Owner:** merge the v1.0.1 pull request into `main` on GitHub, and note the merge commit's id.

**1. Look at the starting point** (🔒 sudo for the `sudo` lines; nothing changes):

```bash
systemctl is-active lk-bridge                                  # active
curl -s http://127.0.0.1:8787/healthz                          # {"ok":true,"version":"1.0.0"}
sudo -u lkbridge git -C /opt/lk-bridge/app status --short      # nothing: the checkout must be clean
sudo ls -l /home/lkbridge/.ssh/                                 # config, known_hosts, lk_bridge_deploy, lk_bridge_deploy.pub
id lkbuild                                                     # "no such user"
```

**2. Update the checkout only, the 1.0.0 way** (🔒 sudo; the running bridge is not touched, it keeps its old build):

```bash
sudo -u lkbridge git -C /opt/lk-bridge/app fetch origin main
sudo -u lkbridge git -C /opt/lk-bridge/app merge --ff-only origin/main
sudo -u lkbridge git -C /opt/lk-bridge/app log --oneline -1   # the merge commit from step 0
```

**3. ✋ Owner:** check that the commit printed is the one you merged, and read the script you are about to run as root:
`less /opt/lk-bridge/app/deploy/migrate-to-build-user.sh`.

**4. Copy the script out of the checkout, owned by root** (🔒 sudo). The checkout is still `lkbridge`'s, so the script
refuses to run from there.

```bash
sudo install -o root -g root -m 0700 /opt/lk-bridge/app/deploy/migrate-to-build-user.sh /root/migrate-to-build-user.sh
```

**5. Dry run** (🔒 sudo; changes nothing):

```bash
sudo /root/migrate-to-build-user.sh --check
```

On the 1.0.0 layout the `would:` lines are, roughly: create system user `lkbuild`; create `/home/lkbuild/.ssh` and copy
the key, its public half, the SSH config and `known_hosts`; check `lkbuild` reaches GitHub, then remove `lkbridge`'s
copies; `/opt/lk-bridge/app` to `lkbuild:lkbuild` with nothing group- or world-writable; create `/opt/lk-bridge/bin` and
install `deploy.sh` and `lib.sh` there from the commit of step 2; possibly `/home/lkbridge` to 0750. The sudoers file is
unchanged in v1.0.1, so it should say `up to date`. If it **STOPPED** instead, it says why and what to do; fix that and
run `--check` again.

**6. Migrate** (🔒 sudo). Add `--local-health` if the public checks cannot run from the server (see step 11).

```bash
sudo /root/migrate-to-build-user.sh
```

It does steps 1 to 4 as the dry run listed, then **5. verifies as each user** (eleven `PASS` lines: `lkbuild` cannot read
the env file, the data directory, the database or `lkbridge`'s home, and cannot write the Node; `lkbridge` cannot write
anything in the app or the Node, and can read the env file and write the data directory), then **6. runs a normal
deploy** with `--force`, so `lkbuild` rebuilds the app from scratch and the bridge restarts. It ends with
`DEPLOY SUCCEEDED` and `MIGRATION FINISHED`.

If the key check fails ("lkbuild cannot read the repository"; git's own message is printed above it), nothing has been
removed from `lkbridge`. Run the command the message gives (`git ls-remote … HEAD` as `lkbuild`, in the deploy's
environment): it must print one line ending in `HEAD` and exit 0. Fix what git says (usually the key or `known_hosts`),
then run the script again. (1.0.1's first version checked with `ssh -T`, which GitHub ends with exit status 1 even on
success, so that check always failed; fixed by the v1.0.1 hotfix.) If it says there is no key to move, follow
[A new deploy key](#a-new-deploy-key) below and run it again.

**7. Check by hand** (🔒 sudo; the script has done this, but see it yourself):

```bash
sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh     # twelve PASS lines (step 11 of the install lists them)
sudo -u lkbuild test -r /etc/lk-bridge/lk-bridge.env && echo WRONG || echo "good: lkbuild cannot read the secrets"
sudo -u lkbridge touch /opt/lk-bridge/app/x 2>/dev/null && echo WRONG || echo "good: lkbridge cannot write the app"
ls -ld /opt/lk-bridge/app /opt/lk-bridge/bin                  # lkbuild lkbuild … app; root root … bin
sudo ls -l /home/lkbridge/.ssh/ /home/lkbuild/.ssh/            # the key is only in lkbuild's
sudo -u lkbuild git -C / ls-remote git@github.com:Airwolf1221/LK-Bridge.git HEAD   # one line: <commit id>  HEAD (exit 0)
curl -s http://127.0.0.1:8787/healthz                         # {"ok":true,"version":"1.0.1"}
```

**8. From now on, deploy with** `sudo /opt/lk-bridge/bin/deploy.sh` (🔒 sudo). The old command,
`sudo -u lkbridge /opt/lk-bridge/app/deploy/deploy.sh`, now stops and says so.

**9. Tidy up** (🔒 sudo, optional): `sudo rm /root/migrate-to-build-user.sh`. `lkbridge`'s old npm cache is no longer
used: `sudo rm -r /home/lkbridge/.npm` if you want the space back.

**10. ✋ Owner, optional: rotate the deploy key.** The key moved; it was not regenerated. It is read-only and only reads
this repository, but if you think `lkbridge` could ever have been compromised, make a new one for `lkbuild` as below,
add it on GitHub, then delete the old one there (_Settings → Deploy keys_).

### A new deploy key

Needed only if the script says there is no key to move, or for step 10. 🔒 sudo, then ✋ Owner on GitHub.

```bash
sudo install -d -o lkbuild -g lkbuild -m 0700 /home/lkbuild/.ssh
sudo -u lkbuild ssh-keygen -t ed25519 -N '' -C 'lk-bridge deploy key (lk.ottomoons.co.uk)' -f /home/lkbuild/.ssh/lk_bridge_deploy
sudo cat /home/lkbuild/.ssh/lk_bridge_deploy.pub              # the PUBLIC half
```

**✋ Owner:** add it on GitHub as in [step 3](#3-the-deploy-key-and-the-clone) (read-only), then create
`/home/lkbuild/.ssh/config` and pin `known_hosts` exactly as step 3 does, with `lkbuild` in place of `lkbridge`. Check
with `sudo -u lkbuild git -C / ls-remote git@github.com:Airwolf1221/LK-Bridge.git HEAD` (it must print one line and exit
0), then run the migration again.

### Going back to the 1.0.0 layout

Only if v1.0.1 must be abandoned (🔒 sudo throughout). The database needs no restore (see [Rollback](#rollback)).

```bash
sudo systemctl stop lk-bridge
sudo chown -R lkbridge:lkbridge /opt/lk-bridge/app
sudo install -d -o lkbridge -g lkbridge -m 0700 /home/lkbridge/.ssh
sudo sh -c 'for f in lk_bridge_deploy lk_bridge_deploy.pub config known_hosts; do install -o lkbridge -g lkbridge -m 0600 /home/lkbuild/.ssh/$f /home/lkbridge/.ssh/$f; done'
sudo -u lkbridge git -C /opt/lk-bridge/app checkout --detach <the 1.0.0 commit>
sudo -u lkbridge /opt/lk-bridge/app/deploy/deploy.sh --current --force
```

Then, once it runs: `sudo userdel -r lkbuild` and `sudo rm -r /opt/lk-bridge/bin`.
