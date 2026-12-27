#!/usr/bin/env bash
# Builds the Rubato iPhone app from the pinned T3 apps/mobile plus this overlay.
#
#   build-ios.sh --simulator     Release build for the iOS simulator (no signing), installed
#                                on a booted simulator when one is running
#   build-ios.sh --archive       signed archive for a device, kept in ~/.rubato/t3-mobile-build;
#                                nothing is uploaded
#   build-ios.sh --upload ARCHIVE
#                                uploads an archive made by --archive to App Store Connect
#   build-ios.sh --testflight    --archive, then --upload of that archive
#
# It builds in its own tree ($RUBATO_T3_MOBILE, default ~/.rubato/t3-mobile): a git worktree
# of the desktop's T3 checkout at the pin. The desktop's ~/.rubato/t3-source is never touched.
# Signing and upload sign in with the App Store Connect API key in ASC_KEY_ID / ASC_ISSUER_ID /
# ASC_KEY_PATH (a .p8 that stays on this Mac).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INTEGRATION="$(dirname "$HERE")"
T3_SOURCE="${RUBATO_T3_SOURCE:-$HOME/.rubato/t3-source}"
T3_MOBILE="${RUBATO_T3_MOBILE:-$HOME/.rubato/t3-mobile}"
out="$HOME/.rubato/t3-mobile-build"
TEAM_ID=5WGZKZGPQS
MODE="${1:-}"
usage='usage: build-ios.sh --simulator | --archive | --testflight | --upload ARCHIVE'
case "$MODE" in --simulator|--archive|--testflight) ;; --upload) [ -n "${2:-}" ] || { printf '%s\n' "$usage" >&2; exit 2; } ;; *)
  printf '%s\n' "$usage" >&2; exit 2 ;;
esac
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 EXPO_NO_GIT_STATUS=1 APP_VARIANT=production LANG=en_US.UTF-8

asc_auth() {
  : "${ASC_KEY_ID:?set ASC_KEY_ID}" "${ASC_ISSUER_ID:?set ASC_ISSUER_ID}" "${ASC_KEY_PATH:?set ASC_KEY_PATH}"
  auth=(-allowProvisioningUpdates -authenticationKeyPath "${ASC_KEY_PATH/#\~/$HOME}"
    -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
  auth_no_prov=(-authenticationKeyPath "${ASC_KEY_PATH/#\~/$HOME}"
    -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
}

# Exports the archive for App Store Connect and uploads it; the export folder is not kept.
upload() {
  local archive="$1" version build plist
  plist="$archive/Info.plist"
  build="$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' "$plist")"
  version="$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' "$plist")"
  asc_auth
  local tmp; tmp="$(mktemp -d)"
  local export_auth=("${auth[@]}")
  if [ "${RUBATO_IOS_SIGNING_MODE:-automatic}" = manual ]; then
    local profiles_json="$out/ios-profiles.json"
    if [ ! -f "$profiles_json" ]; then
      node "$HERE/fetch-ios-profiles.mjs" --team-id "$TEAM_ID" --out "$profiles_json"
    fi
    local profile_entries
    profile_entries="$(node -e '
      const fs = require("fs");
      const map = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const esc = (s) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
      for (const [bid, info] of Object.entries(map)) {
        console.log(`    <key>${esc(bid)}</key><string>${esc(info.name)}</string>`);
      }
    ' "$profiles_json")"
    cat > "$tmp/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>provisioningProfiles</key>
  <dict>
$profile_entries
  </dict>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><false/>
</dict></plist>
PLIST
    export_auth=("${auth_no_prov[@]}")
  else
    cat > "$tmp/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
  <key>testFlightInternalTestingOnly</key><false/>
</dict></plist>
PLIST
  fi
  mkdir -p "$out"
  xcodebuild -exportArchive -archivePath "$archive" -exportOptionsPlist "$tmp/export.plist" \
    -exportPath "$tmp/export" "${export_auth[@]}" > "$out/export.log" 2>&1 \
    || { rm -rf "$tmp"; grep -iE 'error|EXPORT FAILED' "$out/export.log" | tail -20; exit 1; }
  rm -rf "$tmp"
  printf 'uploaded %s (%s)\n' "$version" "$build"
}

if [ "$MODE" = --upload ]; then
  archive="$(cd "$2" && pwd -P)"
  [ -f "$archive/Info.plist" ] || { printf 'not an archive: %s\n' "$2" >&2; exit 1; }
  upload "$archive"
  exit 0
fi

pin="$(node -p "require('$INTEGRATION/upstream.json').upstreamCommit")"
if [ ! -d "$T3_MOBILE/.git" ] && [ ! -f "$T3_MOBILE/.git" ]; then
  git -C "$T3_SOURCE" worktree add --detach "$T3_MOBILE" "$pin"
fi
[ "$(git -C "$T3_MOBILE" rev-parse HEAD)" = "$pin" ] || git -C "$T3_MOBILE" checkout --detach "$pin"
# The integration as committed, not the shared working tree: other sessions' unfinished
# edits there can stop apply.mjs. RUBATO_MOBILE_WORKTREE=1 builds the working tree instead.
# The real path: apply.mjs runs its command line only when argv[1] resolves to its own
# file URL, and mktemp's /var/folders is /private/var/folders underneath.
work="$(cd "$(mktemp -d)" && pwd -P)"
# This Mac has little disk, so every run, finished or failed, leaves only the logs, the
# simulator app and the last two archives. expo prebuild --clean rewrites ios/ and pod install
# downloads Pods again (its cache is cleared below) on every run, so the native tree (Pods
# alone are about 3 GB) and Xcode's intermediates are never reused.
cleanup() {
  rm -rf "$work" "$T3_MOBILE/apps/mobile/ios" "$out/sim" "$out/device" "$out"/export-*
}
trap cleanup EXIT
source_dir="$INTEGRATION"
if [ "${RUBATO_MOBILE_WORKTREE:-}" != 1 ]; then
  source_dir="$(node "$HERE/../packaging/committed-integration.mjs" "$work")"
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
stamp=node_modules/.rubato-mobile-lock
want="$(shasum -a 256 pnpm-lock.yaml | cut -d' ' -f1)"
if [ "$(cat "$stamp" 2>/dev/null || true)" != "$want" ]; then
  corepack pnpm install --frozen-lockfile --prefer-offline --config.confirm-modules-purge=false \
    --cpu="$(node -p process.arch)" --os=darwin
  printf '%s\n' "$want" > "$stamp"
fi

cd apps/mobile
source "$HERE/generate-icon.sh"
place_mobile_icons "$source_dir"
# The desktop overlay replaces T3's theme palettes; the phone's style sheets follow them.
corepack pnpm run generate >/dev/null
# Over-the-air updates (update-mobile.sh) reach a build only when both carry the same runtime version,
# the fingerprint of this tree before prebuild. Left to Xcode, it is taken after prebuild and also
# hashes ios/ with this build's number, so no update would ever match; pin it to the update's value.
rm -rf ios
EXPO_UPDATES_FINGERPRINT_OVERRIDE="$(corepack pnpm exec expo-updates fingerprint:generate --platform ios \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).hash))')"
export EXPO_UPDATES_FINGERPRINT_OVERRIDE
corepack pnpm exec expo prebuild --clean --platform ios --no-install >/dev/null
# On local Macs with little disk, keep CocoaPods' download cache inside this run's temp folder
# and remove it right after pod install. In CI (when CP_CACHE_DIR is explicitly provided, e.g.
# ~/Library/Caches/CocoaPods), reuse and preserve the cached directory across runs.
t_pod_start="$(date +%s)"
if [ -n "${CP_CACHE_DIR:-}" ]; then
  mkdir -p "$CP_CACHE_DIR"
  (cd ios && CP_CACHE_DIR="$CP_CACHE_DIR" pod install)
else
  (cd ios && CP_CACHE_DIR="$work/cocoapods-cache" pod install)
  rm -rf "$work/cocoapods-cache"
fi
printf '[build-ios] pod install finished in %ss\n' "$(( $(date +%s) - t_pod_start ))" >&2

# Xcode 26+ LLVM CAS compilation caching (opt-in via RUBATO_XCODE_CACHE=1 or RUBATO_XCODE_CAS_PATH).
xcode_cache_args=()
if [ "${RUBATO_XCODE_CACHE:-}" = 1 ] || [ -n "${RUBATO_XCODE_CAS_PATH:-}" ]; then
  xcode_cache_args+=(
    COMPILER_INDEX_STORE_ENABLE=NO
    COMPILATION_CACHE_ENABLE_CACHING=YES
    COMPILATION_CACHE_ENABLE_DIAGNOSTIC_REMARKS=YES
  )
  if [ -n "${RUBATO_XCODE_CAS_PATH:-}" ]; then
    cas_dir="${RUBATO_XCODE_CAS_PATH/#\~/$HOME}"
    mkdir -p "$cas_dir"
    xcode_cache_args+=(COMPILATION_CACHE_CAS_PATH="$cas_dir")
  fi
fi

print_xcode_cache_stats() {
  local logfile="$1"
  [ -f "$logfile" ] || return 0
  if [ "${#xcode_cache_args[@]}" -gt 0 ]; then
    local hits misses
    hits="$(grep -c 'Cache hit' "$logfile" 2>/dev/null || true)"
    misses="$(grep -c 'Cache miss' "$logfile" 2>/dev/null || true)"
    printf '[build-ios] Xcode compilation cache: %s hits, %s misses\n' "${hits:-0}" "${misses:-0}" >&2
  fi
}

build_number="$(date -u +%Y%m%d%H%M)"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $build_number" ios/Rubato/Info.plist
mkdir -p "$out"

if [ "$MODE" = --simulator ]; then
  t_sim_start="$(date +%s)"
  xcodebuild -workspace ios/Rubato.xcworkspace -scheme Rubato -configuration Release \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$out/sim" ARCHS=arm64 CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- \
    ${xcode_cache_args[@]+"${xcode_cache_args[@]}"} \
    DEVELOPMENT_TEAM="$TEAM_ID" build > "$out/sim.log" 2>&1 \
    || { print_xcode_cache_stats "$out/sim.log"; grep -E ' error: |^error:|BUILD FAILED' "$out/sim.log" | tail -20; exit 1; }
  printf '[build-ios] simulator xcodebuild finished in %ss\n' "$(( $(date +%s) - t_sim_start ))" >&2
  print_xcode_cache_stats "$out/sim.log"
  # T3's vendored GhosttyKit carries no x86_64 simulator slice, hence ARCHS=arm64. The ad-hoc
  # signature keeps the entitlements: without its keychain group, saved Macs cannot be read.
  # The app moves out of the derived data, which cleanup removes.
  app="$out/Rubato-simulator.app"
  rm -rf "$app"
  ditto "$out/sim/Build/Products/Release-iphonesimulator/Rubato.app" "$app"
  if xcrun simctl list devices booted | grep -q Booted; then
    xcrun simctl install booted "$app"
    xcrun simctl launch booted com.keepitmello.rubato
  fi
  printf 'simulator app: %s\n' "$app"
  exit 0
fi

# An archive needs about 8 GB on top of the tree; stop before it fails halfway.
free_kb="$(df -k "$out" | awk 'NR==2 {print $4}')"
if [ "$free_kb" -lt $((8 * 1024 * 1024)) ]; then
  printf 'only %s GB free; an archive needs about 8 GB. Free space first.\n' "$((free_kb / 1024 / 1024))" >&2
  exit 1
fi
asc_auth
archive="$out/Rubato-$build_number.xcarchive"
t_archive_start="$(date +%s)"
archive_signing_args=(DEVELOPMENT_TEAM="$TEAM_ID" CODE_SIGN_STYLE=Automatic)
archive_auth_args=("${auth[@]}")
if [ "${RUBATO_IOS_SIGNING_MODE:-automatic}" = manual ]; then
  node "$HERE/fetch-ios-profiles.mjs" \
    --team-id "$TEAM_ID" \
    --pbxproj ios/Rubato.xcodeproj/project.pbxproj \
    --out "$out/ios-profiles.json"
  archive_signing_args=(DEVELOPMENT_TEAM="$TEAM_ID")
  archive_auth_args=()
fi
xcodebuild -workspace ios/Rubato.xcworkspace -scheme Rubato -configuration Release \
  -showBuildTimingSummary -destination 'generic/platform=iOS' -archivePath "$archive" -derivedDataPath "$out/device" \
  ${xcode_cache_args[@]+"${xcode_cache_args[@]}"} \
  "${archive_signing_args[@]}" CURRENT_PROJECT_VERSION="$build_number" \
  MARKETING_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' ios/Rubato/Info.plist)" \
  ${archive_auth_args[@]+"${archive_auth_args[@]}"} archive > "$out/archive.log" 2>&1 \
  || { print_xcode_cache_stats "$out/archive.log"; grep -E ' error: |^error:|ARCHIVE FAILED' "$out/archive.log" | tail -30; printf '%s\n' '--- archive.log tail ---' >&2; tail -n 50 "$out/archive.log" >&2; exit 1; }
printf '[build-ios] xcodebuild archive finished in %ss\n' "$(( $(date +%s) - t_archive_start ))" >&2
print_xcode_cache_stats "$out/archive.log"
# Wall time above includes profile lookup. Show the compiler and script breakdown
# separately so the next hosted run can distinguish cache misses from bundling.
sed -n '/^Build Timing Summary$/,/^$/p' "$out/archive.log" | head -30 >&2 || true
if [ -n "${cas_dir:-}" ]; then du -sh "$cas_dir" >&2 || true; fi
# Keep the archive (symbols for crash reports) of the last two builds only; cleanup removes
# the intermediates.
ls -1dt "$out"/Rubato-*.xcarchive | tail -n +3 | while read -r old; do rm -rf "$old"; done
printf 'archive: %s\n' "$archive"
[ "$MODE" = --archive ] && exit 0
t_upload_start="$(date +%s)"
upload "$archive"
printf '[build-ios] TestFlight export & upload finished in %ss\n' "$(( $(date +%s) - t_upload_start ))" >&2
