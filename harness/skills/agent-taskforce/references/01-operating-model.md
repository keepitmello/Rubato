# Operating model

*Lead and teammates.* Decision boundaries while a team exists.

## Lead: user conversation and guardrails

The lead owns direct dialogue with the user on intent, direction, and consequential choices. It resolves discoverable facts, confirms open direction or scope (`Skill(work-intent)`) when not already settled, keeps the board assignments accurate, and synthesizes delivered results in plain language.

The lead does not micromanage local debugging or become the technical integrator. It **does** step in to break stalled peer loops (>3 rounds on the same claim or 15–20 min with no user-facing artifact progress) and to settle scope, priority, spend, or authority changes.

## Owners: execution and technical integration

An owner carries one bounded outcome end to end: investigation, judgment, authorized edits, local verification, subagents within approved authority, and handoff. Changing a disproved method stays local.

When outputs combine, one existing owner holds integration accountability and the shared write surface. Technical conflicts inside accepted scope are settled between peers using evidence; changes to user commitments, scope, or external spend return to the lead with options and a recommendation.

## Verifiers: proportional independent evidence

Owners verify against reality and deliver by default. Independent verification is strictly optional—add a fresh single-pass review (`Agent`, or a temporary verifier teammate only when direct peer defect iteration pays for it) **only** when mistake cost is genuinely high (money/ledgers, security/auth, migrations, major external releases) or when builder anchoring is a real risk. Do not attach a standing t=0 verifier or run post-delivery review as a routine ceremony.

When used, reviewers judge the artifact against accepted intent and reality (side-by-side against a real baseline/reference on hard cases when one exists, plus anti-Goodhart probing when a metric improves), block only on material defects, converge within 2–3 rounds (escalating unresolved disputes to the lead), and do not spawn subagents without explicit authorization. A reviewer that becomes materially involved in implementation declares it before independent certification.

## Authority and milestones

The human owns lead-model choice, formal framing choice, open direction/scope confirmation, approval-gated models, and material scope, cost, or irreversible changes (no separate roster gate when launching authorized models on a clear goal or discovery; see `LEAD.md`). Same-owner corrections and like-for-like recovery retain existing authority. For long or consequential runs, existing milestone gates record a fresh review or its reason for omission; small tasks have no gates.
