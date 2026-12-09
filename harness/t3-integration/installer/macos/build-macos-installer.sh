#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../../.." && pwd)"
ASSETS_DIR="${REPO_ROOT}/harness/t3-integration/assets"
ICON_PATH="${ASSETS_DIR}/Rubato.icns"
SOURCES_DIR="${SCRIPT_DIR}/Sources"

OUTPUT_DIR="${REPO_ROOT}/dist-installer/macos"
VERSION=""
UNSIGNED=0
NO_NOTARIZE=0
REQUIRE_SIGNING=0
SKIP_DMG=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Builds the universal (arm64 + x86_64) native macOS Rubato online installer
(Install Rubato.app + Rubato-Installer.dmg).

Options:
  --output-dir <dir>   Output directory (default: dist-installer/macos)
  --version <ver>      CFBundleShortVersionString (default: package.json version)
  --unsigned           Skip Developer ID signing and notarization (ad-hoc sign for local testing)
  --no-notarize        Skip Apple notarization even if APPLE_API_* secrets are present
  --require-signing    Fail if Developer ID signing or Apple notarization secrets are missing
  --skip-dmg           Build Install Rubato.app only (skip Rubato-Installer.dmg)
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --output-dir)
      OUTPUT_DIR="$2"
      shift 2
      ;;
    --version)
      VERSION="$2"
      shift 2
      ;;
    --unsigned)
      UNSIGNED=1
      NO_NOTARIZE=1
      shift
      ;;
    --no-notarize)
      NO_NOTARIZE=1
      shift
      ;;
    --require-signing)
      REQUIRE_SIGNING=1
      shift
      ;;
    --skip-dmg)
      SKIP_DMG=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "${VERSION}" ]]; then
  if command -v node >/dev/null 2>&1 && [[ -f "${REPO_ROOT}/package.json" ]]; then
    VERSION="$(node -p 'require(process.argv[1]).version' "${REPO_ROOT}/package.json")"
  else
    VERSION="1.0.0"
  fi
fi

if [[ ! -f "${ICON_PATH}" ]]; then
  echo "Error: Rubato icon not found at ${ICON_PATH}" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rubato-macos-installer-build.XXXXXX")"
ORIG_KEYCHAINS=()
TEMP_KEYCHAIN=""

cleanup() {
  if [[ -n "${TEMP_KEYCHAIN}" ]]; then
    security list-keychains -d user -s ${ORIG_KEYCHAINS[@]+"${ORIG_KEYCHAINS[@]}"} >/dev/null 2>&1 || true
    security delete-keychain "${TEMP_KEYCHAIN}" >/dev/null 2>&1 || true
  fi
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

decode_base64_or_copy() {
  local value="$1"
  local dest="$2"
  if [[ -f "${value}" ]]; then
    cp "${value}" "${dest}"
  else
    local b64="${value}"
    if [[ "${b64}" == data:*\;base64,* ]]; then
      b64="${b64#data:*;base64,}"
    fi
    printf '%s' "${b64}" | base64 --decode > "${dest}"
  fi
  chmod 600 "${dest}"
}

submit_notarize() {
  local submit_file="$1"
  local label="$2"
  echo "[mac-installer] Notarizing ${label}..."
  local notary_json
  notary_json="$(xcrun notarytool submit "${submit_file}" \
    --key "${ASC_P8}" \
    --key-id "${APPLE_API_KEY_ID}" \
    --issuer "${APPLE_API_ISSUER}" \
    --wait \
    --output-format json)"
  local parsed
  parsed="$(python3 -c '
import json, sys
data = json.loads(sys.stdin.read())
print(data.get("status", ""))
print(data.get("id", ""))
' <<< "${notary_json}")"
  local notary_status notary_id
  notary_status="$(printf '%s\n' "${parsed}" | sed -n '1p')"
  notary_id="$(printf '%s\n' "${parsed}" | sed -n '2p')"
  echo "[mac-installer] Notary status for ${label}: ${notary_status:-unknown} (id: ${notary_id:-none})"
  if [[ "${notary_status}" != "Accepted" ]]; then
    echo "Error: Apple notarization failed for ${label} (status: ${notary_status:-unknown})" >&2
    echo "${notary_json}" >&2
    if [[ -n "${notary_id}" ]]; then
      echo "[mac-installer] Fetching Apple notarization log for ${notary_id}..." >&2
      xcrun notarytool log "${notary_id}" \
        --key "${ASC_P8}" \
        --key-id "${APPLE_API_KEY_ID}" \
        --issuer "${APPLE_API_ISSUER}" >&2 || true
    fi
    exit 1
  fi
}

HAS_CSC=0
if [[ -n "${CSC_LINK:-}" && -n "${CSC_KEY_PASSWORD:-}" ]]; then
  HAS_CSC=1
fi

HAS_NOTARY=0
if [[ -n "${APPLE_API_KEY:-}" && -n "${APPLE_API_KEY_ID:-}" && -n "${APPLE_API_ISSUER:-}" ]]; then
  HAS_NOTARY=1
fi

if [[ "${REQUIRE_SIGNING}" -eq 1 ]]; then
  if [[ "${UNSIGNED}" -eq 1 ]]; then
    echo "Error: --require-signing cannot be combined with --unsigned" >&2
    exit 1
  fi
  if [[ "${HAS_CSC}" -ne 1 ]]; then
    echo "Error: Missing CSC_LINK or CSC_KEY_PASSWORD for signed macOS installer build" >&2
    exit 1
  fi
  if [[ "${NO_NOTARIZE}" -ne 1 && "${HAS_NOTARY}" -ne 1 ]]; then
    echo "Error: Missing APPLE_API_KEY, APPLE_API_KEY_ID, or APPLE_API_ISSUER for notarized macOS installer build" >&2
    exit 1
  fi
fi

DO_SIGN=0
if [[ "${UNSIGNED}" -eq 0 && "${HAS_CSC}" -eq 1 ]]; then
  DO_SIGN=1
fi

DO_NOTARIZE=0
if [[ "${DO_SIGN}" -eq 1 && "${NO_NOTARIZE}" -eq 0 && "${HAS_NOTARY}" -eq 1 ]]; then
  DO_NOTARIZE=1
fi

echo "[mac-installer] Version: ${VERSION}"
echo "[mac-installer] Output:  ${OUTPUT_DIR}"
echo "[mac-installer] Signing: $([[ ${DO_SIGN} -eq 1 ]] && echo 'Developer ID' || echo 'ad-hoc (unsigned)')"
echo "[mac-installer] Notary:  $([[ ${DO_NOTARIZE} -eq 1 ]] && echo 'enabled' || echo 'skipped')"

SWIFT_FILES=(
  "${SOURCES_DIR}/Localization.swift"
  "${SOURCES_DIR}/InstallerCore.swift"
  "${SOURCES_DIR}/InstallerUI.swift"
  "${SOURCES_DIR}/main.swift"
)

BIN_ARM64="${WORK_DIR}/InstallRubato-arm64"
BIN_X64="${WORK_DIR}/InstallRubato-x86_64"
BIN_UNIVERSAL="${WORK_DIR}/Install Rubato"

SDK_PATH="$(xcrun --show-sdk-path)"

echo "[mac-installer] Compiling arm64 slice (macOS 13.0+)..."
swiftc \
  -O \
  -whole-module-optimization \
  -sdk "${SDK_PATH}" \
  -target arm64-apple-macosx13.0 \
  -framework AppKit \
  -framework Foundation \
  -framework CryptoKit \
  "${SWIFT_FILES[@]}" \
  -o "${BIN_ARM64}"

echo "[mac-installer] Compiling x86_64 slice (macOS 13.0+)..."
swiftc \
  -O \
  -whole-module-optimization \
  -sdk "${SDK_PATH}" \
  -target x86_64-apple-macosx13.0 \
  -framework AppKit \
  -framework Foundation \
  -framework CryptoKit \
  "${SWIFT_FILES[@]}" \
  -o "${BIN_X64}"

echo "[mac-installer] Creating universal binary..."
lipo -create "${BIN_ARM64}" "${BIN_X64}" -output "${BIN_UNIVERSAL}"
strip -x "${BIN_UNIVERSAL}" || true
chmod 755 "${BIN_UNIVERSAL}"
lipo -info "${BIN_UNIVERSAL}"

mkdir -p "${OUTPUT_DIR}"
APP_PATH="${OUTPUT_DIR}/Install Rubato.app"
DMG_PATH="${OUTPUT_DIR}/Rubato-Installer.dmg"

rm -rf "${APP_PATH}" "${DMG_PATH}"
mkdir -p "${APP_PATH}/Contents/MacOS" "${APP_PATH}/Contents/Resources"

cp "${BIN_UNIVERSAL}" "${APP_PATH}/Contents/MacOS/Install Rubato"
cp "${ICON_PATH}" "${APP_PATH}/Contents/Resources/Rubato.icns"
printf 'APPL????' > "${APP_PATH}/Contents/PkgInfo"

cat > "${APP_PATH}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Install Rubato</string>
  <key>CFBundleExecutable</key>
  <string>Install Rubato</string>
  <key>CFBundleIconFile</key>
  <string>Rubato</string>
  <key>CFBundleIdentifier</key>
  <string>app.rubato.installer</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Install Rubato</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.utilities</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSHumanReadableCopyright</key>
  <string>Copyright © Rubato</string>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

SIGN_IDENTITY=""
ASC_P8=""

if [[ "${DO_SIGN}" -eq 1 ]]; then
  echo "[mac-installer] Importing Developer ID certificate into temporary keychain..."
  while IFS= read -r kc; do
    cleaned="$(printf '%s' "${kc}" | sed -e 's/^[[:space:]]*//' -e 's/^"//' -e 's/"$//')"
    [[ -n "${cleaned}" ]] && ORIG_KEYCHAINS+=("${cleaned}")
  done < <(security list-keychains -d user)

  TEMP_KEYCHAIN="${WORK_DIR}/rubato-installer-signing.keychain-db"
  KC_PASS="$(openssl rand -hex 24)"
  P12_FILE="${WORK_DIR}/csc.p12"

  decode_base64_or_copy "${CSC_LINK}" "${P12_FILE}"

  security create-keychain -p "${KC_PASS}" "${TEMP_KEYCHAIN}"
  security set-keychain-settings -lut 3600 "${TEMP_KEYCHAIN}"
  security unlock-keychain -p "${KC_PASS}" "${TEMP_KEYCHAIN}"
  security import "${P12_FILE}" -k "${TEMP_KEYCHAIN}" -P "${CSC_KEY_PASSWORD}" -T /usr/bin/codesign -T /usr/bin/security -A
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "${KC_PASS}" "${TEMP_KEYCHAIN}"
  security list-keychains -d user -s "${TEMP_KEYCHAIN}" ${ORIG_KEYCHAINS[@]+"${ORIG_KEYCHAINS[@]}"}
  rm -f "${P12_FILE}"

  SIGN_IDENTITY="$(security find-identity -v -p codesigning "${TEMP_KEYCHAIN}" | awk -F'"' '/Developer ID Application:/ { print $2; exit }')"
  if [[ -z "${SIGN_IDENTITY}" ]]; then
    echo "Error: No 'Developer ID Application' signing identity found in CSC_LINK certificate" >&2
    exit 1
  fi
  echo "[mac-installer] Signing Install Rubato.app with: ${SIGN_IDENTITY}"
  codesign --force --deep --options runtime --timestamp --keychain "${TEMP_KEYCHAIN}" --sign "${SIGN_IDENTITY}" "${APP_PATH}"
  codesign --verify --deep --strict --verbose=2 "${APP_PATH}"
else
  echo "[mac-installer] Ad-hoc signing Install Rubato.app for local testing..."
  codesign --force --deep --sign - "${APP_PATH}"
  codesign --verify --deep --strict "${APP_PATH}"
fi

if [[ "${DO_NOTARIZE}" -eq 1 ]]; then
  if [[ -f "${APPLE_API_KEY}" ]]; then
    ASC_P8="${APPLE_API_KEY}"
  else
    ASC_P8="${WORK_DIR}/AuthKey_${APPLE_API_KEY_ID}.p8"
    decode_base64_or_copy "${APPLE_API_KEY}" "${ASC_P8}"
  fi

  APP_ZIP="${WORK_DIR}/Install-Rubato.zip"
  ditto -c -k --keepParent "${APP_PATH}" "${APP_ZIP}"
  submit_notarize "${APP_ZIP}" "Install Rubato.app"
  xcrun stapler staple "${APP_PATH}"
  xcrun stapler validate "${APP_PATH}"
  rm -f "${APP_ZIP}"
fi

if [[ "${SKIP_DMG}" -eq 0 ]]; then
  echo "[mac-installer] Packaging Rubato-Installer.dmg..."
  DMG_HELPER="${SCRIPT_DIR}/dmg/make-dmg.sh"
  if [[ -f "${DMG_HELPER}" ]]; then
    bash "${DMG_HELPER}" "${APP_PATH}" "${ICON_PATH}" "${DMG_PATH}"
  else
    DMG_STAGE="${WORK_DIR}/dmg-stage"
    mkdir -p "${DMG_STAGE}"
    ditto "${APP_PATH}" "${DMG_STAGE}/Install Rubato.app"
    hdiutil create \
      -volname "Install Rubato" \
      -srcfolder "${DMG_STAGE}" \
      -ov \
      -format UDZO \
      -imagekey zlib-level=9 \
      "${DMG_PATH}"
  fi

  if [[ "${DO_SIGN}" -eq 1 ]]; then
    echo "[mac-installer] Signing Rubato-Installer.dmg..."
    codesign --force --timestamp --keychain "${TEMP_KEYCHAIN}" --sign "${SIGN_IDENTITY}" "${DMG_PATH}"
    codesign --verify --verbose=2 "${DMG_PATH}"
  fi

  if [[ "${DO_NOTARIZE}" -eq 1 ]]; then
    submit_notarize "${DMG_PATH}" "Rubato-Installer.dmg"
    xcrun stapler staple "${DMG_PATH}"
    xcrun stapler validate "${DMG_PATH}"
    spctl -a -t open --context context:primary-signature -vv "${DMG_PATH}"
  fi
fi

echo "[mac-installer] Build complete:"
ls -lh "${OUTPUT_DIR}"
du -sh "${APP_PATH}"
if [[ -f "${DMG_PATH}" ]]; then
  ls -lh "${DMG_PATH}"
fi
