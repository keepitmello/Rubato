#!/bin/sh
# gemini-task: send one task to macOS Gemini.app Task mode from a terminal.
# ~/.local/bin/gemini-task is a symlink to this file; the runner lives in the
# media-tools feature so the gemini_task tool and this command share it.
set -eu
SELF="$0"
while [ -L "$SELF" ]; do
  DIR="$(CDPATH= cd -P -- "$(dirname "$SELF")" && pwd)"
  SELF="$(readlink "$SELF")"
  case "$SELF" in /*) ;; *) SELF="$DIR/$SELF" ;; esac
done
HERE="$(CDPATH= cd -P -- "$(dirname "$SELF")" && pwd)"
. "$HERE/find-node.sh"
if ! NODE="$(rubato_find_node)"; then
  echo "gemini-task needs Node.js 24+ already installed." >&2
  exit 2
fi
case "${1-}" in
  -h|--help)
    cat <<'USAGE'
Usage: gemini-task [--model carbon|neon|hydrogen] [--workspace DIR] [--pair ID] [--title TEXT]
                   [--timeout SECONDS] [--json] (--prompt TEXT | --prompt-file FILE | -- TEXT...)

Runs one task on the Gemini Apps (Google AI Ultra) quota through gemini-task-bridge.
Prints the answer; --json prints the full result. Without --prompt, the brief is read from stdin.
USAGE
    exit 0
    ;;
esac
exec "$NODE" "$HERE/../pi-runtime/features/media-tools/src/research/gemini-task-run.mjs" --cli "$@"
