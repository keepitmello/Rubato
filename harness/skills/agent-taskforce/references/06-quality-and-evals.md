# Quality, evidence, and specialized verification

*Owners, verifiers, and lead.* Acceptance criteria depend on the outcome, not the model.

## Match evidence to the task

- **Code / features:** Relevant tests, type checks, runtime/browser behavior, and inspected diff.
- **Debugging:** Reproduction, isolated cause, authorized fix, and regression check.
- **Research / analysis / replay:** Source-backed findings, stated coverage, direct answer to the user's question, and unresolved gaps—not synthetic proof harnesses.
- **Architecture / product:** Requirement coverage, trade-offs, and coherent recommendation.
- **Operations / finance / ledgers:** Observed state, exact commands/queries, reconciliation totals, and logs.

Name the intent revision and artifact/commit checked; later material edits invalidate prior verdicts.

## Owner verification (default) vs optional fresh review

- **Default — Owner verifies against reality and delivers:** Reproducible evidence from the owner against actual runtime behavior, tests, and any real reference or prior baseline. Never label owner self-checks as independent verification, and do not add routine review ceremonies.
- **Optional fresh review (single-pass `Agent`, or temporary verifier teammate only when direct peer iteration pays for it):** Add an independent fresh reviewer **only** when mistake cost is genuinely high (money/ledgers, security/auth, data migrations, major external releases) or when the builder may be anchored on a hard, open-ended, or subjective judgment. Skip pre-implementation checkbox contracts; converge within 2–3 rounds and escalate stalls to the lead.

A fresh session of the same capable model family can verify independently; family diversity is optional. Do not spawn a reviewer for every reviewer.

## Core verification anchors (reality over proxies)

Apply these judgment anchors whenever checking substantive work—whether as an owner self-checking or during an optional fresh review:

- **Side-by-side on hard cases (when a reference or prior baseline exists):** Compare the candidate directly alongside the real reference exemplar or pre-change baseline on identical hard/unseen cases. Judging a candidate in isolation against prose intent drifts the internal baseline and passes clear regressions. (Skip when building greenfield with no reference or baseline—verify the actual runtime/rendered path instead.)
- **Anti-Goodhart probe (when a metric or defect count improves):** Whenever an improvement is reported on a targeted metric, inspect the opposite or unmeasured quality dimension and hardest unseen cases for proxy capture (real quality degraded to move the measured number) before accepting.

## Specialized verification techniques (opt-in only)

Use the techniques below **only** when the specific risk applies—never as routine checklist items:

- **Instrument vs target failure (when building or running an automated scorer/measurement sweep):** Classify broken harnesses, resource contention, or empty output as `MEASUREMENT-INVALID`. When measurement itself is the deliverable, validate the instrument against a small labeled set in both directions (known failures trigger, known successes pass) before a full sweep.
- **Intermittent failure bounds (when verifying flakiness or probabilistic defects):** State sample size, the residual failure rate ruled out, and whether trials are actually independent (repeated correlated runs are not independent trials).
- **Scratch-copy mutation check (when a critical bugfix test's honesty is in doubt):** Remove the fix in a scratch copy and confirm the new regression test actually fails without it.
