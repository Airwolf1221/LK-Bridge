#!/usr/bin/env bash
# Restores the bridge database from a backup made by backup.sh. The service must be STOPPED. Run as lkbridge:
#
#   sudo systemctl stop lk-bridge
#   sudo -u lkbridge /opt/lk-bridge/app/deploy/restore.sh /var/lib/lk-bridge/backups/<file>.db.gz
#   sudo systemctl start lk-bridge
#   sudo -u lkbridge /opt/lk-bridge/app/deploy/healthcheck.sh
#
# In order, stopping at the first problem:
#   1. Refuses while the service is running.
#   2. Unpacks the backup to a temporary file beside the database and checks it (SQLite integrity_check, and that it is
#      a bridge database) BEFORE anything else is touched.
#   3. Moves the current database and its -wal and -shm files into restore-aside-<UTC time>/ beside it. Nothing is
#      deleted: delete that directory yourself once you are sure. (A stale -wal next to a restored database would
#      corrupt it, which is why they move too.)
#   4. Puts the backup in place (mode 0600). Anything written since the backup was taken is lost.
#
# A database from an older release is fine: the bridge applies any missing migrations when it starts.
#
# W2b (ADR 0108): the wiki's own database the same way, from a wiki-<label>-<time>.db.gz copy:
#
#   sudo -u lkbridge /opt/lk-bridge/app/deploy/restore.sh --wiki /var/lib/lk-bridge/backups/wiki-<file>.db.gz
#
# It checks the copy (integrity_check, and the wiki's application_id), then that every image the wiki refers to is in
# the image directory (WIKI_IMAGE_DIR, default wiki-images/ next to the database) and hashes to its name, BEFORE anything
# is touched; any image missing or damaged stops it (pull the images first: offsite-restore.sh). Then wiki.db and its
# -wal and -shm move aside and the copy goes in place, as for the bridge's database.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/lib.sh
source "${here}/lib.sh"

wiki_mode=""
if [[ "${1:-}" == "--wiki" ]]; then
  wiki_mode=1
  shift
fi
backup="${1:-}"
[[ -n "$backup" ]] || die "usage: restore.sh [--wiki] <backup file (.db.gz or .db)>   (the backups are in ${LKB_DATA_DIR}/backups)"
[[ -f "$backup" ]] || die "No such backup file: ${backup}"
command -v sqlite3 >/dev/null 2>&1 || die "sqlite3 is not installed (sudo apt install -y sqlite3)."

db="${DB_PATH:-$(env_file_get DB_PATH)}"
db="${db:-${LKB_DATA_DIR}/bridge.db}"
dir="$(dirname "$db")"
systemctl_bin="${LKB_SYSTEMCTL:-/usr/bin/systemctl}"
if [[ -n "$wiki_mode" ]]; then
  images="${WIKI_IMAGE_DIR:-$(env_file_get WIKI_IMAGE_DIR)}"
  images="${images:-${dir}/wiki-images}"
  wiki_db="${WIKI_DB_PATH:-$(env_file_get WIKI_DB_PATH)}"
  db="${wiki_db:-${dir}/wiki.db}"
  dir="$(dirname "$db")"
fi

# 1. Never under a running bridge.
if "$systemctl_bin" is-active --quiet "$LKB_SERVICE"; then
  die "${LKB_SERVICE} is running. Stop it first: sudo systemctl stop ${LKB_SERVICE}"
fi

# 2. Unpack and check the backup before touching the live database.
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
tmp="${dir}/.restore-${stamp}.db"
trap 'rm -f "$tmp"' EXIT
if [[ "$backup" == *.gz ]]; then gunzip -c -- "$backup" >"$tmp"; else cp -- "$backup" "$tmp"; fi
[[ "$(sqlite3 "$tmp" 'PRAGMA integrity_check;')" == "ok" ]] || die "The backup fails SQLite's integrity check. Nothing was changed."
if [[ -n "$wiki_mode" ]]; then
  # The wiki's stamp: application_id 0x574b4931 ("WKI1").
  [[ "$(sqlite3 "$tmp" 'PRAGMA application_id;')" == "1464551729" ]] \
    || die "The backup is not the wiki's database (its application_id is not the wiki's). Nothing was changed."
  # Every image it refers to, present and whole, before anything is touched. FB-140 (ADR 0162): an image deleted for
  # good on purpose is listed in deleted-images.json in the image directory (one fingerprint to a line); a backup older
  # than the deletion still records it, so a listed image that is missing is passed over and counted.
  missing=0
  corrupt=0
  total=0
  passed=0
  deleted_list="${images}/deleted-images.json"
  declare -A deleted_on_purpose=()
  if [[ -f "$deleted_list" ]]; then
    while IFS= read -r sha; do
      deleted_on_purpose["$sha"]=1
    done < <(grep -oE '"sha256": *"[0-9a-f]{64}"' -- "$deleted_list" | grep -oE '[0-9a-f]{64}')
  fi
  while IFS= read -r sha; do
    [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || continue
    total=$((total + 1))
    f="${images}/${sha:0:2}/${sha:2:2}/${sha}.webp"
    if [[ ! -f "$f" && -n "${deleted_on_purpose[$sha]:-}" ]]; then
      passed=$((passed + 1))
    elif [[ ! -f "$f" ]]; then
      missing=$((missing + 1))
      ((missing <= 20)) && echo "missing: ${f}" >&2
    elif [[ "$(sha256sum -- "$f" | cut -d' ' -f1)" != "$sha" ]]; then
      corrupt=$((corrupt + 1))
      ((corrupt <= 20)) && echo "damaged: ${f}" >&2
    fi
  done < <(sqlite3 "$tmp" "SELECT sha256 FROM image_files UNION SELECT json_extract(content, '\$.file') FROM blocks WHERE deleted = 0 AND json_extract(content, '\$.type') = 'image' AND json_extract(content, '\$.state') = 'local';")
  ((missing == 0 && corrupt == 0)) \
    || die "${missing} of the wiki's ${total} images are missing and ${corrupt} damaged in ${images}. Nothing was changed."
  if ((passed > 0)); then
    log "All $((total - passed)) images the wiki refers to are in ${images} and whole; ${passed} deleted for good on purpose (deleted-images.json) passed over."
  else
    log "All ${total} images the wiki refers to are in ${images} and whole."
  fi
else
  sqlite3 "$tmp" 'SELECT count(*) FROM schema_migrations;' >/dev/null 2>&1 \
    || die "The backup is not an LK-Bridge database (no schema_migrations table). Nothing was changed."
fi

# 3. Move the current database, and its WAL and shared-memory files, aside.
aside="${dir}/restore-aside-${stamp}"
mkdir -p "$aside"
for f in "$db" "${db}-wal" "${db}-shm"; do
  if [[ -e "$f" ]]; then mv -- "$f" "${aside}/"; fi
done

# 4. Put the backup in place.
mv -- "$tmp" "$db"
chmod 0600 "$db"
trap - EXIT
log "Restored ${db} from $(basename "$backup")."
log "The previous database is in ${aside} (delete it once you are sure)."
# BACKUP-1 (issue #321): after the bridge's database alone, a missing wiki is said plainly, with the command that restores
# it. A restored bridge.db that records a wiki refuses to start without it.
if [[ -z "$wiki_mode" ]]; then
  wiki_db="${WIKI_DB_PATH:-$(env_file_get WIKI_DB_PATH)}"
  wiki_db="${wiki_db:-${dir}/wiki.db}"
  if [[ ! -f "$wiki_db" ]]; then
    recorded="$(sqlite3 -readonly "$db" "SELECT slug FROM wiki_installation WHERE id = 1;" 2>/dev/null || true)"
    if [[ -n "$recorded" ]]; then
      log "WARNING: the wiki's database is missing (${wiki_db}), and the restored bridge.db records the wiki ${recorded}: the bridge will refuse to start until it is restored."
    else
      log "Note: there is no wiki database at ${wiki_db}."
    fi
    log "Restore the wiki from the copy of the same run: ${here}/restore.sh --wiki $(dirname "$backup")/wiki-$(basename "$backup")"
  fi
fi
log "Next: sudo systemctl start ${LKB_SERVICE}, then ${here}/healthcheck.sh"
