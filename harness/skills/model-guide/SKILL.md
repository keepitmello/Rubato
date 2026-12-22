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

- **Caller picks for any role:** Use **Light models** for well-scoped implementation, investigation, and checks where fast, capable execution suffices; use **Primary models** when open-ended design, subtle reasoning, or high-stakes judgment justifies frontier capacity—weighing any standing notes above. The browser and desktop pools are separate. For a team, put each member's model (and any explicit effort override) in the intent/roster proposal with a one-line reason.
- **Harness auto-pick & failover:** When any model in the chosen pool fits equally well, omit `model` and pass `tier` (`"main"` or `"light"`) for `Agent`/`session_create`, or omit `model` for team `owner`/`verifier` members. Rubato picks from the pool (by quota headroom when enabled, otherwise rotating), prefers a cross-family model for team verifiers, and fails over within the pool if one is exhausted or fails before starting.
- **When a pool is exhausted or fails before starting:** Check the allocation rules/notes above for a fallback override and retry explicitly if one is noted; otherwise report both what was requested and what ran, keeping the same acceptance criteria.
- **Research:** The built-in `browser_agent` uses this pool by default (`tier: "main"`) for multi-site research and synthesis.
- **Browser & Computer Use:** Use `browser_agent` with `tier: "light"` for quick lookups and browser automation. `computer_use` always uses this pool; omit `tier`. If you explicitly selected Aside for browser tasks, it uses its own models instead.
- **Neon vs Astra strengths (subagents and teams):** When both Gemini 4 Neon and GPT-6.3 Astra are in the pool, pass the matching `model` explicitly instead of leaving it to `tier`-only auto-pick whenever the task clearly leans toward one side's strength. **Neon** shines at framing, direction, defining success, prompt/design judgment, big-picture synthesis, and user translation; **Astra** shines at deep execution, exhaustive code/path exploration, and optimizing toward a clear goal with broad, ambitious hypotheses. For a team pairing both, default to **Astra as owner** (deep execution and exploration within the agreed goal) and **Neon as verifier** (checking big-picture intent, scope drift, and unintended deletions or changes); reserve **Astra as verifier** for hard-invariant checks (security, accounting/ledgers, math, low-level concurrency) where exhaustive edge-case scrutiny matters. For subagents, match each slice to the same strengths—dispatch Neon for framing, design/prompt judgment, or big-picture synthesis, and Astra for deep code/dependency tracing, exhaustive diffs, or execution/exploration within a clear goal (and avoid having Astra direct Neon). Omit `model` (pass `tier`) only when either model fits equally well.

Use each entry's configured effort by default; override it only when the user asks or the task clearly calls for it.

<!-- RUBATO_QUOTA_SPREAD_START -->
## Weigh quota headroom

When a pool has 2+ models and no task-specific reason favors one over another, prefer the model with more quota headroom and healthier burn pace (from the `Recent quota:` / `Quota:` line, or `rubato auth usage` if none is recent) so concurrent sessions do not drain one account while another resets unused. A model showing a window at `0%` is out until reset; an unreadable account is not proof of room. If every model in the pool is out, check the rules/notes above and pass an explicit override.
<!-- RUBATO_QUOTA_SPREAD_END -->

## Rules in the allocation

- **Fixed task rule:** A fixed model for a kind of work applies in any role.
- **Avoid rule:** A model excluded from a role is not assigned there unless the user names it.
- **Approval-gated model:** Needs explicit user approval naming the outcome, model and effort before assignment. An approved intent/roster proposal covers its stated scope and retries on that outcome; a new outcome or higher effort needs fresh approval. Other models need no separate approval.
- **Standing note:** Captures preferences or external-quota tools to weigh. External runners like Gemini Task (`Skill(gemini-task)`) lack Rubato's role contract, session tools and approvals and run slower—use them only when nobody is waiting, the work fits a connected folder, and the allocation notes allow it.

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification and review** use a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. When another authorized provider is available in the pool, prefer a different provider from the implementer for reviews and verification; report whether it was cross-family.

## Saving standing preferences from conversation

When the user states a standing model preference, role/task rule, or lasting performance judgment (not a one-off "use X for this task"), save it via `agent_allocation_note` (find via `tool_search`) and tell the user in one short line. When real outcomes suggest changing a pool's models, tell the user what you observed—keeping completed turns, budget returns, accepted outcomes, measurement failures and user rework separate.
