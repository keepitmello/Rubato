#!/usr/bin/env bash
# Developer-mode Rubato desktop launcher against a local source checkout.
# Keeps development cleanly separated from packaged production releases:
#   - Runs directly from the local T3 source tree ($RUBATO_T3_SOURCE) and local Rubato repo.
#   - Never invokes electron-updater or modifies /Applications/Rubato.app.
#   - Optionally isolates T3CODE_HOME via --isolated-home or RUBATO_T3_HOME.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
REPO_ROOT="$(cd "$HERE/../.." && pwd -P)"
T3_DIR="${RUBATO_T3_SOURCE:-$HOME/.rubato/t3-source}"
T3_HOME="${RUBATO_T3_HOME:-$HOME/.rubato/t3-home}"
APPLY_OVERLAY=0
REBUILD=0

usage() {
  cat <<'EOF'
Usage: harness/t3-integration/dev-gui.sh [options]

Launch Rubato Desktop in local source-tree developer mode.

Options:
  --t3 <dir>       Path to local T3 checkout (default: $RUBATO_T3_SOURCE or ~/.rubato/t3-source)
  --home <dir>     T3CODE_HOME data directory (default: $RUBATO_T3_HOME or ~/.rubato/t3-home)
  --apply          Re-apply Rubato overlay (apply.mjs) before launching
  --build          Rebuild @t3tools/desktop and t3 bundles before launching
  -h, --help       Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --t3) T3_DIR="$2"; shift 2 ;;
    --home) T3_HOME="$2"; shift 2 ;;
    --apply) APPLY_OVERLAY=1; shift ;;
    --build) REBUILD=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'dev-gui.sh: unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

. "$HERE/../scripts/find-node.sh"
NODE="$(rubato_find_node)" || { printf 'dev-gui.sh: Node 24+ is required.\n' >&2; exit 1; }
export PATH="$(dirname "$NODE"):$PATH"

[ -d "$T3_DIR/apps/desktop" ] || {
  printf 'dev-gui.sh: T3 checkout not found at %s (set --t3 or RUBATO_T3_SOURCE).\n' "$T3_DIR" >&2
  exit 1
}

if [ "$APPLY_OVERLAY" = 1 ]; then
  "$NODE" "$HERE/apply.mjs" --t3 "$T3_DIR"
fi

if [ "$REBUILD" = 1 ]; then
  if command -v pnpm >/dev/null 2>&1; then
    pnpm --dir "$T3_DIR" --filter @t3tools/desktop --filter t3 build
  else
    corepack pnpm --dir "$T3_DIR" --filter @t3tools/desktop --filter t3 build
  fi
fi

[ -f "$T3_DIR/apps/desktop/dist-electron/main.cjs" ] || {
  printf 'dev-gui.sh: desktop bundle missing (%s/apps/desktop/dist-electron/main.cjs). Run with --build.\n' "$T3_DIR" >&2
  exit 1
}

export RUBATO_DEV_MODE=1
export RUBATO_REPO_ROOT="$REPO_ROOT"
export T3CODE_HOME="$T3_HOME"
unset ELECTRON_RUN_AS_NODE PI_SESSION_ID PI_SESSION_FILE

cd "$T3_DIR/apps/desktop"
exec "$NODE" scripts/start-electron.mjs
