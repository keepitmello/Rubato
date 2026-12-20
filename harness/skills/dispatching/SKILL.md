---
name: dispatching
description: "Handing work to another session, or sending the next task to an existing one: decide continue-versus-fresh, separate binding from hints, carry scale and return contract, handle blocks and short returns. Read before every Agent spawn or AgentSend; before a second session toward the same goal, read agent-taskforce too."
---

# Dispatching

Run this when you are about to hand work to another session (a teammate, a subagent, a freehand worker on any lane), and when you are about to send the next task to a session that already exists. It shapes the brief you are composing and the choice of who receives it; it is not a template to fill.

## Is a separate session worth it

Name what the separate session contributes—such as complementary model strengths (framing and direction versus optimizing toward a clear goal), parallel exploration, or isolated context—and what stays with you: you own the direction and success criteria because only you hold the user's intent and whole picture; when direction is still open, ask the worker for evidence, hypotheses, and a recommendation rather than the final call. Weigh that against briefing, duplicate reading, result integration, waiting and shared-resource contention, not token volume alone; a cheaper model being available is not a saving by itself. Coupled judgment and implementation can stay in one strong session when separation adds no real value, and a subagent still reasons inside its assignment.

A focused subagent, or a team owner fanning out parallel `Agent` slices inside its accepted boundary, needs no extra team ceremony. A root lead about to send a second session toward the same goal, or holding work that splits into outcomes that can move on their own, reads Skill(agent-taskforce) first.

## What binds, and what is a lead

The force of a sentence comes from its content kind and the source of its authority, never from its tone.

Binding: the things you are the canon of:

- The outcome and why it matters—concrete and ambitious where quality or performance matters. When the assignment informs a decision or explores an open space, state what would change your decision so the worker calibrates depth to what actually moves the call rather than chasing side details. Leave how to build or optimize out of the brief unless a method is itself an authority-backed constraint.
- Done evidence: what will count as done for this outcome.
- Write ownership sufficient to finish the outcome, and explicit off-limits paths
  that protect other sessions' work. Grant a bounded area including its necessary
  code, tests, documentation and local migration files, rather than only the files
  you predict will change. Name shared writers and who can agree their handoffs.
  Authoring a local migration does not authorize applying it to production.
  Existing explicit allowlists, user freezes and forbidden paths remain binding;
  missing a path from a narrow grant is not permission to expand it.
- The scale: what the assignment is sized for (which areas, investigation or implementation), so the worker can tell when the real surface is larger and come back with its size before going deep. Say that such a return, with the surface still open, is valid and not proof that the outcome is satisfied. Do not put a time, spend or tool-call limit in the brief: a clock makes the worker hurry and trade depth for speed. Elapsed time and spend are your own checks (see While it is out).
- Constraints that carry a named authority source: the user asked for it, a spec or active frame states it, an external contract or another session's ownership requires it. Name the source next to the constraint.
- Frozen items: values, behaviors, feels, layouts, or copy the user has locked ("keep this", "do not touch", "freeze"). List each one in the brief with its source and date ("physics constants and the formula that uses them: frozen, user, 2026-08-14"). A frozen item that lives only in a document the worker was not told to read does not exist for that worker. If the task cannot be completed without changing a frozen item, the worker stops and returns with that conflict; it does not choose between the task and the freeze, and it does not satisfy the freeze by leaving the old value in a comment while replacing what uses it.
- Open variables: list dimensions open for exploration right after Frozen items—both ones the user opened ("try other layouts", "copy is open", with source and date) and approach or hypothesis dimensions you proactively open so the worker can look past conventional defaults and test ambitious hypotheses toward the target done criteria. They never override a frozen item; dimensions the user explicitly closed stay closed, and ordinary method choices inside the assignment stay delegated.

Provisional: beliefs about how the code is shaped (file coordinates, call paths, causal guesses, prior findings). Omit method ideas, sequences, candidate designs and optimization recipes—they anchor the worker and cap what it finds on its own. Share verified factual context only when it saves a real cold read, marked as provisional so the worker verifies it against code, tests and runtime and may overrule it. Being able to quote the line does not upgrade a lead: a correctly quoted line can still be a wrong interpretation.

A quality concern you invented yourself is not a constraint. State it as something observable to verify (a measurement, a behavior), because a mechanism prohibition written without reading the code can forbid the only fix.

Keep read scope apart from write scope. "Look at these files" is a lead; "do not write these files" is a fence. Do not mix them in one list.

Read `references/constraints-and-leads.md` when the assignment compares variants against a baseline, or a line could be a lead, a fence or an invented constraint (two worked cases, and why frozen items get their own line).

## Assignments that carry more

Read `references/assignment-extras.md` before sending when any of these hold: the worker must work in a root other than its session folder (a worktree, a scratch copy); the assignment is technical integration, independent verification or discovery ahead of a decision; directly relevant prior failures exist; the recipient is a teammate; the work is visual or felt (a screen, a sound, a control feel); Skill(dispatched) cannot reach the worker's harness.

## Carry the intent reference

When the work has durable intent (Skill(work-intent)), put the same `intent_ref` and canonical workspace in the brief, and in board `metadata` where supported. Link the relevant clauses and state only this recipient's outcome, not a copy of the whole mission. Ask the recipient to read the source before dependent work and to name the revision its evidence covers; the same reference travels to its subagents and to replacement sessions. A follow-up that materially changes the intent goes through the lead's acceptance path first; an old brief never overrides the new source.

## The receiving end

A worker whose session loads a role contract already knows how to read this brief. A worker that loads none (a freehand lane, an ad-hoc subagent) gets one line instead: start by reading Skill(dispatched).

The return contract has a fixed column when frozen items were listed, with three values: `Frozen items touched: none`, `Frozen items touched: <which>, <why the task required it>`, or `Frozen items: list unavailable, <why>` (the brief named a list the worker could not read, or the repository's frozen list could not be found). "Unavailable" is not "none"; a worker that could not read the list reports that, and does not report `none`. A return without this column when the brief listed frozen items is incomplete. This column makes the worker check the list before returning; it is a self-report, not evidence. Where the repository carries frozen checks, the checks are the evidence, and a self-report of `none` does not replace running them.

## Reuse the agent or start a new one

Part of every dispatch is choosing who gets it. If an agent already worked on this same problem, send the next task to that agent: it has already read the files, and a new one would read them all again. This holds when the work moves from looking to building, from building to fixing a failed test, or when you changed your mind about the approach after seeing its report.

A fresh session needs a concrete reason: a genuinely different outcome, independent review, a persistently refuted premise the old session cannot release, unavailable continuation, or an explicit approved reassignment whose remaining benefit repays the handoff. A stronger model merely being available is not enough. For an actual reassignment, preserve artifacts, current modifications, refuted hypotheses, remaining checks and authority; do not transfer an unexplained failure and call it escalation. Once a new assignment is justified, Skill(model-guide) chooses its model. Keep related work with the current session whenever it remains the useful choice.

Read `references/follow-ups.md` when feedback revises a choice already inside the brief's authority, or when `AgentSend` says the agent cannot be continued.

## While it is out

Let the worker work. Completion, failure and permission notices arrive on their own; do not watch its transcript, logs or result file for progress. A worker that finds itself blocked says so (Skill(dispatched)), and a scale return comes back by itself. A declared long-running check or an expected dependency wait is not a stall.

Time and spend stay with you. When a worker runs longer than the work should take, ask it what it is doing and what, if anything, blocks it; stop it yourself when continuing no longer pays. Neither needs a limit announced in advance.

When a worker reports it is stuck, ask what blocked progress and request the evidence you need to choose a response. Answer at the level of the brief (a decision, a boundary change, peer evidence) rather than picking its next debugging command.

## When it comes back short

Judge the return against its assignment. A judgment-ready preview completes a preview assignment; a screenshot of an absent promised behavior does not fulfill an implementation assignment. A review report or a first screenshot does not go to the user automatically; the lead decides what reaches the user. Scale, a stop you made, authority, observation limits and explicit checkpoints can all justify a valid return with work remaining; they are not proof that the requested outcome is done. Do not relabel an avoidable, inspectable loss as taste, or an optional improvement as a required repair.

When the required result is missing, recover the cause from the same session first: which premise, constraint or capability blocked it, with evidence. Tell apart a target defect, an invalid measurement, an environment or permission failure, a brief conflict, an oversized scope and a refuted approach. Running long, a failed test or repeated advice is not proof of model incapability. From that cause choose in-scope repair, a revised approach, bounded peer evidence, a material decision, an explicit reassignment or a stop at the boundary; there is no retry count or cheapest-first ladder. Do not resend an unchanged brief to a new worker instead of diagnosing the shared cause.

A supported in-scope failure goes back to its implementation owner for correction and a recheck of the changed result; the sender does not take the fix over. An auxiliary tool failure grants no new installation or environment-rebuild authority; use an authorized existing route or return the concrete gap that blocks progress.
