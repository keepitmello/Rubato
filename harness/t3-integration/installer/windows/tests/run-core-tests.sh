#!/usr/bin/env bash
# Builds and runs the installer core tests on macOS/Linux, then (unless --offline) checks the
# parser and URL resolution against the live GitHub feed and confirms the resolved installer
# URL serves exactly `size` bytes.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
CXX="${CXX:-clang++}"

"$CXX" -std=c++17 -O1 -Wall -Wextra -Werror -fsanitize=address,undefined \
  -o "$OUT/core_tests" "$HERE/core_tests.cpp" "$HERE/../src/core/feed.cpp" "$HERE/../src/core/text.cpp"
"$OUT/core_tests"

[[ "${1:-}" == "--offline" ]] && exit 0

FEED="https://github.com/keepitmello/Rubato/releases/latest/download/latest.yml"
curl -sSL --fail -D "$OUT/headers" -o "$OUT/latest.yml" "$FEED"
CHAIN=("$FEED")
while IFS= read -r loc; do
  CHAIN+=("$loc")
done < <(tr -d '\r' <"$OUT/headers" | awk 'tolower($1)=="location:" {print $2}')
echo "redirect chain: ${#CHAIN[@]} URLs"
"$OUT/core_tests" --feed "$OUT/latest.yml" "${CHAIN[@]}" | tee "$OUT/feed.txt"
URL="$(sed -n 's/^url=//p' "$OUT/feed.txt")"
SIZE="$(sed -n 's/^size=//p' "$OUT/feed.txt")"
TOTAL="$(curl -sSL --fail -r 0-0 -D - -o /dev/null "$URL" | tr -d '\r' | awk 'tolower($1)=="content-range:" {split($3,a,"/"); print a[2]}' | tail -1)"
if [[ "$TOTAL" != "$SIZE" ]]; then
  echo "live check FAILED: $URL serves $TOTAL bytes, feed says $SIZE" >&2
  exit 1
fi
echo "live check OK: installer URL serves $TOTAL bytes as the feed says"
