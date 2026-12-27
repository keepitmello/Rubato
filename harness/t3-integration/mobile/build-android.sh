#!/usr/bin/env bash
# Builds the Rubato Android app from the pinned T3 apps/mobile plus this overlay.
#
#   build-android.sh --apk     release APK, signed with Rubato's key and installed on the running
#                              emulator or connected device when adb sees one
#
#   build-android.sh --warm-cache   compile release dependencies without keys or packaging
#
# Runs on macOS and on Windows (Git Bash). It builds in its own tree ($RUBATO_T3_MOBILE, default
# ~/.rubato/t3-mobile): a git worktree of the desktop's T3 checkout at the pin, shared with
# build-ios.sh. The desktop's ~/.rubato/t3-source is never touched.
# Needs JAVA_HOME (JDK 17) and ANDROID_HOME (platform 37, build-tools 37, NDK 27.1, CMake 3.22).
# RUBATO_ANDROID_ABIS picks the native ABIs (default: the host's emulator ABI only).
#
# Beside the APK, Rubato.json says what it is: versionCode (minutes since 1970, newer every build),
# runtime (which over-the-air updates it takes, android-runtime.mjs) and sha256. The desktop offers the
# APK to paired phones by that file. The signing key lives in ~/.rubato/signing/android
# (RUBATO_ANDROID_SIGNING); the first build makes it, and every machine that builds copies that folder.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INTEGRATION="$(dirname "$HERE")"
T3_SOURCE="${RUBATO_T3_SOURCE:-$HOME/.rubato/t3-source}"
T3_MOBILE="${RUBATO_T3_MOBILE:-$HOME/.rubato/t3-mobile}"
out="$HOME/.rubato/t3-mobile-build"
keys="${RUBATO_ANDROID_SIGNING:-$HOME/.rubato/signing/android}"
MODE="${1:-}"
# An unqualified assembleRelease also assembles standalone AARs for every library.
case "$MODE" in
  --apk) targets=(:app:assembleRelease) ;;
  --warm-cache) targets=(:app:mergeReleaseNativeLibs :app:compileReleaseJavaWithJavac) ;;
  *) printf 'usage: build-android.sh --apk | --warm-cache\n' >&2; exit 2 ;;
esac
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

# Rubato's signing key, made once. Losing it means every phone reinstalls the app to take a new build.
if [ "$MODE" = --apk ] && [ ! -f "$keys/keystore.properties" ]; then
  mkdir -p "$keys"; chmod 700 "$keys"
  pass="$(node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))")"
  "$JAVA_HOME/bin/keytool" -genkeypair -noprompt -keystore "$(np "$keys/rubato-release.jks")" -storetype PKCS12 \
    -alias rubato -keyalg RSA -keysize 4096 -validity 36500 -dname "CN=Rubato" -storepass "$pass" -keypass "$pass" >/dev/null
  printf 'storeFile=rubato-release.jks\nstorePassword=%s\nkeyAlias=rubato\nkeyPassword=%s\n' "$pass" "$pass" > "$keys/keystore.properties"
  chmod 600 "$keys/keystore.properties" "$keys/rubato-release.jks"
  printf 'Made the Android signing key in %s. Keep it, and copy the folder to every machine that builds the app.\n' "$keys" >&2
fi

pin="$(node -p "require('$(np "$INTEGRATION/upstream.json")').upstreamCommit")"
if [ ! -d "$T3_MOBILE/.git" ] && [ ! -f "$T3_MOBILE/.git" ]; then
  git -C "$T3_SOURCE" worktree add --detach "$T3_MOBILE" "$pin"
fi
[ "$(git -C "$T3_MOBILE" rev-parse HEAD)" = "$pin" ] || git -C "$T3_MOBILE" checkout --detach "$pin"
# The integration as committed (see build-ios.sh); RUBATO_MOBILE_WORKTREE=1 builds the working tree.
work="$(cd "$(mktemp -d)" && pwd -P)"
# Gradle's build folders run to several GB; only the APK and the log are kept.
# Gradle also builds each local module inside it (modules/*/android/build, .cxx); left there, the next
# build's runtime version hashes them and no longer matches a clean tree's (update-mobile.sh).
cleanup() {
  rm -rf "$work" "$T3_MOBILE/apps/mobile/android" "$T3_MOBILE"/apps/mobile/modules/*/android/build \
    "$T3_MOBILE"/apps/mobile/modules/*/android/.cxx
}
trap cleanup EXIT
source_dir="$INTEGRATION"
if [ "${RUBATO_MOBILE_WORKTREE:-}" != 1 ]; then
  source_dir="$(node "$(np "$HERE/../packaging/committed-integration.mjs")" "$(np "$work")")"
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
place_mobile_icons "$source_dir"
pnpm_run run generate >/dev/null
# Port livekit/client-sdk-react-native#474 (Android 12+ CommDeviceAudioSwitch + HandlerThread)
# onto the installed @livekit/react-native Android sources before fingerprinting and prebuild.
node "$(np "$HERE/patch-livekit-android.mjs")" "$(np "$T3_MOBILE/apps/mobile")" >/dev/null
# The runtime version comes from the tree before it carries one (app.config.ts reads it from the env),
# with no build left in a module from an earlier build.
rm -rf modules/*/android/build modules/*/android/.cxx
unset RUBATO_ANDROID_RUNTIME
runtime="$(pnpm_run exec expo-updates fingerprint:generate --platform android 2>/dev/null | node "$(np "$HERE/android-runtime.mjs")")"
[ -n "$runtime" ] || { printf 'Could not work out the Android runtime version (expo-updates fingerprint).\n' >&2; exit 1; }
export RUBATO_ANDROID_RUNTIME="$runtime"
rm -rf android
pnpm_run exec expo prebuild --clean --platform android --no-install >/dev/null
# R8 shrinks the release build. LiveKit's WebRTC (companion calls, deps-edits.mjs) reaches its JNI
# classes by name, and jni_zero's generated JniZeroJni is not in the AAR. The rules go here, not into
# app.config.ts: that file is in the iPhone's update fingerprint, and an Android-only rule there would
# keep over-the-air updates from reaching the iPhone builds already installed. android-runtime.mjs
# hashes rubato-proguard-rules.pro so R8 rule changes always bump RUBATO_ANDROID_RUNTIME.
# Prepend a newline: expo prebuild leaves proguard-rules.pro ending on a comment line without LF.
printf '\n' >> android/app/proguard-rules.pro
cat "$HERE/rubato-proguard-rules.pro" >> android/app/proguard-rules.pro
printf '\napply from: "%s"\n' "$(np "$HERE/rubato-android.gradle")" >> android/settings.gradle
version_code="$(( $(date +%s) / 60 ))"
gradle_extra+=(-PrubatoVersionCode="$version_code")
if [ "$MODE" = --apk ]; then
  gradle_extra+=(-PrubatoSigning="$(np "$keys/keystore.properties")")
fi
if [ "${RUBATO_ANDROID_CCACHE:-}" = 1 ] && command -v ccache >/dev/null 2>&1; then
  gradle_extra+=(-PrubatoCcache="$(np "$(command -v ccache)")")
fi
if [ "${RUBATO_GRADLE_BUILD_CACHE:-}" = 1 ]; then
  gradle_extra+=(--build-cache)
fi
if [ "${RUBATO_GRADLE_PROFILE:-}" = 1 ]; then
  gradle_extra+=(--profile)
fi
if [ "$windows" = 1 ]; then
  # CMake 3.22 (the Android default) loops "build.ninja still dirty after 100 tries" on Windows when
  # sources sit behind pnpm's junctions; 3.31 does not. cmake.dir makes every module use it.
  cmake_dir="$(ls -d "$(cygpath -u "$ANDROID_HOME")"/cmake/3.* 2>/dev/null | sort -V | tail -1)"
  case "$cmake_dir" in */cmake/3.2[0-9]*|'') printf 'install a newer CMake: sdkmanager "cmake;3.31.6"\n' >&2; exit 1 ;; esac
  printf 'cmake.dir=%s\n' "$(cygpath -m "$cmake_dir" | sed 's/:/\\:/')" >> android/local.properties
  # A module that pins its own CMake version ignores cmake.dir; windows-cmake.gradle overrides the pin.
  printf '\napply from: "%s"\n' "$(cygpath -m "$HERE/windows-cmake.gradle")" >> android/settings.gradle
  gradle_extra+=(-PrubatoCmakeVersion="$(basename "$cmake_dir")")
fi

preserve_gradle_diagnostics() {
  if [ "${RUBATO_GRADLE_PROFILE:-}" = 1 ]; then
    rm -rf "$out/gradle-profile"
    if [ -d android/build/reports/profile ]; then
      mkdir -p "$out/gradle-profile"
      cp -R android/build/reports/profile/. "$out/gradle-profile/"
      node -e '
        const fs = require("fs"), path = require("path");
        const dir = process.argv[1];
        const htmlFile = fs.readdirSync(dir).find((f) => f.endsWith(".html"));
        if (!htmlFile) process.exit(0);
        const html = fs.readFileSync(path.join(dir, htmlFile), "utf8");
        const rows = [];
        for (const m of html.matchAll(/<tr>\s*<td[^>]*>([^<]*:[^<]+)<\/td>\s*<td[^>]* class="numeric">([^<]+)<\/td>\s*<td[^>]*>([^<]*)<\/td>\s*<\/tr>/g)) {
          rows.push({ task: m[1].trim(), duration: m[2].trim(), status: m[3].trim() });
        }
        if (rows.length > 0) {
          console.error(`[build-android] Top slowest Gradle tasks (${htmlFile}):`);
          for (const r of rows.slice(0, 12)) {
            console.error(`  ${r.duration.padStart(10)}  ${r.task}${r.status ? ` (${r.status})` : ""}`);
          }
        }
      ' "$(np "$out/gradle-profile")" || true
    fi
  fi
  if [ "${RUBATO_ANDROID_CCACHE:-}" = 1 ] && command -v ccache >/dev/null 2>&1; then
    ccache -s >&2 || true
  fi
}

mkdir -p "$out"
gradlew=./gradlew; [ "$windows" = 1 ] && gradlew=./gradlew.bat
run_gradle_release() {
  local extra=("$@")
  (cd android && "$gradlew" "${targets[@]}" -PreactNativeArchitectures="$abis" ${gradle_extra[@]+"${gradle_extra[@]}"} ${extra[@]+"${extra[@]}"} --no-daemon \
    > "$out/android.log" 2>&1)
}
is_transient_gradle_failure() {
  grep -Eq \
    'Plugin \[id: .*\] was not found|Could not resolve |Could not GET |Could not HEAD |Connection reset|ConnectException|SocketTimeoutException|UnknownHostException|Read timed out|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout' \
    "$out/android.log"
}
t_gradle_start="$(date +%s)"
gradle_attempts="${RUBATO_GRADLE_MAX_ATTEMPTS:-2}"
gradle_retry_delay="${RUBATO_GRADLE_RETRY_DELAY_SECS:-15}"
gradle_ok=0
for attempt in $(seq 1 "$gradle_attempts"); do
  if [ "$attempt" -eq 1 ]; then
    if run_gradle_release; then gradle_ok=1; break; fi
  else
    if run_gradle_release --refresh-dependencies; then gradle_ok=1; break; fi
  fi
  if [ "$attempt" -lt "$gradle_attempts" ] && is_transient_gradle_failure; then
    printf '[build-android] transient Gradle resolution failure on attempt %s/%s after %ss; retrying with --refresh-dependencies in %ss...\n' \
      "$attempt" "$gradle_attempts" "$(( $(date +%s) - t_gradle_start ))" "$gradle_retry_delay" >&2
    sleep "$gradle_retry_delay"
    continue
  fi
  break
done
if [ "$gradle_ok" -ne 1 ]; then
  printf '[build-android] gradlew %s failed after %ss\n' "${targets[*]}" "$(( $(date +%s) - t_gradle_start ))" >&2
  preserve_gradle_diagnostics
  grep -E 'FAILURE|error:|What went wrong|\* What|e: ' "$out/android.log" | tail -30
  exit 1
fi
printf '[build-android] gradlew %s finished in %ss\n' "${targets[*]}" "$(( $(date +%s) - t_gradle_start ))" >&2
preserve_gradle_diagnostics
if [ "$MODE" = --warm-cache ]; then exit 0; fi
apk="$out/Rubato.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$apk"
APK="$(np "$apk")" CODE="$version_code" RUNTIME="$runtime" SHA="$(sha256 "$apk")" node -e '
  const fs = require("fs");
  fs.writeFileSync(process.argv[1], JSON.stringify({ versionCode: Number(process.env.CODE), runtime: process.env.RUNTIME,
    sha256: process.env.SHA, size: fs.statSync(process.env.APK).size, builtAt: new Date().toISOString() }, null, 2) + "\n");
' "$(np "$out/Rubato.json")"
package="$(sed -n 's/^ *applicationId *[ =]*["'\'']\([^"'\'']*\)["'\''].*/\1/p' android/app/build.gradle | head -1)"
adb="$ANDROID_HOME/platform-tools/adb"
if "$adb" get-state >/dev/null 2>&1; then
  "$adb" install -r "$apk"
  # The launcher activity by name: monkey gives up on an emulator with no hardware keys.
  activity="$("$adb" shell cmd package resolve-activity --brief "$package" | tr -d '\r' | tail -1)"
  "$adb" shell am start -n "$activity" >/dev/null
fi
printf 'apk: %s\n' "$apk"
