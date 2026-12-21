---
name: gemini-task
description: Delegate asynchronous tasks to macOS Gemini.app Task mode via Rubato's `gemini_task` tool, using the user's Google AI Ultra (Gemini Apps) quota separately from Antigravity.
---

# Gemini Task (`gemini_task`)

Use `gemini_task` to offload independent, asynchronous work to macOS `Gemini.app` Task mode (backed by `gemini-task-bridge`). Tasks consume the user's **Gemini Apps (Google AI Ultra)** quota instead of Antigravity quota.

## When to use `gemini_task`

- Parallelizable implementation, code review, research, documentation, or workspace cleanup you want to offload without burning Antigravity quota.
- Tasks that benefit from Gemini Apps capabilities: connected local folders (file edits + native shell commands), web search, Google Workspace (Gmail/Drive/Docs/Calendar), and background subagents.
- Prefer **chunky, self-contained tasks** rather than short ping-pong turns (each round-trip has ~30–50s of Task bootstrap and capture overhead).
- Ask the task to close with a compact fact card (outcome, causal mechanism, decisive evidence, open risks, and paths to any detail files written in the workspace) so long Gemini Task prose does not flood the caller's context.

## Choosing `model`

- `carbon` — default choice for coding, multi-file edits, and complex engineering work.
- `neon` — faster analysis, lighter edits, and general research.
- `hydrogen` — quick everyday tasks.

Note: macOS and web Gemini Tasks do not expose a manual Low/Medium/High thinking-level picker (Tasks default to Low with smart model selection enabled). For deep pure-reasoning work that requires explicit High effort, prefer Antigravity or Chat mode.

Gemini routes each Task by difficulty on its side, and the effort it picked is not recorded anywhere on this Mac (window, preferences and app log checked). Each run reports `effortSetting`, the app's Task-mode preference (Low at launch), as context only, and appends one line per run to `~/.rubato/logs/gemini-task.jsonl` (model, effortSetting, status, duration, workspace).

## Workspace (`workspace`) rules

- Any existing local folder can be passed as `workspace`. If it is not yet bookmarked in `Gemini.app` → `Folders`, `gemini-task-bridge` automatically registers it via `Add new folder…` and confirms Gemini's folder-access sheet.
- **Avoid iCloud Drive folders** (`~/Documents`, `~/Desktop` when iCloud sync is on) — macOS TCC prompts and sync latency cause timeouts.
- **Avoid folders with >100,000 files** (such as the entire home directory `~`) — Gemini pauses with a backup-limit confirmation (`needs_attention`). Bookmark individual repository folders instead.

## Reusing sessions and handling `needs_attention`

- The tool returns `(pair: <pairId>, task: <taskId>, model: <model>)`. Pass `pair` on follow-up calls to keep conversation context.
- If a run pauses with `needs_attention`, Gemini.app is waiting for a one-time confirmation in the desktop window. Approve it in Gemini.app or switch to a smaller non-iCloud folder.

## From a terminal

`gemini-task [--model carbon|neon|hydrogen] [--workspace DIR] [--pair ID] -- "brief"` runs the same one-shot (brief via `--prompt-file` or stdin too). It prints the answer and puts `pair/task/model` on stderr; `--json` prints the full result.
