#!/usr/bin/env bash
# Consistent online backup of the bridge database with `sqlite3 .backup`.
#
#   backup.sh [nightly|pre-deploy|offsite]      (default: nightly; run as lkbridge)
#
# Writes /var/lib/lk-bridge/backups/<label>-<UTC timestamp>.db.gz, mode 0600, after checking that the copy passes
# SQLite's integrity_check. Only then are old copies removed: the newest 14 `nightly` ones are kept, the newest 5
# `pre-deploy` ones (deploy.sh takes one before every migration), and the newest 3 `offsite` ones (v2 E4: the off-site
# runner takes one at the start of each copy to Google Drive, so the copy carries a database as new as its store). Each
# label is kept on its own, so a deploy or an off-site run never pushes out a nightly copy.
# `.backup` is safe while the bridge is running (it takes a consistent snapshot of the WAL database).
# v2 E1a (ADR 0042): the copy is the whole database, so it holds the snapshot index, runs, findings, restores and
# rehearsals. The snapshots' manifests and pieces are files in the snapshot store (/var/lib/lk-bridge/snapshots), not
# in the database; E1b copies the store and these copies off the server. The Snapshots page lists these copies and
# their age (BACKUP_DIR, default backups/ next to the database, as here).
# W2b (ADR 0108): the wiki's own database too, when there is one (WIKI_DB_PATH, default wiki.db next to DB_PATH): the
# same `.backup`, integrity check and retention, as wiki-<label>-<UTC timestamp>.db.gz, and refused unless the copy is
# the wiki's (its SQLite application_id). The wiki's images are files named by their fingerprint
# (WIKI_IMAGE_DIR, default wiki-images/ next to the database): they never change, so they are not copied here; the
# off-site copy sends each one to Google Drive once.
# OPS1 (ADR 0111): "Copying <file> ..." is printed as each copy starts; the off-site runner reads it to name the file a
# time-out stopped (its limit scales with the databases' sizes: src/offsite/runner.ts, databaseCopyLimitMs).
set -euo pipefail

label="${1:-nightly}"
case "$label" in
  nightly) keep="${KEEP_NIGHTLY:-14}" ;;
  pre-deploy) keep="${KEEP_PRE_DEPLOY:-5}" ;;
  offsite) keep="${KEEP_OFFSITE:-3}" ;;
  *)
    echo "usage: backup.sh [nightly|pre-deploy|offsite]" >&2
    exit 2
    ;;
esac

db="${DB_PATH:-/var/lib/lk-bridge/bridge.db}"
dir="${BACKUP_DIR:-$(dirname "$db")/backups}"

command -v sqlite3 >/dev/null 2>&1 || {
  echo "ERROR: sqlite3 is not installed (sudo apt install -y sqlite3)." >&2
  exit 1
}
[[ -f "$db" ]] || {
  echo "ERROR: database not found at ${db}." >&2
  exit 1
}

umask 077
mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
partials=()
trap 'rm -f "${partials[@]}"' EXIT

# copy_db <source> <name prefix> [<expected application_id>]: one checked, compressed copy, then that prefix's retention.
copy_db() {
  local src="$1" prefix="$2" app_id="${3:-}"
  local tmp="${dir}/.${prefix}-${stamp}.db.partial"
  local final="${dir}/${prefix}-${stamp}.db.gz"
  partials+=("$tmp" "${tmp}.gz")
  # OPS1 (ADR 0111): each file named as it starts, so the off-site runner can say which one a time-out stopped.
  echo "Copying ${src} ($(stat -c %s "$src") bytes) ..."
  # `.timeout` waits for a busy writer instead of failing at once. The path is passed through a dot-command argument,
  # so a single quote in it would break it; the paths here are fixed and contain none.
  sqlite3 "$src" ".timeout 30000" ".backup '${tmp}'"

  local result
  result="$(sqlite3 "$tmp" 'PRAGMA integrity_check;')"
  [[ "$result" == "ok" ]] || {
    echo "ERROR: the backup of ${src} failed SQLite's integrity check; it was discarded." >&2
    exit 1
  }
  if [[ -n "$app_id" ]]; then
    [[ "$(sqlite3 "$tmp" 'PRAGMA application_id;')" == "$app_id" ]] || {
      echo "ERROR: ${src} is not the wiki's database (its application_id is not the wiki's); its copy was discarded." >&2
      exit 1
    }
  fi

  gzip --best --stdout "$tmp" >"${tmp}.gz"
  mv "${tmp}.gz" "$final"
  rm -f "$tmp"
  chmod 0600 "$final"
  echo "Backup written: ${final} ($(stat -c %s "$final") bytes)"

  # Retention: names sort by timestamp, so everything but the last $keep goes.
  local all old
  mapfile -t all < <(find "$dir" -maxdepth 1 -type f -name "${prefix}-*.db.gz" -printf '%f\n' | sort)
  if ((${#all[@]} > keep)); then
    for old in "${all[@]:0:${#all[@]}-keep}"; do
      rm -f -- "${dir}/${old}"
      echo "Removed old backup: ${old}"
    done
  fi
}

copy_db "$db" "$label"

# W2b (ADR 0108): the wiki's database (its application_id is 0x574b4931, "WKI1", 1464551729), when it exists.
wiki="${WIKI_DB_PATH:-$(dirname "$db")/wiki.db}"
if [[ -f "$wiki" ]]; then
  copy_db "$wiki" "wiki-${label}" 1464551729
fi
