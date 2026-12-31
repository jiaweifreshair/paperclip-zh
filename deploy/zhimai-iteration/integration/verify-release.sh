#!/usr/bin/env bash
# Run in an unpacked, trusted source tree with the integration test dependencies.
# Do not pass application credentials. Only the synthetic fixture reaches the loopback server.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
[[ -z ${DATABASE_URL:-} && -z ${PAPERCLIP_TOKEN:-} && -z ${PAPERCLIP_RD_ONTOLOGY_SECRET:-} ]]
target=${1:?Supply a new absolute file for synthetic evidence}
[[ "$target" = /* && ! -e "$target" && ! -L "$target" ]]
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# Include only the trusted source and its pinned skills. Never copy an installed
# dependency tree, a local environment file, or an old evidence archive.
tar --exclude=node_modules --exclude=.env --exclude='.env.local' --exclude=.git -cf - \
  deploy/zhimai-iteration deploy/validate-org-flow-pack.mjs skills \
  packages/plugins/plugin-zhimai-org/src/flows/rd-skills.mjs \
  ui/src/lib/zip.ts packages/shared/src/portability-zip.ts | tar -C "$scratch" -xf -
export ZM_RD_CASE_ASSETS="$scratch" ZM_RD_EVIDENCE="$target"
node --experimental-transform-types --test deploy/zhimai-iteration/integration/rd-closure.test.mjs
test -s "$target"
if [[ ${ZM_RD_TRANSPORT:-} == in-process ]]; then
  echo 'Loopback HTTP and ontology sender checks deferred (in-process transport).' >&2
else
  node --test deploy/zhimai-iteration/rd-ontology.test.mjs
fi
