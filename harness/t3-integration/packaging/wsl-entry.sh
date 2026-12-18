#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
export PATH="$root/bin:$PATH"
if [ "${1-}" = --bootstrap-fd ]; then
  exec "$root/bin/node" --import "$root/wsl-preload.mjs" "$root/apps/server/dist/bin.mjs" "$@"
fi
# Version probes and SSH pairing are not engine owners.
exec "$root/bin/node" "$root/apps/server/dist/bin.mjs" "$@"
