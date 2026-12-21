---
name: work-intent
description: "Resolve and preserve the user's intended result: investigate available evidence first (via parallel Agent workers or a discovery team when helpful), recommend a direction, and confirm open human decisions before dependent build work. Read before starting whenever you would have to decide what to make or how far to go, or for durable cross-session intent. A request that already says what to make and how far stays inline."
---

# Work intent

Bring the user a grounded recommendation they can accept or correct, not a form they
must fill. The lead gathers available information, judges viable directions and owns
the conversation. The human decides material goals, preferences and commitments that
evidence cannot settle. Keep that agreed intent stable while methods and sessions change.
This is not a product-framing exercise, an interview script or a team-creation command.

## Resolve before creating

Establish the current request in the user's terms. A request that already says what to
make and how far needs neither an intent file nor an approval ritual. For small local
work, retain it in context without a file.

Before continuing-owner assignments or work that needs durable resumption, inspect the
project's instructions and existing intent home. Reuse the record for the same unresolved
outcome, including after a session reset, worktree change, failed verification or
different team composition. A fresh run is not a fresh intent. Read candidates; similar
filenames alone do not establish sameness.

Prefer the project's existing system of record: when an approved intent, issue or
specification already expresses the requested change, link it and the relevant sections
rather than translating it into another authoritative document. Otherwise use
`intent/<stable-id>/intent.md` under the lead's canonical project root, with
[the template](templates/intent.md). Update the same record rather than making version,
final or new copies. Read [records](references/records.md) before creating or revising a
record: what it holds, its language, and which constraints it inherits from earlier
intents on the same systems.

## Investigate, then recommend

Read [alignment](references/alignment.md) when preparing a substantial proposal or
resolving uncertainty: which sources to read, how far to go, the gap table, focused
discovery subagents and worked examples.

A repository question is not a reason to ask the user to explain their repository.
Separate missing facts you can discover, implementation decisions within your authority,
and material user choices. Discover the first, decide the second, and present a
recommendation for the third. Treat absent access as missing evidence, not proof of
absence. Never fabricate a preference or a fact. Bound discovery by the decision: stop
when further information is unlikely to change the direction, constraints, ownership or
acceptance evidence.

Recommend the best-supported direction for the stated goal and explain its practical
benefit. Present materially different alternatives only when the choice matters. A
recommendation is a proposal until accepted, not a newly discovered user requirement.
Implementation methods remain revisable; avoid freezing guessed file layouts in intent.

## Show your reading and wait for acceptance

Whenever you would have to decide what to make or how far to go, team or not, gather
available evidence first (using parallel `Agent` workers or a lightweight discovery team
when helpful rather than digging solo) and show the user your reading before dependent
build work: the intended result, the recommended direction and why, what stays unchanged,
and how completion will be checked. When the goal is already clear and you staff from
authorized models in `Settings › Models`, launching a team needs no separate roster
approval (only approval-gated models still require explicit approval). Write proposals
in the user's language with [the message guide](templates/approval-message.md), not as a
dump of parser headings, IDs or paths; omit inapplicable parts. Avoid a questionnaire, a
second intent-only approval, or technical-detail overload. The user should be able to
approve in one short reply.

Batch remaining material choices into the proposal, with a recommendation and its
consequence; interrupt before it only in the narrow case [alignment](references/alignment.md)
describes. Outcome-blocking choices stay open until the human resolves them or
explicitly delegates a bounded choice. Local methods inside accepted scope stay autonomous.

Wait for **explicit confirmation before activating an intent for an open direction**. The originating request is the source, not approval; keep open-direction proposals in draft until the user replies to your concrete proposal:

- **Clear approval of the combined proposal:** covers both intent and roster—activate (citing the proposal message, user reply and revision) and proceed. Store roster acceptance with the mission, never as a second intent record.
- **Approval with a clear correction or chosen alternative:** apply that exact change, cite the user's reply as authority, and proceed—do not demand a ceremonial second yes.
- **Partial approval or new material implication (unsettled roster, cost, scope or outcome):** keep what was accepted and clarify only the missing delta before dependent work.
- **Not approval:** an earlier generic "implement it", silence, unrelated assent, or an already active intent by itself (unchanged active intent stays active, but still needs approval for a newly proposed roster).

Intent/roster confirmation does not waive independent frame, model, budget, delivery or runtime permissions.

## Carry one reference through the work

For managed records, [scripts/intent.mjs](scripts/intent.mjs) provides read-only listing,
revision-aware updates, acceptance checks and a derived index. Read
[operations](references/operations.md) before mutating records. Carry the returned
`intent_ref` (path, ID, revision and status) with the canonical workspace in mission,
task briefs and board `metadata.intent_ref`. The board holds assignments, not a second
intent. Each recipient reads the authority before dependent work and on handoff, changed
direction or resumption, and returns evidence against the revision read. Descendants reuse
that reference. The lead maintains shared intent.

Read [authorities](references/authorities.md) when the authority is an external or
unmanaged document, another worktree needs it, a brief is discovery-only, an active
`FRAME_LOCK` applies, or you must tell intent, spec, plan, mission and board apart.

## Change, resume and close

Methods may change inside approved scope without revising intent or asking again.
Material changes to outcome, constraints or acceptance criteria return intent to draft
with a reason; retain the ID for the same work. A genuinely different replacement gets
a new intent with an explicit supersession link. Send affected owners/reviewers the
change and pause only dependent work.

On resumption, handle the latest user direction, then reread intent and relevant
mission/board. Check status/revision before dependent execution; a compacted summary or
newest timestamp is not authority. Recover accepted proposal/roster references instead
of asking the user to repeat them. Investigate ordinary new factual gaps locally.

Fulfill only after the lead accepts evidence for the intended result and promised
delivery, not from idle agents or a completed board.

Read [lifecycle](references/lifecycle.md) when re-presenting a changed intent or
closing a record.
