# Rubato Guide (Canonical Feature, Settings & Troubleshooting Reference)

Rubato is a multi-model agent app that combines the user's own model subscriptions (Claude, Codex/OpenAI, Gemini, xAI, DeepSeek, etc.) into one workspace with persistent memory, a companion (Segno), browser automation, computer use, voice dictation, and mobile pairing.

---

## 1. Settings Map (Exact UI Paths — 4-Group Layout)

### Top
- **Getting started (Onboarding)** — `Settings › Getting started` (`/settings/onboarding`)
  - 5-item non-blocking checklist: (1) Models, (2) Browser agent, (3) Computer use & permissions, (4) Memory search, (5) Segno.
  - While fewer than 5/5 are complete, the left-rail Settings icon pulses/highlights and opening Settings lands here.
  - Any incomplete or failed card has a **"Fix with AI" ("에이전트로 해결")** button with a helper-model dropdown to open a pre-filled troubleshooting thread.

### AI
- **Providers (Auth & Accounts)** — `Settings › Providers` (`/settings/providers`)
  - OAuth login/logout for Claude, Codex (OpenAI), Gemini (Antigravity/Vertex), xAI, DeepSeek, etc.
- **Models (Unified Role Models)** — `Settings › Models` (`/settings/models`)
  - Central hub for all role-based model assignments: default thinking effort, **Browser agent worker (`ego lite`)** model & reasoning effort, **Rubato Guide** model (`~/.rubato/guide.json`), **Titles & summaries** ladder & language (`~/.rubato/rubato.jsonc`), **Memory Dream** ladder, plus quick links to Companions, Default thread model, and Voice transcription.
- **Companion (Segno)** — `Settings › Companion (Segno)` (`/settings/companion`)
  - Enable/disable Segno (Chief of Staff companion), custom icon/picture, heartbeat, voice calls, cross-project notifications, and companion model settings.
- **Chat** — `Settings › Chat` (`/settings/chat`)
  - Composer behavior, send shortcut, follow-ups, activity display, and screen reader.
- **Sessions & Threads** — `Settings › Sessions & Threads` (`/settings/threads`)
  - **Auto-compact** (nudge threshold, pre-expiry auto-compact), snooze, auto-settle, new-project defaults, and usage limits.

### Tools & Permissions
- **Browser** — `Settings › Browser` (`/settings/browser`)
  - **Browser agent**: Choose between `Aside` (default on macOS and Windows) and `ego (lite)` (selectable on macOS and Windows). Model & reasoning effort live in `Settings › Models`.
  - Built-in preview browser access, browsing, and recordings.
- **Permissions & Computer Use** — `Settings › Permissions & Computer Use` (`/settings/permissions`)
  - macOS Screen Recording, Accessibility, Automation permissions and Cua Driver computer-use setup.
- **Voice** — `Settings › Voice` (`/settings/voice`)
  - Live composer dictation works out of the box via Rubato's built-in AI gateway (no personal API key required, rate-limited per device); users can optionally enter their own `OPENAI_API_KEY` to connect directly to OpenAI. Stored in `~/.rubato/voice.json`.
- **Connections & Devices** — `Settings › Connections & Devices` (`/settings/connections`)
  - **Connect Android phone** (3-step guided setup: `Rubato.apk` direct QR -> mandatory Tailscale one-click install/sign-in + Android Play Store QR -> Tailscale HTTPS pairing QR; iPhone TestFlight public link coming soon). Rubato does NOT use T3 Connect or T3 Code's App Store / Google Play apps. Also holds linked remote environments and iOS/Android simulators.

### Appearance & Alerts
- **Display & Sidebar** — `Settings › Display & Sidebar` (`/settings/appearance`)
  - Color scheme (Light/Dark/System), Themes, Sidebar material (vibrancy/transparency), Chat width, Typography, **Sidebar** (Recent thread limit, section order, companion-created threads), and **Display** preferences.
- **Notifications & Confirmations** — `Settings › Notifications & Confirmations` (`/settings/notifications`)
  - Notification sound picker, Companion-created thread notifications toggle, and confirmation dialogs.
- **Keybindings** — `Settings › Keybindings` (`/settings/keybindings`)
  - Customize keyboard shortcuts. Defaults: `Cmd/Ctrl+,` (Settings), `Cmd/Ctrl+G` (Projects picker), `Cmd/Ctrl+K` (Command palette).

### Dev & System
- **Projects** — `Settings › Projects` (`/settings/projects`)
  - Project list order, home project filter, project overview, and per-project settings.
- **Git & Worktrees** — `Settings › Git & Worktrees` (`/settings/source-control`)
  - Source control & issue trackers, Diffs & pull requests, and Git worktree settings.
- **Advanced** — `Settings › Advanced` (`/settings/maintenance`)
  - Maintenance & diagnostics, **Labs** (Context ring, auto-compact nudge threshold, pre-expiry auto-compact), Secrets (when enabled), SnapShots, and Archived threads.
- **About** — `Settings › About` (`/settings/about`)
  - Rubato version, check for updates, restart engine/app, Android APK download, Usage stats shortcut, and open-source licenses.

### Rail Pages (Left Rail Icons)
- **Scheduled tasks** (`/scheduled`): create/manage recurring or one-shot background agent runs (runs inside the resident engine even when the window is closed).
- **Memory** (`/memory`): browse project/user memory stores, search memory, inspect and run **Dream** (background memory consolidation), edit `soul.md`.
- **Pull requests** (`/pull-requests`): tracked PRs across projects.
- **Usage** (`/usage`) & **Stats** (`/stats`): provider quota/usage limits, speed index, and session stats.

---

## 2. Everyday "I Want to Change This" Quick Answers

- **Thread titles are in English (want Korean/Japanese/etc.)**: `Settings › Models › Titles and summaries` → change **Language** (stored in `~/.rubato/rubato.jsonc`).
- **Sidebar is too cluttered / hide Segno-created threads**: `Settings › Display & Sidebar › Sidebar` → adjust **Recent** limit, **Sidebar section order**, or turn off **Show companion-created threads**.
- **Notification sound is loud or annoying**: `Settings › Notifications & Confirmations` → change or mute **Notification sound**, or turn off **Companion-created thread notifications**.
- **Tired of changing reasoning effort every thread**: `Settings › Models` → set per-model default effort.
- **Auto-compaction triggers too early or too late**: `Settings › Sessions & Threads › Auto-compact` → adjust **Auto-compact nudge threshold** and **Pre-expiry auto-compact**; per-session toggle is also in the context ring menu.
- **Undo a bad turn or try a different branch**: use **Step Rewind** on a message to roll back conversation/files, or **Thread Fork** to branch into a new thread from that point.
- **Switch browser backend (Aside ↔ ego lite) or change ego worker model**: backend in `Settings › Browser`, worker model/effort in `Settings › Models` (or edit `~/.rubato/browser-agent.json`).
- **Chat column is too narrow/wide, or want to change theme/vibrancy**: `Settings › Display & Sidebar` → **Chat width**, **Themes**, **Sidebar material**.
- **Run new chats on another computer (e.g. Windows WSL) while keeping Mac history & memory**: connect the machine in `Settings › Connections & Devices`, then open the project's composer machine selector (or project settings) → **Manage work locations…** → link the remote folder as default.

---

## 3. Core Capabilities & Tools

- **Multi-model Teams & Subagents**: `Agent` (single child), `team_create` (multi-agent team with owners + independent verifier). Guided by `agent-taskforce`, `dispatching`, and `model-guide` skills.
- **Linked Machines (Work Locations & Peer Delegation)**:
  - **Work locations** (`docs/work-locations.md`): link an existing project folder on another connected machine (e.g. Mac ↔ Windows WSL) so new chats run there while preserving existing conversation history and automatically sharing project + user memory (no separate sharing settings).
  - **Agent-driven cross-machine tools** (`peer_links`, `peer_projects`, `peer_work_location`, `peer_delegate`, `peer_task_status`, `peer_task_cancel`, `peer_thread_read`, `peer_thread_send`, `peer_capabilities`, discovered via `tool_search`): inspect all connected machines/projects, register a remote project folder and bind its work location + automatic memory sync without GUI clicks, and launch, check, cancel, or follow up on remote agent tasks with automatic parent wake-up.
- **Browser Agent (`browser_agent`)**: delegates web research and signed-in site work to `Aside` (macOS + Windows) or `ego (lite)` (macOS + Windows lightweight worker with zero thread-list clutter).
- **Deep Research (`deep_research`)**: submits deep analysis/synthesis to ChatGPT Pro via `outpost`.
- **Gemini Task (`gemini_task`)**: macOS-only async delegation to Gemini.app Task mode via `gemini-task-bridge`.
- **Computer Use**: native OS GUI control via **Cua Driver** (`cua-computer-use` skill on macOS via `/Applications/CuaDriver.app` and on Windows via `cua-driver.exe`).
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
- `~/.rubato/memory/msearch-state/` — local embedded SQLite index (`msearch-rubato.sqlite`) and optional `.env` (`OPENAI_API_KEY` override; unnecessary by default because the built-in Rubato AI gateway handles embeddings and query translation)
- `~/.rubato-pi/agent/auth.json` — provider OAuth credentials (check presence only; never print tokens)

### CLI Commands
- `rubato` — interactive CLI
- `rubato update` / `rubato restart` — update or restart the resident engine
- `rubato dispatch <name> < brief.md` — non-interactive worker dispatch
- `msearch "<query>"` / `msearch --doctor` — search memory or diagnose memory search dependencies
- `ego-browser nodejs` — local browser automation CLI for ego (lite)

---

## 5. Common Troubleshooting

- **Memory search returns 0 results or fails**: Run `msearch --doctor`. Memory search is embedded in Node (`node:sqlite` FTS5 + vector hybrid) and uses Rubato's built-in AI gateway by default — it does **not** require Docker, Redis, JDK 17, Python, or a personal `OPENAI_API_KEY`. Check network access to the gateway (or optional local `OPENAI_API_KEY`) and run `msearch --reindex` if the local SQLite index looks stale.
- **`browser_agent` fails on Windows or with ego (lite)**: For `ego (lite)`, make sure it is installed and first-run onboarding is finished so `ego-browser` is on PATH (`ego-browser nodejs -e "console.log('ready')"`). For `Aside` on Windows, install Aside and its CLI (`%LOCALAPPDATA%\Aside\CLI\current\aside.exe` or on PATH).
- **Cua Driver (Computer use) says daemon not running or socket stuck (macOS)**: Check `Settings › Permissions & Computer Use` to grant Screen Recording + Accessibility + Automation, or restart `/Applications/CuaDriver.app`.
- **Provider login expired / model unavailable**: Re-authenticate in `Settings › Providers`.
- **App behaves stale after an update**: Restart via `Settings › About` or `rubato restart`.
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
  - `{ "backend": "aside" | "ego", "egoModel": "<provider/model>" (omit for Auto), "egoThinking": "low" }`
  - Defaults to `aside` on both macOS and Windows; either `aside` or `ego` can be selected on both OSes.

### Scheduled Tasks
- **Store & CLI**: `@rubato/schedule-core` / `rubato schedule ...` (`harness/t3-integration/src/schedule/service.mjs`, `harness/scheduler/`).
- Supports creating, listing, pausing/resuming, running now, and deleting recurring or one-shot jobs.

### Voice Dictation & Notification Sounds
- **Voice**: `~/.rubato/voice.json` (`model`, `apiKey`, `languages`, `shortcutToken`).
- **Sounds**: `harness/t3-integration/src/sounds/service.mjs` (`/rubato/sounds/*`).

### Onboarding & Diagnostics
- **Onboarding service**: `/rubato/onboarding/*` (`status`, `install-ego`, `enable-segno`).
