#!/usr/bin/env bash
# Java 17, Node 24, a compiled JeecgBoot test classpath, and the three adjacent checkouts.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
board="$(cd "$here/../../.." && pwd)"
root="$(dirname "$board")"
: "${JEECG_TEST_CLASSPATH:?Point to JeecgBoot system-biz, core, runtime libraries, Spring Test and H2}"
python3 -B "$here/test_render.py"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export JEECG_TEST_FIXTURES="$scratch/fixtures"
javac -encoding UTF-8 -proc:none -cp "$JEECG_TEST_CLASSPATH" -d "$scratch" \
  "$here"/../CollaborationDirectoryController.java "$here/DirectoryContract.java" "$here/NativeLoginContract.java" "$here/LiveSessionContract.java"
java -cp "$scratch:$JEECG_TEST_CLASSPATH" DirectoryContract
java -cp "$scratch:$JEECG_TEST_CLASSPATH" NativeLoginContract "$JEECG_TEST_FIXTURES"
node --test "$board/server/src/jeecg/jeecg-password.test.mjs" "$board/server/src/jeecg/direct-login.test.mjs" \
  "$board/server/src/jeecg/sign-in.test.mjs" "$board/server/src/jeecg/organization-login.test.mjs" \
  "$here/entry.test.mjs" "$here/desktop-entry.test.mjs"
node --test "$root/Nuphos/apps/backend/src/jeecg/"*.test.mjs
node --experimental-test-module-mocks --test "$root/Nuphos/apps/desktop/electron/managed/"*.test.mjs
cd "$root/ontology-studio"
node --test tests/jeecg.test.ts
node scripts/build.mjs
node --experimental-test-module-mocks tests/jeecg-routing.mjs
JEECG_LIVE_CP="$scratch:$JEECG_TEST_CLASSPATH" node --experimental-test-module-mocks "$here/live-session.mjs"
