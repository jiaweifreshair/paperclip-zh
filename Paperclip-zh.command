#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/opt/node24/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if command -v corepack >/dev/null 2>&1; then
  mkdir -p .paperclip-local/bin
  corepack enable --install-directory "$PWD/.paperclip-local/bin" pnpm
  export PATH="$PWD/.paperclip-local/bin:$PATH"
fi
exec bash scripts/workbench-zh.sh start
