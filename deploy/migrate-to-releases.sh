#!/usr/bin/env bash
# OPS4 (ADR 0137): the once-only move of an existing server to release directories, so a deploy can build while the
# bridge keeps running.
#
#   before   /opt/lk-bridge/app                   lkbuild's git checkout, built in place, run by the service
#   after    /opt/lk-bridge/build                 lkbuild's git checkout (a copy of the old one): fetched and built here
#            /opt/lk-bridge/releases/<commit>     the running release (the old checkout, moved; its .git removed)
#            /opt/lk-bridge/releases/HISTORY      root's record of which release ran when (for deploy.sh --previous)
#            /opt/lk-bridge/app                   root's symbolic link to releases/<commit> (the unit is unchanged)
#
# Run it as root from the ROOT-OWNED installed copy, which the first deploy of OPS4 installs (confirmed with GitHub):
#
#   sudo /opt/lk-bridge/bin/migrate-to-releases.sh --check     # reports what it would do; changes nothing
#   sudo /opt/lk-bridge/bin/migrate-to-releases.sh             # does it (the bridge is stopped for a few seconds)
#
# Options
#   --check         read-only: run every check and say what would change, then stop.
#   --local-health  after the move, check only 127.0.0.1:8787 (the public checks need the Caddy block and DNS).
#
# In order (each step looks before it acts, so running it again is safe; it stops with a clear message at anything it
# does not expect):
#   0. Pre-flight: root, this copy root's and outside the checkout, both users (lkbuild not in group lkbridge), the
#      private Node root's, sqlite3 (pigz is only a warning), the old layout (app a clean, built checkout owned by
#      lkbuild) or the new one (nothing to move: it only verifies), and room on the disk for a copy of the checkout.
#   1. /opt/lk-bridge/releases (root:root 0755) and /opt/lk-bridge/build (lkbuild:lkbuild 0755).
#   2. As lkbuild, while the bridge runs: copies the checkout into build/ (cp -a: its history, its remote, its packages
#      and its build output), and checks the copy is clean and at the same commit.
#   3. The switch, with the bridge stopped: stop, move app to releases/<commit> (a rename), make app root's link to it,
#      record it in HISTORY, start, wait for /healthz. If anything fails in between, the move is undone and the bridge
#      started again on the old layout. Then, as lkbuild, the release's .git goes (a release is not a checkout).
#   4. Verifies, as each user: neither lkbuild nor lkbridge can change the link or releases/; lkbridge cannot write the
#      release or the build checkout and can read the release; lkbuild owns the build checkout. Then the health check.
# Nothing is downloaded or installed. The first deploy after it runs `npm ci` once in build/ (it has no record of the
# last install yet) while the bridge keeps running.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "${here}/lib.sh"

check=0
health_args=()
while (($# > 0)); do
  case "$1" in
    --check) check=1 ;;
    --local-health) health_args+=(--local-only) ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed -E 's/^# ?//'
      exit 0
      ;;
    *) die "Unknown option '$1'. See --help." ;;
  esac
  shift
done

B="$LKB_BUILD_USER"
S="$LKB_SERVICE_USER"
app="$LKB_APP_DIR"
build="$LKB_BUILD_DIR"
releases="$LKB_RELEASES_DIR"
systemctl_bin="${LKB_SYSTEMCTL:-/usr/bin/systemctl}"
step() { printf '\n== %s\n' "$*"; }
stop_here() {
  printf '\nSTOPPED: %s\n' "$*" >&2
  printf 'Nothing after this point was changed. Fix the cause and run it again (it is safe to re-run).\n' >&2
  exit 1
}
# as USER CMD...: CMD as USER with a clean environment (no inherited variable, so no secret), umask 022.
# LKB_RUNAS (tests) runs it as the current user.
as() {
  local u="$1" home
  shift
  home="$(getent passwd "$u" | cut -d: -f6 || true)"
  # shellcheck disable=SC2016 # the inner script's $@ belongs to the inner bash
  ${LKB_RUNAS:-runuser -u} "$u" -- env -i HOME="${home:-/}" USER="$u" LOGNAME="$u" \
    PATH="${LKB_NODE_DIR}/bin:/usr/bin:/bin" LANG=C.UTF-8 bash -c 'umask 022 && exec "$@"' lkb-as "$@"
}

# ------------------------------------------------------------------------------------------------ 0. pre-flight
step "0. Pre-flight (nothing is changed here)"
if [[ "$(id -u)" -ne 0 && -z "${LKB_RUNAS:-}" ]]; then stop_here "Run this as root: sudo ${here}/migrate-to-releases.sh"; fi
self="$(readlink -f -- "${BASH_SOURCE[0]}")"
for d in "$app" "$build" "$releases"; do
  case "$self" in
    "$(readlink -f -- "$d" 2>/dev/null || echo "$d")"/*) stop_here "This copy is inside ${d}, which ${B} can change. Run the installed copy: sudo ${LKB_BIN_DIR}/migrate-to-releases.sh" ;;
  esac
done
if [[ -z "${LKB_RUNAS:-}" ]]; then
  [[ "$(stat -c '%u' -- "$self")" == 0 && $((8#$(stat -c '%a' -- "$self") & 8#022)) -eq 0 ]] \
    || stop_here "${self} must be owned by root and writable only by root."
fi
for tool in git cp mv ln tar find stat curl sqlite3 runuser; do
  command -v "$tool" >/dev/null 2>&1 || stop_here "'${tool}' is not installed (one-time: sudo apt install -y ${tool})."
done
command -v pigz >/dev/null 2>&1 || warn "pigz is not installed: backups will use gzip -6 on one core. One-time: sudo apt install -y pigz"
for u in "$B" "$S"; do id -u "$u" >/dev/null 2>&1 || stop_here "There is no user ${u}. This server is older than v1.0.1: migrate-to-build-user.sh first."; done
lkb_in_group "$B" "$S" && stop_here "${B} is a member of group ${S}. It must not be (sudo gpasswd -d ${B} ${S})."
[[ -x "${LKB_NODE_DIR}/bin/node" ]] || stop_here "No private Node at ${LKB_NODE_DIR}/bin/node (deploy/install-node.sh)."
if [[ -z "${LKB_RUNAS:-}" ]]; then
  [[ -z "$(find "$LKB_RUNTIME_DIR" ! -type l \( ! -uid 0 -o -perm /022 \) -print -quit 2>/dev/null)" ]] \
    || stop_here "Something under ${LKB_RUNTIME_DIR} is not root's or is writable by others. Reinstall Node with deploy/install-node.sh."
fi
root_dir="$(dirname -- "$app")"
[[ "$(dirname -- "$releases")" == "$root_dir" && "$(dirname -- "$build")" == "$root_dir" ]] \
  || stop_here "${app}, ${build} and ${releases} must be in one directory (${root_dir})."

moved=0
if [[ -L "$app" ]]; then
  sha="$(lkb_current_release)"
  [[ -n "$sha" && -d "${releases}/${sha}" && -d "$build" ]] \
    || stop_here "${app} is a link, but not to a release under ${releases} with a build checkout beside it. Unexpected; check it by hand."
  moved=1
  log "Already moved: ${app} -> releases/${sha:0:12}. Only the checks below run."
else
  [[ -d "$app/.git" ]] || stop_here "${app} is not a git checkout."
  [[ "$(stat -c '%U' -- "$app")" == "$B" ]] || stop_here "${app} is owned by $(stat -c '%U' -- "$app"), not ${B}. Run migrate-to-build-user.sh first."
  dirty="$(as "$B" git -C "$app" status --porcelain)"
  [[ -z "$dirty" ]] || stop_here "The checkout has local changes or untracked files:
${dirty}
Remove or stash them first (as ${B})."
  sha="$(as "$B" git -C "$app" rev-parse HEAD)"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || stop_here "Could not read the checkout's commit."
  [[ -f "$app/dist/server.js" && -f "$app/ui/dist/index.html" ]] || stop_here "${app} is not built (no dist/server.js or ui/dist/index.html). Deploy it first."
  log "The checkout ${app} is at ${sha:0:12}, clean and built."
  if [[ -e "${releases}/${sha}" ]]; then stop_here "${releases}/${sha} exists already. Unexpected; check it by hand."; fi
  if [[ -d "$build" && -n "$(ls -A -- "$build" 2>/dev/null)" ]]; then
    # An earlier run that stopped after the copy: it must be that copy.
    [[ "$(as "$B" git -C "$build" rev-parse HEAD 2>/dev/null)" == "$sha" && -z "$(as "$B" git -C "$build" status --porcelain 2>/dev/null)" ]] \
      || stop_here "${build} exists and is not a clean copy of the checkout at ${sha:0:12}. Move it aside and run this again."
    log "${build} is already a copy of the checkout (an earlier run)."
  else
    need_kb="$(du -sk -- "$app" | cut -f1)"
    free_kb="$(df -Pk -- "$root_dir" | awk 'NR == 2 { print $4 }')"
    ((free_kb > need_kb * 2)) || stop_here "Not enough free disk on ${root_dir}: the copy needs about $((need_kb / 1024)) MB, and room to spare (about $((need_kb * 2 / 1024)) MB); $((free_kb / 1024)) MB free."
    log "The copy needs about $((need_kb / 1024)) MB; $((free_kb / 1024)) MB free."
  fi
fi

if ((check)); then
  echo
  if ((moved)); then
    log "Check finished: already moved; nothing would change. (The checks of step 4 run without --check.)"
  else
    log "would: create ${releases} (root:root 0755) and ${build} (${B}:${B} 0755)"
    log "would: copy the checkout into ${build}, as ${B}, while the bridge runs (about $((need_kb / 1024)) MB)"
    log "would: stop the bridge, move ${app} to ${releases}/${sha:0:12}, make ${app} a link to it, start the bridge (a few seconds)"
    log "would: remove the release's .git (as ${B}), then verify the permissions as each user and run the health check"
    log "Check finished: nothing was changed."
  fi
  exit 0
fi

# ------------------------------------------------------------------------------------------------ 1. directories
if ((moved == 0)); then
  step "1. ${releases} and ${build}"
  if [[ -z "${LKB_RUNAS:-}" ]]; then
    install -d -o root -g root -m 0755 -- "$releases"
    install -d -o "$B" -g "$B" -m 0755 -- "$build"
  else
    install -d -m 0755 -- "$releases" "$build"
  fi
  log "  ${releases} (root, 0755) and ${build} (${B}, 0755) are there."

  # ---------------------------------------------------------------------------------------------- 2. the build copy
  step "2. Copying the checkout into ${build} (as ${B}; the bridge keeps running)"
  if [[ -z "$(ls -A -- "$build")" ]]; then
    t0="$(lkb_now)"
    as "$B" cp -a -- "${app}/." "${build}/"
    # The copy's record of the last install is not trusted: the first deploy installs afresh (npm ci, once).
    as "$B" rm -f -- "${build}/node_modules/.lkb-deps"
    log "  Copied in $(lkb_took "$t0") s."
  fi
  [[ "$(as "$B" git -C "$build" rev-parse HEAD)" == "$sha" && -z "$(as "$B" git -C "$build" status --porcelain)" ]] \
    || stop_here "The copy in ${build} is not a clean checkout at ${sha:0:12}."
  log "  ${build} is a clean checkout at ${sha:0:12}."

  # ---------------------------------------------------------------------------------------------- 3. the switch
  step "3. The switch (the bridge is stopped for a few seconds)"
  was_active=0
  "$systemctl_bin" is-active --quiet "$LKB_SERVICE" && was_active=1
  undo() {
    if ((was_active)); then "$systemctl_bin" stop "$LKB_SERVICE" || true; fi
    if [[ -L "$app" ]]; then rm -f -- "$app"; fi
    if [[ ! -e "$app" && -d "${releases}/${sha}" ]]; then mv -T -- "${releases}/${sha}" "$app"; fi
    if ((was_active)); then "$systemctl_bin" start "$LKB_SERVICE" || true; fi
    echo "The move was undone: ${app} is the checkout again$( ((was_active)) && echo ' and the bridge was started on it')." >&2
  }
  trap 'rc=$?; if ((rc != 0)); then undo; fi' EXIT
  t_down="$(lkb_now)"
  if ((was_active)); then "$systemctl_bin" stop "$LKB_SERVICE"; fi
  mv -T -- "$app" "${releases}/${sha}"
  ln -s -- "${releases}/${sha}" "$app"
  if [[ -z "${LKB_RUNAS:-}" ]]; then chown -h root:root -- "$app"; fi
  printf '%s %s\n' "$(date -u +%Y%m%dT%H%M%SZ)" "$sha" >>"${releases}/HISTORY"
  chmod 0644 "${releases}/HISTORY"
  if ((was_active)); then
    "$systemctl_bin" start "$LKB_SERVICE"
    port="$(env_file_get PORT)"
    up=0
    for _ in $(seq 1 60); do
      if curl --silent --fail --max-time 2 "http://127.0.0.1:${port:-8787}/healthz" >/dev/null 2>&1; then
        up=1
        break
      fi
      sleep 1
    done
    ((up)) || die "The bridge did not answer on 127.0.0.1:${port:-8787} within 60 s after the switch."
  fi
  trap - EXIT
  log "  ${app} -> ${releases}/${sha:0:12}; the bridge was down for $(lkb_took "$t_down") s."
  as "$B" rm -rf -- "${releases}/${sha}/.git"
  log "  Removed the release's .git (the build checkout keeps the history)."
fi

# ------------------------------------------------------------------------------------------------ 4. verify
step "4. Verifying, as each user"
fails=0
must() {
  local what="$1"
  shift
  if "$@"; then log "  PASS  ${what}"; else
    log "  FAIL  ${what}"
    fails=$((fails + 1))
  fi
}
must_not() {
  local what="$1"
  shift
  if "$@"; then
    log "  FAIL  ${what}"
    fails=$((fails + 1))
  else log "  PASS  ${what}"; fi
}
release="${releases}/$(lkb_current_release)"
if [[ -z "${LKB_RUNAS:-}" ]]; then
  must "${app} is root's link" test "$(stat -c '%u' -- "$app")" = 0
  must "${releases} is root's" test "$(stat -c '%u' -- "$releases")" = 0
  must "${build} is ${B}'s" test "$(stat -c '%U' -- "$build")" = "$B"
  must_not "${B} cannot change the link (${root_dir})" as "$B" test -w "$root_dir"
  must_not "${B} cannot add or remove a release (${releases})" as "$B" test -w "$releases"
  must_not "${S} cannot change the link (${root_dir})" as "$S" test -w "$root_dir"
  must_not "${S} cannot add or remove a release (${releases})" as "$S" test -w "$releases"
  must "${S} cannot write anything in the release" test -z "$(as "$S" find -H "$release" -writable -print -quit 2>/dev/null)"
  must "${S} cannot write anything in the build checkout" test -z "$(as "$S" find -H "$build" -writable -print -quit 2>/dev/null)"
  must "${S} can read the release" as "$S" test -r "${release}/dist/server.js"
fi
must "the running release is built" test -f "${release}/dist/server.js"
((fails == 0)) || stop_here "${fails} check(s) failed (above)."

step "Health check (as ${S})"
as "$S" env LKB_APP_DIR="$LKB_APP_DIR" LKB_RELEASES_DIR="$LKB_RELEASES_DIR" LKB_BUILD_DIR="$LKB_BUILD_DIR" \
  LKB_ENV_FILE="$LKB_ENV_FILE" LKB_DATA_DIR="$LKB_DATA_DIR" LKB_ROOT="$LKB_ROOT" LKB_NODE_DIR="$LKB_NODE_DIR" \
  LKB_RUNTIME_DIR="$LKB_RUNTIME_DIR" LKB_BUILD_USER="$B" LKB_SERVICE_USER="$S" \
  "${app}/deploy/healthcheck.sh" "${health_args[@]}"

echo
log "MOVED TO RELEASE DIRECTORIES. Deploy as before: sudo ${LKB_BIN_DIR}/deploy.sh"
log "(The first deploy installs the packages once in ${build}, while the bridge keeps running.)"
