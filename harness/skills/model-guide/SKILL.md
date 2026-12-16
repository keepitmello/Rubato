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

## Pick from the pools

- **Caller picks for any role:** Settings › Models defines unordered pools (**Primary models**, **Light models**, and **Browser & Desktop**) plus standing notes. Whether spawning a lead, team owner, verifier, or subagent, pick from **Primary models** for deep work (design, coding, analysis, verification) or **Light models** for simpler checks and lookups, weighing the task, notes (including any role-specific note), and current quota summary.
- **Fallback to harness pick:** When any model in the chosen pool fits equally well, pass `tier` (`"main"` or `"light"`) and omit `model` (or omit `model` for team `owner`/`verifier` members). Rubato then picks from the pool by quota headroom, prefers a cross-family model for team verifiers, and automatically fails over to another model in the pool if one is exhausted or fails before starting.
- **When every model in a pool is out or fails before starting:** Check the rules and notes in the live allocation above (for example, a fallback model noted for exhaustion) and retry with an explicit `model` override if a note specifies one.
- **Browser & Desktop** drives `browser_agent` (when using the built-in ego lite backend) and `computer_use` workers automatically via their `tier` parameter. When Aside is the active browser backend, Aside uses its own browser model settings while this pool still drives `computer_use`.
- **Neon vs Astra strengths:** When both Gemini 4 Neon and GPT-6.3 Astra are in the pool, Neon is stronger at framing, direction, defining success, and user translation; Astra is stronger at optimizing toward a clear goal with broad, ambitious hypotheses. For a team pairing both, default to **Astra as owner** (deep execution and exploration within the agreed goal) and **Neon as verifier** (checking big-picture intent, scope drift, and unintended deletions or changes)—Astra as verifier tends to pull owners into narrow edge-case loops that lose the forest. Reserve Astra as verifier for hard-invariant checks (security, accounting/ledgers, math, low-level concurrency) where exhaustive edge-case scrutiny matters. When dispatching subagents across tiers, dispatch Astra for execution/exploration rather than having Astra direct Neon.

Use each entry's effort by default; override it only when the user asks or the task clearly calls for it.

<!-- RUBATO_QUOTA_SPREAD_START -->
## Weigh quota headroom

When a seat pool has 2+ models and no task-specific reason favors one over another, prefer the model with more quota headroom and healthier burn pace (from the `Recent quota:` / `Quota:` line, or `rubato auth usage` if none is recent). That keeps concurrent sessions split across pools so neither drains while the other resets unused. A model whose account shows a window at `0%` is out until reset; an unreadable account is not proof of room. If every model in the seat is out, check the rules/notes above and pass an explicit model override.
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
- **Independent verification and review** use a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. When another authorized provider is available in the pool, prefer a different provider from the implementer for reviews and verification; report whether it was cross-family.


## Saving standing preferences from conversation

When the user states a standing model preference, a seat/task rule, or a lasting performance judgment (for example, preferring a model for a kind of work or noting a model's strength/weakness), save it via `agent_allocation_note` (find it with `tool_search`) and tell the user in one short line. Never save one-off per-task model requests ("use X for this task").

When real outcomes suggest changing a seat's models, tell the user what you saw so they can adjust Settings › Models. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
