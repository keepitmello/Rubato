# Phase 4 Legacy Script & CLI Cleanup Manifest

> **Status:** Deferred until Phase 3 real-device verification (macOS + Windows + Android APK auto-update) passes.
> **Do NOT delete any files listed here before Phase 3 sign-off.**

## 1. Legacy Custom GUI Updater & Restart Plumbing (Remove)

Replaced by packaged `electron-builder` bundles + `electron-updater` driven by Rubato's own release updater (`RubatoReleaseUpdater.ts` + `RubatoReleaseUpdates.ts`; T3's `DesktopUpdates.ts` stays off in packaged builds) and bundled engine lifecycle (`RubatoEngineLifecycle.ts`).

- `harness/t3-integration/gui-update.mjs`
- `harness/t3-integration/gui-update.sh`
- `harness/t3-integration/overlay/apps/desktop/src/updates/RubatoUpdates.ts`
- `harness/t3-integration/overlay/apps/web/src/components/desktop/RubatoUpdateDialog.tsx`
- `harness/t3-integration/restart-gui.sh`
- `harness/t3-integration/detach-gui.mjs`
- `harness/t3-integration/staged-build-edits.mjs`
- `harness/t3-integration/test/gui-update-launchd.test.mjs` (and any tests exclusively testing legacy `gui-update.mjs`)

## 2. Legacy Local Source-Build GUI Installers & Ad-Hoc Signing (Remove)

Replaced by signed GitHub Release installers (`.dmg` on macOS, NSIS `.exe` on Windows).

- `harness/t3-integration/install-gui.sh`
- `harness/t3-integration/install-macos-app.sh`
- `harness/t3-integration/install-windows-launcher.sh`
- `harness/t3-integration/mac-signing.sh`
- `harness/t3-integration/start-gui.sh` (replaced by `dev-gui.sh` for local source development)

## 3. Legacy User-Facing CLI Install / Update Wrappers (Remove or Archive)

End-users run the packaged GUI only; local developers run scripts directly from the repo.

- `harness/scripts/rubato-update.sh` (if present) / CLI `rubato update` and `rubato restart` shell alias plumbing in `install.sh`
- Shell alias injection (`rubato` / `rubato-gui`) in `install.sh` and `harness/scripts/`
- Legacy `launchd` plist templates (`com.keepitmello.rubato.engine`, `com.keepitmello.rubato.gui-update`) once first-launch migration in `runtime-owner` has shipped

## 4. Retained for Development, Mobile & Testing (Keep)

- `harness/t3-integration/dev-gui.sh` — local source-tree developer launcher
- `harness/t3-integration/with-test-tree.sh` — disposable T3 worktree test runner
- `harness/t3-integration/isolated-home.sh` — isolated home helper for tests
- `harness/t3-integration/packaging/*` — staging, `electron-builder` config, release builder, verifier
- `harness/t3-integration/mobile/*` — Android APK & iOS TestFlight build pipelines
- `harness/t3-integration/apply.mjs` & `*-edits.mjs` & `overlay/` — T3 overlay system

## 5. Documentation & Memory Updates (Phase 4)

- Update `README.md` installation section to point end-users to GitHub Releases (`.dmg` / `.exe`) and developers to `dev-gui.sh`.
- Update Rubato memory (`decisions/gui-update.md`) and close `intent/mac-gui-update` as superseded by `rubato-desktop-releases`.
