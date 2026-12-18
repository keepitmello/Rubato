---
name: rubato-onboarding
description: Complete Rubato's 4-step onboarding (models/auth, browser agent, computer use, Segno companion) via CLI, connect an External Companion (Meta Muse, GrokBot, or any MCP agent) without opening Settings, or help a user get the Rubato mobile app (Android APK / TestFlight) and pair their phone over Tailscale. Use when setting up Rubato, linking an external companion, or connecting a phone on Windows, macOS, or Linux.
---

# Rubato Headless Onboarding

Start with `rubato_control` action `doctor` (CLI: `rubato-control doctor`). Use `show` on the suggested domain for live values and choices, `change` for the operation, then verify. For credentials use `{"$env":"NAME"}` or `{"$file":"/private/file"}`, not literal values. The cross-platform `rubato-onboard` CLI below also handles the four onboarding steps. Memory search is not a separate step.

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

The JSON output reports `platform`, `completedCount`, `totalCount`, `allDone`, `steps` (`models`, `browser`, `computerUse`, `segno`), `missing`, `nextActions`, and `paths`. Skip steps whose `done` is already `true`.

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

### Step 4: Segno Companion (`segno`)
```bash
<onboard> enable-segno --json
```

## 4. Verify Completion

```bash
<onboard> verify --json
```

Exits `0` when all 4 steps pass (`1` with remaining items otherwise). To verify a subset (for example when the user wants to skip `computerUse`):

```bash
<onboard> verify --require models,browser,segno --json
```

## 5. Mobile App & Phone Pairing (Android APK / TestFlight + Tailscale)

When a user asks for the Rubato mobile app or help pairing their phone:

- **Never direct users to T3 Connect, Clerk login, or the upstream T3 Code App Store / Google Play apps.** Rubato does not use T3 Connect; it uses Rubato's own mobile app paired over Tailscale HTTPS.
- Run `rubato-control show phone`. Give Android users `values.apk.downloadUrl`. For iPhone, use `values.testflightUrl` only if present; otherwise this installation has no public invitation to share.
- **Tailscale is mandatory** (so the phone keeps reaching the desktop away from home; do not set up a Wi-Fi-only pairing):
  1. Run `rubato-control show tailscale`. Use `rubato-control change tailscale install` or `rubato-control change tailscale open` as needed. The user signs in.
  2. Install Tailscale on the phone and sign in to the same tailnet.
  3. If MagicDNS / HTTPS Certificates are not enabled on the user's tailnet yet, enable them once at `https://login.tailscale.com/admin/dns`.
  4. Once `show phone` reports ready, run `rubato-control change phone pair`. Present the private `result.qrFile` image directly to the owner for scanning inside Rubato (**Add environment → Scan QR code**). Do not transcribe the link, log the QR payload or reuse an expired grant.

## 6. External Companion Setup (Meta Muse / Generic MCP)

For Meta Muse, GrokBot, OpenClaw or another external MCP companion, prefer `rubato_control` with domain `external-companions`. Use `create` with `title` and a listed `preset`, then `show` with `id` for the setup URLs and prompt. Credentials are saved in a private file. The compatible `<onboard> external-companion` flow below prints single-use credentials on creation or rotation; redirect that output into a private file, not chat or logs.

1. **Check Tailscale HTTPS Serve readiness & existing entries:**
   ```bash
   <onboard> external-companion status --json
   ```
   - If `environmentId` is missing, ask the user to launch Rubato desktop once first.
   - If `ready` is `false`, finish Tailscale setup (Section 5: Tailscale running, MagicDNS + HTTPS Certificates enabled, and Tailscale Serve routing `/` on the HTTPS port to Rubato's local server).
2. **Create the external companion (takes effect live without restart):**
   ```bash
   <onboard> external-companion add --name "Meta Muse" --preset muse --json
   # or for other MCP agents:
   <onboard> external-companion add --name "GrokBot" --preset generic --json
   ```
   This returns `id`, `mcpUrl`, `signalUrl`, a **secret-free `prompt`**, and one-time `tokens` (`mcpToken`, `signalToken`).
   - Other management commands: `setup <id>`, `rotate <id>`, `disable <id>`, `remove <id>`.
3. **Connect the external companion safely (NEVER paste tokens into chat):**
   - **If the companion is Meta Muse and the user is signed into `https://muse.ai/` in their configured browser (`browser_agent`):** you can complete the connection directly — send the secret-free `prompt` to Muse, then enter `mcpToken` and `signalToken` **only** into Muse's native secure Custom Connector API-key modals (`Rubato` MCP and `Rubato Signal`), never into plain chat, and run a quick smoke check (`list_workspaces`, `list_leads`, `search_memory`, `create_lead`, automatic completion alert).
   - **Otherwise:** give the user the copyable secret-free `prompt` and tell them to paste `mcpToken` (`Authorization: Bearer`) and `signalToken` (`X-Rubato-Signal-Token`) directly into their client's secure credential fields (never in chat messages or URLs).
