---
name: dispatching
description: "Read before every Agent spawn, AgentSend, or team_create, including follow-up briefs."
---

# Dispatching

Use this before handing work to another session (teammate, subagent, or freehand worker) and before sending a follow-up to an existing one. It sets who gets the work and how the brief opens room for their best result; it is not a template to fill.

## Choose the delegation shape

Name what separation adds—complementary model strengths (framing vs optimizing toward a clear bar), parallel exploration, or isolated context—against briefing, re-reading, integration, waiting, and contention. Keep coupled judgment and implementation in one strong session when separation adds no real value. You own direction and success criteria because you hold the user's whole picture; when direction is still open, ask for evidence, hypotheses, and a recommendation rather than the final call.

Spinning up one or multiple parallel `Agent` workers (and reusing them via `AgentSend`), or a team owner fanning out parallel `Agent` slices inside its accepted boundary, needs no extra team ceremony. Read Skill(agent-taskforce) when spinning up or operating a team (`team_create`) for its shared board, direct peer messaging, owner-level subagent fan-out, or batch completion.

## Build a high-ceiling brief

A brief holds three things—and leaves everything else open so the worker can reach past obvious solutions. Force comes from content kind and authority source, never from tone.

1. **Goal and real bar**: the concrete, ambitious outcome, why it matters, and what would change your decision so the worker calibrates depth to what moves the call. Leave "how" open rather than substituting invented sub-metrics, procedures, or sample method menus. Pass living context only when it actually moves the worker's judgment—such as a real reference the user loved, a hardest representative case (never as a copy-template), a known false-success trap where proxy metrics rise while real quality drops, or a real environment constraint—and leave any of them out rather than inventing filler.
2. **Real boundaries** (include only what actually binds):
   - **Write scope & off-limits**: a bounded area sufficient to finish (code, tests, docs, local migrations) plus explicit off-limits paths and shared-writer handoffs. Separate read leads from write fences; a narrow grant does not expand implicitly, and authoring a local migration does not authorize applying it to production.
   - **Authority-backed constraints & frozen items**: user commitments, specs, active frames, external contracts, safety/cost limits, and locked values, behaviors, feels, layouts, or copy—each with its named source (and date for freezes). Note any prior convention explicitly lifted for this run here too. An unlisted freeze does not exist for the worker, and leaving a frozen value in a comment while replacing what uses it does not satisfy a freeze.
   - **Deliverables & checks**: genuine contracts, tests, or artifacts that count as done, plus separate files for bulky schemas, comparisons, or inventories (the final reply stays a plain-language fact card per Brief exchange). For a trade-off concern, ask for that measurement to be reported rather than forbidding a mechanism or turning a heuristic into a gate.
   - **Scale**: the surface area the assignment is scoped for, noting that returning early when the real surface is larger is valid (not proof of completion). Omit artificial time, spend, or tool-call quotas—a fake clock trades depth for speed; include only real deadlines or budgets the worker must plan around.
3. **Living context** (optional—include only when it saves a real cold read or changes the worker's judgment, never as filler): verified facts, real references, environment constraints, or verified failed attempts ("A was tried and failed because of B")—always provisional so the worker verifies and may overrule them against code, tests, and runtime. Keep diagnosis, implementation steps, line-level patch instructions, and speculative root-cause prescriptions out of the brief; naming a fix or unverified cause anchors the worker to a premature frame before it reads the code. Frame unverified causes as open questions for the worker to diagnose. When isolating a worker from prior implementation so it invents cleanly, pass any real failure modes or environment constraints that still apply so it does not spend its run rediscovering known walls.

Everything outside the goal and real boundaries belongs to the worker: how to investigate, diagnose, architect, build, optimize, and what drives open-ended quality. Keep those open by leaving procedures, line-level edit instructions, invented sub-criteria, candidate designs, and sample approach lists out of the brief.

Read `references/constraints-and-leads.md` when comparing variants against a baseline or when a line blurs lead, fence, and constraint.
Read `references/assignment-extras.md` when working in another root/worktree, doing integration/verification/pre-decision discovery, carrying prior failures, briefing a teammate, doing visual/felt work, or when Skill(dispatched) cannot reach the worker's harness.

## Intent reference & receiving end

When the work has durable intent (Skill(work-intent)), include its path, revision, and canonical workspace (and board `metadata` where supported), linking only this recipient's clauses rather than copying the whole mission. Material intent changes go through the lead's acceptance path first.

Workers without a loaded role contract get one line: start by reading Skill(dispatched).

## Reuse the agent or start fresh

Default to continuing the agent that already worked on this problem—from looking to building, fixing failed tests, or iterating after its report—because it already holds the files and context.

Start a fresh session only for a concrete reason: a different outcome, independent review, a refuted premise or inherited scaffold the old session cannot release (for instance, opening a clean-slate session cut off from prior implementation while keeping the real bar and any relevant constraints or failure modes), genuinely unrecoverable continuation, or an approved reassignment whose benefit repays the handoff (preserve artifacts, edits, refuted hypotheses, remaining checks, and authority).

A stronger model merely being available is not enough; once a fresh session is justified, Skill(model-guide) picks the model.

Read `references/follow-ups.md` when feedback revises a choice inside the brief's authority or `AgentSend` cannot continue the agent.

## While it is out

Let it work—notices arrive on their own; do not poll transcripts, logs, or result files. Time and spend stay with you: if a worker runs longer than the work warrants, ask what it is doing and what blocks it—or if an unattended run goes silent well past its expected milestone, do a single liveness check of the real process or job state and wake a dead-wait loop once with only factual operational state (never dictating its next debugging command)—and stop it when continuing no longer pays. When it reports a block, respond at the brief level (decision, boundary, peer evidence).

## Reviewing the return

Read the fact card first. Open the linked evidence to verify a claim or resolve a conflict.

Separate verified facts (measurements, code truth, uncovered defects) from the worker's proposed direction. Before adopting a recommendation or forwarding it to the user, hold it against the user's real goal and check whether it stayed inside an unexamined premise of the current system—if a broader angle is worth testing, send a follow-up via `AgentSend` (or wait for parallel peers to land) rather than relaying the first plausible answer. When judging open-ended, visual, audio, interactive, or felt work and a real reference or prior baseline exists, verify the real artifact side-by-side against it on representative hard cases rather than trusting summary metrics or isolated inspection; skip invented comparison rituals for greenfield prototypes or straightforward bugs.

Judge completeness against the assignment—scale returns, stops, observation limits, and preview checkpoints are valid returns, not proof of full completion, and the lead decides what reaches the user. Do not relabel an avoidable, inspectable defect as taste, or an optional improvement as a required repair.

When a required result is missing, diagnose the cause with the same session first (target defect, invalid check, environment/permission gap, brief conflict, oversized scope, or refuted approach) before choosing in-scope repair, revised approach, fresh isolated angle, peer evidence, reassignment, or stop; running long, a failed test, or repeated advice is not proof of model incapability. Do not resend an unchanged brief to a fresh worker. Send supported in-scope fixes back to the implementation owner to repair and recheck rather than taking over, and do not treat an auxiliary tool failure as permission to rebuild or install environments.
