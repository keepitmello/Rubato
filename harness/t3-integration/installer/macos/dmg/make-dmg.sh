#!/usr/bin/env bash
# Builds Rubato-Installer.dmg with a laid-out Finder window (dmg-settings.py) without driving Finder,
# so it also works on headless CI. Signing and notarization stay with the caller.
#   make-dmg.sh <path/to/Install Rubato.app> <path/to/Rubato.icns> <out.dmg>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$1" ICON="$2" OUT="$3"
VENV="${RUBATO_DMGBUILD_VENV:-${TMPDIR:-/tmp}/rubato-dmgbuild-venv}"
if [[ ! -x "${VENV}/bin/dmgbuild" ]]; then
  python3 -m venv "${VENV}"
  "${VENV}/bin/pip" install --quiet --disable-pip-version-check 'dmgbuild==1.6.5'
fi
rm -f "${OUT}"
"${VENV}/bin/dmgbuild" -s "${HERE}/dmg-settings.py" -D app="${APP}" -D icon="${ICON}" "Install Rubato" "${OUT}"
