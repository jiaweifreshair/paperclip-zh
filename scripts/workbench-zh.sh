#!/usr/bin/env bash
# Build the same assets for the isolated local instance and the browser test.
set -euo pipefail
cd "$(dirname "$0")/.."
if (( $# > 1 )); then echo "Use build, smoke, or start" >&2; exit 2; fi
mode=${1:-start}
case "$mode" in build|smoke|start) ;; *) echo "Use build, smoke, or start" >&2; exit 2 ;; esac
node -e 'let [a,b] = process.versions.node.split(".").map(Number); if (a<24 || (a===24 && b<11)) throw Error("Node.js >= 24.11 required")'
if [[ "$mode" != build ]]; then
  umask 077
  unset DATABASE_URL DATABASE_MIGRATION_URL PGHOST PGPORT PGDATA PGUSER PGPASSWORD PGDATABASE
  unset PAPERCLIP_CONFIG PAPERCLIP_CONTEXT PAPERCLIP_API_URL PAPERCLIP_DEPLOYMENT_MODE PAPERCLIP_DEPLOYMENT_EXPOSURE
  unset PAPERCLIP_BIND_HOST PAPERCLIP_RUNNER_BINARY PAPERCLIP_HOME PAPERCLIP_INSTANCE_ID PAPERCLIP_E2E_SERVER_CONFIG
  export PAPERCLIP_DISABLE_CWD_ENV_FILE=true PAPERCLIP_OPEN_ON_LISTEN=false
  export PAPERCLIP_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 PAPERCLIP_E2E_SKIP_LLM=true
  export HEARTBEAT_SCHEDULER_ENABLED=false PAPERCLIP_BIND=loopback
  unset NODE_ENV
fi
if [[ "$mode" == start ]]; then
  export PORT=3310 PAPERCLIP_UI_DEV_MIDDLEWARE=false SERVE_UI=true
  export PAPERCLIP_HOME="$PWD/.paperclip-local/zh-1214" PAPERCLIP_INSTANCE_ID=default
  node -e 'const s = require("node:net").createServer(); s.on("error",e=>{ console.error("127.0.0.1:3310",e.code); process.exitCode=1 }); s.listen(3310,"127.0.0.1",()=>s.close())'
fi
if [[ "$(pnpm --version)" != "9.15.4" ]]; then
  echo "请使用项目锁定的 pnpm 9.15.4。" >&2
  exit 1
fi
if [[ "$mode" != build ]]; then pnpm install --frozen-lockfile --prefer-offline; fi
# The server imports @paperclipai/plugin-sdk from dist, not from TypeScript.
node scripts/ensure-workspace-package-links.mjs
node scripts/ensure-plugin-build-deps.mjs
test -s packages/plugins/sdk/dist/index.js
node --test ui/workbench-i18n/transform.test.mjs
node ui/workbench-i18n/audit.mjs
pnpm --filter @paperclipai/ui exec vitest run src/i18n/workbench.test.ts src/i18n/locale-validation.test.ts
PAPERCLIP_RELEASE_REUSE_UI_DIST=0 pnpm --filter @paperclipai/server run prepare:ui-dist
test -s server/ui-dist/index.html

case "$mode" in
  build) exit 0 ;;
  smoke)
    export PAPERCLIP_E2E_SKIP_UI_BUILD=1
    exec pnpm exec playwright test --config tests/e2e/playwright.config.ts tests/e2e/workbench-zh.spec.ts --workers=1 --reporter=list ;;
esac

url=http://127.0.0.1:3310
echo "准备启动独立工作台。保留此窗口，按 Control-C 停止。"
(
  for ((i=0; i<240; i++)); do
    if curl --noproxy '*' -fs --max-time 3 "$url/api/health" | node -e '
        try {
          const h=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
          if (h.status!=="ok" || h.deploymentMode!=="local_trusted") process.exit(1);
        } catch { process.exit(1); }' &&
      curl --noproxy '*' -fs --max-time 5 "$url/" | node -e '
        const fs=require("node:fs"), page=fs.readFileSync(0,"utf8");
        const script=fs.readFileSync("server/ui-dist/index.html","utf8").match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
        if (!script || !page.includes(script)) process.exit(1);'
    then
      echo "API 和本次构建的入口已就绪 $url"
      if [[ "$(uname -s)" == Darwin ]]; then open "$url"; fi
      exit 0
    fi
    sleep 2
  done
  echo "未能验证本地工作台，请检查启动日志。" >&2
) &
watcher=$!
trap 'kill "$watcher" 2>/dev/null || true' EXIT
pnpm dev:once --data-dir "$PAPERCLIP_HOME" --bind loopback
