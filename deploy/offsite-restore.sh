#!/usr/bin/env bash
# Disaster recovery, the pull-and-check part (v2 E1b, ADR 0043; runbook, "Disaster recovery from Google Drive").
#
#   sudo -u lkbridge /opt/lk-bridge/app/deploy/offsite-restore.sh [--dest DIR] [--folder "LK-Bridge backups/<server>/copy-<n>"] [--wiki-only]
#
# OPS1 (ADR 0111): it says what it is doing as it goes: each step as it starts and finishes, rclone's progress once a
# minute during each pull (files and bytes done, of the total where rclone gives it), and the checking phase's progress.
# A whole restore takes a while: the 13 December 2026 rehearsal (26,974 objects and 12,756 manifests) took about 90
# minutes (runbook, "Disaster recovery from Google Drive", for a rough duration from the store's size).
# A copy made on a server without a snapshot store (installed after W7a) holds none: the restore then leaves the store
# out, says so once, and restores everything else, with no flag needed (L-2). A store that a copy sent to
# Drive (recorded in this database or in the database copy pulled from the folder), and is now missing, still stops it,
# as do store objects or manifests on Drive without STORE.json.
# --wiki-only pulls and checks just the wiki's newest database copy and its images (not the snapshot store or the
# bridge's database), for rehearsing the wiki.
#
# Pulls the snapshot store (objects/ first, then manifests/, then STORE.json) and the newest database copy (of any label:
# nightly, pre-deploy or the offsite one each copy run takes, v2 E4) from
# the encrypted Google Drive copy into DIR (default /var/lib/lk-bridge/offsite-restore/<UTC time>), then checks them:
# every object re-hashed against its name, every manifest's pieces present, the database copy through SQLite's
# integrity_check (unpacked to DIR/bridge.db). It never touches the live database or store: when the check passes it
# prints the commands that move them into place.
#
# W2b (ADR 0108): when the copy holds the wiki, also its images (DIR/wiki-images) and its newest database copy (unpacked
# to DIR/wiki.db after SQLite's integrity_check and a check that it is the wiki's), and then that every image the wiki
# refers to was pulled and hashes to its name.
#
# Needs: rclone installed, and the Drive client, the connection and the encryption keys entered (on the dashboard, or
# with `offsite.sh set-client`, `connect` and `set-keys` when the dashboard is not up yet). The folder defaults to the
# one the database names; `offsite.sh generations` lists the copy-<n> folders on Drive.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "${here}/lib.sh"

dest=""
args=()
wiki_only=""

while (($# > 0)); do
  case "$1" in
    --dest)
      dest="${2:-}"
      shift 2
      ;;
    --folder)
      args+=(--folder "${2:-}")
      shift 2
      ;;
    --wiki-only)
      args+=(--wiki-only)
      wiki_only=1
      shift
      ;;
    -h | --help)
      sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed -E 's/^# ?//'
      exit 0
      ;;
    *) die "Unknown option '$1'. See --help." ;;
  esac
done

if [[ "$(id -u)" -eq 0 && -z "${LKB_ALLOW_ROOT:-}" ]]; then
  die "Run this as ${LKB_SERVICE_USER}, not root (the files it pulls must be ${LKB_SERVICE_USER}'s): sudo -u ${LKB_SERVICE_USER} ${here}/offsite-restore.sh"
fi
[[ -n "$dest" ]] || dest="${LKB_DATA_DIR}/offsite-restore/$(date -u +%Y%m%dT%H%M%SZ)"
[[ ! -e "$dest" || -z "$(ls -A -- "$dest" 2>/dev/null)" ]] || die "${dest} exists and is not empty; choose another --dest."

use_private_node
umask 077
cd "${here}/.."
set +e
node "${LKB_OFFSITE_CLI:-dist/offsite/cli.js}" restore --dest "$dest" "${args[@]+"${args[@]}"}" --env-file "$LKB_ENV_FILE"
rc=$?
set -e
if ((rc != 0)); then
  echo "The pull or the check failed (above). Nothing live was touched; ${dest} holds what was pulled." >&2
  exit "$rc"
fi

db_path="$(env_file_get DB_PATH)"
db_path="${db_path:-${LKB_DATA_DIR}/bridge.db}"
data_dir="$(dirname "$db_path")"
wiki_db="$(env_file_get WIKI_DB_PATH)"
wiki_db="${wiki_db:-${data_dir}/wiki.db}"
wiki_images="$(env_file_get WIKI_IMAGE_DIR)"
wiki_images="${wiki_images:-${data_dir}/wiki-images}"
wiki_aside=""
wiki_in=""
if [[ -f "${dest}/wiki.db" ]]; then
  wiki_aside=" ${wiki_db} ${wiki_db}-wal ${wiki_db}-shm ${wiki_images}"
  wiki_in="
  sudo -u ${LKB_SERVICE_USER} mv ${dest}/wiki.db ${wiki_db}"
  if [[ -d "${dest}/wiki-images" ]]; then
    wiki_in="${wiki_in}
  sudo -u ${LKB_SERVICE_USER} mv ${dest}/wiki-images ${wiki_images}"
  fi
fi
if [[ -n "$wiki_only" ]]; then
  cat <<NEXT

The wiki pulled from Drive checked out (the snapshot store and the bridge's database were not pulled). To put the wiki
in place (the bridge stopped; nothing is deleted, the current files are moved aside):

  sudo systemctl stop lk-bridge
  sudo -u ${LKB_SERVICE_USER} mkdir -p ${data_dir}/restore-aside
  sudo -u ${LKB_SERVICE_USER} sh -c 'for f in${wiki_aside}; do [ -e "\$f" ] && mv "\$f" ${data_dir}/restore-aside/; done; true'${wiki_in}
  sudo systemctl start lk-bridge

For a rehearsal, leave them where they are: ${dest} can simply be deleted afterwards.
NEXT
  exit 0
fi
# L-2 (issue #381): a copy made on a server without a snapshot store holds none, and the restore pulled none (it said so
# above): the live store is then neither moved aside nor replaced.
store_aside=""
store_in=""
if [[ -d "${dest}/snapshots" ]]; then
  store_aside=" ${data_dir}/snapshots"
  store_in="
  sudo -u ${LKB_SERVICE_USER} mv ${dest}/snapshots ${data_dir}/snapshots"
fi
cat <<NEXT

Everything pulled from Drive checked out. To put it in place (the bridge stopped; nothing is deleted, the current files
are moved aside):

  sudo systemctl stop lk-bridge
  sudo -u ${LKB_SERVICE_USER} mkdir -p ${data_dir}/restore-aside
  sudo -u ${LKB_SERVICE_USER} sh -c 'for f in ${db_path} ${db_path}-wal ${db_path}-shm${store_aside}${wiki_aside}; do [ -e "\$f" ] && mv "\$f" ${data_dir}/restore-aside/; done; true'
  sudo -u ${LKB_SERVICE_USER} mv ${dest}/bridge.db ${db_path}${store_in}${wiki_in}
  sudo systemctl start lk-bridge
  sudo -u ${LKB_SERVICE_USER} /opt/lk-bridge/app/deploy/healthcheck.sh

(${dest}/backups keeps the compressed database copy as it came from Drive.)
NEXT
