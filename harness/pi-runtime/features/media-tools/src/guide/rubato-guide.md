# Rubato Guide (Canonical Feature, Settings & Troubleshooting Reference)

Rubato is a multi-model agent app that combines the user's own model subscriptions (Claude, Codex/OpenAI, Gemini, xAI, DeepSeek, etc.) into one workspace with persistent memory, a companion (Segno), browser automation, computer use, voice dictation, and mobile pairing.

---

## 1. Settings Map (Exact UI Paths)

### App
- **Getting started (Onboarding)** — `Settings › Getting started` (`/settings/onboarding`)
  - 5-item non-blocking checklist: (1) Models, (2) Browser agent, (3) Computer use & permissions, (4) Memory search, (5) Segno.
  - While fewer than 5/5 are complete, the left-rail Settings icon pulses/highlights and opening Settings lands here.
  - Any incomplete or failed card has a **"Fix with AI" ("에이전트로 해결")** button with a helper-model dropdown to open a pre-filled troubleshooting thread.
- **General** — `Settings › General` (`/settings/general`)
  - **About & Updates**: current Rubato version, check for updates, restart engine/app, Android APK download for paired phones.
  - **Sidebar**: Recent thread count limit, Sidebar section order, Show/hide companion-created threads, Project grouping.
  - **Behavior & Notifications**: Notification sound picker (macOS system/custom sounds), Companion-created thread notifications toggle.
  - **Browser agent**: Choose between `Aside` (macOS only) and `ego (lite)` (macOS + Windows default; `Aside` is dimmed/disabled on Windows), plus ego worker model dropdown (default `xai/grok-4.7`) and reasoning effort (`minimal` / `low` / `medium` / `high`, default `low`). Applies immediately to the next task without restarting.
  - **macOS Permissions link**: opens `Settings › macOS Permissions` (`/settings/permissions`).
- **Appearance** — `Settings › Appearance` (`/settings/appearance`)
  - Color scheme (Light/Dark/System), Themes, Sidebar material (vibrancy/transparency), Chat width, Thread details, Effort display, Render math, Panel animations, Typography.
- **Keybindings** — `Settings › Keybindings` (`/settings/keybindings`)
  - Customize keyboard shortcuts. Defaults: `Cmd/Ctrl+,` (Settings), `Cmd/Ctrl+G` (Projects picker), `Cmd/Ctrl+K` (Command palette).
- **Voice** — `Settings › Voice` (`/settings/voice`)
  - macOS live composer dictation: OpenAI transcription API key, transcription model (`gpt-transcribe`), dictation languages, and iPhone Shortcut token. Stored in `~/.rubato/voice.json`.

### Work
- **Companion (Segno)** — `Settings › Companion` (`/settings/companion`)
  - Enable/disable Segno (Chief of Staff companion), custom icon/picture, voice calls, cross-project notifications, and companion model settings.
- **Providers (Auth & Accounts)** — `Settings › Providers` (`/settings/providers`)
  - OAuth login/logout for Claude, Codex (OpenAI), Gemini (Antigravity/Vertex), xAI, DeepSeek, etc.
- **Models (Unified Role Models)** — `Settings › Models` (`/settings/models`)
  - Central hub for all role-based model assignments: default thinking effort, **Browser agent worker (`ego lite`)** model & reasoning effort, **Rubato Guide** model (`~/.rubato/guide.json`), **Titles & summaries** ladder & language, **Memory Dream** ladder, plus quick links to Companions, Default thread model, and Voice transcription.
- **Chat** — `Settings › Chat` (`/settings/chat`)
  - Composer behavior, send shortcut, auto-scroll, and chat display preferences.
- **Diffs & Pull requests** — `Settings › Diffs & pull requests` (`/settings/diffs`)
  - Diff colors, split/unified view, and PR integration preferences.
- **Threads** — `Settings › Threads` (`/settings/threads`)
  - Default model & fallback model, project defaults/overrides, tool permissions, and **Titles and summaries** (model ladder + **Language** setting: Auto / 한국어 / English / 日本語 — fixes thread titles appearing in the wrong language).
- **Projects** — `Settings › Projects` (`/settings/projects`)
  - Project list order, home project filter, project overview, and per-project settings.
- **Source control & issues** — `Settings › Source control & issues` (`/settings/source-control`)
  - Git client integration and PR/issue linking.
- **Worktrees** — `Settings › Worktrees` (`/settings/worktrees`)
  - Worktree location, automatic cleanup, and keeping worktrees with local changes.

### Tools
- **Browser / Devices / SnapShots** — `Settings › Browser`, `Devices`, `SnapShots`
  - Built-in preview browser settings, connected devices, and snapshot options.
- **Environments (Connections)** — `Settings › Environments` (`/settings/connections`)
  - Linked remote environments (e.g., VPS or another Mac/PC).
- **Phone (Mobile Pairing)** — `Settings › Phone` (`/settings/phone`)
  - Pair iOS/Android Rubato companion app over Tailscale so you can chat and monitor runs from anywhere.
- **Sharing & access / Secrets** — `Settings › Sharing & access`, `Secrets`
  - Environment access scopes and secret management.

### More (Bottom Group) & Rail Pages
- **Labs** — `Settings › Labs` (`/settings/labs`)
  - **Context ring & Auto-compact**: Auto-compact nudge threshold, pre-expiry auto-compact minimum context, and cache warming controls.
- **Maintenance** — `Settings › Maintenance` (`/settings/maintenance`)
  - Artifacts and logs cleanup (`Delete now`).
- **About / Archive** — `Settings › About`, `Settings › Archive`
  - App info, open-source licenses, archived threads.
- **Rail pages** (left rail icons):
  - **Scheduled tasks** (`/scheduled`): create/manage recurring or one-shot background agent runs (runs inside the resident engine even when the window is closed).
  - **Memory** (`/memory`): browse project/user memory stores, search memory, inspect and run **Dream** (background memory consolidation), edit `soul.md`.
  - **Pull requests** (`/pull-requests`): tracked PRs across projects.
  - **Usage** (`/usage`) & **Stats** (`/stats`): provider quota/usage limits, speed index, and session stats.

---

## 2. Everyday "I Want to Change This" Quick Answers

- **Thread titles are in English (want Korean/Japanese/etc.)**: `Settings › Threads › Titles and summaries` → change **Language** (stored in `~/.rubato/rubato.jsonc`).
- **Sidebar is too cluttered / hide Segno-created threads**: `Settings › General › Sidebar` → adjust **Recent** limit, **Sidebar section order**, or turn off **Show companion-created threads**.
- **Notification sound is loud or annoying**: `Settings › General › Behavior` → change or mute **Notification sound**, or turn off **Companion-created thread notifications**.
- **Tired of changing reasoning effort every thread**: `Settings › Providers` → set per-model default effort.
- **Auto-compaction triggers too early or too late**: `Settings › Labs` → adjust **Auto-compact nudge threshold** and **Pre-expiry auto-compact**; per-session toggle is also in the context ring menu.
- **Undo a bad turn or try a different branch**: use **Step Rewind** on a message to roll back conversation/files, or **Thread Fork** to branch into a new thread from that point.
- **Switch browser backend (Aside ↔ ego lite) or change ego worker model**: `Settings › General › Browser agent` (or edit `~/.rubato/browser-agent.json`).
- **Chat column is too narrow/wide, or want to change theme/vibrancy**: `Settings › Appearance` → **Chat width**, **Themes**, **Sidebar material**.

---

## 3. Core Capabilities & Tools

- **Multi-model Teams & Subagents**: `Agent` (single child), `team_create` (multi-agent team with owners + independent verifier). Guided by `agent-taskforce`, `dispatching`, and `model-guide` skills.
- **Browser Agent (`browser_agent`)**: delegates web research and signed-in site work to `Aside` (macOS) or `ego (lite)` (macOS + Windows lightweight worker with zero thread-list clutter).
- **Deep Research (`deep_research`)**: submits deep analysis/synthesis to ChatGPT Pro via `outpost`.
- **Gemini Task (`gemini_task`)**: macOS-only async delegation to Gemini.app Task mode via `gemini-task-bridge`.
- **Computer Use**: native OS GUI control via **Cua Driver** (`macos-computer-use` skill on macOS via `/Applications/CuaDriver.app`; `cua-driver` on Windows).
- **Memory Search (`msearch`)**: hybrid BM25 + vector search over `~/.rubato/memory`.
- **Image Creation & Editing**: `image_create` and `image_edit` (discovered via `tool_search`).
- **Persistent Code Kernel (`eval`)**: stateful Python/JS execution with `tool.<name>()` and `parallel()`.

---

## 4. Config Files & CLI Commands

### Config Files (Never print raw API keys or OAuth tokens)
- `~/.rubato/rubato.jsonc` — dream models, title models, language, core preferences
- `~/.rubato/browser-agent.json` — browser backend (`aside` | `ego`), `egoModel`, `egoThinking`
- `~/.rubato/guide.json` — Rubato Guide model (`{ "model": "provider/model" | null }`, `null` = auto-pick connected fast model)
- `~/.rubato/voice.json` — voice dictation key, model, languages, Shortcut token
- `~/.rubato/msearch/.env` — `OPENAI_API_KEY` for memory search embeddings
- `~/.rubato-pi/agent/auth.json` — provider OAuth credentials (check presence only; never print tokens)

### CLI Commands
- `rubato` — interactive CLI
- `rubato update` / `rubato restart` — update or restart the resident engine
- `rubato dispatch <name> < brief.md` — non-interactive worker dispatch
- `msearch "<query>"` / `msearch --doctor` — search memory or diagnose memory search dependencies
- `ego-browser nodejs` — local browser automation CLI for ego (lite)

---

## 5. Common Troubleshooting

- **Memory search returns 0 results or fails**: Run `msearch --doctor`. Check 4 items: (1) Redis 8.4.0 + Search 8.4.2 on port 6380 (macOS: `harness/msearch/redis-service.sh --apply`; Windows/Linux: Docker container `rubato-msearch-redis` — make sure Docker Desktop is running), (2) Python 3.13.2 venv (`uv`), (3) JDK 17 (`brew install openjdk@17` / `winget install Microsoft.OpenJDK.17`), (4) `OPENAI_API_KEY` in `~/.rubato/msearch/.env`.
- **`browser_agent` fails on Windows or with ego (lite)**: Make sure `ego (lite)` is installed and its first-run onboarding is finished so `ego-browser` is on PATH. Verify with `ego-browser nodejs -e "console.log('ready')"`. On Windows, `Aside` is unsupported; use `ego (lite)`.
- **Cua Driver (Computer use) says daemon not running or socket stuck (macOS)**: Check `Settings › macOS Permissions` to grant Screen Recording + Accessibility + Automation, or restart `/Applications/CuaDriver.app`.
- **Provider login expired / model unavailable**: Re-authenticate in `Settings › Providers`.
- **App behaves stale after an update**: Restart via `Settings › General › About` or `rubato restart`.
---

## 6. Direct Configuration & Headless Operations (No Settings UI Needed)

Agents can perform any Rubato configuration directly via config files, CLI commands, or the local T3/Rubato HTTP service without modifying Rubato's source code:

### Companions (Segno & Additional Companions)
- **Registry of all companions**: `~/.rubato/companions.json` (managed by `harness/companion/registry.mjs` and `harness/companion/manage.mjs`).
  - Default built-in companion id: `segno` (home: `~/.rubato/companion/`).
  - **Add a new companion**: call `createCompanion` in `harness/companion/manage.mjs` or `POST /rubato/companion/create` (creates its home directory and registers it in `~/.rubato/companions.json`).
- **Per-companion settings** (`~/.rubato/companion/settings.json` or `<companionHome>/settings.json`):
  - Toggle companion on/off (`enabled`), heartbeat interval/enablement, model selection (`{ instanceId, model }`), voice call enablement (`call.enabled` in registry).
  - HTTP actions via `/rubato/companion/*` (`src/companion/service.mjs`): `status`, `companions`, `create`, `save-settings`, `active-model`, `set-avatar`, `set-icon`, `telegram-settings`, `telegram-pair`, `telegram-unpair`, `telegram-set-token`, `proposals`, `apply-proposal`, `decline-proposal`.
- **Change companion profile picture / icon**:
  - Avatar & icon files live in the companion home (`avatarFile` / `pictureFile(env, 'icon')`) and can be updated via `/rubato/companion/set-avatar` and `/rubato/companion/set-icon` (or replacing the companion's avatar/icon image file directly).
- **Companion heartbeat / rhythm**:
  - Controlled by companion settings (`heartbeat` / `enabled`) and `harness/companion/home.mjs` + `harness/companion/inbox.mjs`.

### Memory, Dream, Soul & Titles
- **Main config**: `~/.rubato/rubato.jsonc`
  - `memory.dream.models` — ordered model ladder for background memory consolidation
  - `memory.dream.stores.<name>.enabled` — enable/disable Dream per store
  - `titles.models` — model ladder for session titles/summaries
  - `language` — language for titles/summaries (`"ko"`, `"en"`, `"ja"`, or unset for Auto)
- **Explicit personality**: `~/.rubato/memory/self/repo/soul.md` (git-tracked; commit after edits).
- **CLI**: `rubato dream --json`, `rubato dream <store> --json`, `msearch "<query>"`, `msearch --doctor`.

### Models, Default Effort & Auto-Compact
- **Pi agent settings**: `~/.rubato-pi/agent/settings.json`
  - Stores per-model default reasoning effort and global auto-compact thresholds.
- **Provider credentials**: `~/.rubato-pi/agent/auth.json` (OAuth logins; never print raw tokens).

### Browser Agent
- **Config**: `~/.rubato/browser-agent.json`
  - `{ "backend": "aside" | "ego", "egoModel": "xai/grok-4.7", "egoThinking": "low" }`
  - Windows always forces `backend: "ego"`.

### Scheduled Tasks
- **Store & CLI**: `@rubato/schedule-core` / `rubato schedule ...` (`harness/t3-integration/src/schedule/service.mjs`, `harness/scheduler/`).
- Supports creating, listing, pausing/resuming, running now, and deleting recurring or one-shot jobs.

### Voice Dictation & Notification Sounds
- **Voice**: `~/.rubato/voice.json` (`model`, `apiKey`, `languages`, `shortcutToken`).
- **Sounds**: `harness/t3-integration/src/sounds/service.mjs` (`/rubato/sounds/*`).

### Onboarding & Diagnostics
- **Onboarding service**: `/rubato/onboarding/*` (`status`, `install-ego`, `save-memory-key`, `setup-msearch-redis`, `enable-segno`).
