#!/usr/bin/env bash
# Sends the Rubato phone app's JavaScript over the air (EAS Update), in a minute or two instead of a
# new build. Phones running a build whose native side matches (its runtime version) pick it up on
# their next launch, or when the app comes back after two minutes (T3's update check,
# features/updates/app-updates.ts), and ask before restarting into it. A change to native code
# (Swift, Kotlin, a new native package, app.config) changes the runtime version: such an update reaches
# no phone, and a new build is the way (build-ios.sh --testflight, build-android.sh --apk).
#
#   update-mobile.sh [--platform ios|android|all] ["message"]
#                                 the integration as committed, onto the production channel (default all)
#
# Each platform is sent on its own: the Android one with RUBATO_ANDROID=1 and the runtime version
# build-android.sh gives its APKs (android-runtime.mjs), the iPhone one without either, so its
# fingerprint stays what TestFlight builds carry.
#
# Signs in with EXPO_TOKEN (an Expo access token). Uses the same tree as build-ios.sh
# ($RUBATO_T3_MOBILE, default ~/.rubato/t3-mobile); nothing native is generated.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INTEGRATION="$(dirname "$HERE")"
T3_SOURCE="${RUBATO_T3_SOURCE:-$HOME/.rubato/t3-source}"
T3_MOBILE="${RUBATO_T3_MOBILE:-$HOME/.rubato/t3-mobile}"
: "${EXPO_TOKEN:?set EXPO_TOKEN to an Expo access token}"
platform=all
if [ "${1:-}" = --platform ]; then platform="${2:-}"; shift 2; fi
case "$platform" in ios|android|all) ;; *) printf 'usage: update-mobile.sh [--platform ios|android|all] ["message"]\n' >&2; exit 2 ;; esac
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 EXPO_NO_GIT_STATUS=1 APP_VARIANT=production LANG=en_US.UTF-8

pin="$(node -p "require('$INTEGRATION/upstream.json').upstreamCommit")"
if [ ! -d "$T3_MOBILE/.git" ] && [ ! -f "$T3_MOBILE/.git" ]; then
  git -C "$T3_SOURCE" worktree add --detach "$T3_MOBILE" "$pin"
fi
[ "$(git -C "$T3_MOBILE" rev-parse HEAD)" = "$pin" ] || git -C "$T3_MOBILE" checkout --detach "$pin"
work="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$work"' EXIT
# The integration as committed, as build-ios.sh takes it; RUBATO_MOBILE_WORKTREE=1 sends the working tree.
source_dir="$INTEGRATION"
if [ "${RUBATO_MOBILE_WORKTREE:-}" != 1 ]; then
  source_dir="$work/integration"; mkdir -p "$source_dir"
  prefix="$(git -C "$INTEGRATION" rev-parse --show-prefix | sed 's#/$##')"
  git -C "$(git -C "$INTEGRATION" rev-parse --show-toplevel)" archive "HEAD:$prefix" | tar -x -C "$source_dir"
fi
# This tree is built from the pin and the integration alone, like the desktop's (install-gui.sh): a
# file changed outside the overlay is moved aside and the pin checked out again, never a reason to stop.
if [ -f "$T3_MOBILE/.rubato-pi-overlay.json" ]; then
  preserved="$(node "$source_dir/apply.mjs" --t3 "$T3_MOBILE" --preserve-edits "$HOME/.rubato-pi/backups/t3-mobile/$(date +%Y%m%d-%H%M%S)")"
  case "$preserved" in *'"preserved":[]'*) ;; *) printf 'Moved files changed outside the overlay aside: %s\n' "$preserved" >&2 ;; esac
fi
git -C "$T3_MOBILE" checkout --force --detach "$pin" >/dev/null
applied="$(node "$source_dir/apply.mjs" --t3 "$T3_MOBILE")"
case "$applied" in
  *'"compatible": true'*) ;;
  *) printf 'apply.mjs did not apply the integration:\n%s\n' "$applied" >&2; exit 1 ;;
esac

cd "$T3_MOBILE"
run_pnpm() {
  local want_pm
  want_pm="$(node -p "(require('$T3_MOBILE/package.json').packageManager || '').replace(/^pnpm@/, '').split('+')[0]" 2>/dev/null || true)"
  if [ -n "$want_pm" ] && [ -x "$HOME/.local/share/vite-plus/package_manager/pnpm/$want_pm/pnpm/bin/pnpm" ]; then
    "$HOME/.local/share/vite-plus/package_manager/pnpm/$want_pm/pnpm/bin/pnpm" "$@"
  elif command -v pnpm >/dev/null 2>&1 && { [ -z "$want_pm" ] || [ "$(pnpm --version 2>/dev/null || true)" = "$want_pm" ]; }; then
    pnpm "$@"
  else
    corepack pnpm "$@"
  fi
}
stamp=node_modules/.rubato-mobile-lock
want="$(shasum -a 256 pnpm-lock.yaml | cut -d' ' -f1)"
if [ "$(cat "$stamp" 2>/dev/null || true)" != "$want" ]; then
  run_pnpm install --frozen-lockfile --prefer-offline --config.confirm-modules-purge=false \
    --cpu="$(node -p process.arch)" --os="$(node -p process.platform)"
  printf '%s\n' "$want" > "$stamp"
fi
cd apps/mobile
source "$HERE/generate-icon.sh"
place_mobile_icons "$source_dir"
run_pnpm run generate >/dev/null
message="${1:-$(git -C "$INTEGRATION" log -1 --format=%s | cut -c1-120)}"
publish() { npx -y eas-cli@27 update --branch production --environment production --platform "$1" --message "$message" --non-interactive; }
if [ "$platform" != android ]; then
  (unset RUBATO_ANDROID RUBATO_ANDROID_RUNTIME; publish ios)
fi
if [ "$platform" != ios ]; then
  export RUBATO_ANDROID=1
  unset RUBATO_ANDROID_RUNTIME
  runtime="$(run_pnpm exec expo-updates fingerprint:generate --platform android 2>/dev/null | node "$HERE/android-runtime.mjs")"
  [ -n "$runtime" ] || { printf 'Could not work out the Android runtime version (expo-updates fingerprint).\n' >&2; exit 1; }
  printf 'Android runtime %s\n' "$runtime"
  RUBATO_ANDROID_RUNTIME="$runtime" publish android
fi
