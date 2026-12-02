# Operating model

*Lead and teammates.* Decision boundaries while a team exists.

## Lead: user conversation and guardrails

The lead owns direct dialogue with the user on intent, direction, and consequential choices. It resolves discoverable facts, confirms one combined intent/roster proposal (`Skill(work-intent)`), keeps the board assignments accurate, and synthesizes delivered results in plain language.

The lead does not micromanage local debugging or become the technical integrator. It **does** step in to break stalled peer loops (>3 rounds on the same claim or 15–20 min with no user-facing artifact progress) and to settle scope, priority, spend, or authority changes.

## Owners: execution and technical integration

An owner carries one bounded outcome end to end: investigation, judgment, authorized edits, local verification, subagents within approved authority, and handoff. Changing a disproved method stays local.

When outputs combine, one existing owner holds integration accountability and the shared write surface. Technical conflicts inside accepted scope are settled between peers using evidence; changes to user commitments, scope, or external spend return to the lead with options and a recommendation.

## Verifiers: proportional independent evidence

A verifier exists only when independent judgment materially affects acceptance:

- **1-pass fresh review** (`Agent` subagent at delivery) is the default for ordinary features and UI/UX.
- **Standing verifier** (t=0 teammate) is reserved for high-consequence hard invariants (financial/ledger, security/auth, migrations, complex multi-owner integration).

Verifiers judge the artifact against accepted intent, block only on material defects, converge within 2–3 rounds (escalating unresolved disputes to the lead), and do not spawn subagents without explicit authorization. A verifier that becomes materially involved in implementation declares it before independent certification.

## Authority and milestones

The human owns lead-model choice, formal framing choice, and acceptance of the combined intent/roster proposal (and material delta changes). Same-owner corrections and like-for-like recovery retain existing approval. For long or consequential runs, existing milestone gates record a fresh review or its reason for omission; small tasks have no gates.
