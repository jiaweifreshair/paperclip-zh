#!/usr/bin/env bash
# Production scheduled offsite encrypted backup script for Paperclip-zh + PostgreSQL 18 + /paperclip.
#
# Usage (crontab example — daily 03:15):
#   15 3 * * * /srv/zhimai/deploy/backup-cron-example.sh >> /var/log/zhimai-backup.log 2>&1
#
# Required environment variables (or configure in /etc/zhimai/backup.env owned by backup user, mode 0600):
#   DATABASE_URL            postgresql://paperclip:...@127.0.0.1:5432/paperclip
#   ZHIMAI_BACKUP_KEY_FILE  /etc/zhimai/backup.key (non-symlink regular file, mode 0600 or 0400)
#   PAPERCLIP_DATA_DIR      /var/lib/paperclip (host directory mounted to /paperclip)
#   BACKUP_LOCAL_DIR        /var/backups/zhimai/local
#   BACKUP_OFFSITE_DIR      /mnt/offsite-vault/zhimai (must resolve to a DIFFERENT dir than local!)
#
# Optional:
#   ASSETS_DIR              /srv/zhimai/company-skills (fails hard if set but missing)
#   MONGODB_URI             (only if migrating legacy Nuphos MongoDB)
#   RETENTION_DAYS          30 (minimum 7)
#   ALLOW_MISSING_MASTER_KEY  set to 1 only if PAPERCLIP_SECRETS_MASTER_KEY is managed externally

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

assert_private_file() {
  local file="$1"
  local label="$2"
  if [[ -L "${file}" || ! -f "${file}" || ! -r "${file}" ]]; then
    echo "ERROR: ${label} must be a readable non-symlink regular file: ${file}" >&2
    exit 1
  fi
  local mode owner cur_uid
  cur_uid="$(id -u)"
  if stat -c '%a %u' "${file}" >/dev/null 2>&1; then
    read -r mode owner <<<"$(stat -c '%a %u' "${file}")"
  else
    read -r mode owner <<<"$(stat -f '%Lp %u' "${file}")"
  fi
  if [[ "${owner}" != "${cur_uid}" && "${owner}" != "0" ]]; then
    echo "ERROR: ${label} must be owned by uid ${cur_uid} or root (got ${owner}): ${file}" >&2
    exit 1
  fi
  if [[ "${mode}" != "600" && "${mode}" != "400" ]]; then
    echo "ERROR: ${label} permissions must be 600 or 400 (got ${mode}): ${file}" >&2
    exit 1
  fi
}

ENV_FILE="${ZHIMAI_BACKUP_ENV:-/etc/zhimai/backup.env}"
if [[ -e "${ENV_FILE}" || -L "${ENV_FILE}" ]]; then
  assert_private_file "${ENV_FILE}" "ZHIMAI_BACKUP_ENV"
  # Export all sourced variables so child `node` process always receives DATABASE_URL / MONGODB_URI
  # even when backup.env uses standard `KEY=value` syntax without `export`.
  set -a
  # shellcheck disable=SC1090
  source "${ENV_FILE}"
  set +a
fi

: "${DATABASE_URL:?Set DATABASE_URL}"
export DATABASE_URL
if [[ -n "${MONGODB_URI:-}" ]]; then
  export MONGODB_URI
fi
: "${ZHIMAI_BACKUP_KEY_FILE:?Set ZHIMAI_BACKUP_KEY_FILE (mode 0600)}"
: "${PAPERCLIP_DATA_DIR:?Set PAPERCLIP_DATA_DIR}"
: "${BACKUP_LOCAL_DIR:?Set BACKUP_LOCAL_DIR}"
: "${BACKUP_OFFSITE_DIR:?Set BACKUP_OFFSITE_DIR}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

if ! [[ "${RETENTION_DAYS}" =~ ^[0-9]+$ ]] || (( RETENTION_DAYS < 7 )); then
  echo "ERROR: RETENTION_DAYS must be an integer >= 7 (got '${RETENTION_DAYS}')" >&2
  exit 1
fi
assert_private_file "${ZHIMAI_BACKUP_KEY_FILE}" "ZHIMAI_BACKUP_KEY_FILE"

if [[ ! -d "${PAPERCLIP_DATA_DIR}" ]]; then
  echo "ERROR: PAPERCLIP_DATA_DIR does not exist: ${PAPERCLIP_DATA_DIR}" >&2
  exit 1
fi
if [[ -n "${ASSETS_DIR:-}" && ! -d "${ASSETS_DIR}" ]]; then
  echo "ERROR: ASSETS_DIR is configured but does not exist: ${ASSETS_DIR}" >&2
  exit 1
fi

mkdir -p "${BACKUP_LOCAL_DIR}" "${BACKUP_OFFSITE_DIR}"
LOCAL_REAL="$(cd "${BACKUP_LOCAL_DIR}" && pwd -P)"
OFFSITE_REAL="$(cd "${BACKUP_OFFSITE_DIR}" && pwd -P)"
if [[ "${LOCAL_REAL}" == "${OFFSITE_REAL}" ]]; then
  echo "ERROR: BACKUP_LOCAL_DIR and BACKUP_OFFSITE_DIR must not resolve to the same directory (${LOCAL_REAL})" >&2
  exit 1
fi

# Private 0700 lock directory inside BACKUP_LOCAL_DIR with stale-PID reclamation.
LOCK_DIR="${LOCAL_REAL}/.zhimai-backup.lock"
PID_FILE="${LOCK_DIR}/pid"
acquire_lock() {
  if mkdir "${LOCK_DIR}" 2>/dev/null; then
    printf '%s\n' "$$" > "${PID_FILE}"
    return 0
  fi
  if [[ -f "${PID_FILE}" ]]; then
    local old_pid
    old_pid="$(tr -dc '0-9' < "${PID_FILE}" || true)"
    if [[ -n "${old_pid}" ]] && kill -0 "${old_pid}" 2>/dev/null; then
      echo "$(date -u +%FT%TZ) ERROR: Backup already running under live PID ${old_pid}" >&2
      exit 1
    fi
    echo "$(date -u +%FT%TZ) Reclaiming stale backup lock from dead PID ${old_pid:-unknown}" >&2
    rm -rf "${LOCK_DIR}"
    if mkdir "${LOCK_DIR}" 2>/dev/null; then
      printf '%s\n' "$$" > "${PID_FILE}"
      return 0
    fi
  fi
  echo "$(date -u +%FT%TZ) ERROR: Could not acquire backup lock ${LOCK_DIR}" >&2
  exit 1
}

release_lock() {
  rm -rf "${LOCK_DIR}" 2>/dev/null || true
}
acquire_lock
trap 'release_lock' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

ARGS=(
  "${SCRIPT_DIR}/backup-restore.mjs"
  backup
  --out "${LOCAL_REAL}"
  --offsite "${OFFSITE_REAL}"
  --paperclip-dir "${PAPERCLIP_DATA_DIR}"
  --key-file "${ZHIMAI_BACKUP_KEY_FILE}"
)
if [[ -n "${ASSETS_DIR:-}" ]]; then
  ARGS+=(--assets "${ASSETS_DIR}")
fi

echo "$(date -u +%FT%TZ) Starting encrypted backup -> local=${LOCAL_REAL} offsite=${OFFSITE_REAL}"
RESULT="$(node "${ARGS[@]}")"
echo "$(date -u +%FT%TZ) Snapshot result: ${RESULT}"

# Strictly parse JSON receipt, verify local + offsite non-empty artifacts, and fail hard on missing master.key.
SNAPSHOT_ID="$(node -e '
const fs = require("node:fs");
const path = require("node:path");
const res = JSON.parse(process.argv[1]);
if (res.ok !== true || typeof res.snapshotId !== "string" || !res.snapshotId) {
  throw new Error("Backup receipt missing ok:true / snapshotId");
}
const allowMissing = process.env.ALLOW_MISSING_MASTER_KEY === "1" || Boolean(process.env.PAPERCLIP_SECRETS_MASTER_KEY);
if (!allowMissing && res.hasSecretsMasterKey !== true) {
  throw new Error("Snapshot missing secrets/master.key (refusing to continue or prune old backups)");
}
if (!Number.isFinite(res.postgresBytes) || res.postgresBytes <= 0) {
  throw new Error("Snapshot missing non-empty PostgreSQL dump (postgresBytes=" + String(res.postgresBytes) + ")");
}
for (const dir of [process.argv[2], process.argv[3]]) {
  for (const suffix of [".enc", ".manifest.json"]) {
    const f = path.join(dir, res.snapshotId + suffix);
    const st = fs.statSync(f);
    if (!st.isFile() || st.size <= 0) throw new Error("Missing or empty snapshot artifact: " + f);
  }
}
process.stdout.write(res.snapshotId);
' "${RESULT}" "${LOCAL_REAL}" "${OFFSITE_REAL}")"

# Prune expired snapshots ONLY after verification succeeds, explicitly protecting the new snapshot.
find "${LOCAL_REAL}" -maxdepth 1 -type f \( -name '*.enc' -o -name '*.manifest.json' \) ! -name "${SNAPSHOT_ID}.*" -mtime "+${RETENTION_DAYS}" -delete
find "${OFFSITE_REAL}" -maxdepth 1 -type f \( -name '*.enc' -o -name '*.manifest.json' \) ! -name "${SNAPSHOT_ID}.*" -mtime "+${RETENTION_DAYS}" -delete
echo "$(date -u +%FT%TZ) Verified snapshot ${SNAPSHOT_ID} and pruned archives >${RETENTION_DAYS}d"
