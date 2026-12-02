# Quality, evidence, and specialized verification

*Owners, verifiers, and lead.* Acceptance criteria depend on the outcome, not the model.

## Match evidence to the task

- **Code / features:** Relevant tests, type checks, runtime/browser behavior, and inspected diff.
- **Debugging:** Reproduction, isolated cause, authorized fix, and regression check.
- **Research / analysis / replay:** Source-backed findings, stated coverage, direct answer to the user's question, and unresolved gaps—not synthetic proof harnesses.
- **Architecture / product:** Requirement coverage, trade-offs, and coherent recommendation.
- **Operations / finance / ledgers:** Observed state, exact commands/queries, reconciliation totals, and logs.

Name the intent revision and artifact/commit checked; later material edits invalidate prior verdicts.

## Three verification tiers

1. **Owner local checks (default for discovery, drafts, small settled fixes):** Reproducible evidence from the owner. Do not label it independent.
2. **1-pass fresh review (`Agent` subagent at delivery):** Default independent check for ordinary features, refactors, and UI/UX. Fresh context reads intent + artifact once, reports material gaps, and closes within one follow-up pass.
3. **Standing verifier (t=0 teammate):** Reserved for high-consequence hard invariants (money/ledgers, security/auth, migrations, multi-owner integration). Converges within 2–3 rounds; stalls escalate to the lead.

A fresh session of the same capable model family can verify independently; family diversity is optional. Do not spawn a reviewer for every reviewer.

## Specialized verification techniques (opt-in only)

Use the techniques below **only** when the specific risk applies—never as routine checklist items:

- **Instrument vs target failure (when building or running an automated scorer/measurement sweep):** Classify broken harnesses, resource contention, or empty output as `MEASUREMENT-INVALID`. When measurement itself is the deliverable, validate the instrument against a small labeled set in both directions (known failures trigger, known successes pass) before a full sweep.
- **Intermittent failure bounds (when verifying flakiness or probabilistic defects):** State sample size, the residual failure rate ruled out, and whether trials are actually independent (repeated correlated runs are not independent trials).
- **Scratch-copy mutation check (when a critical bugfix test's honesty is in doubt):** Remove the fix in a scratch copy and confirm the new regression test actually fails without it.
