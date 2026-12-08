#!/bin/bash
# Windows (Git Bash): puts Rubato in the Start menu, the counterpart of install-macos-app.sh.
# The shortcut runs wscript on ~/.rubato/Rubato.vbs, which starts start-gui.sh from the home
# folder without a console window. The launcher holds only the repository's start-gui.sh, so
# that file stays the one launch path, as on macOS. Prints the shortcut's path; exits 1 elsewhere.
set -euo pipefail
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) exit 1 ;; esac
HERE="$(cd "$(dirname "$0")" && pwd)"
launcher="$HOME/.rubato/Rubato.vbs"
bash_exe="$(cygpath -w "$(command -v bash)")"
mkdir -p "$HOME/.rubato"
printf '%s\r\n' \
  "' Rubato: starts the desktop without a console window (written by install-windows-launcher.sh)." \
  'Set sh = CreateObject("WScript.Shell")' \
  'sh.CurrentDirectory = sh.ExpandEnvironmentStrings("%USERPROFILE%")' \
  "sh.Run \"\"\"$bash_exe\"\" -l \"\"$(cygpath -m "$HERE/start-gui.sh")\"\"\", 0, False" \
  > "$launcher"
# Some installs start the app from a hand-made ~/.rubato/Launch-Rubato.vbs. One baked in a path an
# update replaced and then failed with "file not found"; when it is there, it becomes this launcher.
legacy="$HOME/.rubato/Launch-Rubato.vbs"
[ ! -f "$legacy" ] || cp "$launcher" "$legacy"
shortcut="$(cygpath -u "$APPDATA")/Microsoft/Windows/Start Menu/Programs/Rubato.lnk"
powershell.exe -NoProfile -Command "\$s = (New-Object -ComObject WScript.Shell).CreateShortcut('$(cygpath -w "$shortcut")')
\$s.TargetPath = \"\$env:WINDIR\\System32\\wscript.exe\"
\$s.Arguments = '\"$(cygpath -w "$launcher")\"'
\$s.WorkingDirectory = \$env:USERPROFILE
\$s.IconLocation = '$(cygpath -w "$HERE/assets/Rubato.ico")'
\$s.Description = 'Rubato'
\$s.Save()" >/dev/null
[ -f "$shortcut" ] || exit 1
printf '%s\n' "$(cygpath -w "$shortcut")"
