---
name: dispatching
description: "Handing work to another session, or sending the next task to an existing one: decide continue-versus-fresh, separate binding from hints, carry scale and return contract, handle blocks and short returns. Read before every Agent spawn, AgentSend, or team_create; read agent-taskforce when using teams."
---

# Dispatching

Use this before handing work to another session (teammate, subagent, or freehand worker) and before sending a follow-up to an existing one. It shapes who gets the work and what the brief says; it is not a template to fill.

## Is a separate session worth it

Name what separation adds—complementary model strengths (direction/framing vs optimizing toward a clear goal), parallel exploration, or isolated context—against briefing, re-reading, integration, waiting and contention. Keep coupled judgment and implementation in one strong session when separation adds no real value. You own direction and success criteria because you hold the user's whole picture; when direction is still open, ask for evidence, hypotheses and a recommendation rather than the final call.

Spinning up one or multiple parallel `Agent` workers (and reusing them via `AgentSend`), or a team owner fanning out parallel `Agent` slices inside its accepted boundary, needs no extra team ceremony. Read Skill(agent-taskforce) when spinning up or operating a team (`team_create`) for its shared board, direct peer messaging, owner-level subagent fan-out, or batch completion.

## What binds, and what is a lead

Force comes from content kind and authority source, never from tone.

Binding (what you are the canon of—keep it minimal: only real user commitments, safety limits and write fences belong here, while existing code habits and past failure lessons stay provisional context to weigh, because unnecessary locks narrow what the worker discovers):

- **Outcome & why it matters**: concrete and ambitious where quality or performance matters. When the assignment informs a decision or explores an open space, state what would change your decision so the worker calibrates depth to what moves the call rather than chasing side details. Omit how to build or optimize unless the method is itself an authority-backed constraint.
- **Done evidence**: observable checks or artifacts that count as done. State your own quality concerns as observable checks, not mechanism prohibitions.
- **Write ownership & off-limits**: a bounded area sufficient to finish (code, tests, docs, local migrations) plus explicit off-limits paths and shared-writer handoffs. Keep read hints separate from write fences; a narrow grant does not expand implicitly, and authoring a local migration does not authorize applying it to production.
- **Scale**: the size the assignment is scoped for (areas, investigation vs implementation), noting that returning early when the real surface is larger is valid (not proof of completion). Do not put time, spend or tool-call limits in the brief—a clock trades depth for speed.
- **Authority-backed constraints**: user requests, specs, active frames, external contracts or peer ownership, each with its named source.
- **Frozen items**: values, behaviors, feels, layouts or copy the user locked, listed with source and date (an unlisted freeze does not exist for the worker). If finishing requires changing one, the worker stops and reports the conflict rather than choosing between the task and the freeze; leaving the old value in a comment while replacing what uses it does not satisfy a freeze.
- **Open variables**: dimensions opened for exploration right after Frozen items (user-opened with source/date, plus approach or hypothesis axes you proactively open to look past defaults toward the done criteria). They never override a frozen item or closed user choice.

Provisional (code claims): file coordinates, call paths, causal guesses and prior findings. Omit method recipes and candidate designs—they anchor the worker and cap what it finds. Share factual context only when it saves a real cold read, marked provisional so the worker verifies and may overrule it against code, tests and runtime. Being able to quote a line does not upgrade a lead: a correctly quoted line can still be a wrong interpretation.

Read `references/constraints-and-leads.md` when comparing variants against a baseline or when a line blurs lead, fence and constraint.
Read `references/assignment-extras.md` when working in another root/worktree, doing integration/verification/pre-decision discovery, carrying prior failures, briefing a teammate, doing visual/felt work, or when Skill(dispatched) cannot reach the worker's harness.

## Intent reference & receiving end

When the work has durable intent (Skill(work-intent)), include its path, revision and canonical workspace (and board `metadata` where supported), linking only this recipient's clauses rather than copying the whole mission. Material intent changes go through the lead's acceptance path first.

Workers without a loaded role contract get one line: start by reading Skill(dispatched).

## Reuse the agent or start a new one

Default to the agent that already worked on this problem—from looking to building, fixing failed tests, or changing approach after its report—because it already holds the files and context.

Start a fresh session only for a concrete reason: a different outcome, independent review, a refuted premise the old session cannot release, unavailable continuation, or an approved reassignment whose benefit repays the handoff (preserve artifacts, edits, refuted hypotheses, remaining checks and authority). A stronger model merely being available is not enough; once a fresh session is justified, Skill(model-guide) picks the model.

Read `references/follow-ups.md` when feedback revises a choice inside the brief's authority or `AgentSend` cannot continue the agent.

## While it is out

Let it work—notices arrive on their own; do not poll transcripts, logs or result files. Time and spend stay with you: if a worker runs longer than the work warrants, ask what it is doing and what blocks it, and stop it when continuing no longer pays. When it reports a block, respond at the brief level (decision, boundary, peer evidence), not by dictating its next debugging command.

## Reviewing the return

Workers return a compact fact card on their final turn and place bulky logs, inventories, or long comparisons in separate detail artifacts (Skill(dispatched)). Read the compact card first and open detail artifacts only when resolving a conflict or verifying raw evidence—this keeps verbose worker prose out of the lead's context.

Separate verified facts (measurements, code truth, uncovered defects) from the worker's proposed direction. Before adopting a recommendation or forwarding it to the user, hold it against the user's real goal and check whether it stayed inside an unexamined premise of the current system—if a broader angle is worth testing, send a follow-up via `AgentSend` (or wait for parallel peers to land) rather than relaying the first plausible answer.

Judge completeness against the assignment—scale returns, stops, observation limits and preview checkpoints are valid returns, not proof of full completion, and the lead decides what reaches the user. Do not relabel an avoidable, inspectable defect as taste, or an optional improvement as a required repair.

When a required result is missing, diagnose the cause with the same session first (target defect, invalid check, environment/permission gap, brief conflict, oversized scope, or refuted approach) before choosing in-scope repair, revised approach, peer evidence, reassignment or stop; running long, a failed test or repeated advice is not proof of model incapability. Do not resend an unchanged brief to a fresh worker. Send supported in-scope fixes back to the implementation owner to repair and recheck rather than taking over, and do not treat an auxiliary tool failure as permission to rebuild or install environments.
