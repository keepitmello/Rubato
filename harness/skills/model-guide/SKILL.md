---
name: model-guide
description: "Use when selecting an agent model, provider route or effort setting for delegated work, including implementation and independent verification."
---

# Model guide

Choose from the default allocation. Owner and verifier are responsibility
boundaries, not model tiers: any approved model can own a bounded result end to
end or hold an independent judgment.

The user chooses the lead model, and it stays until the user changes it. Models for
owners, verifiers and subagents are a separate choice you make here.

## Choose a session before choosing a model

Read Skill(dispatching) first. An existing session holding the relevant code,
refuted hypotheses and current changes usually beats a fresh session of any model.
Choose a model only once a new session is justified.

## Pick the model

Explicit user choices come first: a selected model, approvals, allowed providers
and effort.

For a subagent, pick from the default allocation below and spawn it; reading
usage is the only check the choice needs.

For a team, put each member's model in the combined intent/roster proposal with a
one-line reason; the user's correction to the roster decides.

If a chosen route is unavailable or out of quota, choose another from the list
below and say which ran. A registered label is not proof that a route works.
Acceptance criteria stay the same whichever model runs.

## Default allocation

This is the product rule, drawn from the user's experience so far. Update it here
when new experience changes it.

Subscription quota runs out before it resets, so every assignment spends a share
that other work then lacks. Choose the provider first, then the model by role.

**Provider.** Run `rubato auth usage` (or read the latest `QUOTA` / `Quota:` line
already provided). It shows how much each account has left, when each window
resets, and Codex reset passes with their expiry. Go to the provider with the
most left for the time until its windows reset across Claude, Codex, and Google
(Neon). An account with any window at 0% left is out until that window resets. A
reset pass refills the Codex weekly window to 100% once it is used up and lapses
on its expiry, so it counts only if the window can be used up before then; a
pass close to expiry is a reason to spend Codex first. A `sub` account serves
the model ids ending in `-sub` (`anthropic/claude-opus-5-5-sub`). The Claude
`sub` account is shared with family, so favor the main account first and use
`-sub` as overflow while leaving headroom rather than draining it to zero. An
account that cannot be read is not proof of room.

**Model by role.**

| Role | Claude | Codex | Google (Neon) |
|---|---|---|---|
| Owner (high-tier) | Opus 5.5 | Astra 6 | Neon High |
| Subagent / light single-lead | Sonnet 5.5 | Sol 6.1 | Neon Medium |
| Reviewer | Opus 5.5 | Astra 6 | Neon High |

Astra 6 is `openai-codex/gpt-6-astra`, always at `effort: "xhigh"`.

An owner holding complex judgement or multi-piece work runs on the top line; a
clearly light single-lead task (read-only check, draft, simple setup) or a
bounded subagent runs one line down. Give a subagent the top line when the piece
carries a judgement the owner would otherwise have to redo. An owner can run
subagents from multiple providers at once. A reviewer comes from a different
provider than the builder (picking the one with more quota left); when other
providers are out, a fresh session from the builder's provider reviews.

- **Fable**: with explicit approval.
- **Neon**: part of the default pool, with `effort: "high"` or `"medium"`. Use the exact route for the tool below. Local `agy` runs one single `Agent` call at a time; never use it in teams, parallel fan-outs or automated loops, where team members are rejected.
- **Grok**: when the user names it.

The `Agent` catalog lists only models from providers this user has signed in to,
and it is the source of exact ids for `Agent`, not for `session_create`. Official
Antigravity conversation routes are separate from that catalog. For other
providers, choose among the listed models, falling back to the lead's own model,
and say which one ran.

A model registered on several accounts appears once per account, such as Opus 5.5
and Opus 5.5 [sub]; spread work across them by the same usage reading.

### Exact Neon routes

For `session_create` (including leads started by Roo or Segno — always use `session_create`, never `rubato-spawn.mjs`, so the lead stays attached to the companion and can use Antigravity routes), use:

- Default CLI account (`Antigravity`): `rubato-agy-cli/agy-rubato-lead/gemini-4-neon`.
- Isolated `main` account: `rubato-agy-profile/agy-rubato-lead-sub2/gemini-4-neon`.
- Isolated `[sub]` account: `rubato-agy-profile/agy-rubato-lead-sub/gemini-4-neon`.

For a single `Agent` subagent, use `agy/gemini-4-neon`. This route uses the local
CLI login; it does not select the isolated sub account.

These prefixes are not aliases. `rubato-agy-cli` selects the normal CLI profile;
`rubato-agy-profile` selects an isolated account. Do not put the main instance
behind the sub-account prefix, infer a route by changing only `-sub`, or pass
`agy/gemini-4-neon` to `session_create`. A prefix mismatch is not evidence that
the account needs a new login.

## Use the pool for real work

Spread independent work across the approved pool when that uses available
resources well; a model sitting idle is not a reason to hold back useful work.
Every subagent, parallel task or verifier still has to earn its place by what it
contributes. Keep the chosen lead, the effective owners and the acceptance bar
as they are.

Tokens, API-equivalent dollars, elapsed time and subscription quota are different
measurements, and one route's pricing or plan treatment says nothing about
another's. When resource evidence matters, keep its route/account and date. Use
local evidence you already have; ordinary work does not wait for new telemetry.

## Settings and actual identity

Pass an exact `provider/model` or a named `preset` the live harness accepts. The
same display name on two routes may spend different resources.

Omit `effort` so the configured default applies. Keep explicit user settings;
override only for a supported, authorized reason; a role label or your reading of
difficulty is not one. The exception is Astra 6, where you always pass
`effort: "xhigh"` explicitly (set by 우용, 2026-11-27). Report the requested model and
effort separately from what the runtime confirms actually ran. If identity is not
reported, say so rather than provoking errors to find out.

An exactly specified model that is unavailable fails visibly. The harness resolves
a preset by its own configured policy; any result still needs its approval.

## Approval

Fable requires explicit user approval naming the outcome, model and effort before
assignment. A readable combined intent/roster approval satisfies that gate when it
includes those commitments. An approval covers its stated scope, not the whole pool.

Corrections, retries and re-verification by the same approved owner on the same
outcome keep that approval. A new outcome, a materially changed roster or a higher
restricted-model effort needs the relevant confirmation. Other models have no
model-specific gate; team formation, write boundaries and delivery
permissions still apply, and a subagent does not bypass any approval.

## Advice and independent verification

Advice is a bounded question whose answer can change the owner's next action; any
relevant approved model can give it. The owner keeps the outcome and integrates the
evidence. Judge advice by what it changed, not by a call count. If the adviser keeps
having to reconstruct and direct the whole outcome, weigh continuing, revising the
brief, making the adviser the owner or stopping that approach, handoff cost included.

Independent verification needs a fresh session reading the authoritative artifacts
and acceptance criteria, not the builder's reasoning or desired verdict. The reviewer
is chosen in the default allocation above. The actual builder
never certifies its own work as independent. Call it cross-family review only when
the actual model identities differ. Neither freshness nor a different family
guarantees correctness.

## Learn from results

When a result should change future allocation, record the actual model, effort and
route, the outcome and checked revision, the evidence, and any material help or
reassignment. Keep a completed turn, a valid budget return, an accepted outcome, a
measurement failure and user rework apart. A first assignment and inherited stalled
work are different samples; do not compare their success rates as model ability.
Fold what holds up into the default allocation above.
