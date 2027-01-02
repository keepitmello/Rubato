---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Continue an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or worker. Explicit user choices always win.

## Current allocation

<!-- RUBATO_LIVE_ALLOCATION_START -->
*(Live allocation from Settings › Models › Agent allocation is injected here when read inside Rubato.)*
<!-- RUBATO_LIVE_ALLOCATION_END -->

## Selection

- **Rules & notes first:** Check `User rules & notes` above before picking a pool. Auto-pick only enforces `avoid` rules; when a rule or note matches, pass its explicit `model` (and `effort`, if noted) or use the noted runner.
- **Standard vs Deep:** When no rule or note specifies a model, **Standard** (`tier: "standard"`, default) handles most work (implementation, investigation, verification). Choose **Deep** (`tier: "deep"`) when deeper reasoning or framing is needed, or when a rule/note or the user asks for it.
- **Within Deep (Neon vs Astra):** When Deep has both Neon and Astra, pick **Neon** when framing, judgment, or intent alignment leads, and **Astra** when execution, exploration, or verification toward a clear goal leads (avoid having Astra direct Neon).
- **Auto-pick & effort:** When any model in the chosen pool fits equally well, omit `model` so Rubato picks from the pool and fails over on exhaustion. Keep each entry's configured effort unless the user asks or the task calls for an override.
- **Cross-family verification:** For independent reviews and verification, use a fresh session and prefer a different provider from the implementer when one is available in the pool; report whether it was cross-family.
- **Approval-gated models:** Models listed under approval rules require explicit user approval naming the outcome, model, and effort once per scope.

<!-- RUBATO_QUOTA_SPREAD_START -->
## Weigh quota headroom

When a pool has 2+ models and no task-specific reason favors one, prefer the model with more quota headroom and healthier burn pace (from `Recent quota:` or `rubato auth usage`). A model at `0%` is out until reset.
<!-- RUBATO_QUOTA_SPREAD_END -->

## Saving standing preferences

When the user states a standing model preference or role/task rule (not a one-off request), save it via `agent_allocation_note` (via `tool_search`) and tell the user in one short line.
