# Team prompting contracts

*Lead and teammates.* What a continuing team brief adds beyond `Skill(dispatching)`.

## Make the brief self-contained

Use `Skill(dispatching)` for the core brief, adding only the team-specific fields that apply—affected peers, integration owner, and `intent_ref` when durable (`templates/task-brief.md` is a short checklist of those deltas, not a form). Link upstream intent/spec rather than copying its text.

- Code coordinates, mechanisms, and causal claims in a brief are provisional until verified against actual files/runtime.
- State quality concerns as observables, not invented mechanism prohibitions.
- Scale describes the expected surface size so the owner can return if reality is much larger; do not put artificial call-count or clock quotas inside a brief (the lead monitors elapsed time and stalls directly).
- Name who integrates combined outputs (an existing owner). Teams default to owners only; add an optional fresh reviewer only when mistake cost is genuinely high or builder anchoring is a real risk.

## Role compatibility

Owners and verifiers share the neutral teammate system prompt; the runtime-assigned role and matching contract (`workstream-owner.md` vs `independent-verifier.md`) distinguish their behavior.

| Role | Primary responsibility |
|---|---|
| Lead | User conversation, intent/direction, stall intervention, fulfillment |
| Owner | Bounded outcome end to end, local subagents, technical integration when assigned |
| Verifier (optional) | Fresh single-pass independent judgment within bounded rounds for high-stakes or anchored work |
| Subagent (`Agent`) | Cohesive single outcome, parallel slice, lookup, or optional fresh review; sender retains outcome |

## Keep instructions lean

State each boundary once at the owning layer. Keep case histories out of always-loaded prompts, and move specialized verification techniques to `references/06-quality-and-evals.md` rather than bloating the default verifier contract.
