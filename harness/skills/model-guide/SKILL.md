---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or subagent.

Explicit user choices always win: the user's lead model, named models, allowed providers and effort stay until the user changes them.

## Current allocation

<!-- RUBATO_LIVE_ALLOCATION_START -->
*(Live allocation from Settings › Models › Agent allocation is injected here when read inside Rubato.)*
<!-- RUBATO_LIVE_ALLOCATION_END -->

## Pick the seat

- **Default (let the harness pick):** Pass `tier` (`"main"` or `"light"`) on `session_create`, `Agent`, `browser_agent` (ego), and `computer_use`, or omit `model` for team `owner`/`verifier` members in `team_create` / `team_add_member`. Rubato's harness picks from the matching seat in Settings › Models according to its selection mode (quota spread, listed order, random, round-robin, or custom criterion fallback), and prefers a cross-family model for team verifiers automatically.
- **Explicit override (pass `model` + `effort`):** Only pass an explicit `model` (and `effort` if needed) when the user named a model, a fixed-work rule or standing note in the allocation applies (for example, speed-priority DeepSeek Ultrafast), or an approval-only model has been approved.
- **When every model in a seat is out or fails before starting:** Check the rules and notes in the live allocation above (for example, a fallback model noted for exhaustion) and retry with an explicit `model` override if a note specifies one.
- **Main** seats take design, architecture, planning, implementation, ownership of an outcome and independent verification.
- **Light** seats take bounded read-only checks, drafts and quick lookups.
- A lead (chosen by the companion) carries a goal to the end; an owner (chosen by the lead) builds one outcome; a verifier checks it apart from the builder; a subagent takes one delegated brief.
- **Browser & Computer use** (`main` / `light`) drives `browser_agent` (when using the built-in ego lite backend) and `computer_use` workers automatically via their `tier` parameter (`main` default, `light` for quick checks). When Aside is the active browser backend, Aside uses its own browser model settings while this seat still drives `computer_use`.

Use each entry's effort by default; override it only when the user asks or the task clearly calls for it.

<!-- RUBATO_QUOTA_SPREAD_START -->
## Spread by quota

For seats marked `[quota spread]` (2+ models using quota spread), models take turns by the `Recommend:` order of the latest `Quota:` line (or `rubato auth usage` when none is recent) rather than grading work by difficulty. It weighs daily headroom before reset and current burn pace, so concurrent sessions split across pools and neither drains while the other resets unused. A model whose account shows a window at `0%` is out until reset; an unreadable account is not proof of room. If every model in the seat is out, check the rules/notes below and pass an explicit model override.
<!-- RUBATO_QUOTA_SPREAD_END -->

## Rules in the allocation

- A fixed model for a kind of work applies in any seat, ahead of seat ordering.
- A model kept out of a seat is not assigned there; use it there only when the user names it.
- A model used only with permission needs explicit user approval naming the outcome, model and effort before assignment. An approved intent/roster proposal covers its stated scope and retries on that outcome; a new outcome or higher effort needs fresh approval. Other models need no separate model approval.
- A note says something the person wants weighed, such as a tool with its own quota or a standing preference.

A tool that runs outside Rubato sessions, such as Gemini Task (`Skill(gemini-task)`), is not a seat. It has no role contract, notes, session tools or approvals and runs slower, so use it only when nobody is waiting on the result, the work fits a connected folder and the allocation's notes allow it.

For a subagent, pick by the seat and spawn it. For a team, put each member's model (and any explicit effort override) in the intent/roster proposal with a one-line reason.

If the chosen route is unavailable or out of quota, take the next model the seat allows, keep the same acceptance criteria, and report both what was requested and what actually ran.

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification** uses a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. Pick its model from the verifier seat by its configured ordering, not a fixed provider; report whether it was cross-family.

## Saving standing preferences from conversation

When the user states a standing model preference, a seat/task rule, or a lasting performance judgment (for example, preferring a model for a kind of work or noting a model's strength/weakness), save it via `agent_allocation_note` (find it with `tool_search`) and tell the user in one short line. Never save one-off per-task model requests ("use X for this task").

When real outcomes suggest changing a seat's models, tell the user what you saw so they can adjust Settings › Models. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
