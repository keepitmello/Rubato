---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or subagent.

Explicit user choices always win: the user's lead model, named models, allowed providers and effort stay until the user changes them.

## Default allocation

Check quota first, then pick the tier.

**1. Spread by quota.** Read the latest `Quota:` line from `session_create` (or run `rubato auth usage` when none is recent) and follow its `Recommend:` order—it already weighs daily headroom before reset and current burn pace across **Claude**, **Google (Neon)**, and **Codex** main accounts. Several concurrent sessions split across both so neither drains while the other resets unused. Any account with a window at `0%` is out until reset; an unreadable account is not proof of room. For Claude, spend the main account before `-sub` (`anthropic/claude-opus-5-5-sub`), since `-sub` is shared with family and should keep headroom rather than draining to zero. Gemini Task sits outside this spread on its own quota; use it whenever the work fits it (below).

**2. Pick the tier and effort.**

| Tier | When to use | Claude | Google (Neon) | Codex (workers only) | Gemini Task |
|---|---|---|---|---|---|
| **Primary** | Design, architecture, planning, implementation, ownership, independent verification | Opus 5.5 (`high`) | Neon (`medium`) | Astra 6 (`openai-codex/gpt-6-astra`) | Carbon |
| **Light** | Bounded read-only checks, drafts, trivial subagents | Sonnet 5.5 (`high`) | Neon (`low`) | Sol (`openai-codex/gpt-6.1-sol`) | Neon |

- **Opus 5.5 and Neon** are the primary pool for both workers and reviewers. Use the table's effort by default; override it only when the user asks or the task clearly calls for it.
- **Gemini Task** (`gemini_task` tool or `gemini-task` CLI, Skill(gemini-task)) runs on a separate Google AI Ultra quota that can be spent freely. Task mode always runs at low effort, so it takes no effort setting; Carbon at that level does Primary-tier work. It is about 3–4× slower than a Rubato session and is not one: no role contract, notes, session tools, Telegram sending or approvals. Use it when nobody is waiting on the result and the work fits in a connected folder; otherwise use the Claude or Neon column. (정우용, 2026-12-01)
- **Codex (Astra 6 / Sol)** is available in the Primary/Light worker pool above, but **do not assign Astra 6 or Sol as a verifier or reviewer** (use Opus 5.5 or Neon for independent verification instead; use Codex for review only when the user explicitly names it).
- **Fable** requires explicit user approval naming the outcome, model and effort before assignment (an approved intent/roster proposal covers its stated scope and retries on that outcome; a new outcome or higher effort needs fresh approval).
- **Grok**: only when the user names it.

For a subagent, pick from the table above and spawn it; checking usage is enough. For a team, put each member's model (and any explicit effort override) in the intent/roster proposal with a one-line reason.

If the chosen route is unavailable or out of quota, pick another approved route from the table, keep the same acceptance criteria, and report both what was requested and what actually ran.

## Neon route

`agy/main/gemini-4-neon`

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification** uses a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. Pick its model by the same quota spread, not a fixed provider; report whether it was cross-family.

## Updating this guide

When real outcomes justify changing the allocation, update the table above directly rather than appending exceptions. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
