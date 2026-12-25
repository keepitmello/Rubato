# Teammate brief (team-specific additions)

Write the core brief using `Skill(dispatching)` (goal & real bar, real boundaries, high-leverage context). Do not turn this into a multi-section form—add only the team-specific items that actually apply:

- **Role & outcome:** owner (or optional reviewer) and the end-to-end result expected.
- **Peers & integration owner:** named teammates to coordinate with directly via `team_send`, shared interfaces, and which existing owner owns combined integration.
- **Durable links (only if used):** canonical workspace + `intent_ref` (path, ID, revision, status), mission path, or active `FRAME_LOCK` reference (`frame_ref`, `user_outcome_link`).
- **Delivery & return contract:** artifact path, any explicit commit/delivery requirement, and what still requires a lead decision (scope, public commitments, out-of-team spend—never routine runs, retries, or local subagents).

Leave local method, internal structure, edge cases, and unknown external behavior to the owner; treat code leads and hypotheses as provisional until verified.
