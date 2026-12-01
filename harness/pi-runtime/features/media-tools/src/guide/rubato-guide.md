# Rubato Guide (Canonical Feature & Settings Map)

Rubato is a multi-model agent app that combines the user's own model subscriptions (Claude, Codex/OpenAI, Gemini, xAI, DeepSeek, etc.) into one workspace with persistent memory, a companion (Segno), browser automation, computer use, and mobile pairing.

## Settings Pages & Paths
- **Getting started (Onboarding)**: `Settings › Getting started` (`/settings/onboarding`)
  - 5-item non-blocking checklist: (1) Models, (2) Browser agent, (3) Computer use & permissions, (4) Memory search, (5) Segno.
  - Until all 5 are complete, the left-rail Settings icon pulses/highlights and opening Settings lands here.
  - Each incomplete/failed card has a **"Fix with AI" ("에이전트로 해결")** button that opens a troubleshooting thread with a chosen model.
- **General**: `Settings › General` (`/settings/general`) — Sidebar layout, Recent thread limit, **Browser agent**, macOS Permissions link, About & Updates.
- **Providers (Models & Auth)**: `Settings › Providers` (`/settings/providers`) — OAuth login for Claude, Codex, Gemini, xAI, etc.; per-model default reasoning effort.
- **Browser agent**: `Settings › General › Browser agent`
  - Config file: `~/.rubato/browser-agent.json` (`{ backend: "aside" | "ego", egoModel, egoThinking }`).
  - **macOS**: Choose between `Aside` (built-in AI browser) and `ego (lite)` (lightweight local worker, no extra account).
  - **Windows**: `ego (lite)` is default and required (`Aside` is macOS-only and shown dimmed/disabled).
  - Worker model & reasoning effort (`minimal` / `low` / `medium` / `high`, default `xai/grok-4.7` `low`) apply to the next `browser_agent` call without restarting.
- **Computer use & Permissions**:
  - **macOS**: `Settings › macOS Permissions` (`/settings/permissions`) — installs/starts `/Applications/CuaDriver.app` and grants Screen Recording, Accessibility, Full Disk Access, and Automation. Skill: `macos-computer-use`.
  - **Windows**: `cua-driver` (`winget install trycua.cua-driver`).
- **Memory & Memory Search (`msearch`)**: `Memory` rail page (`/memory`) and `Settings › General`
  - Uses hybrid BM25 + vector search over `~/.rubato/memory`.
  - Dependencies:
    - Redis 8.4.0 + Search 8.4.2 on port 6380 (macOS: Homebrew cask + launchd via `harness/msearch/redis-service.sh --apply`; Windows/Linux: Docker container `rubato-msearch-redis` running `redis:8.4.0`).
    - Python 3.13.2 venv (`harness/msearch/.venv`, created with `uv`).
    - JDK 17 for Korean morphological analysis (KoNLPy).
    - `OPENAI_API_KEY` in `~/.rubato/msearch/.env` (or environment) for embeddings.
  - Diagnostic CLI: `msearch --doctor`.
  - Dream (background memory consolidation): configured in `~/.rubato/rubato.jsonc` (`memory.dream`) and managed in the Memory page.
- **Companion (Segno)**: `Settings › Companion` (`/settings/companion`) — Chief of Staff companion that tracks cross-project flow, notifications, schedules, and voice calls.
- **Voice input**: `Settings › Voice` (`/settings/voice`) — macOS dictation, OpenAI transcription key & model, iPhone Shortcut token. Config file: `~/.rubato/voice.json`.
- **Threads & Titles**: `Settings › Threads` (`/settings/threads`) — session title/summary model ladder and language (`~/.rubato/rubato.jsonc`).
- **Scheduled tasks**: `Scheduled tasks` rail page (`/scheduled`) — recurring or one-shot agent runs handled by the resident engine.
- **Phone / Mobile**: `Settings › Phone` (`/settings/phone`) — pair iOS/Android Rubato app via Tailscale.
- **Appearance / Keybindings**: `Settings › Appearance` & `Settings › Keybindings`.
  - Common shortcuts: `Cmd/Ctrl+,` (Settings), `Cmd/Ctrl+G` (Project picker), `Cmd/Ctrl+K` (Command palette).

## Key Config Files (Never print raw API keys or OAuth tokens)
- `~/.rubato/rubato.jsonc` — main Rubato config (dream models, title models, language, etc.)
- `~/.rubato/browser-agent.json` — browser agent backend, ego worker model & reasoning effort
- `~/.rubato/voice.json` — voice dictation settings
- `~/.rubato/msearch/.env` — `OPENAI_API_KEY` for memory search embeddings
- `~/.rubato-pi/agent/auth.json` — provider OAuth credentials (check presence of provider keys only; never print tokens)

## Key CLI Commands
- `rubato` — interactive CLI
- `rubato update` / `rubato restart` — update or restart the resident engine
- `rubato dispatch <name> < brief.md` — non-interactive worker dispatch
- `msearch "<query>"` / `msearch --doctor` — search memory or diagnose memory search dependencies
- `ego-browser nodejs` — local browser automation CLI for ego (lite)
