---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or subagent.

Explicit user choices always win: the user's lead model, named models, allowed providers and effort stay until the user changes them.

## Default allocation

Check quota first, then pick the tier.

**1. Spread by quota.** Run `rubato auth usage` (or read the latest `QUOTA` / `Quota:` line in context). One session goes to the primary provider—**Claude** or **Google (Neon)**—with more headroom before its reset; several sessions split across both by headroom, so neither drains while the other resets unused. Any account with a window at `0%` is out until reset; an unreadable account is not proof of room. For Claude, spend the main account before `-sub` (`anthropic/claude-opus-5-5-sub`), since `-sub` is shared with family and should keep headroom rather than draining to zero.

**2. Pick the tier and effort.**

| Tier | When to use | Claude | Google (Neon) |
|---|---|---|---|
| **High** | Design, architecture, planning, high-stakes review | Opus 5.5 (`xhigh`) | Neon (`high`) |
| **Default** | Implementation, ownership, general subagents, independent verification | Opus 5.5 (`high`) | Neon (`medium`) |
| **Light** | Bounded read-only checks, drafts, trivial subagents | Sonnet 5.5 | Neon (`low`) |

- **Opus 5.5 and Neon** are the primary pool for both workers and reviewers. Pass the tier's effort explicitly (`high`/`xhigh` for Opus, `low`/`medium`/`high` for Neon).
- **Codex (Astra 6 / Sol)** is **not** a worker. Astra 6 (`openai-codex/gpt-6-astra`) reviews only when the user asks for it or both primary pools are short.
- **Fable** requires explicit user approval naming the outcome, model and effort before assignment (an approved intent/roster proposal covers its stated scope and retries on that outcome; a new outcome or higher effort needs fresh approval).
- **Grok**: only when the user names it.

For a subagent, pick from the table above and spawn it; checking usage is enough. For a team, put each member's model and effort in the intent/roster proposal with a one-line reason.

If the chosen route is unavailable or out of quota, pick another approved route from the table, keep the same acceptance criteria, and report both what was requested and what actually ran.

## Neon route

`agy/main/gemini-4-neon`

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification** uses a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. Pick its model by the same quota spread, not a fixed provider, at the **Default** tier unless the review is high-stakes; report whether it was cross-family.

## Updating this guide

When real outcomes justify changing the allocation, update the table above directly rather than appending exceptions. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
