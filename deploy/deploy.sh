#!/usr/bin/env bash
# Deploys the commit at the tip of origin/main (or another, see the options) and switches the bridge to it.
#
# Run as root, from the ROOT-OWNED installed copy (v1.0.1, ADR 0020):
#
#   sudo /opt/lk-bridge/bin/deploy.sh [options]
#
# Never run deploy/deploy.sh from a checkout or a release as root: those belong to the build user, so anything there
# could have been changed by code that ran during a build. This script refuses to run from inside them.
#
# OPS4 (ADR 0137): build while the old version runs. The layout:
#   /opt/lk-bridge/build             lkbuild's git checkout: fetched, installed and built here, while the bridge runs
#   /opt/lk-bridge/releases/<commit> one directory per commit, root's directory, filled by lkbuild, never written after
#   /opt/lk-bridge/app               root's symbolic link to the running release (the service's path; the unit is as before)
# The new release is fetched, installed, built, staged and checked while the bridge keeps running from its own release,
# which is never touched. The service stops only for the backup, the switch of the link (one rename), the migrations,
# the start and the health wait. A failed fetch, install, build or check changes nothing: the old version never stopped.
# `npm ci` runs only when package-lock.json or the private Node's version changed since the last install; otherwise the
# installed packages are reused (the build checkout keeps node_modules; a release links the running release's packages
# when they are the same install, or copies the build's). tsc builds incrementally (dist/.tsbuildinfo, inside dist, so it
# cannot outlive the outputs it describes), and a release takes only the outputs whose source is in its commit. The last
# three releases are kept. Every step prints its time; the deploy ends with how long the bridge was down.
# A server still on the old layout (app a checkout) is moved once by migrate-to-releases.sh (runbook, "Moving to
# release directories (OPS4)"); this script installs that script, then stops and says so.
#
# Options. OPS3 (ADR 0115): a normal deploy needs none. It brings the env file into step and installs the release's own
# deploy scripts and units by itself, the latter only once root has confirmed with GitHub that they are exactly GitHub's.
#   --previous        switch back to the release that ran before this one (already built: no fetch, no build). The
#                     quick rollback (runbook, "Rollback"). Like --current, it neither syncs the env file nor installs
#                     deploy scripts or units unless --sync-env or --update-self is given.
#   --current         deploy the commit checked out in the build checkout, without fetching or fast-forwarding (its
#                     release is reused when it is still kept, else built). To roll back further than --previous: check
#                     the commit out there first (docs/runbook-deploy.md, "Rollback").
#   --force           redeploy even though the running release is already origin/main's (the stop, backup, migrations
#                     and start again; the release is reused).
#   --local-health    health-check only 127.0.0.1:8787 (the public checks need the Caddy block and DNS).
#   --no-sync-env     do not touch the env file: if it is not in step with this release's deploy/env.template, stop.
#   --no-update-self  do not install the release's deploy scripts or units: if a deploy script differs, stop; a unit
#                     that differs is only warned about, at the end.
#   --sync-env        the default (accepted, and harmless); with --current or --previous, sync the env file to that
#                     commit's template.
#   --update-self     the default (accepted, and harmless); with --current or --previous, install that commit's deploy
#                     scripts and units, after showing the difference and asking (GitHub can vouch only for main's tip).
#   --yes             answer yes to the question asked when GitHub cannot confirm the files to install.
#
# The env file (env-sync). When it is not in step with the release's template, env-sync updates it once the new release
# is built (still before the stop): a backup first, then the edit, printing each change by name (never a value), then
# the NEW build's boot check, which puts the backup back if the file would be refused. If the deploy then fails before
# the switch, the file is put back as it was, so the old version starts again on its own settings. A missing secret
# (only the owner can supply it) always stops the deploy with ACTION NEEDED, after adding a commented-out placeholder
# line for it. Before env-sync writes anything, the release's env.template and package.json (its release version) are
# confirmed with GitHub as the scripts are (below): a mismatch is the ALARM; if GitHub cannot be reached, the changes
# are shown and the deploy asks.
#
# The deploy scripts and units. When the installed deploy.sh, lib.sh, env-sync.sh, env-sync.mjs or
# migrate-to-releases.sh, the bridge's unit (lk-bridge.service) or the other units (lk-bridge-backup.service and .timer,
# lk-bridge-offsite.service, .timer and .path; one not installed yet is installed) differ from the release's, root
# confirms with GitHub's REST API (public, no token; curl, and the root-owned Node to read the answer) that the commit
# being deployed is origin/main's commit there and that each file's blob hash is the one in GitHub's tree for it. Then
# it installs them without asking: one line per file, the full difference saved beside the unit backups
# (/etc/systemd/system/lk-bridge-update.<time>.diff, root only), each installed unit backed up first (<unit>.bak.<time>).
# A new deploy.sh or lib.sh is run again with the same options. The bridge's unit is installed just before the service
# starts again (`systemctl daemon-reload` first), the other units just before that, with their timers and the path unit
# enabled.
#   - A mismatch stops the deploy with an ALARM, before anything is installed or changed: the checkout belongs to the
#     build user, and code run during a build could have changed what git shows there.
#   - If GitHub cannot be reached (or rate-limits), the difference is shown in full and the deploy asks, as before.
#
# Who does what. Root only orchestrates: it never runs git, npm, node or a script from a checkout or a release itself
# (it switches the link, makes and removes release directories, and installs the verified deploy files). Every phase
# drops to the user it needs, with `runuser` and a clean environment (`env -i`: no inherited variable, so no secret):
#
#   lkbuild  (owns /opt/lk-bridge/build and the releases' contents; cannot read /etc/lk-bridge or /var/lib/lk-bridge)
#            git status / fetch / merge --ff-only / archive, npm ci (when needed), the build, staging the release
#   lkbridge (runs the service; reads the env file and the app; writes only /var/lib/lk-bridge; cannot write the app)
#            the boot check, the pre-deploy backup, the database migrations, the health check, and the stop and start
#            of the service through its narrow sudoers rule (deploy/sudoers.lk-bridge)
#
# What it does, in order
#   1. Pre-flight: root, the installed copy, both users and the layout (lkbuild owns the build checkout and is not in the
#      lkbridge group; releases/ and the app link are root's; the private Node 24 is root-owned), the one-time
#      prerequisites (the private Node, sqlite3 and pigz: never installed or downloaded here; pigz missing is a warning,
#      the backup then uses gzip -6), the env file readable by lkbridge, a CLEAN build checkout, the sudo rule, and that
#      origin/main is a fast-forward of it. Then the installed deploy scripts and units are compared with the release's
#      own copies (OPS1; OPS3: confirmed with GitHub and installed, see above), and the env file with the release's
#      env.template (env-sync --check). Nothing has changed yet, except the deploy scripts themselves.
#   2. The release, while the bridge runs: as lkbuild, git merge --ff-only, npm ci (or reused), the build, and staging
#      into releases/<commit> (the commit's files, its build output, the packages). Reused as it is when that commit's
#      release is still kept. Then the checks on what will be started: nothing in it writable by lkbridge, the release's
#      own permission checks (healthcheck.sh --permissions-only, as lkbridge), env-sync if needed, and the new build's
#      configuration check on the env file (the boot check).
#   3. The downtime: stops the service (as lkbridge, through sudo; SIGTERM parks every job at its next step boundary, at
#      most about 18 s, CR-2026-11-R3 fix A), takes a `pre-deploy` backup (the release's backup.sh, as lkbridge),
#      switches the link (one rename), runs the migrations (as lkbridge), installs changed units, starts the service and
#      waits for /healthz.
#   4. Runs healthcheck.sh as lkbridge (with its permission checks), keeps the newest three releases, prints where the
#      time went, the downtime ("The bridge was down for N s (...)") and DEPLOY SUCCEEDED or DEPLOY FAILED.
#
# Why stop instead of using the admin API to drain: /api/admin accepts only the owner's browser session (ADR 0013,
# ADR 0015). Stopping the service gives the same drain through the signal handler, with no credential on the server.
#
# Failure: before the switch, the old release is untouched; if the service was already stopped (the backup failed), it
# is started again on it. After the switch, the service is left stopped and the message says exactly what to run
# (--previous switches back).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "${here}/lib.sh"

app_dir="$LKB_APP_DIR"
build_dir="$LKB_BUILD_DIR"
releases_dir="$LKB_RELEASES_DIR"
history_file="${releases_dir}/HISTORY"
keep_releases=3
branch="${DEPLOY_BRANCH:-main}"
mode=fetch
force=0
# OPS3 (ADR 0115): both are on by default for a normal deploy, off for --current and --previous (a rollback) unless
# asked for. "auto" until the options are read.
sync_env=auto
update_self=auto
yes=0
health_args=()
orig_args=("$@")
while (($# > 0)); do
  case "$1" in
    --current) mode=current ;;
    --previous) mode=previous ;;
    --force) force=1 ;;
    --local-health) health_args+=(--local-only) ;;
    --sync-env) sync_env=1 ;;
    --no-sync-env) sync_env=0 ;;
    --update-self) update_self=1 ;;
    --no-update-self) update_self=0 ;;
    --yes) yes=1 ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed -E 's/^# ?//'
      exit 0
      ;;
    *) die "Unknown option '$1'. See --help." ;;
  esac
  shift
done
# OPS3: a normal deploy syncs the env file and installs the release's (verified) deploy scripts and units by itself. A
# rollback (--current, --previous) does neither unless asked: an older template would comment out newer settings, and
# older scripts would replace newer ones.
if [[ "$sync_env" == auto ]]; then
  if [[ "$mode" == fetch ]]; then sync_env=1; else sync_env=0; fi
fi
if [[ "$update_self" == auto ]]; then
  if [[ "$mode" == fetch ]]; then update_self=1; else update_self=0; fi
fi

build_user="$LKB_BUILD_USER"
svc_user="$LKB_SERVICE_USER"
build_home="$(getent passwd "$build_user" | cut -d: -f6 || true)"
svc_home="$(getent passwd "$svc_user" | cut -d: -f6 || true)"
node_path="${LKB_NODE_DIR}/bin:/usr/local/bin:/usr/bin:/bin"
# git's SSH for the build user: never prompt (a deploy must not hang), give up on a dead connection. The migration script
# checks GitHub access with exactly this environment (test/unit/deploy-files.test.ts keeps the two in step).
git_ssh_command='ssh -o BatchMode=yes -o ConnectTimeout=15'

# The checkout git runs in: the build checkout (OPS4), or the app itself on a server not yet moved to release
# directories (only the pre-flight and the self-update run there; then the deploy stops and says to move it).
if [[ -L "$app_dir" ]]; then
  layout=releases
  checkout_dir="$build_dir"
elif [[ -d "$app_dir" ]]; then
  layout=legacy
  checkout_dir="$app_dir"
else
  layout=none
  checkout_dir="$build_dir"
fi

# as_build CMD...: runs CMD as the build user in the checkout, with a clean environment and umask 022 (so lkbridge can
# read what it writes and write none of it). LKB_RUNAS exists so tests can exercise the script without two users.
as_build() {
  # shellcheck disable=SC2016 # the inner script's $1 and $@ belong to the inner bash
  ${LKB_RUNAS:-runuser -u} "$build_user" -- env -i HOME="$build_home" USER="$build_user" LOGNAME="$build_user" \
    PATH="$node_path" LANG=C.UTF-8 GIT_SSH_COMMAND="$git_ssh_command" \
    bash -c 'umask 022 && cd "$1" && shift && exec "$@"' lkb-build "$checkout_dir" "$@"
}

# as_service CMD...: runs CMD as the service user with a clean environment. Only non-secret settings are passed: the
# paths the scripts need (all from lib.sh, overridable for tests). The env file is read by the scripts themselves.
as_service() {
  # shellcheck disable=SC2016 # the inner script's $1 and $@ belong to the inner bash
  ${LKB_RUNAS:-runuser -u} "$svc_user" -- env -i HOME="$svc_home" USER="$svc_user" LOGNAME="$svc_user" \
    PATH="$node_path" LANG=C.UTF-8 \
    LKB_ROOT="$LKB_ROOT" LKB_NODE_DIR="$LKB_NODE_DIR" LKB_RUNTIME_DIR="$LKB_RUNTIME_DIR" LKB_APP_DIR="$LKB_APP_DIR" \
    LKB_BIN_DIR="$LKB_BIN_DIR" LKB_ENV_FILE="$LKB_ENV_FILE" LKB_DATA_DIR="$LKB_DATA_DIR" LKB_SERVICE="$LKB_SERVICE" \
    LKB_BUILD_USER="$LKB_BUILD_USER" LKB_SERVICE_USER="$LKB_SERVICE_USER" \
    LKB_RELEASES_DIR="$LKB_RELEASES_DIR" LKB_BUILD_DIR="$LKB_BUILD_DIR" \
    ${LKB_SYSTEMCTL:+LKB_SYSTEMCTL="$LKB_SYSTEMCTL"} ${LKB_PIGZ:+LKB_PIGZ="$LKB_PIGZ"} \
    bash -c 'umask 077 && cd "$1" && shift && exec "$@"' lkb-service "$app_dir" "$@"
}

# The service is stopped and started by lkbridge through its sudoers rule (sudo -n never prompts: a missing rule fails
# at once). LKB_SUDO and LKB_SYSTEMCTL exist so the script can be exercised on a machine without the service.
systemctl_bin="${LKB_SYSTEMCTL:-/usr/bin/systemctl}"
svc() {
  if [[ -n "${LKB_SUDO+set}" ]]; then
    # shellcheck disable=SC2086 # LKB_SUDO is a test seam holding a command prefix (empty: none)
    as_service ${LKB_SUDO} "$systemctl_bin" "$1" "$LKB_SERVICE"
  else
    as_service sudo -n "$systemctl_bin" "$1" "$LKB_SERVICE"
  fi
}

# The installed deploy scripts (OPS1): what --update-self installs, and with which mode. OPS4: the layout move too, so
# the owner runs a copy GitHub has vouched for.
self_files=(deploy.sh:0755 lib.sh:0644 env-sync.sh:0755 env-sync.mjs:0644 migrate-to-releases.sh:0755)
# A root-only scratch directory (mktemp -d is 0700) for this release's copies of those files and of its env.template,
# read out of git by the build user as text and never run from here, and for the env file's copy (below).
work_dir="$(mktemp -d)"

# confirm QUESTION: asks on the terminal unless --yes was given; fails on anything but y or yes (and on no input).
confirm() {
  ((yes)) && return 0
  local answer=""
  printf '%s [y/N] ' "$1"
  read -r answer || answer=""
  [[ "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]
}

# OPS4: every step's time. timed_note LABEL SECONDS [DETAIL] prints "  LABEL: N s" and keeps it for the summary.
timings=()
timed_note() {
  local label="$1" secs="$2" detail="${3:-}"
  timings+=("${label}|${secs}|${detail}")
  log "  ${label}: ${secs} s${detail:+ (${detail})}"
}

step="starting"
stopped_by_us=0
started_again=0
switched=0
env_saved=""
prev_sha=""
new_sha=""

# restore_env: puts the env file back as it was before env-sync edited it during this deploy (the old version then
# starts on its own settings). The copy is in the root-only work directory; put back beside the file, then renamed.
restore_env() {
  [[ -n "$env_saved" && -f "$env_saved" ]] || return 0
  cmp -s -- "$env_saved" "$LKB_ENV_FILE" && return 0
  cp --preserve=mode,ownership,timestamps -- "$env_saved" "${LKB_ENV_FILE}.deploy-restore"
  mv -f -- "${LKB_ENV_FILE}.deploy-restore" "$LKB_ENV_FILE"
  echo "Put ${LKB_ENV_FILE} back as it was before this deploy (env-sync's backup is beside it)." >&2
}

on_exit() {
  local rc=$?
  if ((rc != 0)); then
    echo >&2
    echo "==================== DEPLOY FAILED (during: ${step}) ====================" >&2
    if ((switched == 0)); then
      restore_env || true
      if ((stopped_by_us)); then
        echo "The running release was not changed. Starting it again (${prev_sha:0:9}) ..." >&2
        if svc start; then echo "The previous version is running again." >&2; else echo "Could not start it: run 'sudo systemctl start lk-bridge'." >&2; fi
      else
        echo "Nothing was changed: the old version kept running (${prev_sha:0:9}); the service was not touched." >&2
      fi
    elif ((started_again)); then
      echo "The NEW version (${new_sha:0:9}) was started, but a check after the start failed (above). It is still running." >&2
      echo "Fix what failed and run the health check again, or switch back to ${prev_sha:0:9} (already built):" >&2
      echo "  sudo ${here}/deploy.sh --previous" >&2
    else
      echo "The service is STOPPED. The app now points at the new release ${new_sha:0:9}." >&2
      echo "Read what failed above, then either fix it and run: sudo ${here}/deploy.sh --current --force" >&2
      echo "or switch back to ${prev_sha:0:9} (already built): sudo ${here}/deploy.sh --previous" >&2
      echo "If the migrations had started, the older build may need the pre-deploy backup (runbook, 'Rollback')." >&2
    fi
    echo "Logs: sudo journalctl -u ${LKB_SERVICE} -n 100 --no-pager" >&2
  fi
  rm -rf -- "$work_dir"
  exit "$rc"
}
trap on_exit EXIT

# ---------------------------------------------------------------- 1. pre-flight
step="pre-flight checks"
t_pre="$(lkb_now)"
if [[ "$(id -u)" -ne 0 && -z "${LKB_RUNAS:-}" ]]; then
  die "Run this as root, from the installed copy: sudo ${LKB_BIN_DIR}/deploy.sh   (since v1.0.1 the deploy switches to lkbuild and lkbridge itself; 'sudo -u lkbridge deploy.sh' is the old way, see docs/runbook-deploy.md)"
fi
for d in "$app_dir" "$build_dir" "$releases_dir"; do
  case "$here/" in
    "$d"/* | "$(readlink -f -- "$d" 2>/dev/null || echo "$d")"/*)
      die "This is a copy inside the checkout or a release, which the build user can change. Run the installed copy: sudo ${LKB_BIN_DIR}/deploy.sh (install or update it as the runbook says)."
      ;;
  esac
done
if [[ -z "${LKB_RUNAS:-}" ]]; then
  for f in "$here" "${here}/deploy.sh" "${here}/lib.sh" "${here}/env-sync.sh" "${here}/env-sync.mjs" "${here}/migrate-to-releases.sh"; do
    [[ -e "$f" ]] || continue # a missing env-sync or layout script is reported (and installed by --update-self) below
    [[ "$(stat -c '%u' -- "$f")" == 0 ]] || die "${f} is not owned by root. The deploy scripts run as root, so only root may own them."
    [[ $((8#$(stat -c '%a' -- "$f") & 8#022)) -eq 0 ]] || die "${f} is writable by its group or by others. chmod go-w it."
  done
fi
for u in "$build_user" "$svc_user"; do
  id -u "$u" >/dev/null 2>&1 || die "User '${u}' does not exist. An existing install must be migrated first: deploy/migrate-to-build-user.sh (runbook, 'Migrating an existing install to v1.0.1')."
done
[[ -n "$build_home" && -d "$build_home" ]] || die "${build_user} has no home directory."
lkb_in_group "$build_user" "$svc_user" && die "${build_user} is a member of group ${svc_user}, so it could read the env file. Remove it: sudo gpasswd -d ${build_user} ${svc_user}"

# The layout (OPS4). On the old layout only the self-update below runs; then the deploy stops and says to move it.
case "$layout" in
  none) die "${app_dir} does not exist." ;;
  legacy)
    [[ "$(stat -c '%U' -- "$app_dir")" == "$build_user" ]] || die "${app_dir} is owned by $(stat -c '%U' -- "$app_dir"), not ${build_user}. Run deploy/migrate-to-build-user.sh first."
    ;;
  releases)
    [[ -d "$build_dir" ]] || die "${build_dir} (the build checkout) does not exist. Finish the move with migrate-to-releases.sh (runbook, 'Moving to release directories (OPS4)')."
    [[ "$(stat -c '%U' -- "$build_dir")" == "$build_user" ]] || die "${build_dir} is owned by $(stat -c '%U' -- "$build_dir"), not ${build_user}."
    [[ -d "$releases_dir" && ! -L "$releases_dir" ]] || die "${releases_dir} is not a directory."
    [[ $((8#$(stat -c '%a' -- "$releases_dir") & 8#022)) -eq 0 ]] || die "${releases_dir} is writable by its group or by others: only root may add, rename or remove a release. chmod go-w it."
    if [[ -z "${LKB_RUNAS:-}" ]]; then
      [[ "$(stat -c '%u' -- "$releases_dir")" == 0 ]] || die "${releases_dir} is not owned by root: only root may add, rename or remove a release."
      [[ "$(stat -c '%u' -- "$app_dir")" == 0 ]] || die "The link ${app_dir} is not owned by root."
      [[ "$(stat -c '%u' -- "$(dirname -- "$app_dir")")" == 0 && $((8#$(stat -c '%a' -- "$(dirname -- "$app_dir")") & 8#022)) -eq 0 ]] \
        || die "$(dirname -- "$app_dir") must be root's and writable only by root (it holds the app link)."
    fi
    prev_sha="$(lkb_current_release)"
    [[ -n "$prev_sha" ]] || die "${app_dir} does not point at a release (${releases_dir}/<commit>): it points at '$(readlink -- "$app_dir")'. Unexpected; check it by hand."
    [[ -f "${releases_dir}/${prev_sha}/dist/server.js" ]] || die "The running release ${releases_dir}/${prev_sha} has no dist/server.js. Unexpected; check it by hand."
    ;;
esac

# Root runs the private Node once (its version check), so it must be root's: owned by root and writable by nobody else.
if [[ -z "${LKB_RUNAS:-}" && -e "${LKB_NODE_DIR}/bin/node" ]]; then
  [[ "$(stat -L -c '%u' -- "${LKB_NODE_DIR}/bin/node")" == 0 ]] || die "The private Node is not owned by root; reinstall it with deploy/install-node.sh."
  [[ -z "$(find "$LKB_RUNTIME_DIR" ! -type l \( ! -uid 0 -o -perm /022 \) -print -quit 2>/dev/null)" ]] \
    || die "Something under ${LKB_RUNTIME_DIR} is not root's or is writable by others. Reinstall Node with deploy/install-node.sh."
fi
# The one-time prerequisites (OPS4): confirmed here, never installed or downloaded by a deploy (runbook, "What runs
# once and what runs each deploy").
use_private_node
node_version="$(node --version)"
command -v git >/dev/null 2>&1 || die "git is not installed (one-time: sudo apt install -y git)."
command -v sqlite3 >/dev/null 2>&1 || die "sqlite3 is not installed; the pre-deploy backup needs it (one-time: sudo apt install -y sqlite3)."
command -v curl >/dev/null 2>&1 || die "curl is not installed (one-time: sudo apt install -y curl)."
if ! command -v "${LKB_PIGZ:-pigz}" >/dev/null 2>&1; then
  warn "pigz is not installed: the pre-deploy backup compresses with gzip -6 on one core, which keeps the bridge down longer. One-time: sudo apt install -y pigz"
fi
as_service test -r "$LKB_ENV_FILE" || die "${svc_user} cannot read ${LKB_ENV_FILE}. Create it from deploy/env.template (runbook, 'The env file')."
if [[ -z "${LKB_RUNAS:-}" ]] && as_build test -r "$LKB_ENV_FILE"; then
  die "${build_user} can read ${LKB_ENV_FILE}. It must be root:${svc_user} 0640 inside /etc/lk-bridge (root:${svc_user} 0750)."
fi
as_build git rev-parse --git-dir >/dev/null 2>&1 || die "${checkout_dir} is not a git checkout (or ${build_user} cannot read it)."

dirty="$(as_build git status --porcelain)"
if [[ -n "$dirty" ]]; then
  printf '%s\n' "$dirty" >&2
  die "The checkout (${checkout_dir}) has local changes or untracked files (listed above). Refusing to deploy over them; remove or stash them."
fi
if [[ -z "${LKB_SUDO+set}" ]]; then
  for action in start stop restart status; do
    as_service sudo -n -l "$systemctl_bin" "$action" "$LKB_SERVICE" >/dev/null 2>&1 \
      || die "sudo does not allow 'systemctl ${action} ${LKB_SERVICE}' for ${svc_user}. Install deploy/sudoers.lk-bridge (runbook, 'The sudo rule')."
  done
fi

[[ "$layout" == legacy ]] && prev_sha="$(as_build git rev-parse HEAD)"
build_head="$(as_build git rev-parse HEAD)"
timed_note "pre-flight" "$(lkb_took "$t_pre")"
case "$mode" in
  fetch)
    current_branch="$(as_build git symbolic-ref --short -q HEAD || true)"
    [[ "$current_branch" == "$branch" ]] || die "The checkout (${checkout_dir}) is on '${current_branch:-a detached HEAD}', not '${branch}'. To deploy that exact commit use --current; to return to ${branch}: sudo runuser -u ${build_user} -- git -C ${checkout_dir} checkout ${branch}."
    log "Fetching origin/${branch} (as ${build_user}) ..."
    t0="$(lkb_now)"
    as_build git fetch --prune origin "$branch"
    timed_note "fetch" "$(lkb_took "$t0")"
    as_build git merge-base --is-ancestor HEAD "origin/${branch}" \
      || die "origin/${branch} is not a fast-forward of the checkout (local commits, or history was rewritten). Refusing to merge."
    new_sha="$(as_build git rev-parse "origin/${branch}")"
    ;;
  current) new_sha="$build_head" ;;
  previous)
    [[ "$layout" == releases ]] || die "--previous needs the release directories (OPS4). Move to them first: sudo ${LKB_BIN_DIR}/migrate-to-releases.sh"
    # The release that ran before this one: the newest line of the history that is not the running release and is still
    # kept.
    new_sha=""
    if [[ -f "$history_file" ]]; then
      while read -r _ sha; do
        [[ "$sha" =~ ^[0-9a-f]{40}$ && "$sha" != "$prev_sha" && -d "${releases_dir}/${sha}" ]] || continue
        new_sha="$sha"
        break
      done < <(tac -- "$history_file")
    fi
    [[ -n "$new_sha" ]] || die "There is no earlier release to go back to (${history_file} names none that is still kept). Nothing was changed."
    ;;
esac

# ---------------------------------------------------------------- 1b. the release's deploy scripts and units
# Each is compared with the copy in the commit being deployed (nothing changes here): the installed deploy scripts
# (OPS1: an outdated one is never used for a release that needs the new one), the bridge's unit and the other units
# (the nightly backup's and the off-site copy's; one that is not installed yet is installed). They hold no secrets.
step="checking the installed deploy scripts and units"
differs=()
for spec in "${self_files[@]}"; do
  f="${spec%%:*}"
  # A release from before a file existed (a rollback to it, say) has nothing to compare it with.
  as_build git cat-file -e "${new_sha}:deploy/${f}" 2>/dev/null || continue
  as_build git show "${new_sha}:deploy/${f}" >"${work_dir}/${f}"
  cmp -s "${work_dir}/${f}" "${here}/${f}" 2>/dev/null || differs+=("$spec")
done

# The bridge's own unit: installed in step 3, between the migrations and the start, so everything before it can still
# fail with the old unit and the old version untouched. Only one that is installed already is replaced.
unit_name="lk-bridge.service"
unit_installed="${LKB_UNIT_DIR}/${unit_name}"
unit_update=0
if ((update_self)) && [[ -f "$unit_installed" ]] \
  && as_build git cat-file -e "${new_sha}:deploy/${unit_name}" 2>/dev/null; then
  as_build git show "${new_sha}:deploy/${unit_name}" >"${work_dir}/${unit_name}"
  cmp -s "${work_dir}/${unit_name}" "$unit_installed" || unit_update=1
fi

# The other units (v2 E1b): installed by install_aux_units, just before the bridge starts again (or at once when there
# is nothing else to deploy). Unlike the bridge's own unit, one that is not installed yet IS installed: the runner does
# nothing until the owner sets the copy up on the dashboard.
aux_units=(lk-bridge-backup.service lk-bridge-backup.timer lk-bridge-offsite.service lk-bridge-offsite.timer lk-bridge-offsite.path)
aux_update=()
if ((update_self)); then
  for u in "${aux_units[@]}"; do
    as_build git cat-file -e "${new_sha}:deploy/${u}" 2>/dev/null || continue
    as_build git show "${new_sha}:deploy/${u}" >"${work_dir}/${u}"
    if [[ -f "${LKB_UNIT_DIR}/${u}" ]]; then cmp -s "${work_dir}/${u}" "${LKB_UNIT_DIR}/${u}" && continue; fi
    aux_update+=("$u")
  done
fi

# show_difference INSTALLED RELEASE LABEL: the difference in full (for the question asked when GitHub cannot confirm).
show_difference() {
  diff -uN --label "installed $1" --label "release ${new_sha:0:9} deploy/$3" "$1" "$2" || true
}

# record_difference INSTALLED RELEASE LABEL [TARGET]: appends the difference to this deploy's difference file, kept beside the
# unit backups (root only, 0600), and prints one line for the file (TARGET, for a file not installed before: /dev/null).
deploy_stamp="${LKB_DEPLOY_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
export LKB_DEPLOY_STAMP="$deploy_stamp"
diff_file="${LKB_UNIT_DIR}/lk-bridge-update.${deploy_stamp}.diff"
record_difference() {
  local added removed
  (
    umask 077
    {
      printf '# %s: installed by deploy.sh from %s (%s)\n' "$1" "${new_sha:0:12}" "$verified_how"
      diff -uN --label "installed $1" --label "release ${new_sha:0:9} deploy/$3" "$1" "$2" || true
    } >>"$diff_file"
  )
  added="$(diff -uN "$1" "$2" | grep -c '^+[^+]' || true)"
  removed="$(diff -uN "$1" "$2" | grep -c '^-[^-]' || true)"
  log "Installed ${4:-$1} (${verified_how}; +${added} -${removed} lines; the difference is in ${diff_file})."
}

# github_confirm WHAT REPO_PATH=LOCAL_FILE...: confirms with GitHub (lkb_github_verify, lib.sh) that the files root is about
# to act on are exactly GitHub's for the commit being deployed. Prints one line per file. Sets verify_rc: 0 confirmed,
# 2 GitHub could not confirm them (unreachable, rate-limited, or a rollback to a commit that is not the tip: the caller
# shows what would change and asks). A mismatch, or a commit that is not the branch's tip in fetch mode, raises the
# ALARM and exits here, before anything has changed.
github_confirm() {
  local what="$1"
  shift
  log "Confirming with GitHub (${LKB_GITHUB_REPO}) that ${what} exactly ${branch}'s ..."
  set +e
  verify_out="$(lkb_github_verify "$new_sha" "$branch" "$@" 2>"${work_dir}/verify.err")"
  verify_rc=$?
  set -e
  [[ -z "$verify_out" ]] || printf '%s\n' "$verify_out"
  verify_err="$(cat "${work_dir}/verify.err")"
  case "$verify_rc" in
    0) return 0 ;;
    1 | 3)
      if [[ "$verify_rc" == 3 && "$mode" != "fetch" ]]; then
        # A rollback deploys a commit that is not the tip: GitHub cannot vouch for it this way. Ask, as before OPS3.
        log "${verify_err} (--${mode} deploys a commit that is not ${branch}'s tip, so GitHub cannot confirm its files.)"
        verify_rc=2
        return 0
      fi
      [[ -z "$verify_err" ]] || printf '%s\n' "$verify_err" >&2
      cat >&2 <<ALARM

!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
ALARM: the release in the checkout is not exactly GitHub's ${branch} (above). Nothing was installed, nothing was changed,
and the service was not touched.

The checkout (${checkout_dir}) belongs to ${build_user}; code that ran during a build can change what \`git show\` gives
there. Do not install these files by hand and do not deploy this checkout. If a commit was pushed to ${branch} in the
last minute, run the deploy again. Otherwise look at the checkout before anything else (as ${build_user}:
\`git status\`, \`git remote -v\`, \`git replace -l\`, \`git fsck\`), and consider re-cloning it (runbook, "If the
deploy raises the alarm").
!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
ALARM
      exit 1
      ;;
    *)
      [[ -z "$verify_err" || "$mode" != fetch ]] || warn "${verify_err} Falling back to showing what would change and asking."
      verify_rc=2
      ;;
  esac
}

to_install=()
for spec in "${differs[@]+"${differs[@]}"}"; do to_install+=("deploy/${spec%%:*}=${work_dir}/${spec%%:*}"); done
((unit_update)) && to_install+=("deploy/${unit_name}=${work_dir}/${unit_name}")
for u in "${aux_update[@]+"${aux_update[@]}"}"; do to_install+=("deploy/${u}=${work_dir}/${u}"); done

verified_how="not checked"
if ((${#to_install[@]} > 0)) && ((update_self == 0)); then
  if ((${#differs[@]} > 0)); then
    for spec in "${differs[@]}"; do show_difference "${here}/${spec%%:*}" "${work_dir}/${spec%%:*}" "${spec%%:*}"; done
    differ_names="$(printf '%s ' "${differs[@]%%:*}")"
    if [[ "$mode" != "fetch" ]]; then
      # --current and --previous deploy a commit that is already there, often an older one (a rollback): never
      # downgrade the scripts that run as root by surprise. Say so, and carry on with the installed copies.
      warn "The installed deploy scripts differ from ${new_sha:0:9}'s (above). Carrying on with the installed ones (--${mode}); add --update-self to install the commit's copies instead."
    else
      die "The installed deploy scripts (${differ_names% }) differ from this release's (difference above), and --no-update-self was given. Nothing was changed. Run the deploy without --no-update-self to install them (they are checked against GitHub first)."
    fi
  fi
elif ((${#to_install[@]} > 0)); then
  # OPS3 (ADR 0115): installed without asking once root has confirmed with GitHub that they are exactly GitHub's.
  step="confirming the release's deploy files with GitHub"
  github_confirm "the ${#to_install[@]} deploy file(s) to install are" "${to_install[@]}"
  ((verify_rc != 0)) || verified_how="verified against GitHub's ${branch} at ${new_sha:0:12}"
  if [[ "$verify_rc" != 0 ]]; then
    # GitHub could not confirm them (unreachable, rate limited, or a rollback): show the difference and ask, as before.
    for spec in "${to_install[@]}"; do
      f="${spec#deploy/}"
      f="${f%%=*}"
      case "$f" in
        *.service | *.timer | *.path) show_difference "${LKB_UNIT_DIR}/${f}" "${work_dir}/${f}" "$f" ;;
        *) show_difference "${here}/${f}" "${work_dir}/${f}" "$f" ;;
      esac
    done
    install_names="$(for spec in "${to_install[@]}"; do f="${spec%%=*}"; printf '%s ' "${f#deploy/}"; done)"
    confirm "GitHub could not confirm them. Install ${install_names% } (the difference is above; installed units are backed up first)?" \
      || die "Nothing was installed or changed."
    verified_how="not confirmed with GitHub; installed after the difference was shown and accepted"
  fi
fi

if ((${#differs[@]} > 0)) && ((update_self)); then
  # Only deploy.sh and lib.sh are what this process runs: a change to either is run again; the others are read afresh
  # each time they are used.
  rerun=0
  for spec in "${differs[@]}"; do
    case "${spec%%:*}" in deploy.sh | lib.sh) rerun=1 ;; esac
  done
  ((rerun == 0)) || [[ -z "${LKB_SELF_UPDATED:-}" ]] || die "The deploy scripts still differ after they were installed. Install them by hand (runbook, 'Updating')."
  step="installing the release's deploy scripts"
  for spec in "${differs[@]}"; do
    f="${spec%%:*}"
    if [[ -f "${here}/${f}" ]]; then
      record_difference "${here}/${f}" "${work_dir}/${f}" "$f"
    else
      record_difference /dev/null "${work_dir}/${f}" "$f" "${here}/${f}"
    fi
    if [[ -z "${LKB_RUNAS:-}" ]]; then
      install -o root -g root -m "${spec##*:}" -- "${work_dir}/${f}" "${here}/${f}.new"
    else
      install -m "${spec##*:}" -- "${work_dir}/${f}" "${here}/${f}.new"
    fi
    mv -f -- "${here}/${f}.new" "${here}/${f}"
  done
  if ((rerun)); then
    log "Running the new ${here}/deploy.sh with the same options ..."
    rm -rf -- "$work_dir"
    trap - EXIT
    export LKB_SELF_UPDATED=1
    exec "${here}/deploy.sh" "${orig_args[@]+"${orig_args[@]}"}"
  fi
fi

# OPS4: a server not yet moved to release directories stops here. The scripts above are installed (the layout move among
# them, confirmed with GitHub); nothing else has changed.
if [[ "$layout" == legacy ]]; then
  if [[ -x "${here}/migrate-to-releases.sh" ]]; then
    hint="sudo ${here}/migrate-to-releases.sh --check   (then without --check)"
  else
    hint="run this deploy without --no-update-self first, which installs ${here}/migrate-to-releases.sh"
  fi
  die "This server still has the layout from before OPS4 (${app_dir} is the checkout, not a link to a release). Move it once: ${hint}; then deploy again (runbook, 'Moving to release directories (OPS4)'). Nothing else was changed and the service was not touched."
fi

if ((unit_update)) && [[ "$mode" == "fetch" && "$prev_sha" == "$new_sha" && $force -eq 0 ]]; then
  log "Already at origin/${branch}, but the unit changes: the service is restarted to apply it."
fi

# install_aux_units: installs the units chosen above (root:root 0644, any installed copy backed up first), reloads
# systemd, and enables (and starts) the timers and path units among them. The services are started by those.
install_aux_units() {
  ((${#aux_update[@]} > 0)) || return 0
  step="installing the other systemd units"
  local u
  for u in "${aux_update[@]}"; do
    if [[ -f "${LKB_UNIT_DIR}/${u}" ]]; then
      cp --preserve=mode,ownership,timestamps -- "${LKB_UNIT_DIR}/${u}" "${LKB_UNIT_DIR}/${u}.bak.${deploy_stamp}"
      log "Backed up ${LKB_UNIT_DIR}/${u} to ${LKB_UNIT_DIR}/${u}.bak.${deploy_stamp}."
    fi
    record_difference "${LKB_UNIT_DIR}/${u}" "${work_dir}/${u}" "$u"
    if [[ -z "${LKB_RUNAS:-}" ]]; then
      install -o root -g root -m 0644 -- "${work_dir}/${u}" "${LKB_UNIT_DIR}/${u}.new"
    else
      install -m 0644 -- "${work_dir}/${u}" "${LKB_UNIT_DIR}/${u}.new"
    fi
    mv -f -- "${LKB_UNIT_DIR}/${u}.new" "${LKB_UNIT_DIR}/${u}"
  done
  "$systemctl_bin" daemon-reload
  log "Reloaded systemd (daemon-reload)."
  for u in "${aux_update[@]}"; do
    case "$u" in
      *.timer | *.path)
        "$systemctl_bin" enable --now "$u"
        log "Enabled and started ${u}."
        ;;
    esac
  done
}

if [[ "$mode" == "fetch" && "$prev_sha" == "$new_sha" && $force -eq 0 && $unit_update -eq 0 ]]; then
  if ((${#aux_update[@]} > 0)); then
    install_aux_units
    log "Already running origin/${branch} (${prev_sha:0:9}): only the units above were installed; the bridge was not restarted."
  else
    log "Already running origin/${branch} (${prev_sha:0:9}). Nothing to deploy. Use --force to restart, back up and migrate anyway."
  fi
  rm -rf -- "$work_dir"
  trap - EXIT
  exit 0
fi

# ---------------------------------------------------------------- 1c. the env file against this release's template (OPS1)
# env-sync (the installed copy, as root; names only, never a value) compares the env file with the env.template of the
# commit being deployed. Nothing changes here. A missing secret stops the deploy (only the owner can supply it). OPS3
# (ADR 0115): any other difference is applied once the release is built, where the new code can check the result
# before anything else changes, without asking (env-sync backs the file up first and prints what it changes, by name
# only). With --no-sync-env a difference stops the deploy, as before; with --current or --previous (a rollback) it is
# left alone unless --sync-env is given, since an older template would comment out newer settings: the boot check
# then decides.
step="checking the env file against this release's env.template"
sync_args=()
env_changes=0
# confirm_env_source QUESTION: before env-sync writes anything from this release's env.template (and the release
# version it reads from package.json), confirms both with GitHub as the deploy scripts are (github_confirm, above): a
# mismatch is the ALARM, before anything has changed. When GitHub cannot confirm them, the changes env-sync listed
# above are the ones asked about (--yes answers). Only the --check (which reads the template as data, with the
# installed env-sync, and writes nothing) runs before it.
confirm_env_source() {
  step="confirming the release's env.template with GitHub"
  github_confirm "the env.template and package.json env-sync reads are" \
    "deploy/env.template=${work_dir}/env.template" "package.json=${work_dir}/package.json"
  if ((verify_rc != 0)); then
    confirm "GitHub could not confirm this release's env.template. $1" || die "Nothing was changed."
  fi
  step="checking the env file against this release's env.template"
}
if as_build git cat-file -e "${new_sha}:deploy/env.template" 2>/dev/null && [[ -x "${here}/env-sync.sh" ]]; then
  as_build git show "${new_sha}:deploy/env.template" >"${work_dir}/env.template"
  as_build git show "${new_sha}:package.json" >"${work_dir}/package.json"
  sync_args=(--template "${work_dir}/env.template" --release "$(lkb_release_version "${work_dir}/package.json")")
  set +e
  gate="$(LKB_FROM_DEPLOY=1 "${here}/env-sync.sh" --check "${sync_args[@]}")"
  gate_rc=$?
  set -e
  [[ -z "$gate" ]] || printf '%s\n' "$gate"
  case "$gate_rc" in
    0) ;;
    1)
      if grep -q '^ACTION NEEDED' <<<"$gate"; then
        if ((sync_env)); then
          confirm_env_source "Add the placeholder lines named above to ${LKB_ENV_FILE} (backup first)?"
          # Only the commented-out placeholder lines: inert for the running version and for this one.
          LKB_FROM_DEPLOY=1 "${here}/env-sync.sh" --placeholders-only --yes --no-boot-check "${sync_args[@]}" || true
        fi
        if ((sync_env)); then hint='the placeholder lines are at the end'; else hint='or run this again with --sync-env to add placeholder lines for them'; fi
        die "ACTION NEEDED (above): only you can supply these values. Fill them in (sudoedit ${LKB_ENV_FILE}; ${hint}), then run the deploy again. The deploy stopped before changing anything else; the service was not touched."
      fi
      if ((sync_env == 0)) && [[ "$mode" != "fetch" ]]; then
        warn "The env file is not in step with ${new_sha:0:9}'s env.template (above). Not changing it for --${mode} (an older template would comment out newer settings); the boot check below decides whether this build accepts it. Add --sync-env to sync it to this commit's template."
      elif ((sync_env == 0)); then
        die "The env file is not in step with this release's env.template (above), and --no-sync-env was given. Nothing was changed. Run the deploy without --no-sync-env to let it update the file (once the release is built, with a backup and a boot check)."
      else
        confirm_env_source "Apply the changes above to ${LKB_ENV_FILE} once the release is built (backup first, boot check after)?"
        log "The env file will be brought into step with this release's env.template once the release is built (backup first, boot check after)."
        env_changes=1
      fi
      ;;
    *) die "env-sync could not check the env file (above). Nothing was changed." ;;
  esac
else
  warn "Not checking the env file against the template: ${new_sha:0:9} has no deploy/env.template, or ${here}/env-sync.sh is not installed."
fi

log "Deploying: ${prev_sha:0:9} -> ${new_sha:0:9}  (${mode} mode; the bridge keeps running until the release is ready)"
if [[ "$mode" == "fetch" && "$prev_sha" != "$new_sha" ]] && as_build git cat-file -e "${prev_sha}^{commit}" 2>/dev/null; then
  # FB-131: the list is only a preview, so a failure here is a warning and the deploy goes on.
  step="listing the commits to deploy (preview)"
  commit_preview "$prev_sha" "$new_sha" as_build git \
    || warn "Could not list the commits from ${prev_sha:0:9} to ${new_sha:0:9} (above). That list is only a preview: carrying on with the deploy."
fi
step="preparing the release"

db_path="$(env_file_get DB_PATH)"
db_path="${db_path:-${LKB_DATA_DIR}/bridge.db}"
port="$(env_file_get PORT)"
port="${port:-8787}"

# ---------------------------------------------------------------- 2. the release, built while the bridge runs (OPS4)
release_dir="${releases_dir}/${new_sha}"
partial="${release_dir}.partial"
prev_release="${releases_dir}/${prev_sha}"

# The staging, as the build user in the build checkout: the commit's own files (git archive, so nothing stray from the
# checkout comes along), the build output whose source is in the commit (an output whose source was deleted stays behind
# in the checkout and is left out here), the dashboard, and the packages: linked from the running release when it holds
# the same install (its node_modules/.lkb-deps matches; hard links, and neither release is ever written again), copied
# from the checkout otherwise (without the tools' caches). Prints one summary line. Arguments: commit, the partial
# directory, the running release.
# shellcheck disable=SC2016 # the script's $1, $2, $3 and its variables belong to the inner bash
stage_script='set -euo pipefail
sha="$1"; out="$2"; running="$3"
git archive --format=tar "$sha" | tar -x -C "$out"
list="$(mktemp)"; trap '\''rm -f "$list"'\'' EXIT
kept=0; left=0
while IFS= read -r -d "" f; do
  f="${f#./}"; base="${f%.map}"; ok=0
  case "$base" in
    *.tsbuildinfo) ok=0 ;;
    *.js) stem="${base%.js}"; [[ -e "$out/src/$stem.ts" || -e "$out/src/$stem.tsx" || -e "$out/src/$stem.js" || -e "$out/src/$stem.mts" ]] && ok=1 ;;
    *) [[ -e "$out/src/$base" ]] && ok=1 ;;
  esac
  if ((ok)); then printf "%s\0" "$f" >>"$list"; kept=$((kept + 1)); else left=$((left + 1)); fi
done < <(cd dist && find . -type f -print0)
mkdir -p "$out/dist"
tar -C dist --null -T "$list" -cf - | tar -C "$out/dist" -xf -
mkdir -p "$out/ui"
cp -a ui/dist "$out/ui/dist"
want="$(cat node_modules/.lkb-deps 2>/dev/null || true)"
have="$(cat "$running/node_modules/.lkb-deps" 2>/dev/null || true)"
if [[ -n "$want" && "$want" == "$have" ]]; then
  cp -al "$running/node_modules" "$out/node_modules"
  how="linked from the running release (the same install)"
else
  cp -a node_modules "$out/node_modules"
  rm -rf "$out/node_modules/.cache" "$out/node_modules/.vite" "$out/node_modules/.vite-temp"
  how="copied from the build checkout"
fi
echo "Staged ${sha:0:9}: the commit'\''s files, ${kept} build files (${left} left out: no source in this commit, or the build record), the dashboard, and the packages ${how}."'

reused=0
if [[ -d "$release_dir" ]]; then
  reused=1
  log "Release ${new_sha:0:9} is already built (${release_dir}); reusing it, after the same checks."
  rel_node="$(sed -nE 's/.*node=([^ ]+).*/\1/p' "${release_dir}/node_modules/.lkb-deps" 2>/dev/null || true)"
  if [[ -n "$rel_node" && "$rel_node" != "$node_version" ]]; then
    warn "Release ${new_sha:0:9} was installed with Node ${rel_node}; the private Node is now ${node_version}."
  fi
else
  if [[ "$mode" == "fetch" && "$build_head" != "$new_sha" ]]; then
    step="updating the build checkout"
    as_build git merge --ff-only "origin/${branch}"
  fi
  [[ "$(as_build git rev-parse HEAD)" == "$new_sha" ]] || die "The build checkout is not at ${new_sha:0:9}. Nothing was changed."

  # Dependencies: npm ci only when package-lock.json or the private Node changed since the last install.
  step="installing dependencies"
  lock_sum="$(as_build sha256sum package-lock.json | cut -d' ' -f1)"
  want_deps="lock=${lock_sum} node=${node_version}"
  have_deps="$(as_build cat node_modules/.lkb-deps 2>/dev/null || true)"
  t0="$(lkb_now)"
  if [[ "$have_deps" == "$want_deps" ]]; then
    timed_note "install" "$(lkb_took "$t0")" "reused: package-lock.json and Node ${node_version} unchanged since the last install"
  else
    if [[ -z "$have_deps" ]]; then why="no record of the last install"; elif [[ "$have_deps" != "lock=${lock_sum} "* ]]; then why="package-lock.json changed"; else why="the private Node changed"; fi
    log "Installing dependencies (npm ci, as ${build_user}: ${why}) ..."
    as_build npm ci --no-audit --no-fund
    # shellcheck disable=SC2016 # the inner script's $1 belongs to the inner bash
    as_build bash -c 'printf "%s\n" "$1" > node_modules/.lkb-deps' lkb-deps "$want_deps"
    timed_note "install" "$(lkb_took "$t0")" "npm ci: ${why}"
  fi

  # The build: incremental where it cannot go stale. tsc keeps its record inside dist (tsconfig.build.json), so the two
  # go together; a record without its main output is removed, and the next build is a full one.
  step="building"
  as_build bash -c '[[ -f dist/server.js ]] || rm -f dist/.tsbuildinfo'
  if as_build grep -q '"build:server"' package.json; then
    log "Building the server (tsc, incremental; as ${build_user}) ..."
    t0="$(lkb_now)"
    as_build npm run --silent build:server
    timed_note "build (server)" "$(lkb_took "$t0")"
    log "Building the dashboard (vite; as ${build_user}) ..."
    t0="$(lkb_now)"
    as_build npm run --silent build:ui
    timed_note "build (dashboard)" "$(lkb_took "$t0")"
  else
    # A commit from before OPS4 (a rollback to it): its own single build script.
    log "Building (as ${build_user}) ..."
    t0="$(lkb_now)"
    as_build npm run build
    timed_note "build" "$(lkb_took "$t0")"
  fi
  as_build test -f dist/server.js || die "The build produced no dist/server.js."
  as_build test -f ui/dist/index.html || die "The build produced no ui/dist/index.html."

  # The staging: root makes the directory (in its own releases/) and gives it to the build user, who fills it; root
  # renames it into place only once it is complete.
  step="staging the release"
  t0="$(lkb_now)"
  rm -rf -- "$partial"
  if [[ -z "${LKB_RUNAS:-}" ]]; then
    install -d -o "$build_user" -g "$build_user" -m 0755 -- "$partial"
  else
    install -d -m 0755 -- "$partial"
  fi
  as_build bash -c "$stage_script" lkb-stage "$new_sha" "$partial" "$prev_release"
  if [[ -z "${LKB_RUNAS:-}" ]]; then
    stray="$(find "$partial" ! -type l ! -uid "$(id -u "$build_user")" -print -quit)"
    [[ -z "$stray" ]] || die "${stray} in the new release is not ${build_user}'s. Unexpected; nothing was switched."
  fi
  mv -T -- "$partial" "$release_dir"
  timed_note "stage" "$(lkb_took "$t0")"
fi

# ---------------------------------------------------------------- 2b. the checks on what will be started
step="checking the release's permissions"
t0="$(lkb_now)"
[[ -f "${release_dir}/dist/server.js" && -f "${release_dir}/ui/dist/index.html" && -f "${release_dir}/package.json" ]] \
  || die "Release ${release_dir} is incomplete (no dist/server.js, ui/dist/index.html or package.json). Nothing was switched."
bad="$(lkb_writable_by "$svc_user" "$release_dir")"
[[ -z "$bad" ]] || die "${svc_user} could write ${bad} (in the new release). Nothing was switched; the old version keeps running. Fix: sudo chown -R ${build_user}:${build_user} ${release_dir} && sudo chmod -R go-w ${release_dir}"
if [[ -z "${LKB_RUNAS:-}" ]]; then
  lkb_user_can "$svc_user" r "${release_dir}/dist/server.js" || die "${svc_user} cannot read ${release_dir}/dist/server.js. Nothing was switched."
fi
# The release's own permission checks (healthcheck.sh --permissions-only, as the service user), run on the release
# before it is started. A release from before OPS4 has none; the checks above stand in for them.
if grep -q -- '--permissions-only' "${release_dir}/deploy/healthcheck.sh" 2>/dev/null; then
  as_service env LKB_APP_DIR="$release_dir" "${release_dir}/deploy/healthcheck.sh" --permissions-only
fi
timed_note "checks (permissions)" "$(lkb_took "$t0")"

# The env file (OPS1), then the boot check: the new build's configuration check, as the service user, still before the
# stop. The env file's copy (root-only) lets a failure before the switch put it back.
if ((env_changes)); then
  step="updating the env file (env-sync)"
  env_saved="${work_dir}/env.before"
  cp --preserve=mode,ownership,timestamps -- "$LKB_ENV_FILE" "$env_saved"
  log "Updating ${LKB_ENV_FILE} (env-sync; backup first, boot check with the new build after) ..."
  LKB_APP_DIR="$release_dir" LKB_FROM_DEPLOY=1 "${here}/env-sync.sh" --yes "${sync_args[@]}" \
    || die "env-sync did not update the env file (above). If it had changed it, it has put the backup back."
fi
step="boot check (the new build's configuration check)"
t0="$(lkb_now)"
if LKB_APP_DIR="$release_dir" lkb_has_config_check; then
  log "Boot check: the new build's configuration check on ${LKB_ENV_FILE} (as ${svc_user}) ..."
  LKB_APP_DIR="$release_dir" lkb_config_check "$LKB_ENV_FILE" \
    || die "The new build would refuse the env file (problems above, by name). The old version keeps running; nothing was switched. Fix the env file, then run: sudo ${here}/deploy.sh --current"
  timed_note "checks (boot)" "$(lkb_took "$t0")"
else
  log "This build has no configuration check (dist/config/check.js); skipping the boot check."
fi

# ---------------------------------------------------------------- 3. the downtime: stop, backup, switch, migrate, start
step="stopping the service (drain)"
log "The release is ready. Stopping ${LKB_SERVICE} (drains for up to 20 s) ..."
down_t0="$(lkb_now)"
t0="$down_t0"
stopped_by_us=1
svc stop
t_stop="$(lkb_took "$t0")"
timed_note "stop (drain)" "$t_stop"

step="pre-deploy database backup"
t0="$(lkb_now)"
backup_detail=""
if [[ -f "$db_path" ]]; then
  # The release's own backup.sh (OPS4: VACUUM INTO, quick_check, pigz), as the service user.
  as_service env DB_PATH="$db_path" "${release_dir}/deploy/backup.sh" pre-deploy | tee "${work_dir}/backup.out"
  backup_detail="$(sed -nE 's/^Backup timings: (.*)$/\1/p' "${work_dir}/backup.out" | tail -n 1)"
else
  log "No database at ${db_path} yet (first deploy); skipping the backup."
fi
t_backup="$(lkb_took "$t0")"
timed_note "backup" "$t_backup" "$backup_detail"

step="switching to the new release"
t0="$(lkb_now)"
# One rename: a new link beside the old, renamed over it (atomic). Root's link, in root's directory.
ln -sfn -- "$release_dir" "${app_dir}.new"
mv -Tf -- "${app_dir}.new" "$app_dir"
switched=1
printf '%s %s\n' "$deploy_stamp" "$new_sha" >>"$history_file"
t_switch="$(lkb_took "$t0")"
timed_note "switch" "$t_switch" "${app_dir} -> releases/${new_sha:0:9}"

step="database migrations"
log "Running migrations on ${db_path} (as ${svc_user}) ..."
t0="$(lkb_now)"
# v2 A1 (migration 0600): rows written before multi-project support belong to the project the single-project form names
# (LK_PROJECT_ID, and LK_PROJECT_NAME, default "test"). Ids and names only, never a key.
legacy_project_id="$(env_file_get LK_PROJECT_ID)"
legacy_project_name="$(env_file_get LK_PROJECT_NAME)"
as_service env DB_PATH="$db_path" LK_PROJECT_ID="$legacy_project_id" LK_PROJECT_NAME="$legacy_project_name" node dist/db/migrate.js
t_migrate="$(lkb_took "$t0")"
timed_note "migrations" "$t_migrate"

t0="$(lkb_now)"
if ((unit_update)); then
  step="installing the systemd unit"
  unit_backup="${unit_installed}.bak.${deploy_stamp}"
  cp --preserve=mode,ownership,timestamps -- "$unit_installed" "$unit_backup"
  log "Backed up ${unit_installed} to ${unit_backup}."
  record_difference "$unit_installed" "${work_dir}/${unit_name}" "$unit_name"
  if [[ -z "${LKB_RUNAS:-}" ]]; then
    install -o root -g root -m 0644 -- "${work_dir}/${unit_name}" "${unit_installed}.new"
  else
    install -m 0644 -- "${work_dir}/${unit_name}" "${unit_installed}.new"
  fi
  mv -f -- "${unit_installed}.new" "$unit_installed"
  "$systemctl_bin" daemon-reload
  log "Reloaded systemd (daemon-reload); the start below uses the new unit."
fi

install_aux_units

step="starting the service"
log "Starting ${LKB_SERVICE} ..."
svc start
started_again=1

step="waiting for the bridge to answer"
up=0
for _ in $(seq 1 60); do
  if curl --silent --fail --max-time 2 "http://127.0.0.1:${port}/healthz" >/dev/null 2>&1; then
    up=1
    break
  fi
  "$systemctl_bin" is-active --quiet "$LKB_SERVICE" || break
  sleep 1
done
((up)) || die "The bridge did not answer on 127.0.0.1:${port} within 60 s (or exited)."
t_start="$(lkb_took "$t0")"
timed_note "start (to /healthz)" "$t_start"
t_down="$(lkb_took "$down_t0")"

# ---------------------------------------------------------------- 4. health check, old releases, the summary
step="health checks"
t0="$(lkb_now)"
as_service "${app_dir}/deploy/healthcheck.sh" "${health_args[@]}"
timed_note "health check" "$(lkb_took "$t0")"

# With --no-update-self, or a rollback without --update-self, the unit files are not installed by this script (and the
# sudoers file never is). Say so if this release changed one or added one (compare only; nothing from the release is
# run or installed). The deploy scripts themselves were compared in step 1b.
for unit in lk-bridge.service "${aux_units[@]}"; do
  if [[ -f "${LKB_UNIT_DIR}/${unit}" ]] && ! cmp -s "${app_dir}/deploy/${unit}" "${LKB_UNIT_DIR}/${unit}"; then
    warn "${LKB_UNIT_DIR}/${unit} differs from deploy/${unit}. A plain deploy (without --no-update-self, --current or --previous) installs it (runbook, 'Updating')."
  elif [[ ! -f "${LKB_UNIT_DIR}/${unit}" && -f "${app_dir}/deploy/${unit}" && "$unit" != lk-bridge.service ]]; then
    warn "${unit} is not installed. A plain deploy (without --no-update-self, --current or --previous) installs it (runbook, 'Off-site copy to Google Drive')."
  fi
done

# The newest three releases are kept: the running one and the two that ran before it most recently (the history's
# order). Anything else in releases/ (an older release, a staging left by a failed deploy) goes.
step="removing old releases"
keep=("$new_sha")
if [[ -f "$history_file" ]]; then
  while read -r _ sha; do
    ((${#keep[@]} < keep_releases)) || break
    [[ "$sha" =~ ^[0-9a-f]{40}$ && -d "${releases_dir}/${sha}" ]] || continue
    [[ " ${keep[*]} " == *" ${sha} "* ]] && continue
    keep+=("$sha")
  done < <(tac -- "$history_file")
fi
removed=()
for d in "$releases_dir"/*; do
  [[ -d "$d" && ! -L "$d" ]] || continue
  name="$(basename -- "$d")"
  [[ "$name" =~ ^[0-9a-f]{40}(\.partial)?$ ]] || continue
  [[ " ${keep[*]} " == *" ${name} "* ]] && continue
  rm -rf --one-file-system -- "$d"
  removed+=("${name:0:9}")
done
if ((${#removed[@]} > 0)); then log "Removed older releases: ${removed[*]} (kept: $(for k in "${keep[@]}"; do printf '%s ' "${k:0:9}"; done))."; fi

rm -rf -- "$work_dir"
trap - EXIT
echo
echo "Where the time went:"
for t in "${timings[@]}"; do
  IFS='|' read -r label secs detail <<<"$t"
  printf '  %-22s %6s s%s\n' "$label" "$secs" "${detail:+  (${detail})}"
done
echo "The bridge was down for ${t_down} s (stop ${t_stop} s, backup ${t_backup} s${backup_detail:+ [${backup_detail}]}, switch ${t_switch} s, migrations ${t_migrate} s, start ${t_start} s)."
echo
echo "==================== DEPLOY SUCCEEDED ===================="
if ((reused)); then built_how="reused"; else built_how="built while the old version ran"; fi
echo "Now running ${new_sha:0:9} (was ${prev_sha:0:9}; ${built_how})."
if [[ "$prev_sha" != "$new_sha" ]]; then
  echo "To go back: sudo ${here}/deploy.sh --previous   (switches back to ${prev_sha:0:9}, already built)"
fi
