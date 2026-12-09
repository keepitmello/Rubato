# Rubato-Installer.exe (Windows online installer)

A small native Win32 program (about 0.3 MB, no runtime to install) that always installs the latest
Rubato for Windows x64:

1. Reads `https://github.com/keepitmello/Rubato/releases/latest/download/latest.yml` through WinHTTP
   (system proxy and certificates), following redirects itself.
2. Downloads the installer named in `path:` from the same tagged release the feed redirected to,
   into `%TEMP%\RubatoInstaller-<pid>\`, with progress and cancel.
3. Checks the file's SHA-512 against `latest.yml`; a mismatch deletes it.
4. Runs it as `Rubato-x.y.z-x64.exe /S --force-run`: the one-click NSIS installer installs silently
   for the current user and then starts Rubato itself, so this program never starts Rubato.
   If Rubato is open, it asks first, because the silent install closes it.

The window follows `rubato/DESIGN.md` and matches the macOS installer: icon and name, one status
line, a thin accent bar, Ocean theme colours in light or dark (from the Windows app setting), and
Korean or English from the Windows display language.

It is a 32-bit exe on purpose, so that on 32-bit Windows it can say Rubato needs 64-bit Windows.
Windows 11 on ARM64 runs it and Rubato through x64 emulation.

## Layout

- `src/core/`: feed parsing, URL resolution, file-name safety, SHA-512 comparison, progress text
  and the Korean/English strings. Plain C++17, no Windows headers.
- `src/win/`: WinHTTP client (`net.cpp`) and the window, download, verification and install flow
  (`main.cpp`).
- `res/`: icon, version info and manifest (per-monitor DPI, UTF-8, Common Controls 6, `asInvoker`).
- `tests/core_tests.cpp`: unit tests for `src/core/`.

## Build and test

On Windows (Visual Studio 2022 or Build Tools with the C++ workload):

```powershell
pwsh -File harness/t3-integration/installer/windows/build.ps1 -OutDir dist
```

It builds and runs the core tests, builds the exe, checks it imports only Windows system DLLs and
stays under 1 MB, signs it when signing secrets are set (same variables as `desktop-release.yml`),
runs `Rubato-Installer.exe --self-test` against the live GitHub release (`-SkipSelfTest` to skip),
and writes `dist/Rubato-Installer.exe`. Add `-PreviewDir <dir>` to also save a PNG of each window
state; one state by hand:

```powershell
Rubato-Installer.exe --preview downloading --lang ko --theme dark --screenshot shot.png
```

On macOS or Linux, the core tests plus a live feed check:

```bash
harness/t3-integration/installer/windows/tests/run-core-tests.sh            # --offline skips the network part
```
