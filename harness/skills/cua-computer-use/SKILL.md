---
name: cua-computer-use
description: "Drive native desktop app GUIs (macOS and Windows) via Rubato's computer_use tool backed by Cua Driver when no dedicated API or CLI exists."
---

# Cua computer use

Use this for native desktop app UI on **macOS and Windows** when no dedicated API, CLI, or file operation solves the task. Keep browser work on `browser_agent` / `webfetch`.

Use `computer_use` with a required `app` (exact installed name or bundle ID) and a `prompt` describing the goal, allowed changes and how to check the result. On macOS the controller can start a closed app in the background. Set `launch_if_closed: false` to require an existing window. Use `window_title` for an exact match when more than one window fits.

- For a lookup, omit mutation grants. Set `navigate: true` for reversible navigation and search. Set `edit_draft: true` only for authorized draft entry. For example, to draft a reply without sending, bind the conversation by title and ask for a readback of the draft.
- `source_app` names an optional read-only source. For remote viewing use `remote_workspace: { landmark: "exact viewport label" }` with the exact peer `window_title`, not a source or draft grant.
- Use `tier: main` (default) or `light` for quick checks. `continue_id` starts a fresh observation after verified completion, not a replay.
- A consequential step needs its own interactive approval. Foreground permission applies only to this task and does not approve an action. Leave system permissions and credentials to the user.
- If delivery is uncertain, stop. Never repeat or re-delegate the write. See [recovery](references/failure-recovery.md) and [backend](references/backend.md).
