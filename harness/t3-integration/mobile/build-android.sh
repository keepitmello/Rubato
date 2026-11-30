#!/usr/bin/env bash
# Builds the Rubato Android app from the pinned T3 apps/mobile plus this overlay.
#
#   build-android.sh --apk     release APK (signed with the debug key), installed on the
#                              running emulator or connected device when adb sees one
#
# Runs on macOS and on Windows (Git Bash). It builds in its own tree ($RUBATO_T3_MOBILE, default
# ~/.rubato/t3-mobile): a git worktree of the desktop's T3 checkout at the pin, shared with
# build-ios.sh. The desktop's ~/.rubato/t3-source is never touched.
# Needs JAVA_HOME (JDK 17) and ANDROID_HOME (platform 37, build-tools 37, NDK 27.1, CMake 3.22).
# RUBATO_ANDROID_ABIS picks the native ABIs (default: the host's emulator ABI only).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INTEGRATION="$(dirname "$HERE")"
T3_SOURCE="${RUBATO_T3_SOURCE:-$HOME/.rubato/t3-source}"
T3_MOBILE="${RUBATO_T3_MOBILE:-$HOME/.rubato/t3-mobile}"
out="$HOME/.rubato/t3-mobile-build"
MODE="${1:-}"
case "$MODE" in --apk) ;; *) printf 'usage: build-android.sh --apk\n' >&2; exit 2 ;; esac
# RUBATO_ANDROID gives the app Rubato's id and icons (shell-edits.mjs keeps them out of every other build).
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 EXPO_NO_GIT_STATUS=1 APP_VARIANT=production LANG=en_US.UTF-8 \
  RUBATO_ANDROID=1
: "${JAVA_HOME:?set JAVA_HOME to a JDK 17}" "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"

windows=0
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) windows=1 ;; esac
host_os="$(node -p process.platform)"
[ "$windows" = 1 ] && host_os=win32
case "$(node -p process.arch)" in arm64) default_abi=arm64-v8a ;; *) default_abi=x86_64 ;; esac
abis="${RUBATO_ANDROID_ABIS:-$default_abi}"
gradle_extra=()
# Windows node reads C:/… paths, not Git Bash's /c/….
np() { if [ "$windows" = 1 ]; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
# The pin's pnpm through corepack where Node still ships it (Node 25+ does not); pnpm otherwise.
pnpm_run() { if command -v corepack >/dev/null 2>&1; then corepack pnpm "$@"; else pnpm "$@"; fi; }
sha256() { if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1"; else sha256sum "$1"; fi | cut -d' ' -f1; }

pin="$(node -p "require('$(np "$INTEGRATION/upstream.json")').upstreamCommit")"
if [ ! -d "$T3_MOBILE/.git" ] && [ ! -f "$T3_MOBILE/.git" ]; then
  git -C "$T3_SOURCE" worktree add --detach "$T3_MOBILE" "$pin"
fi
[ "$(git -C "$T3_MOBILE" rev-parse HEAD)" = "$pin" ] || git -C "$T3_MOBILE" checkout --detach "$pin"
# The integration as committed (see build-ios.sh); RUBATO_MOBILE_WORKTREE=1 builds the working tree.
work="$(cd "$(mktemp -d)" && pwd -P)"
# Gradle's build folders run to several GB; only the APK and the log are kept.
cleanup() {
  rm -rf "$work" "$T3_MOBILE/apps/mobile/android"
}
trap cleanup EXIT
source_dir="$INTEGRATION"
if [ "${RUBATO_MOBILE_WORKTREE:-}" != 1 ]; then
  source_dir="$work/integration"; mkdir -p "$source_dir"
  prefix="$(git -C "$INTEGRATION" rev-parse --show-prefix | sed 's#/$##')"
  git -C "$(git -C "$INTEGRATION" rev-parse --show-toplevel)" archive "HEAD:$prefix" | tar -x -C "$source_dir"
fi
apply_js="$(np "$source_dir/apply.mjs")"; t3_arg="$(np "$T3_MOBILE")"
if [ -f "$T3_MOBILE/.rubato-pi-overlay.json" ]; then
  backup="$(np "$HOME/.rubato-pi/backups/t3-mobile/$(date +%Y%m%d-%H%M%S)")"
  preserved="$(node "$apply_js" --t3 "$t3_arg" --preserve-edits "$backup")"
  case "$preserved" in *'"preserved":[]'*) ;; *) printf 'Moved files changed outside the overlay aside: %s\n' "$preserved" >&2 ;; esac
fi
git -C "$T3_MOBILE" checkout --force --detach "$pin" >/dev/null
applied="$(node "$apply_js" --t3 "$t3_arg")"
case "$applied" in
  *'"compatible": true'*) ;;
  *) printf 'apply.mjs did not apply the integration:\n%s\n' "$applied" >&2; exit 1 ;;
esac

cd "$T3_MOBILE"
stamp=node_modules/.rubato-mobile-lock
want="$(sha256 pnpm-lock.yaml)-$host_os"
if [ "$(cat "$stamp" 2>/dev/null || true)" != "$want" ]; then
  pnpm_run install --frozen-lockfile --prefer-offline --config.confirm-modules-purge=false \
    --cpu="$(node -p process.arch)" --os="$host_os"
  printf '%s\n' "$want" > "$stamp"
fi

cd apps/mobile
source "$HERE/generate-icon.sh"
generate_mobile_icon "$source_dir" "$work"
pnpm_run run generate >/dev/null
rm -rf android
pnpm_run exec expo prebuild --clean --platform android --no-install >/dev/null
# R8 shrinks the release build. LiveKit's WebRTC (companion calls, deps-edits.mjs) reaches its JNI
# classes by name, and jni_zero's generated JniZeroJni is not in the AAR. The rules go here, not into
# app.config.ts: that file is in the iPhone's update fingerprint, and an Android-only rule there would
# keep over-the-air updates from reaching the iPhone builds already installed.
printf '%s\n' '-keep class livekit.org.webrtc.** { *; }' '-keep class livekit.org.jni_zero.** { *; }' \
  '-dontwarn livekit.org.jni_zero.**' >> android/app/proguard-rules.pro
if [ "$windows" = 1 ]; then
  # CMake 3.22 (the Android default) loops "build.ninja still dirty after 100 tries" on Windows when
  # sources sit behind pnpm's junctions; 3.31 does not. cmake.dir makes every module use it.
  cmake_dir="$(ls -d "$(cygpath -u "$ANDROID_HOME")"/cmake/3.* 2>/dev/null | sort -V | tail -1)"
  case "$cmake_dir" in */cmake/3.2[0-9]*|'') printf 'install a newer CMake: sdkmanager "cmake;3.31.6"\n' >&2; exit 1 ;; esac
  printf 'cmake.dir=%s\n' "$(cygpath -m "$cmake_dir" | sed 's/:/\\:/')" >> android/local.properties
  # A module that pins its own CMake version ignores cmake.dir; windows-cmake.gradle overrides the pin.
  printf '\napply from: "%s"\n' "$(cygpath -m "$HERE/windows-cmake.gradle")" >> android/settings.gradle
  gradle_extra=(-PrubatoCmakeVersion="$(basename "$cmake_dir")")
fi

mkdir -p "$out"
gradlew=./gradlew; [ "$windows" = 1 ] && gradlew=./gradlew.bat
(cd android && "$gradlew" assembleRelease -PreactNativeArchitectures="$abis" ${gradle_extra[@]+"${gradle_extra[@]}"} --no-daemon \
  > "$out/android.log" 2>&1) \
  || { grep -E 'FAILURE|error:|What went wrong|\* What|e: ' "$out/android.log" | tail -30; exit 1; }
apk="$out/Rubato.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$apk"
package="$(sed -n 's/^ *applicationId *[ =]*["'\'']\([^"'\'']*\)["'\''].*/\1/p' android/app/build.gradle | head -1)"
adb="$ANDROID_HOME/platform-tools/adb"
if "$adb" get-state >/dev/null 2>&1; then
  "$adb" install -r "$apk"
  # The launcher activity by name: monkey gives up on an emulator with no hardware keys.
  activity="$("$adb" shell cmd package resolve-activity --brief "$package" | tr -d '\r' | tail -1)"
  "$adb" shell am start -n "$activity" >/dev/null
fi
printf 'apk: %s\n' "$apk"
