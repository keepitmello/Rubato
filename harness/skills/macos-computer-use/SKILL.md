---
name: macos-computer-use
description: "Drive native macOS app GUIs with Cua Driver when no dedicated API or CLI exists."
---

# macOS computer use

Use this only for native macOS app UI. Prefer a dedicated API, CLI, or file operation when one already solves the task. Browser work stays on the existing browser tools.

The backend is Cua Driver (`cua-driver`). It runs as its own daemon app, `/Applications/CuaDriver.app`, with its own Accessibility and Screen Recording permissions. Installing, starting and granting it are in Rubato's Settings → macOS Permissions → Computer use. Read [references/backend.md](references/backend.md) for tool use and measured limits, and [references/failure-recovery.md](references/failure-recovery.md) after a failed or ambiguous action.

## Preferred path in Rubato

In Rubato, find `computer_use` with `tool_search` and hand the native app task to it instead of driving `cua-driver` step-by-step from the main conversation. Rubato runs an isolated Cua Driver worker with its own session label and brings back only the verified result, keeping raw window trees and screenshots out of the main context.

- Pick `tier` to match the job (`fast` for a quick read or toggle, `standard` for routine multi-step control, `deep` for complex cross-window work, `visual` for screenshot inspection or non-accessible UI) instead of guessing raw model IDs.
- Tasks targeting different apps can run in parallel; do not run two tasks on the same app window at once.
- Fall back to direct `cua-driver` CLI calls below only when debugging the daemon/permissions or when `computer_use` is unavailable.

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
