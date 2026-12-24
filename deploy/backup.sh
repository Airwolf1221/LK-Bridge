#!/usr/bin/env bash
# Consistent online backup of the bridge database (and the wiki's) with `sqlite3 ... VACUUM INTO` (OPS4).
#
#   backup.sh [nightly|pre-deploy|offsite]      (default: nightly; run as lkbridge)
#
# Writes /var/lib/lk-bridge/backups/<label>-<UTC timestamp>.db.gz, mode 0600, after checking that the copy passes
# SQLite's integrity_check (quick_check for pre-deploy, OPS4). Only then are old copies removed: the newest 14 `nightly` ones are kept, the newest 5
# `pre-deploy` ones (deploy.sh takes one before every migration), and the newest 3 `offsite` ones (v2 E4: the off-site
# runner takes one at the start of each copy to Google Drive, so the copy carries a database as new as its store). Each
# label is kept on its own, so a deploy or an off-site run never pushes out a nightly copy.
# The copy is safe while the bridge is running (VACUUM INTO reads one consistent snapshot of the WAL database).
# v2 E1a (ADR 0042): the copy is the whole database, so it holds the snapshot index, runs, findings, restores and
# rehearsals. The snapshots' manifests and pieces are files in the snapshot store (/var/lib/lk-bridge/snapshots), not
# in the database; E1b copies the store and these copies off the server. The Off-site copy page lists these copies and
# their age (BACKUP_DIR, default backups/ next to the database, as here).
# W2b (ADR 0108): the wiki's own database too, when there is one (WIKI_DB_PATH, default wiki.db next to DB_PATH): the
# same copy, check and retention, as wiki-<label>-<UTC timestamp>.db.gz, and refused unless the copy is
# the wiki's (its SQLite application_id). The wiki's images are files named by their fingerprint
# (WIKI_IMAGE_DIR, default wiki-images/ next to the database): they never change, so they are not copied here; the
# off-site copy sends each one to Google Drive once. BACKUP-1 (issue #321): when bridge.db records a wiki and wiki.db is
# not there, the bridge's copy is still written, then an ERROR is printed and the exit is non-zero.
# OPS1 (ADR 0111): "Copying <file> ..." is printed as each copy starts; the off-site runner reads it to name the file a
# time-out stopped (its limit scales with the databases' sizes: src/offsite/runner.ts, databaseCopyLimitMs).
#
# OPS4 (ADR 0137): faster, and it says where the time goes.
# - The copy is `VACUUM INTO`: one read transaction, so it is consistent and never starts again under the running
#   bridge's writes (`.backup` copies 100 pages at a time and restarts whenever another connection writes, which kept a
#   busy bridge's copy going for minutes). The copy is also compact (no free pages).
# - `pre-deploy` checks the copy with `PRAGMA quick_check` (the bridge is stopped and waiting); `nightly` and `offsite`
#   keep the full `PRAGMA integrity_check`. LKB_BACKUP_CHECK=quick|full overrides it (tests).
# - Compression is `pigz` across the cores at gzip's default level (6), or `gzip -6` when pigz is not installed (it
#   says so; one-time: sudo apt install -y pigz). The files stay `.db.gz`, so restore, `db:sizes` and the off-site copy
#   read them as before.
# - Each phase prints its time: "  copied in 1.3 s", "  checked (quick_check) in 0.4 s", "  compressed (pigz, 6
#   threads) in 5.4 s". The last line, "Backup timings: copy X s, check Y s, compress Z s", is what deploy.sh reports.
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

# Which check (OPS4): quick for pre-deploy (the bridge is stopped and waiting), the full one otherwise.
case "${LKB_BACKUP_CHECK:-}" in
  quick) check=quick_check ;;
  full) check=integrity_check ;;
  "") if [[ "$label" == pre-deploy ]]; then check=quick_check; else check=integrity_check; fi ;;
  *)
    echo "ERROR: LKB_BACKUP_CHECK must be quick or full." >&2
    exit 2
    ;;
esac

# The compressor (OPS4): pigz across the cores, else gzip -6, both at gzip's default level, both writing gzip format.
# LKB_PIGZ names the pigz binary (tests point it at a stand-in, or at nothing to see the fallback).
pigz_bin="${LKB_PIGZ:-pigz}"
if command -v "$pigz_bin" >/dev/null 2>&1; then
  threads="$(nproc 2>/dev/null || echo 2)"
  compress=("$pigz_bin" -6 --processes "$threads" --stdout)
  compressor="pigz, ${threads} threads"
else
  compress=(gzip -6 --stdout)
  compressor="gzip -6, one core"
  echo "pigz is not installed: compressing with gzip -6 on one core instead (slower; one-time: sudo apt install -y pigz)."
fi

umask 077
mkdir -p "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
partials=()
trap 'rm -f "${partials[@]}"' EXIT

# now_s: seconds since the epoch with microseconds (bash 5's EPOCHREALTIME); took_s START: the seconds since START.
now_s() { printf '%s' "${EPOCHREALTIME/,/.}"; }
took_s() { awk -v a="$1" -v b="$(now_s)" 'BEGIN { printf "%.1f", b - a }'; }
timings=()

# copy_db <source> <name prefix> [<expected application_id>]: one checked, compressed copy, then that prefix's retention.
copy_db() {
  local src="$1" prefix="$2" app_id="${3:-}"
  local tmp="${dir}/.${prefix}-${stamp}.db.partial"
  local final="${dir}/${prefix}-${stamp}.db.gz"
  local t0 t_copy t_check t_gz
  partials+=("$tmp" "${tmp}.gz")
  rm -f -- "$tmp" "${tmp}.gz"
  # OPS1 (ADR 0111): each file named as it starts, so the off-site runner can say which one a time-out stopped.
  echo "Copying ${src} ($(stat -c %s "$src") bytes) ..."
  # OPS4: VACUUM INTO, one read transaction (consistent, never restarted by a writer). `.timeout` waits for a busy
  # writer instead of failing at once. The path is a string literal, so a single quote in it would break it; the paths
  # here are fixed and contain none.
  t0="$(now_s)"
  sqlite3 "$src" ".timeout 30000" "VACUUM INTO '${tmp}'"
  t_copy="$(took_s "$t0")"
  echo "  copied in ${t_copy} s ($(stat -c %s "$tmp") bytes, compacted)"

  local result
  t0="$(now_s)"
  result="$(sqlite3 "$tmp" "PRAGMA ${check};")"
  [[ "$result" == "ok" ]] || {
    echo "ERROR: the backup of ${src} failed SQLite's ${check}; it was discarded." >&2
    exit 1
  }
  if [[ -n "$app_id" ]]; then
    [[ "$(sqlite3 "$tmp" 'PRAGMA application_id;')" == "$app_id" ]] || {
      echo "ERROR: ${src} is not the wiki's database (its application_id is not the wiki's); its copy was discarded." >&2
      exit 1
    }
  fi
  t_check="$(took_s "$t0")"
  echo "  checked (${check}) in ${t_check} s"

  t0="$(now_s)"
  "${compress[@]}" "$tmp" >"${tmp}.gz"
  mv "${tmp}.gz" "$final"
  rm -f "$tmp"
  chmod 0600 "$final"
  t_gz="$(took_s "$t0")"
  echo "  compressed (${compressor}) in ${t_gz} s"
  echo "Backup written: ${final} ($(stat -c %s "$final") bytes)"
  timings+=("$t_copy" "$t_check" "$t_gz")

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
# BACKUP-1 (issue #321): bridge.db records whether this installation has a wiki (migration 5910). A recorded wiki whose
# file is missing is an ERROR (after the bridge's own copy above is written): never a quiet skip, as nightly copies of a
# missing wiki would otherwise stop without a word. The off-site runner turns the exit into a warning on the Overview.
recorded="$(sqlite3 -readonly "$db" "SELECT slug FROM wiki_installation WHERE id = 1;" 2>/dev/null || true)"
wiki_missing=""
if [[ -f "$wiki" ]]; then
  copy_db "$wiki" "wiki-${label}" 1464551729
elif [[ -n "$recorded" ]]; then
  wiki_missing=1
fi

# OPS4: one line with the totals of each phase (both databases), which deploy.sh repeats in its downtime line.
sum_of() { awk -v list="$1" 'BEGIN { n = split(list, a, " "); t = 0; for (i = 1; i <= n; i++) t += a[i]; printf "%.1f", t }'; }
copies=() checks=() gzips=()
for ((i = 0; i < ${#timings[@]}; i += 3)); do
  copies+=("${timings[i]}")
  checks+=("${timings[i + 1]}")
  gzips+=("${timings[i + 2]}")
done
echo "Backup timings: copy $(sum_of "${copies[*]}") s, check $(sum_of "${checks[*]}") s, compress $(sum_of "${gzips[*]}") s"

if [[ -n "$wiki_missing" ]]; then
  echo "ERROR: bridge.db records that this installation has the wiki ${recorded}, but its database is missing (${wiki}): only the bridge's database was copied. Restore the wiki (docs/runbook-deploy.md, \"Backups and restore\") before the good copies age out." >&2
  exit 1
fi
