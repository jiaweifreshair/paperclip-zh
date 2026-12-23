#!/usr/bin/env bash
# Only operate on a dedicated, per-attempt project on a disposable runner.
set -euo pipefail
umask 077
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ATTEMPT" =~ ^[0-9]+$ ]]
[[ "$ROLE" == source || "$ROLE" == target ]]
root="$RUNNER_TEMP/zhimai-dr"
export COMPOSE_PROJECT_NAME="zhimai-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-$ROLE"
export COMPOSE_FILE="$GITHUB_WORKSPACE/deploy/docker-compose.yml"
export COMPOSE_ENV_FILES="$root/env"
export PAPERCLIP_DATA_DIR="$root/paperclip"
export PAPERCLIP_PUBLIC_URL=http://127.0.0.1:3100
export POSTGRES_PORT=55432
dc() { docker compose "$@"; }

if [[ "$1" == cleanup ]]; then
  if [[ -f "$root/env" ]]; then dc down -v --timeout 15; fi
  exit 0
fi

mkdir -p "$root"/{bin,public,assets,vault}
if [[ "$1" == prepare ]]; then
  printf 'POSTGRES_PASSWORD=%s\nBETTER_AUTH_SECRET=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > "$root/env"
  if [[ "$ROLE" == target ]]; then
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$root/receiver.key" 2>/dev/null
    openssl pkey -in "$root/receiver.key" -pubout -out "$root/public/receiver.pem"
  fi
  exit 0
fi

if [[ "$1" == start ]]; then
  dc config --quiet
  dc up -d --wait --wait-timeout 120 postgres
  dc exec -T postgres postgres --version | grep 'PostgreSQL) 18\.'
  tables=$(dc exec -T postgres psql -U paperclip -d paperclip -Atc "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")
  [[ "$tables" == 0 && ! -e "$PAPERCLIP_DATA_DIR" ]]
  echo "EMPTY_DATABASE tables=$tables volume=absent"
  # Align file ownership for the host-side backup CLI.
  dc build --build-arg USER_UID="$(id -u)" --build-arg USER_GID="$(id -g)" \
    --build-arg PAPERCLIP_BUILD_COMMIT="$GITHUB_SHA" paperclip
  exit 0
fi

# Both paths belong to the host-side backup CLI. Keep the archive on the
# runner and stream bytes across the container boundary without a TTY.
cat > "$root/bin/pg_dump" <<'DUMP'
#!/bin/bash
set -eu
umask 077
# runPgDumpSafe appends -f <temporary file>. Opening that path inside
# postgres would leave the CLI with no file to encrypt or clean up.
if (( $# >= 2 )) && [[ "${@: -2:1}" == -f ]]; then
  output=${!#}
  set -- "${@:1:$#-2}"
  set -C
  exec > "$output"
fi
exec docker compose exec -T postgres pg_dump -U paperclip -d paperclip "$@"
DUMP
cat > "$root/bin/pg_restore" <<'RESTORE'
#!/bin/bash
set -eu
exec docker compose exec -T postgres pg_restore -U paperclip "${@:1:$#-1}" < "${!#}"
RESTORE
chmod 700 "$root/bin/"*
export PATH="$root/bin:$PATH"
export DATABASE_URL=postgresql://paperclip@127.0.0.1:55432/paperclip
# A VM's DMI UUID is independent of the job name, file paths, and database.
export HOST_DIGEST
HOST_DIGEST=$(sudo cat /sys/class/dmi/id/product_uuid | sha256sum | cut -d' ' -f1)
[[ "$HOST_DIGEST" =~ ^[0-9a-f]{64}$ ]]
keyargs=(-pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256)
start_app() {
  dc up -d --no-build --wait --wait-timeout 180 paperclip
  dc ps
  curl -fsS --max-time 5 "$PAPERCLIP_PUBLIC_URL/api/health" |
    jq -e '{status,deploymentMode} | select(.status=="ok" and .deploymentMode=="authenticated")'
}

[[ "$1" == exercise ]]
if [[ "$ROLE" == source ]]; then
  start_app
  node .github/scripts/zhimai-recovery.mjs source "$root/assets/handoff.json"
  dc stop paperclip
  openssl rand -hex 32 > "$root/backup.key"
  node deploy/backup-restore.mjs backup --out "$root/local" --offsite "$root/vault" \
    --assets "$root/assets" --paperclip-dir "$PAPERCLIP_DATA_DIR" --key-file "$root/backup.key" |
    jq -e 'select(.ok and .hasSecretsMasterKey and .postgresBytes > 0) | {snapshotId,postgresBytes,hasSecretsMasterKey,paperclipDataCount}'
  openssl pkeyutl -encrypt -pubin -inkey "$root/public/receiver.pem" "${keyargs[@]}" \
    -in "$root/backup.key" -out "$root/vault/wrapped.bin"
  dc down -v
  [[ -z "$(dc ps -aq)" ]]
  echo "SOURCE_OFFLINE"
else
  [[ ! -e "$PAPERCLIP_DATA_DIR" ]]
  openssl pkeyutl -decrypt -inkey "$root/receiver.key" "${keyargs[@]}" \
    -in "$root/vault/wrapped.bin" -out "$root/backup.key"
  node deploy/backup-restore.mjs restore --manifest "$root/vault/"*.manifest.json \
    --target "$root/restored" --paperclip-target "$PAPERCLIP_DATA_DIR" --apply-pg --key-file "$root/backup.key" |
    jq -e 'select(.ok and .pgApplied and .hasSecretsMasterKey and .restoredAssetsCount==1) | {snapshotId,pgApplied,hasSecretsMasterKey,restoredPaperclipCount}'
  start_app
  node .github/scripts/zhimai-recovery.mjs target "$root/restored/assets/handoff.json"
fi
