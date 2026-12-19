---
name: rubato-onboarding
description: Diagnose and finish Rubato setup after the first provider connects (install or update provider tools, Aside, computer use, Segno, Dream and title checks), connect an External Companion (Meta Muse, GrokBot, or any MCP agent) without opening Settings, or help a user get the Rubato mobile app (Android APK / TestFlight) and pair their phone over Tailscale. Use when setting up Rubato, linking an external companion, or connecting a phone on Windows, macOS, or Linux.
---

# Rubato Headless Onboarding

Start with `rubato_control` action `show`, domain `onboarding`. Inspect the missing items. After the first provider connects, ask **once** whether to set up this computer only, Android too, or iPhone too. Never install Tailscale or issue a pairing code without a phone opt-in. Run the shared setup, not a series of trips through Settings:

```json
{"action":"change","domain":"onboarding","operation":"setup","input":{"phone":"skip"}}
```

Use `android` or `ios` instead of `skip` only for the device the person chose. If a choice is already recorded, omit `phone` to resume without asking again. Inspect `steps` and `job.results` afterward. Handle all possible steps, including verification; interrupt only for sign-in, OS approvals or scanning a QR. Keep manual choices intact. Pass credentials by `{"$env":"NAME"}` or `{"$file":"/private/file"}`, never as literal values.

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

## 2. First provider

Run `<onboard> status --json`. If no provider is ready, ask which to connect. For Claude Code (`anthropic`), Codex (`openai-codex`), or Antigravity (`antigravity-acp`), check `<onboard> provider-status <id> --json` or show `auth` with `{"tool":"<id>"}`. Install, repair or update as needed using `<onboard> install-provider <id> --json` or the `auth` operation `install-provider` with `{"provider":"<id>"}`. This verifies the installed binary. For Antigravity, run `auth` operation `prepare-agy` and complete Google sign-in through the first-run Antigravity ACP dialog. A CLI version alone is not a login.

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
- **OAuth** (Claude, Codex and other providers that list OAuth):
  Run `<onboard> auth login <provider> oauth --json`. It emits newline-delimited JSON events (`auth_url`, `device_code`, `prompt`, `done`). Give the `auth_url` / `device_code` to the user so they can sign in, and answer any `prompt` by writing `{"id":<id>,"value":"..."}` to stdin.
- **Optional thinking effort**:
  ```bash
  <onboard> set-effort medium --json
  <onboard> set-effort high --model anthropic/claude-opus-5-5 --json
  ```

## 3. Run and resume

`<onboard> setup --phone skip --json` runs the same workflow as the agent tool and the Welcome / Getting started action. Use the person's phone choice as above. Follow the returned next actions, then `<onboard> setup --json` to resume. Only repeat a failed part manually if needed:

- `install-aside` installs the default browser and CLI on both macOS and Windows and fills missing browser instructions. Keep an explicit ego (lite) choice; `install-ego` remains available. Do not overwrite custom instructions.
- `setup-computer-use` installs and starts Cua Driver and checks permissions. On macOS the person grants Accessibility and Screen Recording.
- Segno starts on a fresh setup. Respect an existing off switch. Only use `enable-segno` on request.
- `configure-models` fills missing Dream, title/summary and worker roles. `smoke` uses real models on synthetic data; a saved configuration is not proof of a working model.

## 4. Verify completion

`<onboard> verify --json` exits 0 when the required checks pass. `--require models,browser,computerUse,segno,auxiliary` checks only the computer. Phone readiness means the private pairing flow is available, **not** that a phone has scanned the QR.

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
