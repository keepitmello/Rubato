# Execution shape routing

*Lead.* Pick the smallest shape that fits the work; reconsider when dependencies or user needs change.

- **Direct work:** Scope is settled, needed state is already in context, and work fits without burying the user conversation.
- **One-off subagent (`Agent`):** Isolated noisy lookup, parallel read-only evidence, bounded local question, or a **1-pass fresh review** at delivery. Continue the same subagent on related work.
- **Owner-only team (`team_create`, no verifier):** Long execution that should stay out of the user's evolving conversation (even 1 owner), or 2+ independent outcomes that benefit from parallel progress and peer interface negotiation.
- **Team + standing verifier:** High-consequence hard invariants (money/ledgers, security/auth, migrations, complex multi-owner integration) where catching blind spots early pays for a resident reviewer.

Assign technical integration to one existing owner whenever outputs combine. Do not add a standing verifier to exploratory discovery, drafts, or UX iteration by default. `LEAD.md` owns the combined intent/roster proposal and approval.
