---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or subagent.

Explicit user choices always win: the user's lead model, named models, allowed providers and effort stay until the user changes them.

## Default allocation

Check quota first, then pick the tier. Spread work across the primary pools so neither drains while the other resets unused.

**1. Spread by quota.** Run `rubato auth usage` (or read the latest `QUOTA` / `Quota:` line already in context) and weigh the primary providers—**Claude** and **Google (Neon)**—by headroom relative to each window's reset. A single session goes to the one with more room. When an assignment needs several sessions (owners, verifier, subagents), split them across both in rough proportion to their room. Any account with a window at `0%` is out until reset; an unreadable account is not proof of room. For Claude, spend the main account before `-sub` (`anthropic/claude-opus-5-5-sub`), since `-sub` is shared with family and should keep headroom rather than draining to zero.

**2. Pick the tier and effort.**

| Tier | When to use | Claude | Google (Neon) |
|---|---|---|---|
| **High** | Design, architecture, planning, critical independent review | Opus 5.5 (`xhigh`) | Neon (`high`) |
| **Default** | Implementation, ownership, general subagents, ordinary review | Opus 5.5 (`high`) | Neon (`medium`) |
| **Light** | Bounded read-only checks, drafts, trivial subagents | Sonnet 5.5 | Neon (`low`) |

- **Opus 5.5 and Neon** are the primary pool for both workers and reviewers. Pass the tier's effort explicitly (`high`/`xhigh` for Opus, `low`/`medium`/`high` for Neon).
- **Codex (Astra 6 / Sol)** is **not** a worker. Astra 6 (`openai-codex/gpt-6-astra`, `effort: "xhigh"`) reviews only when the user asks for it or both primary pools are short.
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
- **Single `Agent` subagent**: `agy/gemini-4-neon`. Local `agy` runs one `Agent` call at a time; never use it in parallel fan-outs or automated loops. If the call reports a reached quota, it landed on an exhausted account: start the same work as a `session_create` conversation on `agy/main/gemini-4-neon`.
- **Teams refuse `agy` members.** A Neon owner or verifier for a team's work runs as its own `session_create` conversation beside the team, with the same brief. Team members have no `session_send`, so the brief names a shared file where it and the team agree interfaces, and the lead relays only what must wake someone.

The `Agent` catalog lists signed-in models for `Agent`, not `session_create`; Antigravity conversation routes are separate from that catalog.

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification** uses a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. Its model follows the same quota spread, not a fixed provider: a fresh Opus or Neon session. A family different from the builder's is a plus when quota allows, not a requirement. Say in the report whether the review was cross-family.

## Updating this guide

When real outcomes justify changing the allocation, update the table above directly rather than appending exceptions. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
