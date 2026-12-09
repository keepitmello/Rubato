# Evidence-first alignment

*Lead, when preparing a proposal or handling a material gap. This is decision guidance,
not a mandatory sequence of questions. The skill owns the policy; examples are illustrative.*

## Spend agent effort before user attention

Start with the facts and decisions the current conversation and named authorities already
establish. Inspect the relevant sources needed to understand the requested change
yourself: current code/config/tests, owning docs, logs and connected records; use official
current web sources for external behavior or trade-offs. You need not browse for facts a
local read settles, nor inspect every file before recommending. Choose the useful sources,
not a compulsory tour of every tool. A reachable source the user already supplied is
something to read, not ask them to repeat.

Use focused, non-implementing discovery subagents when useful and authorized; they gather
evidence under a draft and the existing permission/model/budget rules. Their brief names
the fact to resolve, read boundary, allowed disposable checks, budget and return evidence.
No production changes, continuing-owner team, or materially costly/unapproved model use is
hidden in "discovery". Existing allowed local tests or disposable experiments may verify a
claim; new commitments still need their normal authorization. No ask-before-every-read
gate.

Stop when you have enough evidence to recommend a viable direction and a useful work cut.
Uncertainty that cannot alter the next decision can remain documented; do not research
indefinitely or audit the whole project to manufacture certainty. Return an honest
proposal or a narrow blocker at budget, not another request for a full requirements
interview.

## Classify a gap by who can settle it

| Gap | Next action |
|---|---|
| Discoverable fact | Inspect available evidence and record the result or the exact remaining unknown. |
| Local implementation judgment | Decide within accepted scope and verify; expose only consequential trade-offs. |
| Human preference, goal or commitment | Bring viable choices with a recommendation and practical consequences. |
| Required fact with unavailable access | Try relevant authorized alternatives; ask only for the missing access/fact if it truly blocks the proposal. |

A technical-sounding question may still belong to the user if it changes compatibility,
visible behavior, spending or retained data. Explain that consequence rather than making
the user choose an internal mechanism. Conversely, uncertainty alone does not make an
implementation choice the user's job. Never infer that a user approved a material change
merely because research suggests it would be beneficial.

## Use the existing approval moment

Prepare intent and the minimal team together, grounded in discovery. Show the recommendation
and residual choices in the user's language. Proper model names may stay; explain what
each person-like role is responsible for. Keep file lists, tool names, opaque identifiers,
reasoning-effort enum values and hashes in the internal mission/brief unless the user
requested them. Translate effort into its practical level when material; internal records
still carry the exact supported model/effort for approval traceability.

Default to one concise combined proposal and one human confirmation, not one approval per
field. The summary must faithfully cover material outcomes, constraints, non-goals and
commitments; brevity is not permission to hide them. Link the proposal message to the
exact intent revision and proposed roster in the existing mission. The conversation is
the approval evidence; no new registry or parallel requirements document is needed.

What a reply approves, and how to apply a correction, a delta or a partial approval,
is in SKILL.md under "Show your reading and wait for acceptance"; the examples below
illustrate it.

An early question is exceptional: interrupt before the combined proposal only when one
unavailable fact or human decision blocks safe, meaningful discovery itself or prevents
proposing any viable direction, for example unavailable access or a genuine goal conflict.
State what is missing, what you already established and the one decision needed. Continue
unaffected authorized work when possible. One combined approval is a default interaction
shape, not a ban on necessary communication after new evidence appears.

## Examples to adapt, not copy into every task

**Repository fact.** The user asks to improve sign-in reliability. The storage location,
expiry handling and existing tests are discoverable: inspect them. Do not begin with
"Where do you store tokens? Which files handle login?" Ask only if the needed system is
inaccessible and available sources cannot settle the relevant fact.

**Current external fact.** A change depends on whether a service supports an existing
format. Read the service's current official documentation and check local dependencies;
do not ask the user to research compatibility. Lack of access means unknown, not unsupported.

**Material preference.** Either keep old users signed in during a change or require them
to sign in again. Recommend the option supported by the user's goal and show that user
impact in the combined proposal. Do not decide a forced sign-out is acceptable just
because it makes the implementation simpler.

**Method only.** Two internal modules could own a cache invalidation. Inspect the owning
cause, choose within the accepted contract and verify. No new human question or intent
revision is warranted merely because the file choice changed.

**User reply.** After a complete intent/roster proposal, "좋아, 기존 계정은 그대로 두고
진행해" can approve that precisely corrected version. "팀은 좋아, 계정 처리는 고민 중"
only approves the team: do not silently pick the account behavior or launch dependent work.

## Evidence basis and limits

The 2026 source review and dates live in the existing `docs/work-intent.md` in the Rubato
source repository, not in each work run. This workflow adapts information-value reasoning;
it does not implement a calibrated numerical VoI controller, prove that one approval is
universally optimal, or claim Anthropic uses this exact roster gate internally.
