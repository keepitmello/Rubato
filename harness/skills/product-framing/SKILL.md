---
name: product-framing
description: "Decide product, hackathon, or contest scope at kickoff, when value drifts, or when changing an agreed direction."
---

# Decide the product's next investment and approval scope

Work out together who is doing what at which moment, what should change, and how far the next step will investigate or build.
The checklist does not certify that the product will succeed. It is the material for approving the next learning investment or a defined build scope.
Do not bend results to prove the current plan.

Use this skill when the product is about to commit real time, resources or outside promises to its next step.
If the conversation is still exploring questions and experiences, keep it a conversation; this skill is not needed yet.
Product work does not mean rewriting every field from scratch each time. Start from the active documents and what actually changed.

## Help with product judgment while keeping approval authority where it is

Keep the user's original idea and the owner's candidates distinct, and compare them by what a real person can do differently at a given moment. An empty input field getting filled is a change in behavior. Being able to explain a new judgment from what was already written is a candidate for use value. Do not count one as proof of the other.

The model investigates checkable facts, points out contradictions and makes reasoned recommendations. The user decides personal experience, values and material commitments. The user being convinced does not prove an outside fact, and the model writing something does not make it E0 evidence. Keep the source of a proposal, its evidence grade, its adoption and permission to execute separate.

When candidates differ only in name and share the same product premise, use `product-reframing` to compare a different concept against real evidence; `metaframe` re-reads the current task or approach, not the product concept. Keeping the current direction and doing nothing are also comparable options.

Check a new objection against the facts; do not repeat the same objection without new evidence. Record remaining disagreement separately from what is currently adopted. Do not waive the approval and protection conditions below just to close the conversation.

## Decide the scope of the next investment

Look first at which risks and commitments apply. Do not downgrade because of the timeline or because the user calls it an "experiment."

| Tier | Default condition | Allowed outcome |
|---|---|---|
| PROBE | Disposable internal experiment with no outside loss and no real personal data, payments or operating commitments | PASS-PROBE allows only that experiment |
| STANDARD | External evaluation, organizer/partner linkage, or substantial hard-to-reverse build investment | PASS-BUILD allows the defined build scope |
| COMMITMENT | Includes any of: real personal or sensitive data, paying customers, automated decisions that can cause harm, contracts, ongoing operation | Requires per-risk approval and the production appendix |

Tier escalation follows real exposure, harm, and irreversibility—not how many parallel AI workers run a disposable local experiment. Exact applicability conditions and document state transitions follow `references/02-tiers-and-verdicts.md`.
Do not average a high-risk condition with low-risk items. Do not route product release or execution approval through an experiment approval.

## Distinguish experiments that discover criteria from experiments that confirm a stated claim

Record the experiment kind as `validation` or `discovery` in the checklist §6 field `experiment_kind`.

`validation` fixes the claim under judgment, competing explanations and PASS/FAIL criteria in advance.
Do not change the criteria after seeing results to rewrite that cycle as a success.

`discovery` is for when the important judgment criteria only become known by experiencing something directly.
The pre-written contents of a discovery cycle, how its results are recorded and buildability checks: `references/06-experiment-kinds.md`. Read it when you set up or review an experiment.
`discovery` cannot waive COMMITMENT protections or STANDARD's public claims and independent review.

## Write the checklist and judge it

For an actual investment decision, use `templates/gate.md` as a structured decision aid—not paperwork to fill mechanically; for the purpose of each field use `references/01-gate-fields.md`.
Connect the product's user and scene, the current alternative, the desired change, the uncertainty that would change the choice, and the scope.
Leave unknown fields honestly unknown. The model may research and write what is needed;
the user confirms their own judgment and material commitments instead of rewriting every field.

PROBE needs the person and scene, a current alternative, the desired change, the experiment contract, boundaries, stop conditions and user approval; STANDARD and COMMITMENT have their own disqualifiers. Read `references/02-tiers-and-verdicts.md` ("Disqualifiers by tier") when you judge a checklist; it is canonical for them.
Do not average scores to pass a protection condition.

## Independent review and decision

The primary owner holds the conversation with the user. Delegate reviews whose value is independence, and research that can genuinely be split off.
STANDARD and above keep an independent red team and an independent blind review by people who did not take part in writing.
If those are unavailable, record the user's exception approval and reason as the existing rules require, or hold. A helper switching roles
does not count as independent review. Review findings are evidence, not a substitute for the user's strategic judgment and approval authority.

What to hand reviewers and how to record findings: `references/07-independent-review.md`.

## Build after approval, and re-judge when new experience arrives

Do not start state-changing build work before the user approves.
Reversible preparation that was separately approved may proceed within that scope.
PASS-PROBE applies only to the defined experiment and its limits; PASS-BUILD and FRAME_LOCK apply to their build scope.

When an invariant has to change, get the user's decision with `templates/reopen-request.md`.
Do not lift a freeze on a worker's judgment or on a guess that "the user will like it."
Exact transitions, document placement, implementer handoff and new cycles: `references/04-lock-and-reopen.md`.

## Read material only as far as needed

- Reasons and examples for each field: `references/01-gate-fields.md`.
- Tiers, disqualifiers, verdicts, evidence grades and output contract: `references/02-tiers-and-verdicts.md`.
- Pre-build checks: `references/03-cheap-tests.md`.
- Experiment kinds (discovery and validation contracts): `references/06-experiment-kinds.md`.
- Briefing reviewers and recording findings: `references/07-independent-review.md`.
- Freezing, new cycles and changes to a freeze: `references/04-lock-and-reopen.md`.
- Design background: `references/05-why-this-shape.md`. Past retrospectives do not replace the current approval rules.

Keep verdicts and important original text traceable in internal work records.
Tell the user only as much as they need: what to choose, why, and what is currently approved.
Do not recite internal role names, evidence grades or the checklist format as if they were everyday conversation.
