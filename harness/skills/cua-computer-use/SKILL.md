---
name: cua-computer-use
description: "Drive native desktop app GUIs (macOS and Windows) via Rubato's computer_use tool backed by Cua Driver when no dedicated API or CLI exists."
---

# Cua computer use

Use this for native desktop app UI on **macOS and Windows** when no dedicated API, CLI, or file operation solves the task. Keep browser work on `browser_agent` / `webfetch`.

The backend is **Cua Driver** (`cua-driver`):
- **macOS**: `/Applications/CuaDriver.app` (Accessibility and Screen Recording permissions managed in Rubato's Settings → macOS Permissions → Computer use).
- **Windows**: `cua-driver.exe` (installed in `%LOCALAPPDATA%\cua-driver` or on `PATH`). If the target app is closed, launch its known executable with `Start-Process`, then check `list_apps` and `list_windows` again. If it is missing or remains unavailable, report the app name and blocker. Do not install or substitute another app.

Cua Driver's own installed `cua-driver` skill (`~/.cua-driver/skills/cua-driver/SKILL.md` and its `WORKFLOW.md` / `MACOS.md` / `WINDOWS.md`) is the canonical source for CLI tool schemas and interaction mechanics; Rubato's `computer_use` worker loads it directly. Read [references/backend.md](references/backend.md) and [references/failure-recovery.md](references/failure-recovery.md) for Rubato-specific notes.

## Preferred path in Rubato

In Rubato, find `computer_use` with `tool_search` and hand the native app task to it instead of driving `cua-driver` step-by-step from the main conversation (and never use blind UI-input shell hacks such as `osascript` `System Events`, `cliclick`, or PowerShell `SendKeys`, which Rubato's tool policy structurally blocks). Rubato runs an isolated Cua Driver worker with its own session label and brings back a compact fact card (target app/window, actions performed, verified final state, and paths to any saved logs or screenshots), keeping raw window trees and long dumps out of the main context.

- Pick `tier` to match the job (`main` default for multi-step app control, recovery, or visual inspection; `light` for a quick read or single toggle) instead of guessing raw model IDs. Both map to Settings › Models › Agent allocation (Browser & Computer use).
- Desktop tasks share one lease across apps and conversations. Other tasks wait until the active worker finishes.
- Pass `continue_id` from a completed run to resume the worker conversation. Reobserve the current window in the new driver session. Never resume a task marked `delivery_uncertain`.
- Fall back to direct `cua-driver` CLI calls only when debugging the daemon/permissions or after stopping a stuck worker.

## Action contract

- Observe the relevant state before a mutation and define what result will prove success.
- Perform the smallest necessary action.
- Verify the resulting application state. Tool success alone is not proof.
- A result with `"status":"refused"` did not dispatch and may be retried after a fresh observation. Anything else may have landed: observe before any retry.
- If delivery is ambiguous, stop instead of risking a duplicate click, submission, message, purchase, or deletion.

## Calling it

Pass JSON arguments as a positional argument or on stdin—never pass `--json` to `cua-driver call` (only `cua-driver permissions status --json` uses `--json`). Put the same `"session"` label on every call of one task so `element_token` values stay valid. For full Cua Driver tool schemas and workflow patterns, see the bundled `cua-driver` skill (`cua-driver list-tools` / `cua-driver describe <tool>`).

```bash
cua-driver call list_windows '{"session":"t1","pid":<pid>,"on_screen_only":false}'
cua-driver call get_window_state '{"session":"t1","pid":<pid>,"window_id":<id>,"include_screenshot":false,"query":"<label>"}'
cua-driver call run_steps '{"session":"t1","pid":<pid>,"window_id":<id>,"steps":[{"tool":"type_text","args":{"element_token":"<token>","text":"..."}},{"tool":"press_key","args":{"key":"return","delivery_mode":"foreground"}}],"observe":{}}'
```

Prefer element tokens, `run_steps`, and `invoke_menu` over single-step calls or coordinates. When a modal sheet or file picker opens (`NSOpenPanel`, Go-to-Folder), re-list windows for that `pid` and target the sheet's own `window_id`.
