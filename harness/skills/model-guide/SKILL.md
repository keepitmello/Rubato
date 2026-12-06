---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose an existing session holding the relevant code and context first (see `Skill(dispatching)`). Pick a model here only when starting a new session or subagent.

Explicit user choices always win: the user's lead model, named models, allowed providers and effort stay until the user changes them.

## Where the allocation is

The person sets which models fill each seat in Settings › Models › Agent allocation. Rubato shows it where the choice is made, so read it there instead of keeping a copy:

- The `session_create` description lists the lead seats; its result adds the `Quota:` line and `Allocation now:`, the lead seats in the order to use them now.
- The `Agent` description lists the subagent seats; the `team_create` description lists the owner and verifier seats.
- `rubato auth usage` prints the quota and every seat in the order to use now, plus the rules.

## Pick the seat

- **Main** seats take design, architecture, planning, implementation, ownership of an outcome and independent verification.
- **Light** seats take bounded read-only checks, drafts and quick lookups.
- A lead (chosen by the companion) carries a goal to the end; an owner (chosen by the lead) builds one outcome; a verifier checks it apart from the builder; a subagent takes one delegated brief.

Do not grade the work by difficulty to pick a provider inside a seat; the quota decides that.

## Spread by quota

Within a seat, usual models take turns by the `Recommend:` order of the latest `Quota:` line (or `rubato auth usage` when none is recent). It weighs daily headroom before reset and current burn pace, so concurrent sessions split across pools and neither drains while the other resets unused. A model whose account shows a window at `0%` is out until reset; an unreadable account is not proof of room. Use a reserve model only when every usual model in the seat is out.

Use each entry's effort by default; override it only when the user asks or the task clearly calls for it.

## Rules in the allocation

- A fixed model for a kind of work applies in any seat, ahead of the quota spread.
- A model kept out of a seat is not assigned there, even when its quota is best; use it there only when the user names it.
- A model used only with permission needs explicit user approval naming the outcome, model and effort before assignment. An approved intent/roster proposal covers its stated scope and retries on that outcome; a new outcome or higher effort needs fresh approval. Other models need no separate model approval.
- A note says something the person wants weighed, such as a tool with its own quota.

A tool that runs outside Rubato sessions, such as Gemini Task (`Skill(gemini-task)`), is not a seat. It has no role contract, notes, session tools or approvals and runs slower, so use it only when nobody is waiting on the result, the work fits a connected folder and the allocation's notes allow it.

For a subagent, pick by the seat and spawn it; checking quota is enough. For a team, put each member's model (and any explicit effort override) in the intent/roster proposal with a one-line reason.

If the chosen route is unavailable or out of quota, take the next model the seat allows, keep the same acceptance criteria, and report both what was requested and what actually ran.

## Advice and independent verification

- **Advice** is a bounded question whose answer can change the owner's next action; any approved model can answer while the owner keeps the outcome.
- **Independent verification** uses a fresh session reading the authoritative artifacts and acceptance criteria, never the builder's own session. Pick its model from the verifier seat by the same quota spread, not a fixed provider; report whether it was cross-family.

## Updating this guide

This guide holds how to judge. When real outcomes suggest a different allocation, tell the user what you saw; the person changes Settings › Models. Keep completed turns, budget returns, accepted outcomes, measurement failures and user rework separate when judging results.
