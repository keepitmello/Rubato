---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or subagent.

Explicit user choices always win: the user's lead model, named models, allowed providers and effort stay until the user changes them.

## Default allocation

Check quota first, then pick the tier.

**1. Pick the provider by quota.** Run `rubato auth usage` (or read the latest `QUOTA` / `Quota:` line already in context). Pick whichever primary provider—**Claude** or **Google (Neon)**—has more headroom relative to its window reset. Any account with a window at `0%` is out until reset; an unreadable account is not proof of room. For Claude, spend the main account before `-sub` (`anthropic/claude-opus-5-5-sub`), since `-sub` is shared with family and should keep headroom rather than draining to zero.

**2. Pick the tier and effort.**

| Tier | When to use | Claude | Google (Neon) |
|---|---|---|---|
| **High** | Design, architecture, planning, critical independent review | Opus 5.5 (`xhigh`) | Neon (`high`) |
| **Default** | Implementation, ownership, general subagents, ordinary review | Opus 5.5 (`high`) | Neon (`medium`) |
| **Light** | Bounded read-only checks, drafts, trivial subagents | Sonnet 5.5 | Neon (`low`) |

- **Opus 5.5 and Neon** are the primary pool for both workers and reviewers. Pass the tier's effort explicitly (`high`/`xhigh` for Opus, `low`/`medium`/`high` for Neon).
- **Codex (Astra 6 / Sol)** is **not** a worker. Keep Astra 6 (`openai-codex/gpt-6-astra`, `effort: "xhigh"`) only as an occasional independent reviewer when extra cross-family review is useful or requested.
- **Fable** requires explicit user approval naming the outcome, model and effort before assignment (an approved intent/roster proposal covers its stated scope and retries on that outcome; a new outcome or higher effort needs fresh approval).
- **Grok**: only when the user names it.

For a subagent, pick from the table above and spawn it; checking usage is enough. For a team, put each member's model and effort in the intent/roster proposal with a one-line reason.

If the chosen route is unavailable or out of quota, pick another approved route from the table, keep the same acceptance criteria, and report both what was requested and what actually ran.

## Exact Neon routes

- **`session_create` (leads, including Roo / Segno)**:
  - `main` (highest quota, default): `agy/main/gemini-4-neon` (or `agy/gemini-4-neon`)
  - `sub`: `agy/sub/gemini-4-neon`
  - `sub2`: `agy/sub2/gemini-4-neon`
  - Legacy `rubato-agy-profile/<instanceId>/...` and `rubato-agy-cli/<instanceId>/...` forms remain accepted.
- **Single `Agent` subagent**: `agy/gemini-4-neon`. Local `agy` runs one `Agent` call at a time; never use it in teams, parallel fan-outs or automated loops.

The `Agent` catalog lists signed-in models for `Agent`, not `session_create`; Antigravity conversation routes are separate from that catalog.

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification** uses a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. Prefer cross-family review (Opus builds ↔ Neon reviews, or Astra 6 `xhigh` occasionally when extra cross-family review helps); if other providers are out of quota, a fresh session from the builder's provider reviews. Call it cross-family review only when the actual model identities differ.

## Updating this guide

When real outcomes justify changing the allocation, update the table above directly rather than appending exceptions. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
