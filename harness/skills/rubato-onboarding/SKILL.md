---
name: rubato-onboarding
description: Complete Rubato's 5-step onboarding (models/auth, browser agent, computer use, memory search, Segno companion) headlessly via CLI without touching the GUI. Use when setting up Rubato from another agent harness (Claude Code, Codex, Antigravity, Cursor, OpenCode) on Windows, macOS, or Linux.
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
Four prerequisites: Redis, Python venv, JDK 17, and `OPENAI_API_KEY`.
```bash
<onboard> setup-memory-redis --json        # Docker container on Windows, launchd on macOS
<onboard> setup-memory-venv --json         # Creates ~/.rubato/msearch/.venv from requirements.lock
<onboard> set-memory-key --key-env OPENAI_API_KEY --json
```
- If `steps.memory.java` is `false`, install JDK 17:
  - Windows: `winget install EclipseAdoptium.Temurin.17.JDK`
  - macOS: `brew install openjdk@17`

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
