---
name: work-intent
description: "Resolve and preserve the user's intended result: investigate available evidence first, recommend a direction, and combine remaining human decisions with intent/roster confirmation before staffing. Read before starting whenever you would have to decide what to make or how far to go, and for durable work, continuing owners or a referenced intent. A request that already says what to make and how far stays inline."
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

Whenever you would have to decide what to make or how far to go, team or not, show the
user your reading of it before starting anything: the intended result, the recommended
direction and why, what stays unchanged, and how completion will be checked. For a
taskforce, add the smallest role/model/effort roster with plain-language responsibilities
so it is **one combined proposal**. For non-team work, do not invent a roster: the
proposal is shorter, but it is still shown and answered before dependent work. Write it
in the user's language with [the message guide](templates/approval-message.md), not as a
dump of parser headings, IDs or paths; omit inapplicable parts. Avoid a questionnaire, a
second intent-only approval, or technical-detail overload. The user should be able to
approve in one short reply.

Batch remaining material choices into the proposal, with a recommendation and its
consequence; interrupt before it only in the narrow case [alignment](references/alignment.md)
describes. Outcome-blocking choices stay open until the human resolves them or
explicitly delegates a bounded choice. Local methods inside accepted scope stay autonomous.

Wait for **explicit confirmation before activating an intent or forming a team**, in
Pi and Codex alike. The originating request is the intent's source, not its approval;
approval is the user's reply to the message that showed your reading. A reply approving
the concrete combined proposal, including its named recommendation, covers both intent
and roster; a generic earlier "implement it", silence, unrelated assent, or approval of
only one part does not. Keep a new proposal in draft until accepted. An already active
intent stays active when unchanged; its acceptance alone does not approve a newly proposed
roster. Cite the actual human instruction/review, the proposal message, and the intent
revision it covered. Store roster acceptance with the existing mission, never as another
intent record.

When the user accepts with a clear correction or chooses an offered alternative, apply
exactly that change and record their reply as its authority; do not demand a ceremonial
second yes. If the correction changes a still-unsettled material roster, commitment or
outcome, or the reply leaves a new material cost/role/scope implication uncovered,
clarify only that delta before dependent work. Partial approval preserves what
was accepted; ask only for the missing decision, not the whole interview again.
Intent/roster confirmation preserves independent frame, model, budget, delivery and
runtime permissions.

## Carry one reference through the work

For managed records, [scripts/intent.mjs](scripts/intent.mjs) provides read-only listing,
revision-aware updates, acceptance checks and a derived index. Read
[operations](references/operations.md) before mutating records. Carry the returned
`intent_ref` (path, ID, revision and file SHA-256) with the canonical workspace in mission,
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
