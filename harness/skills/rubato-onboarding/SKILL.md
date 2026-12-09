---
name: rubato-onboarding
description: Complete Rubato's 5-step onboarding (models/auth, browser agent, computer use, memory search, Segno companion) via CLI, or help a user get the Rubato mobile app (Android APK / TestFlight) and pair their phone over Tailscale. Use when setting up Rubato or connecting a phone on Windows, macOS, or Linux.
---

# Rubato Headless Onboarding

Complete all 5 Rubato onboarding steps through the cross-platform `rubato-onboard` CLI — no GUI clicks required.

## 1. Locate the CLI

Pick the first command that exists on this machine:

- **Windows (packaged Rubato app, no global Node needed)**:
  `%USERPROFILE%\.rubato\bin\rubato-onboard.cmd`
  (Fallback if Rubato has never launched once yet:
  `set ELECTRON_RUN_AS_NODE=1 && "%LOCALAPPDATA%\Programs\Rubato\Rubato.exe" "%LOCALAPPDATA%\Programs\Rubato\resources\rubato\harness\scripts\rubato-onboard.mjs"`)
- **macOS / Linux (packaged Rubato app)**:
  `~/.rubato/bin/rubato-onboard`
  (Fallback: `ELECTRON_RUN_AS_NODE=1 /Applications/Rubato.app/Contents/MacOS/Rubato /Applications/Rubato.app/Contents/Resources/rubato/harness/scripts/rubato-onboard.mjs`)
- **Source checkout**:
  `rubato onboard` or `node <repo>/harness/scripts/rubato-onboard.mjs`

All commands below use `<onboard>` as shorthand for whichever command you found.

## 2. Inspect Current Status First

```bash
<onboard> status --json
```

The JSON output reports `platform`, `completedCount`, `totalCount`, `allDone`, `steps` (`models`, `browser`, `computerUse`, `memory`, `segno`), `missing`, `nextActions`, and `paths`. Skip steps whose `done` is already `true`.

## 3. Complete Each Missing Step Headlessly

### Step 1: Models & Provider Auth (`models`)
- Check providers: `<onboard> auth status --json`
- **API key** (prefer env var or stdin so secrets stay out of command history):
  ```bash
  <onboard> auth set-key <provider> --key-env <ENV_VAR> --json
  # or pipe via stdin:
  printf '%s' "$API_KEY" | <onboard> auth set-key <provider> --key-stdin --json
  ```
- **Claude setup-token** (`sk-ant-oat…`):
  ```bash
  <onboard> auth set-setup-token --token-env CLAUDE_SETUP_TOKEN --json
  ```
- **OAuth** (Claude, Codex, Gemini, Antigravity, etc.):
  Run `<onboard> auth login <provider> oauth --json`. It emits newline-delimited JSON events (`auth_url`, `device_code`, `prompt`, `done`). Give the `auth_url` / `device_code` to the user so they can sign in, and answer any `prompt` by writing `{"id":<id>,"value":"..."}` to stdin.
- **Optional thinking effort**:
  ```bash
  <onboard> set-effort medium --json
  <onboard> set-effort high --model anthropic/claude-opus-5-5 --json
  ```

### Step 2: Browser Agent (`browser`)
- Both `aside` (Aside, default) and `ego` (ego lite) are supported on macOS and Windows:
  ```bash
  <onboard> set-browser --backend ego --json     # or --backend aside
  <onboard> install-ego --download-only --json
  ```
  On Windows for `ego`, run the downloaded `egoliteSetup.exe` silently or launch it for the user, then verify `ego-browser` is on PATH. For `aside`, install Aside for Windows and verify `aside.exe` is in `%LOCALAPPDATA%\Aside\CLI\current` or on PATH, then apply the bundled soul guide:
  ```bash
  <onboard> apply-browser-soul --target auto --json
  ```

### Step 3: Computer Use (`computerUse`)
- Verify `cua-driver status`.
- **Windows**: install `cua-driver.exe` into `%LOCALAPPDATA%\cua-driver\cua-driver.exe` (or on PATH) and start its daemon.
- **macOS**: install `CuaDriver.app` in `/Applications` (or `cua-driver` in `~/.local/bin`), start it, and verify `cua-driver permissions status --json` shows both Accessibility and Screen Recording granted (the OS permission toggle is the one step that requires the user's approval).

### Step 4: Memory Search (`memory`)
Memory search works **out of the box** with zero external installs — embedded Node SQLite (FTS5 + vector hybrid search) keeps all memory files and indexes strictly local, and Rubato's built-in AI gateway handles embeddings and short Korean-to-English query translation without Docker, Redis, JDK 17, Python venv, or a personal `OPENAI_API_KEY`.
- Optional: if the user prefers to use their own `OPENAI_API_KEY` directly (or explicitly disabled `RUBATO_AI_GATEWAY_URL`):
  ```bash
  <onboard> set-memory-key --key-env OPENAI_API_KEY --json
  ```

### Step 5: Segno Companion (`segno`)
```bash
<onboard> enable-segno --json
```

## 4. Verify Completion

```bash
<onboard> verify --json
```

Exits `0` when all 5 steps pass (`1` with remaining items otherwise). To verify a subset (for example when the user wants to skip `computerUse` or `memory`):

```bash
<onboard> verify --require models,browser,segno --json
```

## 5. Mobile App & Phone Pairing (Android APK + Tailscale)

When a user asks for the Rubato mobile app or help pairing their phone:

- **Never direct users to T3 Connect, Clerk login, or the upstream T3 Code App Store / Google Play apps.** Rubato does not use T3 Connect; it uses Rubato's own mobile app paired over Tailscale HTTPS.
- **Android APK (ready now)**:
  - Direct download link: `https://github.com/keepitmello/Rubato/releases/latest/download/Rubato.apk`
  - In the desktop app, the QR code for `Rubato.apk` is in **Settings → About** and at the top of **Settings → Connections & Devices**.
- **iPhone (TestFlight)**:
  - Public TestFlight invite link is not live yet. Tell the user Android APK works now and iOS TestFlight public link is coming soon — never suggest installing T3 Code from the App Store.
- **Tailscale is mandatory** (so the phone keeps reaching the desktop away from home; do not set up a Wi-Fi-only pairing):
  1. Install Tailscale on this desktop (`https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg` on macOS, `https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe` on Windows, or via the one-click button in **Settings → Connections & Devices**) and sign in.
  2. Install Tailscale on the Android phone (`https://play.google.com/store/apps/details?id=com.tailscale.ipn`) and sign in with the **same account**.
  3. If MagicDNS / HTTPS Certificates are not enabled on the user's tailnet yet, enable them once at `https://login.tailscale.com/admin/dns`.
  4. Open **Settings → Connections & Devices** in Rubato desktop: once step 2 shows Tailscale HTTPS ready, click **Create pairing QR** and scan it inside the Rubato Android app (**Add environment → Scan QR code**).
